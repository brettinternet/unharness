---
id: UNH-17
title: Wire personal durable agent USP channel alongside Telegram
status: todo
priority: high
labels: [protocol, ops]
milestone: m2-mirror
blocked_by: [UNH-3]
created: 2026-12-14T22:16:10Z
updated: 2026-12-14T23:19:44Z
---

Build `src/channels/unharness.ts` in the personal durable agent on top of `@unharness/protocol/server` right after the protocol milestone, running alongside Telegram on the same durable session so messages sent from Telegram appear in the thread with `channel: "telegram"`. Validate `pi-durable` delta/tool streaming, `when_busy: steer`, `PolicyGate` direct-host and retry-grant approval execution, host slash commands as `commands[]`, context markers on reset and compaction, and Tell escalation acknowledgement against the real runtime. Advertise `capabilities.questions: false` on day 1 (deferring `ask_user`). The protocol is `usp/0`: change it here when the real runtime shows it is wrong.

## Acceptance criteria

- [ ] Personal durable agent `/usp/v0` channel uses `@unharness/protocol/server`, advertises `capabilities.questions: false`, and passes 100% of `packages/protocol` conformance checks
- [ ] Real `pi-durable` turns stream live text/thinking deltas and durable tool/message events, Telegram-originated messages appear with `channel: "telegram"`, and context resets and compactions emit `marker.created`
- [ ] The channel supports mid-run `steer` and `stop`, answers host commands with `handled` and a system reply, runs `PolicyGate` approvals asynchronously via both direct-host (`approval_id`, no `run_id`) and retry-grant paths, and only acknowledges Tell/Pushover escalations via read-cursor or approval resolution (never from a `send`-only message)
- [ ] Any protocol or server-helper mismatches uncovered against the real agent runtime are fed back into `packages/protocol` and `docs/agent-integration.md`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
