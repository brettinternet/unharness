import { LiveAudioTicketManager } from "@unharness/protocol/server";
import { RealtimeWebSocketProvider } from "../adapters/realtime-ws";
import { LiveAudioRelay } from "../audio-relay";
import type { LiveProviderEvent } from "../provider";

const apiKey =
  process.env.REALTIME_WS_API_KEY || process.env.OPENAI_API_KEY || process.env.XAI_API_KEY;
const baseUrl =
  process.env.REALTIME_WS_BASE_URL ||
  (process.env.XAI_API_KEY && !process.env.OPENAI_API_KEY
    ? "wss://api.x.ai/v1/realtime"
    : "wss://api.openai.com/v1/realtime");

if (!apiKey && !baseUrl.startsWith("ws://127.0.0.1") && !baseUrl.startsWith("ws://localhost")) {
  console.error(
    "Missing API key. Set REALTIME_WS_API_KEY (or OPENAI_API_KEY / XAI_API_KEY) and optional REALTIME_WS_BASE_URL / REALTIME_WS_MODEL to run smoke:realtime-ws.",
  );
  process.exit(1);
}

const model =
  process.env.REALTIME_WS_MODEL ||
  (baseUrl.includes("api.openai.com") ? "gpt-realtime" : undefined);
const voice = process.env.REALTIME_WS_VOICE || "ash";

const provider = new RealtimeWebSocketProvider({
  baseUrl,
  apiKey,
  model,
  headers: baseUrl.includes("api.openai.com") ? { "OpenAI-Beta": "realtime=v1" } : undefined,
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 15_000);

try {
  const result = await provider.startWebSocketCall({
    instructions: "You are a smoke-test assistant. Reply briefly with 'smoke ok'.",
    voice,
    sessionId: "smoke-realtime-ws",
    signal: controller.signal,
  });

  const events: LiveProviderEvent[] = [];
  const sentFrames: string[] = [];
  let audioBytesRelayed = 0;

  const ticketManager = new LiveAudioTicketManager();
  const ticket = await ticketManager.issue({
    sessionId: "smoke-realtime-ws",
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
    sessionId: "smoke-realtime-ws",
    callId: result.providerCallId,
    clientSampleRate: 24_000,
    providerSampleRate: result.sampleRate,
    providerSession: result.session,
    audioSink: result.audioSink,
    audioStream: result.audioStream,
  });
  relay.start();
  await relay.handleMessage(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
  // Send 20ms of silent 24kHz mono PCM16 through the relay
  await relay.handleMessage(new Uint8Array(960));

  const unsub = result.session.onEvent((event) => {
    events.push(event);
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
      adapter: "realtime-ws",
      baseUrl,
      providerCallId: result.providerCallId,
      relayReady: sentFrames.some((f) => f.includes('"type":"ready"')),
      audioBytesRelayed,
      eventsObserved: events.length,
    }),
  );
} finally {
  clearTimeout(timeout);
}
