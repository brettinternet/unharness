---
id: UNH-13
title: Package same-origin static bundle and containerized multi-user deployment
status: todo
priority: medium
labels: [ops, security]
milestone: m3-agent
blocked_by: [UNH-6, UNH-8, UNH-10, UNH-11, UNH-12]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:41Z
---

Provide a clean production build artifact (`apps/web/dist`) embeddable directly by any USP v1 backend for zero-CORS same-origin serving behind Tailscale Serve HTTPS, plus hardened container deployment docs for isolated 1-container-per-household-member setups with strict CSP headers.

## Acceptance criteria

- [ ] Reference server demonstrates same-origin static serving of `apps/web/dist` with strict CSP headers and verified production build in `task ci`
- [ ] Deployment guide documents Tailscale Serve HTTPS, hybrid post-quantum TLS/SSH settings, and 1-container-per-household-member isolation

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
