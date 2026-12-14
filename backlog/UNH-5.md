---
id: UNH-5
title: Implement PWA shell, multi-backend auth manager, and IndexedDB cold-start cache
status: todo
priority: high
labels: [pwa, security]
milestone: m2-pwa
blocked_by: [UNH-4]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T22:16:28Z
---

Scaffold `apps/web` with Vite, React 19, Tailwind CSS v4, Base UI, Zustand, and system font stacks (zero third-party CDNs or telemetry). Add the backend manager: the home backend (same origin, cookie credential, push owner) plus optional cross-origin Tailscale HTTPS backends added from `#pair=` links with bearer tokens. Enforce non-loopback HTTPS, cache in IndexedDB for `<100ms` perceived startup, and establish the design tokens and accessibility baseline from `docs/architecture.md`.

## Acceptance criteria

- [ ] PWA renders cached sessions and recent thread messages from IndexedDB in `<100ms` on reload and reconciles live SSE deltas asynchronously
- [ ] Client refuses plaintext `http://` for non-loopback backends, pairs from `#pair=` links (stripping the fragment from history and confirming before replacing an active home credential), and removing a backend revokes its credential, unsubscribes push, and purges local data
- [ ] Strict CSP blocks third-party scripts/fonts/telemetry; initial gzipped JS bundle stays under `150 KB`

- [ ] Design tokens implement the visual direction (system font stacks, rem type, one accent plus one attention hue, light/dark, `prefers-reduced-motion`) with 44pt minimum touch targets

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
