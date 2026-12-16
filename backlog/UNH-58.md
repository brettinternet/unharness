---
id: UNH-58
title: Modularize protocol conformance runner and cover delete_message and presence capabilities
status: done
priority: medium
labels: [protocol, conformance, housekeeping]
created: 2026-12-16T21:04:03Z
updated: 2026-12-16T21:23:41Z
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

- [x] packages/protocol/src/conformance/runner.ts is decomposed into modular check groups with a concise orchestrator while preserving the public ConformanceReport JSON output and CLI interface
  Evidence: Decomposed runner.ts (112 lines) into context.ts and checks/{auth,streams,messages,delete-message,presence,approvals}.ts while preserving ConformanceReport JSON and CLI exports; verified via bun test packages/reference-server/src/__tests__/conformance.test.ts (4 pass, 0 fail).
- [x] Conformance suite includes capability-gated checks for DELETE /sessions/:id/messages/:message_id (scope enforcement, tombstone event, snapshot/history scrubbing) and POST /presence
  Evidence: Added capability-gated messages.delete_message (read+send scopes, 401/403/404, durable message.deleted tombstone, snapshot/history/replay scrubbing) and optional presence.device_presence (focused/visible/hidden, 400/401/403/200) checks; verified pass + clean skip when unsupported via bun test packages/reference-server/src/__tests__/conformance.test.ts.
- [x] packages/reference-server passes 100% of conformance checks via both bun test and the conformance CLI
  Evidence: Verified reference-server passes 18/18 non-TLS checks (0 fail, 1 http TLS skip) via both bun test packages/reference-server/src/__tests__/conformance.test.ts (4 pass) and live CLI bun run --cwd packages/protocol conformance against reference-server (18 passed, 0 failed, 1 skipped in 143ms).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on rebased final commit 4b141c5 (lint, format, typecheck, contract/golden drift, 243 unit tests across protocol/web/reference-server, web build, and 38/38 E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: Every acceptance criterion and DoD item records concrete command and result evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: No existing test was deleted, skipped, or weakened; conformance.test.ts assertions strengthened from 16 to 18 passing checks plus 1 new capability-skip test.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: No user-visible CLI flags or protocol contract changes; README.md and docs/protocol.md already document conformance CLI, delete_message, and POST /presence accurately.
