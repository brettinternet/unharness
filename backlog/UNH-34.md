---
id: UNH-34
title: Harden failed-send recovery, DraftCard persistence, full-window file drop, and desktop attention badges
status: todo
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T02:28:01Z
---

Eliminate daily friction around outbound messages, drafts, attachments, and backgrounded desktop tabs. Give failed optimistic messages Retry and Edit-in-composer recovery, persist DraftCard inline edits in IndexedDB with Reset and Revise-with-agent controls, accept file drag-and-drop across the entire shell viewport, and surface Needs You / unread counts in the desktop tab title and favicon.

## Acceptance criteria

- [ ] Failed optimistic messages in ThreadView provide Retry (reusing the same idempotency_key) and Edit in composer (restoring text and attachments) alongside Dismiss
- [ ] DraftCard persists inline edits in IndexedDB across reloads, adds a Reset-to-original control, and provides an Ask agent to revise handoff that pre-fills the composer referencing the draft
- [ ] Dragging and dropping files anywhere over the app shell/thread attaches them to the composer with a clear drop-target overlay and obeys max_attachment_bytes limits
- [ ] While the document is hidden on desktop, document.title and the favicon reflect pending Needs You / unread attention counts and clear automatically once seen, with unit/E2E tests and docs/design.md updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
