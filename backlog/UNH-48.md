---
id: UNH-48
title: Support quiet push urgency and per-alert notification tags in USP push doorbells
status: done
priority: medium
labels: [protocol, push, pwa]
files:
  - packages/protocol/src/schemas/push.ts
  - packages/protocol/src/server/push.ts
  - packages/protocol/schemas/
  - apps/web/public/sw.js
  - docs/protocol.md
created: 2026-12-16T07:13:13Z
updated: 2026-12-16T07:21:39Z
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

- [x] PushUrgencySchema supports low | normal | high and PushDoorbellSchema accepts an optional bounded tag field, with packages/protocol/schemas/ regenerated and docs/protocol.md §9 updated on usp/1
  Evidence: Updated PushUrgencySchema (low|normal|high) and PushDoorbellTagSchema (1..128 safe chars) in packages/protocol/src/schemas/push.ts, regenerated packages/protocol/schemas/openapi.json, and updated docs/protocol.md §9; verified via bun run generate:contract and task ci (contract.test.ts zero drift).
- [x] buildDeclarativePushMessage uses doorbell.tag when provided (defaulting to doorbell.session_id) and buildDoorbellAad cryptographically binds tag and urgency into sealed preview AAD
  Evidence: Updated buildDeclarativePushMessage and PushDispatcher.sendDoorbell in packages/protocol/src/server/push.ts to use doorbell.tag ?? doorbell.session_id and bind tag+urgency in buildDoorbellAad; verified via packages/protocol/src/__tests__/server-push.test.ts (9/9 pass).
- [x] apps/web/public/sw.js honors per-alert notification tags and sets silent: true when doorbell.urgency === low while preserving iOS WebKit declarative push rules
  Evidence: Updated apps/web/public/sw.js to honor proposed.tag || doorbell?.tag || doorbell?.session_id || 'unharness' and pass silent: doorbell?.urgency === 'low' while never calling setAppBadge on declarative wakes; verified via apps/web/src/__tests__/push.test.ts (9/9 pass).
- [x] Protocol and web unit tests cover low urgency, custom tag vs session_id fallback, sealed preview AAD tamper rejection on tag/urgency change, and silent notification options
  Evidence: Added protocol and web unit tests covering low urgency, custom tag vs session_id fallback, AAD tamper rejection on tag/urgency mutation, and silent notification options; verified via bun test (31/31 pass across schemas, server-push, and web push tests).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 52a2b46 (protocol 71/71, web 130/130, reference-server 17/17, e2e 36/36, format/lint/typecheck/build all green), merged to main at 2062b3b.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified via git diff 52a2b46: only added assertions and new test cases; no test was deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md §9 and docs/security.md §6 alongside the schema and SW changes in commit 52a2b46.

## Summary

Added low push urgency and optional bounded per-alert notification tag (1..128 safe chars) to USP push doorbells on usp/1, regenerated OpenAPI schemas, updated PushDispatcher/buildDeclarativePushMessage and apps/web/public/sw.js (per-alert tag fallback + silent: true on low urgency preserving iOS WebKit declarative rules), updated docs/protocol.md §9 and docs/security.md §6, and added protocol/web unit tests. Merged to main at 2062b3b (commit 52a2b46); task ci passed.
