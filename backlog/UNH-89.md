---
id: UNH-89
title: Support multiple durable proactive sessions across single and multi-backend topologies
status: done
priority: medium
labels: [protocol, pwa, ux]
related: [UNH-66, UNH-83, UNH-84]
created: 2026-12-18T16:03:51Z
updated: 2026-12-18T16:46:29Z
---

Long-lived proactive sessions (such as a Personal Assistant receiving scheduled briefings and unsolicited alerts) are a distinct pattern from disposable task or coding threads. Today `default: true` on `SessionSummary` is overloaded across three separate concerns:

1. Which session `/` opens on launch (`apps/web/src/state/reducer.ts`, `Shell.tsx`).
2. Anchoring above recency inside `Recent` (`apps/web/src/lib/sessions.ts`).
3. Preventing archival (`docs/protocol.md` §4.1, `SessionSwitcher.tsx`, conformance).

That breaks down once a user runs more than one durable agent — either **Topology A** (multiple durable sessions on one backend) or **Topology B** (separate durable agent containers paired as secondary cross-origin backends) — and also causes pinned temporary threads to render above permanent sessions.

### Recommended Unified Design (Supports A, B, and Hybrid A+B)

Model durability as a **session property**, not a backend property, so both topologies behave identically in the client without topology-specific branching:

1. **Decouple `durable` from `default` in USP (`SessionSummary`):**
   - Keep `default?: boolean` strictly for launch selection on `/` (at most one per backend).
   - Add optional `durable?: boolean` (default `false`) to mark long-lived, non-archivable sessions. Backends MUST reject `POST /sessions/:id/archive` on `durable: true` sessions with `409 invalid_request` (while `default: true` without `durable: true` remains archivable if a coding-agent bridge sets one, or preserves `default` protection during the UNH-84 contract audit).
   - Existing per-session `agent`, `context`, `commands`, and `capabilities` overrides already handle heterogeneous agents without extra schema fields.

2. **Structural UI distinction (no badges or noisy labels):**
   - Per `docs/design.md` §1 and §10, keep `SessionStateMark` strictly for live state and avoid "Durable" / "Proactive" pills or header chrome (in-thread `Scheduled` / `Proactive` origin labels and feedback controls already differentiate unsolicited turns).
   - Partition active sessions in `orderSessions` and `orderMultiBackendSessions` as: **Durable** (`durable: true`, home backend `default: true` first, then stable order) -> **Pinned** -> **Recent** -> folded **Archived**.
   - Render a quiet hairline divider between durable and ephemeral sessions whenever both exist. Hide `Archive` and redundant `Pin` actions on `durable: true` rows.
   - In Topology A, multiple durable sessions sit together at the top and show `agent.label` only when agents differ. In Topology B (or hybrid A+B), durable sessions from all connected backends merge into the same top zone with backend labels and the existing backend filter bar.

3. **Multi-backend parity for Topology B:**
   - **Global `+` (New Session):** Enable `+` whenever any connected backend with `send` scope advertises `create_session`, rather than only the active backend. When only one backend supports creation, target it directly; when multiple do, add a `Backend` selector at the top of `NewSessionSheet`.
   - **Cross-backend `Cmd+K` search:** Fan out `POST /search` across all connected backends advertising `search` (with `read` scope) instead of querying only the active backend origin.

4. **Push doorbells across A and B:**
   - Topology A gets direct VAPID Web Push automatically (same home backend, one VAPID key).
   - Topology B preserves the single-service-worker / zero-central-hub invariant (`docs/architecture.md` §1, §9): promote the bridge content-free `attention_webhook` relay pattern into reusable helpers in `@unharness/protocol/server` so any secondary durable backend can wake a closed phone via the home backend without leaking message content.

## Acceptance criteria

- [x] SessionSummary adds optional durable: boolean decoupled from default: boolean (launch target only), with docs/protocol.md, packages/protocol schemas/OpenAPI, and session-lifecycle conformance updated
  Evidence: task check:contract verified 34 schema files; packages/reference-server & packages/bridge conformance + reference-server durable SQLite/409 tests pass (task test: 28/28 reference-server, 21/21 bridge)
- [x] SessionSwitcher and Cmd+K anchor durable sessions in a top group above Pinned and Recent separated by a hairline divider when ephemeral sessions exist, hide Archive and redundant Pin actions on durable rows, and add no badges, pills, or helper text
  Evidence: apps/web unit tests (session-switcher.test.ts) and Playwright E2E (e2e/secondary-backends.test.ts, e2e/session-switcher.test.ts) verify Durable top group, hairline divider, omitted Pin/Archive/Delete on durable rows, and zero badges/pills
- [x] New Session (+) stays available whenever any connected backend with send scope advertises create_session, showing a Backend picker in NewSessionSheet only when more than one backend supports creation
  Evidence: apps/web unit test (NewSessionSheet Backend picker in session-switcher.test.ts) and Playwright E2E (e2e/secondary-backends.test.ts, e2e/session-lifecycle.test.ts) verify global + New Session across backends with conditional Backend picker
- [x] Cmd+K history search fans out POST /search across connected backends advertising search (read scope) and tags results with backend name when multiple backends are connected
  Evidence: apps/web unit test (searchAcrossBackends in secondary-backends.test.ts) and Playwright E2E (e2e/secondary-backends.test.ts) verify Cmd+K cross-backend POST /search fan-out with backend tags and single-backend failure tolerance
- [x] Content-free attention_webhook delivery and verification helpers are reusable from @unharness/protocol/server so secondary durable backends can relay phone doorbells through the home backend
  Evidence: packages/protocol/src/__tests__/server-push.test.ts and packages/bridge/src/__tests__/push-doorbells.test.ts verify @unharness/protocol/server attention_webhook signing, verification, dispatch, and relay-to-push delivery (task test: 0 fail)

## Definition of done

- [ ] task ci passes on the final commit
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; 334 unit/conformance tests + 11 Playwright E2E tests pass
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md, docs/design.md, docs/architecture.md, and regenerated packages/protocol/schemas/ in commit 25dd820

## Notes

Timing: SessionSummary.durable is strictly additive and can land after UNH-84, or before UNH-84 if we want to untangle default-session archive protection during the pre-freeze contract audit.
