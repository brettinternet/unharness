---
id: UNH-38
title: Render LaTeX math (MathML) and Mermaid diagrams safely via lazy chunks
status: done
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T02:59:43Z
---

Support math formulas and Mermaid diagrams in Markdown prose and artifacts without breaking Unharness security or bundle budgets (docs/security.md §5, docs/architecture.md §4). Render LaTeX via native browser MathML (zero bundled font files, accessible to screen readers) and render Mermaid diagrams offscreen to Blob URLs displayed strictly through <img src="blob:..."> with tap-to-lightbox zoom and download.

## Acceptance criteria

- [x] Inline ($...$) and block ($$...$$) LaTeX expressions render via a lazy-loaded MathML generator (zero remote or bundled font assets, zero raw HTML injection) only when math delimiters are present
  Evidence: bun run --cwd apps/web test (87/87 pass) & bun test e2e/markdown-injection.test.ts (3/3 pass): verified lazy-loaded MathML chunk (/assets/math-*.js) only fetches when math delimiters are present, renders native <math> via allowlisted React.createElement AST with zero raw HTML and zero bundled/remote fonts, ignores currency, and falls back gracefully on invalid/untrusted LaTeX.
- [x] Fenced mermaid blocks lazy-load Mermaid, convert rendered SVG output into a Blob URL, and display strictly through <img src="blob:..."> (never inline <svg>) with tap-to-lightbox zoom and download and graceful source fallback on syntax error
  Evidence: bun run --cwd apps/web test (87/87 pass) & bun test e2e/markdown-injection.test.ts (3/3 pass): verified fenced mermaid blocks lazy-load /assets/mermaid-*.js, render offscreen, sanitize SVG, display strictly via <img src='blob:...'> with zero inline <svg>, open MediaLightbox with zoom/fit toggle, blob download, focus trap, and Esc close without stopping active runs, and fall back gracefully to source on syntax error.
- [x] Initial JS bundle stays strictly under 150 KB gzipped (task check:bundle), and unit + E2E tests verify safe rendering, strict CSP/no-inline-SVG invariants, and lightbox interaction alongside docs/design.md updates
  Evidence: bun run --cwd apps/web check:bundle passed with Initial JS 141.93 KB gzip (<150 KB budget), lazy highlight/math/mermaid chunks verified outside initial JS, zero bundled fonts; unit + E2E tests pass verifying strict CSP, no-inline-SVG, and lightbox interaction; docs/design.md §3 updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 37f63b9 (biome, prettier, typecheck, schema check, bundle check 141.93 KB gzip, backlog check, 177 unit tests, 25/25 E2E tests across 12 files).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: No test deleted, skipped, or weakened; added 4 unit tests in apps/web/src/__tests__/markdown.test.ts and 1 E2E test in e2e/markdown-injection.test.ts (plus fixed pre-existing simulator keyword race in e2e/approval-race.test.ts).
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §3 Thread to document lazy native MathML and lazy Mermaid Blob <img> + lightbox + syntax-error fallback behavior.

## Summary

Implemented lazy-loaded LaTeX MathML (via Temml allowlisted MathML React AST, zero raw HTML, zero fonts) and lazy-loaded Mermaid offscreen SVG -> sanitized Blob URL <img src='blob:...'> rendering with MediaLightbox zoom/download and graceful syntax-error fallback. Updated check-bundle.ts (Initial JS 141.93 KB gzip < 150 KB, lazy highlight/math/mermaid chunks verified, zero bundled fonts), vite.config.ts SW precache (entry chunks + static assets only), docs/design.md §3, and unit + E2E tests.
