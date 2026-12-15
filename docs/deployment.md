# Hardened Household Container Deployment Guide

Unharness runs without a central hub or multi-tenant database. For a household, run **one isolated
agent container per person**, each serving the static Unharness PWA bundle (`apps/web/dist`)
same-origin alongside its own `/usp/v1/*` API.

Every example below uses synthetic placeholders (`example.com`, `acme.ts.net`, `member-a`,
`member-b`). Substitute your own domain or tailnet name locally.

---

## 1. Per-Household-Member Isolation

Never share an agent process, SQLite database, secret file, or MCP credential across household
members. Give each person an independent container with four hard boundaries:

1. **Dedicated container & subdomain** — e.g. `agent-a.example.com` and `agent-b.example.com` (or
   separate Tailscale Serve hosts/ports). Because the PWA is served same-origin per container, each
   person's `HttpOnly; SameSite=Strict; Secure` session cookie and IndexedDB cache stay strictly
   isolated by browser origin.
2. **Dedicated state volume** — separate named volume or bind mount at `/app/.state` (`0700`
   directory, `0600` SQLite database and artifacts). No shared volumes between member containers.
3. **Dedicated secrets** — mount or inject separate LLM keys, VAPID keys, and calendar/mail/MCP
   tokens per container. Never bake API keys into container images.
4. **Scoped MCP endpoints** — grant each container access only to that member's tools (for example,
   an explicit MCP token or allowlisted tool set per host bridge).

### Container Hardening Baseline

Apply the same least-privilege runtime flags to every member container (matching
[`examples/traefik-cloudflare/docker-compose.yml`](../examples/traefik-cloudflare/docker-compose.yml)):

```yaml
read_only: true
tmpfs:
    - /tmp:size=64m,noexec,nosuid
cap_drop:
    - ALL
security_opt:
    - no-new-privileges:true
```

Run as a non-root user inside the image, bind to `127.0.0.1` when using Tailscale Serve on the host
or to an internal Docker bridge network (`edge`) when fronting with Traefik, and mount the built PWA
bundle read-only (`:ro`) at `/srv/unharness-web`.

---

## 2. Deployment Topologies

Choose either **Traefik + Cloudflare Tunnel** (public HTTPS domain, zero open router ports, works on
any phone without installing a VPN client) or **Tailscale Serve HTTPS** (private tailnet only,
requires Tailscale on each device).

### Option A: Traefik + Cloudflare Tunnel (Recommended for Household Phones)

Reference stack: [`examples/traefik-cloudflare/`](../examples/traefik-cloudflare/).

```text
iPhone / Desktop PWA (HTTPS, TLS 1.3 + X25519MLKEM768)
        │
        ▼
Cloudflare Edge ──▶ cloudflared (outbound QUIC tunnel, zero inbound router ports)
                          │
                          ▼
                      Traefik v3
                  • SSE flushinterval: 100ms
                  • Rate-limit POST /usp/v1/pair
                          │
        ┌─────────────────┴─────────────────┐
        ▼                                   ▼
  agent-member-a                      agent-member-b
  (own .state, secrets, MCP)          (own .state, secrets, MCP)
```

Key Traefik rules (all present in `examples/traefik-cloudflare/docker-compose.yml`):

- **Forwarded headers:** Trust `X-Forwarded-*` only from private Docker bridge subnets
  (`--entrypoints.web.forwardedHeaders.trustedIPs=10.0.0.0/8,172.16.0.0/12,192.168.0.0/16`) so the
  backend sees `X-Forwarded-Proto: https` and issues `Secure` cookies.
- **Unbuffered SSE streaming:** Set
  `traefik.http.services.<svc>.loadbalancer.responseforwarding.flushinterval: "100ms"` so token
  deltas, tool progress, and `: ping` keepalives flush immediately instead of stalling behind proxy
  buffers.
- **Rate-limit `/usp/v1/pair`:** `POST /usp/v1/pair` is the only unauthenticated `/usp/v1/*` route
  (all other routes fail closed with `401`). Attach a dedicated higher-priority router and rate-limit
  middleware per member host:

