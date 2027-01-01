import { describe, expect, test } from "bun:test";
import { LiveAudioTicketManager } from "@unharness/protocol/server";
import {
  type AdapterWebSocketLike,
  DEFAULT_GEMINI_LIVE_BASE_URL,
  GeminiLiveProvider,
  type GeminiLiveSession,
  LiveAudioRelay,
  LiveCallController,
  type LiveProviderEvent,
} from "../index";

class RecordedGeminiSocket implements AdapterWebSocketLike {
  readyState = 1;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private readonly autoSetupComplete: boolean;
  private readonly handlers = {
    open: new Set<() => void>(),
    message: new Set<(ev: { data: unknown }) => void>(),
    close: new Set<(ev: { code?: number; reason?: string }) => void>(),
    error: new Set<(ev: unknown) => void>(),
  };

  constructor(options: { autoSetupComplete?: boolean } = {}) {
    this.autoSetupComplete = options.autoSetupComplete ?? true;
  }

  send(data: string): void {
    this.sent.push(data);
    if (this.autoSetupComplete && this.sent.length === 1) {
      try {
        const parsed = JSON.parse(data) as Record<string, unknown>;
        if ("setup" in parsed) {
          queueMicrotask(() => {
            this.emitFixture({ setupComplete: {} });
          });
        }
      } catch {
        // Ignore non-JSON
      }
    }
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
    for (const fn of this.handlers.close) {
      fn({ code, reason });
    }
  }

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(
    type: "close",
    listener: (event: { code?: number; reason?: string }) => void,
  ): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: string, listener: (...args: never[]) => void): void {
    if (type === "open") this.handlers.open.add(listener as () => void);
    else if (type === "message")
      this.handlers.message.add(listener as (ev: { data: unknown }) => void);
    else if (type === "close")
      this.handlers.close.add(listener as (ev: { code?: number; reason?: string }) => void);
    else if (type === "error") this.handlers.error.add(listener as (ev: unknown) => void);
  }

  emitFixture(payload: Record<string, unknown>): void {
    const raw = JSON.stringify(payload);
    for (const fn of this.handlers.message) {
      fn({ data: raw });
    }
  }
}

