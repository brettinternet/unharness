---
id: UNH-36
title: "Add thread reading and steering ergonomics: day dividers, quote-reply, share/clean copy, search text highlights, and TTFT status"
status: done
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T03:02:27Z
---

Improve daily reading and mid-conversation steering in durable multi-day assistant threads without adding visual clutter. Add quiet day dividers between dates, selection/action quote-reply into the composer, mobile Web Share and clean plain/rich-text copy on assistant messages, substring match highlighting for in-thread search, and a calm TTFT waiting indicator before the first token or activity step arrives.

## Acceptance criteria

- [x] ThreadView renders quiet centered day dividers (Today, Yesterday, formatted date) between days and exposes full accessible/hover timestamps on messages
  Evidence: Unit tests (apps/web/src/__tests__/thread-ergonomics.test.ts) and E2E (e2e/thread-ergonomics.test.ts) passed via task ci on commit 67c19d7: verified Today/Yesterday/formatted-date day dividers and full hover/accessible <time> timestamps on user and assistant messages.
- [x] Selecting assistant prose (or activating a quiet Quote action) inserts a Markdown blockquote into the composer and focuses it for fast follow-up steering
  Evidence: Unit tests (apps/web/src/__tests__/thread-ergonomics.test.ts) and E2E (e2e/thread-ergonomics.test.ts) passed via task ci on commit 67c19d7: verified selection Quote pill and quiet MessageActions Quote button insert Markdown blockquotes into #composer-input and focus it synchronously.
- [x] Assistant MessageActions supports native Share (Web Share API where available) and clean plain/rich-text copy alongside raw Markdown copy
  Evidence: Unit tests (apps/web/src/__tests__/thread-ergonomics.test.ts) and E2E (e2e/thread-ergonomics.test.ts) passed via task ci on commit 67c19d7: verified MessageActions clean plain/rich-text copy (ClipboardItem text/plain + text/html), raw Markdown copy, and native Web Share API button when navigator.share is available.
- [x] In-thread search highlights matched substrings inside visible rows (e.g. via CSS Custom Highlight API) without mutating memoized Markdown DOM or breaking pin-to-end
  Evidence: E2E (e2e/thread-ergonomics.test.ts and e2e/thread-search.test.ts) passed via task ci on commit 67c19d7: verified CSS Custom Highlight API populates unharness-search-match and unharness-search-active ranges across visible rows without mutating memoized Markdown DOM (same node reference, zero <mark> tags) and clears on Esc while preserving pin-to-end.
- [x] Active runs display a calm pulsing waiting indicator with elapsed seconds before the first activity step or token delta arrives, with unit/E2E tests and docs/design.md updated
  Evidence: Unit tests (apps/web/src/__tests__/thread-ergonomics.test.ts) and E2E (e2e/thread-ergonomics.test.ts) passed via task ci on commit 67c19d7: verified calm pulsing TTFT waiting indicator renders with ticking elapsed seconds after run.started, disappears on first activity step or token delta, and docs/design.md §3 is updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed cleanly on rebased final commit a5f85de (onto main a576e7a with UNH-34, UNH-35, and UNH-38): security, biome, shellcheck, prettier, typecheck, contract, initial JS bundle 148.12 KB gzip (151679 B / budget 153600 B), backlog check, 189 unit tests, 30/30 E2E tests.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD criteria carry concrete --evidence referencing task ci and test results on commit 67c19d7.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added 5 unit tests in apps/web/src/__tests__/thread-ergonomics.test.ts and 1 E2E suite in e2e/thread-ergonomics.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §3 (Thread) in commit 67c19d7 to reflect day dividers, full timestamps, quote-reply, clean/raw copy and native Share, CSS Custom Highlight API search highlights, and the TTFT waiting indicator.

## Summary

Implemented UNH-36 thread reading and steering ergonomics and rebased cleanly onto main (a576e7a) in commit a5f85de preserving UNH-34, UNH-35, and UNH-38: quiet centered day dividers (Today, Yesterday, formatted local date) and full hover/accessible timestamps; selection Quote pill and MessageActions Quote button inserting Markdown blockquotes into the composer with synchronous focus; MessageActions clean plain/rich-text copy (supporting UNH-35 callouts, task lists, nested lists, aligned tables, and UNH-38 inline/block math and Mermaid diagrams) alongside raw Markdown copy and feature-detected Web Share API; CSS Custom Highlight API substring search highlights without mutating memoized Markdown DOM or breaking pin-to-end; and a calm pulsing TTFT waiting indicator with elapsed seconds. Verified with full task ci (189 unit tests, 30/30 E2E tests, 148.12 KB gzip initial bundle).
