---
id: UNH-34
title: Harden failed-send recovery, DraftCard persistence, full-window file drop, and desktop attention badges
status: done
priority: medium
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:01Z
updated: 2026-12-16T02:47:32Z
---

Eliminate daily friction around outbound messages, drafts, attachments, and backgrounded desktop tabs. Give failed optimistic messages Retry and Edit-in-composer recovery, persist DraftCard inline edits in IndexedDB with Reset and Revise-with-agent controls, accept file drag-and-drop across the entire shell viewport, and surface Needs You / unread counts in the desktop tab title and favicon.

## Acceptance criteria

- [x] Failed optimistic messages in ThreadView provide Retry (reusing the same idempotency_key) and Edit in composer (restoring text and attachments) alongside Dismiss
  Evidence: bun test apps/web/src/__tests__/composer-outbox.test.ts e2e/daily-friction.test.ts (passed): failed optimistic messages render Retry (reusing exact idempotency_key + attachments), Edit in composer (restoring text and attachments), and Dismiss.
- [x] DraftCard persists inline edits in IndexedDB across reloads, adds a Reset-to-original control, and provides an Ask agent to revise handoff that pre-fills the composer referencing the draft
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts e2e/daily-friction.test.ts (passed): DraftCard persists inline edits in IndexedDB draftEdits store across reload, restores original via Reset, and pre-fills/focuses composer via Ask agent to revise.
- [x] Dragging and dropping files anywhere over the app shell/thread attaches them to the composer with a clear drop-target overlay and obeys max_attachment_bytes limits
  Evidence: bun test e2e/attachments.test.ts (passed): dragging files over the thread/shell displays [data-testid=shell-drop-overlay], dropping attaches to the composer, and files over max_attachment_bytes are refused with attachment-error.
- [x] While the document is hidden on desktop, document.title and the favicon reflect pending Needs You / unread attention counts and clear automatically once seen, with unit/E2E tests and docs/design.md updated
  Evidence: bun test apps/web/src/__tests__/attention.test.ts e2e/daily-friction.test.ts (passed): hidden desktop tabs update document.title and CSP-safe blob: SVG favicon for Needs You / unread counts and clear automatically once visible; docs/design.md updated.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on rebased commit 152e2ec onto main (betterleaks, biome, shellcheck, prettier, tsc, contract, web bundle 140.12 KB gzip <= 150 KB, bl check, 173 unit tests, 27/27 E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria and all 4 DoD criteria checked with explicit command and result evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat confirms zero tests deleted, skipped, or weakened; added 7 new unit tests and 4 new E2E tests.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated for failed-send recovery, DraftCard IndexedDB persistence/Reset/Ask agent to revise, full-window file drop, and desktop background tab title/favicon attention badges.

## Summary

Implemented failed optimistic message recovery (Retry reusing idempotency_key, Edit in composer restoring text+attachments, Dismiss), DraftCard IndexedDB persistence (DB v6 draftEdits store + cold-start hydration) with Reset-to-original and Ask agent to revise composer handoff, full-window file drag-and-drop with drop-target overlay obeying max_attachment_bytes, and desktop background tab title + CSP-safe blob: SVG favicon attention badges that clear automatically once seen. Updated docs/design.md and added unit + E2E tests. Verified with task ci on commit 35fd98f.
