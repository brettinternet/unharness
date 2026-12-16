---
id: UNH-32
title: Add in-thread content search with match navigation and scroll-to-message
status: in-progress
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T00:02:01Z
updated: 2026-12-16T00:03:32Z
---

Add fast, privacy-local thread content search so users can find earlier messages, code snippets, tool outputs, and artifact titles and jump directly to them in the timeline. Support searching cached/loaded thread events (and paging/fetching older session history when needed), stepping between matches, scrolling the target message into view with a brief highlight, and temporarily revealing history folded behind a local /clear watermark when jumping to an older match.

## Acceptance criteria

- [ ] Search UI opens cleanly from desktop (Cmd+F / search button) and mobile (drawer or header trigger) without crowding the minimal header, and closes cleanly on Esc without stopping active runs
- [ ] Queries match user/assistant message text, artifact titles, and activity summaries case-insensitively with match count and previous/next navigation
- [ ] Selecting or stepping to a match scrolls the target message into view (including loading older paginated history or expanding a /clear fold if needed) and highlights it briefly without breaking pin-to-end when dismissed
- [ ] Unit and Playwright E2E tests verify search matching, match navigation, scroll-to-target positioning, and Esc dismissal, and docs/design.md is updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
