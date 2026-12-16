---
id: UNH-52
title: Make resolved approval and question rows expandable in thread timeline
status: done
priority: high
labels: [pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:25:05Z
---

Resolved approvals and questions currently collapse to static, single-line truncated rows (`CollapsedApprovalRow` and `CollapsedQuestionRow`) that cannot be expanded to review what was approved or asked.

### Requirements
- Consolidate duplicated `CollapsedApprovalRow` definitions in `apps/web/src/components/ThreadView.tsx` and `apps/web/src/components/ApprovalCard.tsx` into a single canonical component.
- Make `CollapsedApprovalRow` an expandable disclosure (matching `ActivityLine` chevron + `collapse-grid` motion) showing:
  - Full non-truncated title and `tool_name`
  - `host_badge`, `risk` badge (when high), and `warnings[]`
  - Bound `args` rendered via `extractBoundArgsFields` (with pretty-formatted JSON for nested objects/arrays)
  - Resolution metadata: status (`resolved` / `expired` / `withdrawn`), chosen option label, `resolved_by` (if present), and formatted `resolved_at` timestamp
  - When a settled `tool.completed` step shares the same `approval_id`, show a compact outcome summary / status (and artifact open button if present) inside the expanded view (preserve `approvalId` on `ActivityStep.detail` in `apps/web/src/lib/timeline.ts`).
- Make `CollapsedQuestionRow` (`apps/web/src/components/QuestionCard.tsx`) expandable when its prompt or options have detail to inspect, showing the full prompt, offered options, and resolution status.
- Keep rows collapsed by default so the thread stays calm, with 44pt accessible touch targets and `aria-expanded`.
- Update `docs/design.md` to reflect expandable resolved approval and question history rows.

## Acceptance criteria

- [x] CollapsedApprovalRow is deduplicated and expands/collapses on tap to show full title, tool_name, host/risk/warning badges, formatted bound args, and resolution metadata (option, resolved_by, resolved_at)
  Evidence: Consolidated CollapsedApprovalRow into apps/web/src/components/CollapsedApprovalRow.tsx (removed duplicates in ThreadView.tsx and ApprovalCard.tsx); verified by bun test apps/web/src/__tests__/approvals-and-dock.test.ts (7 pass, 0 fail) and task ci (pass).
- [x] Expanded resolved approval rows surface the matching tool.completed status/summary (and artifact trigger when present) when approval_id links them
  Evidence: Preserved approvalId on ActivityStep.detail and linked tool.completed outcome (status, summary, artifactId) onto ApprovalRow.toolOutcome in apps/web/src/lib/timeline.ts; verified by bun test apps/web/src/__tests__/approvals-and-dock.test.ts (7 pass, 0 fail) and task ci (pass).
- [x] CollapsedQuestionRow expands/collapses to reveal full prompt text, options, and resolution status
  Evidence: Updated CollapsedQuestionRow in apps/web/src/components/QuestionCard.tsx with chevron + collapse-grid disclosure showing full prompt, options, and resolution status; verified by bun test apps/web/src/__tests__/approvals-and-dock.test.ts (7 pass, 0 fail) and task ci (pass).
- [x] Focused web unit tests cover collapsed-by-default rendering, expanding resolved approval args/metadata/linked tool outcome, and expanding resolved questions
  Evidence: Added focused unit tests in apps/web/src/__tests__/approvals-and-dock.test.ts covering collapsed-by-default rendering, expanded approval args/metadata/linked tool outcome + artifact trigger, and expanded resolved questions; bun test apps/web/src/__tests__/approvals-and-dock.test.ts (7 pass, 0 fail) and task ci (132 web tests pass, 36 e2e tests pass).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 9e03a14 (71 protocol + 132 web + 17 reference-server unit tests, Vite build, and 36/36 Playwright E2E tests passed).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete --evidence naming verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified via git diff: zero existing tests deleted, skipped, or weakened; added 2 new focused tests in apps/web/src/__tests__/approvals-and-dock.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md (§4 Dock and §6 Approval Cards) in commit 9e03a14 to document expandable resolved approval and question history rows.
