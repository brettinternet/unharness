---
id: UNH-93
title: Add UnharnessKit Swift package with schema-driven USP client and golden-stream conformance tests
status: todo
type: feature
priority: medium
labels: [apple, protocol]
milestone: m9-apple-ambient
blocked_by: [UNH-98]
created: 2026-12-19T19:01:20Z
updated: 2026-12-20T17:52:59Z
---

Design reference: `docs/roadmap-2027.md` §1.1 and §5.1.

Promoted ahead of the recorded decision: the call guide spike (UNH-97) already has a working native capture path, native clients are a stated goal, and the kit is useful to both the call guide and an iOS client. It does not wait for the freeze: the release waits for clients worth publicizing (UNH-99), and a second client built while `usp/1` can still change is the contract's best test. Contract changes reach it through the shared fixtures (UNH-98), so drift fails its build. This is the first non-TypeScript client, so it also sets the pattern every later platform follows: one protocol kit and one app per platform under `apps/<platform>`, sharing the contract's artifacts and none of its code.

Scaffold `apps/apple`:

- SwiftPM, outside the Bun workspace. Confirm Bun tolerates an `apps/*` directory with no `package.json`, or narrow the workspace glob.
- `task ci:apple` plus a macOS CI job that runs only when `apps/apple/**` or the contract artifacts (`packages/protocol/schemas/`, `golden/`, `vectors/`) change. `task ci` stays the Linux gate and needs no Xcode.
- Signing identifiers (team, bundle, provisioning) live in a gitignored local xcconfig; committed files carry placeholders.
- `apps/apple/AGENTS.md` carries the platform rules.

Build `apps/apple/Packages/UnharnessKit/` (Swift 6):

- Typed `Codable` models matching `packages/protocol/schemas/`, tolerant of unknown events, fields, and enum values.
- A resumable `URLSession` SSE reader (`Last-Event-ID`, `Authorization: Bearer` header, never a query-string token) and a UUIDv7 idempotency helper.
- RFC 8785 JCS and SHA-256 `action_hash` recomputation, checked against `packages/protocol/vectors/` (UNH-98).
- A reducer checked against every golden stream and its expected snapshot (UNH-98).
- Per-device AES-256-GCM sealed push preview decryption and hardware post-quantum approval signing through `SecureEnclave.MLDSA65`.
- An offline SwiftData cache that queues outbound messages and drafts and replays them with UUIDv7 idempotency keys on reconnect.

## Acceptance criteria

- [ ] apps/apple builds outside the Bun workspace through task ci:apple and a path-filtered macOS CI job, task ci on Linux is unaffected, and signing identifiers exist only in a gitignored local xcconfig
- [ ] apps/apple/AGENTS.md documents the platform rules and the kit-plus-app layout
- [ ] UnharnessKit compiles under Swift 6 strict concurrency for iOS, iPadOS, and macOS
- [ ] JCS and SHA-256 action_hash verification matches packages/protocol/vectors byte for byte
- [ ] The SSE decoder and reducer replay every golden stream to the state its expected snapshot describes, and tolerate unknown events, fields, and enum values
- [ ] AES-256-GCM sealed preview decryption and SecureEnclave.MLDSA65 approval signing are covered by unit tests
- [ ] The offline SwiftData cache queues outbound messages and drafts and replays them with UUIDv7 idempotency keys on reconnect

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
