---
id: UNH-29
title: Redesign composer with pill-to-card taxonomy, plus action menu, floating scroll-to-bottom, and mobile keyboard scroll pinning
status: todo
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:33Z
updated: 2026-12-15T22:51:33Z
---

Adopt the modern ChatGPT/Claude mobile and desktop composer taxonomy and fix mobile keyboard scroll pinning. Replace the cramped 5-button single-row composer with a floating rounded container: single-line pill (+, input, mic) when empty and unfocused on mobile, expanding into a full-width 2-row card when focused, multiline, carrying attachments, or on desktop. Tuck Attach file, Take photo, and backend slash commands behind an upward-opening Base UI + menu popover. Show the circular up-arrow Send button to the right of the microphone only when text or attachments are present, and show circular square Stop in that exact slot when empty during an active run (Stop never sits next to Send). Fix mobile keyboard scroll pinning by observing scrollContainerRef resize and visualViewport resize while pinned to bottom, collapsing bottom safe-area inset while the virtual keyboard is open, adding safe-area padding to mobile bottom sheets, fixing sub-44pt remove/dismiss touch targets, and moving Jump-to-Latest to a floating circular down-arrow button anchored above the dock/composer.

## Acceptance criteria

- [ ] Composer renders a wide floating pill when empty/unfocused on mobile and a full-width 2-row card when focused, non-empty, or on desktop, tucking file attach, camera capture, and slash commands into an upward plus menu popover
- [ ] Circular Send button appears to the right of the microphone only when text or attachments exist (keeping long-press queue, Enter/Opt+Enter/Shift+Enter/Cmd+.), and circular Stop button occupies that slot only when empty during an active run
- [ ] Shrinking the thread scroll container or visualViewport (mobile keyboard open, composer growth, dock expansion) keeps the thread pinned to the bottom when already pinned, verified by an automated E2E regression test
- [ ] Mobile bottom sheets respect env(safe-area-inset-bottom), attachment/reply dismiss buttons meet 44pt minimum touch targets, and a floating circular down-arrow button replaces the in-flow Jump-to-Latest pill

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
