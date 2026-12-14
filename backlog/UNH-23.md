---
id: UNH-23
title: Add composer attachments from picker, camera, paste, and drop
status: todo
priority: medium
labels: [pwa, ux]
milestone: m4-cutover
blocked_by: [UNH-8]
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T22:50:13Z
---

Let the composer attach images and files as inline `attachments` within the backend's `max_attachment_bytes`: the system picker and camera on mobile, paste and drag-and-drop on desktop. Attached items show as removable chips, with a thumbnail for images, and travel through the offline outbox with their message.

## Acceptance criteria

- [ ] Images and files attach from the picker, camera, paste, and drop, show as removable chips, and send as inline `attachments`
- [ ] An attachment over `max_attachment_bytes` is refused before sending, and a `413 payload_too_large` response leaves the message and its attachments in the composer
- [ ] A message with attachments sent offline is delivered once from the outbox when the network returns

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
