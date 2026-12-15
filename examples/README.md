# Examples

Copy-pasteable deployments and runnable code showing how to run Unharness in practice.

| Example                                      | Use case                                                                                  | Start                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| [`homelab-agent/`](homelab-agent/)           | Full homelab setup: `socket-proxy` + Traefik v3 + PQ Cloudflare Tunnel + baked-PWA agent  | `docker compose -f compose.yaml -f compose.agent.yaml up -d` |
| [`traefik-cloudflare/`](traefik-cloudflare/) | Minimal single-file Traefik + Cloudflare Tunnel stack mounting a local `apps/web/dist`    | `docker compose up -d`                                       |
| [`tailscale-serve/`](tailscale-serve/)       | Private tailnet-only setup via loopback bind + `tailscale serve` HTTPS + VPN On Demand    | `docker compose up -d && tailscale serve --bg --https=443 …` |
| [`minimal-usp-server/`](minimal-usp-server/) | Single-file runnable Bun backend on `@unharness/protocol/server` (passes USP conformance) | `bun examples/minimal-usp-server/server.ts`                  |

Every example uses synthetic placeholders (`example.com`, `acme.ts.net`, `ghcr.io/example/agent`).
See [`docs/deployment.md`](../docs/deployment.md) for household hardening, post-quantum TLS/SSH
verification, and iPhone PWA setup, and [`docs/ios-shortcut.md`](../docs/ios-shortcut.md) for iOS
Share Sheet & Action Button recipes.
