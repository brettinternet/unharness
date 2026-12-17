---
id: UNH-15
title: Design the multi-agent session model and coding-agent bridge seam
status: todo
priority: medium
labels: [bridge, protocol, security]
milestone: m7-general-client
related: [UNH-65, UNH-66, UNH-69]
rank: "4"
created: 2026-12-14T21:36:42Z
updated: 2026-12-17T20:17:40Z
---

USP today models one assistant: capabilities and commands are backend-wide, a session is an ID with a title, and the client cannot create, rename, or archive one. Coding agents break each of those assumptions. This item settles the contract and the bridge architecture once, so the build items (UNH-69, UNH-77, UNH-78, UNH-79, UNH-81, UNH-82) implement a decided design instead of inventing overlapping schema.

The seam is already decided and recorded in `docs/architecture.md` §1 "Bridge Seam": the bridge owns headless agent processes; ACP is the first adapter (v1 and v2, negotiated), native adapters follow where ACP loses fidelity (Pi RPC first), and a text-only `exec` tier covers any other CLI. The bridge never attaches to interactive terminal panes, because scraping cannot bind an approval to the arguments that will run. See Notes for the state of ACP and of each agent's native interface.

### 1. Spike (Throwaway)

Before writing the contract, drive real agents through a minimal adapter into `SessionEventLog` and view the result in `apps/web` against a scratch server:

- one ACP agent over stdio under protocol v1 and again under v2;
- Pi over `pi --mode rpc`.

Record what maps cleanly, what is lossy, and what USP lacks. The spike code is not merged as product code.

### 2. Session Model Contract (Additive, Capability-Gated)

Define in `docs/protocol.md` and `packages/protocol` (schemas regenerated in the same change), so that a backend advertising none of it behaves exactly as today:

- **Session metadata:** an agent identity (`id`, `label`) and short context entries (working directory, repository and branch, host) on the session summary, so sessions from different agents are distinguishable in a list.
- **Per-session capabilities and commands:** optional overrides on a session that win over `info`. An ACP v1 agent cannot steer while Pi can, and commands differ per agent and change mid-session (`available_commands_update`).
- **Lifecycle:** creation with options the backend declares (which agents it can start, which working contexts it offers, an optional first message), rename, archive and restore, and what each does to streams, attention, and push. The client never sends a free-form command or an unvalidated path.
- **Session options:** backend-declared options per session (`select` or `boolean`, with a category hint such as model, mode, effort, or speed), the current values, a way to set one that returns the full list because options depend on each other, and a live update when the backend changes them itself (a model fallback).
- **Plans:** the agent's current plan as replaceable state (`plan.updated`, `plan.removed`) that survives reconnect through the snapshot without bloating the durable log.
- **Waits and agent health:** how a quota error and a signed-out agent surface, coordinated with UNH-69.

### 3. Mapping Tables

Rewrite `docs/protocol.md` §10 as one table per adapter tier: ACP v1, ACP v2, Pi RPC, and `exec`, marking each row lossless, lossy, or unmapped.

### 4. Bridge Architecture (`docs/architecture.md`)

- The `AgentAdapter` interface: list, start, resume, and close sessions; prompt, steer, queue, and cancel; the event stream; permission requests; options.
- Process ownership: one agent process per live session, idle shutdown, crash recovery by resume, and a bridge-side follow-up queue for adapters without native queueing.
- The bridge-owned durable log (SQLite, epoch and `seq`) beside agent-owned history, including how a resumed session's replay is deduplicated.
- Terminal continuity: sessions the agent already has on disk appear in the client, and a session started from the client resumes in a terminal by its native ID.
- Daemon mode (operator config of agents and allowed roots) and home-backend mode (serves the PWA, prints a pairing QR, sends doorbells).
- Doorbell policy: which events ring (approval, question, run finished), and the optional content-free attention webhook that lets a home backend's agent relay a secondary backend's needs-you events.

### 5. Security Model (`docs/security.md`)

- Approvals hash the agent's raw tool input, and `allow_always` options stay out of batch approval.
- The bridge never launches an agent in a permission-bypass mode unless the operator configured it for that agent. Pi executes tools without per-call prompts, so running it is an explicit operator opt-in.
- Working directories are confined to operator-configured roots (canonical paths, no symlink escape).
- The `exec` tier runs only operator-configured argv with the prompt on stdin. The client never supplies a command.
- The non-goals hold: no terminal emulator and no file browser. Agent credentials never leave the bridge host.

## Acceptance criteria

- [ ] Spike findings for ACP v1, ACP v2, and Pi RPC, each against a real agent, are recorded in the design docs: what maps losslessly, what is lossy, and what USP lacks
- [ ] docs/protocol.md and packages/protocol define the additive, capability-gated session model (session metadata, per-session capabilities and commands, lifecycle create/rename/archive, session options, plans, wait and agent-health surfacing) with regenerated schemas and passing contract tests, and a backend advertising none of it behaves as before
- [ ] docs/protocol.md §10 has one mapping table per adapter tier (ACP v1, ACP v2, Pi RPC, exec) marking each row lossless, lossy, or unmapped
- [ ] docs/architecture.md specifies the bridge (AgentAdapter interface, process ownership, durable log and replay deduplication, terminal continuity by resume, daemon and home-backend modes, doorbell policy, attention webhook) and docs/security.md specifies its threat model and invariants (raw-input approval hashing, permission-mode policy, root confinement, operator-configured exec argv, no terminal or file browser)

- [ ] UNH-69, UNH-77, UNH-78, UNH-79, UNH-81, and UNH-82 are reconciled with the settled contract: criteria adjusted where the design changed, or a note recording that none was needed

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

ACP state as of 2026-12-17 (https://agentclientprotocol.com/rfds/updates), the baseline for the spike and the §10 tables:

- v2 moved to Preview on 2026-11-20; the Claude and Codex adapters and the Rust and TypeScript SDKs implement it beside v1. It changes what `docs/protocol.md` §10 maps (https://agentclientprotocol.com/protocol/v2/migration): `session/prompt` acknowledges insertion (with an `idempotencyKey`) and completion arrives as `state_update`; `session/load` becomes `session/resume` with `replayFrom`; `session/list`, `session/resume`, and `session/close` are required; session modes are replaced by config options.
- Completed in v1 and v2: session config options (model, mode, thought level, speed) with `session/options`, `session/set_title`, plan operations (`plan_update`, `plan_removed`), and subagent sessions. Still Draft: quotas (`quota/status`), the remote Streamable HTTP and WebSocket transport, prompt suggestions, and session rewind.
- USP has no counterpart yet for: creating a session with options (and `apps/web` has no UI for `create_session`), rename, close, or delete, session config options, plans, per-session commands and capabilities, or agent and working-directory metadata on a session summary.
- Fidelity ACP v1 loses: Pi RPC mode (`pi --mode rpc`) exposes `steer`, `follow_up`, `abort`, and a prompt `disposition` that map one to one onto USP; Codex `app-server` has `turn/steer` and `turn/interrupt`; the Claude Agent SDK accepts streamed input mid-run and routes approvals and questions through `canUseTool`.
