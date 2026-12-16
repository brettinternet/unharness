---
id: UNH-60
title: Clear and update the inline Unread divider on explicit session boundaries
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:10:54Z
updated: 2026-12-16T22:34:47Z
---

In apps/web/src/lib/useThreadScrollWindow.ts, unreadDividerAfterSeq is captured once on initial session landing and only cleared when switching sessions. Single-session users (or users staying in one thread) therefore see a stale Unread divider indefinitely after catching up and replying, and new unread messages arriving while a tab is unfocused do not establish a fresh divider boundary. Keep the inline Unread divider decoupled from immediate read_seq advancement (no timer or instant vanish on scroll), and manage its lifecycle on explicit user/window boundaries instead.

## Acceptance criteria

- [x] Inline Unread divider remains visible as a reading bookmark while scrolling through unread messages and does not clear immediately when read_seq advances or on a timer
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts (15/15 pass) and bun test e2e/daily-friction.test.ts (4/4 pass): divider stays visible after read_seq advances to last_seq without timer or instant scroll clear
- [x] Sending a message in the active thread clears the inline Unread divider
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts (15/15 pass) and bun test e2e/daily-friction.test.ts (4/4 pass): sending a message via composer clears unreadDividerAfterSeq and detaches [data-testid="unread-divider"]
- [x] Returning focus/visibility to the active thread clears a stale Unread divider when the session is already caught up (read_seq >= last_seq)
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts (15/15 pass) and bun test e2e/daily-friction.test.ts (4/4 pass): returning focus/visibility clears stale divider when read_seq >= last_seq and preserves bookmark when read_seq < last_seq
- [x] When new unread events arrive while the window is hidden or unfocused on the active session, the Unread divider updates to the new read_seq boundary
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts (15/15 pass) and bun test e2e/daily-friction.test.ts (4/4 pass): new unread events arriving while hidden/unfocused update unreadDividerAfterSeq to the new read_seq boundary
- [x] docs/design.md documents the Unread divider lifecycle and automated tests cover the state transitions
  Evidence: docs/design.md documents the Unread divider lifecycle; unit tests in apps/web/src/__tests__/timeline-and-thread.test.ts and E2E test in e2e/daily-friction.test.ts pass under task ci

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit a30c155 (merged to main @ fbcaf93): 148 web tests, 21 reference-server tests, protocol tests, 39/39 Playwright E2E tests, biome, prettier, typecheck, betterleaks, bundle check
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD criteria checked with explicit command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff main~1..main confirms only new unit and E2E tests were added; zero tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated in the same commit (a30c155) to document the Unread divider lifecycle

## Summary

Implemented explicit-boundary lifecycle for the inline Unread divider via reduceUnreadDividerAfterSeq in apps/web/src/lib/useThreadScrollWindow.ts (keeps divider as a reading bookmark while read_seq advances, clears on send or focus/visibility return when caught up using effectiveReadSeq = max(session.read_seq, lastSentReadSeqRef), and updates to the new read_seq boundary when unread events arrive while hidden/unfocused). Documented in docs/design.md and verified with unit tests (apps/web/src/__tests__/timeline-and-thread.test.ts), Playwright E2E (e2e/daily-friction.test.ts), and full task ci. Merged to main at fbcaf93 (feature commit a30c155).
