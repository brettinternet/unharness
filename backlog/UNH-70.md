---
id: UNH-70
title: Publish the Unharness packages for external consumers
status: todo
priority: medium
labels: [packaging, protocol]
milestone: m8-public-release
blocked_by: [UNH-84]
related: [UNH-74, UNH-81]
rank: k
created: 2026-12-16T22:56:41Z
updated: 2026-12-17T19:47:47Z
---

Publish the packages external consumers need once `usp/1` is frozen (UNH-84), so downstream agents (such as `../agent`, BL-44) depend on them through `package.json` instead of sibling repo path aliases and BuildKit contexts:

- `@unharness/protocol`: schemas, client SDK, server helpers, and the conformance runner;
- `@unharness/live-voice`: the Live Voice controller and provider adapters (UNH-74);
- the bridge CLI from `packages/bridge` (UNH-81).

Version them together from the contract version, publish from a release workflow with provenance, and keep workspace development unchanged.

This closes the public-release gate (`docs/architecture.md` §8, stage 8): the personal agent builds from the published packages alone and passes conformance.

## Acceptance criteria

- [ ] Each package (`@unharness/protocol`, `@unharness/live-voice`, and the bridge CLI) is publish-ready (versioned, private removed, clean exports/files/types) and verified via dry-run pack/install in a standalone consumer
- [ ] Release workflow publishes every package with provenance/tag versioning without breaking workspace development
- [ ] README.md documents installing and consuming each package from outside the monorepo

- [ ] `../agent` BL-44 is done: the agent builds, tests, and passes USP conformance with no sibling checkout

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
