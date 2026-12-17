---
id: UNH-79
title: Show agent plans in the dock
status: todo
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
blocked_by: [UNH-15, UNH-77]
rank: "9"
created: 2026-12-17T19:47:44Z
updated: 2026-12-17T20:41:26Z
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

- [ ] The `multi-agent` reference scenario emits plan creation, updates, a mid-run rewrite, and removal; a reconnecting device restores the current plan from the snapshot; conformance covers plans when advertised
- [ ] The dock shows one collapsed plan line with progress for the active session that expands to entries with status (in place on desktop, bottom sheet on a phone), updates without layout or scroll movement, respects the one-third viewport limit, and adds no rows to the thread
- [ ] Assistive tech gets a labeled list and a polite announcement only on plan completion, the surface is still under prefers-reduced-motion, E2E covers update and removal, and docs/design.md §4 is updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Capabilities.plans, non-durable plan.updated (SessionPlan: plan_id, run_id?, title?, entries[], updated_at) and plan.removed, SessionSnapshotEvent.plan restoration, and automatic clear on run.finished for run_id-scoped plans per docs/protocol.md §4.3.
