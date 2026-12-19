---
id: UNH-91
title: Add calm per-turn cost, cache, trace waterfall, and multi-file diff inspector in apps/web
status: done
type: feature
priority: medium
labels: [web, ux, telemetry]
milestone: m7-general-client
blocked_by: [UNH-90]
created: 2026-12-19T19:00:53Z
updated: 2026-12-19T23:12:16Z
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

- [x] Completed runs render an unobtrusive opt-in telemetry trigger that opens a lazy-loaded Run Inspector Sheet with Trace, Usage, and Diffs tabs
  Evidence: bun test apps/web/src/__tests__/run-inspector.test.ts (6/6 pass) & bun test e2e/run-inspector.test.ts (2/2 desktop+mobile pass): completed runs render quiet run-telemetry-trigger (toggleable in Settings) opening lazy-loaded RunInspectorSheet chunk (RunInspectorSheet-DqXbqC8X.js, 5.47 KB gzip) with Trace, Usage, and Diffs tabs.
- [x] Trace tab renders nested parent/child span waterfalls with latency and status; Usage tab displays cache hit ratio and USD cost; Diffs tab switches across multi-file diff artifacts via DiffView
  Evidence: bun test apps/web/src/__tests__/run-inspector.test.ts & bun test e2e/run-inspector.test.ts: Trace tab renders 3-level nested parent/child span waterfall with latency/status badges, Usage tab displays prompt-cache hit ratio bar (88%) and USD cost ($0.012), Diffs tab switches across multi-file run-linked diff artifacts via DiffView.
- [x] task check:web-bundle confirms initial JS remains strictly under 150 KB gzipped with strict CSP intact
  Evidence: task check:web-bundle passed on rebased tip 8f753c3 (over UNH-98 main 0484d72): Initial JS bundle 149.91 KB gzip (153507 B / budget 153600 B, 512.35 KB raw) with strict meta/header CSP validated and RunInspectorSheet split into async chunk (5.47 KB gzip).
- [x] Playwright E2E tests in e2e/ verify opening, inspecting, and closing the Run Inspector Sheet against reference-server on desktop and mobile viewports
  Evidence: bun test e2e/run-inspector.test.ts passed on desktop (1024x800) and mobile (390x844) viewports against reference-server (2/2 pass, 40 expect calls).

- [x] Unknown span kinds render as a generic row instead of failing
  Evidence: bun test apps/web/src/__tests__/run-inspector.test.ts & e2e/run-inspector.test.ts verified unknown span kinds (memory.recall in proactive-briefing, custom.policy_check) render generically with data-span-known=false without failing.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on pre-rebase commit fe9ba89, and after clean rebase onto main (0484d72) at 8f753c3: task check:web-bundle (149.91 KB gzip), task typecheck, bun test apps/web (253/253 pass), and bun test e2e/run-inspector.test.ts (2/2 desktop+mobile pass) all passed.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with exact verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff 8f753c3^..8f753c3 only added tests (apps/web/src/__tests__/run-inspector.test.ts, e2e/run-inspector.test.ts); zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §3 documenting quiet per-turn telemetry trigger, Run telemetry setting, and lazy-loaded Run Inspector Sheet.
