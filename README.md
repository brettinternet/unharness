# Unharness

An open, privacy-owned client and minimal Session Protocol (**USP**) for durable personal AI
assistants and remote agents.

No central hub database. No built-in LLM runtime. No third-party custody over personal messages.
Serve the static PWA same-origin from your own agent container, pair your phone in seconds, and
steer, approve, or check in from anywhere.

```text
┌──────────────────────────────────────────────────────────┐
│ Personal Assistant                        [main ▾]  [⚙]  │
├──────────────────────────────────────────────────────────┤
│ Scheduled · Morning briefing                             │
│ ▸ Calendar, Mail · 12s · 4 steps                         │
│                                                          │
│ You have two conflicts before noon. I drafted a reschedule│
│ note for Alex and queued a calendar update below.        │
│                                                          │
│                                  Move dentist to 3pm  ◄──│
├──────────────────────────────────────────────────────────┤
│ NEEDS YOU                                                │
│ ⚠ Create calendar event · Personal · 9m left   [Review]  │
├──────────────────────────────────────────────────────────┤
│ Message or /command…  (Enter steers live)     [🎤] [Send] │
└────────────────────────────┬─────────────────────────────┘
                             │  USP (usp/1 · HTTP + resumable SSE)
         ┌───────────────────┼───────────────────┐
         ▼                   ▼                   ▼
  Personal Agent      Household Container   Custom / Bridge
  (Bun + SQLite ·     (1 isolated container  (Any language ·
   self-hosted PWA)    per family member)     Phase 2 ACP/Herdr)
```

## Try it in 60 seconds

Build the PWA once and launch the deterministic reference server with a live pairing link:

```sh
bun install
bun run --cwd apps/web build
bun run --cwd packages/reference-server scenario approval-race --pair
```

Open the printed `http://127.0.0.1:4174/#pair=...` URL in your browser. Swap `approval-race` for
any of the five built-in scenarios to explore how Unharness behaves:

| Scenario             | What you see                                                                |
| -------------------- | --------------------------------------------------------------------------- |
| `approval-race`      | Content-bound approval cards, `action_hash` verification, Needs You dock    |
| `fast-stream`        | 100 tokens/s streaming with mid-run **Steer**, **Follow-up**, and **Stop**  |
| `proactive-briefing` | Unsolicited scheduled briefing, collapsed tool activity, outbound drafts    |
| `long-thread`        | 2,000 durable events paged on scroll with bounded DOM and unread anchor     |
| `offline-resume`     | Live-to-durable handoff, IndexedDB offline outbox, `Last-Event-ID` catch-up |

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

### 4. Verify any backend with one command

Run the executable `usp/1` conformance suite against any backend (includes a native TCP TLS 1.3
`X25519MLKEM768` post-quantum handshake probe on `https://` targets):

```sh
bun run --cwd packages/protocol conformance \
  --url https://agent.example.com \
  --pair 'https://agent.example.com/#pair=<code>'
```

Deterministic golden JSONL streams for all five scenarios live in `packages/protocol/golden/` for
adapter authors in any language.

## Examples

| Example                                                        | What it shows                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [`examples/homelab-agent/`](examples/homelab-agent/)           | Production homelab: `socket-proxy`, Traefik v3, PQ Cloudflare Tunnel, baked PWA |
| [`examples/traefik-cloudflare/`](examples/traefik-cloudflare/) | Minimal single-file Traefik + Cloudflare Tunnel compose stack                   |
| [`examples/tailscale-serve/`](examples/tailscale-serve/)       | Tailnet-only HTTPS deployment with loopback bind + `tailscale serve`            |
| [`examples/minimal-usp-server/`](examples/minimal-usp-server/) | Single-file runnable Bun USP backend (`server.ts`) passing `usp/1` conformance  |

## Documentation

| Doc                                                      | Covers                                                                             |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [`docs/deployment.md`](docs/deployment.md)               | Hardened household containers, Traefik/Tailscale, PQ TLS/SSH, iPhone PWA + push    |
| [`docs/agent-integration.md`](docs/agent-integration.md) | Wiring a durable personal agent onto USP, same-origin serving, Mac host MCP bridge |
| [`docs/protocol.md`](docs/protocol.md)                   | Stable `usp/1` wire contract (normative schemas in `packages/protocol/schemas/`)   |
| [`docs/security.md`](docs/security.md)                   | Threat model, PQ transport, scoped auth, `action_hash`, CSP, content-free push     |
| [`docs/design.md`](docs/design.md)                       | Layout, thread, Needs You dock, composer, approvals, offline states, shortcuts     |
| [`docs/architecture.md`](docs/architecture.md)           | Home backend model, monorepo stack, performance budgets, pitfalls, non-goals       |
| [`docs/ios-shortcut.md`](docs/ios-shortcut.md)           | iOS Share Sheet & Action Button Shortcut recipe with `send`-only bearer tokens     |

## Development

Install [mise](https://mise.jdx.dev/) and bootstrap tools, hooks, and Playwright browsers:

```sh
mise trust && mise install
mise exec -- task init
mise exec -- task ci
```

| Command                                       | Runs                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| `bun run --cwd apps/web dev`                  | Vite dev server (proxies `/usp/v1` to `packages/reference-server`)        |
| `bun run --cwd packages/reference-server dev` | Persistent SQLite reference backend on `127.0.0.1:4174`                   |
| `task fix`                                    | Auto-format Biome (TS/JS/JSON) + Prettier (YAML/Markdown)                 |
| `task check:web-bundle`                       | Build `apps/web` and enforce strict CSP + `< 150 KB` gzipped initial JS   |
| `task test`                                   | Unit & contract tests across scripts and workspace packages               |
| `task e2e`                                    | Playwright scenario, security, and performance-budget suite (`e2e/`)      |
| `task ci`                                     | Full gate: Betterleaks, static checks, contract check, bundle, tests, E2E |

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced locally via
Lefthook.

## License

Unharness and the Unharness Session Protocol (USP) specification are licensed under the
[MIT License](LICENSE).
