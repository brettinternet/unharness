---
id: UNH-9
title: Build content-bound Approval Cards and Question quick replies with cross-device resolution
status: todo
priority: high
labels: [pwa, security, ux]
milestone: m2-pwa
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:01:28Z
---

Render inline and inbox approval cards showing action title, backend `host_badge` and `warnings` (`CROSS-HOST WARNING`, `RESTRICTED`), a preview derived on-device from the bound `args`, live expiry countdown, thumb-friendly option buttons (plus capability-gated batch approve), and dismissal across all open devices on SSE `approval.resolved`. Recompute `action_hash` locally (JCS + SHA-256 via WebCrypto) before enabling approval. Render `question.requested` options as quick replies that answer with `reply_to`.

## Acceptance criteria

- [ ] Client recomputes `action_hash` from rendered `args`, keeps approval disabled on mismatch, and shows clear per-item `action_hash_mismatch`, `already_resolved`, or `expired` results
- [ ] Resolving an approval on one browser tab/device immediately updates and collapses the card on a second connected client via SSE
- [ ] Host and cross-host warning badges render distinctly and cannot be obscured by truncated previews

- [ ] Question options render as quick replies that send `reply_to` answers, and resolution on one device collapses them on every connected client

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
