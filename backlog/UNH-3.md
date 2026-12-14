---
id: UNH-3
title: Build USP v1 Protocol Conformance Test Suite
status: todo
priority: high
labels: [protocol]
milestone: m1-protocol
blocked_by: [UNH-2]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:01:27Z
---

Create an executable conformance harness in `packages/protocol` that any USP v1 backend (reference server, personal durable agent, or future ACP bridge) can run against its `/v1` base URL to prove protocol compliance and security invariants.

## Acceptance criteria

- [ ] Conformance runner verifies `/v1/info` capability schema, fail-closed 401s, query-string credential rejection, single-use expiring pairing codes, device revocation, and a hybrid post-quantum TLS probe for `https://` targets
- [ ] Verifies SSE replay via `Last-Event-ID`, snapshot fallback on epoch mismatch, that live deltas are never replayed, `replay.complete` framing, steer/queue/stop dispositions, read cursor broadcast, and `idempotency_key` deduplication
- [ ] Verifies approval `action_hash` enforcement and single-use atomic consumption through per-item results (`action_hash_mismatch`, `already_resolved`, `expired`)

- [ ] Runner emits machine-readable JSON results so a coding agent can iterate a backend to green

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
