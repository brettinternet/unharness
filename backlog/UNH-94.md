---
id: UNH-94
title: Build macOS Silent Call Guide HUD with local-first dual-channel STT over USP
status: draft
type: feature
priority: low
labels: [apple, macos, voice]
milestone: m9-apple-ambient
blocked_by: [UNH-93, UNH-97, "github.com%2Fbrettinternet%2Fagent/tasks:BL-81"]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T21:11:10Z
---

Design reference: `docs/roadmap-2027.md` §5.3.

Keep in `draft` until the desktop spike (UNH-97) has set the latency budget and trigger policy and `../agent` BL-81 provides the ambient loop. Build the desktop call guide inside `apps/apple/UnharnessApp/` on `UnharnessKit` (UNH-93). It does not depend on the iOS client (UNH-16) or on the npm packages being published.

- **Floating non-activating `NSPanel`:** translucent, always on top, toggled by a global hotkey, never taking focus from the call app.
- **Local capture and transcription:** two channels through Core Audio process taps or ScreenCaptureKit (microphone as `me`, call audio as `other`), transcribed on-device on Apple silicon. Raw call audio never leaves the Mac. Optional window-title or OCR context is opt-in with a persistent visible indicator.
- **Consent:** a call is guided only after an explicit start, a recording indicator stays visible for its duration, and the app makes telling the other party easy. Recording law differs by jurisdiction and the default must be the cautious one.
- **Asymmetric loop over USP:** a local trigger or a hotkey stages bounded transcript deltas to the agent and renders the cards that come back (context, talking points, commitments with one-click promotion to a reminder or a draft), using whatever surface mechanism the spike and UNH-67 settle on.
- **Wrap-up:** End Call & Summarize commits a summary and action items to the durable thread and discards the transcript buffer unless the user opts to keep it.

## Acceptance criteria

- [ ] A floating non-activating macOS panel renders call guide cards without taking focus from active call apps
- [ ] Two-channel microphone and call audio capture and real-time transcription run on-device with zero raw audio egress and a persistent visible capture indicator
- [ ] Guidance starts only on an explicit per-call action, and the consent affordance decided in UNH-97 is present
- [ ] Bounded transcript deltas reach the backend over USP and update context, talking points, and commitments cards within the latency budget from UNH-97
- [ ] End Call & Summarize commits a durable summary and action items and purges the transcript buffer by default

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
