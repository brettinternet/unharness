# `@unharness/live-voice`

Provider-agnostic Live Voice controller, backend WebSocket audio relay, and realtime voice
provider adapters for Unharness (`usp/1`).

## Providers

| Provider                    | Transport             | Wire Protocol                       | Primary Use                                  |
| --------------------------- | --------------------- | ----------------------------------- | -------------------------------------------- |
| `GptLiveProvider`           | `webrtc`              | OpenAI GPT-Live SDP + sideband WS   | Direct browser WebRTC + backend sideband     |
| `GeminiLiveProvider`        | `websocket`           | Google Gemini `BidiGenerateContent` | Non-OpenAI realtime WS + session resumption  |
| `RealtimeWebSocketProvider` | `websocket`           | OpenAI `/v1/realtime`-compatible WS | OpenAI WS, xAI Grok Voice, self-hosted local |
| `FakeLiveVoiceProvider`     | `webrtc`, `websocket` | In-memory deterministic harness     | CI unit and conformance tests                |

All WebSocket providers pair with `LiveAudioRelay`, which authenticates the browser using a
single-use `audio_ticket` as the first JSON frame (5-second timeout, close code `4401` on
failure) and resamples mono signed 16-bit little-endian PCM (`pcm16`) between the browser and
provider sample rates.

---

## Backend Contract (`LiveCallBackendBridge`)

`answerQuestion` must reject (throw) when the answer was not recorded, for example because the
question is closed or expired or the answer is invalid. On a rejection, or when the method is not
provided, the voice model receives `ok: false` and is told to have the user answer on screen.

When the answer was recorded but the turn that should follow it did not start, resolve
`answerQuestion` with `{ followUpStarted: false }` instead of rejecting. The voice model receives
`ok: true` with a fixed message saying so, so it neither asks again nor promises a result. Resolving
with nothing means the answer was recorded.

Any
other backend action that throws is also reported as `ok: false`. Backend error text is never
forwarded to the voice model, and the call continues.

Both action-result adapters report the failure as the call's result:

- `RealtimeWebSocketProvider` sends a `function_call_output` and requests a response.
- `GeminiLiveProvider` sends the call's `FunctionResponse` with `scheduling: "WHEN_IDLE"`, so the
  model mentions it once it is idle.

An adapter without an action-result channel (`GptLiveProvider`) gets the same message as silent
context.

After an action fails or is rejected, the same kind of action is rejected until the user speaks
again (`delegate` and `steer` are one kind), so a model cannot loop on a failing backend. Other
kinds still run. Calls the model issued together (`batchId` on the action event: one Gemini
`toolCall`, one Realtime response) are one request and all run; `GptLiveProvider` has no such
grouping. Repeated rejections are sent without requesting speech. New speech means either a provider
turn id not seen before, or both a barge-in interruption and user transcript text, in either order.
An interruption from before a new turn id does not count again, text from before the last action that
ran does not count, and a cancelled tool call alone is not a barge-in. So a late piece or late
transcript of an utterance does not lift the block, unless an interruption (even one with no words)
also arrives after its turn id was counted. The Gemini id advances only on `turnComplete`: a
transcript piece arriving after it counts as new, and speech that gets neither it nor an interruption
keeps the earlier id and stays blocked. A GPT-Live event without `turn_id` or `response_id` also
counts as new. A failure reported after the user has spoken again does not block the new request.

When `delegate` throws, the staged context it was given stays staged, in order, for the next
delegation. Items the user removed in the meantime stay removed. Two cases are not covered:
removing an item while a delegation that then succeeds is running is too late, and a model transfer
while a delegation that then fails is running loses that staged context.

---

## Gemini Live (`GeminiLiveProvider`)

Connects to Google's `BidiGenerateContent` WebSocket API over `transport: "websocket"`.

### Configuration

