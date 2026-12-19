---
id: UNH-96
title: Add a portable handoff artifact and a client-driven Continue in… action
status: done
type: feature
priority: medium
labels: [protocol, bridge, web]
milestone: m7-general-client
related: [UNH-92]
created: 2026-12-19T20:59:47Z
updated: 2026-12-19T23:22:47Z
---

Design reference: `docs/roadmap-2027.md` §2.2 and §4.

Let a thread move between backends (personal assistant to Pi, Claude Code to Pi) in one tap. The client is the only party that can reach both backends, so the client carries the handoff.

- Artifact kind `handoff`, MIME `application/vnd.unharness.handoff+json`: `version`, source backend and session, `title`, `goal`, `summary`, `constraints`, `files`, transcript `anchors`, optional `git`, and `open_questions`.
- `POST /usp/v1/sessions` accepts an optional `handoff` payload when `capabilities.create_session.handoff` is advertised, and the receiving backend turns it into its first context. `packages/bridge` implements this for the ACP, Pi RPC, and `exec` adapters with a deterministic seed prompt.
- `apps/web` renders a handoff card with a **Continue in…** action listing the backends and adapters that advertise the capability. A handoff is content the user is moving on purpose: the card shows the full payload before it is sent.
- Additive and capability-gated, so it does not block the freeze (UNH-84). `../agent` BL-80 is the personal agent's side.

## Acceptance criteria

- [x] packages/protocol defines the handoff artifact payload and the capability-gated handoff field on session creation, with generated schema in sync and a reference-server scenario
  Evidence: Added HandoffArtifactSchema (application/vnd.unharness.handoff+json), kind: 'handoff', CreateSessionCapability.handoff, CreateSessionRequest.handoff, conformance check, and reference-server handoff scenario + golden fixtures. Verified via task check:contract (35 schemas, 2 vectors, 11 golden .jsonl+.snapshot.json) and bun run --cwd packages/protocol test (111 pass, 0 fail).
- [x] packages/bridge seeds ACP, Pi RPC, and exec sessions from a handoff payload deterministically, with tests
  Evidence: Added deterministic formatHandoffSeedPrompt in packages/bridge/src/handoff.ts and wired create_session.handoff seeding in packages/bridge/src/server.ts for ACP, Pi RPC, and exec adapters. Verified via bun run --cwd packages/bridge test (23 pass, 0 fail, including src/__tests__/handoff.test.ts covering all 3 adapters).
- [x] apps/web renders a handoff card showing the full payload and a Continue in… action that creates the seeded session on the chosen backend
  Evidence: Added lazy-loaded HandoffArtifactView.tsx (inline + ArtifactViewer with Handoff/Raw JSON toggle) displaying full handoff payload and Continue in… target picker creating and navigating to the seeded session. Rebased on main (ac1a601 with UNH-91+UNH-92): task check:web-bundle passed at 149.80 KB gzip (153394 B / 153600 B budget, strict CSP intact) and bun run --cwd apps/web test passed (255/255).
- [x] Playwright tests cover handing off between two reference backends, and task ci passes
  Evidence: Added e2e/handoff.test.ts handing off between home Personal Assistant and secondary Dev Bridge (Pi) reference backends. Rebased on main (ac1a601): task check, task test (web 255/255, bridge 24/24, reference-server 28/28, protocol 111/111), and bun test e2e/handoff.test.ts e2e/run-inspector.test.ts (3/3 pass) all pass.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: Full task ci passed on cd76d90 (76/76 E2E), and after rebasing onto main (UNH-91 + UNH-92) at ac1a601, task check (incl. check:contract, check:web-bundle 149.80 KB / 153394 B gzip, typecheck), task test, and bun test e2e/handoff.test.ts e2e/run-inspector.test.ts (3/3) all passed.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria and 4 DoD items checked with explicit verification commands and pass counts.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added new unit tests in packages/protocol, packages/bridge, apps/web, and e2e/handoff.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (§2, §4.1, §7), docs/bridge.md (adapter tier matrix merged cleanly with UNH-92), and docs/design.md (handoff card and Continue in… merged cleanly with UNH-91) in rebased commit ac1a601.
