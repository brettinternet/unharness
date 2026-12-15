# Minimal Traefik + Cloudflare Tunnel Stack

Single-file Docker Compose stack exposing any USP agent container (mounting a locally built
`apps/web/dist` bundle at `/srv/unharness-web`) on a public HTTPS domain via **Cloudflare Tunnel →
Traefik v3**, with zero open inbound router ports.

For a production homelab layout with filtered Docker `socket-proxy`, `websecure` HTTPS, a
multi-stage `Dockerfile` baking the PWA into the image, and per-member `agent.local.yaml` + Mac host
MCP bridge config, see [`../homelab-agent/`](../homelab-agent/).

```text
iPhone / Desktop PWA (HTTPS · TLS 1.3 + X25519MLKEM768)
        │
        ▼
Cloudflare Edge ──▶ cloudflared (PQ QUIC tunnel) ──▶ Traefik v3 (100ms SSE flush · /pair limit)
                                                           │
                                                           ▼
                                                    agent-primary (:4174)
```

## Quick Start

1. Build the static Unharness PWA bundle once:

    ```sh
    bun run --cwd ../../apps/web build
    ```

2. Copy `.env.example` to `.env` and fill in `PUBLIC_DOMAIN`, `AGENT_IMAGE`, and
   `CLOUDFLARE_TUNNEL_TOKEN`.
3. In Cloudflare Zero Trust, route `agent.<PUBLIC_DOMAIN>` to `http://traefik:80` (do **not** add
   an interactive SSO/Basic Auth login wall in front—see
   [`docs/deployment.md`](../../docs/deployment.md)).
4. Start the stack and mint a 90-second single-use pairing link:

    ```sh
    docker compose up -d
    docker compose exec agent-primary agent pair --url "https://agent.${PUBLIC_DOMAIN}"
    ```

5. On iPhone: open `https://agent.<PUBLIC_DOMAIN>` in Safari, tap **Share → Add to Home Screen**,
   launch the installed icon, pair with the link/code, and enable notifications in Settings.

## Household Isolation

Never share one agent container across household members. Uncomment `agent-member-b` in
`docker-compose.yml` to run an isolated container, `.state` volume, and subdomain per person. Full
hardening and post-quantum TLS verification live in [`docs/deployment.md`](../../docs/deployment.md).
