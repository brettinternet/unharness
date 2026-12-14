---
id: UNH-19
title: Build client store with IndexedDB cache, stream resume, and connection states
status: todo
priority: high
labels: [pwa]
milestone: m2-mirror
blocked_by: [UNH-5]
created: 2026-12-14T22:50:06Z
updated: 2026-12-14T22:50:09Z
---

Build the client data layer: one reducer that applies durable events, snapshots, and live drafts from the session stream and the backend stream, persisted to IndexedDB keyed by backend ID so a cold start paints the cached thread before the network answers. Resume with `Last-Event-ID` on `visibilitychange`, `online`, and missed keepalives. Model the connection states from `docs/design.md` §7 (live, reconnecting, unreachable) so the cached thread stays readable when the backend cannot be reached.

## Acceptance criteria

- [ ] Snapshots and replayed events pass through the same reducer, and killing and reopening the app mid-answer (`offline-resume` scenario) converges without duplicate or missing events
- [ ] Cold start paints the cached thread from IndexedDB before the network responds, and the `long-thread` scenario records script-start-to-first-paint with `performance.measure` against the `< 100 ms` budget
- [ ] With the backend unreachable the cached thread stays readable, the unreachable state shows one line with Retry, and the stream recovers on return without a reload
- [ ] Unit tests cover replay deduplication, epoch-change reset, and replacement of a live draft by its durable `message.created`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
