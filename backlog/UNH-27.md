---
id: UNH-27
title: Replace placeholder U logo with Apple-native Layered Glass Panes app icon suite
status: todo
priority: high
labels: [pwa, ux]
milestone: m5-expansion
created: 2026-12-15T22:51:16Z
updated: 2026-12-15T22:51:16Z
---

Replace the flat dark "U" app icon across the PWA icon suite (`apple-touch-icon.png`, `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, and `icon.svg`) with the Apple-native Layered Glass Panes artwork (overlapping frosted and sapphire Liquid Glass rounded tiles on a luminous ceramic gradient). Keep Apple Touch Icon and standard PNGs full-bleed (no baked squircle border), pad `icon-maskable-512.png` safely inside the Android maskable safe zone, and ship a crisp matching vector `icon.svg` favicon.

## Acceptance criteria

- [ ] Full-bleed Layered Glass Panes PNGs are generated cleanly at 180x180 (`apple-touch-icon.png`), 192x192 (`icon-192.png`), and 512x512 (`icon-512.png`) with no baked squircle mask
- [ ] `icon-maskable-512.png` (512x512) frames the glyph inside the 80% Android maskable safe zone on the matching gradient background
- [ ] `icon.svg` renders a crisp vector Layered Glass Panes favicon with zero external references and no "U" glyph
- [ ] `task check:web-bundle` passes and the manifest and HTML head icon references remain valid

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