```ts
import { GeminiLiveProvider } from "@unharness/live-voice";

const provider = new GeminiLiveProvider({
    apiKey: process.env.GEMINI_API_KEY,
    // Optional overrides:
    model: "models/gemini-2.5-flash-native-audio-preview-12-2025",
    baseUrl:
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
    inputSampleRate: 16_000,
    outputSampleRate: 24_000,
    autoResume: true,
    onResumptionHandle: (handle) => {
        // Optional: persist for reconnect across server restarts
    },
});
```

### Wire Mapping & Sample Rates

- **Audio sample rates:** Gemini Live expects **16 kHz** mono PCM16 input (`realtimeInput.audio`,
  `mimeType: "audio/pcm;rate=16000"`) and emits **24 kHz** mono PCM16 output
  (`serverContent.modelTurn.parts[].inlineData`). `startWebSocketCall()` advertises
  `sampleRate: 24_000` to `LiveAudioRelay` so output audio streams natively without extra
  resampling, while `audioSink.write()` resamples 24 kHz -> 16 kHz on ingest.
- **Async tool calls:** Tool declarations use `behavior: "NON_BLOCKING"`. Before emitting an
  `action` event, any buffered `inputTranscription` is flushed as finalized so
  `LiveCallController` enforces finalized-user-speech-only delegation.
- **Action results:** Each call gets one `toolResponse`, sent when the controller knows the outcome;
  the `NON_BLOCKING` model keeps talking until then. Failures and `status` results use
  `scheduling: "WHEN_IDLE"`, other successes `"SILENT"`. A call cancelled by
  `toolCallCancellation` or issued on a connection that `goAway` replaced is not answered: its
  outcome is sent as silent `clientContent` instead. Results that arrive during a reconnect wait
  for it to finish.
  Synchronous-only models such as `gemini-3.1-flash-live-preview` pause until `delegate` returns.
  A call without an `id` gets no `toolResponse`; its outcome is reported as `clientContent`.
- **Context channels:** `commentary` sends `clientContent` with `turnComplete: false` (silent
  context update); `speakable` sends `clientContent` with `turnComplete: true` (triggers spoken
  narration). Model `thought: true` parts are ignored.
- **Barge-in:** `serverContent.interrupted: true` clears queued output audio and emits
  `{ type: "interrupted" }` (which causes `LiveAudioRelay` to send `{ type: "flush" }` to the
  browser). Client `flush` clears queued output audio and sends `realtimeInput.audioStreamEnd`.
- **Session resumption:** Tracks `sessionResumptionUpdate.newHandle` and, when `autoResume` is
  enabled (default `true`), transparently opens a replacement WebSocket on `goAway` using
  `setup.sessionResumption.handle` without dropping the call. Gemini issues no resumption handle
  while a function call is executing, so a `goAway` while `delegate` is pending can disconnect.

### Live Smoke Test

```sh
GEMINI_API_KEY=... bun run --cwd packages/live-voice smoke:gemini-live
```

Optional environment variables: `GOOGLE_API_KEY` (fallback), `GEMINI_LIVE_MODEL`,
`GEMINI_LIVE_VOICE` (default `Aoede`), `GEMINI_LIVE_BASE_URL`.

### Security Boundaries (Gemini Live)

- **Header-only credentials:** `GeminiLiveProvider` sends `apiKey` exclusively in the
  `x-goog-api-key` WebSocket handshake header (or `Authorization` via `headers` for OAuth/Vertex).
  Credentials are never placed in URL query strings and never sent to the browser.
- **Third-party audio egress:** Audio and injected voice context leave the operator's host to
  Google's Gemini endpoint. Use `createDefaultLiveContextPolicy()` so raw tool stdout/stderr is
  never injected and untrusted content is framed before reaching the model.
- **Screen-only approvals:** `LiveCallController` rejects any spoken `approve` action regardless
  of provider; approvals remain bound to the on-screen JCS argument hash.

---

