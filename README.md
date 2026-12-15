# Unharness

An open, snappy, privacy-owned client and minimal Session Protocol (**USP**) for durable
personal AI assistants and remote agents.

```text
  Unharness Client (Desktop + Mobile PWA · optional native SwiftUI later)
     │  • Thread-first · Needs You dock above the composer
     │  • 60fps token streaming + instant mid-run Steer / Follow-up / Stop
     │  • One quiet activity line per stretch of thinking, tools, and subagents
     │  • Content-bound approvals, question quick replies, drafts, voice, Web Push
     │
     ▼  Unharness Session Protocol (USP — tiny HTTP + resumable SSE contract)
     ├──▶ Personal Durable Agent (native channel, 1 container per user, zero hub)
     ├──▶ Household Agent Container (isolated state, keys, and MCP tools)
     └──▶ Remote Coding Agents (Phase 2: ACP / Herdr bridge for pi, claude, codex)
```

## Why Unharness

Chat apps like Telegram were never built for always-on durable agents: no token streaming, no
collapsible tool/subagent visibility, no mid-run steering, clunky approval buttons, and third-party
platform custody over personal messages. Meanwhile, open-source agent suites bundle bloated UIs,
tight backend lock-in, or non-MIT cloud dependencies.

Unharness separates a **razor-minimal, ergonomic client** from a **tiny open session protocol** so
any self-hosted agent can offer a native-feeling desktop and mobile experience without surrendering
ownership, privacy, or speed.

It is built first for people who run a self-hosted, always-on assistant and reach it through a chat
app today, and second for people who want their coding agents in the same pocket client through a
bridge.

**Status:** Stable `usp/1` wire contract (`packages/protocol`, `packages/reference-server`,
`apps/web`), verified end-to-end on real iPhone PWA and desktop deployments.

## Documentation

- [Architecture](docs/architecture.md) — Home backend model, stack, performance budgets, pitfalls,
  topologies, agent experience, delivery order, and explicit non-goals.
- [Design Direction](docs/design.md) — The three jobs, layout, thread, dock, composer, approval
  cards, connection states, notifications, and visual direction.
- [Unharness Session Protocol (USP)](docs/protocol.md) — Pairing, capability discovery,
  durable/live resumable SSE, event catalog, steering, commands, read cursors, questions,
  content-bound approvals, scoped credentials, push doorbell, and ACP bridge mapping.
- [Security Model](docs/security.md) — Transport & post-quantum verification, pairing and
  header-only auth, scoped credentials, on-device `action_hash` verification, exfiltration-safe
  rendering, and content-free push with sealed previews.
- [Household Container Deployment Guide](docs/deployment.md) — Hardened 1-container-per-person
  deployment behind Traefik + Cloudflare Tunnel or Tailscale Serve, hybrid post-quantum TLS/SSH
  verification, `/usp/v1/pair` rate-limiting, and iPhone PWA + sealed-preview setup.
- [Personal Agent Integration Guide](docs/agent-integration.md) — Refactoring a durable personal
  agent onto USP and containerizing per household member.
- [iOS Shortcut Recipe](docs/ios-shortcut.md) — Minting a `send`-only device token and sharing
  text, URLs, images, and Action Button prompts over Tailscale HTTPS.

## Quick start

