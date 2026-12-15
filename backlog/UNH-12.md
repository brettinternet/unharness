---
id: UNH-12
title: Implement push doorbells with sealed previews and background reconnect recovery
status: done
priority: medium
labels: [pwa, push, security]
milestone: m3-parity
blocked_by: [UNH-21, UNH-5, UNH-9]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T20:02:59Z
---

Implement push end to end as validated by the iPhone push spike: the server-helper subscription registry, doorbell delivery, and preview sealing; the reference server's push sender; and the client's service-worker push handling with a guided notification opt-in that starts with the iOS Add-to-Home-Screen step. Doorbells are content-free; a device that turns previews on registers a key and gets AES-256-GCM sealed text. Always show a notification (collapsed per session via `tag`), set the app badge to the Needs You count, open notification taps on the target's dock card or message, and reconcile missed SSE events on `visibilitychange` and `online`.

## Acceptance criteria

- [x] The client registers a push subscription (`POST /usp/v0/push/subscriptions`, idempotent per device/endpoint) only after an explicit user gesture; payloads carry no plaintext content, and every push shows a notification
  Evidence: Verified by packages/reference-server/src/__tests__/push.test.ts (POST /usp/v0/push/subscriptions idempotency & content-free doorbells), apps/web/src/__tests__/push.test.ts (SW always shows notification on declarative/classic push), and e2e/push-doorbells.test.ts (0 permission calls before user gesture; registers on explicit Enable click); task ci passed.
- [x] With previews on, the notification shows the sealed preview with the backend unreachable; a tampered ciphertext, a missing key, or previews off shows the generic prompt; seal/open round trips and tamper rejection are unit-tested
  Evidence: Verified by packages/protocol/src/__tests__/server-push.test.ts (AES-256-GCM + JCS AAD sealPreview/openPreview round-trip, tamper/nonce/wrong-key/AAD mismatch rejection, 1 KiB bound) and apps/web/src/__tests__/push.test.ts (SW decrypts sealed preview offline with fetch throwing, falls back to generic prompt on tampered ciphertext, missing key, or previews off); task ci passed.
- [x] Tapping a notification focuses or opens the PWA on the target's dock card or message, and the app badge matches the Needs You count
  Evidence: Verified by apps/web/src/__tests__/push.test.ts (SW notificationclick focuses+postMessage or openWindow, #open= extraction & history.replaceState stripping, declarative push never calls setAppBadge while classic push sets badge) and e2e/push-doorbells.test.ts (#open= opens target dock approval card, strips hash, and syncs navigator.setAppBadge to Needs You count); task ci passed.
- [x] Returning from background (`visibilitychange` -> `visible`) resumes SSE from `Last-Event-ID` cleanly without duplicate events or stuck spinners
  Evidence: Verified by apps/web/src/__tests__/reducer-and-streams.test.ts (offline-resume convergence without duplicates) and e2e/push-doorbells.test.ts (visibilitychange hidden->visible resumes SSE with Last-Event-ID, delivers missed durable event once, clears Reconnecting indicator); task ci passed.
- [x] The preview key is deleted with its subscription on unsubscribe, on device revocation, and when previews are toggled off (re-registering with `preview_key: null` or omitted)
  Evidence: Verified by packages/protocol/src/__tests__/server-push.test.ts, packages/reference-server/src/__tests__/push.test.ts (preview_key deleted on preview_key:null/omitted, DELETE /usp/v0/push/subscriptions/:id, and DELETE /usp/v0/devices/current), and e2e/push-doorbells.test.ts (non-extractable IDB CryptoKey deleted on toggle off and unsubscribe); task ci passed.

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
