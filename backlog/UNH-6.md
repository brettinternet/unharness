---
id: UNH-6
title: Build thread-first navigation with Needs You inbox, Sessions list, and Cmd-K switcher
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-pwa
blocked_by: [UNH-5]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:16:41Z
---

Open straight into the `default` (or last-viewed) session. Build the calm desktop sidebar and mobile drawer with two groups: `Needs You` (individual approvals and questions across all backends, actionable in place) and `Sessions` (client-local pins first, then recency, filterable by backend, with an inline activity dot). Keep badges live with one `GET /v1/events` stream per backend, sync read state through the read cursor, and add a `Cmd+K` keyboard switcher.

## Acceptance criteria

- [ ] `Needs You` lists individual approvals and questions across all backends driven directly by each backend `GET /v1/events` stream (no per-session SSE fan-out), hides when empty, and clears items as they resolve on any device
- [ ] Sessions show pins first, then recency, without a central server; rows never change group or position when runs start or stop; launch opens the `default` or last-viewed session
- [ ] `Cmd+K` filters and switches sessions cleanly via keyboard; mobile drawer operates smoothly with touch targets and safe-area insets

- [ ] Opening a thread advances the backend read cursor and clears its badge on a second connected client

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
