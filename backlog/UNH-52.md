---
id: UNH-52
title: Make resolved approval and question rows expandable in thread timeline
status: todo
priority: high
labels: [pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:13:57Z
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

- [ ] CollapsedApprovalRow is deduplicated and expands/collapses on tap to show full title, tool_name, host/risk/warning badges, formatted bound args, and resolution metadata (option, resolved_by, resolved_at)
- [ ] Expanded resolved approval rows surface the matching tool.completed status/summary (and artifact trigger when present) when approval_id links them
- [ ] CollapsedQuestionRow expands/collapses to reveal full prompt text, options, and resolution status
- [ ] Focused web unit tests cover collapsed-by-default rendering, expanding resolved approval args/metadata/linked tool outcome, and expanding resolved questions

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
