---
id: UNH-70
title: Publish the Unharness packages for external consumers
status: todo
priority: medium
labels: [packaging, protocol]
milestone: m8-public-release
blocked_by: [UNH-84, UNH-98]
related: [UNH-74, UNH-81, UNH-87]
rank: k
created: 2026-12-16T22:56:41Z
updated: 2026-12-19T21:45:33Z
---

Publish the packages external consumers need once `usp/1` is frozen (UNH-84), so downstream agents (such as `../agent`, BL-44) depend on them through `package.json` instead of sibling repo path aliases and BuildKit contexts:

- `@unharness/protocol`: schemas, client SDK, server helpers, the conformance runner, and the client fixtures from UNH-98 (hash vectors, golden streams, and expected snapshots), so a client outside this repository can run the same checks;
- `@unharness/live-voice`: the Live Voice controller and provider adapters (UNH-74, UNH-87);
- `@unharness/web`: the prebuilt `apps/web/dist` static PWA bundle (plus a tiny path helper for `createStaticBundleHandler`), so JS/TS backends—including `../agent` (BL-44) and `packages/bridge` in home-backend mode—serve the PWA with zero sibling checkout;
- the bridge CLI from `packages/bridge` (UNH-81), depending on `@unharness/protocol` and `@unharness/web`.

Also attach a versioned `unharness-web-dist.tar.gz` archive (with SHA-256 checksum) to each GitHub Release so non-JS backends (Go, Python, Rust, standalone Dockerfiles) can fetch the built PWA bundle without npm. Version all packages together from the contract version, publish from a release workflow with provenance, update `examples/homelab-agent/Dockerfile.agent`, and keep workspace development unchanged.

This closes the public-release gate (`docs/architecture.md` §8, stage 8): the personal agent builds from the published packages alone and passes conformance.

## Acceptance criteria

- [ ] Each package (`@unharness/protocol`, `@unharness/live-voice`, `@unharness/web` prebuilt PWA bundle, and the bridge CLI) is publish-ready (versioned, private removed, clean exports/files/types) and verified via dry-run pack/install in a standalone consumer
- [ ] Release workflow publishes every package with provenance/tag versioning and attaches a checksummed `unharness-web-dist.tar.gz` release asset without breaking workspace development
- [ ] README.md and examples/homelab-agent/Dockerfile.agent document installing and consuming each published package (including the PWA static bundle) from outside the monorepo

- [ ] `../agent` BL-44 is done: the agent drops both `unharness-protocol` and `unharness-web` sibling BuildKit contexts and builds, tests, and passes USP conformance with no sibling checkout

- [ ] The published @unharness/protocol package includes schemas/, golden/ (streams and expected snapshots), and vectors/, and a consumer outside the monorepo runs the client checks from them

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
