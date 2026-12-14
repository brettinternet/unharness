---
id: UNH-8
title: Implement responsive Composer with Steer, Follow-up, Stop, Edit, and mobile viewport ergonomics
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-pwa
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Keep the composer permanently unlocked during active runs: default to `Steer` when busy with a quick toggle for `Follow-up`, add prominent `Stop` (`Esc`) and conditional `Edit & resend` (capability-gated), render `<16ms` optimistic bubbles reconciled via `idempotency_key`, and handle iOS `100dvh` + `visualViewport` virtual keyboards cleanly.

## Acceptance criteria

- [ ] Sending while a run is active dispatches `mode: 'steer'` (or `'follow_up'` when toggled) and `Stop` cancels the active run or subagent cleanly
- [ ] Optimistic user messages reconcile without duplication when echoed over SSE or retried after reconnect
- [ ] Composer respects `100dvh`, `visualViewport`, and `env(safe-area-inset-bottom)` without sliding behind mobile keyboards

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
