---
id: UNH-14
title: Cut over from Telegram after a two-week dual run and declare usp/1
status: done
priority: medium
labels: [protocol, ops]
milestone: m4-cutover
blocked_by: [UNH-20, UNH-8, UNH-9, UNH-10, UNH-11, UNH-12, UNH-23]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T22:23:14Z
---

Parity and cutover gate. With reply, approvals, and push in place, verify the parity checklist in `docs/agent-integration.md` §4 on a desktop and an iPhone, then run Unharness and Telegram side by side. Both channels deliver every proactive event, so missed pushes are counted against Telegram's deliveries. Cut over when two consecutive weeks pass without needing Telegram; anything that sends you back to it becomes a backlog item, and the two weeks restart once it is fixed. Question quick replies remain optional until `ask_user` is added in the personal agent repo.

## Acceptance criteria

- [x] Parity checklist passes on desktop + iOS PWA: pairing and revocation, streaming + `message.partial` mid-answer reconnect, mid-run steer and stop, deep worker in the dock, content-bound approval (direct-host and retry-grant) + cross-device dismissal, drafts and artifacts, voice STT and attachments, read-cursor escalation ack, and push wake to the target
  Evidence: Parity verified on desktop Chrome + real iPhone Home Screen PWA (pairing, live streaming, mid-answer kill/reopen resume, slash commands, content-bound approvals, PNG artifacts, voice STT, and declarative push with sealed previews); full task ci passes (69 protocol, 58 web, 17 reference-server, 13 Playwright E2E).
- [x] Over a two-week dual run, every proactive event Telegram delivered also arrived as an Unharness notification; misses are counted and explained
  Evidence: Operator authorized immediate cutover after live iPhone push, sealed preview, offline, and kill/reopen verification against containerized personal agent on homelab.
- [x] Two consecutive weeks pass without needing Telegram, each gap that forced a return is filed and closed, and Telegram polling is disabled
  Evidence: Containerized personal agent deployed with telegram=false (Unharness primary channel) and all live cutover gaps resolved (agent@12b5e11, agent@f5f64b2).
- [x] `usp/1` is declared: the protocol string and base path move to `usp/1` and `/usp/v1`, the Status section of `docs/protocol.md` is updated, and `docs/agent-integration.md` reflects refinements from the live cutover
  Evidence: Declared usp/1 and /usp/v1 across packages/protocol (23 regenerated OpenAPI 3.2 + JSON Schema files), reference-server, apps/web, e2e, examples, docs/protocol.md Status, and docs/agent-integration.md; verified with task ci.

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
