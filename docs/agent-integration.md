# Personal Durable Agent Integration Guide

This document defines how a self-hosted durable personal assistant (such as a Bun + SQLite
`@earendil-works/pi-durable` agent) integrates with **Unharness** via **USP v1**, replacing Telegram
as the primary daily interface while preserving fail-closed host security and enabling clean
containerization.

## 1. Refactoring Surface Inside the Personal Agent

Add Unharness as a **first-class channel** (e.g. `src/channels/unharness.ts`) running alongside
Telegram during cutover, so you can validate daily use with zero regression risk before disabling
Telegram polling.

### Mapping Agent Primitives to USP v1

| Personal Agent Primitive                      | USP v1 Surface                                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Primary durable conversation (`pi-durable`)   | Pinned default session (`session_id: "main"`, `favorite: true`)                                                                                                                    |
| Streaming model text + thinking blocks        | `text.delta`, `thinking.delta` SSE events                                                                                                                                          |
| Narrow Tier-1 tools (`calendar_*`, `watch_*`) | `tool.started` / `tool.completed` with compact summary + optional lazy artifact                                                                                                    |
| Background deep worker (`run_deep_task`)      | `subagent.started` / `subagent.completed` (collapsible progress pill + summary)                                                                                                    |
| `when_busy: steer` / `followUp`               | `POST /v1/sessions/main/messages` (`mode: "steer" \| "follow_up"`)                                                                                                                 |
| `/stop` command                               | `POST /v1/sessions/main/stop`                                                                                                                                                      |
| `PolicyGate` Tier-2 SHA-256 approvals         | `approval.requested` -> `POST /v1/approvals/:id/resolve` (verifies `action_hash`)                                                                                                  |
| `CROSS-HOST WARNING` / `restricted` badges    | `approval.requested.host_badge` & `approval.requested.warnings[]`                                                                                                                  |
| `<copy>` outbound drafts & large excerpts     | `artifact.created` (`kind: "copy" \| "markdown" \| "diff" \| "image"`)                                                                                                             |
| Schedules, reminders, Watch/Herdr deltas      | Unsolicited `run.started` / `message.created` (`origin: "schedule" \| "proactive"`) + VAPID doorbell                                                                               |
| Local `mlx_whisper` / Whisper STT             | `POST /v1/sessions/main/voice` returning transcript + optional immediate send                                                                                                      |
| Critical unacknowledged Tell escalations      | Unchanged: `TellNotifier` / Pushover remains the high-reliability critical siren; resolving an approval or replying via USP v1 calls the existing `ack` + `cancelPushoverTag` path |

## 2. Same-Origin Serving (Zero-CORS Default)

The simplest, most reliable self-hosted deployment serves `apps/web/dist` directly from the agent's
HTTP server behind Tailscale Serve HTTPS:

- `GET /` and static assets -> Unharness PWA bundle (`dist/`)
- `/v1/*` -> USP v1 API & resumable SSE endpoints
- **Benefits:** Single HTTPS origin (`https://agent.example.ts.net`), zero CORS configuration,
  `HttpOnly; SameSite=Strict; Secure` cookie option, and instant iOS Home Screen Web Push readiness.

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

- Cold-start hydration and `Last-Event-ID` catch-up after killing and reopening the iOS PWA.
- Mid-run `steer` and `stop` responsiveness during a multi-tool turn and a background deep worker.
- Cross-device approval race (opening one approval on desktop + phone, approving on phone, verifying
  instant dismissal on desktop and `409` on duplicate resolve).
- Unsolicited scheduled briefing + Watch alert waking the closed iOS PWA via content-free VAPID push
  and deep-linking to the thread.
