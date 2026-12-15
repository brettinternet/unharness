---
id: UNH-19
title: Build client store with IndexedDB cache, stream resume, and connection states
status: done
priority: high
labels: [pwa]
milestone: m2-mirror
blocked_by: [UNH-5]
created: 2026-12-14T22:50:06Z
updated: 2026-12-15T00:52:24Z
---

Build the client data layer: one reducer that applies durable events, snapshots, and live drafts from the session stream and the backend stream, persisted to IndexedDB keyed by backend ID so a cold start paints the cached thread before the network answers. Resume with `Last-Event-ID` on `visibilitychange`, `online`, and missed keepalives. Model the connection states from `docs/design.md` §7 (live, reconnecting, unreachable) so the cached thread stays readable when the backend cannot be reached.

## Acceptance criteria

- [x] Snapshots and replayed events pass through the same reducer, and killing and reopening the app mid-answer (`offline-resume` scenario) converges without duplicate or missing events
  Evidence: apps/web/src/state/reducer.ts routes session.snapshot and replayed durable events through applyDurableEventToThread; bun test apps/web/src/__tests__/reducer-and-streams.test.ts (6 pass) + Chrome CDP verification against reference-server scenario offline-resume confirmed 19 durable events + live draft converge on reload with Last-Event-ID and 0 duplicates (userMsgCount=5, uniqueUserMsgCount=5).
- [x] Cold start paints the cached thread from IndexedDB before the network responds, and the `long-thread` scenario records script-start-to-first-paint with `performance.measure` against the `< 100 ms` budget
  Evidence: apps/web/src/lib/storage.ts loads home backend, cache, active thread, and drafts in one IndexedDB readonly transaction preloaded in main.tsx; Chrome CDP against reference-server scenario long-thread recorded performance.measure unharness:cold-start-to-first-paint = 7.3 ms (offline-resume = 7.1 ms), well under the 100 ms budget, with task check:web-bundle = 110.52 KB gzip (budget 150 KB).
- [x] With the backend unreachable the cached thread stays readable, the unreachable state shows one line with Retry, and the stream recovers on return without a reload
  Evidence: apps/web/src/lib/stream-manager.ts models live/reconnecting/unreachable states with visibilitychange, online, offline, and keepalive resume; bun test apps/web/src/__tests__/reducer-and-streams.test.ts + Chrome CDP stopping and restarting reference-server confirmed cached thread stayed readable (eventCount=19), composer stayed unlocked (composerDisabled=false), banner showed one line with Retry, and stream recovered to live automatically without reload.
- [x] Unit tests cover replay deduplication, epoch-change reset, and replacement of a live draft by its durable `message.created`
  Evidence: bun test apps/web/src/__tests__/reducer-and-streams.test.ts passes all 6 tests covering replay deduplication, epoch-change reset, live draft replacement by durable message.created, sessions.snapshot default selection, offline-resume convergence, and unreachable recovery.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 8861303 (betterleaks 0 leaks, biome 0 errors/0 warnings, shellcheck, prettier, tsc --noEmit across all packages, USP contract verified, web bundle 110.52 KB gzip, bl check 0 findings, 83/83 tests pass).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: All existing tests preserved and passing (54 protocol, 14 web, 11 reference-server, 4 scripts = 83 pass, 0 fail); 6 new unit/integration tests added.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Implementation adheres verbatim to docs/design.md (§2, §3, §7, §10) and docs/protocol.md (§2.2, §3); no wire protocol or user-facing spec changes required.
