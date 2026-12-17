---
id: UNH-73
title: Design multi-provider Live Voice architecture, USP contract, and iOS audio spike
status: done
priority: high
labels: [protocol, security, voice, ux]
milestone: m6-live-voice
related: [UNH-68, UNH-16, UNH-25]
rank: 0h
created: 2026-12-17T18:05:08Z
updated: 2026-12-17T21:23:26Z
---

Design a provider-agnostic **Live Voice** architecture for Unharness where a fast, full-duplex realtime voice model acts as the conversational front stage and delegates memory, tools, artifacts, and durable work to the backend's durable agent—similar to `pi-live-codex`, while preserving Unharness's thin client, security invariants, and existing review-first `voice_stt` dictation.

This item settles the design for the whole feature. Both audio transports ship end to end (server in UNH-74, client in UNH-75) and the stage closes at the real-device gate in UNH-76. Nothing is deferred to a later slice: decide here, then build once.

### Multi-Provider Strategy (Backend-Owned, Client-Agnostic)

The Unharness client must never hold voice-model API keys, prompts, or provider-specific logic. The backend owns provider selection, credentials, sideband control, and agent orchestration behind two negotiated audio transports:

| Provider Family | Examples | Native Wire Model | USP Client Transport |
| --- | --- | --- | --- |
| **OpenAI GPT-Live API** | `/v1/live/sessions` + sideband `wss://.../attach` | WebRTC + sideband WS (commentary/thinking/instructions append, 3s replay) | `webrtc` (direct edge audio) |
| **OpenAI Realtime API** | `gpt-realtime`, `gpt-realtime-mini` (`/v1/realtime/calls` + `?call_id=...`) | WebRTC + sideband WS, function tools; container-safe API key | `webrtc` (or `websocket`) |
| **OpenAI Codex Live** | `gpt-live-1-codex` (ChatGPT Codex OAuth, `delegation: client`) | WebRTC + sideband WS (alpha consumer endpoint; optional macOS arm64 DeviceCheck attestation caveat) | `webrtc` |
| **Google Gemini Live** | `gemini-live-1`, `gemini-live-duplex-1`, `gemini-2.5-flash` native audio | WebRTC (Live Interactions) or WebSocket (`BidiGenerateContent`), async tool calls + narration + session resumption | `webrtc` or `websocket` |
| **xAI Grok Voice Agent** | `grok-voice-latest` (`grok-voice-3.0`) | OpenAI-Realtime-compatible WebSocket (`wss://api.x.ai/v1/realtime`), custom tools & barge-in | `websocket` (or `webrtc` via media bridge) |
| **Self-Hosted / Local** | NVIDIA PersonaPlex-7B / Moshi (SGLang-Omni `/v1/realtime`), Ultravox / local STT+LLM+TTS via Pipecat | Local WebSocket (`/v1/realtime`) or local WebRTC | `websocket` (strict PQ-TLS) or `webrtc` |

With `webrtc`, media flows from the browser straight to the provider and the backend only brokers the SDP and holds the sideband. With `websocket`, the backend relays audio between a same-origin WebSocket and the provider (or a local model), so audio can stay on the user's own infrastructure.

### Package Boundary

- `@unharness/protocol` holds only the contract: the `live_voice` capability, call lifecycle schemas, the audio ticket and frame schemas, `live.*` event schemas, and conformance checks. `@unharness/protocol/server` gains only the vendor-neutral, security-critical helpers (call registry with the single-call lock, `audio_ticket` issue and verify).
- A new `packages/live-voice` (`@unharness/live-voice`) holds the `LiveVoiceProvider` interface, `LiveCallController`, provider adapters, and a deterministic fake provider. Vendor code never enters the protocol package.

### Additive `usp/1` Contract Shape (Refine in This Item)

- **`GET /usp/v1/info` capability:**
  `capabilities.live_voice: { transports: ("webrtc" | "websocket")[], voices?: { id: string, label: string }[], default_voice?: string, context_staging?: boolean }`. A backend lists only the transports its operator enabled.
- **Call lifecycle (requires `read` + `send` scopes, cookie Origin/CSRF checks, `idempotency_key` on create):**
  - `POST /usp/v1/sessions/:id/live/calls` with `{ idempotency_key, transport, voice?, sdp_offer? }` starts or resumes a call. For `webrtc` it returns `{ call_id, transport: "webrtc", sdp_answer, expires_at? }`. For `websocket` it returns `{ call_id, transport: "websocket", audio_path, audio_ticket, sample_rate, encoding }`.
  - `POST /usp/v1/sessions/:id/live/calls/:call_id/context` stages silent reference context (typed or pasted notes, image attachments) attached to the next spoken delegation without starting a turn.
  - `DELETE /usp/v1/sessions/:id/live/calls/:call_id` closes the provider session and releases the lock.
  - `WS /usp/v1/sessions/:id/live/calls/:call_id/audio` carries framed audio when `transport: "websocket"` is negotiated.
