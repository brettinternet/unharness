---
id: UNH-27
title: Replace placeholder U logo with Apple-native Layered Glass Panes app icon suite
status: done
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:16Z
updated: 2026-12-15T23:17:59Z
---

Replace the flat dark "U" app icon across the PWA icon suite (`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, and `icon.svg`) with the Apple-native Layered Glass Panes artwork (overlapping frosted and sapphire Liquid Glass rounded tiles on a luminous ceramic gradient). Keep Apple Touch Icon and standard PNGs full-bleed (no baked squircle border), pad `icon-maskable-512.png` safely inside the Android maskable safe zone, and ship a crisp matching vector `icon.svg` favicon.

## Acceptance criteria

- [x] Full-bleed Layered Glass Panes PNGs are generated cleanly at 180x180 (`apple-touch-icon.png`), 192x192 (`icon-192.png`), and 512x512 (`icon-512.png`) with no baked squircle mask
  Evidence: Verified 180x180 apple-touch-icon.png, 192x192 icon-192.png, and 512x512 icon-512.png PNG headers and visual render via Playwright + read inspection.
- [x] `icon-maskable-512.png` (512x512) frames the glyph inside the 80% Android maskable safe zone on the matching gradient background
  Evidence: Verified 512x512 icon-maskable-512.png frames the glyph inside the 80% safe zone on matching gradient background via visual inspection.
- [x] `icon.svg` renders a crisp vector Layered Glass Panes favicon with zero external references and no "U" glyph
  Evidence: Verified apps/web/public/icons/icon.svg renders crisp Layered Glass Panes vector favicon with zero external refs and no U glyph.
- [x] `task check:web-bundle` passes and the manifest and HTML head icon references remain valid
  Evidence: task check:web-bundle passed (initial JS 130.81 KB gzip / 153600 B budget) and manifest/index.html icon links verified.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed completely on main (security, biome, shellcheck, prettier, typecheck, contract, web-bundle, backlog, unit/server/e2e tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with explicit verification evidence.
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened (158 unit/server + 17 E2E passing).
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated with the Layered Glass Panes icon suite specification.

## Summary

Replaced placeholder U icon suite with Apple-native Layered Glass Panes PNGs (180, 192, 512, maskable 512) and vector icon.svg favicon.
