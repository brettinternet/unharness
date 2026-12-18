---
id: UNH-87
title: Add Gemini Live adapter and self-hosted Realtime verification to packages/live-voice
status: done
priority: medium
labels: [protocol, security, voice]
milestone: m6-live-voice
blocked_by: [UNH-74]
related: [UNH-73, UNH-70]
rank: jh
created: 2026-12-17T20:17:38Z
updated: 2026-12-18T00:12:29Z
---

Extend `packages/live-voice` (built in UNH-74) with a non-OpenAI-shaped provider adapter and self-hosted Realtime compatibility verification, without blocking the Stage 6 PWA UX (UNH-75) or real-device gate (UNH-76).

### Scope

- **Gemini Live adapter (`websocket` `BidiGenerateContent`):** proves the `LiveVoiceProvider` interface from UNH-74 against a wire model that is not OpenAI-shaped (async tool calls, narration, session resumption, barge-in handling, and commentary/speakable context injection). Covered by recorded-fixture unit tests in CI and a key-gated live smoke script (`bun run --cwd packages/live-voice smoke:gemini-live`).
- **Self-hosted `/v1/realtime` verification (SGLang-Omni / PersonaPlex-7B / Moshi):** verify the Realtime-compatible WebSocket adapter and backend audio relay against recorded fixtures covering self-hosted framing and PCM sample-rate resampling, and ship a documented live smoke script (`bun run --cwd packages/live-voice smoke:local-realtime`) for operators running a local model server (no GPU required in CI).
- **Docs:** document provider setup, audio sample rates, and security tradeoffs for Gemini Live and self-hosted `/v1/realtime` in `packages/live-voice`.

## Acceptance criteria

- [x] The Gemini Live adapter (WebSocket BidiGenerateContent) implements LiveVoiceProvider (async tool calls, narration, session resumption, barge-in) and passes recorded-fixture unit tests in CI plus a key-gated live smoke run when configured
  Evidence: bun test packages/live-voice (14 pass, 0 fail; 3 recorded-fixture tests in src/__tests__/gemini-live.test.ts covering x-goog-api-key header handshake, NON_BLOCKING async tool calls + silent toolResponse + LiveCallController delegation & screen-only approval rejection, commentary/speakable narration, 24kHz<->16kHz PCM16 relay resampling, barge-in flush, and sessionResumptionUpdate + goAway transparent reconnect); bun run --cwd packages/live-voice smoke:gemini-live verified clean key-gate exit=1 when GEMINI_API_KEY/GOOGLE_API_KEY unset

- [x] Self-hosted `/v1/realtime` compatibility (SGLang-Omni framing and PCM resampling) passes recorded-fixture tests in CI and ships a documented `smoke:local-realtime` script without requiring a GPU in CI
  Evidence: bun test packages/live-voice (src/__tests__/realtime-ws.test.ts recorded-fixture test passes for loopback ws://127.0.0.1:8000/v1/realtime without API key, SGLang-Omni framing including response.text.delta/done, and asymmetric 48kHz browser <-> 16kHz in / 24kHz out PCM16 resampling via LiveAudioRelay); bun run --cwd packages/live-voice smoke:local-realtime shipped and verified clean connection-error exit=1 without GPU

- [x] packages/live-voice documents configuration and security boundaries for Gemini Live and self-hosted `/v1/realtime` endpoints
  Evidence: Added packages/live-voice/README.md documenting configuration, sample-rate resampling matrix, smoke scripts, and security boundaries for Gemini Live and self-hosted /v1/realtime endpoints, plus updated docs/architecture.md; verified with task check:format and task ci

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed (format, lint, typecheck, backlog check, all package tests including 14/14 @unharness/live-voice and 206/206 @unharness/web, apps/web build, and 66/66 E2E tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: No tests deleted, skipped, or weakened; added 4 new recorded-fixture tests in packages/live-voice and stabilized pre-existing midnight-boundary clock flake in apps/web/src/__tests__/artifacts.test.ts
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Added packages/live-voice/README.md and updated docs/architecture.md in commit 66242e4
