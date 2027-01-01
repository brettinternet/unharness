import { describe, expect, test } from "bun:test";
import { LiveAudioTicketManager } from "@unharness/protocol/server";
import {
  type AdapterWebSocketLike,
  LiveAudioRelay,
  LiveCallController,
  type LiveProviderEvent,
  RealtimeWebSocketProvider,
} from "../index";

class RecordedRealtimeSocket implements AdapterWebSocketLike {
  readyState = 1;
  readonly sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;
  private readonly handlers = {
    open: new Set<() => void>(),
    message: new Set<(ev: { data: unknown }) => void>(),
    close: new Set<(ev: { code?: number; reason?: string }) => void>(),
    error: new Set<(ev: unknown) => void>(),
  };

  send(data: string): void {
    this.sent.push(data);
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

describe("RealtimeWebSocketProvider + LiveAudioRelay (recorded-fixture tests)", () => {
  test("supports configurable baseUrl, streams PCM16 through LiveAudioRelay, maps commentary/speakable, and handles barge-in flush", async () => {
    const wsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const upstreamSocket = new RecordedRealtimeSocket();

    const provider = new RealtimeWebSocketProvider({
      baseUrl: "wss://api.x.ai/v1/realtime",
      apiKey: "synthetic-xai-key",
      model: "grok-2-voice",
      sampleRate: 24_000,
      createWebSocket: (url, opts) => {
        wsCalls.push({ url, headers: opts.headers });
        return upstreamSocket;
      },
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise.",
      voice: "ash",
      sessionId: "main",
    });

    expect(wsCalls[0]?.url).toBe("wss://api.x.ai/v1/realtime?model=grok-2-voice");
    expect(wsCalls[0]?.headers.Authorization).toBe("Bearer synthetic-xai-key");

    // First outbound message must be GA session.update with audio/pcm + tools
    const sessionUpdate = JSON.parse(upstreamSocket.sent[0] ?? "{}") as {
      type: string;
      session: {
        type: string;
        audio: {
          input: { format: { type: string; rate: number }; transcription?: { model: string } };
          output: { format: { type: string; rate: number }; voice?: string };
        };
        tools: unknown[];
      };
    };
    expect(sessionUpdate.type).toBe("session.update");
    expect(sessionUpdate.session.type).toBe("realtime");
    expect(sessionUpdate.session.audio.input.format).toEqual({ type: "audio/pcm", rate: 24_000 });
    expect(sessionUpdate.session.audio.output.format).toEqual({ type: "audio/pcm", rate: 24_000 });
    expect(sessionUpdate.session.audio.output.voice).toBe("ash");
    expect(sessionUpdate.session.tools.length).toBeGreaterThanOrEqual(5);

    // Wire LiveAudioRelay in front of the provider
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

    // Browser PCM16 binary -> provider input_audio_buffer.append (base64)
    await relay.handleMessage(new Uint8Array([1, 2, 3, 4]));
    const audioAppend = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      type: string;
      audio: string;
    };
    expect(audioAppend.type).toBe("input_audio_buffer.append");
    expect(audioAppend.audio).toBe(btoa(String.fromCharCode(1, 2, 3, 4)));

    // Provider audio delta -> browser binary PCM16
    upstreamSocket.emitFixture({
      type: "response.output_audio.delta",
      delta: btoa(String.fromCharCode(9, 8, 7, 6)),
    });
    await Bun.sleep(10);
    expect(browserBinaries).toHaveLength(1);
    expect(Array.from(browserBinaries[0] ?? [])).toEqual([9, 8, 7, 6]);

    // Commentary sends ONLY conversation.item.create; speakable ALSO sends response.create
    const beforeCtxCount = upstreamSocket.sent.length;
    await call.session.appendContext({ channel: "commentary", text: "Silent note" });
    expect(upstreamSocket.sent.length).toBe(beforeCtxCount + 1);
    expect(JSON.parse(upstreamSocket.sent.at(-1) ?? "{}").type).toBe("conversation.item.create");

    await call.session.appendContext({
      channel: "speakable",
      text: "Tell the user it finished",
      correlationId: "msg_9",
    });
    expect(upstreamSocket.sent.length).toBe(beforeCtxCount + 3);
    expect(JSON.parse(upstreamSocket.sent.at(-2) ?? "{}").type).toBe("conversation.item.create");
    expect(JSON.parse(upstreamSocket.sent.at(-1) ?? "{}").type).toBe("response.create");

    // Barge-in: client flush -> provider response.cancel (output_audio_buffer.clear is WebRTC-only in GA)
    await relay.handleMessage(JSON.stringify({ type: "flush" }));
    expect(JSON.parse(upstreamSocket.sent.at(-1) ?? "{}").type).toBe("response.cancel");

    // Provider events -> normalized transcripts, actions, and speech_started -> browser flush
    const events: LiveProviderEvent[] = [];
    call.session.onEvent((ev) => events.push(ev));

    upstreamSocket.emitFixture({
      type: "input_audio_buffer.speech_started",
      item_id: "item_1",
    });
    expect(JSON.parse(browserTexts.at(-1) ?? "{}")).toEqual({ type: "flush" });

    upstreamSocket.emitFixture({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_1",
      transcript: "Cancel the current run",
    });
    upstreamSocket.emitFixture({
      type: "response.function_call_arguments.done",
      response_id: "resp_1",
      call_id: "fn_1",
      name: "cancel_current",
      arguments: "{}",
    });
    upstreamSocket.emitFixture({
      type: "response.done",
      response_id: "resp_1",
    });

    expect(events).toEqual([
      { type: "interrupted", turnId: "item_1" },
      {
        type: "input_transcript",
        text: "Cancel the current run",
        finalized: true,
        turnId: "item_1",
      },
      {
        type: "action",
        action: { kind: "cancel_current" },
        turnId: "resp_1",
        callId: "fn_1",
        batchId: "resp_1",
      },
      { type: "turn_done", turnId: "resp_1" },
    ]);

    relay.close();
    await call.session.close("ended");
  });

  test("verifies self-hosted /v1/realtime (SGLang-Omni framing, loopback without API key, and asymmetric 48kHz <-> 16kHz/24kHz PCM16 resampling)", async () => {
    const wsCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const upstreamSocket = new RecordedRealtimeSocket();

    // SGLang-Omni style local server: loopback ws://127.0.0.1, no API key, no Whisper transcription,
    // 16kHz PCM16 input / 24kHz PCM16 output, with a 48kHz browser client behind LiveAudioRelay.
    const provider = new RealtimeWebSocketProvider({
      baseUrl: "ws://127.0.0.1:8000/v1/realtime",
      model: "Qwen2.5-Omni-7B",
      sampleRate: 24_000,
      inputSampleRate: 16_000,
      inputAudioTranscription: null,
      createWebSocket: (url, opts) => {
        wsCalls.push({ url, headers: opts.headers });
        return upstreamSocket;
      },
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise.",
      sessionId: "local-main",
    });

    expect(wsCalls[0]?.url).toBe("ws://127.0.0.1:8000/v1/realtime?model=Qwen2.5-Omni-7B");
    expect(wsCalls[0]?.headers.Authorization).toBeUndefined();

    const sessionUpdate = JSON.parse(upstreamSocket.sent[0] ?? "{}") as {
      type: string;
      session: {
        audio: {
          input: { format: { type: string; rate: number }; transcription?: unknown };
          output: { format: { type: string; rate: number } };
        };
      };
    };
    expect(sessionUpdate.type).toBe("session.update");
    expect(sessionUpdate.session.audio.input.format).toEqual({ type: "audio/pcm", rate: 16_000 });
    expect(sessionUpdate.session.audio.output.format).toEqual({ type: "audio/pcm", rate: 24_000 });
    expect("transcription" in sessionUpdate.session.audio.input).toBe(false);

    const ticketManager = new LiveAudioTicketManager();
    const issued = await ticketManager.issue({
      sessionId: "local-main",
      callId: call.providerCallId,
      deviceId: "dev_local",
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
      sessionId: "local-main",
      callId: call.providerCallId,
      clientSampleRate: 48_000,
      providerSampleRate: call.sampleRate,
      providerSession: call.session,
      audioSink: call.audioSink,
      audioStream: call.audioStream,
    });
    relay.start();
    await relay.handleMessage(JSON.stringify({ type: "auth", ticket: issued.ticket }));
    expect(JSON.parse(browserTexts[0] ?? "{}")).toEqual({
      type: "ready",
      call_id: call.providerCallId,
      sample_rate: 48_000,
      encoding: "pcm16",
    });

    // Browser sends 48 samples @ 48kHz (96 bytes) -> relay resamples to 24 samples @ 24kHz ->
    // adapter resamples to 16 samples @ 16kHz (32 bytes) for SGLang-Omni input_audio_buffer.append.
    await relay.handleMessage(new Uint8Array(96));
    const audioAppend = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      type: string;
      audio: string;
    };
    expect(audioAppend.type).toBe("input_audio_buffer.append");
    expect(atob(audioAppend.audio).length).toBe(32);

    // SGLang-Omni recorded framing sequence: session.created, response.created, response.audio.delta (24kHz),
    // response.text.delta / response.text.done, response.done.
    const events: LiveProviderEvent[] = [];
    call.session.onEvent((ev) => events.push(ev));

    upstreamSocket.emitFixture({ type: "session.created", session: { id: "sgl_1" } });
    upstreamSocket.emitFixture({ type: "response.created", response: { id: "resp_sgl_1" } });
    // 24 samples @ 24kHz (48 bytes) -> relay upsamples to 48 samples @ 48kHz (96 bytes) for browser
    const pcm24k = new Uint8Array(48);
    let pcm24kBinary = "";
    for (const byte of pcm24k) pcm24kBinary += String.fromCharCode(byte);
    upstreamSocket.emitFixture({
      type: "response.audio.delta",
      response_id: "resp_sgl_1",
      delta: btoa(pcm24kBinary),
    });
    upstreamSocket.emitFixture({
      type: "response.text.delta",
      response_id: "resp_sgl_1",
      delta: "Local ",
    });
    upstreamSocket.emitFixture({
      type: "response.text.done",
      response_id: "resp_sgl_1",
      text: "Local smoke ok.",
    });
    upstreamSocket.emitFixture({
      type: "response.done",
      response_id: "resp_sgl_1",
    });

    await Bun.sleep(10);
    expect(browserBinaries).toHaveLength(1);
    expect(browserBinaries[0]?.byteLength).toBe(96);
    expect(events).toEqual([
      { type: "output_transcript", text: "Local ", finalized: false, turnId: "resp_sgl_1" },
      {
        type: "output_transcript",
        text: "Local smoke ok.",
        finalized: true,
        turnId: "resp_sgl_1",
      },
      { type: "turn_done", turnId: "resp_sgl_1" },
    ]);

    relay.close();
    await call.session.close("ended");
  });

  test("emits fatal error on 4xxx upstream close instead of waiting out disconnect watchdog", async () => {
    const upstreamSocket = new RecordedRealtimeSocket();
    const provider = new RealtimeWebSocketProvider({
      baseUrl: "wss://api.openai.com/v1/realtime",
      apiKey: "synthetic-key",
      model: "gpt-realtime",
      createWebSocket: () => upstreamSocket,
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise.",
      sessionId: "main",
    });

    const events: LiveProviderEvent[] = [];
    call.session.onEvent((ev) => events.push(ev));

    upstreamSocket.close(4000, "invalid_request_error.beta_api_shape_disabled");

    expect(events).toEqual([
      {
        type: "error",
        message: "invalid_request_error.beta_api_shape_disabled",
        code: "4000",
        fatal: true,
      },
    ]);
  });

  test("preserves user-before-assistant transcript order on late async transcription and accumulates deltas", async () => {
    const upstreamSocket = new RecordedRealtimeSocket();
    const provider = new RealtimeWebSocketProvider({
      baseUrl: "wss://api.openai.com/v1/realtime",
      apiKey: "synthetic-key",
      model: "gpt-realtime",
      inputAudioTranscription: { model: "gpt-4o-mini-transcribe" },
      noiseReduction: { type: "near_field" },
      turnDetection: { type: "semantic_vad", eagerness: "auto" },
      createWebSocket: () => upstreamSocket,
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise.",
      voice: "cedar",
      sessionId: "main",
    });

    const sessionUpdate = JSON.parse(upstreamSocket.sent[0] ?? "{}") as {
      session: {
        audio: {
          input: {
            transcription?: { model: string };
            noise_reduction?: { type: string };
            turn_detection?: { type: string; eagerness?: string };
          };
          output: { voice?: string };
        };
      };
    };
    expect(sessionUpdate.session.audio.input.transcription).toEqual({
      model: "gpt-4o-mini-transcribe",
    });
    expect(sessionUpdate.session.audio.input.noise_reduction).toEqual({ type: "near_field" });
    expect(sessionUpdate.session.audio.input.turn_detection).toEqual({
      type: "semantic_vad",
      eagerness: "auto",
    });
    expect(sessionUpdate.session.audio.output.voice).toBe("cedar");

    const emittedTranscripts: Array<{
      call_id: string;
      role: string;
      text: string;
      finalized: boolean;
      turn_id: string;
    }> = [];
    let summaryMarkdown = "";
    const delegatedTasks: string[] = [];

    const controller = new LiveCallController({
      callId: "call_order_1",
      sessionId: "main",
      deviceId: "dev_1",
      transport: "websocket",
      voice: "cedar",
      providerSession: call.session,
      backend: {
        delegate: (input) => {
          delegatedTasks.push(input.task);
          return { disposition: "started" };
        },
        cancelCurrent: () => {},
        cancelSubagent: () => {},
      },
      events: {
        onTranscript: (ev) => emittedTranscripts.push(ev),
      },
      traceSink: {
        appendDelegatedTurn: () => {},
        appendCallSummary: (summary) => {
          summaryMarkdown = summary.markdown;
        },
      },
      idleTimeoutMs: null,
      maxDurationMs: null,
      disconnectTimeoutMs: null,
      meteringIntervalMs: null,
    });
    controller.start();

    // User finishes speaking -> committed reserves item_user_1 and opens user speech turn
    upstreamSocket.emitFixture({ type: "input_audio_buffer.committed", item_id: "item_user_1" });
    // Model calls delegate BEFORE async transcription finishes -> MUST succeed and send silent function_call_output (no double-ack response.create)
    upstreamSocket.emitFixture({
      type: "response.function_call_arguments.done",
      response_id: "resp_fn_1",
      call_id: "call_fn_1",
      name: "delegate",
      arguments: JSON.stringify({ task: "Update notifications.md with Slack channel rule" }),
    });
    await Bun.sleep(10);
    expect(delegatedTasks).toEqual(["Update notifications.md with Slack channel rule"]);
    const toolOut = JSON.parse(upstreamSocket.sent.at(-1) ?? "{}") as {
      type: string;
      item: { type: string; call_id: string; output: string };
    };
    expect(toolOut.type).toBe("conversation.item.create");
    expect(toolOut.item.type).toBe("function_call_output");
    expect(toolOut.item.call_id).toBe("call_fn_1");
    expect(JSON.parse(toolOut.item.output).ok).toBe(true);

    // Assistant streams incremental deltas and finishes BEFORE Whisper completes user transcript
    upstreamSocket.emitFixture({
      type: "response.output_audio_transcript.delta",
      response_id: "resp_1",
      delta: "Yes, ",
    });
    upstreamSocket.emitFixture({
      type: "response.output_audio_transcript.delta",
      response_id: "resp_1",
      delta: "I can hear you.",
    });
    upstreamSocket.emitFixture({
      type: "response.output_audio_transcript.done",
      response_id: "resp_1",
      transcript: "Yes, I can hear you.",
    });
    upstreamSocket.emitFixture({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "item_user_1",
      transcript: "Can you hear me?",
    });

    await Bun.sleep(10);
    await controller.end("ended");

    // Partial output deltas were accumulated cumulatively
    expect(emittedTranscripts.filter((t) => t.role === "assistant")).toEqual([
      {
        call_id: "call_order_1",
        role: "assistant",
        text: "Yes, ",
        finalized: false,
        turn_id: "resp_1",
      },
      {
        call_id: "call_order_1",
        role: "assistant",
        text: "Yes, I can hear you.",
        finalized: false,
        turn_id: "resp_1",
      },
      {
        call_id: "call_order_1",
        role: "assistant",
        text: "Yes, I can hear you.",
        finalized: true,
        turn_id: "resp_1",
      },
    ]);

    // Saved transcript orders User before Assistant despite late transcription completion
    const userIdx = summaryMarkdown.indexOf("- **User:** Can you hear me?");
    const assistantIdx = summaryMarkdown.indexOf("- **Assistant:** Yes, I can hear you.");
    expect(userIdx).toBeGreaterThan(-1);
    expect(assistantIdx).toBeGreaterThan(userIdx);
  });

  test("waits for session.updated when awaitSessionUpdatedMs is configured", async () => {
    const upstreamSocket = new RecordedRealtimeSocket();
    const provider = new RealtimeWebSocketProvider({
      baseUrl: "wss://api.openai.com/v1/realtime",
      apiKey: "synthetic-key",
      model: "gpt-realtime",
      awaitSessionUpdatedMs: 1_000,
      createWebSocket: () => upstreamSocket,
    });

    let resolved = false;
    const callPromise = provider
      .startWebSocketCall({
        instructions: "Be terse.",
        voice: "marin",
        sessionId: "main",
      })
      .then((res) => {
        resolved = true;
        return res;
      });

    await Bun.sleep(15);
    expect(resolved).toBe(false);
    expect(upstreamSocket.sent).toHaveLength(1);

    upstreamSocket.emitFixture({ type: "session.updated", session: { id: "sess_1" } });
    const call = await callPromise;
    expect(resolved).toBe(true);
    await call.session.close("ended");
  });

  test("queues speakable response.create while a response is active, recovers from active-response race, and drops interrupted deltas", async () => {
    const upstreamSocket = new RecordedRealtimeSocket();
    const provider = new RealtimeWebSocketProvider({
      baseUrl: "wss://api.openai.com/v1/realtime",
      apiKey: "synthetic-key",
      model: "gpt-realtime",
      createWebSocket: () => upstreamSocket,
    });

    const call = await provider.startWebSocketCall({
      instructions: "Be concise.",
      voice: "marin",
      sessionId: "main",
    });

    const audioChunks: Uint8Array[] = [];
    const readerDone = (async () => {
      for await (const chunk of call.audioStream) {
        audioChunks.push(chunk);
      }
    })();

    // Server starts response 1; a speakable durable reply arrives before response 1 finishes.
    upstreamSocket.emitFixture({ type: "response.created", response: { id: "resp_1" } });
    await call.session.appendContext({
      channel: "speakable",
      text: "First durable reply",
      correlationId: "msg_1",
    });

    const sentAfterFirst = upstreamSocket.sent.map((raw) => JSON.parse(raw) as { type: string });
    expect(sentAfterFirst.filter((m) => m.type === "response.create")).toHaveLength(0);

    // When response 1 completes, queued response.create for msg_1 is emitted immediately.
    upstreamSocket.emitFixture({ type: "response.done", response: { id: "resp_1" } });
    const responseCreatesAfterDone = upstreamSocket.sent
      .map(
        (raw) =>
          JSON.parse(raw) as {
            type: string;
            response?: { metadata?: { correlation_id?: string } };
          },
      )
      .filter((m) => m.type === "response.create");
    expect(responseCreatesAfterDone).toHaveLength(1);
    expect(responseCreatesAfterDone[0]?.response?.metadata?.correlation_id).toBe("msg_1");

    // Race recovery: server reports conversation_already_has_active_response before response.created.
    upstreamSocket.emitFixture({
      type: "error",
      error: { code: "conversation_already_has_active_response", message: "Active response" },
    });
    upstreamSocket.emitFixture({ type: "response.done", response: { id: "resp_vad" } });
    const responseCreatesAfterRace = upstreamSocket.sent
      .map(
        (raw) =>
          JSON.parse(raw) as {
            type: string;
            response?: { metadata?: { correlation_id?: string } };
          },
      )
      .filter((m) => m.type === "response.create");
    expect(responseCreatesAfterRace).toHaveLength(2);
    expect(responseCreatesAfterRace[1]?.response?.metadata?.correlation_id).toBe("msg_1");

    // Barge-in clears queued responses and ignores late audio deltas from the interrupted response.
    upstreamSocket.emitFixture({ type: "response.created", response: { id: "resp_2" } });
    await call.session.appendContext({
      channel: "speakable",
      text: "Stale queued reply",
      correlationId: "msg_2",
    });
    upstreamSocket.emitFixture({ type: "input_audio_buffer.speech_started", item_id: "item_2" });
    upstreamSocket.emitFixture({
      type: "response.output_audio.delta",
      response_id: "resp_2",
      delta: btoa(String.fromCharCode(1, 2, 3, 4)),
    });
    upstreamSocket.emitFixture({ type: "response.done", response: { id: "resp_2" } });

    // Audio from a fresh response after barge-in still plays.
    upstreamSocket.emitFixture({ type: "response.created", response: { id: "resp_3" } });
    upstreamSocket.emitFixture({
      type: "response.output_audio.delta",
      response_id: "resp_3",
      delta: btoa(String.fromCharCode(5, 6, 7, 8)),
    });

    await Bun.sleep(10);
    await call.session.close("ended");
    await readerDone;

    expect(audioChunks).toHaveLength(1);
    expect(Array.from(audioChunks[0] ?? [])).toEqual([5, 6, 7, 8]);
    const finalCreates = upstreamSocket.sent
      .map(
        (raw) =>
          JSON.parse(raw) as {
            type: string;
            response?: { metadata?: { correlation_id?: string } };
          },
      )
      .filter((m) => m.type === "response.create");
    expect(finalCreates.map((m) => m.response?.metadata?.correlation_id)).toEqual([
      "msg_1",
      "msg_1",
    ]);
  });
});