Install [mise](https://mise.jdx.dev/):

```sh
mise trust
mise install
mise exec -- task init
mise exec -- task ci
```

Inspect the prioritized project backlog:

```sh
mise exec backlog -- bl ls
mise exec backlog -- bl next --explain
```

## Reference server (`packages/reference-server`)

A deterministic Bun + SQLite USP (`usp/1`) backend binding `127.0.0.1:4174` by default. When
`apps/web/dist` is built (`task check:web-bundle`), it also serves the production PWA bundle
same-origin at `/` beside `/usp/v1/*` with strict CSP headers via `createStaticBundleHandler`:

```sh
# Start the default SQLite-backed dev server (or one of the 5 named scenarios)
bun run --cwd packages/reference-server dev
bun run --cwd packages/reference-server scenario fast-stream
bun run --cwd packages/reference-server scenario long-thread
bun run --cwd packages/reference-server scenario approval-race
bun run --cwd packages/reference-server scenario proactive-briefing
bun run --cwd packages/reference-server scenario offline-resume

# Mint a scoped pairing link and manage paired devices via CLI
bun run --cwd packages/reference-server pair --scopes read,send,approve
bun run --cwd packages/reference-server devices list
bun run --cwd packages/reference-server devices revoke <device_id>
```

## Conformance suite (`packages/protocol`)

Run the executable USP (`usp/1`) conformance suite against any backend URL and pairing link:

```sh
# Human-readable or machine-readable JSON report
bun run --cwd packages/protocol conformance --url http://127.0.0.1:4174 --pair 'http://127.0.0.1:4174/#pair=<code>' --json
```

Optional flags (`--cookie-pair`, `--read-only-pair`, `--send-only-pair`, `--expired-pair`) enable
cookie same-site `Origin` CSRF, scope-boundary (`403 forbidden`), and pairing-expiry checks;
`https://` targets are also probed over native TCP for TLS 1.3 `X25519MLKEM768` (`0x11ec`).

Deterministic golden JSONL streams for all five named scenarios are published in
`packages/protocol/golden/` (`fast-stream.jsonl`, `long-thread.jsonl`, `approval-race.jsonl`,
`proactive-briefing.jsonl`, `offline-resume.jsonl`) for adapter authors. Regenerate or check drift
with `bun run --cwd packages/reference-server generate:golden` / `check:golden`.

## PWA shell (`apps/web`)

Installable Desktop + Mobile PWA built with Vite, React 19, Tailwind CSS v4, Base UI, and Zustand
with system font stacks, strict CSP, and an offline app-shell service worker:

```sh
# Start the Vite dev server (proxies /usp/v1 to API_URL for same-origin cookie pairing)
bun run --cwd apps/web dev

# Build production bundle and verify strict CSP, PWA assets, and <150 KB gzipped initial JS
task check:web-bundle
```

## E2E and performance checks (`task e2e`)

`task e2e` builds `apps/web/dist`, starts `packages/reference-server` in named scenarios serving the
built client same-origin at `/`, and runs Playwright checks in `e2e/`:

- `e2e/fast-stream.test.ts` — Traces `fast-stream` (100 tokens/s) at 4x CPU throttle and fails if
  any main-thread task exceeds 50 ms or the view fails to stay pinned to the end.
- `e2e/long-thread.test.ts` — Pages through `long-thread` (2,000 durable events) and fails if
  rendered rows (> 80), DOM nodes (> 1,500), or scroll-anchor jump (> 2 px) exceed budget.
- `e2e/offline-resume.test.ts` — Guards `offline-resume` live-to-durable replacement and reload
  resume without duplicate messages.
- `e2e/markdown-injection.test.ts` — Guards against raw HTML/script execution, `javascript:`/`data:`
  links, and automatic remote Markdown image fetches.
- `e2e/voice-and-shortcut.test.ts` — Guards cross-browser voice recording codec probing,
  `/usp/v1/transcribe` review flow, cancel/permission-denial handling, and `send`-scoped Shortcut
  token isolation.

Install Playwright's Chromium binary once per machine with `task setup:browsers` (included in
`task init`).

### Adding a scenario check

Keep `e2e/` small: each client item adds the one check that proves its critical path. Create a new
file `e2e/<scenario>.test.ts` using `launchE2EBrowser` and `withScenario` from `e2e/helpers.ts`:

```ts
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { Browser } from "playwright";
import { launchE2EBrowser, withScenario } from "./helpers";

let browser: Browser;

beforeAll(async () => {
    browser = await launchE2EBrowser();
});

afterAll(async () => {
    await browser?.close();
});

describe("E2E: approval-race", () => {
    test("verifies action_hash binding and resolves once", async () => {
        await withScenario(browser, { scenario: "approval-race" }, async ({ page }) => {
            // Assert the critical user-visible invariant on the built client.
            expect(await page.locator('[data-testid="thread-items"]').isVisible()).toBe(true);
        });
    });
});
```

Run `task e2e` to execute all `e2e/*.test.ts` files against a fresh production build (`task ci` runs
`task e2e` automatically).

## Fast feedback & checks

```sh
task check:staged     # Staged files only (Biome, Prettier, ShellCheck, Betterleaks, Varlock)
task check:scripts    # Biome + ShellCheck
task check:format     # Prettier (YAML & Markdown)
task check:web-bundle # Build apps/web and enforce strict CSP + <150 KB gzipped JS budget
task check:backlog    # Validate native bl backlog
task typecheck        # TypeScript strict check across scripts, E2E checks, and workspaces
task security         # Betterleaks secret scan
task test             # Automated tests (scripts + workspaces)
task e2e              # Playwright scenario & performance budget checks against reference-server
task ci               # Full local & CI gate
task fix              # Auto-format Biome + Prettier
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced locally by
`scripts/check-commit-message` via Lefthook.

## License

Unharness and the Unharness Session Protocol (USP) specification are licensed under the
[MIT License](LICENSE).
