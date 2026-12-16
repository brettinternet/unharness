---
id: UNH-43
title: Flatten single-step activity lines to single-tap inline detail
status: done
priority: high
created: 2026-12-16T03:55:57Z
updated: 2026-12-16T04:05:56Z
---

When an LLM activity row contains only one step (e.g. a single Thinking block or single tool call like `web_search`), users currently must expand the outer line (`Thinking · 1 step`) and then click a second nested row (`Thinking`) to see the details.

Changes:
- In `apps/web/src/lib/timeline.ts`, omit the redundant `· 1 step` suffix when `steps.length === 1` (e.g. `Thinking`, `web_search · 5s`), while preserving `· N steps` when `steps.length > 1`.
- In `apps/web/src/components/ActivityLine.tsx`, keep single-step activity lines collapsed by default (calm thread), and when expanded render the single step detail panel directly inline without the redundant nested collapsible step header button. If the single step has no detail, make the line non-expandable (no empty disclosure box).
- Render `step.detail.thinkingText` via `MarkdownContent` (compact `text-xs` prose styling) so headings/bold like `**Researching Kitchen Shears**` render cleanly instead of raw markdown asterisks.
- Keep multi-step activity lines (`steps.length > 1`) using the existing two-level expandable list.

Scope: `apps/web/src/components/ActivityLine.tsx`, `apps/web/src/lib/timeline.ts`, `apps/web/src/__tests__/timeline-and-thread.test.ts`, `docs/design.md`.

## Acceptance criteria

- [x] Single-step activity rows omit the redundant `· 1 step` suffix in their summary while multi-step rows still display `· N steps`.
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts: 6 pass, 0 fail (verified formatActivitySummary omits '· 1 step' for single-step rows and preserves '· N steps' for multi-step rows)
- [x] Expanding a single-step activity line reveals the step detail panel in one tap/click with no nested collapsible step row.
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts: 6 pass, 0 fail (verified single-step ActivityLine starts collapsed, expands inline detail with no nested step list, and disables expansion when detail is empty)
- [x] Multi-step activity lines keep their two-level list of individually expandable steps.
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts and task ci e2e (35 pass): multi-step ActivityLine preserves two-level data-activity-steps list of individually expandable steps
- [x] `thinkingText` renders safely through `MarkdownContent`, and unit/DOM tests cover single-step and multi-step behavior.
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts: 6 pass, 0 fail (verified thinkingText renders bold via MarkdownContent and strips raw <script> tags)

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit ca3092d (security, biome, shellcheck, prettier, typecheck, contract, web-bundle <150KB gzip, 69 protocol + 117 web + 17 reference-server unit tests, 35 playwright e2e tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with command + result evidence via bl ac check
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms 0 tests deleted, skipped, or weakened; 2 new tests added in apps/web/src/__tests__/timeline-and-thread.test.ts
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md §3 updated in commit ca3092d to document single-step inline detail and omitted 1-step suffix
