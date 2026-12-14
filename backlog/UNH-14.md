---
id: UNH-14
title: Validate personal durable agent USP v1 channel integration and Telegram cutover
status: todo
priority: high
labels: [protocol, ops]
milestone: m3-agent
blocked_by: [UNH-13, UNH-17]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:42Z
---

Validate the full daily-driver desktop and iOS PWA flows and Telegram cutover against the personal durable agent channel built in `UNH-17`, covering pairing/revocation, streaming, mid-run steering, deep workers, direct-host and retry-grant `PolicyGate` approvals, read-cursor Tell/Pushover escalation ack, `mlx_whisper` voice STT, and VAPID push wakes (question quick replies remain optional until `ask_user` is added in the personal agent repo).

## Acceptance criteria

- [ ] Personal durable agent's `/v1` channel passes 100% of `packages/protocol` conformance checks
- [ ] End-to-end daily smoke checklist passes on desktop + iOS PWA: pairing and revocation, streaming + `message.partial` mid-answer reconnect, mid-run steer, deep worker pill, content-bound approval (direct-host and retry-grant) + cross-device dismissal, read-cursor escalation ack, voice STT, and VAPID wake
- [ ] `docs/agent-integration.md` reflects any refinements discovered during live cutover

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
