---
id: UNH-33
title: Harden voice recording for zero-loss long rambles and Bluetooth ergonomics
status: todo
priority: medium
labels: [pwa, voice, ux]
milestone: m5-expansion
created: 2026-12-16T01:40:02Z
updated: 2026-12-16T01:40:02Z
---

Make in-app voice capture clearly beat iOS keyboard dictation for long, uninterrupted thinking-out-loud prompts without cluttering the thread with permanent audio players or blindly auto-sending transcripts to tool-calling agents. Keep the review-first composer insertion flow (with client_context.input: "voice"), never lose a recording when POST /transcribe fails on flaky mobile networks, prevent screen auto-lock from killing multi-minute takes, smooth out Bluetooth headset microphone handoff, and document an iOS Action Button Record Audio -> POST /transcribe Shortcut plus backend STT domain-vocabulary guidance.

## Acceptance criteria

- [ ] Failed or empty POST /transcribe uploads preserve the recorded audio blob locally (surviving transient network/Tailscale blips) with one-tap Retry, local download/replay fallback, and Discard; the blob is released once transcribed or dismissed, and sent messages remain text-only in the timeline
- [ ] Long recordings acquire a Screen Wake Lock (navigator.wakeLock) while active and release it cleanly on stop, cancel, error, or visibility loss, degrading silently on unsupported browsers
- [ ] Recording UI transitions to the active recording state only after MediaRecorder actually starts (avoiding clipped first words during Bluetooth HFP mic handoff), uses speech-appropriate getUserMedia constraints, and stops all MediaStream tracks immediately on stop/cancel so Bluetooth audio returns to stereo A2DP
- [ ] Transcripts always land in the composer for review (never blind auto-send), cleanly supporting multiple sequential takes appended to an existing draft alongside edits and attachments while preserving client_context.input = "voice"
- [ ] docs/design.md, docs/ios-shortcut.md (Action Button Record Audio -> POST /usp/v1/transcribe recipe using a send-scoped token), and docs/agent-integration.md (backend STT vocabulary/cleanup guidance) are updated, with unit and Playwright E2E tests covering failed-upload retry/discard, wake-lock lifecycle, and multi-take merging

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
