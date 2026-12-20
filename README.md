<p align="center">
  <img width="128" src="apps/web/public/icons/icon.svg" alt="Unharness logo" style="padding:0.5rem;">
</p>

<h1 align="center">Unharness</h1>

<p align="center">
  An open, privacy-owned client and minimal Session Protocol (<strong>USP</strong>) for durable personal AI assistants and remote agents.
</p>

<p align="center">
  <a href="https://github.com/brettinternet/unharness/actions/workflows/ci.yaml"><img src="https://github.com/brettinternet/unharness/actions/workflows/ci.yaml/badge.svg" alt="CI"></a>
</p>

No central hub database. No built-in LLM runtime. No third-party custody over personal messages.
Serve the static PWA same-origin from your own agent container, pair your phone in seconds, and
steer, approve, or check in from anywhere.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/demo-dark.gif">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/demo-light.gif">
  <img alt="Interactive demo of the Unharness PWA: typing a prompt, streaming tool activity and assistant reply, approving a content-bound calendar update from the Needs You flow, and inspecting the expanded tool trace" src="docs/assets/demo-light.gif">
</picture>

## Try it in 60 seconds

Build the PWA once and launch the deterministic reference server with a live pairing link:

```sh
bun install
bun run --cwd apps/web build
bun run --cwd packages/reference-server scenario approval-race --pair
```

Open the printed `http://127.0.0.1:4174/#pair=...` URL in your browser. Swap `approval-race` for
any of the six built-in scenarios to explore how Unharness behaves:

| Scenario             | What you see                                                                |
| -------------------- | --------------------------------------------------------------------------- |
| `approval-race`      | Content-bound approval cards, `action_hash` verification, Needs You dock    |
| `fast-stream`        | 100 tokens/s streaming with mid-run **Steer**, **Follow-up**, and **Stop**  |
| `proactive-briefing` | Unsolicited scheduled briefing, collapsed tool activity, outbound drafts    |
| `long-thread`        | 2,000 durable events paged on scroll with bounded DOM and unread anchor     |
| `offline-resume`     | Live-to-durable handoff, IndexedDB offline outbox, `Last-Event-ID` catch-up |
| `live-voice`         | Full-duplex Live Voice delegation, screen-only approval, transfer, & trace  |

## How it's used

### 1. Personal & household assistant (iPhone PWA + Desktop)

Run one hardened, read-only container per person serving `apps/web/dist` same-origin at `/` beside
`/usp/v1/*`—no CORS, no external CDN, `HttpOnly; SameSite=Strict; Secure` session cookies, and
optional AES-256-GCM sealed push previews on the lock screen:

```sh
# Start Traefik v3 + PQ Cloudflare Tunnel + hardened agent container
cd examples/homelab-agent
docker compose -f compose.yaml -f compose.agent.yaml up -d

# Mint a 90-second single-use pairing link (open inside the installed iPhone Home Screen PWA)
docker compose -f compose.yaml -f compose.agent.yaml exec agent agent pair
```

Prefer private tailnet-only access with zero public DNS? Use
[`examples/tailscale-serve/`](examples/tailscale-serve/) with `tailscale serve --bg --https=443`
and iPhone VPN On Demand.

### 2. Connect your own backend in one file

USP (`usp/1`) is a tiny HTTP + resumable SSE contract. Backends send typed events (`text.delta`,
`tool.started`, `approval.requested`, `question.requested`, `artifact.created`, `message.created`)
and pair devices with single-use `#pair=` links:

```sh
# Send a message (or steer an active run)
curl -X POST https://agent.example.com/usp/v1/sessions/main/messages \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"idempotency_key":"01945c90-7a10-7000-8000-000000000001","text":"Summarize my morning"}'

# Resume the session stream from any durable event cursor
curl -N https://agent.example.com/usp/v1/sessions/main/events \
  -H "Authorization: Bearer $TOKEN" \
  -H "Last-Event-ID: ep_a1:42"
```

```text
id: ep_a1:43
event: tool.started
data: {"seq":43,"ts":"2026-12-15T14:00:01Z","tool_call_id":"tc_1","tool_name":"calendar_events","title":"Checking calendar"}

event: text.delta
data: {"run_id":"run_1","message_id":"msg_9","delta":"You have two meetings "}

id: ep_a1:44
event: message.created
data: {"seq":44,"ts":"2026-12-15T14:00:02Z","message_id":"msg_9","role":"assistant","parts":[{"type":"text","text":"You have two meetings before noon."}]}
```

See [`examples/minimal-usp-server/server.ts`](examples/minimal-usp-server/server.ts) for a complete,
runnable single-file Bun backend using `@unharness/protocol/server` that serves the PWA and passes
the USP conformance suite out of the box.

### 3. Share Sheet, Action Button & scripts (`send`-only tokens)

Mint a least-privilege `send`-scoped token so an iOS Shortcut or cron script can submit prompts,
URLs, or photos without being able to read threads or approve tools (`403 forbidden`):

```sh
bun run --cwd packages/reference-server pair --scopes send --url https://agent.example.ts.net
```

