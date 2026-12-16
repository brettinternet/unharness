---
id: UNH-49
title: Support per-backend PWA manifest and branding customization
status: draft
priority: low
labels: [pwa, protocol]
created: 2026-12-16T07:20:43Z
updated: 2026-12-16T07:20:43Z
---

Allow USP backends serving the static Unharness PWA bundle to customize Home Screen identity without rebuilding apps/web/dist. Extend createStaticBundleHandler with optional manifest overrides (name, short_name, theme_color, background_color, and optional accent/icon tint) for /manifest.webmanifest and reflect optional backend accent/branding metadata in the client so multiple installed PWAs on one device (for example, a personal agent and a shared household agent) are visually distinct.

## Acceptance criteria

- [ ] createStaticBundleHandler accepts optional manifest overrides and serves a customized /manifest.webmanifest with existing security and no-cache headers
- [ ] Default behavior without overrides serves the static manifest.webmanifest unchanged
- [ ] Client applies optional backend branding (document title and accent/theme color) without breaking strict CSP or offline caching
- [ ] Unit tests cover manifest override serialization, validation/bounds, and fallback to the static manifest

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
