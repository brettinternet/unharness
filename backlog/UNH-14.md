---
id: UNH-14
title: Cut over from Telegram after a two-week dual run and declare usp/1
status: todo
priority: medium
labels: [protocol, ops]
milestone: m4-cutover
blocked_by: [UNH-20, UNH-8, UNH-9, UNH-10, UNH-11, UNH-12, UNH-23]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T23:19:36Z
---

Parity and cutover gate. With reply, approvals, and push in place, verify the parity checklist in `docs/agent-integration.md` §4 on a desktop and an iPhone, then run Unharness and Telegram side by side. Both channels deliver every proactive event, so missed pushes are counted against Telegram's deliveries. Cut over when two consecutive weeks pass without needing Telegram; anything that sends you back to it becomes a backlog item, and the two weeks restart once it is fixed. Question quick replies remain optional until `ask_user` is added in the personal agent repo.

## Acceptance criteria

- [ ] Parity checklist passes on desktop + iOS PWA: pairing and revocation, streaming + `message.partial` mid-answer reconnect, mid-run steer and stop, deep worker in the dock, content-bound approval (direct-host and retry-grant) + cross-device dismissal, drafts and artifacts, voice STT and attachments, read-cursor escalation ack, and push wake to the target
- [ ] Over a two-week dual run, every proactive event Telegram delivered also arrived as an Unharness notification; misses are counted and explained
- [ ] Two consecutive weeks pass without needing Telegram, each gap that forced a return is filed and closed, and Telegram polling is disabled
- [ ] `usp/1` is declared: the protocol string and base path move to `usp/1` and `/usp/v1`, the Status section of `docs/protocol.md` is updated, and `docs/agent-integration.md` reflects refinements from the live cutover

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