Full Apple Shortcut steps (Share Sheet + Action Button) are in
[`docs/ios-shortcut.md`](docs/ios-shortcut.md).

### 4. Bridge local coding agents (ACP)

Expose headless coding agents (Claude Code, Codex, or any ACP v1/v2 agent) over USP with
`packages/bridge`—either as a standalone home backend serving the PWA same-origin with terminal QR
pairing and push doorbells, or alongside a personal assistant via the content-free attention
webhook:

```sh
# Copy and edit the example config (allowed roots, agent argv, env allowlist)
cp packages/bridge/examples/bridge.example.json ./bridge.json
bun run --cwd packages/bridge doctor -- --config ./bridge.json

# Start the bridge and print a pairing link + terminal QR
bun run --cwd packages/bridge serve -- --config ./bridge.json --pair
```

See [`docs/bridge.md`](docs/bridge.md) for install, per-agent setup, pairing, `doctor`, and
security invariants.

### 5. Verify any backend with one command

Run the executable `usp/1` conformance suite against any backend (includes a native TCP TLS 1.3
`X25519MLKEM768` post-quantum handshake probe on `https://` targets):

```sh
bun run --cwd packages/protocol conformance \
  --url https://agent.example.com \
  --pair 'https://agent.example.com/#pair=<code>'
```

Shared client and adapter fixtures live in `packages/protocol/`: eleven golden JSONL streams paired
with expected snapshots (`packages/protocol/golden/*.jsonl` and `*.snapshot.json`) plus RFC 8785
JCS and `action_hash` test vectors (`packages/protocol/vectors/`).

## Examples

| Example                                                        | What it shows                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`examples/homelab-agent/`](examples/homelab-agent/)           | Production homelab: `socket-proxy`, Traefik v3, PQ Cloudflare Tunnel, baked PWA |
| [`examples/traefik-cloudflare/`](examples/traefik-cloudflare/) | Minimal single-file Traefik + Cloudflare Tunnel compose stack                   |
| [`examples/tailscale-serve/`](examples/tailscale-serve/)       | Tailnet-only HTTPS deployment with loopback bind + `tailscale serve`            |
| [`examples/minimal-usp-server/`](examples/minimal-usp-server/) | Single-file runnable Bun USP backend (`server.ts`) passing `usp/1` conformance  |

## Documentation

| Doc                                                      | Covers                                                                                |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [`docs/bridge.md`](docs/bridge.md)                       | Standalone ACP coding-agent bridge: config, per-agent setup, pairing QR, and `doctor` |
| [`docs/deployment.md`](docs/deployment.md)               | Hardened household containers, Traefik/Tailscale, PQ TLS/SSH, iPhone PWA + push       |
| [`docs/agent-integration.md`](docs/agent-integration.md) | Wiring a durable personal agent onto USP, same-origin serving, Mac host MCP bridge    |
| [`docs/protocol.md`](docs/protocol.md)                   | Pre-release `usp/1` wire contract (normative schemas in `packages/protocol/schemas/`) |
| [`docs/security.md`](docs/security.md)                   | Threat model, PQ transport, scoped auth, `action_hash`, CSP, content-free push        |
| [`docs/design.md`](docs/design.md)                       | Layout, thread, Needs You dock, composer, approvals, offline states, shortcuts        |
| [`docs/architecture.md`](docs/architecture.md)           | Home backend model, monorepo stack, performance budgets, pitfalls, non-goals          |
| [`docs/ios-shortcut.md`](docs/ios-shortcut.md)           | iOS Share Sheet & Action Button Shortcut recipe with `send`-only bearer tokens        |

## Development

Install [mise](https://mise.jdx.dev/) and bootstrap tools, hooks, and Playwright browsers:

```sh
mise trust && mise install
mise exec -- task init
mise exec -- task ci
```

| Command                                       | Runs                                                                            |
| --------------------------------------------- | ------------------------------------------------------------------------------- |
| `bun run --cwd apps/web dev`                  | Vite dev server (proxies `/usp/v1` to `packages/reference-server`)              |
| `bun run --cwd packages/reference-server dev` | Persistent SQLite reference backend on `127.0.0.1:4174`                         |
| `task fix`                                    | Auto-format Biome (TS/JS/JSON) + Prettier (YAML/Markdown)                       |
| `task check:web-bundle`                       | Build `apps/web` and enforce strict CSP + `< 150 KB` gzipped initial JS         |
| `task test`                                   | Unit & contract tests across scripts and workspace packages                     |
| `task e2e`                                    | Playwright scenario, security, and performance-budget suite (`e2e/`)            |
| `task ci`                                     | Full gate: Betterleaks, static checks, contract check, bundle, tests, E2E       |
| `task ci:linux`                               | Full `task ci` gate inside an Ubuntu 24.04 Docker container (matches GitHub CI) |
| `task ci:apple`                               | Swift 6 `UnharnessKit` tests (macOS) + iOS/iPadOS compilation (`apps/apple`)    |

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced locally via
Lefthook.

## License

Unharness and the Unharness Session Protocol (USP) specification are licensed under the
[MIT License](LICENSE).
