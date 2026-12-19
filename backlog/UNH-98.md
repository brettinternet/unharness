---
id: UNH-98
title: "Export language-neutral client fixtures: hash vectors and an expected snapshot for every golden stream"
status: done
type: feature
priority: medium
labels: [protocol, conformance]
milestone: m8-public-release
related: [UNH-84, UNH-70, UNH-93]
created: 2026-12-19T21:45:30Z
updated: 2026-12-19T22:59:11Z
---

Design reference: `docs/roadmap-2027.md` §1.1 and `docs/architecture.md` §7.

A second client in any language shares the contract's artifacts and none of its code. Two of those artifacts exist only inside TypeScript today:

- **Hash vectors.** The `action_hash` and JCS vectors are inline in `packages/protocol/src/__tests__/action-hash.test.ts`. Move them to `packages/protocol/vectors/*.json` and have the TypeScript test read the same files a Swift test will.
- **Expected outcomes for golden streams.** `packages/protocol/golden/*.jsonl` are inputs only, and the reducer that gives them meaning lives in `apps/web/src/state`. For each scenario, have the reference server also emit the `session.snapshot` a backend would send as of the stream's last event (`golden/<scenario>.snapshot.json`). No new state shape is invented: the contract already promises that a snapshot at `last_seq` equals the replay up to it.
- **The client check.** Replaying the stream from empty and applying the snapshot alone leave a client in the same state, and its pending approvals, open questions, active runs, plan, and session fields equal the snapshot's. `apps/web` runs this against its own reducer, which makes the web client the first one held to it.
- `task check:contract` fails when the vectors or snapshots drift from their generator.

This blocks the freeze (UNH-84). Writing the expected snapshots is the cheapest test of whether `docs/protocol.md` specifies client behavior or `apps/web` does, and anything it turns up has to be settled while the contract can still change. It also blocks UNH-93, and UNH-70 publishes the fixtures.

## Acceptance criteria

- [x] packages/protocol/vectors/ holds the action_hash and JCS vectors as JSON, and the TypeScript tests read them from there
  Evidence: Generated packages/protocol/vectors/jcs.json and action-hash.json via packages/protocol/src/vectors.ts; packages/protocol/src/__tests__/action-hash.test.ts reads both files directly. Verified via bun run --cwd packages/protocol test (108 pass, 0 fail) and task check:contract (35 schema files, 2 vector files).
- [x] The reference server emits golden/<scenario>.snapshot.json for every golden stream as a schema-valid session.snapshot, and task check:contract fails on drift
  Evidence: Updated packages/reference-server/src/generate-golden.ts to emit schema-valid golden/<scenario>.snapshot.json for all 10 scenarios (including plan-approval and untrusted-provenance) and wired packages/reference-server check:golden into task check:contract. Verified via task check:contract (35 schemas, 2 vector files, 10 scenarios: .jsonl + .snapshot.json, zero drift) and packages/reference-server/src/__tests__/conformance.test.ts (5 pass, 0 fail).
- [x] apps/web replays every golden stream through its reducer and reaches the same state as applying the snapshot alone, with pending approvals, open questions, active runs, plan, and session fields equal to the snapshot's
  Evidence: Updated apps/web/src/state/reducer.ts (strip durable seq/ts on approval/question requests, omit undefined model on active_runs, sync event-derived SessionSummary fields) and added golden replay-vs-snapshot tests for all 10 scenarios in apps/web/src/__tests__/reducer-and-streams.test.ts. Verified via bun test apps/web/src/__tests__/reducer-and-streams.test.ts (19 pass, 0 fail; 2386 expect calls).
- [x] Any client behavior the snapshots show to be unspecified is documented in docs/protocol.md or filed as a blocker of UNH-84
  Evidence: Documented snapshot-vs-replay equivalence, durable field stripping on attention sets, active_runs/plan/options rules, bounded snapshot events + live resume frames, event-derived vs server-owned SessionSummary fields (status precedence, unread_count visible-content rule), and shared client fixtures in docs/protocol.md (§3, §5). No UNH-84 blockers remain.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci exited 0 on rebased commit a9b9103 (betterleaks 0 leaks, biome, shellcheck, prettier, tsc across all workspaces, task check:contract 35 schemas + 2 vectors + 10 golden streams & snapshots, check:web-bundle 149.99 KB gzip, bl check, 247 web + 28 reference-server + 21 bridge + protocol + live-voice + worktree + example tests, 75/75 E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added vector drift tests, golden snapshot schema validation, and 10 golden replay-vs-snapshot equivalence tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (§3 Client State Equivalence & Shared Fixtures, §5 shared hash vectors).
