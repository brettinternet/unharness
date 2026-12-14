---
id: UNH-3
title: Build USP conformance suite and prove it on the reference server
status: todo
priority: high
labels: [protocol]
milestone: m1-protocol
blocked_by: [UNH-4]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:50:08Z
---

Create an executable conformance harness in `packages/protocol` that any USP backend (reference server, personal durable agent, or future ACP bridge) runs with one command against its base URL and a pairing link to prove protocol compliance and security invariants. Develop it against the reference server and fix either side until the reference server is green.

## Acceptance criteria

- [ ] Conformance runner verifies fail-closed 401s on `info` and all routes except `pair`, the `info` capability schema, query-string credential rejection, cookie same-site `Origin` CSRF enforcement, single-use expiring pairing codes, scope enforcement (`403 forbidden` outside a credential's scopes), device revocation, tolerance of unknown request fields, and a native TCP TLS 1.3 `X25519MLKEM768` (`0x11ec`) probe for `https://` targets
- [ ] Verifies `attention`, backend-stream attention events, SSE replay via `Last-Event-ID`, snapshot fallback on epoch mismatch, that live deltas and `session.updated` are never replayed or advance `last_seq`, `replay.complete` framing, steer/queue/stop dispositions + `message.updated` cancel, `handled` command dispositions, read cursor broadcast, and scoped `idempotency_key` deduplication
- [ ] Verifies approval `action_hash` enforcement and single-use atomic consumption through per-item results (`action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, `invalid_option`), and that commands cannot resolve approvals
- [ ] Runs as one command against a base URL and pairing link, emits machine-readable JSON results, and publishes golden JSONL streams of each named scenario for adapter authors
- [ ] Reference server passes 100% of the suite in `task test`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
