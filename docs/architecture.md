# Architecture

How the system is put together. How it looks and behaves is in [design.md](./design.md).

## 1. Product Thesis

**Unharness** is the client you carry when a terminal doesn't make sense: a fast, privacy-owned
surface for durable personal AI assistants and remote agents, plus the minimal Session Protocol
(**USP**) that lets any backend use it.

Rather than wrapping interactive CLI terminals with brittle hook parsers or forcing agents onto a
heavy central hub (Postgres + Redis), Unharness inverts the seam:

1. **Standardize a tiny HTTP + resumable SSE session protocol** (`docs/protocol.md`).
2. **Native agent daemons** implement that protocol directly as a channel—preserving 100% fidelity
   on token streaming, mid-run steering, content-bound approvals, deep subagent work, and
   unsolicited proactive messages.
3. **CLI agents** (`pi`, `claude`, `codex`) plug into the _exact same_ client later through an
   optional bridge (`packages/bridge`) that runs them headless behind an adapter seam.
4. **The client needs no central broker.** It connects straight to its home backend. Client state is
   keyed by backend from the start, so secondary backends (a coding-agent bridge, a household
   container) are added later without a migration.

```text
  ┌──────────────────────────────────────────────────────────────────────┐
  │            UNHARNESS CLIENT (Desktop + Mobile PWA / SwiftUI)         │
  │  • Home backend first · secondary backends later · no central hub    │
  │  • Thread-first: opens into the default session · Needs You dock     │
  │  • Thread: 60fps streaming · Steer / Follow-up / Stop                │
  │  • One activity line per stretch of thinking, tools, and subagents   │
  │  • Content-bound approval cards · Question quick replies · Voice     │
  │  • IndexedDB cold-start cache · VAPID Web Push / APNs doorbell       │
  └──────────────────────────────────┬───────────────────────────────────┘
                                     │  Unharness Session Protocol (USP)
         ┌───────────────────────────┴───────────────────────────┐
         ▼                                                       ▼
  ┌──────────────────────────────┐            ┌──────────────────────────────┐
  │ BACKEND #1: Native Daemon    │            │ BACKEND #2: Optional Bridge  │
  │ Durable Personal Agent       │            │ (ACP + native adapters)      │
  │ • Bun + SQLite (1 container  │            │ • Exposes pi / claude /      │
  │   per household member)      │            │   codex over USP             │
  │ • Thin host MCP bridges      │            │ • Optional daemon mode to    │
  │   across private network     │            │   spawn sessions from UI     │
  └──────────────────────────────┘            └──────────────────────────────┘
```

### Home Backend

Every backend may serve the client bundle at `/`. The one a user installs the PWA from is that
install's **home backend**: it is same-origin (cookie credential, zero CORS) and it is the only
backend that can send push doorbells, because Web Push binds a service worker registration to one
VAPID key. The first release talks to the home backend only. Secondary backends, when they arrive,
are added cross-origin with bearer tokens and stay live while the client is open; attention from
them reaches a closed phone through the home backend's agent (for example, a personal assistant that
already watches coding sessions) or on next open.

### Bridge Seam

The bridge owns the agent processes it exposes and runs them headless, so every session yields
structured events and content-bound approvals. Adapters come in three tiers:

1. **ACP** (v1 and v2, negotiated per connection): one adapter for every agent with an ACP interface.
2. **Native** (Pi RPC first): where ACP loses fidelity that USP can carry, such as mid-run steer and
   queued follow-ups.
3. **`exec`:** a configured command that takes a prompt and streams text, for any other CLI. It has
   no tools, approvals, or steering.

The bridge does not attach to interactive terminal sessions. Scraping a pane cannot bind an approval
to the arguments that will run, so supervising terminal agents (through Herdr, for example) stays
with a personal assistant's own tools. A session moves between a terminal and the client by resuming
its ID, not by live attach.

## 2. Explicit Non-Goals (Anti-Bloat Guardrails)

To keep Unharness fast, maintainable, and comfortable to use daily, these are explicitly **out of
scope**:

