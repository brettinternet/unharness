---
id: UNH-6
title: Build session switcher with pins and Cmd-K for multi-session backends
status: todo
priority: low
labels: [pwa, ux]
milestone: m5-expansion
blocked_by: [UNH-14]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:50:14Z
---

When a backend lists more than one session, show a mobile drawer and desktop sidebar of sessions (client-local pins first, then recency, with an inline activity dot and unread and Needs You badges) and a `Cmd+K` switcher. With one session none of this renders. Badges stay live from the backend `GET /usp/v0/events` stream; the dock already aggregates attention across sessions.

## Acceptance criteria

- [ ] The switcher renders only when the backend lists more than one session; with one session there is no sidebar, drawer, or list
- [ ] Sessions show pins first, then recency; rows never change group or position when runs start or stop; launch opens the `default` or last-viewed session
- [ ] `Cmd+K` filters and switches sessions via keyboard; the mobile drawer works with touch targets and safe-area insets
- [ ] Unread and Needs You badges update live from one backend stream with no per-session SSE fan-out

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
