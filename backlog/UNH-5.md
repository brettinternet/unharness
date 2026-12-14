---
id: UNH-5
title: Implement PWA shell, multi-backend auth manager, and IndexedDB cold-start cache
status: todo
priority: high
labels: [pwa, security]
milestone: m2-pwa
blocked_by: [UNH-4]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T21:36:41Z
---

Scaffold `apps/web` with Vite, React 19, Tailwind CSS v4, Base UI, Zustand, and local bundled fonts (zero third-party CDNs or telemetry). Add multi-backend configuration (same-origin default + optional remote Tailscale HTTPS backends with pairing/bearer token exchange), strict non-loopback HTTPS enforcement, and IndexedDB caching for `<100ms` perceived startup.

## Acceptance criteria

- [ ] PWA renders cached sessions and recent thread messages from IndexedDB in `<100ms` on reload and reconciles live SSE deltas asynchronously
- [ ] Client refuses plaintext `http://` for non-loopback backends and supports clean per-backend removal that purges local tokens and IndexedDB data
- [ ] Strict CSP blocks third-party scripts/fonts/telemetry; initial gzipped JS bundle stays under `150 KB`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
