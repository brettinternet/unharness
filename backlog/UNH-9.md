---
id: UNH-9
title: Build content-bound Approval Cards and Question quick replies with cross-device resolution
status: todo
priority: high
labels: [pwa, security, ux]
milestone: m2-pwa
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:41Z
---

Render inline and inbox approval cards showing action title, backend `host_badge` and `warnings` (`CROSS-HOST WARNING`, `RESTRICTED`), a preview derived on-device from the bound `args`, live expiry countdown, thumb-friendly option buttons (with hold-to-approve on `risk: "high"` cards to prevent accidental taps, and capability-gated batch approve selecting `allow_once` only while excluding unreviewed `risk: "high"` cards), and dismissal across all open devices on SSE `approval.resolved`. Recompute `action_hash` locally (JCS + SHA-256 via WebCrypto) before enabling approval. Render `question.requested` options as quick replies that answer with `reply_to`, plus a dismissible "Answering: …" composer bar when `allow_text: true`.

## Acceptance criteria

- [ ] Client recomputes `action_hash` from rendered `args`, keeps approval disabled on mismatch, requires hold-to-approve on `risk: "high"` cards, restricts batch approve to `allow_once` (excluding unreviewed `risk: "high"`), and surfaces per-item `action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, or `invalid_option` results
- [ ] Resolving an approval on one browser tab/device immediately updates and collapses the card on a second connected client via SSE
- [ ] Host and cross-host warning badges render distinctly and cannot be obscured by truncated previews

- [ ] Question options render as quick replies that send `reply_to` answers, `allow_text: true` provides a dismissible composer reply target so free-form replies set `reply_to`, and resolution on one device collapses them on every connected client

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
