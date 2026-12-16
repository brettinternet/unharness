---
id: UNH-63
title: Add desktop code/table breakout, reading appearance controls, and DiffView review ergonomics
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:34:25Z
---

Upgrade long-form reading and diff inspection while keeping Unharness calm and zero-font-bytes:
- Wide code & table breakout: keep prose in the centered 46rem reading column, but let wide fenced code blocks and Markdown tables expand past the column (centered on it) when desktop viewport width allows; mobile layout stays unchanged.
- DiffView review controls: add a per-file Viewed checkbox that folds reviewed files (persisted locally per artifact/diff hash with an X/Y viewed summary), an Auto / Unified / Split layout toggle on wide screens, and j/k/v keyboard navigation inside ArtifactViewer.
- Reading appearance settings: add compact Text size and Density (Comfortable / Compact) controls in Settings -> Appearance backed by rem/CSS tokens, an optional warm-dark reading surface variant, and a document.startViewTransition circular reveal from the tap point on Light/Dark switch (disabled under prefers-reduced-motion).

## Acceptance criteria

- [ ] Wide fenced code blocks and Markdown tables break out cleanly past the 46rem prose column on wide desktop viewports without causing page-level horizontal overflow or altering mobile layout
- [ ] DiffView supports per-file Viewed folding with local persistence by diff hash, Auto/Unified/Split layout switching on wide screens, and j/k/v keyboard navigation
- [ ] Settings -> Appearance exposes Text size, Density, and an optional warm-dark reading variant persisted locally, with a reduced-motion-safe circular view transition on Light/Dark switch
- [ ] Initial gzipped JS bundle stays within the 150 KB budget and unit/E2E checks cover DiffView controls and appearance persistence

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
