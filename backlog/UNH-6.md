---
id: UNH-6
title: Build session switcher with pins and Cmd-K for multi-session backends
status: done
priority: low
labels: [pwa, ux]
milestone: m5-expansion
blocked_by: [UNH-14]
created: 2026-12-14T21:36:41Z
updated: 2026-12-15T22:31:41Z
---

When a backend lists more than one session, show a mobile drawer and desktop sidebar of sessions (client-local pins first, then recency, with an inline activity dot and unread and Needs You badges) and a `Cmd+K` switcher. With one session none of this renders. Badges stay live from the backend `GET /usp/v0/events` stream; the dock already aggregates attention across sessions.

## Acceptance criteria

- [x] The switcher renders only when the backend lists more than one session; with one session there is no sidebar, drawer, or list
  Evidence: e2e/session-switcher.test.ts: hides switcher completely when backend lists only one session (0 sidebar, 0 mobile button, 0 Cmd+K palette)
- [x] Sessions show pins first, then recency; rows never change group or position when runs start or stop; launch opens the `default` or last-viewed session
  Evidence: apps/web/src/__tests__/session-switcher.test.ts + e2e/session-switcher.test.ts: pins first then frozen recency order never jumps on run.started/run.finished; reload reopens last-viewed session and preserves pins
- [x] `Cmd+K` filters and switches sessions via keyboard; the mobile drawer works with touch targets and safe-area insets
  Evidence: e2e/session-switcher.test.ts: Control+K/Meta+K filters and switches via keyboard, Escape closes cleanly; 390x844 mobile drawer verified >=44px touch targets and safe-area-inset padding
- [x] Unread and Needs You badges update live from one backend stream with no per-session SSE fan-out
  Evidence: e2e/session-switcher.test.ts: live unread, Needs You, and activity dot updates on inactive ops session via single GET /usp/v1/events stream with zero /usp/v1/sessions/ops/events SSE fan-out

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
