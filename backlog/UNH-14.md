---
id: UNH-14
title: Validate personal durable agent USP v1 channel integration and Telegram cutover
status: todo
priority: high
labels: [protocol, ops]
milestone: m3-agent
blocked_by: [UNH-13]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:01:29Z
---

Validate the USP v1 conformance suite and real daily-driver PWA flows against a refactored durable personal agent channel (`src/channels/unharness.ts` mapping `pi-durable` streaming, `when_busy: steer`, `PolicyGate` SHA-256 approvals, deep workers, unsolicited Watch/Schedule wakes, `mlx_whisper` STT, and Tell emergency auto-cancel).

## Acceptance criteria

- [ ] Personal durable agent's `/v1` channel passes 100% of `packages/protocol` conformance checks
- [ ] End-to-end daily smoke checklist passes on desktop + iOS PWA: pairing, streaming, mid-run steer, deep worker pill, content-bound approval + cross-device dismissal, question quick reply, read-cursor escalation ack, voice STT, and VAPID wake
- [ ] `docs/agent-integration.md` reflects any refinements discovered during live cutover

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