```yaml
traefik.http.routers.agent-primary-pair.rule: "Host(`agent.example.com`) && Path(`/usp/v1/pair`)"
traefik.http.routers.agent-primary-pair.priority: "100"
traefik.http.routers.agent-primary-pair.middlewares: "agent-pair-ratelimit"
traefik.http.middlewares.agent-pair-ratelimit.ratelimit.average: "5"
traefik.http.middlewares.agent-pair-ratelimit.ratelimit.burst: "10"
traefik.http.middlewares.agent-pair-ratelimit.ratelimit.period: "1m"
```

Replicate the router + `/usp/v1/pair` rate-limit router for each household member's subdomain.

### Option B: Tailscale Serve HTTPS (Private Network Only)

When every device is on your tailnet and you want zero public DNS exposure:

1. Bind each member container only to a distinct loopback port on the host (e.g.
   `127.0.0.1:4174` for member A, `127.0.0.1:4175` for member B — or separate Tailscale sidecars
   with distinct `<member>.<tailnet>.ts.net` hostnames so cookies never share a host).
2. Expose via Tailscale Serve HTTPS:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:4174
```

3. Set `UNHARNESS_PUBLIC_URL=https://agent-a.acme.ts.net` so pairing links, Web Push `navigate`
   URLs, and exact `Origin` allowlists match the `*.ts.net` origin.
4. **Same-site CSRF note (`*.ts.net`):** Because `ts.net` is on the Public Suffix List, sibling
   hosts on the same tailnet (`agent-a.acme.ts.net` and `agent-b.acme.ts.net`) are same-site to
   browsers and send `SameSite=Strict` cookies on cross-origin requests. USP backends enforce exact
   `Origin` and `Sec-Fetch-Site: same-origin` validation on all cookie-authenticated routes
   ([`docs/security.md`](./security.md) §3). Keep one hostname per household member and verify with
   the conformance suite's `--cookie-pair` check.

---

## 3. Hybrid Post-Quantum TLS & SSH Settings

Unharness treats post-quantum transport as a verified deployment property, not an assumption
([`docs/security.md`](./security.md) §2). Do **not** rely on WireGuard or Tailscale tunnels alone
for post-quantum protection — terminate hybrid TLS 1.3 end to end.

### TLS 1.3 with `X25519MLKEM768` (`0x11ec`)

- **Cloudflare Edge:** Enable TLS 1.3 and **Post-Quantum Key Agreement (`X25519MLKEM768`)** on your
  zone (enabled by default on modern Cloudflare zones; verify under **SSL/TLS → Edge Certificates**).
- **Direct TLS terminators (Traefik / Caddy / Nginx / Go 1.24+ / OpenSSL 3.5+):** Require TLS 1.3
  and include `X25519MLKEM768` as the preferred key exchange group. Go 1.24+ enables
  `X25519MLKEM768` by default when TLS 1.3 is active (`minVersion: VersionTLS13`, default curves).

### Verify with the Conformance TLS Probe

Browser JavaScript cannot inspect the negotiated TLS group. Run the built-in native TCP probe in
`@unharness/protocol` against every deployed `https://` origin — it sends a TLS 1.3 `ClientHello`
offering **only** group `0x11ec` (`X25519MLKEM768`) and fails if the endpoint downgrades or
rejects hybrid KEX:

```bash
# Mint a fresh 90s pairing link inside the container
docker compose exec agent-primary agent pair --url https://agent.example.com

# Run the full USP v1 conformance suite + native X25519MLKEM768 TLS probe
bun run --cwd packages/protocol conformance \
  --url https://agent.example.com \
  --pair 'https://agent.example.com/#pair=<code>' \
  --json
```

Confirm `"id": "tls.pq_x25519mlkem768"` reports `"status": "pass"` in the JSON output.

### Hybrid Post-Quantum SSH for Host MCP Bridges

If a containerized agent reaches host-side tools (for example, macOS calendar/mail/reminders MCP
bridges) over an SSH tunnel, pin OpenSSH 9.9+ hybrid post-quantum key exchange in both client and
server SSH configs:

```sshconfig
# Client (~/.ssh/config or container ssh_config)
Host mac-mcp-bridge
  HostName host.acme.ts.net
  User mcpbridge
  KexAlgorithms mlkem768x25519-sha256
  Ciphers chacha20-poly1305@openssh.com,aes256-gcm@openssh.com
  MACs hmac-sha2-512-etm@openssh.com
  IdentitiesOnly yes
  ExitOnForwardFailure yes
```

