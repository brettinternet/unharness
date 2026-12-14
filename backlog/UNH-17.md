---
id: UNH-17
title: Wire early personal durable agent USP v1 channel vertical slice
status: todo
priority: high
labels: [protocol, ops]
milestone: m3-agent
blocked_by: [UNH-3, UNH-4]
created: 2026-12-14T22:16:10Z
updated: 2026-12-14T22:16:10Z
---

Build the initial `src/channels/unharness.ts` vertical slice in the personal durable agent on top of `@unharness/protocol/server` right after M1 (`UNH-3`, `UNH-4`) to validate `pi-durable` delta/tool streaming, `when_busy: steer`, `PolicyGate` direct-host and retry-grant approval execution, and Tell escalation acknowledgement against the real runtime before final PWA packaging and Telegram cutover. Advertise `capabilities.questions: false` on day 1 (deferring `ask_user`).

## Acceptance criteria

- [ ] Personal durable agent `/v1` channel uses `@unharness/protocol/server`, advertises `capabilities.questions: false`, and passes 100% of `packages/protocol` conformance checks
- [ ] Real `pi-durable` turns stream live text/thinking deltas and durable tool/message events, support mid-run `steer` and `stop`, and run `PolicyGate` approvals asynchronously via both direct-host (`approval_id`, no `run_id`) and retry-grant paths
- [ ] Any protocol or server-helper mismatches uncovered against the real agent runtime are fed back into `packages/protocol` and `docs/agent-integration.md`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
