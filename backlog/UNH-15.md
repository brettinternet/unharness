---
id: UNH-15
title: Design and build optional ACP and Herdr coding-agent bridge
status: draft
priority: low
labels: [bridge]
milestone: m5-expansion
blocked_by: [UNH-14, UNH-6]
related: [UNH-65, UNH-66, UNH-69]
created: 2026-12-14T21:36:42Z
updated: 2026-12-17T18:45:09Z
---

Build an optional standalone CLI and daemon adapter (`packages/bridge`: `unharness-bridge pi|claude|codex` or a Herdr daemon) that exposes coding-agent sessions over the same USP contract using the ACP mapping in `docs/protocol.md` §10 (stable ACP v1; adopt v2 when ratified). The bridge serves as the home backend for people without a personal assistant, and joins a personal assistant as a secondary backend once the client supports those. Where supported by the underlying agent, emit structured tool outcome summaries (diff line deltas, exit codes, match counts) and provider rate-limit wait deadlines so ActivityLine outcome chips (UNH-65), multi-session Priority/Peek views (UNH-66), and rate-limit wait states (UNH-69) work through standard USP fields with zero bridge-specific client code.

## Acceptance criteria

- [ ] Adapter speaks ACP v1 (or the Herdr session seam), follows the protocol.md ACP mapping, and passes USP conformance tests
- [ ] Bridge sessions appear in the client through the standard contract, with zero bridge-specific client code
- [ ] Optional daemon mode advertises `capabilities.create_session: true` to spawn scoped sessions from the UI
- [ ] Bridge can serve the PWA as a home backend, print a pairing QR, and send doorbells when an agent needs an answer or approval

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

ACP state as of 2026-12-17 (https://agentclientprotocol.com/rfds/updates), to re-scope against before promotion:

- v2 moved to Preview on 2026-11-20; the Claude and Codex adapters and the Rust and TypeScript SDKs implement it beside v1. It changes what `docs/protocol.md` §10 maps (https://agentclientprotocol.com/protocol/v2/migration): `session/prompt` acknowledges insertion (with an `idempotencyKey`) and completion arrives as `state_update`; `session/load` becomes `session/resume` with `replayFrom`; `session/list`, `session/resume`, and `session/close` are required; session modes are replaced by config options.
- Completed in v1 and v2: session config options (model, mode, thought level, speed) with `session/options`, `session/set_title`, plan operations (`plan_update`, `plan_removed`), and subagent sessions. Still Draft: quotas (`quota/status`), the remote Streamable HTTP and WebSocket transport, prompt suggestions, and session rewind.
- USP has no counterpart yet for: creating a session with options (and `apps/web` has no UI for `create_session`), rename, close, or delete, session config options, plans, per-session commands and capabilities, or agent and working-directory metadata on a session summary.
- Fidelity ACP v1 loses: Pi RPC mode (`pi --mode rpc`) exposes `steer`, `follow_up`, `abort`, and a prompt `disposition` that map one to one onto USP; Codex `app-server` has `turn/steer` and `turn/interrupt`; the Claude Agent SDK accepts streamed input mid-run and routes approvals and questions through `canUseTool`.
