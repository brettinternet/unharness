---
id: UNH-26
title: Write the hardened household container deployment guide
status: done
priority: low
labels: [ops, security]
milestone: m5-expansion
blocked_by: [UNH-14]
created: 2026-12-14T22:50:07Z
updated: 2026-12-15T22:33:07Z
---

Document deploying one isolated container per household member behind Traefik + Cloudflare Tunnel (relying on USP's 256-bit pairing + HttpOnly cookie auth, SSE flush interval, /usp/v0/pair rate-limiting, and avoiding interactive SSO/BasicAuth walls in front of iOS PWAs) or Tailscale Serve HTTPS, each serving its own client as home backend: separate state volume, secrets, and scoped MCP endpoints, hybrid post-quantum TLS and SSH settings, and phone setup.

## Acceptance criteria

- [x] Deployment guide documents Traefik + Cloudflare Tunnel (matching examples/traefik-cloudflare/) and Tailscale Serve HTTPS, hybrid post-quantum TLS/SSH settings with the conformance TLS probe as verification, /usp/v0/pair rate-limiting, and 1-container-per-household-member isolation
  Evidence: docs/deployment.md §1-3 + examples/traefik-cloudflare/: documents Traefik + Cloudflare Tunnel (100ms SSE flush, /usp/v1/pair rate-limiting), Tailscale Serve HTTPS (*.ts.net same-site CSRF note), hybrid PQ TLS X25519MLKEM768 + conformance TLS probe verification, OpenSSH mlkem768x25519-sha256 MCP bridge tunnels, and 1-container-per-household-member isolation
- [x] Guide covers phone setup: installing from a #pair= link, notification opt-in with sealed previews, why not to put interactive SSO/BasicAuth in front of iOS PWAs, and optional VPN On Demand for private-network deployments
  Evidence: docs/deployment.md §4-5: documents iPhone Home Screen PWA install + #pair= pairing, push opt-in + non-extractable AES-256-GCM sealed previews, why not to put interactive SSO/BasicAuth in front of iOS PWAs, and optional VPN On Demand for private-network deployments

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
