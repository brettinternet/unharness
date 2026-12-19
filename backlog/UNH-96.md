---
id: UNH-96
title: Add a portable handoff artifact and a client-driven Continue in… action
status: todo
type: feature
priority: medium
labels: [protocol, bridge, web]
milestone: m7-general-client
related: [UNH-92]
created: 2026-12-19T20:59:47Z
updated: 2026-12-19T21:11:08Z
---

Design reference: `docs/roadmap-2027.md` §2.2 and §4.

Let a thread move between backends (personal assistant to Pi, Claude Code to Pi) in one tap. The client is the only party that can reach both backends, so the client carries the handoff.

- Artifact kind `handoff`, MIME `application/vnd.unharness.handoff+json`: `version`, source backend and session, `title`, `goal`, `summary`, `constraints`, `files`, transcript `anchors`, optional `git`, and `open_questions`.
- `POST /usp/v1/sessions` accepts an optional `handoff` payload when `capabilities.create_session.handoff` is advertised, and the receiving backend turns it into its first context. `packages/bridge` implements this for the ACP, Pi RPC, and `exec` adapters with a deterministic seed prompt.
- `apps/web` renders a handoff card with a **Continue in…** action listing the backends and adapters that advertise the capability. A handoff is content the user is moving on purpose: the card shows the full payload before it is sent.
- Additive and capability-gated, so it does not block the freeze (UNH-84). `../agent` BL-80 is the personal agent's side.

## Acceptance criteria

- [ ] packages/protocol defines the handoff artifact payload and the capability-gated handoff field on session creation, with generated schema in sync and a reference-server scenario
- [ ] packages/bridge seeds ACP, Pi RPC, and exec sessions from a handoff payload deterministically, with tests
- [ ] apps/web renders a handoff card showing the full payload and a Continue in… action that creates the seeded session on the chosen backend
- [ ] Playwright tests cover handing off between two reference backends, and task ci passes

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
