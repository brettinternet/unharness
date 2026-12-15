# Personal Durable Agent Integration Guide

This document defines how a self-hosted durable personal assistant (such as a Bun + SQLite
`@earendil-works/pi-durable` agent) integrates with **Unharness** via **USP**, replacing Telegram
as the primary daily interface while preserving fail-closed host security and enabling clean
containerization.

## 1. Refactoring Surface Inside the Personal Agent

Add Unharness as a **first-class channel** (e.g. `src/channels/unharness.ts`) built on
`@unharness/protocol/server` and running alongside Telegram during cutover. Wire the channel right
after the protocol milestone and run it first as a **read-only mirror**: Telegram keeps handling
input while an installed PWA shows the same conversation live, which validates `pi-durable`
streaming against the real runtime on a real phone at no risk. Both channels feed the same durable
session, so messages sent from Telegram appear in the Unharness thread with `channel: "telegram"`
and nothing forks. Replying, approvals, and push move over next; Telegram is retired last (§4).

### Mapping Agent Primitives to USP

| Personal Agent Primitive                                      | USP Surface                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Primary durable conversation (`pi-durable`)                   | Session `main` with `default: true` (opened on launch)                                                                                                                                                                                                                                                 |
| Durable entry log                                             | Durable events with per-session `seq`; `epoch` regenerated when `.state/` is reset or restored                                                                                                                                                                                                         |
| `text_delta` / `thinking_delta` harness events                | Live `text.delta` / `thinking.delta`, then a durable `message.created` with final `parts[]`                                                                                                                                                                                                            |
| Narrow Tier-1 tools (`calendar_*`, `watch_*`)                 | `tool.started` / `tool.completed` with compact summary + optional lazy artifact                                                                                                                                                                                                                        |
| Background deep worker (`run_deep_task`)                      | `subagent.started` / `subagent.completed` (`run_id` optional when running outside an active root turn; shown in the activity line and dock while running)                                                                                                                                              |
| `when_busy: steer \| followUp`                                | `default_busy_mode`; per-message `mode: "steer" \| "follow_up"`                                                                                                                                                                                                                                        |
| `/stop` command                                               | `POST /usp/v1/sessions/main/stop`                                                                                                                                                                                                                                                                      |
| `PolicyGate` Tier-2 approvals                                 | `approval.requested` with full `args`; `hashToolInvocation` already computes `SHA-256(tool \0 canonicalJson(args))`                                                                                                                                                                                    |
| Approve → host-executed tool or single-use grant              | `POST /usp/v1/approvals/resolve` verifies `action_hash`, resolves atomically, broadcasts `approval.resolved`, returns `200`, and runs `resolveApproval` async: direct host tools emit `tool.started`/`tool.completed` with `approval_id` (no `run_id`), while Harness-dependent tools run a retry turn |
| "Approve all" inline button                                   | `batch_approvals: true`; one resolution per approval (`allow_once`), each with its own hash                                                                                                                                                                                                            |
| `CROSS-HOST WARNING` / `restricted` badges                    | `approval.requested.host_badge` & `approval.requested.warnings[]`                                                                                                                                                                                                                                      |
| Clarifying questions _(deferred; optional)_                   | Day 1 advertises `capabilities.questions: false`; later add a non-blocking `ask_user` tool (see below)                                                                                                                                                                                                 |
| `<copy>` outbound drafts & large excerpts                     | `artifact.created` (`kind: "draft" \| "markdown" \| "diff" \| "image"`)                                                                                                                                                                                                                                |
| Schedules, reminders, Watch/Herdr deltas                      | Server-originated `run.started` / `message.created` (`origin: "schedule" \| "proactive"`) + doorbell (sealed preview when the device registered a key)                                                                                                                                                 |
| Local `mlx_whisper` / Whisper STT                             | `POST /usp/v1/transcribe` returning a transcript the user reviews before sending                                                                                                                                                                                                                       |
| Tell / Pushover critical escalations                          | Unchanged siren. Resolving an approval (`approve` scope) or advancing the read cursor (`read` scope) acknowledges escalations and cancels Pushover tags; `POST /usp/v1/sessions/main/messages` with a `send`-only token MUST NOT silence escalations                                                   |
| Host slash commands (`/status`, `/usage`, `/new`, …)          | `commands[]` in `info`; a `/name` message is answered with `disposition: "handled"` and a `role: "system"` reply, with no model turn                                                                                                                                                                   |
| `/approve`, `/deny`, `/approvals`                             | Not exposed as commands. Approvals resolve only through `POST /usp/v1/approvals/resolve` with the echoed hash; the dock lists what is pending                                                                                                                                                          |
| `/new`, idle rollover, compaction                             | `marker.created` (`context_reset` \| `context_compacted`)                                                                                                                                                                                                                                              |
| Schedule inline-keyboard buttons (pause, resume, run, delete) | Plain language (those schedule tools are Tier 1) or the `/schedules` reply                                                                                                                                                                                                                             |
| iOS Shortcut / Action Button trigger                          | `POST /usp/v1/sessions/main/messages` with a `send`-scoped device token minted by the agent CLI                                                                                                                                                                                                        |
| Telegram `/pair`-style bootstrap                              | Agent CLI (or Telegram during cutover) mints the `#pair=` link                                                                                                                                                                                                                                         |

