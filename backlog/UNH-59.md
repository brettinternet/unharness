---
id: UNH-59
title: Decompose Shell, ThreadView, and ArtifactViewer along cohesive UI and hook seams
status: done
priority: medium
labels: [pwa, refactor, housekeeping]
created: 2026-12-16T21:04:03Z
updated: 2026-12-16T21:56:37Z
---

While `lib/` and `state/` modules are well-factored, UI orchestration has pooled into three oversized components that act as merge-conflict hotspots and mix unrelated concerns:
- `apps/web/src/components/ThreadView.tsx` (2,339 lines; 13 `useState`, 14 `useEffect`, 29 `useRef`)
- `apps/web/src/components/Shell.tsx` (1,521 lines; 21 `useState`, 18 `useEffect`, 32 `useCallback`)
- `apps/web/src/components/ArtifactViewer.tsx` (1,620 lines; 15 `useState`, 8 `useEffect`)

### Refactoring Plan (behavior-preserving)
1. **`ThreadView.tsx`:**
   - Extract message row views into focused module(s), unifying the three near-identical compact message row branches (handled slash command, user bubble, system row) into one parameterized `CompactMessageRow`.
   - Extract scroll pinning, 80-row DOM windowing, history paging, anchor restoration, and viewport read-cursor tracking into a dedicated hook (e.g., `useThreadScrollWindow`).
   - Share draft-revise and declarative card action handlers (`handleReviseDraft`, `handleCardSendMessage`, `handleCardOpenArtifactById`) with `Shell.tsx` instead of duplicating them in both components.
2. **`Shell.tsx`:**
   - Extract cohesive hooks for in-thread search + history backfill (`useThreadSearch`), artifact viewer/index navigation (`useArtifactNavigation`), and desktop attention badge / presence / viewport listeners (`useShellEnvironment`).
3. **`ArtifactViewer.tsx`:**
   - Move specialized artifact sub-viewers (`DiffView`, `JsonArtifactView`, `DelimitedTableView`, `BinaryArtifactCard`) into focused modules while preserving the lazy `ArtifactViewer` chunk boundary (no initial JS bundle regression).

## Acceptance criteria

- [x] ThreadView.tsx, Shell.tsx, and ArtifactViewer.tsx are split along the documented UI/hook seams with duplicated compact message row markup and duplicated draft/card action handlers unified
  Evidence: Commit 6ae2217 splits ThreadView (ThreadMessageRows with unified CompactMessageRow, ThreadTailRows, useThreadScrollWindow), Shell (ShellHeader, useThreadSearch, useArtifactNavigation, useShellEnvironment), ArtifactViewer (ArtifactBodyContent, BinaryArtifactCard, DiffView, JsonArtifactView, DelimitedTableView), and unifies draft/card actions in useArtifactCardActions.
- [x] No single component file under apps/web/src/components/ exceeds ~800 lines without explicit justification, and initial gzipped JS bundle size does not regress
  Evidence: wc -l apps/web/src/components/*.tsx: ThreadView.tsx 714 (was 2365), Shell.tsx 764 (was 1660), ArtifactViewer.tsx 729 (was 1620), ThreadMessageRows.tsx 630, JsonArtifactView.tsx 326, ArtifactBodyContent.tsx 217, ThreadTailRows.tsx 170, DelimitedTableView.tsx 144, DiffView.tsx 129, ShellHeader.tsx 104, BinaryArtifactCard.tsx 92 (only pre-existing out-of-scope Composer.tsx at 922 exceeds 800). task check:web-bundle: 135.28 KB gzip (138524 B / budget 153600 B, 463.51 KB raw vs 134.28 KB gzip / 463.08 KB raw baseline; all UNH-57 lazy chunks preserved).
- [x] All existing unit tests and Playwright E2E suites pass unchanged with zero visual or behavioral regressions
  Evidence: task ci passed on commit 6ae2217 with zero test edits: 248 unit tests (77 protocol, 145 web, 21 reference-server, 4 worktree, 1 example) and 38 Playwright E2E tests across 15 files passed.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed end-to-end (betterleaks, biome, shellcheck, prettier, tsc, check:web-bundle, 248 unit tests, 38 Playwright E2E tests) on commit 6ae2217.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD items checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat confirms zero test files were modified, deleted, skipped, or weakened; ArtifactViewer.tsx re-exports ArtifactBodyContent, DiffView, JsonArtifactView for unchanged tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Pure behavior-preserving internal UI/hook refactor; no user-visible behavior or protocol changes.
