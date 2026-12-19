---
id: UNH-98
title: "Export language-neutral client fixtures: hash vectors and an expected snapshot for every golden stream"
status: todo
type: feature
priority: medium
labels: [protocol, conformance]
milestone: m8-public-release
related: [UNH-84, UNH-70, UNH-93]
created: 2026-12-19T21:45:30Z
updated: 2026-12-19T21:45:32Z
---

Design reference: `docs/roadmap-2027.md` §1.1 and `docs/architecture.md` §7.

A second client in any language shares the contract's artifacts and none of its code. Two of those artifacts exist only inside TypeScript today:

- **Hash vectors.** The `action_hash` and JCS vectors are inline in `packages/protocol/src/__tests__/action-hash.test.ts`. Move them to `packages/protocol/vectors/*.json` and have the TypeScript test read the same files a Swift test will.
- **Expected outcomes for golden streams.** `packages/protocol/golden/*.jsonl` are inputs only, and the reducer that gives them meaning lives in `apps/web/src/state`. For each scenario, have the reference server also emit the `session.snapshot` a backend would send as of the stream's last event (`golden/<scenario>.snapshot.json`). No new state shape is invented: the contract already promises that a snapshot at `last_seq` equals the replay up to it.
- **The client check.** Replaying the stream from empty and applying the snapshot alone leave a client in the same state, and its pending approvals, open questions, active runs, plan, and session fields equal the snapshot's. `apps/web` runs this against its own reducer, which makes the web client the first one held to it.
- `task check:contract` fails when the vectors or snapshots drift from their generator.

Do this before the freeze (UNH-84) if possible. Writing the expected snapshots is the cheapest test of whether `docs/protocol.md` specifies client behavior or `apps/web` does, and anything it turns up is cheaper to settle while the contract can still change. It blocks UNH-93, and UNH-70 publishes the fixtures.

## Acceptance criteria

- [ ] packages/protocol/vectors/ holds the action_hash and JCS vectors as JSON, and the TypeScript tests read them from there
- [ ] The reference server emits golden/<scenario>.snapshot.json for every golden stream as a schema-valid session.snapshot, and task check:contract fails on drift
- [ ] apps/web replays every golden stream through its reducer and reaches the same state as applying the snapshot alone, with pending approvals, open questions, active runs, plan, and session fields equal to the snapshot's
- [ ] Any client behavior the snapshots show to be unspecified is documented in docs/protocol.md or filed before UNH-84

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
