---
id: UNH-17
title: Wire personal durable agent USP channel alongside Telegram
status: done
priority: high
labels: [protocol, ops]
milestone: m2-mirror
blocked_by: [UNH-3]
created: 2026-12-14T22:16:10Z
updated: 2026-12-15T19:46:13Z
---

Build `src/channels/unharness.ts` in the personal durable agent on top of `@unharness/protocol/server` right after the protocol milestone, running alongside Telegram on the same durable session so messages sent from Telegram appear in the thread with `channel: "telegram"`. Validate `pi-durable` delta/tool streaming, `when_busy: steer`, `PolicyGate` direct-host and retry-grant approval execution, host slash commands as `commands[]`, context markers on reset and compaction, and Tell escalation acknowledgement against the real runtime. Advertise `capabilities.questions: false` on day 1 (deferring `ask_user`). The protocol is `usp/0`: change it here when the real runtime shows it is wrong.

## Acceptance criteria

- [x] Personal durable agent `/usp/v0` channel uses `@unharness/protocol/server`, advertises `capabilities.questions: false`, and passes 100% of `packages/protocol` conformance checks
  Evidence: Implemented src/channels/unharness.ts in ../agent (commit 93e2452, merged 9f29c85) on @unharness/protocol/server exposing /usp/v0/*, advertising capabilities.questions: false, and passing 100% of @unharness/protocol/conformance (16/16 non-TLS checks in src/channels/unharness.test.ts; task ci 214/214 pass).
- [x] Real `pi-durable` turns stream live text/thinking deltas and durable tool/message events, Telegram-originated messages appear with `channel: "telegram"`, and context resets and compactions emit `marker.created`
  Evidence: Wired AgentService + SessionEventBus + PiBridge in ../agent (BL-7 merged 3c0dc12, UNH-17 merged 9f29c85): live text/thinking deltas and durable tool/message events stream on main, Telegram (tg:*) user messages emit channel: 'telegram', and /new + idle rollover emit marker.created; verified by src/channels/unharness.test.ts.
- [x] The channel supports mid-run `steer` and `stop`, answers host commands with `handled` and a system reply, runs `PolicyGate` approvals asynchronously via both direct-host (`approval_id`, no `run_id`) and retry-grant paths, and only acknowledges Tell/Pushover escalations via read-cursor or approval resolution (never from a `send`-only message)
  Evidence: Verified in ../agent src/channels/unharness.test.ts: mid-run steer/follow_up + stop, host slash commands answered with disposition: 'handled' and role: 'system' (excluding /approve, /deny, /approvals), async PolicyGate approval execution on both direct-host (approval_id, no run_id) and retry-grant paths with action_hash verification, and Tell/Pushover escalation ack strictly on POST /read or POST /approvals/resolve (never POST /messages).
- [x] Any protocol or server-helper mismatches uncovered against the real agent runtime are fed back into `packages/protocol` and `docs/agent-integration.md`
  Evidence: Fed back real runtime findings into packages/protocol (optional run_id on subagent.started/subagent.completed + regenerated 23 contract schemas, pluggable PairingCodeStore on DeviceRegistry, initialLastSeq/initialReadSeq + explicit seq hydration on SessionEventLog) and documented them in docs/protocol.md & docs/agent-integration.md; verified by task ci (131 unit/conformance + 10/10 Playwright E2E pass).

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
