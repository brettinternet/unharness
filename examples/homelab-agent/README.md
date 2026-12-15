# Homelab Personal Agent (Traefik + Cloudflare Tunnel + Baked PWA)

Production homelab pattern for running a hardened, self-contained Bun + SQLite personal durable
agent behind **Cloudflare Tunnel (PQ QUIC) → Traefik v3 (`websecure`) → Agent container**, with a
read-only Docker `socket-proxy` and the Unharness PWA baked into `/srv/unharness-web`.

```text
iPhone Home Screen PWA / Desktop Browser (HTTPS · TLS 1.3 + X25519MLKEM768)
        │
        ▼
Cloudflare Edge ──▶ cloudflared (TUNNEL_POST_QUANTUM=true · QUIC · zero open ports)
                          │
                          ▼
                      Traefik v3 (Docker labels via isolated read-only socket-proxy)
                  • websecure HTTPS router
                  • 100ms SSE flushinterval (unbuffered token deltas)
                  • priority 100 rate limit on POST /usp/v1/pair (5/min, burst 10)
                          │
                          ▼
               agent container (read_only · cap_drop: ALL · non-root bun · 30s drain)
                  • GET /           -> baked Unharness PWA (/srv/unharness-web, strict CSP)
                  • /usp/v1/*       -> USP API + resumable SSE + Web Push doorbells
                  • /app/.state     -> 0700 SQLite log, hashed device tokens, artifacts
                  └── optional PQ SSH (mlkem768x25519-sha256) ──▶ Mac host MCP bridge
```

## Files

| File                 | Role                                                                    |
| -------------------- | ----------------------------------------------------------------------- |
| `compose.yaml`       | Homelab edge stack (`socket-proxy`, `traefik:v3.8`, `cloudflared`)      |
| `compose.agent.yaml` | Hardened `agent` service (plus commented `agent-member-b` isolation)    |
| `Dockerfile.agent`   | Multi-stage Bun image baking `@unharness/protocol` and `apps/web/dist`  |
| `agent.local.yaml`   | Per-member model, Unharness channel, policy, and scoped MCP/SSH bridges |
| `.env.example`       | Synthetic placeholder environment variables                             |

## Quick Start

1. Copy `.env.example` to `.env` and fill in `PUBLIC_DOMAIN`, `CLOUDFLARE_TUNNEL_TOKEN`, and your
   provider API key(s).
2. Prepare the owner-only state directory (`UID 1000`, `0700`):

    ```sh
    mkdir -p ./data/agent && sudo chown 1000:1000 ./data/agent && chmod 0700 ./data/agent
    ```

3. In Cloudflare Zero Trust, route `agent.<PUBLIC_DOMAIN>` on your tunnel to `https://traefik`.
   (Do **not** place Cloudflare Access login redirects or Basic Auth in front of this hostname—see
   [`docs/deployment.md`](../../docs/deployment.md#4-why-not-to-put-interactive-sso-or-basic-auth-in-front-of-ios-pwas)
   for why USP's built-in per-device auth replaces outer login walls.)
4. Start the stack and mint your first 90-second single-use pairing link:

    ```sh
    docker compose -f compose.yaml -f compose.agent.yaml up -d
    docker compose -f compose.yaml -f compose.agent.yaml exec agent agent pair
    ```

5. On iPhone: open `https://agent.<PUBLIC_DOMAIN>` in Safari, tap **Share → Add to Home Screen**,
   launch the installed **Unharness** icon, paste the pairing code/link, and enable notifications
   (plus **Sealed previews**) in Settings.

## Day-2 Commands

```sh
# Mint a send-only token for an iOS Shortcut (cannot read history or approve tools)
docker compose -f compose.yaml -f compose.agent.yaml exec agent \
  agent pair --scopes send

# Inspect configuration, permissions, and channel health
docker compose -f compose.yaml -f compose.agent.yaml exec agent agent doctor --offline

# List or revoke paired devices individually
docker compose -f compose.yaml -f compose.agent.yaml exec agent agent devices list
docker compose -f compose.yaml -f compose.agent.yaml exec agent agent devices revoke <device_id>

# Verify full USP v1 conformance + native TLS 1.3 X25519MLKEM768 probe
bun run --cwd ../../packages/protocol conformance \
  --url "https://agent.${PUBLIC_DOMAIN}" \
  --pair "https://agent.${PUBLIC_DOMAIN}/#pair=<code>" \
  --json
```

## Household Members

Never share one container across household members. Uncomment `agent-member-b` in
`compose.agent.yaml` to give each person their own container, `0700` state directory, subdomain,
`agent.local.yaml`, `SOUL.local.md`, and API keys.