- **No built-in LLM runtime or agent loop** inside the client. Backends own inference, memory,
  schedules, and tool execution.
- **No central hub database** (no required Postgres, Redis, or multi-tenant cloud sync server).
- **No Kanban boards, workspace file editors, or embedded terminal emulators.** Unharness is a
  calm conversational, approval, and artifact interface—not an IDE.
- **No generic shell execution** or implicit host access.
- **No third-party cloud telemetry, fonts, CDNs, or proprietary license gates.**
- **No message edit/fork.** Durable assistant logs are append-only; steering covers the correction
  case. Add it as a capability only when a backend needs it.

## 3. Recommended Stack

Single-language TypeScript monorepo on **Bun workspaces** with zero external database dependencies:

| Package / App               | Stack                                                                           | Responsibility                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `packages/protocol`         | TypeScript (strict), Zod 4 (`zod/mini` in the client), `fetch`-based SSE reader | Canonical USP schemas (JSON Schema + OpenAPI 3.2 output), client SDK, server helpers, conformance |
| `packages/reference-server` | Bun `Bun.serve` + `bun:sqlite`                                                  | Reference USP backend on the server helpers, with named scenarios for dev, E2E, perf, and demos   |
| `apps/web`                  | Vite, React 19, TypeScript, Tailwind CSS v4, Base UI, Zustand, PWA              | Snappy Desktop + Mobile PWA (installable on iOS/macOS/Linux/Android, same-origin embeddable)      |
| `packages/bridge` _(Ph. 2)_ | Bun + ACP, native (Pi RPC), and `exec` adapters                                 | Optional CLI/daemon exposing coding agents (`pi`, `claude`, `codex`) over USP                     |
| `apps/ios` _(Ph. 2)_        | SwiftUI (iOS / iPadOS / macOS)                                                  | Thin native Apple client over USP with APNs doorbell, Live Activities, PQ Face ID                 |

**Server helpers** (`@unharness/protocol/server`) own the parts every backend otherwise gets subtly
wrong:

- pairing codes and the device registry: hashed tokens, constant-time comparison, scopes, and the
  list and revoke calls behind a backend's admin CLI;
- the epoch + `seq` event log, the durable/live event split, `Last-Event-ID` replay and snapshot
  fallback, and keepalives;
- idempotency, cookie `Origin` checks, and read cursors;
- `action_hash` computation and atomic approval consumption;
- the push subscription registry, doorbell sealing, and delivery;
- same-origin serving of the client bundle with its Content-Security-Policy.

The reference server, the personal agent channel, and the bridge all use them, so security-critical
code is written once and conformance fixes land once.

**Named scenarios.** The reference server ships deterministic scenarios (`fast-stream`,
`long-thread`, `approval-race`, `proactive-briefing`, `offline-resume`). They are the single fixture
behind client development, `task e2e`, the performance budgets in §4, and demos.

### Why a Lean Custom Thread Renderer Over Heavy Chat Frameworks

Request-response chat UI kits assume every assistant message is initiated by a client `POST` and
streamed back on that same request. Durable personal assistants violate that assumption:

- Scheduled briefings, inbox alerts, and completed deep-worker summaries arrive **unsolicited** over
  a long-lived session stream.
- Two open devices (desktop + phone) must stay mirrored in real time, including mid-run `steer`
  updates and cross-device approval resolution.

Building the thread view with **React 19 + Zustand + incremental block Markdown** (while keeping USP
events aligned with AG-UI concepts so external adapters stay trivial) avoids fighting framework
assumptions and keeps the initial JS bundle under **150 KB gzipped**.

## 4. Performance Budgets

Budgets are outcomes measured against a named scenario, not mechanisms.

