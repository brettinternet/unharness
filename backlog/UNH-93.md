---
id: UNH-93
title: Add UnharnessKit Swift package with schema-driven USP client and golden-stream conformance tests
status: draft
type: feature
priority: low
labels: [apple, protocol]
milestone: m9-apple-ambient
blocked_by: [UNH-84]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T20:23:44Z
---

Design reference: `docs/roadmap-2027.md` §5.1.

Keep in `draft` until `UNH-84` freezes `usp/1`. Build the shared Swift 6 core library inside the `unharness` monorepo (`apps/apple/Packages/UnharnessKit/`) so iOS/iPadOS and macOS clients share one tested protocol engine:

- Typed `Codable` models matching frozen `packages/protocol/schemas/` (with forward-compatible unknown event/field tolerance).
- Resumable `URLSession` SSE reader (`Last-Event-ID`, `Authorization: Bearer` header — never query-string tokens, idempotency UUIDv7 helper).
- RFC 8785 JCS canonicalization + SHA-256 `action_hash` recomputation matching `packages/protocol/src/action-hash.ts` test vectors.
- Per-device AES-256-GCM sealed push preview decryption and hardware post-quantum approval signing via `SecureEnclave.MLDSA65`.
- Swift Testing suite replaying every scenario in `packages/protocol/golden/*.jsonl`.

## Acceptance criteria

- [ ] apps/apple/Packages/UnharnessKit compiles cleanly under Swift 6 strict concurrency for iOS, iPadOS, and macOS targets
- [ ] JCS + SHA-256 action_hash verification matches packages/protocol canonical test vectors byte-for-byte
- [ ] SSE decoder and state reducer replay all packages/protocol/golden/*.jsonl fixtures cleanly and tolerate unknown events, fields, and enum values
- [ ] AES-256-GCM sealed preview decryption and SecureEnclave.MLDSA65 approval signing APIs are covered by unit tests

- [ ] Offline-first SwiftData cache queues outbound messages and drafts locally and replays them cleanly with UUIDv7 idempotency keys on reconnect

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
