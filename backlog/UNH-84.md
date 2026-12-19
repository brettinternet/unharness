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
  - UNH-90
  - "github.com%2Fbrettinternet%2Fagent/tasks:BL-65"
  - github.com%2Fbrettinternet%2Fagent/tasks:BL-71
related: [UNH-85, UNH-91, UNH-92, UNH-95]
rank: j
created: 2026-12-17T19:47:46Z
updated: 2026-12-19T20:35:46Z
---

`usp/1` is pre-release: it changes in place, with no version bump or compatibility shims, while development is single-user (`AGENTS.md`, `docs/protocol.md` Status). The first public release ends that. From the freeze on, every change within `usp/1` is additive and capability-gated, and third parties can build on the contract. Do this only after the Live Voice and general-client gates close, because both stages change the contract.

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

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
