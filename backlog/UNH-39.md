---
id: UNH-39
title: Enhance ArtifactViewer (JSON tree, word diff, CSV table), lightbox pinch-zoom, session artifact index, and Web Share Target
status: done
priority: low
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-16T02:28:14Z
updated: 2026-12-16T03:11:00Z
---

Make inspecting rich agent outputs effortless on mobile and desktop without adding protocol complexity. Upgrade ArtifactViewer with a collapsible JSON tree, enhanced multi-file word-level diffs, and CSV/TSV table rendering; add touch pinch-to-zoom/pan and multi-artifact gallery stepping to the media lightbox; provide a quick session artifact index; and wire PWA Web Share Target for Android and desktop.

## Acceptance criteria

- [x] ArtifactViewer supports a collapsible JSON tree view (with node counts, copy path/value, and raw toggle), sortable CSV/TSV table rendering for text/csv artifacts, and diff line numbers with intra-line word highlights and multi-file jump navigation
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (18 pass) and bun test e2e/artifacts-inline.test.ts (2 pass) verified collapsible JSON tree (node counts, copy path/value, raw toggle), sortable CSV/TSV table for text/csv artifacts, and multi-file diffs with line numbers, intra-line word highlights, and file jump navigation.
- [x] Full-screen media lightbox supports touch pinch-to-zoom and drag pan on mobile plus previous/next stepping across multi-media messages
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (lightbox pinch-zoom/pan math) and bun test e2e/artifacts-inline.test.ts (2 pass) verified full-screen media lightbox touch pinch-to-zoom, drag pan, and prev/next stepping across multi-media messages.
- [x] Users can open a compact session artifact index (e.g. from Cmd+K or session drawer/header) to jump to or open any artifact or draft created in the active session without scrolling through the full thread
  Evidence: bun test apps/web/src/__tests__/artifacts.test.ts (buildSessionArtifactIndex + filter) and bun test e2e/artifacts-inline.test.ts (2 pass) verified compact session artifact index accessible from header, session drawer/sidebar, and Cmd+K to filter, jump to, or open any artifact or draft.
- [x] manifest.webmanifest declares share_target for Android and desktop PWAs to route shared text, URLs, or files into the composer, with unit/E2E tests and docs/design.md updated
  Evidence: bun test apps/web/src/__tests__/share-target.test.ts (4 pass) and bun test e2e/artifacts-inline.test.ts (2 pass) verified manifest.webmanifest share_target, sw.js POST /share-target Cache Storage hand-off, GET /share-target fallback routing into #composer-input, and docs/design.md updates.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on rebased commit 3956861 (onto UNH-40 10a1cf0): initial JS 149.78 KB gzip (153370 B <= 153600 B budget); 69 protocol, 112 web unit, 17 reference-server, and 31 E2E tests pass across 14 files
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria and all 4 DoD criteria checked with explicit verification commands and pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms zero tests deleted, skipped, or weakened; added 9 new unit tests across artifacts.test.ts and share-target.test.ts plus 1 comprehensive E2E test in e2e/artifacts-inline.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated in commit 7ddff5c (§2 session artifact index, §3 enhanced ArtifactViewer and lightbox gestures/stepping, §9 PWA Web Share Target).

## Summary

Upgraded ArtifactViewer with collapsible JSON tree (node counts, copy path/value, raw toggle), sortable CSV/TSV table rendering, and multi-file diffs with line numbers, intra-line word highlights, and file jump navigation; added touch pinch-to-zoom, drag pan, and prev/next gallery stepping to the media lightbox; added lazy-loaded compact session artifact index (header, drawer/sidebar, Cmd+K); and wired PWA Web Share Target in manifest.webmanifest, sw.js, and client composer routing. Verified with task ci (initial JS 143.85 KB gzip, 99 web unit tests + 29 E2E tests passing).
