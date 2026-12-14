# Personal Durable Agent Integration Guide

This document defines how a self-hosted durable personal assistant (such as a Bun + SQLite
`@earendil-works/pi-durable` agent) integrates with **Unharness** via **USP v1**, replacing Telegram
as the primary daily interface while preserving fail-closed host security and enabling clean
containerization.

## 1. Refactoring Surface Inside the Personal Agent

Add Unharness as a **first-class channel** (e.g. `src/channels/unharness.ts`) running alongside
Telegram during cutover. Both channels feed the same durable session, so messages sent from
Telegram appear in the Unharness thread with `channel: "telegram"` and nothing forks.

### Mapping Agent Primitives to USP v1

| Personal Agent Primitive                         | USP v1 Surface                                                                                                         |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Primary durable conversation (`pi-durable`)      | Session `main` with `default: true` (opened on launch)                                                                 |
| Durable entry log                                | Durable events with per-session `seq`; `epoch` regenerated when `.state/` is reset or restored                         |
| `text_delta` / `thinking_delta` harness events   | Live `text.delta` / `thinking.delta`, then a durable `message.created` with final `parts[]`                            |
| Narrow Tier-1 tools (`calendar_*`, `watch_*`)    | `tool.started` / `tool.completed` with compact summary + optional lazy artifact                                        |
| Background deep worker (`run_deep_task`)         | `subagent.started` / `subagent.completed` (collapsible progress pill + summary)                                        |
| `when_busy: steer \| followUp`                   | `default_busy_mode`; per-message `mode: "steer" \| "follow_up"`                                                        |
| `/stop` command                                  | `POST /v1/sessions/main/stop`                                                                                          |
| `PolicyGate` Tier-2 approvals                    | `approval.requested` with full `args`; `hashToolInvocation` already computes `SHA-256(tool \0 canonicalJson(args))`    |
| Approve → host-executed tool or single-use grant | Unchanged; `POST /v1/approvals/resolve` calls the existing `resolveApproval` path after verifying `action_hash`        |
| "Approve all" inline button                      | `batch_approvals: true`; one resolution per approval, each with its own hash                                           |
| `CROSS-HOST WARNING` / `restricted` badges       | `approval.requested.host_badge` & `approval.requested.warnings[]`                                                      |
| Clarifying questions                             | New `ask_user` tool emitting `question.requested`; the answer arrives as a normal message with `reply_to`              |
| `<copy>` outbound drafts & large excerpts        | `artifact.created` (`kind: "draft" \| "markdown" \| "diff" \| "image"`)                                                |
| Schedules, reminders, Watch/Herdr deltas         | Server-originated `run.started` / `message.created` (`origin: "schedule" \| "proactive"`) + VAPID doorbell             |
| Local `mlx_whisper` / Whisper STT                | `POST /v1/transcribe` returning a transcript the user reviews before sending                                           |
| Tell / Pushover critical escalations             | Unchanged siren. Resolving an approval or advancing the read cursor acknowledges escalations and cancels Pushover tags |
| Telegram `/pair`-style bootstrap                 | Agent CLI (or Telegram during cutover) mints the `#pair=` link                                                         |

PolicyGate's `canonicalJson` sorts object keys by UTF-16 code unit and serializes leaves with
`JSON.stringify`, which is what RFC 8785 specifies, so the channel only adds the `sha256:` prefix.
The one divergence: an object member whose value is `undefined` serializes as invalid JSON instead
of being omitted. Hash the parsed JSON arguments (as stored in `argsJson`), never post-processed
objects.

The agent should also read `client_context`: a voice message from a phone wants a short answer, and
`timezone` keeps scheduling correct while traveling.

## 2. Same-Origin Serving (Zero-CORS Default)

The simplest, most reliable self-hosted deployment serves `apps/web/dist` directly from the agent's
HTTP server behind Tailscale Serve HTTPS. That makes the agent the client's **home backend**: it
owns the push subscription and issues an `HttpOnly` cookie credential.

- `GET /` and static assets -> Unharness PWA bundle (`dist/`)
- `/v1/*` -> USP v1 API & resumable SSE endpoints
- **Benefits:** Single HTTPS origin (`https://agent.example.ts.net`), zero CORS configuration,
  `HttpOnly; SameSite=Strict; Secure` cookie credential, and iOS Home Screen Web Push readiness.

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
  │  • USP v1 + embedded Unharness PWA   │        │ watch-pull + tell bridge       │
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

## 4. Cutover Verification

Before retiring Telegram as the daily client, run the USP v1 conformance suite
(`packages/protocol`) against the agent's `/v1` endpoint and verify:

- Pairing a phone from a `#pair=` link, then revoking it without affecting the desktop.
- Cold-start hydration and `Last-Event-ID` catch-up after killing and reopening the iOS PWA,
  including reopening mid-answer (`message.partial`).
- Mid-run `steer` and `stop` responsiveness during a multi-tool turn and a background deep worker.
- Cross-device approval race (opening one approval on desktop + phone, approving on phone, verifying
  instant dismissal on desktop and `already_resolved` on duplicate resolve).
- Reading the thread on one device clears the badge on the other and cancels a pending Pushover
  escalation.
- Unsolicited scheduled briefing + Watch alert waking the closed iOS PWA via content-free VAPID push
  and deep-linking to the thread.
