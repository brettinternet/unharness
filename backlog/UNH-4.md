---
id: UNH-4
title: Build Bun and SQLite reference server with named scenarios
status: todo
priority: high
labels: [server, protocol]
milestone: m1-protocol
blocked_by: [UNH-18]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:50:08Z
---

Implement `packages/reference-server` on `Bun.serve` + `bun:sqlite`, built on the server helpers, as a deterministic, zero-external-dependency USP backend. It simulates token/thinking streaming, mid-run steering, tool calls, deep subagent progress, questions, commands, context markers, content-bound approvals (with host/warning badges and expiry), lazy artifacts, unsolicited scheduled events, and mock STT. Ship named deterministic scenarios (`fast-stream`, `long-thread`, `approval-race`, `proactive-briefing`, `offline-resume`) as the single fixture for client development, `task e2e`, performance budgets, and demos. Push is added with the push work.

## Acceptance criteria

- [ ] Simulates streaming tokens, tools, deep subagents, mid-run steer/stop + queued-message cancel (`message.updated`), `attention`, questions, commands (`handled` disposition with a system reply), context markers, unsolicited proactive events, cross-device resolution, and all three approval execution models (direct host execution with `approval_id` and no `run_id`, single-use grant consumed by an exact retry run, and resuming a paused run)
- [ ] Each named scenario (`fast-stream`, `long-thread`, `approval-race`, `proactive-briefing`, `offline-resume`) starts from one command and replays identically across runs
- [ ] Binds loopback by default, mints scoped pairing links and lists and revokes devices from its CLI, and persists session/event state with a stable epoch in SQLite

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
