---
id: UNH-61
title: Add composer long-paste folding, sent-message history, and layered quote blocks
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:59:13Z
---

Elevate daily steering in the composer without leaving a plain <textarea> (keeping native undo, IME, and voice dictation intact), while extracting focused composer helpers/subcomponents so Composer.tsx shrinks rather than grows:
- Long-paste folding: pasting more than 20 lines collapses into an inline placeholder such as [Pasted text #1 · 240 lines] in the draft (persisted per session across reloads), expands transparently on send, and restores cleanly on undo if accidentally deleted. Reuse the chip strip above the textarea (alongside AttachmentChips) to show a compact chip per folded paste (Pasted #1 · 240 lines) with one-tap/click in-place Expand (replacing the inline placeholder with its raw text for inspection/trimming, undoable via Cmd/Ctrl+Z) and × removal (removing both chip and placeholder), plus double-click on the inline placeholder on desktop—with zero extra helper copy.
- Sent-message history: ArrowUp/ArrowDown at textarea boundaries steps through prior prompts sent from this browser in the active session (restoring the unsent draft when stepping back down), and Ctrl+R opens an incremental client-local search over recent sent prompts (bounded storage, cleared on unpair).
- Layered quote blocks: render passages inserted via the selection Quote pill behind the transparent textarea as distinct tinted blocks with per-quote × remove controls, support stacking multiple quotes in one reply, and make Backspace directly below a quote arm it on first press and remove the whole quote on second press.

## Acceptance criteria

- [x] Pasting >20 lines folds into a readable placeholder with an above-composer chip that supports one-tap/click (and desktop double-click) in-place unfolding for review/editing, persists across reloads, expands in full on send, and supports undo recovery
  Evidence: bun test apps/web/src/__tests__/composer-features.test.ts e2e/composer-and-keyboard.test.ts (passed): verified >20-line paste folding, Pasted #1 chip Expand + × removal, desktop double-click unfold, Cmd/Ctrl+Z undo recovery for expand & delete, reload persistence, and full wire expansion on send.
- [x] ArrowUp/ArrowDown recalls per-session sent prompts while preserving the active draft, and Ctrl+R filters recent sent prompts locally
  Evidence: bun test apps/web/src/__tests__/composer-features.test.ts e2e/composer-and-keyboard.test.ts (passed): verified ArrowUp/ArrowDown boundary recall preserving unsent draft, Ctrl+R incremental local search, bounded storage, and unpair purge.
- [x] Quoted passages from the selection Quote pill render as distinct removable blocks inside the composer, stack cleanly, and delete cleanly with two-step Backspace without breaking undo, IME, or voice dictation
  Evidence: bun test apps/web/src/__tests__/composer-features.test.ts e2e/composer-and-keyboard.test.ts (passed): verified selection Quote pill + stacked quote blocks rendered behind transparent textarea with per-quote × removal, two-step Backspace arm/delete, and native undo intact.
- [x] Composer logic is extracted into focused helpers/components with zero initial JS bundle budget regression and unit/E2E coverage for paste folding, history recall, and quote removal
  Evidence: wc -l Composer.tsx shrank 922->719 via extracted helpers/components; bun run apps/web/scripts/check-bundle.ts passed at 138.70 KB gzip (<150 KB budget) with lazy FoldedPasteChips, ComposerHistorySearch, and ComposerQuoteLayer chunks; unit + E2E suites passed.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit a854997 (153 web unit tests, 21 reference-server tests, 40 E2E tests across 15 files, biome/prettier/typecheck/bundle/backlog checks all green).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete command + result evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; added 5 unit tests and 1 comprehensive E2E test.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md (§5 Composer & §11 Keyboard) and SettingsView.tsx desktop Shortcuts list in commit a854997.