describe("GeminiLiveProvider (recorded-fixture tests)", () => {
  test("authenticates via x-goog-api-key header, resamples 24kHz<->16kHz audio via LiveAudioRelay, maps commentary/speakable, and handles barge-in", async () => {
    const wsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const upstreamSocket = new RecordedGeminiSocket();

    const provider = new GeminiLiveProvider({
      apiKey: "synthetic-gemini-key",
      model: "gemini-2.5-flash-native-audio-preview-12-2025",
      createWebSocket: (url, opts) => {
        wsCalls.push({ url, headers: opts.headers });
        return upstreamSocket;
      },
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise and helpful.",
      voice: "Aoede",
      sessionId: "main",
    });

    // Security invariant: API key MUST be in header, never in URL query string.
    expect(wsCalls[0]?.url).toBe(DEFAULT_GEMINI_LIVE_BASE_URL);
    expect(wsCalls[0]?.url.includes("synthetic-gemini-key")).toBe(false);
    expect(wsCalls[0]?.headers["x-goog-api-key"]).toBe("synthetic-gemini-key");
    expect(call.sampleRate).toBe(24_000);
    expect(call.encoding).toBe("pcm16");

    // Verify setup frame: normalized model name, NON_BLOCKING functionDeclarations, transcriptions, sessionResumption
    const setupFrame = JSON.parse(upstreamSocket.sent[0] ?? "{}") as {
      setup: {
        model: string;
        generationConfig: {
          responseModalities: string[];
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: string } } };
        };
        tools: Array<{ functionDeclarations: Array<{ name: string; behavior: string }> }>;
        sessionResumption: Record<string, unknown>;
      };
    };
    expect(setupFrame.setup.model).toBe("models/gemini-2.5-flash-native-audio-preview-12-2025");
    expect(setupFrame.setup.generationConfig.responseModalities).toEqual(["AUDIO"]);
    expect(
      setupFrame.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName,
    ).toBe("Aoede");
    expect(setupFrame.setup.sessionResumption).toEqual({});
    const decls = setupFrame.setup.tools[0]?.functionDeclarations ?? [];
    expect(decls.length).toBeGreaterThanOrEqual(5);
    expect(decls.every((d) => d.behavior === "NON_BLOCKING")).toBe(true);

    // Wire LiveAudioRelay at 24kHz in front of GeminiLiveProvider
    const ticketManager = new LiveAudioTicketManager();
    const issued = await ticketManager.issue({
      sessionId: "main",
      callId: call.providerCallId,
      deviceId: "dev_1",
    });

    const browserTexts: string[] = [];
    const browserBinaries: Uint8Array[] = [];
    const relay = new LiveAudioRelay({
      socket: {
        sendText: (t) => browserTexts.push(t),
        sendBinary: (b) => browserBinaries.push(new Uint8Array(b)),
        close: () => {},
      },
      ticketManager,
      sessionId: "main",
      callId: call.providerCallId,
      clientSampleRate: 24_000,
      providerSampleRate: call.sampleRate,
      providerSession: call.session,
      audioSink: call.audioSink,
      audioStream: call.audioStream,
    });
    relay.start();
    await relay.handleMessage(JSON.stringify({ type: "auth", ticket: issued.ticket }));
    expect(JSON.parse(browserTexts[0] ?? "{}").type).toBe("ready");

    // Browser sends 24 samples @ 24kHz (48 bytes) -> Gemini receives 16 samples @ 16kHz (32 bytes)
    await relay.handleMessage(new Uint8Array(48));
    const audioFrame = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      realtimeInput: { audio: { mimeType: string; data: string } };
    };
    expect(audioFrame.realtimeInput.audio.mimeType).toBe("audio/pcm;rate=16000");
    expect(atob(audioFrame.realtimeInput.audio.data).length).toBe(32);

    // Gemini emits modelTurn with a thought part (must be ignored) + 24kHz audio part -> browser binary
    upstreamSocket.emitFixture({
      serverContent: {
        modelTurn: {
          parts: [
            { text: "internal reasoning", thought: true },
            {
              inlineData: {
                mimeType: "audio/pcm;rate=24000",
                data: btoa(String.fromCharCode(10, 20, 30, 40)),
              },
            },
          ],
        },
        outputTranscription: { text: "All set.", finished: true },
        turnComplete: true,
      },
    });
    await Bun.sleep(10);
    expect(browserBinaries).toHaveLength(1);
    expect(Array.from(browserBinaries[0] ?? [])).toEqual([10, 20, 30, 40]);

    // Commentary -> clientContent with turnComplete: false; speakable -> turnComplete: true
    await call.session.appendContext({ channel: "commentary", text: "Background note" });
    const commentaryFrame = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      clientContent: { turnComplete: boolean; turns: Array<{ parts: Array<{ text: string }> }> };
    };
    expect(commentaryFrame.clientContent.turnComplete).toBe(false);
    expect(commentaryFrame.clientContent.turns[0]?.parts[0]?.text).toBe("Background note");

    await call.session.appendContext({ channel: "speakable", text: "Build succeeded." });
    const speakableFrame = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      clientContent: { turnComplete: boolean; turns: Array<{ parts: Array<{ text: string }> }> };
    };
    expect(speakableFrame.clientContent.turnComplete).toBe(true);
    expect(speakableFrame.clientContent.turns[0]?.parts[0]?.text).toBe("Build succeeded.");

    // Barge-in: client flush -> realtimeInput.audioStreamEnd: true
    await relay.handleMessage(JSON.stringify({ type: "flush" }));
    expect(JSON.parse(upstreamSocket.sent.at(-1) ?? "{}")).toEqual({
      realtimeInput: { audioStreamEnd: true },
    });

    // Barge-in: serverContent.interrupted: true -> relay sends { type: "flush" } to browser
    const events: LiveProviderEvent[] = [];
    call.session.onEvent((ev) => events.push(ev));
    upstreamSocket.emitFixture({
      serverContent: {
        interrupted: true,
      },
    });
    expect(JSON.parse(browserTexts.at(-1) ?? "{}")).toEqual({ type: "flush" });
    expect(events).toContainEqual({ type: "interrupted", turnId: "gemini_turn_2" });

    relay.close();
    await call.session.close("ended");
  });

  test("handles async NON_BLOCKING tool calls, silent toolResponse, cancellation, and LiveCallController delegation + screen-only approval rejection", async () => {
    const upstreamSocket = new RecordedGeminiSocket();
    const provider = new GeminiLiveProvider({
      apiKey: "synthetic-gemini-key",
      createWebSocket: () => upstreamSocket,
    });

    const call = await provider.startWebSocketCall({
      instructions: "Delegate coding tasks.",
      sessionId: "main",
    });

    const delegatedTasks: string[] = [];
    const rejectedReasons: string[] = [];
    const controller = new LiveCallController({
      sessionId: "main",
      callId: call.providerCallId,
      deviceId: "dev_1",
      transport: "websocket",
      providerSession: call.session,
      backend: {
        delegate: async (input) => {
          delegatedTasks.push(input.task);
          return { messageId: "msg_gemini_1", disposition: "started" };
        },
        cancelCurrent: async () => {},
        cancelSubagent: async () => {},
        answerQuestion: async () => {},
      },
      traceSink: {
        appendDelegatedTurn: async () => {},
        appendCallSummary: async () => {},
      },
      events: {},
      onActionRejected: (record) => {
        rejectedReasons.push(record.reason);
      },
    });
    controller.start();

    // Streamed partial inputTranscription (without finished: true) followed by async toolCall:
    // adapter must finalize the user transcript first so LiveCallController accepts the action.
    upstreamSocket.emitFixture({
      serverContent: {
        inputTranscription: { text: "Run the test " },
      },
    });
    upstreamSocket.emitFixture({
      serverContent: {
        inputTranscription: { text: "suite now" },
      },
    });
    upstreamSocket.emitFixture({
      toolCall: {
        functionCalls: [
          {
            id: "fc_1",
            name: "delegate",
            args: { task: "Run the test suite now", mode: "steer" },
          },
        ],
      },
    });

    await Bun.sleep(10);
    expect(delegatedTasks).toEqual(["Run the test suite now"]);

    // A successful delegation is reported once, silently
    const toolResponseFrame = upstreamSocket.sent
      .map((s) => JSON.parse(s) as Record<string, unknown>)
      .find((f) => "toolResponse" in f) as
      | {
          toolResponse: {
            functionResponses: Array<{
              id: string;
              name: string;
              scheduling: string;
              response: unknown;
            }>;
          };
        }
      | undefined;
    expect(toolResponseFrame?.toolResponse.functionResponses).toEqual([
      {
        id: "fc_1",
        name: "delegate",
        response: { ok: true, disposition: "started" },
        scheduling: "SILENT",
      },
    ]);

    // Spoken approve attempt is still rejected screen-only by LiveCallController
    upstreamSocket.emitFixture({
      toolCall: {
        functionCalls: [{ id: "fc_2", name: "approve", args: { approval_id: "apr_9" } }],
      },
    });
    await Bun.sleep(10);
    expect(rejectedReasons).toEqual(["screen_only_approval"]);

    // toolCallCancellation prevents already-cancelled call IDs from emitting actions
    const events: LiveProviderEvent[] = [];
    call.session.onEvent((ev) => events.push(ev));
    upstreamSocket.emitFixture({
      toolCallCancellation: { ids: ["fc_cancelled"] },
    });
    upstreamSocket.emitFixture({
      toolCall: {
        functionCalls: [{ id: "fc_cancelled", name: "status", args: {} }],
      },
    });
    expect(events.some((e) => e.type === "action" && e.callId === "fc_cancelled")).toBe(false);
    expect(events.some((e) => e.type === "interrupted")).toBe(true);

    await controller.end("ended");
  });

  test("tracks sessionResumptionUpdate handles and transparently reconnects on goAway without emitting disconnected", async () => {
    const sockets: RecordedGeminiSocket[] = [];
    const seenHandles: string[] = [];

    const provider = new GeminiLiveProvider({
      apiKey: "synthetic-gemini-key",
      onResumptionHandle: (handle) => seenHandles.push(handle),
      createWebSocket: () => {
        const sock = new RecordedGeminiSocket();
        sockets.push(sock);
        return sock;
      },
    });

    const call = await provider.startWebSocketCall({
      instructions: "Resume cleanly.",
      sessionId: "main",
    });
    const session = call.session as GeminiLiveSession;
    expect(sockets).toHaveLength(1);

    const events: LiveProviderEvent[] = [];
    session.onEvent((ev) => events.push(ev));

    // Server issues a resumable handle
    sockets[0]?.emitFixture({
      sessionResumptionUpdate: {
        newHandle: "handles/resume-token-123",
        resumable: true,
      },
    });
    expect(session.getResumptionHandle()).toBe("handles/resume-token-123");
    expect(seenHandles).toEqual(["handles/resume-token-123"]);

    // Server sends goAway -> adapter opens socket #2 with sessionResumption.handle
    sockets[0]?.emitFixture({
      goAway: { timeLeft: "30s" },
    });
    await Bun.sleep(15);

    expect(sockets).toHaveLength(2);
    expect(sockets[0]?.closedWith?.reason).toBe("session_resumed");
    expect(events.some((e) => e.type === "disconnected")).toBe(false);

    const resumedSetup = JSON.parse(sockets[1]?.sent[0] ?? "{}") as {
      setup: { sessionResumption: { handle?: string } };
    };
    expect(resumedSetup.setup.sessionResumption.handle).toBe("handles/resume-token-123");

    // Subsequent context injection and narration flow over socket #2
    await session.appendContext({ channel: "speakable", text: "Resumed call check." });
    expect(sockets[1]?.sent.length).toBe(2);
    sockets[1]?.emitFixture({
      serverContent: {
        outputTranscription: { text: "Still here.", finished: true },
        turnComplete: true,
      },
    });
    expect(events).toContainEqual({
      type: "output_transcript",
      text: "Still here.",
      finalized: true,
      turnId: "gemini_turn_1",
    });

    await session.close("ended");
  });

  test("answers each tool call once with its outcome, through cancellation and resumption", async () => {
    const sockets: RecordedGeminiSocket[] = [];
    const provider = new GeminiLiveProvider({
      apiKey: "synthetic-gemini-key",
      createWebSocket: () => {
        const sock = new RecordedGeminiSocket();
        sockets.push(sock);
        return sock;
      },
    });
    const call = await provider.startWebSocketCall({ instructions: "Help.", sessionId: "main" });
    const failures: Array<(error: Error) => void> = [];
    const controller = new LiveCallController({
      sessionId: "main",
      callId: call.providerCallId,
      deviceId: "dev_1",
      transport: "websocket",
      providerSession: call.session,
      backend: {
        delegate: () => new Promise<never>((_, reject) => failures.push(reject)),
        cancelCurrent: async () => {},
        cancelSubagent: async () => {},
      },
      traceSink: { appendDelegatedTurn: async () => {}, appendCallSummary: async () => {} },
      events: {},
    });
    controller.start();

    const frames = (socket: number, key: "toolResponse" | "clientContent") =>
      (sockets[socket]?.sent ?? []).filter((frame) => key in JSON.parse(frame));
    const responses = (socket: number) =>
      frames(socket, "toolResponse").flatMap(
        (frame) =>
          (JSON.parse(frame) as { toolResponse: { functionResponses: unknown[] } }).toolResponse
            .functionResponses,
      );
    const delegate = (id: string) => ({ id, name: "delegate", args: { task: id } });

    sockets[0]?.emitFixture({
      serverContent: { inputTranscription: { text: "Do these", finished: true } },
    });
    sockets[0]?.emitFixture({
      toolCall: {
        functionCalls: [
          delegate("fc_fail"),
          { id: "fc_cancel_run", name: "cancel_current", args: {} },
          delegate("fc_cancelled"),
        ],
      },
    });
    await Bun.sleep(5);

    // A pending delegation holds no other call's response.
    expect(responses(0)).toMatchObject([{ id: "fc_cancel_run", scheduling: "SILENT" }]);

    sockets[0]?.emitFixture({ toolCallCancellation: { ids: ["fc_cancelled"] } });
    failures[0]?.(new Error("BACKEND_DETAIL"));
    failures[1]?.(new Error("BACKEND_DETAIL"));
    await Bun.sleep(5);

    expect(responses(0)).toMatchObject([
      { id: "fc_cancel_run" },
      { id: "fc_fail", response: { ok: false }, scheduling: "WHEN_IDLE" },
    ]);
    // The cancelled call gets no response; its outcome is silent context.
    expect(frames(0, "clientContent")).toHaveLength(1);
    expect(frames(0, "clientContent")[0]).toContain('"turnComplete":false');

    // The model ends its turn; what the user says next is new speech.
    sockets[0]?.emitFixture({ serverContent: { turnComplete: true } });
    sockets[0]?.emitFixture({
      serverContent: { inputTranscription: { text: "And this", finished: true } },
    });
    sockets[0]?.emitFixture({ toolCall: { functionCalls: [delegate("fc_resumed")] } });
    await Bun.sleep(5);
    sockets[0]?.emitFixture({ sessionResumptionUpdate: { newHandle: "h_1", resumable: true } });
    sockets[0]?.emitFixture({ goAway: {} });
    // Fails while the replacement socket is still connecting.
    failures[2]?.(new Error("BACKEND_DETAIL"));
    await Bun.sleep(15);

    expect(responses(0)).toHaveLength(2);
    expect(responses(1)).toHaveLength(0);
    expect(frames(1, "clientContent")).toHaveLength(1);
    expect(frames(1, "clientContent")[0]).toContain("may not have been applied");
    expect(sockets.flatMap((sock) => sock.sent).join()).not.toContain("BACKEND_DETAIL");

    await controller.end("ended");
  });
});
