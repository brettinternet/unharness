---
id: UNH-10
title: Build sandboxed Artifact and Image Viewer and 1-tap Copy Cards
status: todo
priority: medium
labels: [pwa, security, ux]
milestone: m2-pwa
blocked_by: [UNH-7]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T21:36:42Z
---

Add lazy-fetched artifact previews (`GET /v1/artifacts/:id`) opening on explicit user tap (never auto-opening) in a desktop split drawer or mobile bottom sheet for Markdown, diffs, JSON, images, and strictly sandboxed HTML/SVG, plus dedicated inline 1-tap Copy Cards for outbound drafts.

## Acceptance criteria

- [ ] HTML and SVG artifacts render exclusively inside opaque-origin sandboxed iframes (`sandbox=''` by default, strict CSP blocking network egress and parent storage access)
- [ ] Dedicated `copy` artifacts render clean inline copy cards with 1-tap clipboard copy and quick pre-copy edit
- [ ] Large artifacts load lazily on tap and respect ETag/cache headers without slowing initial thread replay

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
