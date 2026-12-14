---
id: UNH-2
title: Implement USP v1 schemas, OpenAPI spec, and fetch-based SSE client
status: todo
priority: high
labels: [protocol, security]
milestone: m1-protocol
blocked_by: [UNH-1]
created: 2026-12-14T21:35:35Z
updated: 2026-12-14T21:35:35Z
---

Implement canonical Unharness Session Protocol (USP v1) schemas in `packages/protocol` covering `GET /v1/info`, sessions, AG-UI-aligned events, mid-run `steer`/`follow_up`/`stop`/`edit`, SHA-256 `action_hash` approval resolution, artifacts, voice upload, RFC 9457 errors, and content-free push envelopes. Provide a zero-query-token `fetch()` ReadableStream SSE client with `Last-Event-ID` catch-up, `replay.complete`, heartbeat timeout, and jittered reconnect.

## Acceptance criteria

- [ ] All USP v1 request, response, error, and SSE event schemas validate strictly and export generated OpenAPI 3.1 JSON
- [ ] SSE client sends `Authorization: Bearer` headers via `fetch()` (never URL query strings), tracks monotonic `seq`, deduplicates replays, and reconnects after missed keepalives
- [ ] Unit tests cover replay deduplication, truncated `session.snapshot` catch-up, `action_hash` schema validation, and non-loopback HTTP rejection

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
