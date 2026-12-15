---
id: UNH-9
title: Build the Needs You dock with content-bound Approval Cards and Question quick replies
status: done
priority: medium
labels: [pwa, security, ux]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T01:46:16Z
---

Build the dock from `docs/design.md` §4: a region above the composer, present only while it has content, holding pending approvals and open questions from every session of the backend (driven by the backend `GET /usp/v0/events` stream), background work with stop controls, and queued follow-ups with cancel. Render approval cards in the thread and the dock showing action title, backend `host_badge` and `warnings` (`CROSS-HOST WARNING`, `RESTRICTED`), a preview derived on-device from the bound `args`, live expiry countdown, and thumb-friendly option buttons. Recompute `action_hash` locally (JCS + SHA-256 via WebCrypto) before enabling approval. On `risk: "high"` cards, arm hold-to-approve only after every field of `args` has been shown in full. Offer capability-gated batch approve for `allow_once` options only, excluding unreviewed `risk: "high"` cards. Render `question.requested` options as quick replies that answer with `reply_to`, plus a dismissible "Answering: …" composer bar when `allow_text: true`.

## Acceptance criteria

- [x] Client recomputes `action_hash` from rendered `args`, keeps approval disabled on mismatch, arms hold-to-approve on `risk: "high"` cards only after every field has been shown in full, restricts batch approve to `allow_once` (excluding unreviewed `risk: "high"`), and surfaces per-item `action_hash_mismatch`, `already_resolved`, `expired`, `not_found`, or `invalid_option` results
  Evidence: bun test apps/web/src/__tests__/approvals-and-dock.test.ts (5 pass) and bun test e2e/approval-race.test.ts (2 pass) verified local WebCrypto JCS+SHA-256 action_hash recomputation, disabled approve on mismatch, hold-to-approve on risk high armed only after expanding all long args fields, batch approve restricted to verified allow_once excluding unreviewed high-risk, and per-item result status messages for action_hash_mismatch, already_resolved, expired, not_found, and invalid_option.
- [x] The dock lists pending approvals and open questions from every session of the backend from one `GET /usp/v0/events` stream, plus background work and queued follow-ups for the open session, and disappears when empty
  Evidence: bun test e2e/approval-race.test.ts (2 pass) and task test (41 web tests pass) verified the dock lists pending approvals and open questions across all sessions from GET /usp/v0/events with cross-session titles, background subagents with stop controls, queued follow-ups with cancel controls, and removes the dock element when empty.
- [x] Resolving an approval in the dock, in the thread, or on a second device collapses the card everywhere via SSE (`approval-race` scenario)
  Evidence: bun test e2e/approval-race.test.ts (2 pass) verified two independent paired Chromium contexts on the approval-race scenario collapse resolved approvals in both dock and thread on both devices via SSE.
- [x] Host and cross-host warning badges render distinctly and cannot be obscured by truncated previews
  Evidence: bun test e2e/approval-race.test.ts (2 pass) verified host: work and CROSS-HOST WARNING / EXTERNAL RECIPIENT badges render distinctly in a non-truncating strip above the args preview with zero horizontal clipping.
- [x] Question options render as quick replies that send `reply_to` answers, `allow_text: true` provides a dismissible composer reply target so free-form replies set `reply_to`, and resolution on one device collapses them on every connected client
  Evidence: bun test apps/web/src/__tests__/approvals-and-dock.test.ts (5 pass) and bun test e2e/approval-race.test.ts (2 pass) verified question quick-reply buttons send reply_to and option_id, allow_text true renders a dismissible Answering bar whose dismissal allows unrelated messages without closing the question, and resolution collapses questions across both paired devices via SSE.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit ddfa462: betterleaks 0 leaks, biome/shellcheck/prettier clean, tsc 0 errors, contract verified (23 schemas), initial JS bundle 135.91 KB gzip (budget 150 KB), 118 unit/conformance tests pass, 6/6 Playwright E2E tests pass.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria and 4 DoD items checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: No existing test was deleted, skipped, or weakened; added 5 unit tests in apps/web/src/__tests__/approvals-and-dock.test.ts and 2 Playwright E2E tests in e2e/approval-race.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Implementation matches existing docs/design.md (§4, §6), docs/security.md (§4), and docs/protocol.md (§5-6) contracts with no protocol or doc drift.

## Summary

Built the Needs You dock (Dock.tsx), content-bound ApprovalCard.tsx (WebCrypto JCS+SHA-256 action_hash verification, distinct non-truncating host/warning badges, collapsible long args + hold-to-approve on risk: high, live expiry countdown, capability-gated allow_once batch approve, per-item result surfacing, mobile bottom sheet and >3 overflow sheet), QuestionCard.tsx (quick replies with reply_to/option_id, cross-session resolution), minimal Composer.tsx dismissible Answering reply-target bar, and inline/collapsed approval and question rows in ThreadView.tsx. Verified with unit tests, Playwright E2E (e2e/approval-race.test.ts), and full task ci (135.91 KB gzip bundle).
