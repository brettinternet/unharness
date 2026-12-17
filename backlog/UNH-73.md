---
id: UNH-73
title: Design multi-provider Live Voice architecture, USP contract, and iOS WebRTC spike
status: todo
priority: low
labels: [protocol, security, voice, ux]
related: [UNH-68, UNH-16]
created: 2026-12-17T18:05:08Z
updated: 2026-12-17T18:45:09Z
---

Design a provider-agnostic **Live Voice** architecture for Unharness where a fast, full-duplex realtime voice model acts as the conversational front stage and delegates memory, tools, artifacts, and durable work to the backend's durable agent—similar to `pi-live-codex`, while preserving Unharness's thin client, security invariants, and existing review-first `voice_stt` dictation.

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

### Additive `usp/1` Contract Shape (Draft for Refinement)

- **`GET /usp/v1/info` capability:**
  `capabilities.live_voice: { transports: ("webrtc" | "websocket")[], voices?: { id: string, label: string }[], default_voice?: string, context_staging?: boolean }`
- **Call lifecycle (requires `read` + `send` scopes, cookie Origin/CSRF checks):**
  - `POST /usp/v1/sessions/:id/live/calls`: starts or resumes a call. For `webrtc`, accepts client `sdp_offer` and returns `{ call_id, transport: "webrtc", sdp_answer, expires_at? }`. For `websocket`, returns `{ call_id, transport: "websocket", audio_path, sample_rate, encoding }`.
  - `POST /usp/v1/sessions/:id/live/calls/:call_id/context`: stages silent reference context (typed/pasted text notes or image attachments) attached to the next spoken delegation without starting an immediate turn.
  - `DELETE /usp/v1/sessions/:id/live/calls/:call_id`: closes the provider sideband, releases the session live lock, and optionally emits a collapsed durable call-summary row or transcript artifact.
  - `WS /usp/v1/sessions/:id/live/calls/:call_id/audio`: same-origin framed audio stream when `transport: "websocket"` is negotiated.
- **Ephemeral session SSE events (`GET /usp/v1/sessions/:id/events`, no `seq`, never replayed):**
  `live.started`, `live.transcript` (`role`, `text`, `finalized`, `turn_id`), `live.status` (`phase`, `queued_delegations`, `active_background_count`), `live.ended` (`reason`, `error?`). Rapid conversational chatter stays out of the durable timeline; delegated work and durable agent replies/artifacts appear normally.

### Non-Negotiable Security & Hardware Boundaries

- **Content-bound approvals stay screen-only:** Spoken "approve" must never resolve `approval.requested`. When an approval arrives mid-call, the backend injects `speakable` context prompting the user to review and confirm in the Needs You dock (`action_hash` verified on-device). Spoken "deny" or answers to non-approval `question.requested` may be allowed per backend policy.
- **Strict CSP & PQ transparency:** Signaling stays same-origin (`connect-src 'self'`). Third-party WebRTC uses classical DTLS-SRTP and reveals client IP via ICE—document explicitly as an external constraint in `docs/security.md` (matching Web Push), while `websocket` transport provides strict end-to-end PQ-TLS to homelab/local voice models.
- **Runaway-cost & lock hygiene:** Backend enforces single active live call per session/user with clean handoff, ICE/WS disconnect watchdogs, and configurable silence idle timeout.

## Acceptance criteria

- [ ] Real-hardware iOS Home Screen PWA spike validates WebRTC gesture audio unlock, hardware AEC, AirPods HFP-to-A2DP teardown, Screen Wake Lock, and background pause/resume (plus WSS audio feasibility for non-WebRTC providers)
- [ ] docs/protocol.md and packages/protocol define additive usp/1 live_voice capability negotiation, call lifecycle endpoints (webrtc + websocket transports), silent context staging, and ephemeral live.* SSE events without breaking existing backends or voice_stt dictation
- [ ] docs/security.md documents screen-bound approval invariants (no spoken approvals), strict connect-src self preservation, idle/disconnect watchdogs, and external DTLS-SRTP/ICE constraints for third-party WebRTC vs end-to-end PQ-TLS WebSocket audio

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Spike inputs (checked 2026-12-17; confirm each on current hardware):

- Installed web apps on iOS lose audio once backgrounded or screen-locked (long-standing, https://bugs.webkit.org/show_bug.cgi?id=198277), and WebKit mutes `getUserMedia` capture when the page is not visible. Only a native `AVAudioSession` background mode survives lock, so expect a call to need Screen Wake Lock for its whole duration. Record the measured lock and background behavior as the go/no-go input for UNH-16 and for the hands-free sheet in UNH-75.
- `navigator.audioSession.type = "play-and-record"` controls routing and ducking in the foreground. Secondary reports describe an installed-web-app audio regression in iOS 26.0, partly fixed in 26.1 and 26.2, so test both a Safari tab and the Home Screen app.
- GPT-Live sideband (https://developers.openai.com/api/docs/guides/voice-server-controls): attaching replays only the preceding 3 seconds, so attach right after `POST /v1/live/sessions` and deduplicate by `event_id`. `session.thinking.append` is the quiet channel and `session.commentary.append` the speakable one. Startup settings (frontend model, audio configuration) stay fixed for the session.
