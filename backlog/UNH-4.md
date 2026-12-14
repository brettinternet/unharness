---
id: UNH-4
title: Build standalone Bun and SQLite Reference Server
status: todo
priority: high
labels: [server, protocol]
milestone: m1-protocol
blocked_by: [UNH-2, UNH-3]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T21:36:41Z
---

Implement `packages/reference-server` on `Bun.serve` + `bun:sqlite` as a deterministic, zero-external-dependency USP v1 server supporting simulated token/thinking streaming, mid-run steering, collapsible tool calls, deep subagent progress, SHA-256 approvals (with host/warning badges and expiry), lazy artifacts, unsolicited scheduled events, mock STT, and VAPID push—passing the full conformance suite.

## Acceptance criteria

- [ ] Reference server passes 100% of the `packages/protocol` conformance suite in `task test`
- [ ] Simulates realistic streaming tokens, collapsible tools, deep subagents, mid-run `steer`/`stop`, unsolicited proactive events, and cross-device approval resolution
- [ ] Binds loopback by default, enforces hashed bearer tokens (`SHA-256` constant-time), and persists session/event state cleanly in SQLite

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
