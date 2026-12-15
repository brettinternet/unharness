---
id: UNH-30
title: Add unified left navigation drawer, collapsible desktop sidebar, and dedicated Settings view
status: todo
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:33Z
updated: 2026-12-15T22:51:33Z
---

Replace the top-right Device button and modal dialog with a unified left navigation drawer (mobile) and collapsible sidebar (desktop) triggered by a top-left menu button, plus a dedicated Settings view. Keep the drawer/sidebar clean when only one session exists (backend header using backend.displayName + sticky bottom Settings row; desktop sidebar starts collapsed and Cmd+K stays multi-session only), and display the Pinned and Recent session switcher list inside the same drawer/sidebar whenever multiple sessions exist. Build a dedicated iOS-grouped Settings view with Appearance theme override (System / Light / Dark, persisted flash-free), Notifications (Push + Sealed Previews + iOS Home Screen guidance), Connection & Device metadata, desktop Keyboard Shortcuts reference, and Unpair device behind an explicit confirmation dialog.

## Acceptance criteria

- [ ] Top-right Device button is replaced by a top-left menu trigger opening a left drawer on mobile and toggling a collapsible sidebar on desktop, with a sticky Settings row at the bottom
- [ ] Dedicated Settings view presents Appearance (System/Light/Dark persisted across reloads), Notifications (Push and Sealed Previews), Connection/Device info, desktop Shortcuts, and Unpair device gated by a confirmation dialog
- [ ] With one session, desktop sidebar starts collapsed, no session switcher list renders, and Cmd+K does not open; with multiple sessions, pins, recency, live badges, single backend stream, and Cmd+K work identically
- [ ] Updated E2E tests verify drawer navigation, Settings push/sealed-preview lifecycle, theme persistence, unpair confirmation, and multi-session switching, and docs/design.md documents the new layout

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
