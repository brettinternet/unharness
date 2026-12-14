---
id: UNH-2
title: Implement USP schemas, generated contract, and fetch-based SSE client
status: done
priority: high
labels: [protocol, security]
milestone: m1-protocol
blocked_by: [UNH-1]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T23:50:16Z
---

Implement the canonical USP (`usp/0`, base path `/usp/v0`) schemas in `packages/protocol` with Zod 4 (`zod/mini` for the client), generating per-event JSON Schema and OpenAPI 3.2. Cover `info` (capabilities, `scopes`, `commands[]`), pairing with scoped device credentials and revocation, `attention`, the backend stream (session summaries and attention items) and session stream, durable versus live/control events (`session.snapshot`, non-durable `session.updated`, `<epoch>:<seq>` IDs, `marker.created`), history paging, read cursors, `steer`/`follow_up`/`stop` with `started`/`steered`/`queued`/`handled` dispositions and `message.updated` queue transitions, questions, JCS-based `action_hash` approvals with per-item resolution (`not_found`/`invalid_option`), optional `run_id` + `approval_id` on `tool.*`, artifacts, transcription, RFC 9457 errors, and the push doorbell with its optional sealed preview. Provide a zero-query-token `fetch()` ReadableStream SSE client. Commit the generated JSON Schema: it is the normative contract. Server helpers are a separate item.

## Acceptance criteria

- [x] All USP request, response, error, and SSE event schemas reject malformed required fields, tolerate unknown fields and unknown event types, and generate per-event JSON Schema and OpenAPI 3.2
  Evidence: bun test packages/protocol/src/__tests__/schemas.test.ts packages/protocol/src/__tests__/contract.test.ts (16 pass, 0 fail): verified all USP request/response/error/event Zod 4 (zod/mini) schemas reject malformed required fields, tolerate unknown fields/events, and generate 22 per-event Draft 2020-12 JSON Schemas + OpenAPI 3.2.0.
- [x] Generated JSON Schema and OpenAPI are committed, and `task ci` fails when they drift from the source schemas
  Evidence: task check:contract (USP contract verified: 23 schema files) and contract.test.ts (3 pass, 0 fail): committed packages/protocol/schemas/ matches source schemas and checkContractDrift fails on modified/missing/unexpected files; wired into task check and task ci.
- [x] SSE client sends credentials only via `Authorization` header or same-origin cookie, resumes from the last durable `<epoch>:<seq>`, renders `message.partial` drafts, deduplicates replays, and reconnects after missed keepalives
  Evidence: bun test packages/protocol/src/__tests__/sse-client.test.ts (7 pass, 0 fail): verified fetch() ReadableStream SSE client sends credentials only via Authorization header or same-origin cookie, resumes from last durable <epoch>:<seq>, renders message.partial/delta drafts, deduplicates replays, and reconnects after missed keepalives.
- [x] Unit tests cover replay deduplication, epoch-change snapshot fallback, `action_hash` vectors matching the personal agent `hashToolInvocation`, and non-loopback HTTP rejection
  Evidence: task test:packages (34 pass, 0 fail, 198 expect calls across 5 files): unit tests cover replay deduplication, epoch-change snapshot fallback, RFC 8785 JCS action_hash vectors matching personal agent hashToolInvocation, and non-loopback HTTP rejection.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 4cf1373 (betterleaks 0 leaks, Biome clean, ShellCheck clean, Prettier clean, tsc clean across all 3 packages, check:contract verified 23 files, bl check 0 findings, 4 worktree tests + 34 protocol tests pass).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with --evidence naming exact verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff main..HEAD adds 34 new unit tests in packages/protocol/src/__tests__/ and keeps all 4 existing worktree tests unchanged.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/protocol.md updated in commit 4cf1373 to document packages/protocol/schemas/ normative contract location, durable event envelope shape for snapshot/history, subagent.completed status enum, and active_runs[] fields.
