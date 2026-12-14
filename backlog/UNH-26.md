---
id: UNH-26
title: Write the hardened household container deployment guide
status: todo
priority: low
labels: [ops, security]
milestone: m5-expansion
blocked_by: [UNH-13]
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T22:50:15Z
---

Document deploying one isolated container per household member behind Tailscale Serve HTTPS, each serving its own client as home backend: separate state volume, secrets, and scoped MCP endpoints, hybrid post-quantum TLS and SSH settings, and Tailscale VPN On Demand on phones so the backend is reachable when a notification is tapped.

## Acceptance criteria

- [ ] Deployment guide documents Tailscale Serve HTTPS, hybrid post-quantum TLS/SSH settings with the conformance TLS probe as verification, and 1-container-per-household-member isolation
- [ ] Guide covers phone setup: installing from a pairing link, notification opt-in, and Tailscale VPN On Demand

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
