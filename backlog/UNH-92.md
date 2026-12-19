---
id: UNH-92
title: Expand packages/bridge (ACP v1/v2 and Pi RPC) with usage and trace mapping and run-linked diffs
status: done
type: feature
priority: medium
labels: [bridge, acp, pi]
milestone: m7-general-client
blocked_by: [UNH-90]
related: [UNH-96]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T23:13:48Z
---

Design reference: `docs/roadmap-2027.md` §4 and `docs/bridge.md`.

Make running Pi and Claude Code beside the personal assistant feel like one client:

- `packages/bridge/src/acp/` and `packages/bridge/src/pi/` emit enriched `RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`, `duration_ms`) on `run.finished`.
- The bridge store records bounded per-run spans and serves `GET /usp/v1/sessions/:id/runs/:runId/trace` (`capabilities.run_traces`), using the well-known span kinds from UNH-90.
- File edits from both adapters become `diff` artifacts linked to `run_id`.
- **ACP v2 is in Preview, not frozen** (remote transports and prompt steering are not in it yet). `packages/bridge/src/acp/` is a lean, zero-dependency hand-written JSON-RPC client (`jsonrpc.ts`, `adapter.ts`, `mapper.ts`) that already negotiates `protocolVersion: 1 | 2` per connection—keep that hand-written layer rather than pulling in `@agentclientprotocol/sdk/experimental/v2`, pin the implemented v2 shapes to an explicit upstream ACP v2 Preview schema tag (e.g. `schema-v2.0.0-beta.N`) documented in code and `docs/bridge.md`, and map what v2 changes: diffs as git patch text plus structured file operations, tool calls as upserts keyed by `toolCallId`, child sessions through `subagent_update`, and `idempotencyKey` for safe prompt retries.
- Handoff seeding across adapters is UNH-96.

## Acceptance criteria

- [x] ACP and Pi RPC adapters populate enriched RunUsage, emit run-linked diff artifacts, and persist redacted spans served by GET /sessions/:id/runs/:runId/trace
  Evidence: bun test packages/bridge (22 pass, 0 fail): ACP v1/v2 and Pi RPC emit enriched RunUsage (model_id, thinking_level, tokens, cache_read/write, cost_usd, duration_ms, tool_calls_count), run-linked diff artifacts with run_id, and redacted SQLite-persisted spans served at GET /usp/v1/sessions/:id/runs/:run_id/trace.
- [x] The hand-written ACP adapter negotiates v1 and v2 per connection, records the pinned ACP v2 Preview schema tag in code and docs/bridge.md, and maps v2 patch-based diffs, tool-call upserts, and subagent_update into USP events, with tests for each
  Evidence: bun test packages/bridge/src/__tests__/acp-adapter.test.ts (3 pass, 0 fail): hand-written ACP adapter negotiates v1/v2 per connection, pins ACP_V2_PREVIEW_SCHEMA_TAG=schema-v2.0.0-beta.8 in packages/bridge/src/acp/mapper.ts and docs/bridge.md, and maps v2 patch-based + structured-only diffs, tool-call upserts with null-clear patch semantics, subagent_update child sessions, and idempotencyKey prompt retry deduplication.
- [x] packages/bridge unit and conformance tests and docs/bridge.md are updated, and task ci passes
  Evidence: task ci passed on final commit 3f58f7e (packages/bridge: 22 pass including run_traces.capability_gating/contract/unknown_span_kind conformance across ACP, Pi RPC, and exec; e2e: 75 pass; docs/bridge.md updated).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci exited 0 on final commit 3f58f7e (security, biome, shellcheck, prettier, tsc, contract, bundle, all package unit/conformance suites, and 75 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete verification commands and observed pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat on 3f58f7e confirms zero tests were deleted, skipped, or weakened; new ACP v2 Preview, Pi RPC usage/diff/trace, and run_traces conformance assertions were added.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/bridge.md updated in commit 3f58f7e with ACP_V2_PREVIEW_SCHEMA_TAG (schema-v2.0.0-beta.8), v2 diff/upsert/subagent/idempotencyKey mapping, Pi RPC run-linked diffs, enriched RunUsage, and run_traces endpoint.
