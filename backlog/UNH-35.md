---
id: UNH-35
title: Add lazy syntax highlighting and Markdown completeness for code blocks, lists, callouts, and tables
status: todo
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T02:28:01Z
---

Upgrade the thread and artifact Markdown renderer to match modern LLM clients while preserving the 150 KB initial JS gzip budget and strict zero-raw-HTML / zero-remote-request invariants (docs/architecture.md §4, docs/security.md §5). Lazy-load syntax highlighting on demand for fenced code blocks and JSON artifacts with light/dark CSS-variable tokens, add code block word-wrap and tall-block collapse controls, and close Markdown parsing gaps for nested lists, GFM task lists, callouts, and tables.

## Acceptance criteria

- [ ] Fenced code blocks and json artifacts syntax-highlight via a lazy-loaded chunk (initial JS gzip stays under 150 KB) using theme-aware CSS tokens for light and dark modes
- [ ] Code blocks include a word-wrap toggle and collapse tall snippets (>40 lines) with an explicit expand control so long outputs do not bury mobile threads
- [ ] apps/web/src/lib/markdown.ts supports nested ordered/unordered lists, GFM task lists (- [ ] / - [x]), GitHub-style callouts (> [!NOTE], > [!WARNING], > [!TIP]), and table column alignment with a Copy as CSV/TSV action and mobile horizontal-scroll affordance
- [ ] Zero raw HTML pass-through and zero remote requests remain strictly enforced; unit tests (apps/web/src/__tests__/markdown.test.ts), bundle check, and docs/design.md are updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
