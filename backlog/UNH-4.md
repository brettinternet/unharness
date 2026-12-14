---
id: UNH-4
title: Build standalone Bun and SQLite Reference Server
status: todo
priority: high
labels: [server, protocol]
milestone: m1-protocol
blocked_by: [UNH-2, UNH-3]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:16:28Z
---

Implement `packages/reference-server` on `Bun.serve` + `bun:sqlite`, built on the `packages/protocol` server helpers, as a deterministic, zero-external-dependency USP v1 server supporting simulated token/thinking streaming, mid-run steering, collapsible tool calls, deep subagent progress, questions, content-bound approvals (with host/warning badges and expiry), lazy artifacts, unsolicited scheduled events, mock STT, and VAPID push—passing the full conformance suite.

## Acceptance criteria

- [ ] Reference server passes 100% of the `packages/protocol` conformance suite in `task test`
- [ ] Simulates streaming tokens, tools, deep subagents, mid-run steer/stop + queued-message cancel (`message.updated`), `GET /v1/attention`, questions, unsolicited proactive events, cross-device resolution, and all three approval execution models (direct host execution with `approval_id` and no `run_id`, single-use grant consumed by an exact retry run, and resuming a paused run)
- [ ] Binds loopback by default, issues hashed device credentials through pairing links, and persists session/event state with a stable epoch in SQLite

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
