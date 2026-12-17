---
id: UNH-80
title: Round-trip sent attachments into the thread and advertise accepted types
status: done
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
rank: c
created: 2026-12-17T19:47:45Z
updated: 2026-12-17T22:05:32Z
---

A sent attachment disappears from the conversation the moment the server echoes the message. The optimistic bubble shows the file names, but the echoed `message.created` carries only text, so every other device and every reload shows a bare bubble (the personal agent substitutes `[Attachment]`). A backend that cannot use a file type has no way to say so: the personal agent silently drops everything that is not an image. Close the loop in the contract, the reference server, and the client.

### Contract (`docs/protocol.md`, `packages/protocol`, Schemas Regenerated)

- A backend stores each accepted attachment as an artifact and lists it as an `artifact` part on the echoed user `message.created`, with the original file name as the artifact title. Define the MIME-to-`ArtifactKind` mapping for non-image and binary attachments (such as PDFs and archives—whether a dedicated kind or `text` with `BinaryArtifactCard` MIME fallback).
- `GET /info` gains an optional list of accepted attachment MIME patterns (for example `image/*`, `application/pdf`, `text/*`). Absent means any type, which is today's behavior.
- A backend that receives a type it cannot use rejects the message with a dedicated problem code instead of dropping the file. Add the code to the error list in §1.

### Reference Server

Store attachments as artifacts, echo them as parts, honor a configurable accepted-types list, and add conformance checks for the echo, the type refusal, and the existing size refusal.

### Client

- User bubbles render image attachments as thumbnails that open in the existing lightbox and other files as chips that open in `ArtifactViewer`, on every device and after reload.
- The optimistic bubble shows local thumbnails and reconciles with the echoed artifacts without a flicker or a second fetch of bytes the device already has.
- The picker, camera, paste, drag-and-drop, and share target all refuse an unaccepted type before sending, with one notice. A type refusal from the server restores the message and its attachments to the composer, as `413` does today.
- The offline outbox, failed-send recovery, `Remove from thread`, and the Artifacts index keep working with attachments.
- Update `docs/design.md` §3 and §5 in the same change.

When this lands, promote `../agent` BL-53 to `todo` (`bl -C ../agent set BL-53 status=todo`).

## Acceptance criteria

- [x] docs/protocol.md and packages/protocol define attachment artifact parts on echoed user messages (including the MIME-to-kind mapping for non-image/binary files), the optional accepted-attachment-types list in `info`, and a dedicated problem code for an unusable type; packages/reference-server implements them and conformance covers the echo, the type refusal, and the size refusal
  Evidence: task check:contract (33 schemas verified), bun run --cwd packages/protocol test (86 pass), bun run --cwd packages/reference-server test (22 pass including conformance messages.attachments_echo, messages.attachments_type_refusal, messages.attachments_size_refusal)
- [x] User bubbles show sent images as thumbnails that open in the lightbox and other files as chips that open in ArtifactViewer, on every device and after reload, and the optimistic bubble reconciles with the echo without flicker or refetching local bytes
  Evidence: bun run --cwd apps/web test (186 pass including local attachment seeding cache test) and bun test e2e/attachments.test.ts (4 pass verifying thumbnails->lightbox, file chips->ArtifactViewer BinaryArtifactCard, reload, second device, and 0 GET /artifacts requests for locally sent bytes)
- [x] Picker, camera, paste, drag-and-drop, and share target refuse an unaccepted type before sending, and a server type refusal restores the message and attachments to the composer
  Evidence: bun run --cwd apps/web test (186 pass including processAttachmentFiles type filtering and 415 recovery) and bun test e2e/attachments.test.ts (4 pass verifying picker, camera, paste, drag-and-drop, and share target refuse unaccepted types before sending and server 415 restores message and attachments to composer)
- [x] E2E shows the offline outbox, failed-send recovery, Remove from thread, and the Artifacts index working with attachments; docs/design.md §3 and §5 are updated
  Evidence: bun test e2e/attachments.test.ts (4 pass verifying offline outbox, failed-send Edit/Retry recovery, Remove from thread, and Artifacts index with attachments) and docs/design.md §3 and §5 updated and Prettier-checked

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 7c8e581 (security, biome, shellcheck, prettier, typecheck, contract, web-bundle 137.72 KB gzip, backlog, all unit/integration tests, and 46/46 E2E tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria and 4 DoD items checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: Verified via git diff: 0 tests deleted, skipped, or weakened; added protocol, web unit, conformance, and E2E tests
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md (§1, §2, §4, §7), packages/protocol/schemas/openapi.json, and docs/design.md (§3, §5) in the same change
