---
id: UNH-7
title: Build 60fps virtualized Streaming Thread Renderer with collapsible tool and subagent pills
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-pwa
blocked_by: [UNH-5]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:01:28Z
---

Implement the prose-first conversation timeline using TanStack Virtual, `requestAnimationFrame` delta batching, memoized finalized Markdown blocks (zero raw HTML, safe URL schemes only, no remote images), and compact single-line collapsible pills for thinking blocks, Tier-1 tool calls, and deep-worker/subagent progress. Render live drafts from deltas and `message.partial`, replace them in place with the durable `message.created`, label proactive and scheduled messages by origin, and page older history from `GET /v1/sessions/:id/history`.

## Acceptance criteria

- [ ] Token and thinking deltas batch via `requestAnimationFrame` and only re-parse the active streaming tail block while finalized blocks stay memoized
- [ ] Virtualized scrolling keeps sticky-to-bottom behavior during streaming and immediately yields when the user scrolls up
- [ ] Markdown renderer strips raw HTML and unsafe URL schemes (`javascript:`, `data:`) and renders remote images as inert links, verified by XSS and exfiltration regression tests

- [ ] Scrolling up pages older history, and reopening mid-answer renders `message.partial` content without duplicating the final message

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
