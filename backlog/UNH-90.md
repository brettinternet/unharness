---
id: UNH-90
title: Extend usp/1 with enriched RunUsage and optional run traces
status: done
type: feature
priority: medium
labels: [protocol, telemetry]
milestone: m7-general-client
created: 2026-12-19T19:00:52Z
updated: 2026-12-19T22:54:04Z
---

Design reference: `docs/roadmap-2027.md` §2.1.

Add run inspection to the contract. Both parts are optional and capability-gated, so they can land before or after the freeze (UNH-84) without breaking a client:

- Enrich `RunUsageSchema` (`packages/protocol/src/schemas/events.ts`) with optional `duration_ms`, `model_id`, `thinking_level`, `tool_calls_count`, and `budget_remaining_usd`.
- Add optional `capabilities.run_traces` and `GET /usp/v1/sessions/:id/runs/:runId/trace` (scope `sessions:read`) returning a bounded flat list of `RunTraceSpan` records: metadata only, never arguments, outputs, or secrets.
- **Span `kind` is an open string, not a closed enum.** Well-known values follow the OpenTelemetry GenAI `gen_ai.operation.name` vocabulary (`chat`, `execute_tool`, `invoke_agent`, and so on) so a bridge for any agent can report spans without mapping onto one backend's internals; backends may add their own values and clients render unknown kinds generically. The OpenTelemetry conventions are still in development, so the document names the well-known values it borrows and does not track upstream renames.
- Update `docs/protocol.md`, regenerate `packages/protocol/schemas/`, and add reference-server scenarios and golden JSONL streams.

Forward-compatibility conformance stays with UNH-84. Handoff is UNH-96, plan approvals and provenance are UNH-95, and surface metadata waits on UNH-67 and the spike in UNH-97.

## Acceptance criteria

- [x] packages/protocol defines enriched RunUsage and RunTraceResponse with span kind as an open string and documented well-known values, with generated JSON Schema and OpenAPI in sync (task check:contract passes)
  Evidence: task check:contract verified 35 schema files with zero drift; bun test packages/protocol passed (enriched RunUsageSchema, open RunTraceSpanKindSchema with WELL_KNOWN_RUN_TRACE_SPAN_KINDS, RunTraceResponseSchema, and OpenAPI /sessions/{id}/runs/{run_id}/trace).
- [x] packages/reference-server serves GET /usp/v1/sessions/:id/runs/:runId/trace and emits updated golden JSONL streams
  Evidence: bun run --cwd packages/reference-server check:golden verified all 8 golden JSONL streams up to date (updated fast-stream, proactive-briefing, live-voice); bun test packages/reference-server passed 28/28 tests serving GET /usp/v1/sessions/:id/runs/:run_id/trace.
- [x] The conformance suite verifies run_traces auth and schema, and that a client tolerates an unknown span kind
  Evidence: bun test packages/reference-server packages/bridge passed conformance checks run_traces.capability_gating, run_traces.contract (401, read-scope 403/200, 404, RunTraceResponse schema, metadata-only spans), and run_traces.unknown_span_kind.
- [x] docs/protocol.md documents the capability, endpoint, and fields, and task ci passes
  Evidence: Updated docs/protocol.md (§2 Endpoint Surface, GET /info capabilities, Event Catalog, and §4.5 Run Usage & Optional Run Traces) and task ci passed on final commit 2f11db9 (security, static checks, all package tests, 71/71 Playwright E2E).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 2f11db9 (exit 0; security, check, test, and 71/71 e2e).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with --evidence naming exact verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added schema, contract, and conformance checks.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md in commit 2f11db9 alongside schema, reference-server, golden, and conformance changes.

## Comments

### 2026-12-19T20:23:34Z pi

Expanded scope per docs/roadmap-2027.md §2.4: include optional kind=plan, ordered steps[], and provenance taint metadata on approval.requested before UNH-84 freezes usp/1.

### 2026-12-19T21:55:41Z pi

Superseding the 2026-12-19T20:23:34Z comment: plan approvals (`propose_plan`) and `provenance` metadata were moved to UNH-95 and decoupled from the UNH-84 freeze. Scope for UNH-90 is strictly enriched `RunUsage` and optional run traces (`capabilities.run_traces` + `GET /usp/v1/sessions/:id/runs/:runId/trace`).
