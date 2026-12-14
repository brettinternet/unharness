---
id: UNH-3
title: Build USP v1 Protocol Conformance Test Suite
status: todo
priority: high
labels: [protocol]
milestone: m1-protocol
blocked_by: [UNH-2]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T21:35:35Z
---

Create an executable conformance harness in `packages/protocol` that any USP v1 backend (reference server, personal durable agent, or future ACP v2 bridge) can run against its `/v1` base URL to prove protocol compliance and security invariants.

## Acceptance criteria

- [ ] Conformance runner verifies `/v1/info` capability schema, bearer auth fail-closed rejection (401), constant-time token handling, and query-string token rejection
- [ ] Verifies SSE replay via `Last-Event-ID`, `replay.complete` framing, mid-run `steer`/`stop` semantics, and idempotent `idempotency_key` deduplication
- [ ] Verifies approval `action_hash` enforcement (409 on mismatch), single-use atomic consumption (409 on duplicate), and expiry (410)

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
