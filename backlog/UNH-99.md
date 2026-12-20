---
id: UNH-99
title: "Gate: declare the client set ready to publicize"
status: todo
priority: medium
labels: [ops, clients, needs-human]
milestone: m8-public-release
blocked_by: [UNH-76, UNH-83, UNH-97, UNH-98, UNH-100, UNH-101, UNH-102, UNH-103]
related: [UNH-93, UNH-94, UNH-16, UNH-84]
created: 2026-12-19T22:12:47Z
updated: 2026-12-20T18:27:59Z
---

Client-readiness gate (`docs/architecture.md` §8, stage 8). The first public release waits for clients worth publicizing, not for a date. A second client built while `usp/1` can still change is also the contract's best test, so this gate sits before the freeze (UNH-84).

The release set is the operator's call. The web PWA and the coding-agent bridge are in it once their gates close (UNH-76, UNH-83). A native client joins when the Live Voice gate or the call guide spike (UNH-97) records a decision to build one (UNH-93, then UNH-94 or UNH-16). Add each chosen client's item as a blocker here when that decision is recorded.

This needs the person who will publicize the release. An agent working this item prepares the checklist and the evidence, then prompts the user for the decision.

## Acceptance criteria

- [ ] The release client set is recorded on this item, and every chosen client's item is done or was added here as a blocker and has since closed
- [ ] Every client in the set passes the shared client checks (UNH-98) against the current contract
- [ ] Each client in the set has been used daily for two weeks without falling back to another client for something it should have handled, and anything that forced a fallback is fixed or filed
- [ ] The operator records the decision to publicize, and priorities are re-ranked for the public-release stage per AGENTS.md

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
