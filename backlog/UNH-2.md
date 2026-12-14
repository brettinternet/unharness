---
id: UNH-2
title: Implement USP schemas, generated contract, and fetch-based SSE client
status: todo
priority: high
labels: [protocol, security]
milestone: m1-protocol
blocked_by: [UNH-1]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:50:07Z
---

Implement the canonical USP (`usp/0`, base path `/usp/v0`) schemas in `packages/protocol` with Zod 4 (`zod/mini` for the client), generating per-event JSON Schema and OpenAPI 3.2. Cover `info` (capabilities, `scopes`, `commands[]`), pairing with scoped device credentials and revocation, `attention`, the backend stream (session summaries and attention items) and session stream, durable versus live/control events (`session.snapshot`, non-durable `session.updated`, `<epoch>:<seq>` IDs, `marker.created`), history paging, read cursors, `steer`/`follow_up`/`stop` with `started`/`steered`/`queued`/`handled` dispositions and `message.updated` queue transitions, questions, JCS-based `action_hash` approvals with per-item resolution (`not_found`/`invalid_option`), optional `run_id` + `approval_id` on `tool.*`, artifacts, transcription, RFC 9457 errors, and the push doorbell with its optional sealed preview. Provide a zero-query-token `fetch()` ReadableStream SSE client. Commit the generated JSON Schema: it is the normative contract. Server helpers are a separate item.

## Acceptance criteria

- [ ] All USP request, response, error, and SSE event schemas reject malformed required fields, tolerate unknown fields and unknown event types, and generate per-event JSON Schema and OpenAPI 3.2
- [ ] Generated JSON Schema and OpenAPI are committed, and `task ci` fails when they drift from the source schemas
- [ ] SSE client sends credentials only via `Authorization` header or same-origin cookie, resumes from the last durable `<epoch>:<seq>`, renders `message.partial` drafts, deduplicates replays, and reconnects after missed keepalives
- [ ] Unit tests cover replay deduplication, epoch-change snapshot fallback, `action_hash` vectors matching the personal agent `hashToolInvocation`, and non-loopback HTTP rejection

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
