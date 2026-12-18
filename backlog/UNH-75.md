---
id: UNH-75
title: Add ergonomic Live Voice PWA UX coexisting with voice_stt dictation
status: done
priority: high
labels: [pwa, ux, voice]
milestone: m6-live-voice
blocked_by: [UNH-73, UNH-74, UNH-88]
related: [UNH-68, UNH-16]
rank: "2"
created: 2026-12-17T18:05:32Z
updated: 2026-12-18T00:24:57Z
---

Add an ergonomic, lazy-loaded **Live Voice** experience in `apps/web` that coexists cleanly with Unharness's existing review-first `VoiceRecorder` (`voice_stt`) dictation—never replacing or degrading local transcription—and stays within the `< 150 KB` initial JS bundle budget. Build both audio transports against the contract from UNH-73 and the `live-voice` reference scenario from UNH-74. Read `docs/design.md` first: the three jobs, the calm rule, and no helper text all apply to a call.

### Coexistence & Entry Points

- **Keep `🎤` (`VoiceRecorder`) untouched:** Tap/hold dictation into the editable composer draft with offline zero-loss retry and local Whisper STT remains the default for composed messages.
- **Zero-bloat entry point:** When `capabilities.live_voice` is advertised (and scopes include `read` + `send`), the composer's rightmost circular action slot (currently occupied by `↑` Send or `■` Stop) shows a waveform `((•))` button when the composer is **empty and idle**:
  - Empty & idle: `[+]  Message…  [🎤]  [((•))]`
  - Typing or attachments: `((•))` swaps to `↑` Send
  - Active run & empty: `((•))` swaps to `■` Stop (Stop still never sits next to Send)
  - Also reachable anytime (including mid-run) via `ShellHeader`, `Cmd+K`, and `Cmd+Shift+L`.

### Active Call UX (Docked First, Optional Hands-Free)

- **Docked `LiveVoiceBar` (default):** Sits calmly between the Needs You dock and composer so the **thread and Needs You dock stay fully visible** while talking—users watch diffs, drafts, and tool activity appear live and confirm content-bound approvals with one thumb without hanging up. Shows phase (`Connecting`, `Listening`, `Speaking`, `Muted`, `Paused`), reduced-motion-safe idle-halting audio meter, 1–2 line live caption, active work badge, Mute (`Space` when input is empty), Expand (`⤢`), and End (`×`).
- **Silent context staging in Composer:** While a live call is active, typing/pasting + Enter or attaching an image via `+` posts silent reference context to `POST .../live/calls/:id/context` (matching `pi-live-codex`) so the user can share code, logs, or a photo and discuss it aloud before delegating. An active Needs You question reply ("Answering: …") or a `/` command keeps its normal send path and takes precedence over silent context staging.
- **Hands-Free Sheet (`LiveVoiceSheet`):** Expanding `LiveVoiceBar` opens a clean walking/driving focus view with large Mute/End controls, reactive audio bars, scrolling live transcript, and Needs You banner; swipe down returns to the docked strip. iOS stops capture when the screen locks, so the sheet holds the Screen Wake Lock for the whole call and falls back to the Resume bar the moment visibility is lost.
- **A call on another device:** When `live.started` names another device, the entry point becomes a quiet `On a call · <device>` state with Take over, which starts a call here and transfers it. A transferred or ended call collapses the bar on the device that lost it.
- **Durable trace in the thread:** User bubbles with `channel: "live_voice"` carry the same quiet origin label other channels use, and the call-end row renders as a system row whose transcript artifact opens in `ArtifactViewer`. Live captions never enter the timeline.

### Transport & Mobile Polish (`apps/web/src/lib/live-voice.ts`)

- **`webrtc`:** `RTCPeerConnection`, a synchronously gesture-unlocked `<audio>` element, and `AnalyserNode` metering.
- **`websocket`:** capture through an `AudioWorklet` resampled to the negotiated PCM16 rate, playback through a worklet ring buffer that flushes on barge-in, the `audio_ticket` sent as the first frame, echo cancellation that holds on the speaker (validated in the UNH-73 spike), and the worklet processor emitted as a same-origin static module asset (never inlined as `data:` or `blob:`) so `script-src 'self'` holds.
- The client picks the first transport in the backend's `transports` list that the browser supports. There is no client-side transport setting.
- Acquires `acquireVoiceWakeLock` during active calls, stops all `MediaStreamTrack`s immediately on end/cancel so AirPods snap back from HFP to stereo A2DP, and transitions cleanly to a one-tap **Resume** bar on visibility loss or VPN drops.
- Voice picker in Settings when the backend advertises multiple `voices[]`.

