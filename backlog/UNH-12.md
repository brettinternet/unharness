---
id: UNH-12
title: Implement content-free VAPID Web Push and background reconnect recovery
status: todo
priority: high
labels: [pwa, push, security]
milestone: m2-pwa
blocked_by: [UNH-5, UNH-9]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:41Z
---

Implement Workbox Service Worker push handling and guided notification opt-in (including iOS Add-to-Home-Screen checklist) for the home backend only. Handle content-free wake envelopes (`kind`, `backend_id`, `session_id`, `target_id`, `urgency`), always show a notification (collapsed per session via `tag`), deep-link notification clicks directly to the session, approval, or question, and reconcile missed SSE events on `visibilitychange` and `online`.

## Acceptance criteria

- [ ] Only the home backend registers a push subscription (`POST /v1/push/subscriptions`, idempotent per device/endpoint), only after an explicit user gesture; payloads are content-free, Service Worker fetches titles via `GET /v1/attention` or `GET /v1/sessions` (never SSE), and every push shows a notification
- [ ] Clicking a notification focuses or opens the PWA directly to the target backend, session, and approval or question card
- [ ] Returning from background (`visibilitychange` -> `visible`) resumes SSE from `Last-Event-ID` cleanly without duplicate events or stuck spinners

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
