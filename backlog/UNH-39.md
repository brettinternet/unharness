---
id: UNH-39
title: Enhance ArtifactViewer (JSON tree, word diff, CSV table), lightbox pinch-zoom, session artifact index, and Web Share Target
status: todo
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T02:28:14Z
---

Make inspecting rich agent outputs effortless on mobile and desktop without adding protocol complexity. Upgrade ArtifactViewer with a collapsible JSON tree, enhanced multi-file word-level diffs, and CSV/TSV table rendering; add touch pinch-to-zoom/pan and multi-artifact gallery stepping to the media lightbox; provide a quick session artifact index; and wire PWA Web Share Target for Android and desktop.

## Acceptance criteria

- [ ] ArtifactViewer supports a collapsible JSON tree view (with node counts, copy path/value, and raw toggle), sortable CSV/TSV table rendering for text/csv artifacts, and diff line numbers with intra-line word highlights and multi-file jump navigation
- [ ] Full-screen media lightbox supports touch pinch-to-zoom and drag pan on mobile plus previous/next stepping across multi-media messages
- [ ] Users can open a compact session artifact index (e.g. from Cmd+K or session drawer/header) to jump to or open any artifact or draft created in the active session without scrolling through the full thread
- [ ] manifest.webmanifest declares share_target for Android and desktop PWAs to route shared text, URLs, or files into the composer, with unit/E2E tests and docs/design.md updated

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
