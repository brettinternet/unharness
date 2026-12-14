---
id: UNH-10
title: Build sandboxed Artifact and Image Viewer and Draft Cards
status: todo
priority: medium
labels: [pwa, security, ux]
milestone: m4-cutover
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:50:13Z
---

Add lazy-fetched artifact previews (`GET /usp/v0/artifacts/:id`) opening on explicit user tap (never auto-opening) in a desktop drawer or mobile bottom sheet for Markdown, diffs, JSON, images, scriptless sandboxed HTML, and SVG rendered through `<img>`, plus Draft Cards for outbound text that lead with a hand-off (the share sheet, or a prefilled `mailto:`/`sms:` link when the draft names a channel) beside 1-tap copy and inline edit.

## Acceptance criteria

- [ ] HTML artifacts render only in scriptless opaque-origin sandboxed iframes (`sandbox=""`, no `allow-same-origin`) and SVG only through `<img src="blob:...">`, so artifacts cannot reach parent storage or the network
- [ ] `draft` artifacts render as cards with share-sheet or prefilled `mailto:`/`sms:` hand-off, 1-tap clipboard copy, and inline edit
- [ ] Large artifacts load lazily on tap and respect ETag/cache headers without slowing initial thread replay

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
