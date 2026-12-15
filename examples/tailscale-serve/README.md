# Private Tailnet Setup (Tailscale Serve HTTPS)

Zero public DNS or reverse proxy required: bind the hardened agent container to `127.0.0.1:4174` and
terminate HTTPS on your private tailnet with `tailscale serve`.

```text
iPhone Home Screen PWA (Tailscale VPN On Demand · HTTPS)
        │
        ▼
tailscale serve (--https=443 -> http://127.0.0.1:4174)
        │
        ▼
agent container (127.0.0.1:4174 · read_only · cap_drop: ALL)
  • GET /        -> Unharness PWA (/srv/unharness-web, strict CSP)
  • /usp/v1/*    -> USP API + resumable SSE + Web Push doorbells
```

## Quick Start

1. Start the container with your tailnet hostname (`<node>.<tailnet>.ts.net`):

    ```sh
    TAILSCALE_HOST=agent.acme.ts.net OPENAI_API_KEY=... docker compose up -d
    ```

2. Expose loopback port `4174` over Tailscale Serve HTTPS:

    ```sh
    tailscale serve --bg --https=443 http://127.0.0.1:4174
    ```

3. Mint a 90-second single-use pairing link and open it in your installed PWA:

    ```sh
    docker compose exec agent agent pair --url https://agent.acme.ts.net
    ```

4. On iPhone, enable **Tailscale → Settings → VPN On Demand** so opening the Home Screen PWA,
   tapping a push doorbell, or triggering an iOS Shortcut brings up the tailnet automatically.

## Multiple Household Members

Give each member a separate container, volume, and Tailscale node hostname (`member-a.acme.ts.net`,
`member-b.acme.ts.net`) so browser cookies and IndexedDB caches stay isolated by origin. See
[`docs/deployment.md`](../../docs/deployment.md) for the `*.ts.net` same-site CSRF rules and
post-quantum TLS verification.