| Metric               | Budget                                                                                                        | Measured by                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Cold start           | `< 500 ms` on iPhone Home Screen PWA to first paint of cached thread (`< 100 ms` script-to-paint in Chromium) | Real iPhone Home Screen PWA measurement; `performance.measure` in `long-thread` |
| Initial JS (gzip)    | `< 150 KB`                                                                                                    | Bundle size check in `task ci`                                                  |
| Streaming smoothness | No main-thread task over 50 ms while streaming; the view stays pinned to the end                              | Trace of `fast-stream` (100 tokens/s) at 4x CPU throttle in `task e2e`          |
| Long thread          | Rendered DOM node count stays bounded as history grows                                                        | `long-thread` (2,000 durable events) in `task e2e`                              |
| Replay payload       | No deltas replayed; inline previews at most 4 KiB; full artifacts fetched lazily                              | Conformance suite                                                               |

Starting approach, kept only while the budgets hold:

- Accumulate deltas outside React state and flush once per animation frame.
- Parse only the streaming tail of Markdown; memoize finished blocks.
- Render recent history, page older events on scroll, and set `content-visibility: auto` on settled
  items.
- Lazy-load the syntax highlighter, artifact viewers, and voice recorder.

Add list virtualization only if `long-thread` misses its budget. It hides rows from browser find and
assistive tech, and reverse-scroll virtualization is still unreliable on iOS Safari.

## 5. Technical Pitfalls & Concrete Mitigations

1. **iOS Safari kills background SSE connections within seconds.**
    - _Mitigation:_ Never treat an SSE connection as permanent. Durable events carry
      `<epoch>:<seq>` IDs. On `visibilitychange` (`visible`), `online`, or reconnect, resume with
      `Last-Event-ID`, render catch-up until `replay.complete`, and deduplicate by `seq`.
2. **Browser mixed-content blocking breaks HTTPS PWA -> HTTP LAN backends.**
    - _Mitigation:_ Same-origin static serving from the home backend is the primary deployment
      (each agent container serves `apps/web/dist` behind a single Tailscale Serve HTTPS origin—zero
      CORS, zero mixed content). Secondary backends require HTTPS endpoints (e.g. Tailscale
      `*.ts.net` certs) with strict CORS allowlists.
3. **iOS Safari virtual keyboard breaks `100vh` chat layouts.**
    - _Mitigation:_ Layout strictly around `100dvh`, `window.visualViewport` height tracking, and
      `env(safe-area-inset-bottom)` so the composer stays pinned cleanly above the keyboard.
4. **Not every engine records WebM/Opus.**
    - _Mitigation:_ Probe `MediaRecorder.isTypeSupported` in priority order (`audio/webm;codecs=opus`
      -> `audio/mp4` -> default) and send the exact MIME type to the backend STT route.
5. **Cross-device approval races.**
    - _Mitigation:_ Backend enforces single-use atomic approval consumption and broadcasts
      `approval.resolved` on the session stream so every open device collapses the card
      immediately.
6. **iOS Web Push requires HTTPS + Home Screen installation + an explicit user gesture, has no
   notification action buttons, and removes subscriptions that receive silent pushes.**
    - _Mitigation:_ Never prompt for notification permission on boot; guide users through an
      explicit in-app setup flow showing connection status. Every doorbell shows a notification,
      delivered as a declarative push message so the engine shows a fallback even when the service
      worker never runs. Approvals are always resolved in the app, never from the notification.
7. **Web Push allows one VAPID key per service worker registration.**
    - _Mitigation:_ Only the home backend subscribes to push (§1). Secondary backends never ask.
8. **Sandboxed `srcdoc` iframes inherit the app's CSP.**
    - _Mitigation:_ Render HTML artifacts scriptless and SVG through `<img>`; defer interactive
      artifacts until a dedicated sandbox origin exists.
9. **A private-network backend is unreachable whenever the phone's VPN is off.** On iOS this is the
   common failure, not an edge case.
    - _Mitigation:_ Unreachable is a designed state (design.md §7): the cached thread stays
      readable and sends wait in the outbox. Sealed previews keep notifications useful without the
      backend. The deployment guide recommends Tailscale VPN On Demand.
10. **iOS has no Web Share Target.**
    - _Mitigation:_ The iOS share-sheet and Action Button path is a Shortcut that posts a message
      with a `send`-scoped token. A Web Share Target for Android and desktop can follow.

