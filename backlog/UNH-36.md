---
id: UNH-36
title: "Add thread reading and steering ergonomics: day dividers, quote-reply, share/clean copy, search text highlights, and TTFT status"
status: todo
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T02:28:01Z
---

Improve daily reading and mid-conversation steering in durable multi-day assistant threads without adding visual clutter. Add quiet day dividers between dates, selection/action quote-reply into the composer, mobile Web Share and clean plain/rich-text copy on assistant messages, substring match highlighting for in-thread search, and a calm TTFT waiting indicator before the first token or activity step arrives.

## Acceptance criteria

- [ ] ThreadView renders quiet centered day dividers (Today, Yesterday, formatted date) between days and exposes full accessible/hover timestamps on messages
- [ ] Selecting assistant prose (or activating a quiet Quote action) inserts a Markdown blockquote into the composer and focuses it for fast follow-up steering
- [ ] Assistant MessageActions supports native Share (Web Share API where available) and clean plain/rich-text copy alongside raw Markdown copy
- [ ] In-thread search highlights matched substrings inside visible rows (e.g. via CSS Custom Highlight API) without mutating memoized Markdown DOM or breaking pin-to-end
- [ ] Active runs display a calm pulsing waiting indicator with elapsed seconds before the first activity step or token delta arrives, with unit/E2E tests and docs/design.md updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
