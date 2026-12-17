import { describe, expect, test } from "bun:test";
import { LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED } from "@unharness/protocol";
import { LiveAudioTicketManager } from "@unharness/protocol/server";
import { FakeLiveVoiceProvider, LiveAudioRelay, resamplePcm16Mono } from "../index";

function createMockSocket() {
  const texts: string[] = [];
  const binaries: Uint8Array[] = [];
  const closes: Array<{ code?: number; reason?: string }> = [];
  return {
    texts,
    binaries,
    closes,
    socket: {
      sendText: (t: string) => texts.push(t),
      sendBinary: (b: Uint8Array) => binaries.push(new Uint8Array(b)),
      close: (code?: number, reason?: string) => closes.push({ code, reason }),
    },
  };
}

describe("resamplePcm16Mono", () => {
  test("passes through identical sample rates and resamples 48kHz <-> 24kHz cleanly", () => {
    const samples48 = new Int16Array(48);
    for (let i = 0; i < 48; i += 1) {
      samples48[i] = i * 100;
    }
    const bytes48 = new Uint8Array(samples48.buffer);
    expect(resamplePcm16Mono(bytes48, 48_000, 48_000)).toBe(bytes48);

    const downsampled = resamplePcm16Mono(bytes48, 48_000, 24_000);
    expect(downsampled.byteLength).toBe(48); // 24 samples * 2 bytes

    const upsampled = resamplePcm16Mono(downsampled, 24_000, 48_000);
    expect(upsampled.byteLength).toBe(96); // 48 samples * 2 bytes
  });
});

describe("LiveAudioRelay", () => {
  test("closes unauthenticated sockets after timeout with 4401 and rejects binary frames before auth", async () => {
    const provider = new FakeLiveVoiceProvider();
    const ticketManager = new LiveAudioTicketManager();
    const ws = await provider.startWebSocketCall({ instructions: "test", sessionId: "main" });

    // Timeout case
    const mock1 = createMockSocket();
    const relay1 = new LiveAudioRelay({
      socket: mock1.socket,
      ticketManager,
      sessionId: "main",
      callId: "call_t1",
      clientSampleRate: 24_000,
      providerSampleRate: 24_000,
      providerSession: ws.session,
      audioSink: ws.audioSink,
      audioStream: ws.audioStream,
      authTimeoutMs: 20,
    });
    relay1.start();
    await Bun.sleep(40);
    expect(relay1.isClosed()).toBe(true);
    expect(mock1.closes[0]?.code).toBe(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED);

    // Binary before auth case
    const mock2 = createMockSocket();
    const relay2 = new LiveAudioRelay({
      socket: mock2.socket,
      ticketManager,
      sessionId: "main",
      callId: "call_t2",
      clientSampleRate: 24_000,
      providerSampleRate: 24_000,
      providerSession: ws.session,
      audioSink: ws.audioSink,
      audioStream: ws.audioStream,
      authTimeoutMs: 5_000,
    });
    relay2.start();
    await relay2.handleMessage(new Uint8Array([1, 2, 3, 4]));
    expect(relay2.isClosed()).toBe(true);
    expect(mock2.closes[0]?.code).toBe(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED);
  });

  test("authenticates once with single-use ticket, resamples audio both directions, and handles mute/flush/ping", async () => {
    const provider = new FakeLiveVoiceProvider({ sampleRate: 16_000 });
    const ticketManager = new LiveAudioTicketManager();
    const ws = await provider.startWebSocketCall({ instructions: "test", sessionId: "main" });
    const fakeSession = provider.getLatestSession();
    if (!fakeSession) throw new Error("Expected fakeSession");

    const issued = await ticketManager.issue({
      sessionId: "main",
      callId: "call_ok",
      deviceId: "dev_1",
    });

    const mock = createMockSocket();
    const relay = new LiveAudioRelay({
      socket: mock.socket,
      ticketManager,
      sessionId: "main",
      callId: "call_ok",
      clientSampleRate: 24_000,
      providerSampleRate: 16_000,
      providerSession: ws.session,
      audioSink: ws.audioSink,
      audioStream: ws.audioStream,
      authTimeoutMs: 5_000,
    });
    relay.start();

    await relay.handleMessage(JSON.stringify({ type: "auth", ticket: issued.ticket }));
    expect(relay.isAuthenticated()).toBe(true);
    expect(JSON.parse(mock.texts[0] ?? "{}")).toEqual({
      type: "ready",
      call_id: "call_ok",
      sample_rate: 24_000,
      encoding: "pcm16",
    });

    // Client -> provider audio (24 samples @ 24kHz -> 16 samples @ 16kHz = 32 bytes)
    await relay.handleMessage(new Uint8Array(48));
    expect(fakeSession.receivedAudioChunks).toHaveLength(1);
    expect(fakeSession.receivedAudioChunks[0]?.byteLength).toBe(32);

    // Mute suppresses client binary audio
    await relay.handleMessage(JSON.stringify({ type: "mute", muted: true }));
    await relay.handleMessage(new Uint8Array(48));
    expect(fakeSession.receivedAudioChunks).toHaveLength(1);
    expect(fakeSession.muteHistory).toEqual([true]);

    // Client barge-in flush
    await relay.handleMessage(JSON.stringify({ type: "flush" }));
    expect(fakeSession.flushCount).toBeGreaterThanOrEqual(1);

    // Ping -> pong
    await relay.handleMessage(JSON.stringify({ type: "ping", ts: "2026-12-17T20:00:00.000Z" }));
    expect(JSON.parse(mock.texts.at(-1) ?? "{}")).toEqual({
      type: "pong",
      ts: "2026-12-17T20:00:00.000Z",
    });

    // Provider -> client audio (16 samples @ 16kHz -> 24 samples @ 24kHz = 48 bytes)
    fakeSession.pushOutputAudio(new Uint8Array(32));
    await Bun.sleep(10);
    expect(mock.binaries).toHaveLength(1);
    expect(mock.binaries[0]?.byteLength).toBe(48);

    // Provider interrupted -> server sends flush to browser
    fakeSession.emit({ type: "interrupted", turnId: "t_1" });
    expect(JSON.parse(mock.texts.at(-1) ?? "{}")).toEqual({ type: "flush" });

    // Reusing the same ticket on a second socket fails with 4401
    const mockReplay = createMockSocket();
    const relayReplay = new LiveAudioRelay({
      socket: mockReplay.socket,
      ticketManager,
      sessionId: "main",
      callId: "call_ok",
      clientSampleRate: 24_000,
      providerSampleRate: 16_000,
      providerSession: ws.session,
      audioSink: ws.audioSink,
      audioStream: ws.audioStream,
    });
    relayReplay.start();
    await relayReplay.handleMessage(JSON.stringify({ type: "auth", ticket: issued.ticket }));
    expect(mockReplay.closes[0]?.code).toBe(LIVE_AUDIO_WS_CLOSE_UNAUTHORIZED);

    relay.close();
  });
});
