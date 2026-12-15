---
id: UNH-13
title: Serve the production PWA bundle same-origin with strict CSP
status: done
priority: high
labels: [ops, security]
milestone: m2-mirror
blocked_by: [UNH-5]
created: 2026-12-14T21:36:42Z
updated: 2026-12-15T00:40:58Z
---

Provide a clean production build artifact (`apps/web/dist`) and a server helper that serves it at `/` beside `/usp/v0/*` with strict CSP headers, so any USP backend becomes a home backend with zero CORS behind one Tailscale Serve HTTPS origin.

## Acceptance criteria

- [x] Reference server serves `apps/web/dist` same-origin through the server helper with strict CSP headers, and the production build is verified in `task ci`
  Evidence: task ci passed (apps/web build + check:bundle 102.46 KB gzip + reference-server same-origin PWA serving tests 13/13 pass, protocol static-bundle tests 60/60 pass) on commit 6888285
- [x] A backend embeds the client with one helper call, documented in `docs/agent-integration.md`
  Evidence: createStaticBundleHandler exported from @unharness/protocol/server, wired into packages/reference-server, and documented with a one-call Bun.serve example in docs/agent-integration.md §2; verified via task ci on commit 6888285

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci exited 0 on commit 6888285 (betterleaks, biome, shellcheck, prettier, typecheck, check:contract, check:web-bundle, bl check, 4 worktree + 60 protocol + 8 web + 13 reference-server tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: Both acceptance criteria checked with concrete task ci command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: Added 8 new tests (6 in packages/protocol/src/__tests__/server-static-bundle.test.ts, 2 in packages/reference-server/src/__tests__/reference-server.test.ts); 0 tests deleted, skipped, or weakened
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/agent-integration.md §2 with createStaticBundleHandler one-call integration guide and README.md with reference-server same-origin PWA serving behavior

## Summary

Added createStaticBundleHandler to @unharness/protocol/server and canonical STRICT_CSP exports (@unharness/protocol/csp), wired same-origin apps/web/dist serving into packages/reference-server with strict CSP/security headers, path-traversal and symlink confinement, PWA caching (no-cache for index.html/sw.js/manifest.webmanifest, immutable for /assets/*), ETag 304, and SPA fallback, and documented the one-call helper in docs/agent-integration.md §2.
