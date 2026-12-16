---
id: UNH-64
title: Add shape-coded session state marks, hold-on-hover Undo notices, and queued follow-up controls
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:34:25Z
---

Sharpen glanceability and recovery across the sidebar, toast feedback, and the Needs You / Queued dock:
- Shape-coded session state marks: replace the single working dot in SessionSwitcher/SessionDrawer with a compact colorblind-safe geometric mark whose shape encodes state (stepping 4-quadrant square for working, pause bars for Needs You, cross for failed/error, solid for unread, hollow for idle/read), remaining still under prefers-reduced-motion.
- Hold-on-hover Undo notices: add a lightweight edge toast surface whose dismiss countdown pauses on pointer hover or keyboard focus and protects labeled Undo actions from eviction by routine notices; wire it to /clear and Remove from thread feedback.
- Queued follow-up controls: allow tapping a queued follow-up in the Dock to pull it back into the composer (Edit) or promote it to steer, and when stopping a run that has queued follow-ups, surface a compact dismissible bar (Send / Dismiss) so queued messages are not silently lost.

## Acceptance criteria

- [ ] Session rows render a colorblind-safe shape-coded state mark distinguishing working, Needs You, error, unread, and idle states with accessible labels and reduced-motion stillness
- [ ] An edge notice toast pauses its dismiss timer on hover/focus, preserves labeled Undo notices under burst updates, and supports /clear and message-removal feedback
- [ ] Queued follow-ups in the Dock can be pulled back to the composer for editing or promoted to steer, and stopping a run with queued messages exposes a clear Send/Dismiss recovery bar
- [ ] Unit tests cover state-mark mapping, notice timer/eviction semantics, and queued follow-up edit/recovery flows

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
