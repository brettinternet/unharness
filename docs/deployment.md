# Hardened Household Container Deployment Guide

Unharness runs without a central hub or multi-tenant database. For a household, run **one isolated
agent container per person**, each serving the static Unharness PWA bundle (`apps/web/dist`)
same-origin alongside its own `/usp/v1/*` API.

Every example uses synthetic placeholders (`example.com`, `acme.ts.net`, `member-a`, `member-b`).

| Pattern                      | Best for                                                       | Reference example                                                 |
| ---------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| Homelab Traefik + Cloudflare | Always-on home server, `socket-proxy`, baked PWA, multi-member | [`examples/homelab-agent/`](../examples/homelab-agent/)           |
| Minimal Traefik + Cloudflare | Single-file stack mounting a locally built `apps/web/dist`     | [`examples/traefik-cloudflare/`](../examples/traefik-cloudflare/) |
| Tailscale Serve HTTPS        | Private tailnet only, zero public DNS, iPhone VPN On Demand    | [`examples/tailscale-serve/`](../examples/tailscale-serve/)       |

---

## 1. Per-Household-Member Isolation

Never share an agent process, SQLite database, secret file, or MCP credential across household
members. Give each person four hard boundaries:

1. **Dedicated container & origin** (`agent-a.example.com`, `agent-b.example.com`, or separate
   `*.ts.net` nodes) — isolates `HttpOnly; SameSite=Strict; Secure` cookies and IndexedDB per
   browser origin.
2. **Dedicated `.state/` volume** (`UID 1000`, `0700` directory, `0600` SQLite DB & artifacts) — no
   shared volumes between members.
3. **Dedicated secrets** — inject LLM keys, VAPID keys, and MCP tokens via per-container env/files,
   never baked into images.
4. **Scoped MCP endpoints** — expose only that member's allowlisted tools.

### Container Hardening Baseline

Apply these runtime flags to every member container (shown in
[`examples/homelab-agent/compose.agent.yaml`](../examples/homelab-agent/compose.agent.yaml)):

```yaml
read_only: true
tmpfs:
    - /tmp:size=64m,noexec,nosuid
cap_drop:
    - ALL
security_opt:
    - no-new-privileges:true
stop_grace_period: 30s
```

Run as a non-root user (`USER bun`), drain in-flight turns on `SIGTERM` (`AGENT_SHUTDOWN_DRAIN_MS:
"25000"`), and serve `/srv/unharness-web` read-only (either baked into the image via
[`Dockerfile.agent`](../examples/homelab-agent/Dockerfile.agent) or mounted `:ro`).

---

## 2. Deployment Topologies

### Option A: Traefik v3 + Cloudflare Tunnel (Recommended for Household Phones)

Zero open inbound router ports; works on any phone without requiring a VPN client.

```text
iPhone / Desktop PWA (HTTPS · TLS 1.3 + X25519MLKEM768)
        │
        ▼
Cloudflare Edge ──▶ cloudflared (TUNNEL_POST_QUANTUM=true · QUIC)
                          │
                          ▼
                      Traefik v3 (Docker labels via read-only socket-proxy)
                  • flushinterval: 100ms (unbuffered SSE)
                  • priority 100 rate limit on POST /usp/v1/pair
                          │
        ┌─────────────────┴─────────────────┐
        ▼                                   ▼
  agent-member-a                      agent-member-b
  (own .state, secrets, MCP)          (own .state, secrets, MCP)
```

Three Traefik settings matter most:

- **Trust forwarded headers only from Docker bridge subnets:**
  `--entrypoints.websecure.forwardedHeaders.trustedIPs=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16` so
  the backend sees `X-Forwarded-Proto: https` and sets `Secure` cookies.
- **Unbuffered SSE streaming:** set `responseforwarding.flushinterval: 100ms` so token deltas and
  `: ping` keepalives flush immediately.
