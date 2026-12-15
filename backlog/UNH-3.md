---
id: UNH-3
title: Build USP conformance suite and prove it on the reference server
status: done
priority: high
labels: [protocol]
milestone: m1-protocol
blocked_by: [UNH-4]
created: 2026-12-14T21:35:35Z
updated: 2026-12-15T00:28:26Z
---

Create an executable conformance harness in `packages/protocol` that any USP backend (reference server, personal durable agent, or future ACP bridge) runs with one command against its base URL and a pairing link to prove protocol compliance and security invariants. Develop it against the reference server and fix either side until the reference server is green.

## Acceptance criteria

- [x] Conformance runner verifies fail-closed 401s on `info` and all routes except `pair`, the `info` capability schema, query-string credential rejection, cookie same-site `Origin` CSRF enforcement, single-use expiring pairing codes, scope enforcement (`403 forbidden` outside a credential's scopes), device revocation, tolerance of unknown request fields, and a native TCP TLS 1.3 `X25519MLKEM768` (`0x11ec`) probe for `https://` targets
  Evidence: task test passed: packages/protocol/src/__tests__/tls-probe.test.ts (6/6 pass) and packages/reference-server/src/__tests__/conformance.test.ts verified fail-closed 401s, info schema, query-string token rejection, cookie Origin CSRF, single-use/expiring pairing codes, 403 scope enforcement, device revocation, unknown request field tolerance, and native TCP TLS 1.3 X25519MLKEM768 (0x11ec) probe.
- [x] Verifies `attention`, backend-stream attention events, SSE replay via `Last-Event-ID`, snapshot fallback on epoch mismatch, that live deltas and `session.updated` are never replayed or advance `last_seq`, `replay.complete` framing, steer/queue/stop dispositions + `message.updated` cancel, `handled` command dispositions, read cursor broadcast, and scoped `idempotency_key` deduplication
  Evidence: task test passed: packages/reference-server/src/__tests__/conformance.test.ts verified GET /attention, backend-stream sessions.snapshot + attention events, Last-Event-ID replay, epoch-mismatch snapshot fallback, non-replayable live deltas/session.updated, replay.complete framing, steer/queue/stop + message.updated cancel, handled commands, read cursor broadcast without advancing last_seq, and scoped idempotency_key dedup/409 conflict.
- [x] Verifies approval `action_hash` enforcement and single-use atomic consumption through per-item results (`action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, `invalid_option`), and that commands cannot resolve approvals
  Evidence: task test passed: packages/reference-server/src/__tests__/conformance.test.ts verified approval action_hash recomputation, concurrent atomic single-use resolution (1 resolved + 4 already_resolved), per-item results (action_hash_mismatch, already_resolved, expired, not_found, invalid_option), and command isolation.
- [x] Runs as one command against a base URL and pairing link, emits machine-readable JSON results, and publishes golden JSONL streams of each named scenario for adapter authors
  Evidence: task test and bun run --cwd packages/reference-server check:golden passed: one-command CLI (bun run --cwd packages/protocol conformance) emits machine-readable JSON (exit 0, 16/16 checks passed) and all 5 named scenario golden JSONL streams in packages/protocol/golden/ match with zero drift and valid USP schemas.
- [x] Reference server passes 100% of the suite in `task test`
  Evidence: task test passed on commit c435d0a: @unharness/protocol (54 pass, 0 fail) and @unharness/reference-server (11 pass, 0 fail, 4259 expect calls) including 100% conformance pass against reference-server.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit c435d0a (betterleaks, biome, shellcheck, prettier, tsc, check:contract, bl check, worktree tests 4/4, protocol tests 54/54, reference-server tests 11/11).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD items checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat on commit c435d0a only added new test files (tls-probe.test.ts, conformance.test.ts) and modified zero existing tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: README.md updated in commit c435d0a to document the conformance CLI, optional CSRF/scope/expiry flags, TLS 1.3 X25519MLKEM768 probe, and published golden JSONL streams in packages/protocol/golden/.
