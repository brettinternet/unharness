---
id: UNH-62
title: Improve mobile touch press responsiveness, mid-flight gesture pickup, and touch command palette
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:34:25Z
---

Eliminate subtle PWA touch lag and gesture edge cases on phones and hybrid touchscreen laptops:
- Instant touch press feedback: apply a data-touch-press state on pointerdown for interactive controls, canceling immediately past 8px drag slop, scroll, or pointercancel so controls respond under the finger instead of waiting for browser :active on lift.
- Hybrid sticky-hover cleanup: clear synthetic touch hover on (hover: hover) touchscreen laptops until a mouse or pen pointer moves over the control again.
- Mid-flight gesture pickup: read live DOMMatrixReadOnly transform offsets in lib/gestures.ts and lib/sheet-touch.ts on drag start so grabbing a drawer, Settings view, or bottom sheet mid-spring continues smoothly without snapping.
- Touch-friendly Cmd+K palette: on coarse-pointer/touch devices, open the command palette without auto-focusing the search input so recent sessions and quick actions remain visible above the fold; tapping Search raises the soft keyboard.

## Acceptance criteria

- [ ] Interactive buttons and rows show immediate touch press feedback on pointerdown and clear cleanly on scroll or >=8px drag without sticky hover artifacts on hybrid laptops
- [ ] Grabbing an animating drawer, Settings view, or bottom sheet mid-transition picks up from its live visual transform offset with no jump
- [ ] Opening the command palette on touch devices leaves the search input unfocused until tapped while preserving immediate autofocus on desktop keyboards
- [ ] Unit tests cover touch-press cancellation, mid-flight transform offset pickup, and touch palette focus behavior

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
