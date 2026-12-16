---
id: UNH-35
title: Add lazy syntax highlighting and Markdown completeness for code blocks, lists, callouts, and tables
status: done
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T02:46:24Z
---

Upgrade the thread and artifact Markdown renderer to match modern LLM clients while preserving the 150 KB initial JS gzip budget and strict zero-raw-HTML / zero-remote-request invariants (docs/architecture.md §4, docs/security.md §5). Lazy-load syntax highlighting on demand for fenced code blocks and JSON artifacts with light/dark CSS-variable tokens, add code block word-wrap and tall-block collapse controls, and close Markdown parsing gaps for nested lists, GFM task lists, callouts, and tables.

## Acceptance criteria

- [x] Fenced code blocks and json artifacts syntax-highlight via a lazy-loaded chunk (initial JS gzip stays under 150 KB) using theme-aware CSS tokens for light and dark modes
  Evidence: task check:web-bundle passed: initial JS 138.33 KB gzip (141655 B < 150 KB budget), lazy chunk /assets/highlight-BFAC7eSy.js 3.13 KB gzip; e2e/markdown-injection.test.ts verified lazy chunk fetch and [data-token] highlighting on fenced code blocks and JSON artifacts using light/dark --syntax-* tokens in tokens.css.
- [x] Code blocks include a word-wrap toggle and collapse tall snippets (>40 lines) with an explicit expand control so long outputs do not bury mobile threads
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts (14 pass) and e2e/markdown-injection.test.ts (2 pass) verified word-wrap toggle (data-testid=wrap-code-button, data-code-wrapped) and >40-line collapse (45 lines collapsed with Show all 45 lines expand button; 40 lines uncollapsed).
- [x] apps/web/src/lib/markdown.ts supports nested ordered/unordered lists, GFM task lists (- [ ] / - [x]), GitHub-style callouts (> [!NOTE], > [!WARNING], > [!TIP]), and table column alignment with a Copy as CSV/TSV action and mobile horizontal-scroll affordance
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts and e2e/markdown-injection.test.ts verified nested ordered/unordered lists, GFM task lists (- [ ] / - [x]), GitHub-style callouts (> [!NOTE], > [!WARNING], > [!TIP]), and table column alignment with Copy CSV/TSV (RFC 4180) and mobile horizontal-scroll fade.
- [x] Zero raw HTML pass-through and zero remote requests remain strictly enforced; unit tests (apps/web/src/__tests__/markdown.test.ts), bundle check, and docs/design.md are updated
  Evidence: task ci passed: zero raw HTML pass-through and zero remote requests verified across markdown.test.ts and e2e/markdown-injection.test.ts (externalRequests=[]); apps/web/scripts/check-bundle.ts updated to assert lazy highlight chunk split; docs/design.md §3 updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit ba866b1 (security, biome, shellcheck, prettier, tsc, check:contract, check:web-bundle, check:backlog, 4 worktree tests, 167 package tests, 22 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: No existing tests were deleted, skipped, or weakened; added unit tests in apps/web/src/__tests__/markdown.test.ts and browser E2E test in e2e/markdown-injection.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §3 with lazy syntax highlighting, code block wrap/collapse controls, and Markdown completeness (nested lists, task lists, callouts, aligned CSV/TSV scrollable tables).

## Summary

Added zero-dependency lazy-loaded syntax highlighting (apps/web/src/lib/highlight.ts, HighlightedCode.tsx) with light/dark CSS tokens for fenced code blocks and JSON artifacts (ArtifactViewer, InlineArtifactPreview), code block word-wrap toggle and >40-line collapse/expand controls, Markdown parser/renderer support for nested ordered/unordered lists, GFM task lists, GitHub-style callouts (> [!NOTE], > [!WARNING], > [!TIP]), and column-aligned tables with Copy CSV/TSV and mobile horizontal-scroll affordance. Updated check-bundle.ts, markdown.test.ts, e2e/markdown-injection.test.ts, and docs/design.md. Verified with task ci on commit ba866b1.
