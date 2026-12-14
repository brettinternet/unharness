---
id: UNH-18
title: Build USP server helpers for pairing, event log, streams, and approvals
status: todo
priority: high
labels: [server, protocol, security]
milestone: m1-protocol
blocked_by: [UNH-2]
created: 2026-12-14T22:50:06Z
updated: 2026-12-14T22:50:08Z
---

Build `@unharness/protocol/server`, the helpers shared by the reference server, the personal agent channel, and the bridge, so security-critical behavior is written and tested once: pairing codes and the device registry (hashed tokens, constant-time comparison, `read`/`send`/`approve` scopes, list and revoke for a backend admin CLI), the epoch/`seq` durable event log with the durable/live split, both SSE streams with keepalives, replay and snapshot fallback, scoped idempotency, cookie `Origin` CSRF checks, read cursors, and `action_hash` computation with atomic approval consumption. Push delivery and bundle serving join the helpers with their own items.

## Acceptance criteria

- [ ] Pairing issues single-use expiring codes carrying scopes; device tokens are stored only as `SHA-256(token)`, compared in constant time (unit-tested), enforced per scope with `403 forbidden`, and listed and revoked through admin functions
- [ ] Helpers provide the epoch/seq event log, non-durable session summaries and attention streaming, an SSE writer with keepalives, replay with snapshot fallback, `message.partial` and the latest `tool.progress` on resume, and read cursors that never advance `last_seq`
- [ ] Scoped idempotency returns the original result on retry and rejects key reuse with a different payload; cookie-authenticated requests fail closed on `Origin` mismatch
- [ ] Approval resolution verifies `action_hash`, consumes each approval atomically once under concurrent resolves, and reports per-item results

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
