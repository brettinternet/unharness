---
id: UNH-2
title: Implement USP v1 schemas, fetch-based SSE client, and server helpers
status: todo
priority: high
labels: [protocol, security]
milestone: m1-protocol
blocked_by: [UNH-1]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T22:01:27Z
---

Implement the canonical USP v1 schemas in `packages/protocol` with Zod 4 (`zod/mini` for the client), generating per-event JSON Schema and OpenAPI 3.2. Cover `GET /v1/info`, pairing and device revocation, the backend stream (`GET /v1/events`) and session stream, durable versus live events with `<epoch>:<seq>` IDs, history paging, read cursors, `steer`/`follow_up`/`stop` dispositions, questions, JCS-based `action_hash` approvals with per-item resolution, artifacts, transcription, RFC 9457 errors, and content-free push envelopes. Provide a zero-query-token `fetch()` ReadableStream SSE client, plus server helpers (`@unharness/protocol/server`) shared by the reference server, the personal agent channel, and the bridge.

## Acceptance criteria

- [ ] All USP v1 request, response, error, and SSE event schemas validate strictly and generate per-event JSON Schema and OpenAPI 3.2
- [ ] SSE client sends credentials only via `Authorization` header or same-origin cookie, resumes from the last durable `<epoch>:<seq>`, renders `message.partial` drafts, deduplicates replays, and reconnects after missed keepalives
- [ ] Unit tests cover replay deduplication, epoch-change snapshot fallback, `action_hash` vectors matching the personal agent `hashToolInvocation`, and non-loopback HTTP rejection

- [ ] Server helpers provide the epoch/seq event log, SSE writer with keepalives, replay and snapshot fallback, idempotency, read cursors, and atomic approval consumption

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
