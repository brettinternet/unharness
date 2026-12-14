---
id: UNH-8
title: Implement Composer with Steer, Follow-up, Stop, commands, offline outbox, and mobile viewport ergonomics
status: todo
priority: medium
labels: [pwa, ux]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:50:11Z
---

Keep the composer permanently unlocked during active runs. `Enter` sends (steering while busy), `Shift+Enter` adds a newline, `Opt+Enter` or mobile long-press queues a follow-up, `Cmd+.` stops, and `Esc` only closes overlays. One action button is Send when there is text and Stop when the composer is empty during a run. Show the server's `steered`/`queued` disposition on sent bubbles, list the backend's `commands[]` when the text starts with `/` and render a `handled` command and its system reply as compact rows, render same-frame optimistic bubbles reconciled via `idempotency_key`, persist unsent text per session, queue offline sends in an IndexedDB outbox, and handle iOS `100dvh` + `visualViewport` virtual keyboards cleanly.

## Acceptance criteria

- [ ] Enter sends (steer while busy), Opt+Enter or long-press queues, Cmd+. stops, Esc never stops a run, and the single action button switches between Send and Stop by composer content
- [ ] Optimistic messages show their server disposition (`steered`/`queued`), persist it across reload via `message.created.disposition`, reflect canceled queued messages via `message.updated`, and reconcile without duplication when echoed over SSE, retried after reconnect, or flushed from the offline outbox
- [ ] Typing `/` lists the backend's `commands[]`, and a `handled` command and its `role: "system"` reply render as compact system rows
- [ ] Composer respects `100dvh`, `visualViewport`, and `env(safe-area-inset-bottom)` without sliding behind mobile keyboards
- [ ] Unsent composer text survives reload and app termination per session

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
