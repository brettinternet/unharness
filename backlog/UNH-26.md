---
id: UNH-26
title: Write the hardened household container deployment guide
status: todo
priority: low
labels: [ops, security]
milestone: m5-expansion
blocked_by: [UNH-14]
created: 2026-12-14T22:50:07Z
updated: 2026-12-15T19:56:30Z
---

Document deploying one isolated container per household member behind Traefik + Cloudflare Tunnel (relying on USP's 256-bit pairing + HttpOnly cookie auth, SSE flush interval, /usp/v0/pair rate-limiting, and avoiding interactive SSO/BasicAuth walls in front of iOS PWAs) or Tailscale Serve HTTPS, each serving its own client as home backend: separate state volume, secrets, and scoped MCP endpoints, hybrid post-quantum TLS and SSH settings, and phone setup.

## Acceptance criteria

- [ ] Deployment guide documents Traefik + Cloudflare Tunnel (matching examples/traefik-cloudflare/) and Tailscale Serve HTTPS, hybrid post-quantum TLS/SSH settings with the conformance TLS probe as verification, /usp/v0/pair rate-limiting, and 1-container-per-household-member isolation
- [ ] Guide covers phone setup: installing from a #pair= link, notification opt-in with sealed previews, why not to put interactive SSO/BasicAuth in front of iOS PWAs, and optional VPN On Demand for private-network deployments

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
