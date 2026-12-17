---
id: UNH-85
title: "Add in-app device management: list, revoke, and pair from a paired device"
status: done
priority: low
labels: [protocol, security, pwa]
rank: m
created: 2026-12-17T19:47:47Z
updated: 2026-12-17T22:08:23Z
---

Pairing a second device or revoking a lost phone needs shell access to the backend today: pairing links come from the backend's CLI, and listing or revoking other devices is outside the protocol (`docs/protocol.md` §2.1). For a containerized agent that means reaching into the container at the moment a phone is lost. Bring both into the client behind a scope that ordinary devices do not hold.

### Contract (`docs/protocol.md`, `docs/security.md`, `packages/protocol`, Server Helpers)

- A new `admin` scope that pairing codes do not carry unless minted with it, and a `device_admin` capability. Shortcut and script tokens never hold it.
- List devices (name, scopes, credential kind, created and last-seen times, which one is the caller); no token material is ever returned.
- Revoke a device: its credential stops working at once, its open streams close, and its push subscription and preview key are deleted.
- Mint a pairing code from a paired device: scopes never exceed the minter's, `admin` is granted only when asked for explicitly, and the code keeps today's properties (256-bit, single use, 90 seconds, hashed at rest, rate-limited, delivered as a URL fragment).
- Document the threat model: what a script running in an `admin` device could do, and why the scope is separate from `approve`.

### Client

- Settings gains Devices: the list with last-seen times and a mark on this device, and Revoke with a confirmation.
- Add device shows a QR rendered locally (bundled encoder, lazy-loaded, no network) and a copyable link with the expiry countdown, behind a deliberate gesture because the code is a credential. The view clears on expiry and whenever the app is hidden.
- Hidden entirely without the capability or the scope.

### Verification

Conformance for scope enforcement, scope ceilings on minted codes, and revocation closing a live stream. E2E for pairing a second browser context from the first and revoking it.

## Acceptance criteria

- [x] docs/protocol.md, docs/security.md, packages/protocol, and the server helpers define the `admin` scope, the `device_admin` capability, device listing without token material, device revocation that closes live streams and deletes push state, and pairing-code minting whose scopes never exceed the minter; conformance covers each
  Evidence: bun run --cwd packages/protocol test (86 pass) + bun run --cwd packages/reference-server test (22 pass, 23/23 conformance checks including device_admin.scope_enforcement, device_admin.list_devices_no_token_material, device_admin.mint_pairing_code_scope_ceiling, device_admin.revoke_closes_live_stream) + task check:contract passed.
- [x] Settings lists devices with last-seen times and a mark on the current one, revokes with confirmation, and pairs a new device through a locally rendered QR and link behind a deliberate gesture, clearing on expiry or when the app is hidden
  Evidence: bun test e2e/device-management.test.ts (2/2 pass) verified Settings Devices list with This device badge and last-seen time, Revoke with confirmation dialog, Add device behind deliberate Generate pairing link gesture with local SVG QR + countdown + copyable #pair= link, and immediate clear on visibilitychange hidden + expiry.
- [x] The surface is absent without the capability or scope, the QR encoder is lazy-loaded with initial JS under 150 KB gzipped, and E2E covers pairing a second browser context and revoking it
  Evidence: task check:web-bundle passed (initial JS 126.09 KB gzip < 150 KB; lazy QR chunk /assets/qr-*.js 3.79 KB gzip) and bun test e2e/device-management.test.ts (2/2 pass) verified surface absence without admin scope or device_admin capability, pairing a second isolated browser context from the first, and revoking it with live stream closure.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit b298754 (security, check, test, and 46/46 E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD criteria checked with explicit command + result evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: All existing tests preserved and passing (86 protocol, 22 reference-server, 184 web, 46 E2E); added unit, conformance, and E2E tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (endpoint table, capabilities, §2.1 device_admin & admin scope) and docs/security.md (§3 admin scope threat model vs approve) and regenerated packages/protocol/schemas/openapi.json in commit b298754.