PolicyGate's `canonicalJson` sorts object keys by UTF-16 code unit and serializes leaves with
`JSON.stringify`, which matches RFC 8785 for valid JSON values, so the channel only adds the
`sha256:` prefix. The divergence is `undefined` (object members with `undefined` serialize as
invalid JSON instead of being omitted, and array `undefined` elements do not become `null`). Hash
the parsed JSON arguments (as stored in `argsJson`), never post-processed objects with `undefined`.

The agent should also read `client_context`: a voice message from a phone wants a short answer, and
`timezone` keeps scheduling correct while traveling.

### Server-Helper Persistence Notes (`@unharness/protocol/server`)

- **Out-of-band CLI pairing:** Pass a shared SQLite `pairingStore` (`PairingCodeStore`) alongside
  `store` (`DeviceStore`) into `DeviceRegistry` so a separate `task pair` CLI process can mint
  90-second single-use hashed pairing codes while the daemon is already running.
- **SQLite replay hydration:** When rebuilding a `SessionEventLog` on startup from a pruned SQLite
  `session_events` log, pass `initialLastSeq` / `initialReadSeq` (or append retained rows with
  explicit `options.seq`) so SSE `Last-Event-ID` cursors keep exact durable sequence numbers without
  forcing an epoch reset.

### Deferred `ask_user` Design (Optional Capability)

Because `capabilities.questions` is optional in USP, the personal agent does not need `ask_user`
for initial channel wiring or Telegram cutover (`capabilities.questions: false` on day 1). When
added in the personal agent repository, `ask_user` should be **non-blocking**—matching `PolicyGate`
and `run_deep_task` rather than holding an LLM turn open for hours:

1. Persist a pending question row in SQLite (`question_id`, `prompt`, `options`, `allow_text`,
   `expires_at`, `status`), emit `question.requested` to Unharness (and inline keyboard buttons to
   Telegram if still active), and return immediately so the model ends its turn cleanly.
2. When the user replies (`POST /usp/v1/sessions/main/messages` with `reply_to` and optional
   `option_id`), atomically close the question (`question.resolved`), append the user message, and
   submit the answer into the durable conversation to start the next turn.

## 2. Same-Origin Serving (Zero-CORS Default)

The simplest, most reliable self-hosted deployment serves `apps/web/dist` directly from the agent's
HTTP server behind Tailscale Serve HTTPS. That makes the agent the client's **home backend**: it
owns the push subscription and issues an `HttpOnly` cookie credential.

- `GET /` and static assets -> Unharness PWA bundle (`dist/`)
- `/usp/v1/*` -> USP API & resumable SSE endpoints
- **Benefits:** Single HTTPS origin (`https://agent.example.ts.net`), zero CORS configuration,
  `HttpOnly; SameSite=Strict; Secure` cookie credential, and iOS Home Screen Web Push readiness.

Build the production PWA bundle once (`bun run --cwd apps/web build` -> `apps/web/dist`), then embed
it in any Fetch-compatible backend with one helper call from `@unharness/protocol/server`:

```ts
import { createStaticBundleHandler } from "@unharness/protocol/server";

const serveWebBundle = createStaticBundleHandler({
    rootDir: "/path/to/apps/web/dist",
});

Bun.serve({
    hostname: "127.0.0.1",
    port: 4174,
    async fetch(request) {
        const url = new URL(request.url);
        if (url.pathname.startsWith("/usp/v1/")) {
            return handleUspRequest(request);
        }

        const staticResponse = await serveWebBundle(request);
        if (staticResponse !== null) {
            return staticResponse;
        }

        return new Response("Not Found", { status: 404 });
    },
});
```

`createStaticBundleHandler` enforces the security and caching invariants automatically:

