---
id: UNH-62
title: Improve mobile touch press responsiveness, mid-flight gesture pickup, and touch command palette
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:56:51Z
---

Eliminate subtle PWA touch lag and gesture edge cases on phones and hybrid touchscreen laptops:
- Instant touch press feedback: apply a data-touch-press state on pointerdown for interactive controls, canceling immediately past 8px drag slop, scroll, or pointercancel so controls respond under the finger instead of waiting for browser :active on lift.
- Hybrid sticky-hover cleanup: clear synthetic touch hover on (hover: hover) touchscreen laptops until a mouse or pen pointer moves over the control again.
- Mid-flight gesture pickup: read live DOMMatrixReadOnly transform offsets in lib/gestures.ts and lib/sheet-touch.ts on drag start so grabbing a drawer, Settings view, or bottom sheet mid-spring continues smoothly without snapping.
- Touch-friendly Cmd+K palette: on coarse-pointer/touch devices, open the command palette without auto-focusing the search input so recent sessions and quick actions remain visible above the fold; tapping Search raises the soft keyboard.

## Acceptance criteria

- [x] Interactive buttons and rows show immediate touch press feedback on pointerdown and clear cleanly on scroll or >=8px drag without sticky hover artifacts on hybrid laptops
  Evidence: Implemented installTouchFeedback in apps/web/src/lib/touch-feedback.ts + @custom-variant hover / [data-touch-press] in tokens.css; verified by bun test apps/web/src/__tests__/gestures.test.ts (15 pass) and task ci (155 web unit tests + 39 E2E pass).
- [x] Grabbing an animating drawer, Settings view, or bottom sheet mid-transition picks up from its live visual transform offset with no jump
  Evidence: Implemented readElementTransformOffset / getInitialOffset in apps/web/src/lib/gestures.ts and readSheetTransformOffset / getElement in apps/web/src/lib/sheet-touch.ts wired across SessionDrawer, useShellEnvironment, SettingsView, DockSheets, and ArtifactViewer; verified by bun test apps/web/src/__tests__/gestures.test.ts (15 pass) and task ci.
- [x] Opening the command palette on touch devices leaves the search input unfocused until tapped while preserving immediate autofocus on desktop keyboards
  Evidence: Implemented shouldAutofocusPaletteInput + useFocusTrap initialFocus: container/first in SessionPalette.tsx and lib/a11y.ts; verified by bun test apps/web/src/__tests__/gestures.test.ts apps/web/src/__tests__/a11y.test.ts (17 pass) and task ci (39 E2E pass).
- [x] Unit tests cover touch-press cancellation, mid-flight transform offset pickup, and touch palette focus behavior
  Evidence: Added 7 unit tests in apps/web/src/__tests__/gestures.test.ts covering touch-press cancellation, hybrid hover cleanup, DOMMatrixReadOnly mid-flight pickup, and touch palette focus; bun test apps/web/src/__tests__/gestures.test.ts passed (15 pass, 0 fail).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit c7e15dd (worktree 4 pass, examples 1 pass, protocol 77 pass, web 155 pass, reference-server 21 pass, e2e 39 pass, bundle/format/lint/typecheck clean).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with --evidence naming verification commands and passing results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff apps/web/src/__tests__/ confirms only 7 new tests added; 0 tests deleted, skipped, or weakened (web suite grew from 148 to 155 pass).
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §2 and §5 in commit c7e15dd to document instant touch press feedback, hybrid sticky-hover cleanup, mid-flight gesture pickup, and touch Cmd+K palette focus behavior.
