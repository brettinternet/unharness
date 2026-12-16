---
id: UNH-58
title: Modularize protocol conformance runner and cover delete_message and presence capabilities
status: todo
priority: medium
labels: [protocol, conformance, housekeeping]
created: 2026-12-16T21:04:03Z
updated: 2026-12-16T21:04:03Z
---

`packages/protocol/src/conformance/runner.ts` has grown into a single 1,464-line `runConformanceSuite()` function, and two recently added `usp/1` capabilities are not yet verified by the conformance suite:
- `DELETE /sessions/:id/messages/:message_id` (`delete_message` capability, `read`+`send` scope enforcement, durable `message.deleted` tombstone, and snapshot/history omission of superseded payloads)
- `POST /presence` (device presence validation and response contract)

Because the conformance runner is the machine-checkable contract for third-party and personal agent backends (`docs/architecture.md` §7), missing capability checks allow backend implementations to drift silently.

### Scope
- Split `packages/protocol/src/conformance/runner.ts` into cohesive check modules grouped by contract area (auth/pairing/CSRF, streams/replay/snapshot, messaging/idempotency, approvals/questions, artifacts/push/presence, message deletion) orchestrated by a lean runner entrypoint.
- Add capability-gated conformance checks for `DELETE /sessions/:id/messages/:message_id` (verifying `read`+`send` scope requirement, `message.deleted` broadcast, and snapshot/history payload omission; skipping cleanly when `capabilities.delete_message !== true`) and `POST /presence`.
- Verify against `packages/reference-server` via both unit conformance tests and the conformance CLI.

## Acceptance criteria

- [ ] packages/protocol/src/conformance/runner.ts is decomposed into modular check groups with a concise orchestrator while preserving the public ConformanceReport JSON output and CLI interface
- [ ] Conformance suite includes capability-gated checks for DELETE /sessions/:id/messages/:message_id (scope enforcement, tombstone event, snapshot/history scrubbing) and POST /presence
- [ ] packages/reference-server passes 100% of conformance checks via both bun test and the conformance CLI

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
