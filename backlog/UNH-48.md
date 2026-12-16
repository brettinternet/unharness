---
id: UNH-48
title: Support quiet push urgency and per-alert notification tags in USP push doorbells
status: todo
priority: medium
labels: [protocol, push, pwa]
files:
  - packages/protocol/src/schemas/push.ts
  - packages/protocol/src/server/push.ts
  - packages/protocol/schemas/
  - apps/web/public/sw.js
  - docs/protocol.md
created: 2026-12-16T07:13:13Z
updated: 2026-12-16T07:13:17Z
---

When using Unharness PWA Web Push as a Pushover replacement for a personal agent proactive notifications and scheduled digests, two small USP push doorbell limitations cause usability friction:

1. Notification clobbering in the OS tray: buildDeclarativePushMessage in packages/protocol/src/server/push.ts currently hardcodes notification.tag to doorbell.session_id. When two distinct proactive alerts arrive in the same main session (e.g. a backup warning followed by a disk-pressure alert), the second notification silently overwrites the first in the lock-screen tray.
2. No quiet/low urgency for digests: PushUrgencySchema in packages/protocol/src/schemas/push.ts only supports normal | high. Scheduled digests and low-priority batched summaries need RFC 8030 Urgency: low delivery and silent browser notification presentation so they appear without buzzing or waking the user.

### Design & Scope (in-place usp/1, no version bump)
- Schema (packages/protocol/src/schemas/push.ts):
  - Expand PushUrgencySchema to z.enum(["low", "normal", "high"]).
  - Add optional tag field to PushDoorbellSchema (bounded non-empty string, 1..128 safe chars) and DispatchDoorbellInput in packages/protocol/src/server/push.ts.
  - Regenerate JSON schemas under packages/protocol/schemas/ in the same change.
- Server Push Dispatcher (packages/protocol/src/server/push.ts):
  - Set notification.tag in buildDeclarativePushMessage to input.doorbell.tag ?? input.doorbell.session_id (preserving existing default behavior when omitted).
  - Verify buildDoorbellAad continues binding tag and urgency into the AES-256-GCM sealed preview AAD so relays cannot splice or alter metadata.
  - Forward low urgency in PushSendInput.urgency to transports for RFC 8030 Urgency: low.
- Service Worker (apps/web/public/sw.js):
  - Honor proposed.tag || doorbell?.tag || doorbell?.session_id || "unharness" when showing notifications.
  - Pass silent: doorbell?.urgency === "low" to self.registration.showNotification(...).
  - Preserve the iOS WebKit declarative push invariant: never call or await navigator.setAppBadge() on declarative wakes (event.notification != null && event.data == null).
- Docs & Conformance:
  - Update docs/protocol.md §9 (Push Doorbells) and conformance/unit tests across packages/protocol and apps/web.

## Acceptance criteria

- [ ] PushUrgencySchema supports low | normal | high and PushDoorbellSchema accepts an optional bounded tag field, with packages/protocol/schemas/ regenerated and docs/protocol.md §9 updated on usp/1
- [ ] buildDeclarativePushMessage uses doorbell.tag when provided (defaulting to doorbell.session_id) and buildDoorbellAad cryptographically binds tag and urgency into sealed preview AAD
- [ ] apps/web/public/sw.js honors per-alert notification tags and sets silent: true when doorbell.urgency === low while preserving iOS WebKit declarative push rules
- [ ] Protocol and web unit tests cover low urgency, custom tag vs session_id fallback, sealed preview AAD tamper rejection on tag/urgency change, and silent notification options

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
