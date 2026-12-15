---
id: UNH-7
title: Build streaming thread view with activity lines, first-unread landing, and history paging
status: done
priority: high
labels: [pwa, ux]
milestone: m2-mirror
blocked_by: [UNH-19]
created: 2026-12-14T21:36:41Z
updated: 2026-12-15T01:11:40Z
---

Implement the prose-first thread from `docs/design.md` §3: full-width assistant prose, compact user bubbles, one activity line per stretch of thinking, tool calls, and subagent steps (expandable to steps and step detail), origin labels for proactive and scheduled messages, and context-marker dividers. Render live drafts from deltas and `message.partial` and replace them in place with the durable `message.created`. Land on the first unread event under a divider, advance the read cursor to the last event scrolled into view, and page older history from `GET /usp/v0/sessions/:id/history`. Markdown renders with zero raw HTML, safe URL schemes only, and no remote images. Meet the streaming and long-thread budgets in `docs/architecture.md` §4; the mechanism is free, and list virtualization is added only if a budget is missed.

## Acceptance criteria

- [x] In the `fast-stream` scenario at 4x CPU throttle, a performance trace shows no main-thread task over 50 ms attributable to streaming, and the view stays pinned to the end until the user scrolls up
  Evidence: bun run apps/web/scripts/verify-thread-browser.ts (fast-stream @ 4x CPU throttle): 22 main-thread tasks traced, max=2.90ms, >50ms=0; distFromBottom=0.0px while streaming; user scroll up stayed unpinned at 96px with Jump to latest button.
- [x] In the `long-thread` scenario the rendered DOM node count stays bounded as history pages in, and scrolling up loads older events with no jump in scroll position
  Evidence: bun run apps/web/scripts/verify-thread-browser.ts (long-thread 2,000 events): loaded events 100 -> 400 via GET /usp/v0/sessions/main/history, maxRenderedRows=80 (cap 80), maxDomNodes=242, maxScrollJump=0.47px.
- [x] Markdown renderer strips raw HTML and unsafe URL schemes (`javascript:`, `data:`) and renders remote images as inert links, verified by XSS and exfiltration regression tests
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts: 6/6 XSS & exfiltration regression tests passed (raw HTML/scripts/event handlers stripped, javascript:/data:/vbscript:/obfuscated schemes stripped, remote images rendered as inert links with zero <img> elements, safe https:/http:/mailto: links show destination host).
- [x] Consecutive thinking, tool, and subagent steps collapse into one activity line that expands to its steps, and reopening mid-answer renders `message.partial` content without duplicating the final message
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts (4/4 pass) & bun run apps/web/scripts/verify-thread-browser.ts (offline-resume): activity line collapsed tool+thinking into 2 steps, expanded steps and step detail, and replaced message.partial with durable msg_or_a_05 count=1 (zero duplication).
- [x] Opening a thread with unread events lands on the first one under a divider, and the read cursor advances only to events scrolled into view, clearing the badge on a second connected client
  Evidence: bun run apps/web/scripts/verify-thread-browser.ts (two browser contexts): Client A landed on unread-divider (dividerTop=16.0px, distFromBottom=3312px), read_seq advanced only to visible rows (27/49 from 6), then scrolling to bottom advanced read_seq to 49/49 and cleared Client B unread-badge via live session.updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit f953c91 (betterleaks 0 leaks, biome 93 files clean, shellcheck clean, prettier clean, tsc 0 errors, 23 USP schemas verified, initial JS bundle 119.31 KB gzip < 150 KB, bl check clean, 101 tests 0 failures).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with concrete commands and measured results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero existing tests deleted, skipped, or weakened; added 10 new tests across markdown.test.ts and timeline-and-thread.test.ts (24 total in apps/web).
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Implemented user-visible thread behavior exactly matching docs/design.md §3, docs/architecture.md §4, docs/security.md §5, and docs/protocol.md with no protocol changes.
