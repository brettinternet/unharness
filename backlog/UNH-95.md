---
id: UNH-95
title: Render plan approvals and provenance warnings, and document both conventions in usp/1
status: done
type: feature
priority: medium
labels: [web, security, ux]
milestone: m7-general-client
created: 2026-12-19T20:23:34Z
updated: 2026-12-19T22:53:15Z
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

- [x] docs/protocol.md documents the propose_plan convention and the optional provenance field, the generated schema is in sync, and the reference server has a plan scenario and an untrusted-provenance scenario with golden streams
  Evidence: task check:contract (35 USP schema files verified) + bun run --cwd packages/reference-server check:golden (10 scenarios including plan-approval.jsonl and untrusted-provenance.jsonl) + docs/protocol.md §5 updated.
- [x] ApprovalCard renders propose_plan steps from args as an ordered list with every step's arguments expanded by default and recomputes the existing action hash over the full args, disabling approval on mismatch
  Evidence: bun test apps/web (237 pass) + bun test e2e/plan-approvals-and-provenance.test.ts (4 pass on desktop & mobile: ordered propose_plan steps expanded by default, full args action_hash verification, hash-mismatch & malformed-plan lockout).
- [x] An approval with untrusted provenance shows a non-dismissible banner naming its sources and requires high-risk hold-to-approve confirmation
  Evidence: bun test packages/protocol (97 pass) + bun test apps/web (237 pass) + bun test e2e/plan-approvals-and-provenance.test.ts (4 pass: non-dismissible role=alert provenance banner naming sources, hold-to-approve enforced for untrusted provenance on both risk=high and risk=normal, excluded from batch approve).
- [x] Playwright tests in e2e/ cover plan approval, hash-mismatch lockout, and the provenance banner on desktop and mobile
  Evidence: bun test e2e/plan-approvals-and-provenance.test.ts (4 pass, 0 fail across desktop 1024x800 and mobile 390x844 viewports covering plan approval, hash-mismatch & malformed lockout, and provenance banner + hold-to-approve).
- [x] task check:web-bundle stays under 150 KB gzipped initial JS with strict CSP intact
  Evidence: task check:web-bundle passed: Initial JS bundle 149.61 KB gzip (153205 B / budget 153600 B) with strict CSP verified.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 8f0648e (security, scripts, format, typecheck, contract, web-bundle, backlog, all package/unit tests, and 75 E2E tests across 25 files).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified git diff: zero tests deleted, skipped, or weakened; added unit tests in protocol & web and 4 Playwright E2E tests in e2e/plan-approvals-and-provenance.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (event table and §5 Content-Bound Approvals) and docs/design.md (§6 Approval Cards) in the same commit.
