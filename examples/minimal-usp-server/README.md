# Minimal USP Server

A single-file Bun backend (`server.ts`) built on `@unharness/protocol/server` that serves the
Unharness PWA same-origin and implements the full core `usp/1` contract: pairing, scoped auth,
resumable SSE, streamed token deltas, collapsed tool activity, and content-bound approvals.

## Run

From the repository root:

```sh
bun run --cwd apps/web build
bun examples/minimal-usp-server/server.ts
```

Open the printed `http://127.0.0.1:4175/#pair=...` link in your browser:

- A sample **Create calendar event** approval card waits in the **Needs You** dock on first load.
- Send any message to see a collapsed tool step (`Inspecting prompt`) followed by streamed prose.
- Send `approve` to trigger a fresh content-bound approval card.

## Verify with the Conformance Suite

With the server running, pass the printed `#pair=` link to the USP conformance runner:

```sh
bun run --cwd packages/protocol conformance \
  --url http://127.0.0.1:4175 \
  --pair 'http://127.0.0.1:4175/#pair=<code>'
```

All 12 core `usp/1` checks pass out of the box (including fail-closed `401`, replay protection,
`Last-Event-ID` resume, live-delta isolation, idempotency, and `action_hash` verification).

## Adapting for a Real Agent

1. Replace the in-memory `DeviceRegistry` / `UspSessionHub` with SQLite-backed stores (see
   `packages/reference-server/src/store.ts` and `docs/agent-integration.md`).
2. Replace `runAgentTurn()` with your LLM / agent loop, emitting `tool.started` / `tool.completed`,
   `text.delta`, `message.created`, and `hub.requestApproval(...)` on gated tools.
3. Set `cookie: { secure: true }` behind HTTPS (Traefik + Cloudflare Tunnel or Tailscale Serve).