- **WebSocket authentication without URL credentials:** a browser cannot set `Authorization` on a WebSocket, and credentials never go in a URL. The create response carries a single-use `audio_ticket` (256-bit random, hashed at rest, expires within 30 seconds). The client sends it as the first frame, and the server closes the socket when a valid ticket has not arrived within 5 seconds. The server also validates exact `Origin` on the upgrade. The same mechanism serves cookie and bearer credentials, so secondary backends (UNH-25) reuse the same WebSocket authentication flow.
- **Audio framing (`websocket`):** binary frames of mono PCM16 at the negotiated `sample_rate` in both directions, and JSON text frames for control (`auth`, `mute`, `flush` on barge-in, `ping`). Decide from the spike whether Opus through WebCodecs earns a second `encoding`.
- **Single call per session with transfer:** starting a call while another device holds one ends the old call with `live.ended` (`reason: "transferred"`) and moves the controller's bounded memory to the new call.
- **Ephemeral session SSE events (`GET /usp/v1/sessions/:id/events`, no `seq`, never replayed):**
  `live.started` (`call_id`, `device_id`, `transport`), `live.transcript` (`role`, `text`, `finalized`, `turn_id`), `live.status` (`phase`, `queued_delegations`, `active_background_count`), `live.ended` (`reason`, `error?`). On connect, the server re-sends `live.started` and the latest `live.status` for an active call, the way `message.partial` covers a streaming message, so every device shows who is on a call. Rapid conversational chatter stays out of the durable timeline.
- **Durable trace (required):**
  - Every delegated or steering turn is an ordinary durable `message.created` with `role: "user"`, `channel: "live_voice"`, and the task the voice model submitted as its text, so the thread always shows why the agent acted and the client labels the bubble as spoken. The controller also hands the backend the user's verbatim finalized transcript for that turn, so a backend can keep provenance for what the user actually said.
  - Ending a call appends one durable `message.created` (`role: "system"`) with an `artifact` part: a Markdown transcript artifact titled with the call's duration.

### Non-Negotiable Security & Hardware Boundaries

- **Content-bound approvals stay screen-only:** Spoken "approve" must never resolve `approval.requested`. When an approval arrives mid-call, the backend injects `speakable` context prompting the user to review and confirm in the Needs You dock (`action_hash` verified on-device). Spoken "deny" or answers to non-approval `question.requested` may be allowed per backend policy and record `resolved_by` as the call.
- **Injected context can make the model speak, never act:** Tool output and agent replies reach the voice model as backend-injected context. That text is untrusted, and a voice model that can delegate is a prompt-injection path from mail or web content into user-authored turns. The controller accepts an action (`delegate`, `steer`, cancel, answer) only in the response to a finalized user speech turn and rejects any action emitted in a response that injected context triggered.
- **Voice context is an egress channel:** Everything injected as `commentary` or `speakable` leaves for the voice provider. The backend is the only author of that context (bounded summaries, never raw tool output) and applies its own data-classification rules before injecting. A personal agent must withhold restricted-host content from a third-party provider.
- **Classical WebRTC is an explicit operator opt-in:** Push doorbells stay content-free, but call audio is private content. `webrtc` to a third-party provider carries it over classical DTLS-SRTP and reveals the client IP through ICE. `websocket` keeps the client hop on hybrid post-quantum TLS and is the only transport that keeps audio on a self-hosted model end to end. A backend advertises `webrtc` only when its operator enabled it, and `docs/security.md` records that as an accepted risk rather than a mitigated one. The spike records the DTLS version and key exchange iOS negotiates.
- **Strict CSP:** Signaling and WebSocket audio stay same-origin (`connect-src 'self'`). Confirm in the spike that `'self'` admits same-origin `wss:` on iOS.
- **Runaway-cost & lock hygiene:** The backend enforces a single active live call per session with clean transfer, ICE/WS disconnect watchdogs, a silence idle timeout, and a maximum call duration.

### Spike (First, On Real Hardware)

Run on an iPhone as a Home Screen app and in a Safari tab, for both transports, before freezing the contract: gesture audio unlock, echo cancellation with barge-in on the speaker (including Web Audio playback on the `websocket` path), AirPods HFP-to-A2DP teardown, Screen Wake Lock, lock and background behavior, microphone permission persistence across relaunch, and reconnect after a VPN drop. See Notes for what is already known. This spike needs a person with an iPhone: build a minimal throwaway harness first, prompt the user for the device measurements, then settle and implement the contract.

## Acceptance criteria

