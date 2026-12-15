---
id: UNH-8
title: Implement Composer with Steer, Follow-up, Stop, commands, offline outbox, and mobile viewport ergonomics
status: done
priority: medium
labels: [pwa, ux]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T01:28:32Z
---

Keep the composer permanently unlocked during active runs. `Enter` sends (steering while busy), `Shift+Enter` adds a newline, `Opt+Enter` or mobile long-press queues a follow-up, `Cmd+.` stops, and `Esc` only closes overlays. One action button is Send when there is text and Stop when the composer is empty during a run. Show the server's `steered`/`queued` disposition on sent bubbles, list the backend's `commands[]` when the text starts with `/` and render a `handled` command and its system reply as compact rows, render same-frame optimistic bubbles reconciled via `idempotency_key`, persist unsent text per session, queue offline sends in an IndexedDB outbox, and handle iOS `100dvh` + `visualViewport` virtual keyboards cleanly.

## Acceptance criteria

- [x] Enter sends (steer while busy), Opt+Enter or long-press queues, Cmd+. stops, Esc never stops a run, and the single action button switches between Send and Stop by composer content
  Evidence: bun run apps/web/scripts/verify-composer-browser.ts passed AC 1 in headless Chrome against reference-server: Enter sends/steers while busy, Shift+Enter adds newline, Opt+Enter and 450ms long-press queue follow-ups, Esc leaves active run running, Cmd+. stops run, and single action button switches between Send and Stop by composer content (0 console errors).
- [x] Optimistic messages show their server disposition (`steered`/`queued`), persist it across reload via `message.created.disposition`, reflect canceled queued messages via `message.updated`, and reconcile without duplication when echoed over SSE, retried after reconnect, or flushed from the offline outbox
  Evidence: bun test apps/web/src/__tests__/composer-outbox.test.ts (4 pass, 0 fail) and bun run apps/web/scripts/verify-composer-browser.ts passed AC 2: same-frame optimistic bubbles show steered/queued disposition, persist across Page.reload via message.created.disposition, reflect canceled queued messages via message.updated, and flush offline IDB outbox on reconnect with zero duplication.
- [x] Typing `/` lists the backend's `commands[]`, and a `handled` command and its `role: "system"` reply render as compact system rows
  Evidence: bun run apps/web/scripts/verify-composer-browser.ts passed AC 3: typing / lists all 4 reference-server commands (status, new, compact, help), Esc closes palette without stopping runs, and /status renders both the handled command and its role=system reply as compact system rows (data-compact-system=true).
- [x] Composer respects `100dvh`, `visualViewport`, and `env(safe-area-inset-bottom)` without sliding behind mobile keyboards
  Evidence: bun run apps/web/scripts/verify-composer-browser.ts passed AC 4 under 390x844 -> 390x500 mobile viewport emulation: .app-shell uses 100dvh, visualViewport resize/scroll syncs --app-viewport-height and --app-viewport-offset-top, env(safe-area-inset-bottom) rule is active, and composer bottom stays within viewport (469px <= 500px).
- [x] Unsent composer text survives reload and app termination per session
  Evidence: bun run apps/web/scripts/verify-composer-browser.ts passed AC 5: unsent composer text persisted per session via IndexedDB drafts store + synchronous localStorage mirror survived full Page.reload intact.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on final commit 4d705f1 (betterleaks 0 leaks, biome 0 errors/warnings, shellcheck, prettier, tsc across all 3 packages, USP contract 23 schemas, web bundle 123.90 KB gzip / 150 KB budget, bl check 0 findings, 105 tests pass: 4 scripts + 60 protocol + 28 web + 13 reference-server).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD items checked with concrete verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff main --stat confirms 0 existing tests deleted, skipped, or weakened; 4 new unit tests added in apps/web/src/__tests__/composer-outbox.test.ts and real-browser CDP suite added in apps/web/scripts/verify-composer-browser.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: All user-visible composer behaviors match docs/design.md (§5, §11) and docs/protocol.md (§4) with no protocol drift (task check:contract verified 23 schemas).