On the bridge host (`/etc/ssh/sshd_config.d/99-pq.conf`), enforce the same `KexAlgorithms
mlkem768x25519-sha256` and restrict the key with `command="/bin/false",no-pty,permitopen="127.0.0.1:<mcp-port>"`.

---

## 4. Why Not to Put Interactive SSO or Basic Auth in Front of iOS PWAs

Do **not** wrap your Unharness origin in Cloudflare Access interactive login, Authelia/Authentik
ForwardAuth redirects, or HTTP Basic Auth:

- **iOS Home Screen PWAs cannot complete outer login redirects:** Once an outer SSO session cookie
  expires in the background, iOS standalone PWAs and background Service Workers receive `302` HTML
  login pages for `/manifest.webmanifest`, `/sw.js`, `/usp/v1/events`, and push wake fetches
  instead of JSON or SSE streams, breaking reconnects and notifications silently.
- **iOS Shortcuts break on redirects:** Send-scoped Shortcut tokens (`Authorization: Bearer ...`)
  cannot solve interactive SSO challenges ([`docs/ios-shortcut.md`](./ios-shortcut.md)).
- **USP already provides per-device cryptographic auth:** Every `/usp/v1/*` route (except
  rate-limited `POST /usp/v1/pair`) rejects unauthenticated requests with `401`. Credentials are
  256-bit CSPRNG tokens stored server-side strictly as `SHA-256(token)` and delivered to the PWA as
  `HttpOnly; Secure; SameSite=Strict` cookies.

If you still want an additional non-expiring transport gate on a public domain, use **Cloudflare
mTLS client certificates** installed as an iOS configuration profile, or restrict the Traefik
router to LAN/VPN subnets with `ipAllowList` — never a redirecting login wall.

---

## 5. Phone Setup (iPhone / iOS Safari PWA)

1. **Mint a pairing link** inside that household member's container (valid for 90 seconds,
   single-use):

    ```bash
    docker compose exec agent-primary agent pair --url https://agent.example.com
    ```

2. **Install to the Home Screen first:** Open `https://agent.example.com` in Safari on iPhone, tap
   **Share → Add to Home Screen**, and launch the installed **Unharness** icon.
    - _Why install before pairing:_ iOS gives Safari and the standalone Home Screen PWA **separate**
      cookie jars and IndexedDB storage. Pairing inside Safari does not pair the installed icon.
3. **Pair inside the installed PWA:** Paste or open the `#pair=<code>` link (or enter the pairing
   code in the PWA's pairing screen). The client strips `#pair=` from history immediately via
   `history.replaceState` and exchanges it over HTTPS `POST /usp/v1/pair` for an `HttpOnly` cookie.
4. **Opt in to Push Notifications & Sealed Previews:**
    - Open the device settings dialog inside the installed PWA and tap **Enable notifications** (iOS
      requires an explicit user gesture inside the Home Screen PWA; push is unavailable in plain
      Safari tabs).
    - Enable **Sealed previews** if you want short notification titles/bodies on the lock screen:
      the device generates a non-extractable 256-bit `AES-256-GCM` `CryptoKey` in IndexedDB and
      registers it once over your hybrid TLS session. Push relays only ever see opaque ciphertext
      bound to doorbell metadata, and the Service Worker decrypts previews even when offline.
    - Turning previews off, unsubscribing, or revoking the device deletes the preview key on both
      client and backend.
5. **Verify device management & revocation:**

    ```bash
    docker compose exec agent-primary agent devices list
    # If a phone is lost, revoke only that device:
    docker compose exec agent-primary agent devices revoke <device_id>
    ```

6. **Optional: VPN On Demand for Private-Network (`*.ts.net` / WireGuard) Deployments**
    - If you deployed with **Option B (Tailscale Serve)** or a LAN-only Traefik `ipAllowList`, enable
      **VPN On Demand** on each household member's iPhone (in the **Tailscale** iOS app under
      **Settings → VPN On Demand**, or in the **WireGuard** iOS app under **On-Demand Activation**
      for Cellular + untrusted Wi-Fi).
    - With VPN On Demand enabled, opening the Home Screen PWA, tapping a push notification, or
      triggering an iOS Share Sheet / Action Button Shortcut automatically brings up the private
      tunnel before the HTTPS request runs — with zero manual VPN toggling.
