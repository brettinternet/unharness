---
id: UNH-57
title: Reclaim initial JS bundle headroom by fixing eager feature-module imports
status: todo
priority: high
labels: [pwa, perf, housekeeping]
created: 2026-12-16T21:03:47Z
updated: 2026-12-16T21:03:47Z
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

- [ ] Initial gzipped JS bundle reported by task check:web-bundle drops below 135 KB gzip (reclaiming at least 15 KB of headroom under the 150 KB budget)
- [ ] lib/voice.ts, lib/push.ts (Web Push subscription/crypto), lib/artifact-index.ts, lib/search.ts, and lib/search-highlight.ts are excluded from the initial entry JS chunk
- [ ] Cold-start cached thread rendering, voice recording, push setup, in-thread search, and artifact index continue to pass all unit and Playwright E2E checks

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
