---
id: UNH-7
title: Build 60fps virtualized Streaming Thread Renderer with collapsible tool and subagent pills
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-pwa
blocked_by: [UNH-5]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T21:36:41Z
---

Implement the prose-first conversation timeline using TanStack Virtual, `requestAnimationFrame` delta batching, memoized finalized Markdown blocks (zero raw HTML, safe URL schemes only), and compact single-line collapsible pills for thinking blocks, Tier-1 tool calls, and deep-worker/subagent progress.

## Acceptance criteria

- [ ] Token and thinking deltas batch via `requestAnimationFrame` and only re-parse the active streaming tail block while finalized blocks stay memoized
- [ ] Virtualized scrolling keeps sticky-to-bottom behavior during streaming and immediately yields when the user scrolls up
- [ ] Markdown renderer strips raw HTML and unsafe URL schemes (`javascript:`, `data:`), verified by XSS regression tests

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
