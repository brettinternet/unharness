# Unharness + Agent behind Traefik and Cloudflare Tunnel

Minimal reference deployment exposing a self-hosted USP agent (serving the Unharness PWA bundle
same-origin) on a public HTTPS domain via **Cloudflare Tunnel → Traefik → Agent container**, with
zero open inbound ports on your home router.

## Architecture

```text
iPhone / Desktop PWA (HTTPS, TLS 1.3 + X25519MLKEM768)
        │
        ▼
Cloudflare Edge ──▶ cloudflared (outbound QUIC tunnel)
                          │
                          ▼
                      Traefik v3
                  • SSE flush (100ms)
                  • Rate-limit /usp/v1/pair
                          │
                          ▼
               agent container (127.0.0.1 / internal network)
                  • GET /           -> Unharness PWA (apps/web/dist, strict CSP)
                  • /usp/v1/*       -> USP API + resumable SSE
                  • .state/ volume  -> owner-only SQLite + hashed device credentials
```

## Authentication Model

This deployment relies on **USP's built-in per-device authentication** rather than an outer HTTP
Basic Auth or interactive SSO login wall:

- **Pairing:** Run your backend's CLI inside the container to mint a 90-second single-use 256-bit
  `#pair=<code>` link:

    ```bash
    docker compose exec agent-primary bun scripts/pair.ts --url https://agent.example.com
    ```

- **Device credentials:** Pairing issues a 256-bit random token stored server-side strictly as
  `SHA-256(token)` and delivered to the same-origin PWA as an `HttpOnly; SameSite=Strict; Secure`
  cookie (or `Authorization: Bearer` for iOS Shortcuts). Every `/usp/v1/*` route fails closed with
  `401` when unpaired, and cookie requests enforce exact `Origin` and `Sec-Fetch-Site: same-origin`
  checks.
- **Avoid interactive SSO / Basic Auth redirects on this origin:** iOS Home Screen PWAs and
  background Service Workers cannot complete browser login redirects. When an outer SSO cookie
  expires in the background, `/manifest.webmanifest`, `/sw.js`, SSE reconnects, and iOS Shortcuts
  receive `302` HTML login pages instead of JSON.
- **Public-edge hardening:** Keep the Traefik `pair-ratelimit` middleware on `/usp/v1/pair` and, if
  you want an extra transport gate that does not expire mid-session, use Cloudflare mTLS client
  certificates or restrict the Traefik router to LAN/VPN subnets with `ipAllowList`.

## Quick Start

1. Build the Unharness production PWA bundle once:

    ```bash
    bun run --cwd apps/web build
    ```

2. Copy `.env.example` to `.env` and set `PUBLIC_DOMAIN`, `UNHARNESS_WEB_DIST_DIR`, and
   `CLOUDFLARE_TUNNEL_TOKEN`.
3. In the Cloudflare Zero Trust dashboard, point your tunnel's public hostname
   `agent.<PUBLIC_DOMAIN>` to `http://traefik:80` (Cloudflare terminates external HTTPS and forwards
   `X-Forwarded-Proto: https` to Traefik).
4. Start the stack and pair your first device:

    ```bash
    docker compose up -d
    docker compose exec agent-primary bun scripts/pair.ts --url "https://agent.${PUBLIC_DOMAIN}"
    ```

5. Open the printed `#pair=` link on your iPhone in Safari, tap **Share → Add to Home Screen**,
   launch the installed app, and enable notifications in Settings.

## Household Isolation

Never share one agent container across household members. Run **one container per person** (see the
commented `agent-member-b` service in `docker-compose.yml`) with its own subdomain, `.state/`
volume, secrets, and scoped MCP endpoints.

For full household hardening, Tailscale Serve HTTPS, hybrid post-quantum TLS/SSH verification, and
iPhone PWA + sealed-preview setup, see [`docs/deployment.md`](../../docs/deployment.md).
