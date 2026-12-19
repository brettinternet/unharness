---
id: UNH-95
title: Render atomic multi-action Plan Approval cards and untrusted-provenance warnings in apps/web
status: todo
type: feature
priority: medium
labels: [web, security, ux]
milestone: m7-general-client
blocked_by: [UNH-90]
created: 2026-12-19T20:23:34Z
updated: 2026-12-19T20:23:34Z
---

Design reference: `docs/roadmap-2027.md` §2.4 and §3.

Upgrade `apps/web/src/components/ApprovalCard.tsx` to support coordinated multi-action plans and indirect prompt-injection warnings without compromising content-bound approval security:

- When `approval.requested` carries `kind: "plan"` and `steps[]`, render a calm, collapsible ordered step list showing each step's tool badge, summary, and preview arguments.
- Recompute `SHA-256(tool_name || 0x00 || JCS(args))` client-side over the exact rendered plan payload and disable approval on any mismatch (same invariant as single-tool approvals).
- When `provenance.taint` is `untrusted_external` or `restricted_phi`, display a clear, non-dismissible provenance warning banner naming the untrusted sources so indirect prompt-injection attempts stand out immediately.
- Verify sandbox visual/CSV/screenshot proof artifacts render cleanly via existing `ArtifactViewer`, `DelimitedTableView`, and `MediaLightbox` components.

## Acceptance criteria

- [ ] ApprovalCard renders kind=plan approvals with collapsible ordered step previews and verifies the full-plan SHA-256 action_hash client-side (disabling approval on mismatch)
- [ ] Approvals carrying provenance.taint of untrusted_external or restricted_phi render a clear visual warning badge naming source provenance
- [ ] Playwright E2E tests in e2e/ verify plan approval verification, hash-mismatch lockout, and provenance warnings on desktop and mobile
- [ ] task check:web-bundle stays strictly under 150 KB gzipped initial JS with strict CSP intact

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
