---
id: UNH-74
title: Build server-side Live Voice controller, provider adapter interface, and reference-server scenario
status: draft
priority: low
labels: [protocol, security, voice]
blocked_by: [UNH-73]
created: 2026-12-17T18:05:32Z
updated: 2026-12-17T18:05:32Z
---

Implement the reusable server-side **Live Voice** orchestration layer and multi-provider adapter seam in `@unharness/protocol/server` so any USP backend (personal assistant daemon, coding-agent bridge, or third-party server) can attach a realtime voice model to its durable agent without rewriting call state management.

### Architecture (Porting Proven Patterns from `pi-live-codex`)

- **`LiveVoiceProvider` adapter interface:**
  Normalizes provider differences behind one small contract:
  - `startWebRtcCall({ sdpOffer, instructions, voice, sessionId, signal })` -> `{ sdpAnswer, providerCallId, session }`
  - `startWebSocketCall({ instructions, voice, sessionId, signal })` -> `{ providerCallId, session, audioSink, audioStream }`
  - Normalized `LiveProviderSession` events: `input_transcript`, `output_transcript`, `turn_done`, `action` (`delegate` | `steer` | `status` | `cancel_current` | `cancel_subagent` | `answer_question`), `interrupted`, `error`.
  - Outbound control: `appendContext({ text, channel: "commentary" | "speakable", correlationId? })`, `mute?`, `close()`.
- **`LiveCallController` (provider-agnostic state machine):**
  - **Delegation, steering, and status:** Maps spoken actions onto the durable session's native USP semantics (`mode: "steer"`, `mode: "follow_up"`, `stop`, and subagent cancellation) with activity correlation.
  - **Silent context staging:** Holds staged typed notes and image attachments from `POST .../live/calls/:id/context`, injects silent `commentary` reference context immediately, and attaches them to the next delegated turn.
  - **Durable-agent bridge:** Feeds `tool.started` / intermediate text / `subagent.started` as silent `commentary`; feeds final `message.created` and `subagent.completed` as `speakable` with bounded artifact-aware summaries (telling the voice model what diff/table/draft appeared on screen rather than reading raw Markdown aloud).
  - **Screen-bound approval handoff:** On `approval.requested`, injects `speakable` context telling the user to review on screen; rejects any attempt to approve via speech; updates voice context once `approval.resolved` fires via normal `action_hash` resolution.
  - **Pause/resume memory & hygiene:** Keeps bounded recent transcript (~8 utterances) + missed updates while paused (injected silently in resume instructions without unprompted re-greeting), enforces single active call with clean cross-device transfer, and runs disconnect + silence-idle watchdogs to prevent runaway realtime API billing.
- **Adapters & testing:**
  - Ship provider adapter(s) starting with OpenAI Realtime / GPT-Live WebRTC+sideband (and Codex Live compatibility where desired), plus a WebSocket adapter contract ready for Gemini Live, xAI Grok Voice, and local SGLang-Omni / PersonaPlex / Pipecat servers.
  - Add a deterministic `live-voice` scenario in `packages/reference-server` (simulated SDP handshake + streamed `live.*` events + delegation/approval round-trip) and conformance checks.

## Acceptance criteria

- [ ] @unharness/protocol/server exposes a provider-agnostic LiveVoiceProvider adapter interface (supporting both WebRTC+sideband and WebSocket providers) and a reusable LiveCallController state machine
- [ ] LiveCallController handles delegation queueing/steering/cancellation, silent staged text/image forwarding, commentary vs speakable context injection, bounded artifact-aware summaries, screen-only approval handoff, pause/resume memory, single-call handoff, and idle/disconnect watchdogs
- [ ] At least one production WebRTC+sideband adapter (OpenAI Realtime / GPT-Live) and one WebSocket adapter contract are verified alongside a deterministic live-voice scenario in packages/reference-server and protocol conformance checks

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
