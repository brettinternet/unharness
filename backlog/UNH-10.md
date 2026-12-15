---
id: UNH-10
title: Build sandboxed Artifact and Image Viewer and Draft Cards
status: done
priority: medium
labels: [pwa, security, ux]
milestone: m4-cutover
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T01:25:04Z
---

Add lazy-fetched artifact previews (`GET /usp/v0/artifacts/:id`) opening on explicit user tap (never auto-opening) in a desktop drawer or mobile bottom sheet for Markdown, diffs, JSON, images, scriptless sandboxed HTML, and SVG rendered through `<img>`, plus Draft Cards for outbound text that lead with a hand-off (the share sheet, or a prefilled `mailto:`/`sms:` link when the draft names a channel) beside 1-tap copy and inline edit.

## Acceptance criteria

- [x] HTML artifacts render only in scriptless opaque-origin sandboxed iframes (`sandbox=""`, no `allow-same-origin`) and SVG only through `<img src="blob:...">`, so artifacts cannot reach parent storage or the network
  Evidence: Verified via bun test apps/web/src/__tests__/artifacts.test.ts (8 pass) and headless Chrome CDP against packages/reference-server: HTML renders only in <iframe sandbox="" srcDoc> (contentDocument null, XSS script blocked, parent localStorage untouched, zero CSP errors) and SVG renders only via <img src="blob:..."> (naturalWidth 120, zero inline <svg>, SVG script blocked).
- [x] `draft` artifacts render as cards with share-sheet or prefilled `mailto:`/`sms:` hand-off, 1-tap clipboard copy, and inline edit
  Evidence: Verified via bun test apps/web/src/__tests__/artifacts.test.ts (8 pass) and headless Chrome CDP against packages/reference-server proactive-briefing + SMS/other drafts: DraftCard renders prefilled mailto: and sms: links, Share button for other channel, 1-tap Copy, and inline Edit updating mailto: href live.
- [x] Large artifacts load lazily on tap and respect ETag/cache headers without slowing initial thread replay
  Evidence: Verified via bun test apps/web/src/__tests__/artifacts.test.ts (8 pass) and headless Chrome CDP: zero /usp/v0/artifacts/ fetches and no auto-open during initial thread replay; large >8KB markdown artifact fetches lazily on tap, Esc closes viewer, reopen serves from cache with zero repeat request; unit test confirms ETag If-None-Match / 304 Not Modified and Cache-Control freshness.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 2af6236: betterleaks 0 leaks, biome/shellcheck/prettier clean, tsc clean across all packages, 23 contract schemas verified, web bundle 124.31 KB gzip (< 150 KB budget), bl check clean, 109/109 tests passed.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD items checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified via git diff --stat: 0 existing tests deleted, skipped, or weakened; added 8 new tests in apps/web/src/__tests__/artifacts.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Implementation matches existing documented contracts in docs/design.md §3, docs/security.md §5, docs/protocol.md §7, and README.md with no protocol or user-facing spec divergence.
