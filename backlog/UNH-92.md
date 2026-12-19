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
updated: 2026-12-19T21:11:09Z
---

Design reference: `docs/roadmap-2027.md` §4 and `docs/bridge.md`.

Make running Pi and Claude Code beside the personal assistant feel like one client:

- `packages/bridge/src/acp/` and `packages/bridge/src/pi/` emit enriched `RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`, `duration_ms`) on `run.finished`.
- The bridge store records bounded per-run spans and serves `GET /usp/v1/sessions/:id/runs/:runId/trace` (`capabilities.run_traces`), using the well-known span kinds from UNH-90.
- File edits from both adapters become `diff` artifacts linked to `run_id`.
- **ACP v2 is in Preview, not frozen** (remote transports and prompt steering are not in it yet). Keep negotiating v1 and v2 per connection, pin the SDK's experimental v2 entry point, and map what v2 changes: diffs arrive as git patch text plus structured file operations, tool calls are upserts keyed by `toolCallId`, child sessions are announced with `subagent_update`, and `idempotencyKey` makes prompt retries safe.
- Handoff seeding across adapters is UNH-96.

## Acceptance criteria

- [ ] ACP and Pi RPC adapters populate enriched RunUsage, emit run-linked diff artifacts, and persist redacted spans served by GET /sessions/:id/runs/:runId/trace
- [ ] The ACP adapter negotiates v1 and v2 per connection and maps v2 patch-based diffs, tool-call upserts, and subagent_update into USP events, with tests for each
- [ ] packages/bridge unit and conformance tests and docs/bridge.md are updated, and task ci passes

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