- **Rate-limit `POST /usp/v1/pair` per client IP:** the only unauthenticated `/usp/v1/*` route (all
  others fail closed with `401`). Attach a priority-100 router per member host and configure
  `sourceCriterion.ipStrategy` (`excludedIPs` for mixed tunnel + direct LAN traffic, or `depth: 1`
  behind Cloudflare Tunnel alone) so all internet clients do not share a single `cloudflared`
  bucket. Exclude `/healthz` from the public router so only local container healthchecks reach it:

```yaml
labels:
    traefik.enable: "true"
    traefik.http.routers.agent.rule: Host(`agent.example.com`) && !Path(`/healthz`)
    traefik.http.routers.agent.entrypoints: websecure
    traefik.http.routers.agent.service: agent
    traefik.http.routers.agent-pair.rule: Host(`agent.example.com`) && Path(`/usp/v1/pair`)
    traefik.http.routers.agent-pair.entrypoints: websecure
    traefik.http.routers.agent-pair.priority: "100"
    traefik.http.routers.agent-pair.middlewares: agent-pair-ratelimit
    traefik.http.routers.agent-pair.service: agent
    traefik.http.middlewares.agent-pair-ratelimit.ratelimit.average: "5"
    traefik.http.middlewares.agent-pair-ratelimit.ratelimit.burst: "10"
    traefik.http.middlewares.agent-pair-ratelimit.ratelimit.period: 1m
    traefik.http.middlewares.agent-pair-ratelimit.ratelimit.sourcecriterion.ipstrategy.excludedips: "${DOCKER_SUBNET}"
    traefik.http.services.agent.loadbalancer.server.port: "4174"
    traefik.http.services.agent.loadbalancer.responseforwarding.flushinterval: 100ms
```

See [`examples/homelab-agent/`](../examples/homelab-agent/) for the complete `socket-proxy` +
Traefik + `cloudflared` + agent stack, or
[`examples/traefik-cloudflare/`](../examples/traefik-cloudflare/) for a minimal single-file stack.

### Option B: Tailscale Serve HTTPS (Private Network Only)

Zero public DNS exposure. Reference stack:
[`examples/tailscale-serve/`](../examples/tailscale-serve/).

```sh
# 1. Bind the container strictly to 127.0.0.1:4174 with UNHARNESS_PUBLIC_URL=https://agent-a.acme.ts.net
docker compose up -d

# 2. Terminate HTTPS on your tailnet
tailscale serve --bg --https=443 http://127.0.0.1:4174
```

**`*.ts.net` same-site CSRF note:** Because `ts.net` is on the Public Suffix List, sibling hosts
(`agent-a.acme.ts.net` and `agent-b.acme.ts.net`) are same-site to browsers and send
`SameSite=Strict` cookies across origins. Give each household member a distinct node hostname so
exact `Origin` and `Sec-Fetch-Site: same-origin` checks ([`docs/security.md`](./security.md) §3)
isolate every member cleanly.

---

## 3. Hybrid Post-Quantum TLS & SSH Verification

Do **not** rely on WireGuard or Tailscale tunnels alone for post-quantum protection — terminate
hybrid TLS 1.3 (`X25519MLKEM768`, group `0x11ec`) end to end ([`docs/security.md`](./security.md)
§2).

- **Cloudflare Edge:** Enable TLS 1.3 + Post-Quantum Key Agreement (`X25519MLKEM768`) under
  **SSL/TLS → Edge Certificates** (enabled by default on modern zones), and set
  `TUNNEL_POST_QUANTUM: "true"` on `cloudflared`.
- **Direct terminators (Traefik / Caddy / Nginx / Go 1.24+ / OpenSSL 3.5+):** Require TLS 1.3 with
  `X25519MLKEM768` preferred (default in Go 1.24+).

### Verify Over Native TCP with the Conformance Suite

Browser JavaScript cannot observe the negotiated TLS group. Run the built-in native TCP probe
(which sends a TLS 1.3 `ClientHello` offering **only** `0x11ec`) against every deployed `https://`
origin:

