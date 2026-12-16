---
id: UNH-37
title: Upgrade accessibility, modal focus management, keyboard navigation, and shortcut copy
status: done
priority: medium
labels: [pwa, a11y, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T02:44:36Z
---

Close accessibility and keyboard-ergonomics gaps across overlays, thread actions, and high-risk approvals while fixing the stale Opt+Enter shortcut label in SettingsView. Ensure every interactive control meets the 44pt touch-target standard, trap and restore focus cleanly in modal overlays, provide a motor-accessible two-step deliberate confirm alternative for high-risk approvals, and add direct keyboard navigation to the Needs You dock and composer.

## Acceptance criteria

- [x] SettingsView desktop shortcuts list accurately labels Opt+Enter as Queue follow-up (matching Composer.tsx and docs/design.md), and MessageActions controls meet the 44pt (touch-target) minimum size
  Evidence: bun test e2e/composer-and-keyboard.test.ts (2 pass, 0 fail): verified SettingsView labels Opt+Enter as Queue follow-up (and removes stale Send as steer) and MessageActions copy button bounding box >= 44x44px
- [x] Modal overlays (SettingsView, ArtifactViewer lightbox/sheet, and Unpair confirm dialog) trap Tab focus while open and restore focus to the triggering element on Esc or close
  Evidence: bun run --cwd apps/web test (76 pass, 0 fail), bun test e2e/composer-and-keyboard.test.ts (2 pass), bun test e2e/artifacts-inline.test.ts (1 pass): verified Tab/Shift+Tab trapping and trigger focus restoration on Esc/close for SettingsView, nested Unpair confirm dialog, and ArtifactViewer lightbox/sheet
- [x] High-risk approval cards offer a motor-accessible two-step deliberate confirm (Arm -> Confirm) alternative when prefers-reduced-motion is active or via keyboard/switch access, preserving full payload review and anti-accidental-tap protection
  Evidence: bun test e2e/approval-race.test.ts (3 pass, 0 fail): verified high-risk two-step Arm -> Confirm under prefers-reduced-motion and keyboard (Enter/Space/Esc/Tab), preserving full payload review gating, focus-on-Cancel anti-accidental-tap protection, and pointer hold-to-approve
- [x] Keyboard users have a direct shortcut to focus the Needs You dock (for Up/Down traversal) and a visually hidden Skip to composer landmark link, verified by unit/E2E tests and documented in docs/design.md
  Evidence: bun run --cwd apps/web test (76 pass, 0 fail) & bun test e2e/composer-and-keyboard.test.ts (2 pass): verified Skip to composer link focuses #composer-input, Cmd+Shift+Y/Ctrl+Shift+Y focuses Needs You dock for ArrowUp/ArrowDown traversal, documented in docs/design.md

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit e21ca2a (security 0 leaks, biome/shellcheck/prettier/typecheck/contract/bundle 137.33 KB gzip/backlog clean, 4 worktree + 69 protocol + 76 web + 17 reference-server + 23 E2E tests all pass)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and pass counts
- [x] No test was deleted, skipped, or weakened
  Evidence: Only added unit tests (apps/web/src/__tests__/a11y.test.ts) and E2E tests/assertions (e2e/approval-race.test.ts, e2e/artifacts-inline.test.ts, e2e/composer-and-keyboard.test.ts); zero tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md (§6 Approval Cards, §10 Accessible by default, §11 Keyboard table) in commit e21ca2a

## Summary

Implemented UNH-37 on commit e21ca2a: fixed SettingsView Opt+Enter shortcut label to Queue follow-up and added Cmd+Shift+Y; upgraded MessageActions copy button and ApprovalCard expand buttons to 44pt touch targets; added reusable useFocusTrap/trapTabKey/focusNeedsYouDock/usePrefersReducedMotion helpers in apps/web/src/lib/a11y.ts and wired modal Tab trapping + trigger focus restoration across SettingsView, Unpair confirm dialog, and ArtifactViewer lightbox/sheet; added motor-accessible two-step Arm -> Confirm for high-risk approvals under prefers-reduced-motion and keyboard/switch access while preserving full payload review and anti-accidental-tap protection; added visually hidden Skip to composer link and Cmd+Shift+Y Needs You dock focus shortcut; documented in docs/design.md and verified with unit tests, E2E tests, and full task ci.
