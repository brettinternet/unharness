---
id: UNH-74
title: Build the Live Voice controller, provider adapters, and reference-server scenario in packages/live-voice
status: todo
priority: high
labels: [protocol, security, voice]
milestone: m6-live-voice
blocked_by: [UNH-73]
rank: "1"
created: 2026-12-17T18:05:32Z
updated: 2026-12-17T20:04:52Z
---

Implement the reusable server-side **Live Voice** orchestration layer and multi-provider adapter seam so any USP backend (personal assistant daemon, coding-agent bridge, or third-party server) can attach a realtime voice model to its durable agent without rewriting call state management. Build against the contract and security boundaries settled in UNH-73.

### Where The Code Lives

- New workspace package `packages/live-voice` (`@unharness/live-voice`): `LiveVoiceProvider`, `LiveCallController`, the provider adapters, the backend audio relay for the `websocket` transport, and a deterministic fake provider for tests and the reference scenario. It depends on `@unharness/protocol` for schemas.
- `@unharness/protocol/server` gains only the vendor-neutral helpers: the call registry (single active call per session, transfer), and `audio_ticket` issue and verify (256-bit, hashed at rest, constant-time comparison, single use, 30-second expiry). Vendor code never enters the protocol package.
- Keep the `docs/architecture.md` §3 stack table (recorded in UNH-73) in sync with the landed `packages/live-voice` exports.

### Architecture (Porting Proven Patterns from `pi-live-codex`)

- **`LiveVoiceProvider` adapter interface:**
  Normalizes provider differences behind one small contract:
  - `startWebRtcCall({ sdpOffer, instructions, voice, sessionId, signal })` -> `{ sdpAnswer, providerCallId, session }`
  - `startWebSocketCall({ instructions, voice, sessionId, signal })` -> `{ providerCallId, session, audioSink, audioStream }`
  - Normalized `LiveProviderSession` events: `input_transcript`, `output_transcript`, `turn_done`, `action` (`delegate` | `steer` | `status` | `cancel_current` | `cancel_subagent` | `answer_question`), `interrupted`, `error`.
  - Outbound control: `appendContext({ text, channel: "commentary" | "speakable", correlationId? })`, `mute?`, `close()`.
- **`LiveCallController` (provider-agnostic state machine):**
  - **Delegation, steering, and status:** Maps spoken actions onto the durable session's native USP semantics (`mode: "steer"`, `mode: "follow_up"`, `stop`, and subagent cancellation) with activity correlation. Each delegation reaches the backend as `{ task, userTranscript, turnId }`.
  - **Actions only on user speech turns:** Tracks whether the current provider response answers a finalized user speech turn or backend-injected context, and rejects any action from the latter. Rejections are logged and surfaced as a `commentary` correction, never executed.
  - **Silent context staging:** Holds staged typed notes and image attachments from `POST .../live/calls/:id/context`, injects silent `commentary` reference context immediately, and attaches them to the next delegated turn.
  - **Durable-agent bridge through a context policy:** The backend supplies a `contextPolicy` that decides, per durable event, whether to inject it, how to summarize it, or to withhold it. By default the controller feeds `tool.started`, intermediate text, and `subagent.started` as silent `commentary`, and feeds the final `message.created` and `subagent.completed` as `speakable` with bounded artifact-aware summaries (telling the voice model what diff, table, or draft appeared on screen rather than reading raw Markdown aloud). Injected text is framed as untrusted data, and raw tool output is never injected.
  - **Screen-bound approval handoff:** On `approval.requested`, injects `speakable` context telling the user to review on screen; rejects any attempt to approve via speech; updates voice context once `approval.resolved` fires via normal `action_hash` resolution.
  - **Durable trace:** Emits, through a backend-supplied sink, a `channel: "live_voice"` user message for every delegated or steering turn and one call-end system message carrying the Markdown transcript artifact.
  - **Pause/resume memory & hygiene:** Keeps bounded recent transcript (~8 utterances) plus missed updates while paused (injected silently in resume instructions without unprompted re-greeting), enforces a single active call with clean cross-device transfer, and runs disconnect, silence-idle, and maximum-duration watchdogs to prevent runaway realtime API billing. Reports call seconds through a metering hook so a backend can enforce budgets.
- **Adapters (each with recorded-fixture unit tests in CI and a key-gated live smoke script, `bun run --cwd packages/live-voice smoke:<adapter>`):**
  - **GPT-Live (WebRTC + sideband):** SDP exchange through `POST /v1/live/sessions`, sideband attach with the 3-second replay deduplicated by `event_id`. Mind the naming: the controller's silent `commentary` channel maps to `session.thinking.append`, and `speakable` maps to `session.commentary.append`.
  - **Realtime-compatible WebSocket:** one adapter with a configurable base URL for the OpenAI-Realtime-compatible wire model, covering the OpenAI Realtime WebSocket, xAI Grok Voice, and a self-hosted `/v1/realtime` server (SGLang-Omni). Pairs with the backend audio relay: browser WSS frames in, provider frames out, resampling when rates differ, and `flush` on barge-in.
  - **Gemini Live (WebSocket `BidiGenerateContent`):** proves the interface against a wire model that is not OpenAI-shaped (async tool calls, narration, session resumption).
  - Codex Live compatibility is optional and not required by this item.
- **Reference server and conformance:**
  - A deterministic `live-voice` scenario in `packages/reference-server`, driven by the fake provider, exercises both transports with no network access to any provider: call start, streamed `live.*` events, a delegation and approval round-trip, context staging, transfer, and the durable trace. Add its golden stream beside the others.
  - Conformance checks run only when `live_voice` is advertised: scopes and Origin checks on the lifecycle routes, ticket single use and expiry, the unauthenticated-socket timeout, single-call transfer, reconnect state, and the durable trace.

When this lands, promote `../agent` BL-50 to `todo` (`bl -C ../agent set BL-50 status=todo`).

## Acceptance criteria

- [ ] `packages/live-voice` exposes the provider-agnostic `LiveVoiceProvider` interface (WebRTC+sideband and WebSocket providers), the reusable `LiveCallController`, the backend audio relay, and a deterministic fake provider; `@unharness/protocol/server` gains only the vendor-neutral call registry and `audio_ticket` helpers
- [ ] LiveCallController handles delegation queueing/steering/cancellation, silent staged text/image forwarding, commentary vs speakable injection through a backend-supplied context policy with bounded artifact-aware summaries, actions accepted only on user speech turns, screen-only approval handoff, the required durable trace, pause/resume memory, single-call transfer, and idle/disconnect/max-duration watchdogs with a metering hook, each covered by unit tests against the fake provider
- [ ] The GPT-Live adapter (WebRTC + sideband) passes recorded-fixture tests in CI and a live smoke run against the provider

- [ ] The Realtime-compatible WebSocket adapter and the backend audio relay pass recorded-fixture tests in CI and live smoke runs against one hosted endpoint and one self-hosted `/v1/realtime` server

- [ ] The Gemini Live adapter (WebSocket) passes recorded-fixture tests in CI and a live smoke run against the provider

- [ ] A deterministic `live-voice` scenario in packages/reference-server exercises both transports with no provider network access, its golden stream is committed, and conformance checks cover lifecycle auth, ticket single use and expiry, transfer, reconnect state, and the durable trace

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
