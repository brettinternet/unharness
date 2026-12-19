---
id: UNH-90
title: Extend usp/1 with per-turn trace spans, enriched RunUsage, handoff artifacts, and surface revision metadata
status: todo
type: feature
priority: high
labels: [protocol, telemetry]
milestone: m7-general-client
created: 2026-12-19T19:00:52Z
updated: 2026-12-19T20:23:34Z
---

Design reference: `docs/roadmap-2027.md` §2.

Land the final high-leverage pre-freeze `usp/1` additions in place before `UNH-84` freezes the contract:

- Enrich `RunUsageSchema` (`packages/protocol/src/schemas/events.ts`) with optional `duration_ms`, `model_id`, `thinking_level`, `tool_calls_count`, and `budget_remaining_usd`.
- Add optional `capabilities.run_traces: boolean` and `GET /usp/v1/sessions/:id/runs/:runId/trace` (requiring `sessions:read` scope) returning bounded, metadata-only `RunTraceSpan[]` (never raw args, outputs, or secrets).
- Add artifact kind `"handoff"` (MIME `application/vnd.unharness.handoff+json`) and optional `handoff` seeding on `POST /usp/v1/sessions` (gated by `capabilities.create_session.handoff`).
- Add optional `surface_id`, `revision`, and `ephemeral` metadata fields on `ArtifactMetadataSchema` so Tier-2 interactive cards (`UNH-67`) and future ambient HUDs share one protocol seam.
- Update `docs/protocol.md`, regenerate `packages/protocol/schemas/`, add reference-server scenarios + golden JSONL streams, and add forward-compatibility conformance checks (unknown event types, fields, and enum values).

## Acceptance criteria

- [ ] packages/protocol schemas define enriched RunUsage, RunTraceResponse, handoff artifact payload, and surface_id/revision/ephemeral artifact metadata with generated JSON Schema and OpenAPI 3.2 in sync (task check:contract passes)
- [ ] packages/reference-server serves GET /usp/v1/sessions/:id/runs/:runId/trace, accepts handoff seeding on session creation, and emits updated golden JSONL streams
- [ ] packages/protocol conformance suite verifies run_traces auth/schema, handoff artifacts, and forward-compatibility tolerance for unknown events, fields, and enums
- [ ] docs/protocol.md documents every new capability, endpoint, and schema field cleanly and task ci passes

- [ ] approval.requested supports optional kind (tool|plan), ordered steps[], and provenance taint metadata (trusted_user|untrusted_external|restricted_phi) bound into the canonical SHA-256 action_hash

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Comments

### 2026-12-19T20:23:34Z pi

Expanded scope per docs/roadmap-2027.md §2.4: include optional kind=plan, ordered steps[], and provenance taint metadata on approval.requested before UNH-84 freezes usp/1.
