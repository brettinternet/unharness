import { GptLiveProvider } from "../adapters/gpt-live";
import type { LiveProviderEvent } from "../provider";

const apiKey = process.env.GPT_LIVE_API_KEY || process.env.OPENAI_API_KEY;
if (!apiKey) {
  console.error(
    "Missing API key. Set GPT_LIVE_API_KEY (or OPENAI_API_KEY) and optional GPT_LIVE_BASE_URL / GPT_LIVE_MODEL to run smoke:gpt-live.",
  );
  process.exit(1);
}

const baseUrl = process.env.GPT_LIVE_BASE_URL || "https://api.openai.com";
const model = process.env.GPT_LIVE_MODEL || undefined;
const voice = process.env.GPT_LIVE_VOICE || "ash";

// Minimal valid WebRTC SDP offer with ICE/DTLS attributes for smoke handshake
const sdpOffer = [
  "v=0",
  "o=- 4611731400430051336 2 IN IP4 127.0.0.1",
  "s=-",
  "t=0 0",
  "a=group:BUNDLE 0",
  "a=msid-semantic: WMS",
  "m=audio 9 UDP/TLS/RTP/SAVPF 111",
  "c=IN IP4 0.0.0.0",
  "a=rtcp:9 IN IP4 0.0.0.0",
  "a=ice-ufrag:unh1",
  "a=ice-pwd:unharnesssmokeicepassword123456",
  "a=ice-options:trickle",
  "a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF",
  "a=setup:actpass",
  "a=mid:0",
  "a=sendrecv",
  "a=rtcp-mux",
  "a=rtpmap:111 opus/48000/2",
  "a=fmtp:111 minptime=10;useinbandfec=1",
  "",
].join("\r\n");

const provider = new GptLiveProvider({
  apiKey,
  baseUrl,
  model,
});

const controller = new AbortController();
const timeout = setTimeout(() => controller.abort(), 15_000);

try {
  const result = await provider.startWebRtcCall({
    sdpOffer,
    instructions: "You are a smoke-test assistant. Reply briefly with 'smoke ok'.",
    voice,
    sessionId: "smoke-gpt-live",
    signal: controller.signal,
  });

  const events: LiveProviderEvent[] = [];
  const unsub = result.session.onEvent((event) => {
    events.push(event);
  });

  await result.session.appendContext({
    channel: "commentary",
    text: "Smoke test background context.",
  });
  await result.session.appendContext({
    channel: "speakable",
    text: "Say smoke ok.",
  });

  await new Promise((resolve) => setTimeout(resolve, 3_000));
  unsub();
  await result.session.close("smoke_complete");

  console.log(
    JSON.stringify({
      ok: true,
      adapter: "gpt-live",
      providerCallId: result.providerCallId,
      sdpAnswerLength: result.sdpAnswer.length,
      eventsObserved: events.length,
    }),
  );
} finally {
  clearTimeout(timeout);
}
