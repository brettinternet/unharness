---
id: UNH-33
title: Harden voice recording for zero-loss long rambles and Bluetooth ergonomics
status: done
priority: medium
labels: [pwa, voice, ux]
milestone: m5-expansion
created: 2026-12-16T01:40:02Z
updated: 2026-12-16T02:15:19Z
---

Make in-app voice capture clearly beat iOS keyboard dictation for long, uninterrupted thinking-out-loud prompts without cluttering the thread with permanent audio players or blindly auto-sending transcripts to tool-calling agents. Keep the review-first composer insertion flow (with client_context.input: "voice"), never lose a recording when POST /transcribe fails on flaky mobile networks, prevent screen auto-lock from killing multi-minute takes, smooth out Bluetooth headset microphone handoff, and document an iOS Action Button Record Audio -> POST /transcribe Shortcut plus backend STT domain-vocabulary guidance.

## Acceptance criteria

- [x] Failed or empty POST /transcribe uploads preserve the recorded audio blob locally (surviving transient network/Tailscale blips) with one-tap Retry, local download/replay fallback, and Discard; the blob is released once transcribed or dismissed, and sent messages remain text-only in the timeline
  Evidence: bun test e2e/voice-and-shortcut.test.ts (5 pass, 0 fail): verified 503 failure retains audio blob in IndexedDB across reload with Retry, Play (blob: media-src), Save (voice-recording.m4a), and Discard; Retry clears clip on success, Discard removes it from IndexedDB, and sent messages stay text-only.
- [x] Long recordings acquire a Screen Wake Lock (navigator.wakeLock) while active and release it cleanly on stop, cancel, error, or visibility loss, degrading silently on unsupported browsers
  Evidence: bun test apps/web/src/__tests__/voice.test.ts (10 pass) and e2e/voice-and-shortcut.test.ts (5 pass): verified acquireVoiceWakeLock acquires screen wake lock, releases even if canceled before resolve, re-acquires on visibility return, releases on stop/cancel, and degrades to no-op when unsupported.
- [x] Recording UI transitions to the active recording state only after MediaRecorder actually starts (avoiding clipped first words during Bluetooth HFP mic handoff), uses speech-appropriate getUserMedia constraints, and stops all MediaStream tracks immediately on stop/cancel so Bluetooth audio returns to stereo A2DP
  Evidence: bun test apps/web/src/__tests__/voice.test.ts (10 pass) and e2e/voice-and-shortcut.test.ts (5 pass): verified SPEECH_AUDIO_CONSTRAINTS passed to getUserMedia, UI holds starting phase until MediaRecorder onstart fires (Bluetooth HFP handoff), and idempotent track cleanup stops MediaStream tracks immediately.
- [x] Transcripts always land in the composer for review (never blind auto-send), cleanly supporting multiple sequential takes appended to an existing draft alongside edits and attachments while preserving client_context.input = "voice"
  Evidence: bun test apps/web/src/__tests__/voice.test.ts (10 pass) and e2e/voice-and-shortcut.test.ts (5 pass): verified transcripts always insert into composer for review without auto-sending, multiple sequential takes append cleanly via latest store draft, and POST /messages sends client_context.input='voice'.
- [x] docs/design.md, docs/ios-shortcut.md (Action Button Record Audio -> POST /usp/v1/transcribe recipe using a send-scoped token), and docs/agent-integration.md (backend STT vocabulary/cleanup guidance) are updated, with unit and Playwright E2E tests covering failed-upload retry/discard, wake-lock lifecycle, and multi-take merging
  Evidence: Updated docs/design.md (§9), docs/ios-shortcut.md (§4.2 Action Button Record Audio -> POST /usp/v1/transcribe), docs/agent-integration.md (§4 STT vocabulary/cleanup), and docs/security.md (§5 media-src 'self' blob:); added 3 unit tests in voice.test.ts and 2 E2E tests in voice-and-shortcut.test.ts.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 55590ae (merged to main at a88f0cf): security, biome, shellcheck, prettier, typecheck, contract (23 schemas), web-bundle (136.19 KB gzip < 150 KB), backlog, worktree (4/4), protocol (69/69), web (74/74), reference-server (17/17), e2e (21/21).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with --evidence naming exact test commands and pass counts.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero existing tests deleted, skipped, or weakened; added 3 unit tests and 2 Playwright E2E tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md, docs/ios-shortcut.md, docs/agent-integration.md, and docs/security.md in the same commit.

## Summary

Hardened voice capture in apps/web/src/lib/voice.ts, VoiceRecorder.tsx, Composer.tsx, storage.ts (IndexedDB failedVoice store with monotonic write/delete guard), and protocol/web CSP (media-src 'self' blob: for transient local replay). Added zero-loss failed-upload recovery (Retry/Play/Save/Discard surviving reload), Screen Wake Lock lifecycle, Bluetooth HFP onstart handoff + speech constraints + clean track teardown, multi-take draft merging, docs updates, and unit + Playwright E2E tests. Merged to main at a88f0cf (commit 55590ae).
