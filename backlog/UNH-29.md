---
id: UNH-29
title: Redesign composer with pill-to-card taxonomy, plus action menu, floating scroll-to-bottom, and mobile keyboard scroll pinning
status: done
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:33Z
updated: 2026-12-15T23:18:02Z
---

Adopt the modern ChatGPT/Claude mobile and desktop composer taxonomy and fix mobile keyboard scroll pinning. Replace the cramped 5-button single-row composer with a floating rounded container: single-line pill (+, input, mic) when empty and unfocused on mobile, expanding into a full-width 2-row card when focused, multiline, carrying attachments, or on desktop. Tuck Attach file, Take photo, and backend slash commands behind an upward-opening Base UI + menu popover. Show the circular up-arrow Send button to the right of the microphone only when text or attachments are present, and show circular square Stop in that exact slot when empty during an active run (Stop never sits next to Send). Fix mobile keyboard scroll pinning by observing scrollContainerRef resize and visualViewport resize while pinned to bottom, collapsing bottom safe-area inset while the virtual keyboard is open, adding safe-area padding to mobile bottom sheets, fixing sub-44pt remove/dismiss touch targets, and moving Jump-to-Latest to a floating circular down-arrow button anchored above the dock/composer.

## Acceptance criteria

- [x] Composer renders a wide floating pill when empty/unfocused on mobile and a full-width 2-row card when focused, non-empty, or on desktop, tucking file attach, camera capture, and slash commands into an upward plus menu popover
  Evidence: Composer renders single-row pill when empty/unfocused on mobile and two-row card on focus, content, attachments, or desktop, with upward + menu popover for Take photo, Attach file, and Commands; verified in e2e/composer-and-keyboard.test.ts and live mobile/desktop screenshots.
- [x] Circular Send button appears to the right of the microphone only when text or attachments exist (keeping long-press queue, Enter/Opt+Enter/Shift+Enter/Cmd+.), and circular Stop button occupies that slot only when empty during an active run
  Evidence: Circular Send button renders right of mic when content/attachments exist (long-press queue + keyboard shortcuts preserved) and circular Stop swaps into that slot only when empty during active runs; verified in e2e/composer-and-keyboard.test.ts.
- [x] Shrinking the thread scroll container or visualViewport (mobile keyboard open, composer growth, dock expansion) keeps the thread pinned to the bottom when already pinned, verified by an automated E2E regression test
  Evidence: Scroll container ResizeObserver and visualViewport resize listener keep pinned threads at bottom during mobile keyboard open and composer growth; verified in e2e/composer-and-keyboard.test.ts.
- [x] Mobile bottom sheets respect env(safe-area-inset-bottom), attachment/reply dismiss buttons meet 44pt minimum touch targets, and a floating circular down-arrow button replaces the in-flow Jump-to-Latest pill
  Evidence: Lazy DockSheets respect env(safe-area-inset-bottom), dismiss/remove buttons meet 44pt touch-target minimum, and floating centered circular down-arrow replaces in-flow Jump-to-Latest; verified in e2e/composer-and-keyboard.test.ts and e2e/attachments.test.ts.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed completely on main (including 130.81 KB gzip initial bundle).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated with pill-to-card composer taxonomy, + menu, floating jump button, and mobile keyboard pinning.

## Summary

Redesigned composer to modern pill-to-card taxonomy with + menu, Send/Stop action slot right of mic, mobile keyboard scroll pinning, safe-area fixes, lazy DockSheets, and floating jump-to-latest button.
