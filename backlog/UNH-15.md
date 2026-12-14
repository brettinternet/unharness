---
id: UNH-15
title: Design and build optional ACP v2 and Herdr coding-agent bridge
status: draft
priority: low
labels: [bridge]
milestone: m4-expansion
blocked_by: [UNH-14]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Build an optional standalone CLI and daemon adapter (`packages/bridge`: `unharness-bridge pi|claude|codex` or Herdr/ACP v2 daemon) that exposes remote coding-agent sessions over the exact same USP v1 `/v1/sessions` contract so coding agents appear alongside the personal assistant in Unharness's multi-backend sidebar.

## Acceptance criteria

- [ ] Adapter speaks ACP v2 (or Herdr session seam) and passes USP v1 conformance tests
- [ ] Supports adding the workstation bridge as a second backend in Unharness without modifying the client
- [ ] Optional daemon mode advertises `capabilities.create_session: true` to spawn scoped sessions from the UI

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
