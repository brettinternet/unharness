---
id: UNH-40
title: Fix mobile drawer swipe gesture and add restrained GPU-composited state transitions
status: done
priority: medium
labels: [web, ux]
created: 2026-12-16T02:45:03Z
updated: 2026-12-16T02:54:52Z
---

Fix unresponsive mobile left-drawer swipe-open gesture (blocked by minStartX: 24 on bezel swipes, lack of live drag feedback, and narrow main-only binding) and add restrained, compositor-only (transform/opacity, <=150ms, prefers-reduced-motion-safe) transitions for the mobile drawer, mobile bottom sheets, Settings view, jump-to-latest pill, and activity-line / resolved-card state changes.

## Acceptance criteria

- [x] Mobile left drawer opens reliably from edge swipes (0px guard in standalone PWA, small guard in browser tabs) with 1:1 finger-tracking via translate3d + backdrop opacity (no React re-renders per drag frame) and <=150ms settle.
  Evidence: bun test apps/web/src/__tests__/gestures.test.ts (4/4 pass) & bun test e2e/composer-and-keyboard.test.ts (2/2 pass, verifying 1:1 translate3d drag tracking from x=20 and 0px standalone PWA / 16px browser edge guard)
- [x] Mobile bottom sheets (DockSheets approval/overflow sheets and ArtifactViewer mobile sheet) and SettingsView use compositor-only translate3d + opacity transitions with finger-following swipe-to-dismiss.
  Evidence: task ci passed (23/23 e2e including DockSheets approval-race, ArtifactViewer artifacts-inline, and SettingsView focus/gesture checks)
- [x] Jump-to-latest button and activity-line expand / resolved-card collapse use subtle <=150ms transitions honoring prefers-reduced-motion.
  Evidence: apps/web/src/styles/tokens.css defines <=150ms compositor-only transitions honoring prefers-reduced-motion; verified across task test (80/80 web pass) and task ci (23/23 e2e pass)
- [x] Unit tests, task check:scripts, task test, and real-browser verification pass without regressing accessibility or desktop layout.
  Evidence: task ci passed on commit 5e10634: biome, shellcheck, prettier, tsc, check:bundle (139.25 KB/153.6 KB), 170 unit/conformance tests, and 23/23 Playwright e2e tests

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 5e10634
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: Added apps/web/src/__tests__/gestures.test.ts and extended e2e/composer-and-keyboard.test.ts; zero tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §5 (touch gestures) and §10 (motion)

## Summary

Fixed mobile left-drawer swipe-open (0px edge guard in standalone PWA, 16px in browser tabs, shell-wide binding, early axis lock, synchronous drag mount via flushSync) and added restrained <=150ms GPU-composited transitions with 1:1 finger tracking for SessionDrawer, DockSheets, ArtifactViewer mobile sheet, SettingsView, jump-to-latest pill, ActivityLine expand/collapse, and live resolved approval/question card settle. Verified with full task ci (commit 5e10634 on branch unh-40-drawer-swipe-transitions).
