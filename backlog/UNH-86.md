---
id: UNH-86
title: Add capability-gated server-side history search
status: todo
priority: low
labels: [protocol, pwa, ux]
rank: n
created: 2026-12-17T19:47:47Z
updated: 2026-12-17T20:04:53Z
---

In-thread search runs on the device: it matches loaded events and pages older history on demand, capped at 25 pages of 100 events (`apps/web/src/lib/useThreadSearch.ts`). A durable assistant accumulates months of history, a backend may retain less in its USP log than in its own transcript index, and nothing searches across sessions. Let a backend that has an index answer the query.

### Contract (`docs/protocol.md`, `packages/protocol`)

- A `search` capability and two calls under the `read` scope: search within a session and search across the backend's sessions.
- The query travels in a JSON request body, never in a URL: private search text must not reach proxy access logs.
- A match names its session and `seq` (and `message_id` when it has one) and carries a bounded plain-text snippet. Results page. Deleted messages never match.

### Reference Server

Implement both calls with SQLite FTS5 over durable message text, artifact titles, and activity summaries, and add conformance checks for scope, bounds, paging, and deleted-message exclusion.

### Client

- When the capability is present, thread search lists server matches beyond loaded history and jumps to them without unbounded history loads—handling matches older than the client paging cap or outside USP log retention (for example via a bounded around-`seq` window fetch or an in-place snippet fallback). Without the capability, search behaves exactly as today.
- `Cmd+K` gains a search across sessions that opens the match in its session.
- Snippets are untrusted text: plain rendering, no Markdown, no links.
- Update `docs/design.md` §3 in the same change. E2E: find a match older than loaded history in the `long-thread` scenario.

The personal agent already keeps an FTS5 transcript index it can serve this from.

## Acceptance criteria

- [ ] docs/protocol.md and packages/protocol define the `search` capability with session and cross-session search under the read scope, the query in a request body, bounded plain-text snippets, and paging; packages/reference-server implements it with SQLite FTS5 and conformance covers scope, bounds, paging, and deleted-message exclusion
- [ ] With the capability, thread search lists matches beyond loaded history and jumps to them without unbounded history loads (handling matches beyond the client page cap or USP log retention), and Cmd+K searches across sessions; without it, search behaves as today
- [ ] Query text never appears in a URL, snippets render as plain untrusted text, E2E finds a match older than loaded history in the long-thread scenario, and docs/design.md §3 is updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
