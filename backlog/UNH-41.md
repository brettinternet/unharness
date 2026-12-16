---
id: UNH-41
title: Add path-based deep linking for sessions, targets, artifacts, and settings
status: todo
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T03:16:50Z
updated: 2026-12-16T03:16:50Z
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

- [ ] Lightweight client router parses `/`, `/s/<session_id>`, `/s/<session_id>/<target_id>`, `/s/<session_id>/artifacts/<artifact_id>`, and `/settings`, syncs URLs via `history.pushState`/`replaceState`, and handles browser Back/Forward (`popstate`) without adding a router dependency or exceeding the initial JS bundle budget
- [ ] Reloading a tab on `/s/<session_id>` or `/settings` preserves that route per tab; unknown session IDs fall back to the default session and `replaceState` to `/`; unauthenticated deep-link visits render `PairingScreen` and resume the target route after pairing
- [ ] Deep links to `/s/<session_id>/<target_id>` and `/s/<session_id>/artifacts/<artifact_id>` switch sessions, scroll to messages (paging older history if needed) or focus approvals/questions/artifacts, and normalize ephemeral approval/question targets to `/s/<session_id>` while keeping `#pair=<code>` and `#share=<id>` as stripped fragments
- [ ] Push notification `navigate` URLs (`docs/protocol.md` §9, reference server, and `sw.js`) use `/s/<session_id>/<target_id>`, with unit and E2E tests plus `docs/protocol.md` and `docs/design.md` updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
