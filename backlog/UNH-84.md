---
id: UNH-84
title: Freeze usp/1 for the first public release
status: todo
priority: medium
labels: [protocol, ops]
milestone: m8-public-release
blocked_by:
  - UNH-76
  - UNH-83
  - UNH-98
  - UNH-99
  - UNH-109
  - UNH-110
related: [UNH-85, UNH-90, UNH-91, UNH-92, UNH-95, UNH-96, UNH-97]
rank: j
created: 2026-12-17T19:47:46Z
updated: 2026-12-31T19:44:49Z
---

`usp/1` is pre-release: it changes in place, with no version bump or compatibility shims, while development is single-user (`AGENTS.md`, `docs/protocol.md` Status). The first public release ends that. From the freeze on, every change within `usp/1` is additive and capability-gated, and third parties can build on the contract. Do this only after the Live Voice and general-client gates close, the shared client fixtures exist (UNH-98), and the client set is declared ready to publicize (UNH-99). Each of those can still change the contract, and the release waits for clients worth publicizing, not for a date.

### Before The Freeze

- Audit the whole contract for pre-release leftovers and make the last breaking changes in one pass, with `../agent` updated in step: fields and paths kept only for compatibility, naming inconsistencies across events and endpoints, anything a client must understand that is not gated by a capability, and defaults that only make sense for the personal agent.
- Add forward-compatibility checks to conformance: the client SDK tolerates unknown event types, fields, and enum values (such as future `scopes`, error `code`, artifact `kind`, or `status` values so post-freeze additive items like UNH-85 do not break frozen clients), and a server ignores unknown request fields.

### The Freeze

- `docs/protocol.md` Status declares `usp/1` stable and states the compatibility policy: additive changes only, anything a client must understand is capability-gated, and how a field is deprecated.
- Start a contract changelog and have the conformance runner report the contract version it verified.
- Replace the modify-in-place clause in `AGENTS.md` here and in `../agent` with the additive-only rule, and update the `README.md` description of the contract.

## Acceptance criteria

- [ ] A contract audit is recorded and its last breaking changes land in one pass with `../agent` updated in step and both repositories passing conformance
- [ ] Conformance gains forward-compatibility checks (the client SDK tolerates unknown event types, fields, and enum values; servers ignore unknown request fields) and reports the contract version it verified
- [ ] docs/protocol.md Status declares stable usp/1 with the additive-only compatibility and deprecation policy, a contract changelog exists, and AGENTS.md here and in `../agent` replace the modify-in-place clause with the additive-only rule

- [ ] The audit checks each planned additive feature (run traces, handoff, plan approvals, provenance, surface metadata) against the frozen schemas and records that none needs a breaking change

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Comments

### 2026-12-19T21:11:19Z pi

Removed UNH-90 and `../agent` BL-65 and BL-71 as blockers. Run traces (UNH-90), handoff (UNH-96), plan approvals and provenance (UNH-95), and surface metadata are additive and capability-gated, which is what the post-freeze policy already allows, so the freeze waits only on the two hardware gates. The audit checks each planned addition against the frozen schemas instead of waiting for it to ship.

### 2026-12-19T22:13:08Z pi

The release now waits for clients worth publicizing. Added UNH-98 (shared client fixtures) and UNH-99 (client-readiness gate) as blockers: the fixtures show whether the contract or `apps/web` specifies client behavior, and a second client built before the freeze is the contract's best test. The additive features (UNH-90, UNH-95, UNH-96) still do not block the freeze.
