---
id: UNH-81
title: Build the bridge core with the ACP adapter
status: todo
priority: medium
labels: [bridge, protocol, security]
milestone: m7-general-client
blocked_by: [UNH-15, UNH-69, UNH-77, UNH-78, UNH-79]
rank: d
created: 2026-12-17T19:47:45Z
updated: 2026-12-17T20:41:26Z
---

Build `packages/bridge`: a standalone CLI and daemon that exposes coding agents over USP, following the seam in `docs/architecture.md` §1 "Bridge Seam" and the contract, architecture, and security model settled in UNH-15. This item delivers the whole bridge with its first adapter, so one install covers every agent that speaks ACP and works as a home backend for someone without a personal assistant (`docs/architecture.md` §6, topology 4). Joining a personal assistant as a secondary backend follows in UNH-25.

### Core

- A USP server built entirely on `@unharness/protocol/server`: a SQLite durable log per session (epoch and `seq`), pairing codes and the device registry, idempotency, cookie and bearer credentials with exact-origin CORS, push doorbells with sealed previews, presence suppression, and same-origin serving of the PWA bundle. Security-critical code stays in the helpers; fix gaps there, not in the bridge.
- The `AgentAdapter` interface from UNH-15 and an adapter registry. One agent process per live session, idle shutdown, lazy resume after a bridge restart, and a failed-but-resumable run when an agent process dies.
- A bridge-side follow-up queue, so `follow_up` works for adapters without native queueing. `steer` is advertised per session only where the adapter has it.
- Operator configuration in one file (agents with their argv and environment allowlist, allowed roots, permission policy, doorbell policy, bind address and public origin, optional attention webhook), validated on start and by `doctor`.
- CLI: `unharness-bridge serve`, `pair` (prints the link and a terminal QR), and `doctor`.
- The optional attention webhook posts content-free needs-you events (kind, session, target), so a home backend's agent can ring a closed phone on the bridge's behalf.

### ACP Adapter

- JSON-RPC over stdio. Negotiate protocol v2 and fall back to v1.
- Map everything in the `docs/protocol.md` §10 tables: prompts with idempotency, cancel, message and thought chunks, tool calls and updates (diffs become `diff` artifacts, terminal output becomes `tool.progress`), permission requests as content-bound approvals hashed over the raw tool input with option kinds carried through, plans, config options as session options, titles, per-session commands, subagent sessions, quota errors as the wait state from UNH-69, and a signed-out agent as an actionable session error.
- Session continuity: list the sessions an agent already has on disk, resume them with replay deduplicated against the bridge's log, and close on archive.

### Daemon Mode

Advertise session creation with options built from the operator's configured agents and allowed roots, per the UNH-77 lifecycle.

### Verification

- An in-repo fake ACP agent (a stdio fixture that speaks v1 and v2) drives unit tests, the conformance run, and an E2E pass through `apps/web`, all in CI with no network.
- A recorded live run against at least two real ACP agents, kept as evidence.
- Tests for every invariant in the `docs/security.md` bridge section: root confinement with symlink escapes, argv-only spawn from operator configuration, no permission-bypass mode unless configured, raw-input approval hashing, and the absence of any terminal or file-browsing surface.

### Docs

A bridge guide (install, configure, pair, `doctor`, per-agent setup), a README section, and an example configuration with synthetic placeholders.

## Acceptance criteria

- [ ] `packages/bridge` serves USP on the server helpers with a durable SQLite log, a pairing CLI with a terminal QR, push doorbells with sealed previews, and the PWA bundle, and passes the USP conformance suite as a home backend
- [ ] The ACP adapter negotiates v2 with v1 fallback and maps prompts, cancel, streaming, tool calls, content-bound permissions hashed over raw tool input, plans, config options, titles, per-session commands, subagents, quota waits, and agent sign-out per docs/protocol.md §10, verified in CI against an in-repo fake ACP agent for both versions and by a recorded live run against at least two real agents
- [ ] Daemon mode creates sessions from operator-configured agents and allowed roots, lists and resumes sessions an agent already has on disk without duplicating history, closes on archive, queues follow-ups for adapters without native queueing, and loses no durable events across a bridge restart or an agent crash
- [ ] Tests enforce every bridge invariant in docs/security.md: root confinement including symlink escapes, argv-only spawn from operator configuration, no permission-bypass mode unless configured, and no terminal or file-browsing surface
- [ ] Bridge sessions work in apps/web with zero bridge-specific client code (E2E against the fake agent), the optional attention webhook posts content-free needs-you events, and a bridge guide, README section, and example configuration cover install, configuration, pairing, and doctor

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement AgentAdapter/AdapterSession, SQLite durable log + ACP v2 replayFrom / ACP v1 native_event_key deduplication, idle shutdown, crash recovery by resume, daemon + home-backend modes, doorbell policy, and content-free attention_webhook per docs/architecture.md §9, docs/protocol.md §10.1-10.2, and docs/security.md §8. Note from real-agent spike: explicitly configure safe permission mode at session start because Claude Code ACP defaulted to mode 'auto' when unconstrained.
