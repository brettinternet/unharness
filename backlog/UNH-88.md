---
id: UNH-88
title: Reclaim initial JS bundle headroom ahead of Live Voice and multi-agent UI
status: done
priority: high
labels: [pwa, perf, housekeeping]
milestone: m6-live-voice
related: [UNH-57, UNH-75, UNH-77]
rank: 1h
created: 2026-12-17T20:17:39Z
updated: 2026-12-17T21:18:08Z
---

The production initial JS bundle is currently `146.52 KB` gzip (`150,035 B / 153,600 B` — only `3.48 KB` of headroom under the `150 KB` budget in `docs/architecture.md` §4), with seven client-touching items left before public release (UNH-75, UNH-77..UNH-80, UNH-69, UNH-25), each adding eagerly imported `@unharness/protocol` Zod schemas and shell/store wiring. Reclaim meaningful headroom ahead of UNH-75 (following the UNH-57 pattern).

### Verified Entry-Chunk Culprits (`dist/assets/index-*.js.map`)

- **Ineffective dynamic import:** Vite warns that `apps/web/src/lib/session-actions.ts` (`4.3 KB`) is dynamically imported by 5 modules (`Composer.tsx`, `Shell.tsx`, `useArtifactNavigation.ts`, `useThreadScrollWindow.ts`, `useThreadSearch.ts`) while statically imported by `Dock.tsx` and `queued-followups.ts`, keeping it pinned in the entry chunk.
- **Interaction-only modules on the cold-start path:** `SessionSwitcher.tsx` (`10.1 KB`), `outbox.ts` (`14.4 KB`), `useThreadSearch.ts` (`8.3 KB`), `attachment-helpers.ts` (`6.0 KB`), `queued-followups.ts` (`5.3 KB`), `useArtifactCardActions.ts` (`3.8 KB`), and composer feature helpers (`ComposerPlusMenu.tsx`, `ComposerCommandPalette.tsx`, `composer-paste.ts`, `composer-quotes.ts`, `composer-history.ts`, ~`20 KB` raw combined) are not needed to paint a cached thread on cold start.
- **Protocol schema tree-shaking / split:** verify whether feature-specific Zod schemas from `@unharness/protocol` can be imported behind lazy feature chunks so future protocol additions (Live Voice, session options, plans, bridge metadata) do not grow the entry bundle linearly.

### Approach

- Eliminate the `session-actions.ts` static/dynamic split conflict so Vite emits zero `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings.
- Move interaction-only drawer/composer/search/outbox paths behind dynamic imports alongside their lazy UI surfaces, keeping cached thread cold-start first paint immediate.
- Keep the `150 KB` gzip budget enforced in `apps/web/scripts/check-bundle.ts` without weakening any check.

## Acceptance criteria

- [x] Initial gzipped JS bundle reported by `task check:web-bundle` drops below 130 KB gzip (reclaiming at least 16 KB of headroom under the 150 KB budget)
  Evidence: task check:web-bundle reported Initial JS bundle: 126.04 KB gzip (129063 B / budget 153600 B, 428.33 KB raw), down from 146.52 KB gzip (20.48 KB reclaimed, 3.96 KB below 130 KB target).

- [x] `bun run --cwd apps/web build` emits zero `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings (including resolving the `src/lib/session-actions.ts` split)
  Evidence: bun run --cwd apps/web build completed cleanly with zero [INEFFECTIVE_DYNAMIC_IMPORT] warnings; src/lib/session-actions.ts is now emitted as its own lazy chunk (2.31 KB / 0.82 KB gzip).

- [x] Cold-start cached thread first paint, drawer/switcher, composer features, search, and offline outbox pass all unit and Playwright E2E checks with no regressions
  Evidence: task test (77 protocol + 184 web + 22 reference-server = 283 pass, 0 fail) and task e2e (44 pass, 0 fail across 16 Playwright E2E files including cold-start, session-switcher, composer-and-keyboard, thread-search, attachments, and offline-resume) all passed.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit f38a916 (security, biome/shellcheck, prettier, typecheck, contract, check:web-bundle 126.04 KB gzip, backlog, 283 unit tests, 44 E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD criteria checked with explicit verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat confirms zero test files were modified, deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Internal code-splitting and zero-Zod helper extraction only; no user-visible behavior or USP protocol contract changes (task check:contract passed with zero drift).
