---
id: UNH-45
title: Fix mobile bottom sheet overflow, touch bleed-through, iOS input zoom, and right drawer header alignment
status: done
priority: high
blocked_by: [UNH-42]
created: 2026-12-16T03:56:18Z
updated: 2026-12-16T04:17:48Z
---

Fix mobile bottom-sheet ergonomics, iOS Safari auto-zoom, and desktop right drawer header alignment:
1. Prevent iOS Safari auto-zoom on every `<input>`, `<textarea>`, and `<select>`: audit all form inputs across `apps/web/src/components/` and ensure `text-base` (`1rem` = 16px) minimum font-size. Specifically fix `ArtifactIndexSheet.tsx` filter `<input>` (currently `text-sm` = 14px, which triggered iOS zoom on open and caused the entire app and right/bottom sheet to bleed past the right viewport edge and scroll horizontally). Also skip auto-focusing the filter input on coarse-pointer mobile devices (`window.matchMedia("(pointer: coarse)").matches`) so opening the sheet does not pop up the soft keyboard before viewing the list. Add a defensive `@media (pointer: coarse)` base CSS rule ensuring inputs/textareas/selects stay >= 16px.
2. Prevent horizontal viewport overflow / X-axis scrolling: add `overflow-x: hidden` on `html, body, #root` and `.app-shell`, and constrain `ArtifactViewer` mobile bottom sheet (`inset-x-0 w-full max-w-full overflow-x-hidden`) and its JSON tree toolbar (`flex-wrap` / `min-w-0`) so nothing inside can push the sheet past the screen width.
3. Prevent gesture bleed-through and drag-handle jitter on mobile bottom sheets:
   - Add `touch-none select-none` to `ArtifactViewer` mobile drag-handle / header swipe container (`sheetHeaderSwipe`) and `touch-none overscroll-none` to mobile sheet backdrops (`artifact-backdrop`, `ArtifactIndexSheet` backdrop, `DockSheets` backdrops).
   - Ensure active sheet drags prevent default native scrolling (`touch-action: none` on handle / non-passive `touchmove` prevention when dragging, plus isolating touch events on mobile sheets so they do not jitter or scroll the background chat thread).
4. Align `ArtifactViewer` desktop drawer header border with sidebar and main chat headers (from UNH-42): set `md:h-12 md:py-0` on the desktop drawer `<header>` (keeping title + compact kind/size metadata vertically centered inside the 48px `h-12` border-box) so sidebar, main chat, and right drawer bottom borders align to the exact pixel.

Scope: `apps/web/src/components/ArtifactViewer.tsx`, `apps/web/src/components/ArtifactIndexSheet.tsx`, `apps/web/src/components/DockSheets.tsx`, `apps/web/src/styles/tokens.css`, `apps/web/src/lib/gestures.ts`, and tests.

## Acceptance criteria

- [x] Every `<input>`, `<textarea>`, and `<select>` in `apps/web` renders at >= 16px (`text-base` / `1rem`) on mobile so iOS Safari never auto-zooms; `ArtifactIndexSheet` skips autofocus on coarse-pointer devices.
  Evidence: Audited all <input>/<textarea>/<select> in apps/web/src/components/: updated ArtifactIndexSheet filter input to text-base (1rem) with coarse-pointer autofocus skip and added @media (pointer: coarse) base >=16px rule in tokens.css; verified in Playwright e2e/artifacts-inline.test.ts (fontSize >= 16px, filterFocused === false).
- [x] Mobile bottom sheets (`ArtifactViewer`, `ArtifactIndexSheet`, `DockSheets`) and root shell never bleed horizontally or cause X-axis page scrolling.
  Evidence: Added overflow-x: hidden on html, body, #root, .app-shell and constrained ArtifactViewer, ArtifactIndexSheet, DockSheets, and JsonArtifactView toolbar (w-full max-w-full overflow-x-hidden, flex-wrap, min-w-0); verified scrollWidth <= innerWidth and panelRight <= innerWidth at 390x844 in e2e/artifacts-inline.test.ts.
- [x] Dragging the mobile bottom-sheet handle or touching the backdrop does not scroll or jitter the background chat thread (`touch-none` on handle/backdrop and scroll-bleed isolation).
  Evidence: Added touch-none select-none on mobile sheet drag handles, touch-none overscroll-none on all mobile sheet backdrops, non-passive touchmove guards (sheet-touch.ts, ArtifactViewer, ArtifactIndexSheet), and touch event propagation isolation; verified in apps/web/src/__tests__/gestures.test.ts (7/7 pass) and e2e/artifacts-inline.test.ts (defaultPrevented === true, background thread scrollTop unchanged).
- [x] Desktop `ArtifactViewer` drawer header uses `h-12` (`3rem` border-box) so its bottom border aligns to the exact pixel with the sidebar and main chat headers.
  Evidence: Set md:h-12 md:py-0 on ArtifactViewer desktop drawer <header>; verified exact 48px height and 0px bottom-border offset across sidebar, main chat, and ArtifactViewer headers at 1280x800 in e2e/artifacts-inline.test.ts.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 2cc7ce4 (betterleaks, biome, shellcheck, prettier, tsc, contract, web bundle 149.98 KB / 150 KB gzip, 69 protocol + 118 web + 17 reference-server unit tests, 36 Playwright E2E tests across 15 files).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: Only added tests (3 unit tests in gestures.test.ts, 1 Playwright E2E test in e2e/artifacts-inline.test.ts); zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Bug fixes to existing documented mobile bottom-sheet and header layout behavior; no protocol or new user-visible feature changes requiring docs/ or README.md updates.
