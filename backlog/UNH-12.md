---
id: UNH-12
title: Implement push doorbells with sealed previews and background reconnect recovery
status: todo
priority: medium
labels: [pwa, push, security]
milestone: m3-parity
blocked_by: [UNH-21, UNH-5, UNH-9]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T23:19:36Z
---

Implement push end to end as validated by the iPhone push spike: the server-helper subscription registry, doorbell delivery, and preview sealing; the reference server's push sender; and the client's service-worker push handling with a guided notification opt-in that starts with the iOS Add-to-Home-Screen step. Doorbells are content-free; a device that turns previews on registers a key and gets AES-256-GCM sealed text. Always show a notification (collapsed per session via `tag`), set the app badge to the Needs You count, open notification taps on the target's dock card or message, and reconcile missed SSE events on `visibilitychange` and `online`.

## Acceptance criteria

- [ ] The client registers a push subscription (`POST /usp/v0/push/subscriptions`, idempotent per device/endpoint) only after an explicit user gesture; payloads carry no plaintext content, and every push shows a notification
- [ ] With previews on, the notification shows the sealed preview with the backend unreachable; a tampered ciphertext, a missing key, or previews off shows the generic prompt; seal/open round trips and tamper rejection are unit-tested
- [ ] Tapping a notification focuses or opens the PWA on the target's dock card or message, and the app badge matches the Needs You count
- [ ] Returning from background (`visibilitychange` -> `visible`) resumes SSE from `Last-Event-ID` cleanly without duplicate events or stuck spinners
- [ ] The preview key is deleted with its subscription on unsubscribe, on device revocation, and when previews are toggled off (re-registering with `preview_key: null` or omitted)

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
