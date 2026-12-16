---
id: UNH-32
title: Add in-thread content search with match navigation and scroll-to-message
status: done
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T00:02:01Z
updated: 2026-12-16T00:12:51Z
---

Add fast, privacy-local thread content search so users can find earlier messages, code snippets, tool outputs, and artifact titles and jump directly to them in the timeline. Support searching cached/loaded thread events (and paging/fetching older session history when needed), stepping between matches, scrolling the target message into view with a brief highlight, and temporarily revealing history folded behind a local /clear watermark when jumping to an older match.

## Acceptance criteria

- [x] Search UI opens cleanly from desktop (Cmd+F / search button) and mobile (drawer or header trigger) without crowding the minimal header, and closes cleanly on Esc without stopping active runs
  Evidence: bun test e2e/thread-search.test.ts: desktop Cmd+F and mobile header search button open ThreadSearchBar cleanly without crowding header, and Esc closes search without stopping active runs (2 pass, 0 fail).
- [x] Queries match user/assistant message text, artifact titles, and activity summaries case-insensitively with match count and previous/next navigation
  Evidence: bun test apps/web/src/__tests__/thread-search.test.ts (3 pass, 0 fail) and e2e/thread-search.test.ts (2 pass, 0 fail): case-insensitive matching across user/assistant text, code snippets, artifact titles, and activity summaries/steps with match count and prev/next navigation.
- [x] Selecting or stepping to a match scrolls the target message into view (including loading older paginated history or expanding a /clear fold if needed) and highlights it briefly without breaking pin-to-end when dismissed
  Evidence: bun test e2e/thread-search.test.ts: stepping to matches shifts sliding window, loads older paginated history on demand in long-thread, scrolls target into center view with brief accent highlight, and preserves pin-to-end when dismissed (2 pass, 0 fail).
- [x] Unit and Playwright E2E tests verify search matching, match navigation, scroll-to-target positioning, and Esc dismissal, and docs/design.md is updated
  Evidence: Added apps/web/src/__tests__/thread-search.test.ts (3 pass), e2e/thread-search.test.ts (2 pass), and updated docs/design.md (§2, §3, §11).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 318fd26 (merged to main at 9cecee1): security, biome, shellcheck, prettier, typecheck, contract, web-bundle (133.01 KB gzip), backlog, worktree (4/4), packages (69+71+17), e2e (19/19).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added 3 unit tests and 2 Playwright E2E tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md (§2 minimal header, §3 in-thread search, §11 Cmd+F shortcut) and SettingsView desktop shortcuts in the same commit.

## Summary

Implemented privacy-local in-thread content search (apps/web/src/lib/search.ts, ThreadSearchBar.tsx, Shell.tsx, ThreadView.tsx) with desktop Cmd+F and mobile header trigger, case-insensitive matching across messages/artifacts/activity, prev/next navigation, on-demand older history paging, sliding-window scroll-to-target with brief highlight, Esc dismissal without stopping runs, unit + Playwright E2E tests, and docs/design.md updates. Merged to main at 9cecee1 (commit 318fd26).
