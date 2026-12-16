---
id: UNH-57
title: Reclaim initial JS bundle headroom by fixing eager feature-module imports
status: done
priority: high
labels: [pwa, perf, housekeeping]
created: 2026-12-16T21:03:47Z
updated: 2026-12-16T21:38:20Z
---

The production initial JS bundle is at 149.24 KB / 150 KB gzip (779 bytes of headroom), meaning the next minor web change risks failing `task check:web-bundle` and CI.

### Root Cause
Several modules whose UI is already lazy-loaded are pulled statically into the entry chunk (`index-*.js`) by tiny utility imports:
- `Composer.tsx` imports `mergeTranscriptIntoDraft` from `lib/voice.ts`, dragging 632 lines of MediaRecorder/AudioContext/WakeLock code into initial JS.
- `App.tsx` imports `consumeOpenTargetFragment` from `lib/push.ts`, dragging 348 lines of Web Push/VAPID/AES-GCM setup code into initial JS.
- `Shell.tsx` eagerly imports `lib/artifact-index.ts` and `lib/search.ts`, and `ThreadView.tsx` eagerly imports `lib/search-highlight.ts`, even though `ArtifactIndexSheet` and `ThreadSearchBar` are lazy-loaded.
- `lib/artifacts.ts` (517 lines) mixes small boot-path helpers (`formatByteSize`, `buildDraftRevisePrompt`, cache clearing) with fetch/ETag/diff/mailto/draft logic.

### Approach
- Split tiny boot-path helpers (e.g., `open-target` fragment parsing, transcript-draft merge, byte-size formatting) from heavy feature modules or dynamically import feature logic alongside its lazy UI.
- Verify no cold-start regression on cached thread first paint.

## Acceptance criteria

- [x] Initial gzipped JS bundle reported by task check:web-bundle drops below 135 KB gzip (reclaiming at least 15 KB of headroom under the 150 KB budget)
  Evidence: Rebased onto main (7bd9f48) as commit afa12fb; task check:web-bundle -> Initial JS bundle: 134.28 KB gzip (137505 B / budget 153600 B, 463.08 KB raw), 15.72 KB headroom under 150 KB
- [x] lib/voice.ts, lib/push.ts (Web Push subscription/crypto), lib/artifact-index.ts, lib/search.ts, and lib/search-highlight.ts are excluded from the initial entry JS chunk
  Evidence: vite build --sourcemap + jq .sources[] on dist/assets/index-*.js.map confirmed lib/voice.ts, lib/push.ts, lib/artifact-index.ts, lib/search.ts, and lib/search-highlight.ts are excluded from entry chunk
- [x] Cold-start cached thread rendering, voice recording, push setup, in-thread search, and artifact index continue to pass all unit and Playwright E2E checks
  Evidence: task test (4 worktree + 77 protocol + 145 web + 20 reference-server = 246 pass, 0 fail) and task e2e (38/38 Playwright E2E pass across 15 files including cold-start, voice, push, search, artifact index)

## Definition of done

- [x] task ci passes on the final commit
  Evidence: Rebased commit afa12fb onto main (7bd9f48), keeping canonical apps/web/src/lib/format.ts (formatByteSize) and @unharness/protocol (generateUuidV7); full task ci passed (security, Biome, ShellCheck, Prettier, TypeScript, contract, backlog, bundle check, 246/246 unit tests, 38/38 Playwright E2E tests); AC2 sourcemap check verified all 5 modules excluded from entry chunk
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with exact commands and observed results
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; only import paths updated in voice.test.ts and home-backend.test.ts for moved API helpers
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Internal code-splitting refactor only; no user-visible behavior or protocol changes
