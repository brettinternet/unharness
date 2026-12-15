---
id: UNH-28
title: Polish thread visual hierarchy, code block copy bar, quiet message actions, and unified SVG iconography
status: done
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:16Z
updated: 2026-12-15T23:18:00Z
---

Elevate the Unharness thread and surface polish to match modern AI chat ergonomics (Claude, ChatGPT, Apple HIG) while keeping the bundle well under 150 KB gzipped and zero external icon dependencies. Refine neutral surfaces and translucent hairline borders in `tokens.css`, introduce a shared lightweight `Icons.tsx` (1.75px SF-Symbols-inspired inline SVGs replacing raw `×`, `▸`, `▾` text glyphs), add a language + Copy header bar to Markdown code blocks, add a whisper-quiet action strip (Copy + formatted timestamp) below settled assistant messages, and add a reduced-motion-safe active breathing dot for running activity lines.

## Acceptance criteria

- [x] Shared `Icons.tsx` replaces raw text glyphs (`×`, `▸`, `▾`) across thread, activity line, approval cards, dock, dialogs, and artifact viewer with zero new runtime dependencies
  Evidence: Shared zero-dependency apps/web/src/components/Icons.tsx replaces raw glyphs across ThreadView, ActivityLine, ApprovalCard, Dock, Dialogs, and ArtifactViewer; typecheck and biome pass.
- [x] Markdown fenced code blocks render a subtle header bar with optional language label and working Copy button (with brief Copied confirmation) while preserving all XSS/sanitization invariants
  Evidence: MarkdownContent renders fenced code header bar with language label and Copy/Copied button; verified by apps/web/src/__tests__/markdown.test.ts and e2e/markdown-injection.test.ts.
- [x] Settled assistant messages include a quiet Copy button and subtle timestamp derived from the durable event `ts` without visual clutter or layout shift during streaming
  Evidence: Settled assistant messages render quiet Copy + durable timestamp strip without streaming layout shift; verified by unit tests and live Playwright mobile/desktop screenshots.
- [x] Refined neutral tokens, translucent borders, rounded user bubbles, turn spacing, and reduced-motion-safe active indicator render cleanly in both light and dark modes under `task check:web-bundle`
  Evidence: Refined tokens, Tailwind v4 type scale fix, dark/light diff tokens, and reduced-motion-safe active indicator verified via task check:web-bundle and live light+dark browser screenshots.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed completely on main.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated with code block copy bar, quiet assistant actions, and visual polish.

## Summary

Added shared zero-dep Icons.tsx, Markdown fenced code block copy bar, quiet assistant message copy/timestamp actions, refined tokens, and fixed Tailwind v4 type-scale classes.
