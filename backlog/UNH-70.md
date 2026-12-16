---
id: UNH-70
title: Publish @unharness/protocol package for external consumers
status: draft
priority: low
labels: [packaging, protocol]
created: 2026-12-16T22:56:41Z
updated: 2026-12-16T22:56:52Z
---

Prepare and publish packages/protocol (@unharness/protocol) to npm or GitHub Packages once usp/1 is ready for external consumers so downstream agents (such as brettinternet/agent) can depend on it via package.json instead of sibling repo path aliases and BuildKit contexts.

## Acceptance criteria

- [ ] packages/protocol/package.json is publish-ready (versioned, private removed, clean exports/files/types) and verified via dry-run pack/install in a standalone consumer
- [ ] Release workflow publishes @unharness/protocol with provenance/tag versioning without breaking workspace development
- [ ] README.md documents installing and consuming @unharness/protocol from outside the monorepo

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
