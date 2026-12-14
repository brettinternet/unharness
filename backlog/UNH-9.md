---
id: UNH-9
title: Build cryptographically bound Approval Cards with cross-device race resolution
status: todo
priority: high
labels: [pwa, security, ux]
milestone: m2-pwa
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Render inline and inbox approval cards showing action title, backend `host_badge` and `warnings` (`CROSS-HOST WARNING`, `RESTRICTED`), exact bound argument preview, live expiry countdown, thumb-friendly `[Approve]` / `[Deny]` controls (plus capability-gated batch approve), echoing `action_hash` on resolve and dismissing immediately across all open devices on SSE `approval.resolved`.

## Acceptance criteria

- [ ] Approval submit echoes server `action_hash` and surfaces clear error state on `409` mismatch/already-resolved or `410` expired
- [ ] Resolving an approval on one browser tab/device immediately updates and collapses the card on a second connected client via SSE
- [ ] Host and cross-host warning badges render distinctly and cannot be obscured by truncated previews

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
