---
id: UNH-65
title: Surface compact tool outcome chips and configurable live thinking visibility in ActivityLine
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T23:04:48Z
---

Make collapsed and expanded activity stretches faster to scan without breaking the calm one-line-per-stretch rule:
- Compact step outcome chips: extract and display concise outcome metadata on tool steps in ActivityLine (such as diff +12 -3 counts, match counts, or non-zero exit codes) alongside duration when present in tool summaries or outputs.
- Configurable thinking visibility: add a client-local Thinking display preference (Off / Folded / Open, defaulting to calm Folded/Off behavior) so users can optionally watch live streaming reasoning above the active line or keep finished thinking tucked behind a single disclosure, persisting the preference per browser.

## Acceptance criteria

- [x] ActivityLine displays compact parsed outcome chips (e.g., line deltas, match counts, exit codes) on tool steps when structured or recognizable summary data is available, without cluttering plain steps
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts passed (19/19): extractStepOutcomeChips parses diff +N -M/diffstat/hunks, match/result/file counts, and non-zero exit codes from structured JSON and text summaries without cluttering plain steps; ActivityLine renders chips alongside duration on single-step and expanded multi-step tool rows.
- [x] Users can switch live and settled thinking visibility between Off, Folded, and Open in Settings (persisted per browser) without regressing the default calm collapsed activity line
  Evidence: bun test apps/web/src/__tests__/theme.test.ts apps/web/src/__tests__/timeline-and-thread.test.ts passed (24/24): SettingsView exposes Thinking Off/Folded/Open persisted in localStorage via unharness:thinking-visibility (default Folded), ActivityLine hides thinking in Off, keeps calm collapsed behavior in Folded, and streams live thinking above the active line / opens settled thinking in Open.
- [x] Unit tests cover outcome chip extraction across representative tool outputs and all three thinking visibility modes
  Evidence: bun test apps/web/src/__tests__/timeline-and-thread.test.ts apps/web/src/__tests__/theme.test.ts passed (24/24, 223 expect calls) covering outcome chip extraction across representative tool outputs and all three thinking visibility modes.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit b1e423e (web 156/156, reference-server 21/21, e2e 40/40, biome, prettier, typecheck, schemas, backlog, vite build).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with --evidence naming verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff b1e423e^..b1e423e only added new unit tests in theme.test.ts and timeline-and-thread.test.ts; zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated (§3 Thread and §10 Visual Direction) to document ActivityLine compact outcome chips and Settings -> Appearance Thinking (Off / Folded / Open) preference.
