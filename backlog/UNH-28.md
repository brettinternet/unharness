---
id: UNH-28
title: Polish thread visual hierarchy, code block copy bar, quiet message actions, and unified SVG iconography
status: todo
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:16Z
updated: 2026-12-15T22:51:16Z
---

Elevate the Unharness thread and surface polish to match modern AI chat ergonomics (Claude, ChatGPT, Apple HIG) while keeping the bundle well under 150 KB gzipped and zero external icon dependencies. Refine neutral surfaces and translucent hairline borders in `tokens.css`, introduce a shared lightweight `Icons.tsx` (1.75px SF-Symbols-inspired inline SVGs replacing raw `×`, `▸`, `▾` text glyphs), add a language + Copy header bar to Markdown code blocks, add a whisper-quiet action strip (Copy + formatted timestamp) below settled assistant messages, and add a reduced-motion-safe active breathing dot for running activity lines.

## Acceptance criteria

- [ ] Shared `Icons.tsx` replaces raw text glyphs (`×`, `▸`, `▾`) across thread, activity line, approval cards, dock, dialogs, and artifact viewer with zero new runtime dependencies
- [ ] Markdown fenced code blocks render a subtle header bar with optional language label and working Copy button (with brief Copied confirmation) while preserving all XSS/sanitization invariants
- [ ] Settled assistant messages include a quiet Copy button and subtle timestamp derived from the durable event `ts` without visual clutter or layout shift during streaming
- [ ] Refined neutral tokens, translucent borders, rounded user bubbles, turn spacing, and reduced-motion-safe active indicator render cleanly in both light and dark modes under `task check:web-bundle`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
