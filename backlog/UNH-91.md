---
id: UNH-91
title: Add calm per-turn cost, cache, trace waterfall, and multi-file diff inspector in apps/web
status: todo
type: feature
priority: medium
labels: [web, ux, telemetry]
milestone: m7-general-client
blocked_by: [UNH-90]
created: 2026-12-19T19:00:53Z
updated: 2026-12-19T21:11:09Z
---

Design reference: `docs/roadmap-2027.md` §3 and `docs/design.md`.

Give operators deep visibility into model performance, prompt-cache hit rates, spend, tool spans, and code changes without cluttering the calm conversational thread:

- Render a quiet, unobtrusive metadata trigger on completed runs with usage/diffs (e.g. `3.8s · 88% cache · $0.012 · 3 diffs`, toggleable in Settings).
- Dynamically import a lazy-loaded **Run Inspector Sheet** so `apps/web` stays strictly under the `<150 KB` gzipped initial JS bundle budget (`task check:web-bundle`).
- Provide three clean tabs:
  1. **Trace:** Indented waterfall of `RunTraceSpan` records (LLM turns, tools, subagents, MCP relays) fetched on demand from `GET /sessions/:id/runs/:runId/trace`.
  2. **Usage:** Input/output/cache-read/cache-write breakdown, prompt-cache hit ratio bar, USD cost, model, thinking level, and remaining daily budget.
  3. **Diffs:** Multi-file switcher reusing `DiffView.tsx` across all `diff` artifacts linked to the run.

## Acceptance criteria

- [ ] Completed runs render an unobtrusive opt-in telemetry trigger that opens a lazy-loaded Run Inspector Sheet with Trace, Usage, and Diffs tabs
- [ ] Trace tab renders nested parent/child span waterfalls with latency and status; Usage tab displays cache hit ratio and USD cost; Diffs tab switches across multi-file diff artifacts via DiffView
- [ ] task check:web-bundle confirms initial JS remains strictly under 150 KB gzipped with strict CSP intact
- [ ] Playwright E2E tests in e2e/ verify opening, inspecting, and closing the Run Inspector Sheet against reference-server on desktop and mobile viewports

- [ ] Unknown span kinds render as a generic row instead of failing

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
