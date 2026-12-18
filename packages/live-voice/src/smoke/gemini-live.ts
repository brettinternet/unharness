import { LiveAudioTicketManager } from "@unharness/protocol/server";
import {
  DEFAULT_GEMINI_LIVE_BASE_URL,
  DEFAULT_GEMINI_LIVE_MODEL,
  GeminiLiveProvider,
  type GeminiLiveSession,
} from "../adapters/gemini-live";
import { LiveAudioRelay } from "../audio-relay";
import type { LiveProviderEvent } from "../provider";

const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
if (!apiKey) {
  console.error(
    "Missing API key. Set GEMINI_API_KEY (or GOOGLE_API_KEY) and optional GEMINI_LIVE_MODEL / GEMINI_LIVE_VOICE / GEMINI_LIVE_BASE_URL to run smoke:gemini-live.",
  );
  process.exit(1);
}

const baseUrl = process.env.GEMINI_LIVE_BASE_URL || DEFAULT_GEMINI_LIVE_BASE_URL;
const model = process.env.GEMINI_LIVE_MODEL || DEFAULT_GEMINI_LIVE_MODEL;
const voice = process.env.GEMINI_LIVE_VOICE || "Aoede";

let latestResumptionHandle: string | undefined;
const provider = new GeminiLiveProvider({
  apiKey,
  baseUrl,
  model,
  onResumptionHandle: (handle) => {
    latestResumptionHandle = handle;
  },
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 15_000);

try {
  const result = await provider.startWebSocketCall({
    instructions: "You are a smoke-test assistant. Reply briefly with 'smoke ok'.",
    voice,
    sessionId: "smoke-gemini-live",
    signal: controller.signal,
  });

  const events: LiveProviderEvent[] = [];
  const sentFrames: string[] = [];
  let audioBytesRelayed = 0;

  const ticketManager = new LiveAudioTicketManager();
  const ticket = await ticketManager.issue({
    sessionId: "smoke-gemini-live",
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
    sessionId: "smoke-gemini-live",
    callId: result.providerCallId,
    clientSampleRate: 24_000,
    providerSampleRate: result.sampleRate,
    providerSession: result.session,
    audioSink: result.audioSink,
    audioStream: result.audioStream,
  });
  relay.start();
  await relay.handleMessage(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
  // Send 20ms of silent 24kHz mono PCM16 through the relay (adapter resamples 24kHz -> 16kHz).
  await relay.handleMessage(new Uint8Array(960));

  const unsub = result.session.onEvent((event) => {
    events.push(event);
  });

  await result.session.appendContext({
    channel: "commentary",
    text: "Smoke test silent background context.",
  });
  await result.session.appendContext({
    channel: "speakable",
    text: "Say smoke ok.",
  });

  await new Promise((resolve) => setTimeout(resolve, 4_000));
  unsub();
  relay.close(1000, "smoke_complete");
  await result.session.close("smoke_complete");

  const sessionHandle =
    latestResumptionHandle ?? (result.session as GeminiLiveSession).getResumptionHandle();

  console.log(
    JSON.stringify({
      ok: true,
      adapter: "gemini-live",
      model,
      providerCallId: result.providerCallId,
      relayReady: sentFrames.some((f) => f.includes('"type":"ready"')),
      audioBytesRelayed,
      eventsObserved: events.length,
      resumptionHandleReceived: Boolean(sessionHandle),
    }),
  );
} finally {
  clearTimeout(timeout);
}
