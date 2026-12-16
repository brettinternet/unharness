---
id: UNH-55
title: Allow users to hide or delete messages from the timeline
status: todo
priority: medium
created: 2026-12-16T17:25:37Z
updated: 2026-12-16T17:25:37Z
---

Give the user (never the agent) the ability to delete or hide individual messages from the Unharness conversation timeline.

Design notes:
- Use a user-initiated USP endpoint (scoped to authenticated user credentials) that appends a durable tombstone event (e.g. `message.deleted`) rather than mutating historical `seq` rows, so all connected clients stay in sync across live streams, replay, and snapshots.
- Clearly document that this hides/removes the message from the UI timeline without rewriting immutable backend transcripts (unless a backend explicitly supports it).
- Keep per-message action rows uncluttered on desktop and mobile; consider tucking secondary message actions (such as delete/hide and less-frequent actions) into an overflow menu (implementer can decide the exact layout).

## Acceptance criteria

- [ ] USP protocol defines a user-initiated message delete/hide endpoint and durable tombstone event (e.g. message.deleted) that syncs across clients without mutating historical seq rows
- [ ] Web client lets users delete/hide messages with clean action chrome (tucking secondary actions into an overflow menu if appropriate) and reflects removal live and across reload
- [ ] Reference server and protocol tests cover auth/scope enforcement, live sync, and replay/snapshot handling

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
