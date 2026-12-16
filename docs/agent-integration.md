# Personal Durable Agent Integration Guide

How a self-hosted durable personal assistant (such as a Bun + SQLite `@earendil-works/pi-durable`
agent) integrates with **Unharness** via **USP** (`usp/1`), replacing Telegram as the daily
interface while preserving fail-closed host security and clean containerization.

For a complete, runnable single-file example built on `@unharness/protocol/server`, see
[`examples/minimal-usp-server/server.ts`](../examples/minimal-usp-server/server.ts). For a
production homelab container setup, see [`examples/homelab-agent/`](../examples/homelab-agent/).

## 1. Wiring Unharness as a First-Class Channel

Add Unharness alongside any existing channel (e.g. `src/channels/unharness.ts`) using
`@unharness/protocol/server`. Both channels feed the same durable session, so messages from Telegram
appear in Unharness with `channel: "telegram"` and nothing forks during cutover.

### Mapping Agent Primitives to USP

| Agent Primitive                               | USP Surface                                                                                                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary durable session (`pi-durable`)        | Session `main` with `default: true` (opened on launch)                                                                                                                                         |
| Durable entry log                             | Per-session monotonic `seq`; `epoch` regenerated when `.state/` is reset or restored                                                                                                           |
| `text_delta` / `thinking_delta` stream events | Live `text.delta` / `thinking.delta`, then one durable `message.created` with final `parts[]`                                                                                                  |
| Tier-1 tools (`calendar_*`, `watch_*`)        | `tool.started` / `tool.completed` with compact summary + optional lazy artifact                                                                                                                |
| Background deep worker (`run_deep_task`)      | `subagent.started` / `subagent.completed` (`run_id` optional outside a root turn; shown in activity line & dock)                                                                               |
| `when_busy: steer \| followUp`                | `default_busy_mode`; per-message `mode: "steer" \| "follow_up"`                                                                                                                                |
| `/stop`                                       | `POST /usp/v1/sessions/main/stop`                                                                                                                                                              |
| `PolicyGate` Tier-2 approvals                 | `approval.requested` with full `args` and `action_hash = "sha256:" + SHA-256(tool \0 JCS(args))`                                                                                               |
| Approve → execute tool or grant               | `POST /usp/v1/approvals/resolve` verifies `action_hash`, consumes atomically, broadcasts `approval.resolved`, returns `200`, runs async (direct tools omit `run_id` with `approval_id`)        |
| "Approve all" button                          | `batch_approvals: true`; per-item `allow_once` resolution, each with its own echoed `action_hash`                                                                                              |
| `CROSS-HOST WARNING` / `restricted` badges    | `approval.requested.host_badge` & `approval.requested.warnings[]`                                                                                                                              |
| Clarifying questions _(optional)_             | Advertise `capabilities.questions: false` until a non-blocking `ask_user` tool is added                                                                                                        |
| Outbound drafts & large excerpts (`<copy>`)   | `artifact.created` (`kind: "draft" \| "markdown" \| "diff" \| "image"`)                                                                                                                        |
| Schedules, reminders, Watch/Herdr alerts      | Server-originated `run.started` / `message.created` (`origin: "schedule" \| "proactive"`) + doorbell                                                                                           |
| Rating proactive briefings and alerts (+1/-1) | `message_feedback: true`; `PUT /usp/v1/sessions/main/messages/:message_id/feedback` appends durable `message.feedback` (`rating: "up" \| "down" \| null`, `note?`) for the agent to learn from |
| Local `mlx_whisper` / cloud STT               | `POST /usp/v1/transcribe` returning a transcript for composer review before sending                                                                                                            |
| Critical escalations (Tell / Pushover)        | Resolving an approval (`approve` scope) or advancing read cursor (`read` scope) cancels escalations; `send`-only `POST /messages` MUST NOT silence escalations                                 |
| Host slash commands (`/status`, `/new`, …)    | `commands[]` in `GET /info`; answered with `disposition: "handled"` + `role: "system"` reply (no LLM turn)                                                                                     |
| `/approve`, `/deny`, `/approvals`             | Never exposed as commands; approvals resolve only through `POST /approvals/resolve` with echoed `action_hash`                                                                                  |
| `/new`, idle rollover, compaction             | `marker.created` (`context_reset` \| `context_compacted`)                                                                                                                                      |
| iOS Share Sheet / Action Button               | `POST /usp/v1/sessions/main/messages` with a `send`-scoped bearer token ([`docs/ios-shortcut.md`](./ios-shortcut.md))                                                                          |

**`action_hash` detail:** Hash the parsed JSON arguments (`argsJson`), never objects containing
JavaScript `undefined` properties, so `SHA-256(tool_name || 0x00 || JCS(args))` matches RFC 8785
identically on client and server. Read `client_context` (`device`, `input`, `timezone`) to keep
mobile/voice answers concise and schedules accurate while traveling.

### Server-Helper Persistence Notes (`@unharness/protocol/server`)

- **Out-of-band CLI pairing:** Pass a shared SQLite `pairingStore` (`PairingCodeStore`) alongside
  `store` (`DeviceStore`) into `DeviceRegistry` so a separate `agent pair` CLI process can mint
  90-second single-use hashed codes while the daemon is running.
- **SQLite replay hydration:** When rebuilding `SessionEventLog` on startup from a pruned SQLite
  `session_events` table, pass `initialLastSeq` / `initialReadSeq` (or append retained rows with
  explicit `options.seq`) so `Last-Event-ID` cursors preserve sequence numbers without forcing an
  epoch reset.
- **Non-blocking `ask_user` (optional):** If enabling `capabilities.questions: true`, persist the
  question row in SQLite, emit `question.requested`, and return immediately so the model ends its
  turn cleanly. Resolve atomically on `POST /messages` with `reply_to` and start the next turn.

