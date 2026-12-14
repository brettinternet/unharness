---
id: UNH-5
title: Build PWA shell with home-backend pairing, installability, and design tokens
status: todo
priority: high
labels: [pwa, security]
milestone: m2-mirror
blocked_by: [UNH-4]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:50:09Z
---

Scaffold `apps/web` with Vite, React 19, Tailwind CSS v4, Base UI, Zustand, and system font stacks (zero third-party CDNs or telemetry) for the home backend only: same origin, cookie credential, paired from a `#pair=` link. Ship the web app manifest, local icons, and an app-shell service worker so the app installs to the Home Screen and launches offline. Enforce non-loopback HTTPS and a strict CSP, and establish the design tokens and the thread, dock, and composer regions from `docs/design.md`. Key all client state by backend ID; secondary backends are a later item.

## Acceptance criteria

- [ ] Client pairs from a `#pair=` link (stripping the fragment from history and confirming before replacing an active credential), refuses plaintext `http://` for non-loopback origins, and unpairing revokes the credential and purges local data
- [ ] Manifest, local icons, and app-shell service worker make the app installable to the Home Screen with standalone display, and an offline relaunch renders the shell
- [ ] Strict CSP blocks third-party scripts/fonts/telemetry; initial gzipped JS bundle stays under `150 KB`, checked in `task ci`
- [ ] Design tokens implement the visual direction in `docs/design.md` (system font stacks, rem type, one accent plus one attention hue, light/dark, `prefers-reduced-motion`) with 44pt minimum touch targets, and the thread, dock, and composer regions hold across phone and desktop widths

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
