---
id: UNH-38
title: Render LaTeX math (MathML) and Mermaid diagrams safely via lazy chunks
status: todo
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T02:28:14Z
---

Support math formulas and Mermaid diagrams in Markdown prose and artifacts without breaking Unharness security or bundle budgets (docs/security.md §5, docs/architecture.md §4). Render LaTeX via native browser MathML (zero bundled font files, accessible to screen readers) and render Mermaid diagrams offscreen to Blob URLs displayed strictly through <img src="blob:..."> with tap-to-lightbox zoom and download.

## Acceptance criteria

- [ ] Inline ($...$) and block ($$...$$) LaTeX expressions render via a lazy-loaded MathML generator (zero remote or bundled font assets, zero raw HTML injection) only when math delimiters are present
- [ ] Fenced mermaid blocks lazy-load Mermaid, convert rendered SVG output into a Blob URL, and display strictly through <img src="blob:..."> (never inline <svg>) with tap-to-lightbox zoom and download and graceful source fallback on syntax error
- [ ] Initial JS bundle stays strictly under 150 KB gzipped (task check:bundle), and unit + E2E tests verify safe rendering, strict CSP/no-inline-SVG invariants, and lightbox interaction alongside docs/design.md updates

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
