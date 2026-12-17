---
id: UNH-87
title: Add Gemini Live adapter and self-hosted Realtime verification to packages/live-voice
status: todo
priority: medium
labels: [protocol, security, voice]
milestone: m6-live-voice
blocked_by: [UNH-74]
related: [UNH-73, UNH-70]
rank: jh
created: 2026-12-17T20:17:38Z
updated: 2026-12-17T20:17:38Z
---

Extend `packages/live-voice` (built in UNH-74) with a non-OpenAI-shaped provider adapter and self-hosted Realtime compatibility verification, without blocking the Stage 6 PWA UX (UNH-75) or real-device gate (UNH-76).

### Scope

- **Gemini Live adapter (`websocket` `BidiGenerateContent`):** proves the `LiveVoiceProvider` interface from UNH-74 against a wire model that is not OpenAI-shaped (async tool calls, narration, session resumption, barge-in handling, and commentary/speakable context injection). Covered by recorded-fixture unit tests in CI and a key-gated live smoke script (`bun run --cwd packages/live-voice smoke:gemini-live`).
- **Self-hosted `/v1/realtime` verification (SGLang-Omni / PersonaPlex-7B / Moshi):** verify the Realtime-compatible WebSocket adapter and backend audio relay against recorded fixtures covering self-hosted framing and PCM sample-rate resampling, and ship a documented live smoke script (`bun run --cwd packages/live-voice smoke:local-realtime`) for operators running a local model server (no GPU required in CI).
- **Docs:** document provider setup, audio sample rates, and security tradeoffs for Gemini Live and self-hosted `/v1/realtime` in `packages/live-voice`.

## Acceptance criteria

- [ ] The Gemini Live adapter (WebSocket BidiGenerateContent) implements LiveVoiceProvider (async tool calls, narration, session resumption, barge-in) and passes recorded-fixture unit tests in CI plus a key-gated live smoke run when configured

- [ ] Self-hosted `/v1/realtime` compatibility (SGLang-Omni framing and PCM resampling) passes recorded-fixture tests in CI and ships a documented `smoke:local-realtime` script without requiring a GPU in CI

- [ ] packages/live-voice documents configuration and security boundaries for Gemini Live and self-hosted `/v1/realtime` endpoints

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
