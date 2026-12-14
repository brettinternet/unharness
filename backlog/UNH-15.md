---
id: UNH-15
title: Design and build optional ACP and Herdr coding-agent bridge
status: draft
priority: medium
labels: [bridge]
milestone: m4-expansion
blocked_by: [UNH-13]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:42Z
---

Build an optional standalone CLI and daemon adapter (`packages/bridge`: `unharness-bridge pi|claude|codex` or a Herdr daemon) that exposes coding-agent sessions over the same USP v1 contract using the ACP mapping in `docs/protocol.md` §10 (stable ACP v1; adopt v2 when ratified). Coding agents then appear alongside the personal assistant, or the bridge serves as the home backend for people without one.

## Acceptance criteria

- [ ] Adapter speaks ACP v1 (or the Herdr session seam), follows the protocol.md ACP mapping, and passes USP v1 conformance tests
- [ ] Supports adding the workstation bridge as a second backend in Unharness without modifying the client
- [ ] Optional daemon mode advertises `capabilities.create_session: true` to spawn scoped sessions from the UI

- [ ] Bridge can serve the PWA as a home backend, print a pairing QR, and send doorbells when an agent needs an answer or approval

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
