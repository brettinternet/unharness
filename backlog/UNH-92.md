---
id: UNH-92
title: Expand packages/bridge (ACP v1/v2 and Pi RPC) with usage and trace mapping and run-linked diffs
status: todo
type: feature
priority: medium
labels: [bridge, acp, pi]
milestone: m7-general-client
blocked_by: [UNH-90]
related: [UNH-96]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T21:55:41Z
---

Design reference: `docs/roadmap-2027.md` §4 and `docs/bridge.md`.

Make running Pi and Claude Code beside the personal assistant feel like one client:

- `packages/bridge/src/acp/` and `packages/bridge/src/pi/` emit enriched `RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`, `duration_ms`) on `run.finished`.
- The bridge store records bounded per-run spans and serves `GET /usp/v1/sessions/:id/runs/:runId/trace` (`capabilities.run_traces`), using the well-known span kinds from UNH-90.
- File edits from both adapters become `diff` artifacts linked to `run_id`.
- **ACP v2 is in Preview, not frozen** (remote transports and prompt steering are not in it yet). `packages/bridge/src/acp/` is a lean, zero-dependency hand-written JSON-RPC client (`jsonrpc.ts`, `adapter.ts`, `mapper.ts`) that already negotiates `protocolVersion: 1 | 2` per connection—keep that hand-written layer rather than pulling in `@agentclientprotocol/sdk/experimental/v2`, pin the implemented v2 shapes to an explicit upstream ACP v2 Preview schema tag (e.g. `schema-v2.0.0-beta.N`) documented in code and `docs/bridge.md`, and map what v2 changes: diffs as git patch text plus structured file operations, tool calls as upserts keyed by `toolCallId`, child sessions through `subagent_update`, and `idempotencyKey` for safe prompt retries.
- Handoff seeding across adapters is UNH-96.

## Acceptance criteria

- [ ] ACP and Pi RPC adapters populate enriched RunUsage, emit run-linked diff artifacts, and persist redacted spans served by GET /sessions/:id/runs/:runId/trace
- [ ] The hand-written ACP adapter negotiates v1 and v2 per connection, records the pinned ACP v2 Preview schema tag in code and docs/bridge.md, and maps v2 patch-based diffs, tool-call upserts, and subagent_update into USP events, with tests for each
- [ ] packages/bridge unit and conformance tests and docs/bridge.md are updated, and task ci passes

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
