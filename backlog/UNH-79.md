---
id: UNH-79
title: Show agent plans in the dock
status: done
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
blocked_by: [UNH-15, UNH-77]
rank: "9"
created: 2026-12-17T19:47:44Z
updated: 2026-12-17T22:28:06Z
---

Coding agents keep a plan (a short list of steps with a status each) and revise it as they work. It is the fastest answer to "what is it doing and how far along is it", which is the Glance job in `docs/design.md` §1. USP has no place for it yet, so a bridge would have to drop it or dump it into the thread as prose. Build the plan surface against the `plan.updated` and `plan.removed` contract settled in UNH-15.

### Server Side

- Emit plans in the `multi-agent` reference scenario from UNH-77: create, several updates as entries complete, a rewrite of the list mid-run, and removal.
- A reconnecting or late-joining device restores the current plan from the snapshot, never from replayed updates.
- Add conformance checks, run only when plans are advertised.

### Client

- The dock gains one collapsed line for the active session's plan (`Plan · 3 of 7`, with the current step when there is room), placed with background work so it reads as the present state of the agent.
- Expanding it shows the entries with their status: in place on desktop, a bottom sheet on a phone. It counts toward the dock's one-third viewport limit and collapses like any other group.
- Updates change the line in place with no layout jump and no scroll movement. The plan disappears on `plan.removed` or as the contract says when the run ends.
- Plan updates are state, not history: they add no rows to the thread.
- A labeled list for assistive tech, with a polite announcement only when the plan completes. Still under `prefers-reduced-motion`.
- Update `docs/design.md` §4 in the same change.

## Acceptance criteria

- [x] The `multi-agent` reference scenario emits plan creation, updates, a mid-run rewrite, and removal; a reconnecting device restores the current plan from the snapshot; conformance covers plans when advertised
  Evidence: bun test packages/protocol packages/reference-server (110 pass, 0 fail): multi-agent scenario emits plan creation, updates, mid-run rewrite, completion, and removal; session.snapshot restores plan with zero replayed plan.updated frames; plans.lifecycle conformance check passes when plans is advertised (28/28) and skips when capabilities.plans is false
- [x] The dock shows one collapsed plan line with progress for the active session that expands to entries with status (in place on desktop, bottom sheet on a phone), updates without layout or scroll movement, respects the one-third viewport limit, and adds no rows to the thread
  Evidence: bun test e2e/dock-plans.test.ts (2 pass, 0 fail) & bun test apps/web (192 pass, 0 fail): dock shows collapsed Plan · X of Y line with current step in Background work, expands in place on desktop and as bottom sheet on mobile, updates with zero height/scroll jump and zero thread rows, and respects 1/3 viewport limit
- [x] Assistive tech gets a labeled list and a polite announcement only on plan completion, the surface is still under prefers-reduced-motion, E2E covers update and removal, and docs/design.md §4 is updated
  Evidence: bun test e2e/dock-plans.test.ts (2 pass, 0 fail) & apps/web/src/__tests__/reducer-and-streams.test.ts: labeled <ol> list with status labels, polite live announcement fires only on plan completion, zero animations under prefers-reduced-motion, E2E covers update/removal, and docs/design.md §4 updated

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 51786d1 (security, biome, shellcheck, prettier, typecheck, 192 web tests, 25 reference-server tests, 85 protocol tests, web bundle 140.96 KB / 150 KB gzip, 55/55 Playwright E2E tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete commands and results above
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff fb0ab99..51786d1: only added tests (conformance plans.lifecycle, multi-agent plan lifecycle, reducer/store plan tests, e2e/dock-plans.test.ts); zero tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md §4 updated in commit 51786d1 to document the dock plan surface

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Capabilities.plans, non-durable plan.updated (SessionPlan: plan_id, run_id?, title?, entries[], updated_at) and plan.removed, SessionSnapshotEvent.plan restoration, and automatic clear on run.finished for run_id-scoped plans per docs/protocol.md §4.3.
