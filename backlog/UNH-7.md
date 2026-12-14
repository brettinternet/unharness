---
id: UNH-7
title: Build streaming thread view with activity lines, first-unread landing, and history paging
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-mirror
blocked_by: [UNH-19]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:50:10Z
---

Implement the prose-first thread from `docs/design.md` §3: full-width assistant prose, compact user bubbles, one activity line per stretch of thinking, tool calls, and subagent steps (expandable to steps and step detail), origin labels for proactive and scheduled messages, and context-marker dividers. Render live drafts from deltas and `message.partial` and replace them in place with the durable `message.created`. Land on the first unread event under a divider, advance the read cursor to the last event scrolled into view, and page older history from `GET /usp/v0/sessions/:id/history`. Markdown renders with zero raw HTML, safe URL schemes only, and no remote images. Meet the streaming and long-thread budgets in `docs/architecture.md` §4; the mechanism is free, and list virtualization is added only if a budget is missed.

## Acceptance criteria

- [ ] In the `fast-stream` scenario at 4x CPU throttle, a performance trace shows no main-thread task over 50 ms attributable to streaming, and the view stays pinned to the end until the user scrolls up
- [ ] In the `long-thread` scenario the rendered DOM node count stays bounded as history pages in, and scrolling up loads older events with no jump in scroll position
- [ ] Markdown renderer strips raw HTML and unsafe URL schemes (`javascript:`, `data:`) and renders remote images as inert links, verified by XSS and exfiltration regression tests
- [ ] Consecutive thinking, tool, and subagent steps collapse into one activity line that expands to its steps, and reopening mid-answer renders `message.partial` content without duplicating the final message
- [ ] Opening a thread with unread events lands on the first one under a divider, and the read cursor advances only to events scrolled into view, clearing the badge on a second connected client

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
