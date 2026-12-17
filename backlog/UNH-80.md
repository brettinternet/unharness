---
id: UNH-80
title: Round-trip sent attachments into the thread and advertise accepted types
status: todo
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
rank: c
created: 2026-12-17T19:47:45Z
updated: 2026-12-17T20:04:52Z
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

- [ ] docs/protocol.md and packages/protocol define attachment artifact parts on echoed user messages (including the MIME-to-kind mapping for non-image/binary files), the optional accepted-attachment-types list in `info`, and a dedicated problem code for an unusable type; packages/reference-server implements them and conformance covers the echo, the type refusal, and the size refusal
- [ ] User bubbles show sent images as thumbnails that open in the lightbox and other files as chips that open in ArtifactViewer, on every device and after reload, and the optimistic bubble reconciles with the echo without flicker or refetching local bytes
- [ ] Picker, camera, paste, drag-and-drop, and share target refuse an unaccepted type before sending, and a server type refusal restores the message and attachments to the composer
- [ ] E2E shows the offline outbox, failed-send recovery, Remove from thread, and the Artifacts index working with attachments; docs/design.md §3 and §5 are updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