## 2. Same-Origin Serving (Zero-CORS Default)

Serve `apps/web/dist` directly from the agent's HTTP server at `/` alongside `/usp/v1/*`. That makes
the agent the client's **home backend**: single HTTPS origin, zero CORS, `HttpOnly; SameSite=Strict;
Secure` cookies, and iOS Home Screen Web Push readiness.

```ts
import { createStaticBundleHandler } from "@unharness/protocol/server";

const serveWebBundle = createStaticBundleHandler({
    rootDir: process.env.UNHARNESS_WEB_DIST_DIR ?? "/srv/unharness-web",
});

Bun.serve({
    hostname: process.env.UNHARNESS_BIND ?? "127.0.0.1",
    port: Number(process.env.UNHARNESS_PORT ?? 4174),
    async fetch(request) {
        if (new URL(request.url).pathname.startsWith("/usp/v1/")) {
            return handleUspRequest(request);
        }
        return (await serveWebBundle(request)) ?? new Response("Not Found", { status: 404 });
    },
});
```

`createStaticBundleHandler` enforces all static invariants automatically:

- **Strict CSP & security headers** (`STRICT_CSP_HEADER`, `nosniff`, `no-referrer`, `DENY`).
- **Path-traversal & symlink confinement** inside `rootDir`.
- **PWA caching:** `no-cache` on `index.html`, `sw.js`, and `manifest.webmanifest`; `immutable` on
  hashed `/assets/*`; weak `ETag` / `304` revalidation.
- **SPA fallback** on extensionless `GET`/`HEAD` paths while returning `null` for `/usp/v1/*`.

## 3. Containerized Server + Thin Mac Host Bridges

Run the durable agent on an always-on Linux server while keeping macOS-native tools (EventKit/JXA,
Herdr, Watch, Tell) on a Mac behind an allowlisted stdio MCP bridge over post-quantum SSH:

```text
  Home Server (Docker + Traefik / Tailscale)       Workstation (thin host bridge)
  ┌──────────────────────────────────────┐        ┌────────────────────────────────┐
  │ Container: personal-agent            │──SSH──▶│ host-mcp-bridge.ts             │
  │  • Bun + SQLite (.state/ volume)     │ML-KEM  │  • --groups macos,herdr,watch  │
  │  • USP + baked /srv/unharness-web    │        │  • argv-only, fail-closed      │
  ├──────────────────────────────────────┤        └────────────────────────────────┘
  │ Container: household-member-agent    │──HTTP─▶ Shared Family MCP only
  │  • Isolated .state/, keys, memory    │         (calendar, home, web)
  │  • Zero path to workstation bridges  │
  └──────────────────────────────────────┘
```

Build a self-contained image baking `@unharness/protocol` and `apps/web/dist` with BuildKit named
contexts (full template in
[`examples/homelab-agent/Dockerfile.agent`](../examples/homelab-agent/Dockerfile.agent)):

```sh
bun run --cwd ../unharness/apps/web build
docker buildx build \
  --build-context unharness-protocol=../unharness/packages/protocol \
  --build-context unharness-web=../unharness/apps/web/dist \
  -t ghcr.io/example/agent:latest .
```

Key container rules:

1. **Fail-closed host bridges:** Expose zero host tools unless explicitly listed in `--groups` /
   `allow_tools`. Preserve `trust_profile: restricted`, vault path confinement, and argv-only
   execution in deterministic TypeScript on the host.
2. **One container per household member:** Separate `.state/` bind/volume (`0700`), secrets,
   `agent.local.yaml`, `SOUL.local.md`, and subdomain.

## 4. Production Lessons Learned (Live Cutover Checklist)

Before cutting over from Telegram or another chat frontend, verify the USP conformance suite passes
and guard against five real-world failure modes surfaced during live homelab + iPhone cutover:

1. **Single durable sequence source:** Route _every_ durable event (`POST /messages`, slash-command
   replies, `message.updated`) through the SQLite-backed event log rather than appending only to an
   in-memory `SessionEventLog`. Otherwise a container restart rewinds `seq` below a browser's
   IndexedDB `last_seq` and strands optimistic user bubbles.
2. **Inline visual artifacts:** Attach visual `artifact_id`s produced by tool calls directly onto
   the assistant `message.created.parts` array (not only `tool.completed.artifact_id`) so images and
   charts render inline without expanding collapsed activity lines.
3. **Filter synthetic harness prompts & internal tool-error blocks:** Never emit internal reminder,
   schedule, Watch, or Inbox prompts as `role: "user"` chat bubbles, and omit internal `<harness>` /
   `Approval required (...)` tool-error rows that duplicate the dedicated `approval.requested` card.
4. **Relative reminder delays:** Prefer `delay_seconds` (and reject past `due_iso`) on reminder
   tools so models cannot compute stale timestamps that fire immediately.
5. **Slim-container ergonomics:** Bake `apps/web/dist` into `/srv/unharness-web`, install a unified
   `agent` CLI (`serve`, `pair`, `doctor`, `healthcheck`) using `exec bun` so the daemon stays PID 1
   and handles `SIGTERM` turn draining cleanly, and enable cloud STT fallback for Linux containers
   without local Whisper binaries.
6. **Voice STT vocabulary & cleanup:** To make `POST /usp/v1/transcribe` noticeably outperform OS
   keyboard dictation on technical prompts, pass a concise domain-vocabulary `prompt` hint (project
   names, hostnames, tool names, acronyms) to Whisper (`mlx_whisper` or cloud Whisper API). Any
   optional post-STT cleanup should limit itself to punctuation and filler words (`um`, `uh`)—never
   rewrite technical terms, file paths, or negations—and always return the transcript for composer
   review rather than auto-sending.