### Accessibility

Captions are the accessible equivalent of the audio and stay on by default. A polite live region announces phase changes and call end, never transcript tokens. Mute, Expand, End, Resume, and Take over are reachable by keyboard and VoiceOver with 44 pt targets, and the meter is still under `prefers-reduced-motion`.

## Acceptance criteria

- [x] Existing VoiceRecorder (voice_stt) dictation remains intact and separate; Live Voice enters via the empty-idle composer action slot (swapping cleanly with Send and Stop) plus ShellHeader, Cmd+K, and Cmd+Shift+L when capabilities.live_voice is advertised
  Evidence: bun test apps/web/src/__tests__/live-voice.test.ts (7 pass) and bun test e2e/live-voice.test.ts (2 pass) + e2e/voice-and-shortcut.test.ts (5 pass): VoiceRecorder stays intact; empty-idle composer slot swaps cleanly between live-voice, send, and stop; ShellHeader, Cmd+K, and Cmd+Shift+L enter Live Voice when advertised.
- [x] Lazy-loaded LiveVoiceBar keeps the thread and Needs You dock visible during active calls with mute/pause/resume, reduced-motion-safe level meter, live caption, composer silent context staging (notes + attachments), and an expandable hands-free sheet that holds the Screen Wake Lock
  Evidence: bun test apps/web/src/__tests__/live-voice.test.ts (7 pass) and bun test e2e/live-voice.test.ts (2 pass): lazy-loaded LiveVoiceController (8.83 KB gzip) renders LiveVoiceBar between Dock and Composer keeping thread and Needs You visible with mute/pause/resume, reduced-motion-safe meter, live caption, composer silent context staging (preserving Needs You and / precedence), and expandable LiveVoiceSheet holding Screen Wake Lock.
- [x] WebRTC and WebSocket audio clients handle gesture unlock, `audio_ticket` first-frame authentication, barge-in flush, immediate MediaStreamTrack teardown (AirPods A2DP restore), Screen Wake Lock, and visibility/VPN pause-resume, and pass unit/E2E tests against the reference-server scenario on both transports while keeping initial JS under 150 KB gzipped
  Evidence: task check:web-bundle (148.01 KB gzip < 150 KB budget, zero INEFFECTIVE_DYNAMIC_IMPORT warnings, static /worklets/live-voice-processor.js) + bun test apps/web/src/__tests__/live-voice.test.ts (7 pass) + bun test e2e/live-voice.test.ts (2 pass): both WebSocket (audio_ticket first-frame auth, barge-in flush, AudioWorklet) and WebRTC (gesture unlock, SDP offer/answer) clients handle track teardown, Wake Lock, and visibility/VPN pause-resume.

- [x] A call held by another device shows as a quiet on-a-call state with Take over, transferred and ended calls collapse the bar, `channel: "live_voice"` user bubbles carry an origin label, the call-end row opens its transcript artifact, and live captions never enter the timeline
  Evidence: bun test apps/web/src/__tests__/live-voice.test.ts (7 pass) and bun test e2e/live-voice.test.ts (2 pass): remote call renders quiet On a call bar with Take over, transferred/ended calls collapse bar, channel: live_voice user bubbles show Live Voice origin label, call-end system row opens transcript artifact in ArtifactViewer, and live captions never enter timeline.

- [x] Captions are on by default, a polite live region announces only phase changes and call end, every call control is operable by keyboard and VoiceOver with 44 pt targets, and docs/design.md §9 and §11 are updated
  Evidence: bun test e2e/live-voice.test.ts (2 pass) and task check:format (pass): captions on by default, polite live region announces only phase changes and call end (never transcript tokens), controls are keyboard/VoiceOver operable with >=44pt targets, Settings voice picker renders for multiple voices, and docs/design.md §9 and §11 are updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 81178d5 (security: 0 leaks, biome/shellcheck/prettier/typecheck/contract/backlog/web-bundle 148.01 KB gzip clean, all package tests pass incl. apps/web 213/213, e2e 68/68 pass).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD items checked with verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: No test was deleted, skipped, or weakened; added 7 unit tests in apps/web/src/__tests__/live-voice.test.ts and 2 Playwright E2E tests in e2e/live-voice.test.ts, updated e2e/composer-and-keyboard.test.ts for the new empty-idle Live Voice slot contract, and fixed midnight-window flake in apps/web/src/__tests__/artifacts.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §9 (Live Voice UX, coexistence, entry points, active call bar/sheet, context staging, cross-device transfer, durable trace, a11y, Settings voice picker) and §11 (Cmd+Shift+L, Space mute).
