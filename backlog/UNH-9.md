---
id: UNH-9
title: Build the Needs You dock with content-bound Approval Cards and Question quick replies
status: todo
priority: medium
labels: [pwa, security, ux]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:50:12Z
---

Build the dock from `docs/design.md` §4: a region above the composer, present only while it has content, holding pending approvals and open questions from every session of the backend (driven by the backend `GET /usp/v0/events` stream), background work with stop controls, and queued follow-ups with cancel. Render approval cards in the thread and the dock showing action title, backend `host_badge` and `warnings` (`CROSS-HOST WARNING`, `RESTRICTED`), a preview derived on-device from the bound `args`, live expiry countdown, and thumb-friendly option buttons. Recompute `action_hash` locally (JCS + SHA-256 via WebCrypto) before enabling approval. On `risk: "high"` cards, arm hold-to-approve only after every field of `args` has been shown in full. Offer capability-gated batch approve for `allow_once` options only, excluding unreviewed `risk: "high"` cards. Render `question.requested` options as quick replies that answer with `reply_to`, plus a dismissible "Answering: …" composer bar when `allow_text: true`.

## Acceptance criteria

- [ ] Client recomputes `action_hash` from rendered `args`, keeps approval disabled on mismatch, arms hold-to-approve on `risk: "high"` cards only after every field has been shown in full, restricts batch approve to `allow_once` (excluding unreviewed `risk: "high"`), and surfaces per-item `action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, or `invalid_option` results
- [ ] The dock lists pending approvals and open questions from every session of the backend from one `GET /usp/v0/events` stream, plus background work and queued follow-ups for the open session, and disappears when empty
- [ ] Resolving an approval in the dock, in the thread, or on a second device collapses the card everywhere via SSE (`approval-race` scenario)
- [ ] Host and cross-host warning badges render distinctly and cannot be obscured by truncated previews
- [ ] Question options render as quick replies that send `reply_to` answers, `allow_text: true` provides a dismissible composer reply target so free-form replies set `reply_to`, and resolution on one device collapses them on every connected client

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