## Self-Hosted `/v1/realtime` (SGLang-Omni, PersonaPlex-7B, Moshi)

`RealtimeWebSocketProvider` + `LiveAudioRelay` support local OpenAI-Realtime-compatible
`/v1/realtime` servers with no GPU required in CI.

### Configuration

```ts
import { RealtimeWebSocketProvider } from "@unharness/live-voice";

const provider = new RealtimeWebSocketProvider({
    baseUrl: "ws://127.0.0.1:8000/v1/realtime",
    model: "Qwen2.5-Omni-7B", // optional
    sampleRate: 24_000, // provider output PCM16 rate
    inputSampleRate: 16_000, // optional: set when input rate differs from output rate
    inputAudioTranscription: null, // omit whisper-1 for self-hosted servers without Whisper
});
```

### Sample-Rate Resampling Matrix

| Local Server Profile                            | `sampleRate` | `inputSampleRate`  | Browser (48 kHz) Path                                                          |
| ----------------------------------------------- | ------------ | ------------------ | ------------------------------------------------------------------------------ |
| Symmetric 24 kHz (Moshi / PersonaPlex-7B)       | `24_000`     | `24_000` (default) | Relay resamples 48 kHz <-> 24 kHz                                              |
| Symmetric 16 kHz                                | `16_000`     | `16_000` (default) | Relay resamples 48 kHz <-> 16 kHz                                              |
| Asymmetric 16 kHz in / 24 kHz out (SGLang-Omni) | `24_000`     | `16_000`           | Ingest: 48 kHz -> 24 kHz (relay) -> 16 kHz (adapter); Egress: 24 kHz -> 48 kHz |

`RealtimeWebSocketProvider` accepts both OpenAI Realtime transcript frames
(`response.audio_transcript.*`, `response.output_audio_transcript.*`) and text-delta frames
emitted by self-hosted stacks (`response.text.delta` / `response.text.done`,
`response.output_text.delta` / `response.output_text.done`).

### Live Smoke Test

Start your local `/v1/realtime` server (SGLang-Omni, PersonaPlex-7B, or a Moshi Realtime shim),
then run:

```sh
LOCAL_REALTIME_URL=ws://127.0.0.1:8000/v1/realtime \
  bun run --cwd packages/live-voice smoke:local-realtime
```

Optional environment variables:

- `LOCAL_REALTIME_MODEL` — appended as `?model=...`
- `LOCAL_REALTIME_VOICE` — sent in `session.update`
- `LOCAL_REALTIME_API_KEY` — optional `Authorization: Bearer ...` header when fronted by a proxy
- `LOCAL_REALTIME_SAMPLE_RATE` — provider output PCM16 rate in Hz (default `24000`)
- `LOCAL_REALTIME_INPUT_SAMPLE_RATE` — provider input PCM16 rate in Hz (defaults to output rate)
- `LOCAL_REALTIME_CLIENT_SAMPLE_RATE` — simulated browser rate in Hz (default `48000`)

### Security Boundaries (Self-Hosted `/v1/realtime`)

- **Loopback or private mesh only:** Bind local model servers to `127.0.0.1` (or a private
  tailnet interface). Never expose an unauthenticated plaintext `ws://` `/v1/realtime` endpoint
  on `0.0.0.0` or a shared LAN.
- **No direct browser access:** Browsers always connect to the Unharness backend `LiveAudioRelay`
  over HTTPS/WSS using a single-use first-frame `audio_ticket` (never query-string tokens); only
  the backend connects to the local model server.
- **Cross-host hops require TLS + auth:** If the model server runs on a separate GPU host, use
  `wss://` (or an encrypted tailnet tunnel) and configure `apiKey` (sent via
  `Authorization: Bearer`) on the reverse proxy.
- **Same controller invariants:** Local voice models are still untrusted with respect to tool
  execution and approvals—`LiveCallController` enforces finalized-user-speech action gating and
  screen-only approvals identically to cloud providers.
