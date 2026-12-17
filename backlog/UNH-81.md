---
id: UNH-81
title: Build the bridge core with the ACP adapter
status: done
priority: medium
labels: [bridge, protocol, security]
milestone: m7-general-client
blocked_by: [UNH-15, UNH-69, UNH-77, UNH-78, UNH-79]
rank: d
created: 2026-12-17T19:47:45Z
updated: 2026-12-17T23:15:49Z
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

- [x] `packages/bridge` serves USP on the server helpers with a durable SQLite log, a pairing CLI with a terminal QR, push doorbells with sealed previews, and the PWA bundle, and passes the USP conformance suite as a home backend
  Evidence: bun test packages/bridge/src/__tests__/conformance.test.ts packages/bridge/src/__tests__/cli.test.ts packages/bridge/src/__tests__/webhook-doorbell.test.ts passed: full USP conformance suite (0 failures), SQLite durable log, terminal QR pairing CLI, sealed push doorbells, and same-origin PWA serving (e2e/bridge.test.ts).
- [x] The ACP adapter negotiates v2 with v1 fallback and maps prompts, cancel, streaming, tool calls, content-bound permissions hashed over raw tool input, plans, config options, titles, per-session commands, subagents, quota waits, and agent sign-out per docs/protocol.md §10, verified in CI against an in-repo fake ACP agent for both versions and by a recorded live run against at least two real agents
  Evidence: bun test packages/bridge/src/__tests__/acp-adapter.test.ts passed for both ACP v2 and v1 fallback against fake-agent.ts. Live run against 2 real ACP agents verified: (1) @agentclientprotocol/claude-agent-acp (negotiated v1, safe mode=default enforced, 63 commands, 6 options, PONG reply over USP durable events) and (2) @agentclientprotocol/codex-acp (negotiated v1, safe mode=agent/default, 102 commands, 5 options, PONG reply over USP durable events).
- [x] Daemon mode creates sessions from operator-configured agents and allowed roots, lists and resumes sessions an agent already has on disk without duplicating history, closes on archive, queues follow-ups for adapters without native queueing, and loses no durable events across a bridge restart or an agent crash
  Evidence: bun test packages/bridge/src/__tests__/daemon-recovery.test.ts passed: daemon POST /sessions creation, on-disk session discovery & deduplicated resume without history duplication, session/close on archive, SQLite follow-up queue with stop(target_id) cancel, durable log preservation across bridge restart, crash recovery via agent_crashed + lazy resume, and idle shutdown.
- [x] Tests enforce every bridge invariant in docs/security.md: root confinement including symlink escapes, argv-only spawn from operator configuration, no permission-bypass mode unless configured, and no terminal or file-browsing surface
  Evidence: bun test packages/bridge/src/__tests__/config-security.test.ts packages/protocol/src/__tests__/server-approvals.test.ts passed: realpath root confinement including symlink escapes, argv-only spawn & env allowlist, fail-closed permission-bypass rejection & safe mode enforcement when agent defaults to auto, raw-input action_hash & batch allow_always/high-risk guards in ApprovalManager, and zero fs/terminal HTTP or ACP surface.
- [x] Bridge sessions work in apps/web with zero bridge-specific client code (E2E against the fake agent), the optional attention webhook posts content-free needs-you events, and a bridge guide, README section, and example configuration cover install, configuration, pairing, and doctor
  Evidence: bun test e2e/bridge.test.ts passed (3.3s) in Chromium against apps/web/dist with zero client code changes; webhook-doorbell.test.ts verified HMAC-signed content-free attention_webhook with presence suppression; docs/bridge.md, README.md Bridge section, and packages/bridge/examples/bridge.example.json cover install, config, pairing, and doctor.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit e3bcb85 (betterleaks 0 leaks, biome/shellcheck/prettier/tsc/contract/web-bundle/bl check, all package tests, 63/63 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD criteria checked with explicit command + result evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added 12 new bridge tests, 1 protocol batch-approval security test, and 1 Playwright E2E test.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Added docs/bridge.md, updated README.md with Bridge section and doc index entry, and added packages/bridge/examples/bridge.example.json.

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement AgentAdapter/AdapterSession, SQLite durable log + ACP v2 replayFrom / ACP v1 native_event_key deduplication, idle shutdown, crash recovery by resume, daemon + home-backend modes, doorbell policy, and content-free attention_webhook per docs/architecture.md §9, docs/protocol.md §10.1-10.2, and docs/security.md §8. Note from real-agent spike: explicitly configure safe permission mode at session start because Claude Code ACP defaulted to mode 'auto' when unconstrained.
