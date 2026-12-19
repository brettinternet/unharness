---
id: UNH-92
title: Expand packages/bridge (ACP v2 and Pi RPC) with full usage/trace mapping, rich diffs, and cross-backend handoff
status: todo
type: feature
priority: medium
labels: [bridge, acp, pi]
milestone: m7-general-client
blocked_by: [UNH-90]
created: 2026-12-19T19:01:20Z
updated: 2026-12-19T19:01:20Z
---

Design reference: `docs/roadmap-2027.md` §4 and `docs/bridge.md`.

Make running **Pi (OpenRouter)** and **Claude Code** side-by-side with the personal assistant seamless:

- Upgrade `packages/bridge/src/acp/` (ACP v2/v1) and `packages/bridge/src/pi/` (Pi RPC) to emit full enriched `RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`, `duration_ms`) on `run.finished`.
- Record bounded per-run `RunTraceSpan[]` in the bridge SQLite store and serve `GET /usp/v1/sessions/:id/runs/:runId/trace` (`capabilities.run_traces: true`).
- Ensure both ACP and Pi RPC file edits emit structured `diff` artifacts associated with `run_id`.
- Implement `handoff` seeding on `POST /usp/v1/sessions` across ACP, Pi RPC, and `exec` adapters, and wire a one-tap **"Continue in..."** action on `handoff` artifact cards in `apps/web` targeting configured backends/adapters.

## Acceptance criteria

- [ ] Both ACP and Pi RPC adapters populate enriched RunUsage, emit run-linked diff artifacts, and persist redacted spans served by GET /sessions/:id/runs/:runId/trace
- [ ] POST /usp/v1/sessions accepts structured handoff payloads across ACP, Pi RPC, and exec adapters and starts seeded sessions deterministically
- [ ] apps/web renders handoff artifact cards with a one-tap Continue in... picker for switching sessions across backends (e.g. Personal Agent -> Pi or Claude Code -> Pi)
- [ ] packages/bridge unit/conformance tests and docs/bridge.md are updated and task ci passes

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
