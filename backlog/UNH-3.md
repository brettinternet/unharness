---
id: UNH-3
title: Build USP v1 Protocol Conformance Test Suite
status: todo
priority: high
labels: [protocol]
milestone: m1-protocol
blocked_by: [UNH-2]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:16:28Z
---

Create an executable conformance harness in `packages/protocol` that any USP v1 backend (reference server, personal durable agent, or future ACP bridge) can run against its `/v1` base URL to prove protocol compliance and security invariants.

## Acceptance criteria

- [ ] Conformance runner verifies fail-closed 401s on `/v1/info` and all routes except `/v1/pair`, `/v1/info` capability schema, query-string credential rejection, cookie same-site `Origin` CSRF enforcement, single-use expiring pairing codes, device revocation, and a native TCP TLS 1.3 `X25519MLKEM768` (`0x11ec`) probe for `https://` targets
- [ ] Verifies `GET /v1/attention`, `GET /v1/events` attention streaming, SSE replay via `Last-Event-ID`, snapshot fallback on epoch mismatch, that live deltas and `session.updated` are never replayed or advance `last_seq`, `replay.complete` framing, steer/queue/stop dispositions + `message.updated` cancel, read cursor broadcast, and scoped `idempotency_key` deduplication
- [ ] Verifies approval `action_hash` enforcement and single-use atomic consumption through per-item results (`action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, `invalid_option`)

- [ ] Runner emits machine-readable JSON results so a coding agent can iterate a backend to green

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
