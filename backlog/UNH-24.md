---
id: UNH-24
title: Choose a license and add LICENSE
status: done
priority: medium
labels: [setup]
milestone: m4-cutover
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T23:38:19Z
---

The repository has no LICENSE file, so nothing here is open in the legal sense yet. Choose a license for the client and for the protocol specification (the README criticizes non-MIT dependencies, which suggests MIT or Apache-2.0) and add it before the project is announced or the protocol package is published. This needs the owner's decision.

## Acceptance criteria

- [x] `LICENSE` exists at the repository root and every `package.json` names the same license
  Evidence: Verified root LICENSE contains MIT License text (head -n 5 LICENSE) and all 4 package.json files (package.json, apps/web/package.json, packages/protocol/package.json, packages/reference-server/package.json) set "license": "MIT" via rg -n 'license' --glob 'package.json' --glob '!node_modules/**'.
- [x] `README.md` states the license
  Evidence: Verified README.md includes a ## License section stating MIT License with link to LICENSE via rg -n -C 2 'MIT License' README.md.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on final commit 92165e8 (betterleaks 0 leaks, biome 17 files clean, shellcheck clean, prettier clean, tsc --noEmit and workspace typechecks exit 0, bl check 0 findings, bun test scripts 4/4 pass, workspace tests exit 0).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: Both acceptance criteria checked with concrete verification commands and results via bl ac UNH-24 check.
- [x] No test was deleted, skipped, or weakened
  Evidence: No tests modified; git diff --stat 92165e8~1..92165e8 touches only LICENSE, README.md, and the 4 package.json files; scripts/worktree.test.ts 4/4 pass.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Added ## License section to README.md in commit 92165e8 stating the MIT license for Unharness and the USP specification.
