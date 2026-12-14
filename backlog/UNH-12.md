---
id: UNH-12
title: Implement content-free VAPID Web Push and background reconnect recovery
status: todo
priority: high
labels: [pwa, push, security]
milestone: m2-pwa
blocked_by: [UNH-5, UNH-9]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Implement Workbox Service Worker push handling and guided notification opt-in (including iOS Add-to-Home-Screen checklist). Handle content-free wake envelopes (`kind`, `backend_id`, `session_id`, `event_id`, `urgency`), deep-link notification clicks directly to the session/approval card, and reconcile missed SSE events on `visibilitychange` and `online`.

## Acceptance criteria

- [ ] Push subscription registers VAPID endpoint via `POST /v1/push/subscribe` only after explicit user gesture; zero plaintext message bodies required in push payload
- [ ] Clicking a notification focuses or opens the PWA directly to the target backend, session, and approval card
- [ ] Returning from background (`visibilitychange` -> `visible`) resumes SSE from `Last-Event-ID` cleanly without duplicate events or stuck spinners

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
