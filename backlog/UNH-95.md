---
id: UNH-95
title: Render plan approvals and provenance warnings, and document both conventions in usp/1
status: todo
type: feature
priority: medium
labels: [web, security, ux]
milestone: m7-general-client
created: 2026-12-19T20:23:34Z
updated: 2026-12-19T21:55:42Z
---

Design reference: `docs/roadmap-2027.md` §2.4 and §3.

Support multi-step plans and injection warnings in the approval card without a second hash rule.

Protocol (additive, no change to how an approval is bound):

- **A plan is an ordinary approval.** `tool_name` is `propose_plan` and `args` is `{ steps: [{ tool_name, args }] }`, so the existing `SHA-256(tool_name || 0x00 || JCS(args))` covers every step and the client verifies it exactly as it does today. `docs/protocol.md` documents the convention; nothing in the hash is new.
- **Provenance** is an optional field on the approval request: `{ integrity: "trusted" | "untrusted", confidentiality?: "public" | "private" | "restricted", sources?: string[] }`. It is display metadata outside the hash, like `warnings`.

Client (`apps/web/src/components/ApprovalCard.tsx`):

- When `tool_name` is `propose_plan`, render `args.steps` as an ordered list with **every step's tool badge and exact arguments expanded by default** (collapsible only after viewing, never collapsed before approval so the operator always sees every hashed argument). What is rendered is exactly what is hashed: a step's arguments are never replaced by a server summary.
- When `provenance.integrity` is `untrusted`, show a non-dismissible provenance banner naming the sources and enforce high-risk confirmation (hold-to-approve / deliberate review, never single-tap approve), matching the backend's `risk: "high"` escalation.
- A malformed plan or a mismatched hash disables approval as today.

The personal agent's side is `../agent` BL-71 (plans) and BL-67 (provenance).

## Acceptance criteria

- [ ] docs/protocol.md documents the propose_plan convention and the optional provenance field, the generated schema is in sync, and the reference server has a plan scenario and an untrusted-provenance scenario with golden streams
- [ ] ApprovalCard renders propose_plan steps from args as an ordered list with every step's arguments expanded by default and recomputes the existing action hash over the full args, disabling approval on mismatch
- [ ] An approval with untrusted provenance shows a non-dismissible banner naming its sources and requires high-risk hold-to-approve confirmation
- [ ] Playwright tests in e2e/ cover plan approval, hash-mismatch lockout, and the provenance banner on desktop and mobile
- [ ] task check:web-bundle stays under 150 KB gzipped initial JS with strict CSP intact

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
