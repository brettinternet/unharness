---
id: UNH-50
title: Suppress push notifications when session is actively focused across devices
status: done
priority: medium
labels: [protocol, push, pwa]
created: 2026-12-16T15:50:40Z
updated: 2026-12-16T16:16:04Z
---

Currently, a push notification banner still pops up even when the user is actively reading that exact session in the foreground PWA or on another device.

Suppression must happen server-side before PushDispatcher.sendDoorbell rather than inside apps/web/public/sw.js:
- On iOS Declarative Web Push (web_push: 8030, mutable: true), skipping showNotification() in the service worker causes WebKit to display the unmutated generic fallback anyway.
- On classic Web Push (userVisibleOnly: true), iOS revokes push subscriptions after repeated silent pushes.

### Design & Scope (in-place usp/1, no version bump)
- Per-device presence state keyed by device_id (already tied to auth credentials and PushSubscriptionRecord.device_id):
  - States: focused (visibilityState === "visible" && document.hasFocus(), with a short activity/heartbeat TTL so an unattended focused window expires), visible (visibilityState === "visible" && !document.hasFocus(), e.g. tab open on a second monitor or behind another app), and hidden.
  - Carries session_id (the currently viewed session, if any).
- Cross-device suppression matrix in PushDispatcher.sendDoorbell:
  - Any device actively focused on session_id (fresh TTL) -> suppress push to all devices.
  - Device X is visible (tab open, window not focused) on session_id -> suppress push to Device X only (SSE already renders the message there), still push to other devices (e.g. phone) so an open desktop tab never swallows mobile alerts.
  - No device viewing session_id (or all hidden/stale) -> push to all subscribed devices.
- Focus-gated auto-read cursor + grace window:
  - Gate ThreadView automatic evaluateReadCursor (POST /sessions/:id/read) on document.hasFocus() (or recent user interaction) so an unfocused open desktop tab does not silently mark messages read.
  - Add a short read-cursor grace window (2-3s) for kind: "message" doorbells so an active reader advancing read_seq cancels push before delivery.
- Files: packages/protocol/src/schemas/, packages/protocol/src/server/push.ts, packages/protocol/schemas/, packages/reference-server/src/server.ts, apps/web/src/components/ThreadView.tsx, apps/web/src/lib/, docs/protocol.md.

## Acceptance criteria

- [x] USP defines lightweight per-device presence reporting (focused | visible | hidden with active session_id and TTL expiry) in packages/protocol on usp/1, with packages/protocol/schemas/ regenerated and docs/protocol.md updated
  Evidence: Added DevicePresenceStateSchema, DevicePresenceRequestSchema, DevicePresenceResponseSchema, and POST /presence in packages/protocol/src/schemas/push.ts and contract.ts, regenerated packages/protocol/schemas/openapi.json, and updated docs/protocol.md; verified via bun run generate:contract and packages/protocol/src/__tests__/contract.test.ts (zero drift).
- [x] PushDispatcher.sendDoorbell filters target subscriptions using cross-device presence: suppresses all devices when any device is actively focused on session_id, suppresses only the visible-but-unfocused device while still notifying other devices, and notifies all devices otherwise
  Evidence: Added DevicePresenceRegistry and presence filtering in PushDispatcher.sendDoorbell (packages/protocol/src/server/push.ts) and wired POST /usp/v1/presence in packages/reference-server/src/server.ts; verified via server-push.test.ts (11/11 pass) and reference-server push.test.ts (4/4 pass).
- [x] Web client reports focus/visibility transitions and heartbeats for the active session and gates ThreadView automatic POST /sessions/:id/read advancement on window focus so an unattended open tab does not silently mark messages read
  Evidence: Added reportDevicePresence (apps/web/src/lib/api.ts), DevicePresenceReporter + canAutoAdvanceReadCursor (apps/web/src/lib/presence.ts), wired reporter in Shell.tsx, and focus-gated ThreadView evaluateReadCursor + window focus listener; verified via apps/web/src/__tests__/push.test.ts (11/11 pass) and task ci.
- [x] Message doorbells support a short read-cursor grace window that cancels push dispatch if read_seq advances past the message before expiry, while preserving iOS WebKit declarative push invariants (never suppressing inside sw.js)
  Evidence: Added graceMs + isAlreadyRead with tracked shutdown-safe timers in PushDispatcher.sendDoorbell and wired messagePushGraceMs in reference-server without suppressing inside sw.js; verified via server-push.test.ts, reference-server push.test.ts, and e2e/push-doorbells.test.ts.
- [x] Protocol, reference-server, and web unit tests cover focused all-device suppression, visible-unfocused single-device suppression, stale presence TTL expiry, and focus-gated read cursor advancement
  Evidence: Added unit and integration tests across packages/protocol/src/__tests__/server-push.test.ts, packages/reference-server/src/__tests__/push.test.ts, and apps/web/src/__tests__/push.test.ts; verified via task ci (protocol 73/73, web 132/132, reference-server 18/18, e2e 36/36).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 62faaa3 (protocol 73/73, web 132/132, reference-server 18/18, e2e 36/36, format/lint/typecheck/build all green).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified via git show --stat 62faaa3: only added new tests and assertions; no existing test was deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md endpoint table, scope table, and §9 Presence & Cross-Device Push Suppression in commit 62faaa3.

## Summary

Implemented cross-device presence-based push suppression on usp/1: added POST /usp/v1/presence schemas and OpenAPI contract, DevicePresenceRegistry and PushDispatcher presence + read-cursor grace-window filtering (with shutdown-safe timer cancellation), reference-server /presence route and messagePushGraceMs wiring, web DevicePresenceReporter + focus-gated ThreadView auto-read cursor, docs/protocol.md updates, and unit/integration tests. Merged to main at 62faaa3; task ci passed.
