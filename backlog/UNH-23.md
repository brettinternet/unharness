---
id: UNH-23
title: Add composer attachments from picker, camera, paste, and drop
status: done
priority: medium
labels: [pwa, ux]
milestone: m4-cutover
blocked_by: [UNH-8]
created: 2026-12-14T22:50:07Z
updated: 2026-12-15T01:42:16Z
---

Let the composer attach images and files as inline `attachments` within the backend's `max_attachment_bytes`: the system picker and camera on mobile, paste and drag-and-drop on desktop. Attached items show as removable chips, with a thumbnail for images, and travel through the offline outbox with their message.

## Acceptance criteria

- [x] Images and files attach from the picker, camera, paste, and drop, show as removable chips, and send as inline `attachments`
  Evidence: bun test apps/web/src/__tests__/attachments.test.ts (3 pass) and task e2e e2e/attachments.test.ts (pass): verified picker, camera (accept=image/* capture=environment), clipboard paste, and drag-and-drop render removable chips with blob: image thumbnails and send inline attachments on POST /usp/v0/sessions/:id/messages.
- [x] An attachment over `max_attachment_bytes` is refused before sending, and a `413 payload_too_large` response leaves the message and its attachments in the composer
  Evidence: bun test apps/web/src/__tests__/attachments.test.ts (3 pass) and task e2e e2e/attachments.test.ts (pass): verified files over max_attachment_bytes are refused before sending with zero POST /messages requests, and HTTP 413 payload_too_large removes the optimistic bubble and restores both message text and attachments to the composer.
- [x] A message with attachments sent offline is delivered once from the outbox when the network returns
  Evidence: bun test apps/web/src/__tests__/attachments.test.ts (3 pass) and task e2e e2e/attachments.test.ts (pass): verified offline send with attachments queues in IndexedDB outbox as waiting and delivers once with the same idempotency_key and inline attachments on reconnect.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit c7915d5 (security, biome, shellcheck, prettier, typecheck, contract, web-bundle 132.37 KB gzip / 150 KB budget, backlog, 116 unit/package tests, and 5 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with --evidence citing exact verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat main..HEAD shows zero deleted, skipped, or weakened tests; added 3 unit tests in apps/web/src/__tests__/attachments.test.ts and 1 Playwright E2E test in e2e/attachments.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md section 5 (Composer & Mid-Run Control) in commit c7915d5 to document composer attachments, chips/thumbnails, max_attachment_bytes refusal, 413 preservation, and offline outbox delivery.

## Summary

Implemented composer attachments (picker, mobile camera, clipboard paste, drag-and-drop) with removable chips and blob: image thumbnails, client-side max_attachment_bytes refusal, 413 payload_too_large composer restoration, and offline outbox delivery. Verified with task ci on commit c7915d5 (initial JS bundle 132.37 KB gzip).
