---
id: UNH-13
title: Serve the production PWA bundle same-origin with strict CSP
status: todo
priority: high
labels: [ops, security]
milestone: m2-mirror
blocked_by: [UNH-5]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:50:10Z
---

Provide a clean production build artifact (`apps/web/dist`) and a server helper that serves it at `/` beside `/usp/v0/*` with strict CSP headers, so any USP backend becomes a home backend with zero CORS behind one Tailscale Serve HTTPS origin.

## Acceptance criteria

- [ ] Reference server serves `apps/web/dist` same-origin through the server helper with strict CSP headers, and the production build is verified in `task ci`
- [ ] A backend embeds the client with one helper call, documented in `docs/agent-integration.md`

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
