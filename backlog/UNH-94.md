---
id: UNH-94
title: Build macOS Silent Call Guide HUD with local-first dual-channel STT over USP
status: draft
type: feature
priority: low
labels: [apple, macos, voice]
milestone: m9-apple-ambient
blocked_by: [UNH-70, UNH-16, UNH-93]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T19:01:20Z
---

Design reference: `docs/roadmap-2027.md` §5.3.

Build the flagship 2027 desktop ambient co-pilot inside `apps/apple/UnharnessApp/` on top of `UnharnessKit`:

- **Floating non-activating `NSPanel` HUD:** Translucent, always-on-top, global-hotkey toggled, never steals focus from Zoom, Meet, FaceTime, or Phone Continuity calls.
- **100% local-first capture & transcription:** Dual-channel audio via macOS CoreAudio Process Tap / `ScreenCaptureKit` (`mic` as `me`, call app audio as `other`) transcribed strictly on-device on Apple Silicon (Parakeet / WhisperKit via MLX/CoreML). **Raw call audio never leaves the Mac.** Optional opt-in active-window title/OCR context with a persistent visible capture indicator.
- **Asymmetric USP co-pilot loop:** Local turn/question/entity trigger (or manual hotkey) stages bounded transcript deltas to `agent` over USP live context staging (`ambient_hud`) and renders silent revision-bound HUD cards (`surface_id: "call_hud"`, `ephemeral: true`): Context Card, Suggested Talking Points, and Live Commitments (one-click promote to Reminders / `create_draft` follow-up).
- **Privacy-first wrap-up:** One-click "End Call & Summarize" commits a clean summary + action items into the durable USP thread and discards the ephemeral transcript buffer unless opted in.

## Acceptance criteria

- [ ] Floating non-activating macOS NSPanel HUD renders revision-bound call_hud cards smoothly without stealing focus from active call apps
- [ ] Dual-channel mic + system call audio capture and real-time STT run 100% on-device with zero raw audio egress and a persistent visible capture indicator
- [ ] Bounded transcript deltas stage cleanly over USP to the durable backend and update Context, Talking Points, and Live Commitments HUD cards silently
- [ ] End Call & Summarize commits a durable thread summary and action items while purging raw ephemeral transcript memory by default

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
