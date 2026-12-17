---
id: UNH-25
title: Add secondary cross-origin backends with bearer credentials
status: done
priority: medium
labels: [pwa, security]
milestone: m7-general-client
blocked_by: [UNH-77, UNH-81]
related: [UNH-66, UNH-73]
rank: h
created: 2026-12-14T22:50:07Z
updated: 2026-12-17T23:44:25Z
---

Let the client add backends beyond its home backend from a `#pair=` link: cross-origin, HTTPS only, with a bearer token stored in IndexedDB and exact-origin CORS on the backend. Sessions and Needs You items from secondary backends merge into the switcher and the dock, labeled by backend and filterable (and feed cleanly into optional Priority grouping and Peek tiles in UNH-66). Secondary backends never register push; their attention reaches a closed phone through the home backend's agent or on next open. Client state is already keyed by backend ID, so this needs no migration.

The bridge (UNH-81) is the second backend this is built and verified against. It is the first backend anyone adds beside a personal assistant (`docs/architecture.md` §6, topology 3), and its attention webhook is how a needs-you event reaches a closed phone through the home backend's agent.

- Adding a backend lives in Settings under Connection: open or paste a pairing link whose origin differs from the home origin. Removing one sits beside it.
- One `GET /events` stream per backend, each with its own connection state (`docs/design.md` §7 applies per backend), so an unreachable secondary backend never degrades the home backend.
- Session rows reuse the metadata presentation from UNH-77. A backend label shows only when more than one backend is connected.
- Deep links must name the backend. Decide the path shape and keep existing home-backend links working.
- **CSP boundary for cross-origin backends:** today `apps/web/vite.config.ts` bakes `connect-src 'self'` into a build-time `<meta http-equiv="Content-Security-Policy">` tag and `packages/protocol/src/csp.ts` (`validateStrictCsp`) forbids any non-`'self'` connect origin; because browsers intersect `<meta>` and HTTP CSP headers, cross-origin `fetch` and `wss:` calls are blocked. Move `connect-src` enforcement to the HTTP response header served by `createStaticBundleHandler` (keeping strict `default-src 'none'`, `script-src 'self'`, `img-src 'self' blob:`, zero `unsafe-inline`, and zero wildcard `*` or bare `https:` tokens): default to `connect-src 'self'` so single-backend installs stay unchanged, and accept an explicit `allowedConnectOrigins` allowlist of exact `https://` (or loopback) origins that appends both `https://` and `wss://` for each configured secondary backend. Update `apps/web/scripts/check-bundle.ts`, `packages/protocol/src/csp.ts`, and `docs/security.md` §5 accordingly, and surface an actionable notice in Settings → Connection if a pasted pairing origin is blocked by the home backend's CSP.
- **Shared exact-origin CORS helper:** move exact-origin CORS handling (covering `GET, POST, PUT, PATCH, DELETE, OPTIONS` and `Authorization, Content-Type, Last-Event-ID`, never `*`) into `@unharness/protocol/server` so `packages/reference-server` and `packages/bridge` share one implementation.
- Live Voice on a secondary backend works through the `audio_ticket` flow from UNH-73 once its origin is allowlisted in `connect-src`.
- Update `docs/design.md` §2 and §7 and `docs/security.md` §5 in the same change.

## Acceptance criteria

- [x] A second backend (a second reference server, or the bridge) added from a pairing link shows its sessions and Needs You items beside the home backend's, labeled by backend
  Evidence: bun test apps/web/src/__tests__/secondary-backends.test.ts (4 pass) and bun test e2e/secondary-backends.test.ts (2 pass): pairing a cross-origin secondary backend via #pair= link merges sessions and Needs You items labeled by backend with backend filter and /b/<backend_id>/s/<session_id> deep links.
- [x] The client refuses plaintext `http://` for non-loopback backends, stores the bearer token only in IndexedDB, and never sends it in a URL
  Evidence: bun test apps/web/src/__tests__/secondary-backends.test.ts (4 pass): parseSecondaryPairingInput refuses non-loopback http:// and credential query params; pairSecondaryBackend/fetchBackendInfo/streams send bearer tokens exclusively in Authorization header with credentials: omit (never in URLs); bearerToken persists only in IndexedDB PersistedBackendRecord.
- [x] Removing a secondary backend revokes its credential and purges its local data without touching the home backend
  Evidence: bun test apps/web/src/__tests__/secondary-backends.test.ts (4 pass): unpairSecondaryBackend calls DELETE /usp/v1/devices/current (subsequent /info returns 401 unauthorized) and purgeBackendStorage + purgeBackend clear only the secondary backend while leaving home backend sessions, store state, and phase untouched.
- [x] Only the home backend holds a push subscription
  Evidence: bun test apps/web/src/__tests__/secondary-backends.test.ts (4 pass): enablePushNotifications rejects isHome: false and SettingsView renders NotificationsSection only for the home backend (backend.isHome === true).

- [x] An unreachable secondary backend leaves the home backend sessions, dock, and sends fully working and its own cached sessions readable, each backend showing its own connection state
  Evidence: bun test apps/web/src/__tests__/secondary-backends.test.ts (4 pass) and bun test e2e/secondary-backends.test.ts (2 pass): stopping the secondary backend transitions only the secondary backend to unreachable while keeping its cached sessions readable and leaving home backend live with sessions, dock, and sends working.

- [x] Home-backend CSP enforces `connect-src 'self'` by default and supports exact operator-configured `allowedConnectOrigins` (`https:` + `wss:`) via `createStaticBundleHandler` without wildcard `https:` or `*` weakening; exact-origin CORS helper lives in `@unharness/protocol/server`; docs/security.md §5 and docs/design.md §2 and §7 are updated
  Evidence: bun test packages/protocol/src/__tests__/server-static-bundle.test.ts (8 pass), task check:web-bundle (146.39 KB / 150 KB gzip), and bun test e2e/secondary-backends.test.ts (2 pass): createStaticBundleHandler enforces connect-src 'self' by default and supports exact allowedConnectOrigins (https+wss / loopback http+ws) rejecting wildcards/bare schemes; shared exact-origin CORS helper lives in @unharness/protocol/server and is used by reference-server and bridge; docs/security.md §5 and docs/design.md §2 and §7 updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit d3e89cf (betterleaks, biome, shellcheck, prettier, tsc across all 4 packages, check:web-bundle 146.39 KB gzip, 205 web + 87 protocol + 27 reference-server + 12 bridge unit tests, 65 Playwright E2E tests across 23 files).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 6 acceptance criteria and 4 DoD criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added unit/integration coverage in server-static-bundle.test.ts, router.test.ts, secondary-backends.test.ts, and Playwright E2E coverage in e2e/secondary-backends.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/security.md §5 (HTTP CSP connect-src boundary, allowedConnectOrigins, shared exact-origin CORS helper) and docs/design.md §2 and §7 (secondary backends, merged switcher/dock, /b/<backend_id>/s/<session_id> deep links, per-backend connection states).