## 6. Multi-Scenario Topologies

1. **Solo Personal Assistant (Containerized):** One lightweight Bun + SQLite agent container on a
   home server serving the Unharness PWA same-origin over Cloudflare Tunnel + Traefik
   ([`examples/homelab-agent/`](../examples/homelab-agent/)) or Tailscale Serve HTTPS
   ([`examples/tailscale-serve/`](../examples/tailscale-serve/)), connecting outward over PQ SSH MCP
   to narrow host bridges (macOS EventKit/JXA, Herdr, Watch, Tell).
2. **Segregated Household Access:** One isolated container per household member (separate SQLite
   volume, secrets, `SOUL.local.md`, and strictly scoped MCP servers—e.g. shared family calendar
   only, zero access to personal work/dev bridges). Each person installs the PWA from their own
   container.
3. **Personal Assistant + Remote Coding Fleet (Phase 2):** Client connects to both the personal
   agent container (home) and an optional `packages/bridge` instance running on a workstation
   (exposing `pi`, `claude`, and `codex` sessions through its adapters), merging them into one view.
4. **Coding Agents Only (Phase 2):** For people without a personal assistant, the bridge itself is
   the home backend: it serves the PWA, prints a pairing QR, and sends doorbells when an agent needs
   an answer or approval.
5. **Third-Party Agent Adoption:** Any custom backend (Bun, Go, Python, Rust) implementing the ten
   required USP endpoints and passing the `packages/protocol` conformance suite works out of the box
   with the Unharness client (see [`examples/minimal-usp-server/`](../examples/minimal-usp-server/)).

## 7. Agent Experience

Unharness is built for agents on both sides of the wire.

- **A small UI vocabulary for agents:** Agents shape the interface only through typed events—
  `question.requested` for a choice, `approval.requested` for a consequential action,
  `artifact.created` with `kind: "draft"` for text the user will send, `subagent.*` for background
  work, `marker.created` when their context changes. Backends list `commands[]` for operations that
  need no model turn. The client never parses free text for UI intent.
- **Context for adapting replies:** `client_context` tells the agent whether the user is on a phone,
  speaking, or sharing content, and their local time zone.
- **Machine-checkable contract:** Per-event JSON Schema and OpenAPI 3.2 are generated from
  `packages/protocol` and committed. The generated JSON Schema is the normative contract, so a
  schema diff is a protocol change and prose that disagrees with it is a documentation bug.
- **Implementable without a human:** The conformance runner is one command against a base URL and a
  pairing link, emits JSON results, and ships golden JSONL streams of each named scenario. A coding
  agent can implement a backend from `docs/protocol.md` and iterate to green.

## 8. Delivery Order

The order tests the riskiest assumptions first and puts the real agent and a real phone in the loop
before the client is polished. Each stage ends with a gate on real hardware.

1. **Protocol:** Schemas, server helpers, reference server, and conformance.
2. **Mirror:** The personal agent serves a read-only thread to an installed PWA on a phone while
   Telegram still handles input. This proves install, reachability, resume, and rendering against
   real traffic.
3. **Parity:** Reply and steer, approvals and questions, and push. A push spike on a real iPhone
   runs before any push code is built on its assumptions.
4. **Cutover:** Drafts and artifacts, voice, and attachments. Both channels run side by side until
   two weeks pass without needing Telegram; then `usp/1` is declared.
5. **Expansion:** Multi-session navigation and daily-use polish.
6. **Live Voice:** A realtime voice model fronts the durable agent over both audio transports. The
   gate is a call from an iPhone Home Screen PWA that delegates work to the personal agent and
   resolves an approval on screen mid-call.
7. **General client:** The multi-agent session model, the coding-agent bridge, and secondary
   backends. The gate is a week of running a coding agent beside the personal assistant in one
   client, from a phone.
8. **Public release:** Freeze `usp/1`, publish the packages, and ship the landing page and demo.
   The gate is the personal agent building from the published packages alone and passing
   conformance.

A native client, a sandbox origin for interactive widgets, and interactive cards wait for evidence
from these stages.