```sh
# Mint a fresh 90-second pairing link inside the container
docker compose exec agent agent pair --url https://agent.example.com

# Verify full usp/1 conformance + X25519MLKEM768 handshake
bun run --cwd packages/protocol conformance \
  --url https://agent.example.com \
  --pair 'https://agent.example.com/#pair=<code>' \
  --json
```

Expected TLS probe entry in the JSON output:

```json
{ "id": "transport.tls_x25519mlkem768", "status": "pass" }
```

### Hybrid Post-Quantum SSH for Host MCP Bridges

When a Linux agent container invokes macOS or workstation tools over SSH stdio, pin OpenSSH 9.9+
hybrid KEX on both client and server:

```sshconfig
Host mac-mcp-bridge
  HostName host.acme.ts.net
  User mcpbridge
  KexAlgorithms mlkem768x25519-sha256
  Ciphers chacha20-poly1305@openssh.com,aes256-gcm@openssh.com
  MACs hmac-sha2-512-etm@openssh.com
  IdentitiesOnly yes
  ExitOnForwardFailure yes
```

On the bridge host (`/etc/ssh/sshd_config.d/99-pq.conf`), enforce `KexAlgorithms
mlkem768x25519-sha256` and restrict the key with a forced command or `permitopen`.

---

## 4. Why Not to Put Interactive SSO or Basic Auth in Front of iOS PWAs

Do **not** wrap your Unharness origin in Cloudflare Access interactive login, Authelia/Authentik
ForwardAuth redirects, or HTTP Basic Auth:

- **iOS Home Screen PWAs cannot complete outer redirects:** Once an SSO cookie expires in the
  background, standalone PWAs and Service Workers receive `302` HTML login pages for
  `/manifest.webmanifest`, `/sw.js`, `/usp/v1/events`, and push wakes instead of JSON/SSE.
- **iOS Shortcuts break on redirects:** `send`-scoped bearer tokens cannot complete interactive
  browser logins ([`docs/ios-shortcut.md`](./ios-shortcut.md)).
- **USP already enforces per-device cryptographic auth:** Every `/usp/v1/*` route except
  rate-limited `POST /usp/v1/pair` returns `401` without a 256-bit device token (stored as
  `SHA-256(token)`, delivered as `HttpOnly; Secure; SameSite=Strict` cookies).

If you want an extra non-expiring transport gate on a public domain, use **Cloudflare mTLS client
certificates** (installed as an iOS profile) or a Traefik `ipAllowList` — never a redirecting login
wall.

---

## 5. Phone Setup (iPhone / iOS Safari PWA)

1. **Install to the Home Screen first:** Open `https://agent.example.com` in Safari, tap
   **Share → Add to Home Screen**, and open the installed **Unharness** icon. _(iOS gives Safari
   and the Home Screen PWA separate cookie jars and IndexedDB; pair inside the installed icon.)_
2. **Mint a 90-second single-use pairing link** inside the member's container and paste the link or
   code into the installed PWA:

    ```sh
    docker compose exec agent agent pair --url https://agent.example.com
    ```

3. **Enable Push & Sealed Previews (Settings):**
    - Tap **Enable notifications** inside the installed PWA (iOS requires a user gesture inside the
      Home Screen app).
    - Toggle **Sealed previews** on if you want titles/bodies on the lock screen: the phone generates
      a non-extractable `AES-256-GCM` key in IndexedDB and registers it over hybrid TLS. Push relays
      only see opaque ciphertext, and the Service Worker decrypts previews even when offline.
4. **Revoke a lost device independently:**

    ```sh
    docker compose exec agent agent devices list
    docker compose exec agent agent devices revoke <device_id>
    ```

5. **Private-network VPN On Demand (Tailscale / WireGuard):** Enable **Tailscale → Settings → VPN
   On Demand** (or WireGuard On-Demand Activation) so opening the PWA, tapping a push doorbell, or
   running an iOS Shortcut brings up the tunnel automatically.
