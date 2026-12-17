---
id: UNH-75
title: Add ergonomic Live Voice PWA UX coexisting with voice_stt dictation
status: draft
priority: low
labels: [pwa, ux, voice]
blocked_by: [UNH-73, UNH-74]
related: [UNH-68, UNH-16]
created: 2026-12-17T18:05:32Z
updated: 2026-12-17T18:05:32Z
---

Add an ergonomic, lazy-loaded **Live Voice** experience in `apps/web` that coexists cleanly with Unharness's existing review-first `VoiceRecorder` (`voice_stt`) dictation—never replacing or degrading local transcription—and stays within the `< 150 KB` initial JS bundle budget.

### Coexistence & Entry Points

- **Keep `🎤` (`VoiceRecorder`) untouched:** Tap/hold dictation into the editable composer draft with offline zero-loss retry and local Whisper STT remains the default for composed messages.
- **Zero-bloat entry point:** When `capabilities.live_voice` is advertised (and scopes include `read` + `send`), the composer's rightmost circular action slot (currently occupied by `↑` Send or `■` Stop) shows a waveform `((•))` button when the composer is **empty and idle**:
  - Empty & idle: `[+]  Message…  [🎤]  [((•))]`
  - Typing or attachments: `((•))` swaps to `↑` Send
  - Active run & empty: `((•))` swaps to `■` Stop (Stop still never sits next to Send)
  - Also reachable anytime (including mid-run) via `ShellHeader`, `Cmd+K`, and `Ctrl+L`.

### Active Call UX (Docked First, Optional Hands-Free)

- **Docked `LiveVoiceBar` (default):** Sits calmly between the Needs You dock and composer so the **thread and Needs You dock stay fully visible** while talking—users watch diffs, drafts, and tool activity appear live and confirm content-bound approvals with one thumb without hanging up. Shows phase (`Connecting`, `Listening`, `Speaking`, `Muted`, `Paused`), reduced-motion-safe idle-halting audio meter, 1–2 line live caption, active work badge, Mute (`Space` when input is empty), Expand (`⤢`), and End (`×`).
- **Silent context staging in Composer:** While a live call is active, typing/pasting + Enter or attaching an image via `+` posts silent reference context to `POST .../live/calls/:id/context` (matching `pi-live-codex`) so the user can share code, logs, or a photo and discuss it aloud before delegating.
- **Optional Hands-Free Sheet (`LiveVoiceSheet`):** Expanding `LiveVoiceBar` opens a clean walking/driving focus view with large Mute/End controls, reactive audio bars, scrolling live transcript, and Needs You banner; swipe down returns to the docked strip.
- **Transport & mobile polish (`apps/web/src/lib/live-voice.ts`):**
  - Supports negotiated `webrtc` (`RTCPeerConnection`, synchronous gesture-unlocked `<audio>`, `AnalyserNode` metering) and `websocket` audio streaming.
  - Acquires `acquireVoiceWakeLock` during active calls, stops all `MediaStreamTrack`s immediately on end/cancel so AirPods snap back from HFP to stereo A2DP, and transitions cleanly to a one-tap **Resume** bar on visibility loss or VPN drops.
  - Optional voice picker in Settings when the backend advertises multiple `voices[]`.

## Acceptance criteria

- [ ] Existing VoiceRecorder (voice_stt) dictation remains intact and separate; Live Voice enters via the empty-idle composer action slot (swapping cleanly with Send and Stop) plus ShellHeader, Cmd+K, and Ctrl+L when capabilities.live_voice is advertised
- [ ] Lazy-loaded LiveVoiceBar keeps the thread and Needs You dock visible during active calls with mute/pause/resume, reduced-motion-safe level meter, live caption, composer silent context staging (notes + attachments), and an optional expandable hands-free sheet
- [ ] WebRTC and WebSocket audio clients handle gesture unlock, immediate MediaStreamTrack teardown (AirPods A2DP restore), Screen Wake Lock, visibility/VPN pause-resume, and pass unit/E2E tests against the reference-server scenario while keeping initial JS under 150 KB gzipped

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
