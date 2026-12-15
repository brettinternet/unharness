---
id: UNH-31
title: Render inline rich media and artifact previews in thread with full-screen lightbox viewer
status: done
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:33Z
updated: 2026-12-15T23:18:04Z
---

Eliminate the extra tap required to inspect images and rich artifacts in the thread while preserving all Unharness security and performance invariants. Render image and svg artifacts inline on both assistant and user messages using lazy IntersectionObserver fetching via fetchArtifactBody (same-origin ETag cache and blob URLs, SVG strictly through img src=blob:, bounded height, clean offline/error fallback). Render compact inline preview cards for diff, markdown, json, and text artifacts that already carry inlinePreview (zero extra fetch), keeping html artifacts tap-to-open inside scriptless opaque-origin sandbox="" iframes. Add a true full-screen lightbox for inline images/SVGs (safe-area header, fit/zoom toggle, download, close, Esc dismiss) and a Full-screen expand/restore control inside ArtifactViewer for all artifact kinds.

## Acceptance criteria

- [x] image and svg artifacts render inline inside both assistant and user messages via lazy IntersectionObserver and blob URLs (SVG strictly via img, zero remote requests, bounded height, fallback chip on error)
  Evidence: InlineArtifactPreview renders image and svg artifacts inline on user and assistant messages via IntersectionObserver + fetchArtifactBody + blob URLs strictly through img (including viewBox-only SVGs) with chip fallback; verified in apps/web/src/__tests__/artifacts.test.ts, e2e/artifacts-inline.test.ts, and live screenshots.
- [x] diff, markdown, json, and text artifacts with inlinePreview render compact inline preview cards with an explicit Open/Full-screen action; html artifacts remain tap-to-open inside scriptless sandbox="" iframes
  Evidence: diff, markdown, json, and text artifacts with inlinePreview render compact cards with Open and Full-screen controls while html remains tap-to-open inside scriptless sandbox="" iframes; verified in unit and e2e/artifacts-inline.test.ts.
- [x] Tapping an inline image/SVG opens a full-screen lightbox (fit/zoom toggle, download, close, Esc dismiss without stopping runs), and ArtifactViewer provides a full-screen expand/restore toggle for all artifact kinds
  Evidence: Tapping inline image/svg opens full-screen lightbox (fit/zoom, download, close, Esc dismiss without stopping runs), and ArtifactViewer includes full-screen expand/restore for all kinds; verified in e2e/artifacts-inline.test.ts and live lightbox screenshot.
- [x] Unit and E2E tests verify inline image/SVG rendering, strict SVG/HTML sandboxing invariants, lazy fetch behavior, and full-screen lightbox open/close, and docs/design.md is updated
  Evidence: Unit tests (artifacts.test.ts), E2E tests (e2e/artifacts-inline.test.ts), and docs/design.md cover inline previews, strict SVG/HTML sandboxing, and full-screen lightbox.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed completely on main.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated with inline rich media previews and full-screen lightbox behavior.

## Summary

Added lazy inline image/SVG and rich textual artifact previews in thread plus full-screen media lightbox and ArtifactViewer full-screen toggle.
