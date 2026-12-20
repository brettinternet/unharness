---
id: UNH-93
title: Add UnharnessKit Swift package with schema-driven USP client and golden-stream conformance tests
status: done
type: feature
priority: medium
labels: [apple, protocol]
milestone: m9-apple-ambient
blocked_by: [UNH-98]
created: 2026-12-19T19:01:20Z
updated: 2026-12-20T19:07:08Z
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

- [x] apps/apple builds outside the Bun workspace through task ci:apple and a path-filtered macOS CI job, task ci on Linux is unaffected, and signing identifiers exist only in a gitignored local xcconfig
  Evidence: task ci:apple passed; .github/workflows/ci-apple.yaml path-filtered to apps/apple/** and packages/protocol/{schemas,golden,vectors}/**; bun install --frozen-lockfile unchanged; task ci passed unaffected; git check-ignore confirmed apps/apple/Config/Local.xcconfig is ignored while Base.xcconfig holds placeholders.
- [x] apps/apple/AGENTS.md documents the platform rules and the kit-plus-app layout
  Evidence: apps/apple/AGENTS.md created documenting kit-plus-app layout (Packages/UnharnessKit + UnharnessApp), Swift 6 strict concurrency, contract boundary, security invariants, and verification commands; Prettier formatted cleanly.
- [x] UnharnessKit compiles under Swift 6 strict concurrency for iOS, iPadOS, and macOS
  Evidence: task ci:apple passed: swift test (macOS) + xcodebuild build for generic/platform=iOS Simulator and generic/platform=iOS (iOS/iPadOS) all succeeded with zero warnings under Swift 6 language mode.
- [x] JCS and SHA-256 action_hash verification matches packages/protocol/vectors byte for byte
  Evidence: swift test ContractVectorsTests passed: all vectors in packages/protocol/vectors/jcs.json and packages/protocol/vectors/action-hash.json matched byte-for-byte.
- [x] The SSE decoder and reducer replay every golden stream to the state its expected snapshot describes, and tolerate unknown events, fields, and enum values
  Evidence: swift test GoldenStreamConformanceTests passed: all 11 packages/protocol/golden/*.jsonl streams replayed through SSEParser + USPReducer to match *.snapshot.json (including plan-approval active plan and proactive-briefing mid-stream resume), plus unknown event/field/part/enum tolerance and USPSSEClient Last-Event-ID + Bearer header reconnect tests.
- [x] AES-256-GCM sealed preview decryption and SecureEnclave.MLDSA65 approval signing are covered by unit tests
  Evidence: swift test CryptoAndApprovalSigningTests passed: AES-256-GCM sealed preview round-trip and tamper/AAD/wrong-key/size fail-closed checks, plus FIPS 204 ML-DSA-65 and SecureEnclave.MLDSA65 approval signing & verification tests.
- [x] The offline SwiftData cache queues outbound messages and drafts and replays them with UUIDv7 idempotency keys on reconnect
  Evidence: swift test OfflineQueueTests passed: UUIDv7 monotonic generation and SwiftData OfflineQueueStore draft persistence + FIFO reconnect replay preserving exact UUIDv7 idempotency keys across transient retries, permanent 4xx failure marking, and 401 pause.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final changes (Betterleaks, check:scripts, check:format, typecheck, check:contract, check:web-bundle, check:backlog, 262 web + 26 bridge + 29 reference-server + protocol/script/example tests, 78 Playwright E2E tests) and task ci:apple passed (14/14 Swift tests + iOS Simulator/device builds).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 7 acceptance criteria checked with concrete verification commands and pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero existing tests deleted, skipped, or weakened; added 14 new Swift Testing tests across 4 suites in UnharnessKitTests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated README.md Development table with task ci:apple and added apps/apple/AGENTS.md.

## Summary

Scaffolded apps/apple outside the Bun workspace with gitignored Local.xcconfig, apps/apple/AGENTS.md, task ci:apple, and path-filtered .github/workflows/ci-apple.yaml. Implemented UnharnessKit (Swift 6 strict concurrency for iOS/iPadOS/macOS) with forward-compatible Codable USP models, RFC 8785 JCS + SHA-256 action_hash, resumable URLSession SSE + USPReducer matching all 11 golden streams/snapshots, AES-256-GCM sealed preview crypto, SecureEnclave.MLDSA65 approval signing, and SwiftData offline draft/outbox queueing with UUIDv7 idempotent replay. Verified via task ci:apple (14/14 tests + iOS/iPadOS/macOS builds) and task ci.
