---
id: UNH-30
title: Add unified left navigation drawer, collapsible desktop sidebar, and dedicated Settings view
status: done
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:33Z
updated: 2026-12-15T23:18:03Z
---

Replace the top-right Device button and modal dialog with a unified left navigation drawer (mobile) and collapsible sidebar (desktop) triggered by a top-left menu button, plus a dedicated Settings view. Keep the drawer/sidebar clean when only one session exists (backend header using backend.displayName + sticky bottom Settings row; desktop sidebar starts collapsed and Cmd+K stays multi-session only), and display the Pinned and Recent session switcher list inside the same drawer/sidebar whenever multiple sessions exist. Build a dedicated iOS-grouped Settings view with Appearance theme override (System / Light / Dark, persisted flash-free), Notifications (Push + Sealed Previews + iOS Home Screen guidance), Connection & Device metadata, desktop Keyboard Shortcuts reference, and Unpair device behind an explicit confirmation dialog.

## Acceptance criteria

- [x] Top-right Device button is replaced by a top-left menu trigger opening a left drawer on mobile and toggling a collapsible sidebar on desktop, with a sticky Settings row at the bottom
  Evidence: Replaced top-right Device button with top-left nav trigger opening mobile left drawer and toggling persisted desktop sidebar with sticky Settings footer; verified in e2e/session-switcher.test.ts and live screenshots.
- [x] Dedicated Settings view presents Appearance (System/Light/Dark persisted across reloads), Notifications (Push and Sealed Previews), Connection/Device info, desktop Shortcuts, and Unpair device gated by a confirmation dialog
  Evidence: Lazy SettingsView implements Appearance (System/Light/Dark flash-free persistence), Notifications (Push + Sealed Previews), Connection metadata, desktop Shortcuts, and confirmed Unpair dialog; verified in apps/web/src/__tests__/theme.test.ts, e2e/push-doorbells.test.ts, and live screenshots.
- [x] With one session, desktop sidebar starts collapsed, no session switcher list renders, and Cmd+K does not open; with multiple sessions, pins, recency, live badges, single backend stream, and Cmd+K work identically
  Evidence: Single-session backends start desktop sidebar collapsed, omit session switcher list, and disable Cmd+K; multi-session backends preserve pins, recency, live badges, single SSE stream, and Cmd+K; verified in e2e/session-switcher.test.ts.
- [x] Updated E2E tests verify drawer navigation, Settings push/sealed-preview lifecycle, theme persistence, unpair confirmation, and multi-session switching, and docs/design.md documents the new layout
  Evidence: Updated E2E tests and docs/design.md verify and document drawer navigation, Settings view, theme persistence, and unpair confirmation.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed completely on main.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated with unified left navigation drawer, collapsible desktop sidebar, and Settings view.

## Summary

Added unified left navigation drawer, collapsible desktop sidebar, and lazy dedicated Settings view with flash-free theme override, notifications, connection info, shortcuts, and confirmed unpair.
