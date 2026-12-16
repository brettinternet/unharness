---
id: UNH-59
title: Decompose Shell, ThreadView, and ArtifactViewer along cohesive UI and hook seams
status: todo
priority: medium
labels: [pwa, refactor, housekeeping]
created: 2026-12-16T21:04:03Z
updated: 2026-12-16T21:04:03Z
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

- [ ] ThreadView.tsx, Shell.tsx, and ArtifactViewer.tsx are split along the documented UI/hook seams with duplicated compact message row markup and duplicated draft/card action handlers unified
- [ ] No single component file under apps/web/src/components/ exceeds ~800 lines without explicit justification, and initial gzipped JS bundle size does not regress
- [ ] All existing unit tests and Playwright E2E suites pass unchanged with zero visual or behavioral regressions

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
