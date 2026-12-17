---
id: UNH-72
title: Harden pairing rate-limit UX, cookie Origin CSRF, and Traefik sourceCriterion
status: done
priority: high
labels: [security]
created: 2026-12-17T00:26:47Z
updated: 2026-12-17T00:31:41Z
---

Handle non-JSON 429 rate-limit responses and Retry-After cooldowns in the web pairing UI, enforce Origin/Sec-Fetch-Site CSRF checks on cookie-mode POST /usp/v1/pair in protocol/reference-server/conformance, and configure per-client-IP Traefik sourceCriterion in deployment docs and examples.

## Acceptance criteria

- [x] Web pairing client distinguishes HTTP 429 from pairing_invalid even on non-JSON proxy responses, parses Retry-After, and enforces a UI cooldown plus in-flight double-submit guard and iOS keyboard hardening
  Evidence: pairHomeBackend distinguishes 429 from pairing_invalid even on plain-text proxy responses, parses Retry-After (unit-tested in apps/web/src/__tests__/pairing.test.ts), PairingScreen shows countdown + iOS keyboard attrs, and App.tsx guards in-flight exchangePairingCode; 180/180 @unharness/web tests pass
- [x] Cookie-mode POST /usp/v1/pair validates exact Origin and Sec-Fetch-Site: same-origin before consuming the pairing code in reference-server, docs, and protocol conformance suite
  Evidence: reference-server validates Origin/Sec-Fetch-Site and application/json Content-Type on cookie-mode POST /usp/v1/pair before consuming pairing codes; updated docs/protocol.md, docs/security.md, and conformance auth.cookie_origin_csrf; 77/77 protocol + 22/22 reference-server tests and 100% conformance checks pass
- [x] Deployment docs and Traefik Compose examples configure per-client-IP rateLimit sourceCriterion on /usp/v1/pair
  Evidence: Updated docs/deployment.md, examples/homelab-agent/compose.agent.yaml, and examples/traefik-cloudflare/docker-compose.yml with per-client-IP rateLimit sourceCriterion.ipStrategy and healthz exclusion; biome, prettier, shellcheck, and bl check pass

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
