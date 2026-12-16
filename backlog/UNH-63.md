---
id: UNH-63
title: Add desktop code/table breakout, reading appearance controls, and DiffView review ergonomics
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:53:50Z
---

Upgrade long-form reading and diff inspection while keeping Unharness calm and zero-font-bytes:
- Wide code & table breakout: keep prose in the centered 46rem reading column, but let wide fenced code blocks and Markdown tables expand past the column (centered on it) when desktop viewport width allows; mobile layout stays unchanged.
- DiffView review controls: add a per-file Viewed checkbox that folds reviewed files (persisted locally per artifact/diff hash with an X/Y viewed summary), an Auto / Unified / Split layout toggle on wide screens, and j/k/v keyboard navigation inside ArtifactViewer.
- Reading appearance settings: add compact Text size and Density (Comfortable / Compact) controls in Settings -> Appearance backed by rem/CSS tokens, an optional warm-dark reading surface variant, and a document.startViewTransition circular reveal from the tap point on Light/Dark switch (disabled under prefers-reduced-motion).

## Acceptance criteria

- [x] Wide fenced code blocks and Markdown tables break out cleanly past the 46rem prose column on wide desktop viewports without causing page-level horizontal overflow or altering mobile layout
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts (23 pass) and bun test e2e/thread-ergonomics.test.ts (UNH-63 test verified wide code/table width > prose+60px centered on desktop with <=1px doc/thread overflow and mobile width <= prose+2px)
- [x] DiffView supports per-file Viewed folding with local persistence by diff hash, Auto/Unified/Split layout switching on wide screens, and j/k/v keyboard navigation
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (25 pass) and bun test e2e/artifacts-inline.test.ts (verified per-file Viewed folding persisted by diff hash, 0/2->1/2 viewed summary, Auto/Unified/Split layout switching, and j/k/v keyboard navigation in ArtifactViewer)
- [x] Settings -> Appearance exposes Text size, Density, and an optional warm-dark reading variant persisted locally, with a reduced-motion-safe circular view transition on Light/Dark switch
  Evidence: bun test apps/web/src/__tests__/theme.test.ts (4 pass including reduced-motion-safe startViewTransition) and bun test e2e/thread-ergonomics.test.ts (verified Text size, Density, and Warm dark persistence across reload and computed CSS tokens)
- [x] Initial gzipped JS bundle stays within the 150 KB budget and unit/E2E checks cover DiffView controls and appearance persistence
  Evidence: bun apps/web/scripts/check-bundle.ts passed at 136.56 KB gzip (budget 150 KB); task ci passed all 151 web unit tests and 40 E2E tests

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 3fa9064 (all checks, unit tests, bundle budget, and 40 E2E tests green)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff verified only additive unit/E2E assertions; zero tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated in commit 3fa9064 for breakout layout, DiffView review controls/shortcuts, and Appearance settings
