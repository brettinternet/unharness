---
id: UNH-5
title: Build PWA shell with home-backend pairing, installability, and design tokens
status: done
priority: high
labels: [pwa, security]
milestone: m2-mirror
blocked_by: [UNH-4]
created: 2026-12-14T21:36:41Z
updated: 2026-12-15T00:32:40Z
---

Scaffold `apps/web` with Vite, React 19, Tailwind CSS v4, Base UI, Zustand, and system font stacks (zero third-party CDNs or telemetry) for the home backend only: same origin, cookie credential, paired from a `#pair=` link. Ship the web app manifest, local icons, and an app-shell service worker so the app installs to the Home Screen and launches offline. Enforce non-loopback HTTPS and a strict CSP, and establish the design tokens and the thread, dock, and composer regions from `docs/design.md`. Key all client state by backend ID; secondary backends are a later item.

## Acceptance criteria

- [x] Client pairs from a `#pair=` link (stripping the fragment from history and confirming before replacing an active credential), refuses plaintext `http://` for non-loopback origins, and unpairing revokes the credential and purges local data
  Evidence: bun run --cwd apps/web test (8 pass) and headless Chrome CDP against vite preview + reference-server: #pair= stripped via history.replaceState, HttpOnly cookie paired, re-pair prompted Replace active credential, non-loopback http:// refused, unpair revoked via DELETE /usp/v0/devices/current and purged IndexedDB (count 0).
- [x] Manifest, local icons, and app-shell service worker make the app installable to the Home Screen with standalone display, and an offline relaunch renders the shell
  Evidence: task check:web-bundle verified standalone manifest.webmanifest, local icons (icon.svg, 192/512/maskable/apple-touch-icon PNGs), and hashed dist/sw.js precache; headless Chrome CDP confirmed sw.js activated and offline reload rendered cached shell with unreachable banner and unlocked composer.
- [x] Strict CSP blocks third-party scripts/fonts/telemetry; initial gzipped JS bundle stays under `150 KB`, checked in `task ci`
  Evidence: task check:web-bundle and task ci passed: strict CSP meta verified in dist/index.html (zero inline/eval/third-party origins, zero CSP violations in Chrome); initial JS bundle 102.46 KB gzip (104917 B / 153600 B budget).
- [x] Design tokens implement the visual direction in `docs/design.md` (system font stacks, rem type, one accent plus one attention hue, light/dark, `prefers-reduced-motion`) with 44pt minimum touch targets, and the thread, dock, and composer regions hold across phone and desktop widths
  Evidence: apps/web/src/styles/tokens.css implements system font stacks, rem type, one accent (#2563eb/#3b82f6) + one attention hue (#b45309/#f59e0b), light/dark, prefers-reduced-motion (0s), and 44pt (2.75rem) touch targets; headless Chrome CDP verified 44px button heights and thread/dock/composer regions across 390x844 phone and 1280x800 desktop.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit f274415 (security, Biome, ShellCheck, Prettier, tsc, protocol contract, check:web-bundle 102.46 KB gzip, bl check, 4 worktree tests, 48 protocol tests, 8 reference-server tests, 8 web tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: No existing tests were deleted, skipped, or weakened; added 8 new tests in apps/web/src/__tests__/.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated README.md with PWA shell (apps/web) dev and task check:web-bundle documentation.
