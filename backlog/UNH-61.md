---
id: UNH-61
title: Add composer long-paste folding, sent-message history, and layered quote blocks
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:34:25Z
---

Elevate daily steering in the composer without leaving a plain <textarea> (keeping native undo, IME, and voice dictation intact), while extracting focused composer helpers/subcomponents so Composer.tsx shrinks rather than grows:
- Long-paste folding: pasting more than 20 lines collapses into an inline placeholder such as [Pasted text #1 · 240 lines] in the draft (persisted per session across reloads), expands transparently on send, and restores cleanly on undo if accidentally deleted.
- Sent-message history: ArrowUp/ArrowDown at textarea boundaries steps through prior prompts sent from this browser in the active session (restoring the unsent draft when stepping back down), and Ctrl+R opens an incremental client-local search over recent sent prompts (bounded storage, cleared on unpair).
- Layered quote blocks: render passages inserted via the selection Quote pill behind the transparent textarea as distinct tinted blocks with per-quote × remove controls, support stacking multiple quotes in one reply, and make Backspace directly below a quote arm it on first press and remove the whole quote on second press.

## Acceptance criteria

- [ ] Pasting >20 lines folds into a readable placeholder that persists across reloads, expands in full on send, and supports undo recovery
- [ ] ArrowUp/ArrowDown recalls per-session sent prompts while preserving the active draft, and Ctrl+R filters recent sent prompts locally
- [ ] Quoted passages from the selection Quote pill render as distinct removable blocks inside the composer, stack cleanly, and delete cleanly with two-step Backspace without breaking undo, IME, or voice dictation
- [ ] Composer logic is extracted into focused helpers/components with zero initial JS bundle budget regression and unit/E2E coverage for paste folding, history recall, and quote removal

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