- **Strict CSP & security headers:** Applies `STRICT_CSP_HEADER` (zero inline scripts, zero
  third-party origins, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, and `X-Frame-Options: DENY` on every response.
- **Path-traversal & symlink confinement:** Rejects `..`, percent-encoded traversal, backslashes,
  NUL bytes, and symlinks pointing outside `rootDir`.
- **PWA caching:** Sets `Cache-Control: no-cache` on `index.html`, `sw.js`, and
  `manifest.webmanifest`, `Cache-Control: public, max-age=31536000, immutable` on hashed
  `/assets/*` files, and weak `ETag` / `304 Not Modified` revalidation.
- **SPA fallback without swallowing API routes:** Falls back extensionless `GET`/`HEAD` paths to
  `index.html`, returns `404` for missing static files with extensions, and returns `null` for
  `/usp/v1/*` (configurable via `excludePrefixes`) and non-`GET`/`HEAD` methods.

Because only the home backend can wake the phone, the personal agent is also where attention from
other systems should converge. It already watches Herdr; a coding session that needs the user
becomes a proactive message or question in `main`, which the doorbell can deliver.

## 3. Containerized Server + Thin Mac Host Bridges

When moving the personal agent off a laptop onto an always-on server while keeping macOS and coding
integrations intact:

```text
  Home Server (Docker + Tailscale)                 Workstation (thin host bridges)
  ┌──────────────────────────────────────┐        ┌────────────────────────────────┐
  │ Container: personal-agent            │──SSH──▶│ macOS MCP (argv-only JXA)      │
  │  • Bun + SQLite (.state/ volume)     │ML-KEM  │ herdr MCP (worktrees/panes)    │
  │  • USP + embedded Unharness PWA      │        │ watch-pull + tell bridge       │
  ├──────────────────────────────────────┤        └────────────────────────────────┘
  │ Container: household-member-agent    │──HTTP─▶ Shared Family MCP only
  │  • Isolated .state/, keys, memory    │         (family calendar, home, web)
  │  • Zero path to workstation bridges  │
  └──────────────────────────────────────┘
```

### Container Checklist

1. **Decouple local host tools behind MCP:** Move macOS EventKit/JXA, Herdr, and Watch tools behind
   narrow stdio-over-SSH (or authenticated Tailscale HTTP) MCP servers so the agent container needs
   zero host-OS privileges.
2. **Preserve `trust_profile: restricted` enforcement at the bridge boundary:** Restricted host
   allowlists, Watch preview stripping, and vault path confinement remain enforced in deterministic
   TypeScript code—never delegated to prompts.
3. **One container per household member:** Each container gets its own `.state/` bind volume,
   `.env.local` secrets, `SOUL.local.md`, and strictly scoped `mcp.servers` config.

## 4. Cutover Gates

Telegram is retired in three steps. Each is proven on a real iPhone and a desktop, with the USP
conformance suite (`packages/protocol`) passing against the agent's `/usp/v1` endpoint throughout.

**Mirror** (Telegram still handles input):

- Pairing a phone from a `#pair=` link, then revoking it without affecting the desktop.
- The installed PWA shows the live conversation, including messages sent from Telegram.
- Cold-start hydration and `Last-Event-ID` catch-up after killing and reopening the iOS PWA,
  including reopening mid-answer (`message.partial`).
- The thread stays readable with Tailscale off and recovers when it returns.

**Parity** (Unharness does everything Telegram does daily):

- Mid-run `steer` and `stop` responsiveness during a multi-tool turn and a background deep worker.
- Cross-device approval race (opening one approval on desktop + phone, approving on phone, verifying
  instant dismissal on desktop and `already_resolved` on duplicate resolve).
- Reading the thread on one device clears the badge on the other and cancels a pending Pushover
  escalation.
- Unsolicited scheduled briefing + Watch alert waking the closed iOS PWA via push and opening the
  target.

**Cutover (`usp/1` declared):**

- Both channels validated end-to-end; Telegram polling is optional/disabled once running directly on
  Unharness, and the wire contract is declared stable as `usp/1` under `/usp/v1`.
- **Refinements folded in from the live homelab + iPhone cutover:**
    1. **Single durable sequence source:** Route _every_ durable event (including `POST /messages`,
       slash command replies, and `message.updated` transitions) through the backend's SQLite-backed
       event log rather than appending directly to an in-memory `SessionEventLog`. Otherwise a
       container restart rewinds `seq` below a browser's IndexedDB `last_seq` and causes clients to
       drop new user messages or leave optimistic bubbles stranded below replies.
    2. **Inline visual artifacts:** Attach visual `artifact_id`s produced by tool calls directly onto
       the assistant `message.created.parts` array (not only `tool.completed.artifact_id`) so images
       and charts render inline without requiring the user to expand collapsed tool activity.
    3. **Filter synthetic harness prompts and `<harness>` blocks:** Never emit internal reminder,
       schedule, Watch, or Inbox prompts as `role: "user"` chat bubbles, and omit internal
       `<harness>` / `Approval required (...)` tool-error rows that duplicate the dedicated
       `approval.requested` card.
    4. **Relative reminder delays:** Prefer `delay_seconds` (and reject past `due_iso`) on reminder
       tools so models never compute stale timestamps that fire instantaneously.
    5. **Container ergonomics:** Bake the built Unharness PWA bundle into `/srv/unharness-web`, expose
       a unified `/usr/local/bin/agent` CLI (`serve`, `pair`, `doctor`, `healthcheck`, `version`)
       using `exec bun` so the daemon stays PID 1, and support cloud voice STT fallback (OpenRouter
       first when `OPENROUTER_API_KEY` is present, falling back to OpenAI) for slim Linux containers
       without local Whisper binaries.
