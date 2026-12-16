---
id: UNH-65
title: Surface compact tool outcome chips and configurable live thinking visibility in ActivityLine
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T22:34:25Z
---

Make collapsed and expanded activity stretches faster to scan without breaking the calm one-line-per-stretch rule:
- Compact step outcome chips: extract and display concise outcome metadata on tool steps in ActivityLine (such as diff +12 -3 counts, match counts, or non-zero exit codes) alongside duration when present in tool summaries or outputs.
- Configurable thinking visibility: add a client-local Thinking display preference (Off / Folded / Open, defaulting to calm Folded/Off behavior) so users can optionally watch live streaming reasoning above the active line or keep finished thinking tucked behind a single disclosure, persisting the preference per browser.

## Acceptance criteria

- [ ] ActivityLine displays compact parsed outcome chips (e.g., line deltas, match counts, exit codes) on tool steps when structured or recognizable summary data is available, without cluttering plain steps
- [ ] Users can switch live and settled thinking visibility between Off, Folded, and Open in Settings (persisted per browser) without regressing the default calm collapsed activity line
- [ ] Unit tests cover outcome chip extraction across representative tool outputs and all three thinking visibility modes

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
