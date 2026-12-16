---
id: UNH-15
title: Design and build optional ACP and Herdr coding-agent bridge
status: draft
priority: low
labels: [bridge]
milestone: m5-expansion
blocked_by: [UNH-14, UNH-6]
related: [UNH-65, UNH-66, UNH-69]
created: 2026-12-14T21:36:42Z
updated: 2026-12-16T22:35:40Z
---

Build an optional standalone CLI and daemon adapter (`packages/bridge`: `unharness-bridge pi|claude|codex` or a Herdr daemon) that exposes coding-agent sessions over the same USP contract using the ACP mapping in `docs/protocol.md` §10 (stable ACP v1; adopt v2 when ratified). The bridge serves as the home backend for people without a personal assistant, and joins a personal assistant as a secondary backend once the client supports those. Where supported by the underlying agent, emit structured tool outcome summaries (diff line deltas, exit codes, match counts) and provider rate-limit wait deadlines so ActivityLine outcome chips (UNH-65), multi-session Priority/Peek views (UNH-66), and rate-limit wait states (UNH-69) work through standard USP fields with zero bridge-specific client code.

## Acceptance criteria

- [ ] Adapter speaks ACP v1 (or the Herdr session seam), follows the protocol.md ACP mapping, and passes USP conformance tests
- [ ] Bridge sessions appear in the client through the standard contract, with zero bridge-specific client code
- [ ] Optional daemon mode advertises `capabilities.create_session: true` to spawn scoped sessions from the UI
- [ ] Bridge can serve the PWA as a home backend, print a pairing QR, and send doorbells when an agent needs an answer or approval

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
