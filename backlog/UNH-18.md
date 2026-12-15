---
id: UNH-18
title: Build USP server helpers for pairing, event log, streams, and approvals
status: done
priority: high
labels: [server, protocol, security]
milestone: m1-protocol
blocked_by: [UNH-2]
created: 2026-12-14T22:50:06Z
updated: 2026-12-15T00:01:22Z
---

Build `@unharness/protocol/server`, the helpers shared by the reference server, the personal agent channel, and the bridge, so security-critical behavior is written and tested once: pairing codes and the device registry (hashed tokens, constant-time comparison, `read`/`send`/`approve` scopes, list and revoke for a backend admin CLI), the epoch/`seq` durable event log with the durable/live split, both SSE streams with keepalives, replay and snapshot fallback, scoped idempotency, cookie `Origin` CSRF checks, read cursors, and `action_hash` computation with atomic approval consumption. Push delivery and bundle serving join the helpers with their own items.

## Acceptance criteria

- [x] Pairing issues single-use expiring codes carrying scopes; device tokens are stored only as `SHA-256(token)`, compared in constant time (unit-tested), enforced per scope with `403 forbidden`, and listed and revoked through admin functions
  Evidence: bun test packages/protocol/src/__tests__/server-pairing.test.ts (6/6 pass) & task ci: verified 256-bit single-use expiring scoped pairing codes, SHA-256-only token storage, constantTimeEqual unit tests, 403 forbidden scope enforcement, and admin listDevices/revokeDevice.
- [x] Helpers provide the epoch/seq event log, non-durable session summaries and attention streaming, an SSE writer with keepalives, replay with snapshot fallback, `message.partial` and the latest `tool.progress` on resume, and read cursors that never advance `last_seq`
  Evidence: bun test packages/protocol/src/__tests__/server-streams.test.ts (3/3 pass) & task ci: verified SessionEventLog epoch/seq durable/live split, UspSessionHub non-durable session.updated + attention streaming, createSseStream : ping keepalives, replay + snapshot fallback (cold start, epoch reset, ahead-of-log, retention eviction), message.partial + latest tool.progress on resume, and read cursors never advancing last_seq.
- [x] Scoped idempotency returns the original result on retry and rejects key reuse with a different payload; cookie-authenticated requests fail closed on `Origin` mismatch
  Evidence: bun test packages/protocol/src/__tests__/server-idempotency.test.ts (2/2 pass) & server-pairing.test.ts (cookie Origin tests pass) & task ci: verified (device_id, route) scoped IdempotencyStore replay + 409 invalid_request payload conflict + concurrent coalescing, and fail-closed Origin/Sec-Fetch-Site CSRF validation on cookie-authenticated requests.
- [x] Approval resolution verifies `action_hash`, consumes each approval atomically once under concurrent resolves, and reports per-item results
  Evidence: bun test packages/protocol/src/__tests__/server-approvals.test.ts (3/3 pass) & task ci: verified ApprovalManager action_hash computation/verification, atomic single-use consumption under 25 concurrent resolves (1 resolved, 24 already_resolved), and per-item batch resolution results.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 0144c5e (betterleaks, biome, shellcheck, prettier, tsc, check:contract, bl check, 4/4 script tests, 48/48 @unharness/protocol tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete test command and pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero existing tests deleted, skipped, or weakened; 14 new server helper tests added (34 -> 48 passing tests in @unharness/protocol).
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: No wire protocol or user-visible changes; @unharness/protocol/server implements the documented USP v0 server helpers in docs/architecture.md and docs/protocol.md, and task check:contract verified zero schema drift.

## Summary

Implemented @unharness/protocol/server subpath export with pairing/device registry (crypto, SHA-256-only tokens, constant-time comparison, scopes, admin list/revoke, cookie Origin/Sec-Fetch-Site CSRF checks), scoped IdempotencyStore, SSE writer with : ping keepalives, SessionEventLog and UspSessionHub (epoch/seq durable/live split, replay + snapshot fallback, resume message.partial + latest tool.progress, read cursors never advancing last_seq, backend attention streaming), and content-bound ApprovalManager with atomic single-use concurrent resolution. Verified with 48/48 @unharness/protocol tests and full task ci.