- [x] Real-hardware spike on an iPhone (Home Screen app and Safari tab) validates both `webrtc` and `websocket` transports: gesture audio unlock, echo cancellation with barge-in on the speaker, AirPods HFP-to-A2DP teardown, Screen Wake Lock, lock and background pause/resume, microphone permission persistence, and same-origin `wss:` under the existing `connect-src` policy; measured limits are recorded in docs/architecture.md §5 and as a note on UNH-16
  Evidence: Validated on physical iPhone (Safari 27.2 / iOS WebKit, both Safari tab and installed Home Screen PWA) via /tmp/unh-73-ios-spike/ over HTTPS: same-origin wss: passed connect-src 'self' with 0 CSP violations; AudioContext(24000) gesture unlock, AudioWorklet 20ms PCM16 capture, echoCancellation, auto/manual barge-in flush, navigator.audioSession ('play-and-record' -> 'auto'), Screen Wake Lock, and clean track teardown succeeded; Home Screen PWA background/lock released Wake Lock and muted mic track (unmuting ~0.9s after foreground return); mic permission reset to 'prompt' across reloads/relaunches; WebRTC negotiated DTLS 1.3 (0xFEFC, TLS_AES_128_GCM_SHA256) and SRTP_AES128_CM_HMAC_SHA1_80. Measured limits recorded in docs/architecture.md §5 (commit 5e02930), docs/security.md §2, and as a note on UNH-16.
- [x] docs/protocol.md and packages/protocol define the additive usp/1 `live_voice` contract (with regenerated schemas and passing contract tests) without breaking existing backends or `voice_stt` dictation: capability negotiation, call lifecycle for both transports, single-use `audio_ticket` WebSocket authentication, audio framing, silent context staging, single-call transfer, ephemeral `live.*` events with reconnect state, and the required durable trace (`channel: "live_voice"` delegated messages plus a call-end transcript artifact)
  Evidence: Defined additive usp/1 live_voice contract in packages/protocol/src/schemas/live-voice.ts, info.ts, events.ts, contract.ts, and docs/protocol.md (§2, §3, §11); regenerated 29 schema files in packages/protocol/schemas/ (including live.started/transcript/status/ended and 4 OpenAPI paths); verified with task check (0 drift) and task test (82/82 protocol tests, 184/184 web tests, 22/22 reference-server tests pass) on commit 29df0f6.
- [x] docs/security.md documents screen-only approvals, actions accepted only on user speech turns, voice context as a backend-authored egress channel, preserved same-origin `connect-src`, idle/disconnect/duration watchdogs, and classical DTLS-SRTP/ICE for third-party `webrtc` as an explicit operator opt-in versus hybrid-PQ-TLS `websocket` audio
  Evidence: Documented Live Voice security boundaries in docs/security.md (§2 and §8): screen-only approvals, actions accepted only on finalized user speech turns, backend-authored voice context egress, preserved same-origin connect-src 'self' with single-use audio_ticket auth, idle/disconnect/max-duration watchdogs, and classical DTLS-SRTP/ICE WebRTC opt-in vs hybrid-PQ-TLS WebSocket audio; verified with task check:format on commit 29df0f6.

- [x] docs/architecture.md §3 records the package boundary: contract and vendor-neutral helpers in `@unharness/protocol`, controller and provider adapters in a new `packages/live-voice`
  Evidence: Recorded Live Voice package boundary in docs/architecture.md §3: contract and vendor-neutral single-call registry/audio_ticket helpers in @unharness/protocol (@unharness/protocol/server), LiveVoiceProvider/LiveCallController/adapters/fake provider in packages/live-voice (@unharness/live-voice); verified with task check:format on commit 29df0f6.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 5e02930 (betterleaks, biome, shellcheck, prettier, typecheck, contract drift check, web bundle budget check, bl check, 82/82 protocol tests, 184/184 web tests, 22/22 reference-server tests, 44/44 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands, hardware measurements, and commit hashes (29df0f6, 5e02930).
- [x] No test was deleted, skipped, or weakened
  Evidence: No tests deleted, skipped, or weakened; added 5 Live Voice contract tests in packages/protocol/src/__tests__/schemas.test.ts and updated OpenAPI path/event count assertions in contract.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (§2, §3, §11), docs/security.md (§2, §8), docs/architecture.md (§3, §5), and regenerated packages/protocol/schemas/ (29 files) in commits 29df0f6 and 5e02930.

## Notes

Spike inputs (checked 2026-12-17; confirm each on current hardware):

- Installed web apps on iOS lose audio once backgrounded or screen-locked (long-standing, https://bugs.webkit.org/show_bug.cgi?id=198277), and WebKit mutes `getUserMedia` capture when the page is not visible. Only a native `AVAudioSession` background mode survives lock, so expect a call to need Screen Wake Lock for its whole duration. Record the measured lock and background behavior as the go/no-go input for UNH-16 and as the constraint the hands-free sheet in UNH-75 is designed around.
- `navigator.audioSession.type = "play-and-record"` controls routing and ducking in the foreground. Secondary reports describe an installed-web-app audio regression in iOS 26.0, partly fixed in 26.1 and 26.2, so test both a Safari tab and the Home Screen app.
- GPT-Live sideband (https://developers.openai.com/api/docs/guides/voice-server-controls): attaching replays only the preceding 3 seconds, so attach right after `POST /v1/live/sessions` and deduplicate by `event_id`. `session.thinking.append` is the quiet channel and `session.commentary.append` the speakable one. Startup settings (frontend model, audio configuration) stay fixed for the session.
