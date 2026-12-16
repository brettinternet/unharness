---
id: UNH-46
title: Filter raw tool-output dumps from default Artifacts index and add session Links tab
status: todo
priority: high
blocked_by: [UNH-42, UNH-44, UNH-45]
created: 2026-12-16T03:56:18Z
updated: 2026-12-16T03:56:18Z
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

- [ ] Raw tool-output overflow artifacts referenced only by activity/tool steps (e.g. `web_search output` JSON) are excluded from the default Artifacts index while remaining openable from their expanded activity step.
- [ ] `buildSessionLinkIndex` extracts and deduplicates safe `http:`/`https:` links from settled messages newest-first with label, host, stripped `displayHost`, and `rowKey`.
- [ ] `ArtifactIndexSheet` displays Artifacts and Links tabs (with filter, direct external open, and `Jump` to message row) behind the existing single `LayersIcon` header trigger.
- [ ] Unit tests in `apps/web/src/__tests__/artifacts.test.ts` cover tool-output exclusion, link extraction/dedup/filtering, and sheet behavior, and `docs/design.md` is updated.

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
