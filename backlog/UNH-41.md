---
id: UNH-41
title: Add path-based deep linking for sessions, targets, artifacts, and settings
status: done
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T03:16:50Z
updated: 2026-12-16T03:29:59Z
---

Add lightweight, routerless path-based deep linking to the web client using `history.pushState`/`replaceState` and `popstate`, leveraging the existing SPA fallback in `createStaticBundleHandler` (`Referrer-Policy: no-referrer`) and offline `/index.html` navigation fallback in `sw.js`.

Routes:
- `/` — opens the `default` (or last-opened) session.
- `/s/<session_id>` — opens a specific session; switching sessions updates the URL so multi-tab reloads stay on each tab's session and Back/Forward works naturally.
- `/s/<session_id>/<target_id>` — opens the session and jumps to a message (paging older history if needed) or focuses a pending approval or open question; ephemeral approval/question targets normalize to `/s/<session_id>` after opening so reloads do not re-open stale cards.
- `/s/<session_id>/artifacts/<artifact_id>` — opens a specific artifact in `ArtifactViewer` when explicitly navigated to (normal session reopen still never auto-opens drawers per `docs/design.md`).
- `/settings` — opens `SettingsView` directly; closing returns to the active session URL.

Security & scope invariants:
- `#pair=<code>` MUST remain a URL fragment stripped immediately on load (`docs/security.md` §2); `#share=<id>` stays an ephemeral SW cache handoff fragment.
- Never put credentials, session titles, or unhashed approval actions in URLs.
- Keep transient overlays (`Cmd+K`, search bar, artifact index, lightbox) out of routes; unauthenticated visits to any deep link render `PairingScreen` in place and resume the requested route after pairing.

## Acceptance criteria

- [x] Lightweight client router parses `/`, `/s/<session_id>`, `/s/<session_id>/<target_id>`, `/s/<session_id>/artifacts/<artifact_id>`, and `/settings`, syncs URLs via `history.pushState`/`replaceState`, and handles browser Back/Forward (`popstate`) without adding a router dependency or exceeding the initial JS bundle budget
  Evidence: bun test apps/web/src/__tests__/router.test.ts (3 pass), bun test e2e/deep-linking.test.ts (4 pass), and bun apps/web/scripts/check-bundle.ts (initial JS 149.82 KB gzip <= 150 KB budget) verified zero-dependency router parsing/formatting, pushState/replaceState sync, and browser Back/Forward popstate handling.
- [x] Reloading a tab on `/s/<session_id>` or `/settings` preserves that route per tab; unknown session IDs fall back to the default session and `replaceState` to `/`; unauthenticated deep-link visits render `PairingScreen` and resume the target route after pairing
  Evidence: bun test e2e/deep-linking.test.ts (4 pass) and bun test e2e/session-switcher.test.ts (2 pass) verified reload preservation of /s/<session_id> and /settings, unknown session fallback to default + replaceState('/'), and unauthenticated /s/<session_id> rendering PairingScreen in place then resuming the target route after pairing.
- [x] Deep links to `/s/<session_id>/<target_id>` and `/s/<session_id>/artifacts/<artifact_id>` switch sessions, scroll to messages (paging older history if needed) or focus approvals/questions/artifacts, and normalize ephemeral approval/question targets to `/s/<session_id>` while keeping `#pair=<code>` and `#share=<id>` as stripped fragments
  Evidence: bun test e2e/deep-linking.test.ts (4 pass), bun test e2e/push-doorbells.test.ts (3 pass), and bun test apps/web/src/__tests__/pairing.test.ts (7 pass) verified /s/<session>/<approval_id> opening and normalizing to /s/<session>, /s/<session>/<message_id> paging older history and scrolling into view, /s/<session>/artifacts/<artifact_id> opening ArtifactViewer, and #pair=/#share= remaining stripped fragments.
- [x] Push notification `navigate` URLs (`docs/protocol.md` §9, reference server, and `sw.js`) use `/s/<session_id>/<target_id>`, with unit and E2E tests plus `docs/protocol.md` and `docs/design.md` updated
  Evidence: bun test packages/protocol/src/__tests__/server-push.test.ts packages/protocol/src/__tests__/schemas.test.ts packages/reference-server/src/__tests__/push.test.ts apps/web/src/__tests__/push.test.ts (all pass) verified /s/<session_id>/<target_id> push navigate URLs in protocol, reference-server, and sw.js, with docs/protocol.md §9 and docs/design.md §2 updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on final implementation (20efd76): betterleaks, biome, shellcheck, prettier, tsc (root/e2e/packages), check-bundle (149.82 KB gzip <= 150 KB), 69 protocol + 115 web + 17 reference-server + 4 script unit tests, and 35/35 E2E tests across 15 files.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria and all 4 definition-of-done criteria checked with explicit verification commands and pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added 3 unit tests in apps/web/src/__tests__/router.test.ts and 4 E2E tests in e2e/deep-linking.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md §9 (declarative push navigate path URL and normalization) and docs/design.md §2 (path-based deep linking routes and security invariants) in commit 20efd76.

## Summary

Added lightweight zero-dependency path-based routing (apps/web/src/lib/router.ts) supporting /, /s/<session_id>, /s/<session_id>/<target_id>, /s/<session_id>/artifacts/<artifact_id>, and /settings with pushState/replaceState/popstate sync, per-tab reload preservation, unknown-session fallback to /, unauthenticated PairingScreen resume, on-demand history paging for deep-linked messages/artifacts, ephemeral approval/question URL normalization, and /s/<session_id>/<target_id> push navigate URLs across protocol/reference-server/sw.js. Lazy-loaded DraftCard in ThreadView to keep initial JS at 149.82 KB gzip (<= 150 KB budget). Merged to main at 20efd76 and verified with full task ci (205 unit + 35 E2E pass).
