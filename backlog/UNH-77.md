---
id: UNH-77
title: Add session lifecycle and a New Session flow (create with options, rename, archive)
status: todo
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
blocked_by: [UNH-15]
related: [UNH-78, UNH-79, UNH-81]
rank: "5"
created: 2026-12-17T19:47:44Z
updated: 2026-12-17T20:41:26Z
---

`create_session` is in the contract, but `apps/web` has no way to create a session, and USP has no rename or archive at all. Both the personal agent's multi-session work (`../agent` BL-14) and the bridge's daemon mode (UNH-81) need them. Build the lifecycle once, generically, against the contract settled in UNH-15, and prove it on the reference server before either backend adopts it.

### Server Side

- Implement the UNH-15 lifecycle contract in `packages/reference-server`: creation with backend-declared options, rename, archive and restore, session metadata (agent identity, context entries), and per-session capability and command overrides.
- Add a deterministic `multi-agent` scenario: several sessions from two agents with different capabilities (one cannot steer), different commands, and distinct working contexts. It becomes the fixture for UNH-78, UNH-79, and the bridge's client tests.
- Add conformance checks that run only when the capabilities are advertised: scope enforcement, idempotent create, validation of creation options, `session.updated` on rename and archive, and what an archived session does to streams, attention, and unread counts.

### Client

- **New Session** appears in the drawer/sidebar header and in `Cmd+K` only when the backend can create sessions. The creation sheet renders only the fields the backend declares. A backend that needs none creates the session at once and focuses the composer; there is no empty form.
- **Rename** in place from the session row (context menu on desktop, long-press on touch) and **Archive** from the same menu with an Undo notice. Archived sessions leave the list and stay reachable through a folded group at its end and through `Cmd+K`.
- **Per-session capabilities and commands:** the composer, dock, and `/` palette read the session's overrides first, so Steer disappears for a session that cannot steer and commands match the session in view.
- **Metadata in the list:** a session row shows its agent and context only when the sessions in the list differ in them, so a single-assistant backend looks exactly as it does today.
- Everything syncs live across devices through `session.updated`, survives reload, and works with deep links and client-local pins. Creation is disabled while the backend is unreachable.
- Follow `docs/design.md`: no helper text, 44 pt targets, focus restored to the trigger, and a keyboard path for every action. Update `docs/design.md` §2 and §11 in the same change.

When this lands, promote `../agent` BL-14 to `todo` (`bl -C ../agent set BL-14 status=todo`).

## Acceptance criteria

- [ ] packages/reference-server implements creation with backend-declared options, rename, archive and restore, session metadata, and per-session capability and command overrides per the UNH-15 contract, with a deterministic `multi-agent` scenario and conformance checks that run only when the capabilities are advertised
- [ ] The client offers New Session from the drawer/sidebar and Cmd+K rendering only backend-declared fields (none means immediate creation), plus in-place rename and archive with Undo and a folded archived group, all live across devices and absent when the backend lacks the capability
- [ ] Composer, dock, and command palette honor per-session capabilities and commands, and session rows show agent and context metadata only when the listed sessions differ
- [ ] E2E covers create, send, rename, archive, and restore on desktop and mobile viewports, keyboard-only operation, and a backend without the capabilities; docs/design.md §2 and §11 are updated; initial JS stays under 150 KB gzipped

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Capabilities.create_session (boolean | CreateSessionCapability with agents, contexts, allow_title, allow_initial_message, options), rename_session, archive_session, POST /sessions (agent_id, context_id, initial_message, options), PATCH /sessions/:id, POST /sessions/:id/archive (rejects default session with 409, withdraws pending attention, stops active runs), POST /sessions/:id/restore, and SessionSummary metadata/overrides (agent, context[], archived/archived_at, capabilities, commands[]) per docs/protocol.md §2.2 and §4.1.
