---
id: UNH-78
title: Add backend-declared session options with a compact picker
status: done
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
blocked_by: [UNH-15, UNH-77]
rank: "8"
created: 2026-12-17T19:47:44Z
updated: 2026-12-17T22:37:17Z
---

Changing the model or reasoning effort today means typing a command such as `/think high` and remembering its arguments. Coding agents expose the same choices as structured options (ACP session config options: model, mode, thought level, speed). Give every backend one generic, compact control for them, built against the contract settled in UNH-15.

### Server Side

- Implement session options in `packages/reference-server` on the `multi-agent` scenario from UNH-77: `select` and `boolean` options with category hints, current values, a set call that returns the full list, dependent options (changing the model changes the available effort levels), and a server-initiated change mid-run (a model fallback).
- Add conformance checks, run only when options are advertised: unknown option, invalid value, scope enforcement, the full-list response, and the live update on every connected device.

### Client

- One quiet options control in the composer card shows the current values a user would care about (for example model and effort) and opens a popover on desktop or a bottom sheet on a phone. Options group by category hint in the backend's order; a `boolean` renders as a switch.
- The same list is reachable from the `+` menu on mobile and from `Cmd+K` (searchable by option and value).
- Changes apply optimistically and roll back with a notice on failure. A change made by the backend or another device updates in place with a quiet notice, never a modal.
- Options can be set while a run is active when the backend allows it, and in the New Session sheet from UNH-77 when the backend declares them at creation.
- A backend or session that declares no options renders no control at all. The picker is lazy-loaded so the initial JS budget holds.
- Follow `docs/design.md` (no helper text; a keyboard path for everything) and update §5 and §11 in the same change.

When this lands, promote `../agent` BL-55 to `todo` (`bl -C ../agent set BL-55 status=todo`).

## Acceptance criteria

- [x] packages/reference-server declares select and boolean session options with category hints, applies a set call that returns the full list including dependent changes, and emits a server-initiated change; conformance covers unknown options, invalid values, scope enforcement, and capability gating
  Evidence: bun test packages/protocol packages/reference-server (110 pass, 0 fail): multi-agent declares select+boolean options with category hints, full-list PUT with dependent effort choices, 409 run_active for mutable_during_run=false, mid-run backend model fallback, and conformance checks (unknown option 404, invalid value 400, read/send scopes 403, capability gating 501, multi-device live sync) pass.
- [x] The client renders one options control in the composer card (popover on desktop, bottom sheet on a phone), also reachable from the + menu and Cmd+K, grouped by category hint, with optimistic changes that roll back on failure
  Evidence: bun test apps/web/src/__tests__/session-options.test.ts (5 pass) & bun test e2e/session-options.test.ts (3 pass): quiet composer options control opens desktop popover / mobile bottom sheet grouped by category hint with switch for boolean, reachable from + menu and Cmd+K search, with optimistic update and rollback + quiet notice on failure.
- [x] Changes made by the backend or another device update every connected device in place; options can be changed during a run when allowed and set in the New Session sheet when declared at creation
  Evidence: bun test e2e/session-options.test.ts (3 pass): backend mid-run model fallback and cross-device PUT update every connected device in place with quiet notice; mutable_during_run=true options update mid-run while false locks; New Session sheet creation options initialize the new session's active options.
- [x] No control renders for a backend or session that declares no options, the picker is lazy-loaded with initial JS under 150 KB gzipped, E2E covers keyboard-only and mobile flows, and docs/design.md §5 and §11 are updated
  Evidence: bun run apps/web/scripts/check-bundle.ts (initial JS 131.01 KB gzip < 150 KB, SessionOptionsPicker lazy chunk 2.01 KB gzip) & bun test e2e/session-options.test.ts (desktop keyboard-only, mobile 390x844, fast-stream zero-control gating) & docs/design.md §5 and §11 updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit b25ce00 (betterleaks, biome, shellcheck, prettier, tsc root+e2e, check-bundle, 194 web + 85 protocol + 25 reference-server + 54 e2e tests, 0 failures).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added unit, conformance, reference-server, and E2E tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md §5 and §11 updated in commit b25ce00 to reflect session options controls and Cmd+K search.

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Capabilities.session_options, GET /sessions/:id/options, PUT /sessions/:id/options/:option_id (returning full updated SessionOption[]), SessionOption (select|boolean, category: model|mode|effort|speed|other, mutable_during_run), non-durable session.options.updated, SessionSnapshotEvent.options, and CreateSessionCapability.options per docs/protocol.md §4.2.
