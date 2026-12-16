---
id: UNH-46
title: Filter raw tool-output dumps from default Artifacts index and add session Links tab
status: done
priority: high
blocked_by: [UNH-42, UNH-44, UNH-45]
created: 2026-12-16T03:56:18Z
updated: 2026-12-16T04:29:34Z
---

Make the session index sheet genuinely useful for referencing artifacts and shared links without raw JSON clutter or header bloat:
1. Exclude raw tool-output overflow artifacts (artifacts referenced only by `activity` / `tool.completed` steps, such as `web_search output` JSON dumps) from the default Artifacts list in `buildSessionArtifactIndex` / `ArtifactIndexSheet`. Keep them directly openable via the `Open ...` button inside their expanded `ActivityLine` step. User-facing artifacts attached to `message` rows (images, SVGs, diffs, markdown, HTML, drafts, etc.) continue to appear in Artifacts.
2. Add client-side `buildSessionLinkIndex(rows)` in `apps/web/src/lib/artifact-index.ts` that extracts safe `http:` / `https:` links from settled message Markdown (reusing `splitMarkdownBlocks` / `parseMarkdownBlock`), deduplicates by `href` keeping newest occurrence, and returns `{ href, host, displayHost, label, rowKey, seq }` ordered newest-first.
3. Upgrade `ArtifactIndexSheet` into a unified Artifacts & Links sheet behind the existing single quiet header trigger (`LayersIcon` + combined count when `artifacts.length + links.length > 0`, no extra header buttons or ellipsis menu):
   - Show clean segmented tabs (`Artifacts (N)` / `Links (M)`) when both have items, or show whichever category has items directly (defaulting to Artifacts when present, else Links).
   - Each Link row opens the external URL safely (`target="_blank" rel="noopener noreferrer nofollow"`) with readable label + clean stripped `displayHost` pill + `Jump` button to scroll to its message row in the thread.
   - The filter input filters the active tab (title/kind/mime for Artifacts; label/host/href for Links).
4. Update `Shell.tsx`, `SessionSwitcher.tsx` (nav footer + `Cmd+K` palette), `apps/web/src/__tests__/artifacts.test.ts`, and `docs/design.md` to match.

Scope: `apps/web/src/lib/artifact-index.ts`, `apps/web/src/components/ArtifactIndexSheet.tsx`, `apps/web/src/components/Shell.tsx`, `apps/web/src/components/SessionSwitcher.tsx`, `apps/web/src/__tests__/artifacts.test.ts`, `docs/design.md`.

## Acceptance criteria

- [x] Raw tool-output overflow artifacts referenced only by activity/tool steps (e.g. `web_search output` JSON) are excluded from the default Artifacts index while remaining openable from their expanded activity step.
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (21 pass, 0 fail): excludes activity-only tool-output artifacts from buildSessionArtifactIndex while keeping them openable via ActivityLine.
- [x] `buildSessionLinkIndex` extracts and deduplicates safe `http:`/`https:` links from settled messages newest-first with label, host, stripped `displayHost`, and `rowKey`.
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (21 pass, 0 fail): buildSessionLinkIndex extracts safe http/https links from settled message Markdown, strips www. via formatDisplayHost, deduplicates by href keeping newest occurrence, and orders newest-first.
- [x] `ArtifactIndexSheet` displays Artifacts and Links tabs (with filter, direct external open, and `Jump` to message row) behind the existing single `LayersIcon` header trigger.
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (21 pass) & task ci (36/36 e2e pass, initial JS bundle 147.53 KB gzip < 150 KB): ArtifactIndexSheet renders segmented Artifacts/Links tabs with per-tab filtering, safe external links, displayHost pill, and Jump behind the single LayersIcon trigger.
- [x] Unit tests in `apps/web/src/__tests__/artifacts.test.ts` cover tool-output exclusion, link extraction/dedup/filtering, and sheet behavior, and `docs/design.md` is updated.
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (21 pass, 0 fail) & docs/design.md §2 updated and formatted cleanly in commit 015988c.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 015988c (check:web-bundle 147.53 KB gzip, protocol 69/69, web 124/124, reference-server 17/17, e2e 36/36).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and pass counts.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms 3 new tests added in apps/web/src/__tests__/artifacts.test.ts and 0 tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §2 in commit 015988c to document the unified Artifacts & Links index and tool-output exclusion.
