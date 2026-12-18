import { LiveAudioTicketManager } from "@unharness/protocol/server";
import { DEFAULT_REALTIME_SAMPLE_RATE, RealtimeWebSocketProvider } from "../adapters/realtime-ws";
import { LiveAudioRelay } from "../audio-relay";
import type { LiveProviderEvent } from "../provider";

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim().length === 0) {
    return fallback;
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0) {
    console.error(`Invalid ${name}: "${raw}". Expected a positive integer sample rate in Hz.`);
    process.exit(1);
  }
  return value;
}

const baseUrl = process.env.LOCAL_REALTIME_URL || "ws://127.0.0.1:8000/v1/realtime";
let parsedUrl: URL;
try {
  parsedUrl = new URL(baseUrl);
} catch {
  console.error(
    `Invalid LOCAL_REALTIME_URL: "${baseUrl}". Expected a ws:// or wss:// /v1/realtime URL.`,
  );
  process.exit(1);
}

if (parsedUrl.protocol !== "ws:" && parsedUrl.protocol !== "wss:") {
  console.error(
    `Unsupported protocol "${parsedUrl.protocol}" in LOCAL_REALTIME_URL. Use ws:// (loopback/tailnet) or wss://.`,
  );
  process.exit(1);
}

const isLoopback =
  parsedUrl.hostname === "127.0.0.1" ||
  parsedUrl.hostname === "localhost" ||
  parsedUrl.hostname === "::1" ||
  parsedUrl.hostname === "[::1]";

if (parsedUrl.protocol === "ws:" && !isLoopback) {
  console.warn(
    `Warning: connecting over plaintext ws:// to non-loopback host "${parsedUrl.hostname}". Bind local Realtime servers to 127.0.0.1 or use wss:// / tailnet transport.`,
  );
}

const sampleRate = parsePositiveInt(
  process.env.LOCAL_REALTIME_SAMPLE_RATE,
  DEFAULT_REALTIME_SAMPLE_RATE,
  "LOCAL_REALTIME_SAMPLE_RATE",
);
const inputSampleRate = process.env.LOCAL_REALTIME_INPUT_SAMPLE_RATE
  ? parsePositiveInt(
      process.env.LOCAL_REALTIME_INPUT_SAMPLE_RATE,
      sampleRate,
      "LOCAL_REALTIME_INPUT_SAMPLE_RATE",
    )
  : sampleRate;
const clientSampleRate = parsePositiveInt(
  process.env.LOCAL_REALTIME_CLIENT_SAMPLE_RATE,
  48_000,
  "LOCAL_REALTIME_CLIENT_SAMPLE_RATE",
);

const model = process.env.LOCAL_REALTIME_MODEL || undefined;
const voice = process.env.LOCAL_REALTIME_VOICE || undefined;
const apiKey = process.env.LOCAL_REALTIME_API_KEY || undefined;

const provider = new RealtimeWebSocketProvider({
  baseUrl,
  apiKey,
  model,
  sampleRate,
  inputSampleRate,
  inputAudioTranscription: null,
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 15_000);

try {
  const result = await provider.startWebSocketCall({
    instructions: "You are a local Realtime smoke-test assistant. Reply briefly with 'smoke ok'.",
    voice,
    sessionId: "smoke-local-realtime",
    signal: controller.signal,
  });

  const events: LiveProviderEvent[] = [];
  const sentFrames: string[] = [];
  let audioBytesRelayed = 0;

  const ticketManager = new LiveAudioTicketManager();
  const ticket = await ticketManager.issue({
    sessionId: "smoke-local-realtime",
    callId: result.providerCallId,
    deviceId: "smoke-device",
  });

  const relay = new LiveAudioRelay({
    socket: {
      sendText: (text) => sentFrames.push(text),
      sendBinary: (bytes) => {
        audioBytesRelayed += bytes.byteLength;
      },
      close: () => {},
    },
    ticketManager,
    sessionId: "smoke-local-realtime",
    callId: result.providerCallId,
    clientSampleRate,
    providerSampleRate: result.sampleRate,
    providerSession: result.session,
    audioSink: result.audioSink,
    audioStream: result.audioStream,
  });
  relay.start();
  await relay.handleMessage(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
  // Send 20ms of silent mono PCM16 at clientSampleRate to exercise relay + adapter resampling.
  const silentFrameBytes = Math.round((clientSampleRate / 50) * 2);
  await relay.handleMessage(new Uint8Array(silentFrameBytes));

  const unsub = result.session.onEvent((event) => {
    events.push(event);
  });

  await result.session.appendContext({
    channel: "commentary",
    text: "Local Realtime smoke test background context.",
  });
  await result.session.appendContext({
    channel: "speakable",
    text: "Say smoke ok.",
  });

  await new Promise((resolve) => setTimeout(resolve, 4_000));
  unsub();
  relay.close(1000, "smoke_complete");
  await result.session.close("smoke_complete");

  console.log(
    JSON.stringify({
      ok: true,
      adapter: "local-realtime",
      baseUrl,
      clientSampleRate,
      providerSampleRate: result.sampleRate,
      inputSampleRate,
      providerCallId: result.providerCallId,
      relayReady: sentFrames.some((f) => f.includes('"type":"ready"')),
      audioBytesRelayed,
      eventsObserved: events.length,
    }),
  );
} catch (err) {
  console.error(
    `Failed to run smoke:local-realtime against ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
  );
  console.error(
    "Start a local /v1/realtime server (e.g. SGLang-Omni, PersonaPlex-7B, or Moshi) or set LOCAL_REALTIME_URL.",
  );
  process.exit(1);
} finally {
  clearTimeout(timeout);
}
