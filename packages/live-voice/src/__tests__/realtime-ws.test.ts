import { describe, expect, test } from "bun:test";
import { LiveAudioTicketManager } from "@unharness/protocol/server";
import {
  type AdapterWebSocketLike,
  LiveAudioRelay,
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

    // First outbound message must be session.update with pcm16 + tools
    const sessionUpdate = JSON.parse(upstreamSocket.sent[0] ?? "{}") as {
      type: string;
      session: { input_audio_format: string; output_audio_format: string; tools: unknown[] };
    };
    expect(sessionUpdate.type).toBe("session.update");
    expect(sessionUpdate.session.input_audio_format).toBe("pcm16");
    expect(sessionUpdate.session.output_audio_format).toBe("pcm16");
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

    // Barge-in: client flush -> provider response.cancel + output_audio_buffer.clear
    await relay.handleMessage(JSON.stringify({ type: "flush" }));
    expect(JSON.parse(upstreamSocket.sent.at(-2) ?? "{}").type).toBe("response.cancel");
    expect(JSON.parse(upstreamSocket.sent.at(-1) ?? "{}").type).toBe("output_audio_buffer.clear");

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
      { type: "action", action: { kind: "cancel_current" }, turnId: "resp_1", callId: "fn_1" },
      { type: "turn_done", turnId: "resp_1" },
    ]);

    relay.close();
    await call.session.close("ended");
  });
});
