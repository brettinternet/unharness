# Architecture & UX Design

## 1. Product Thesis

**Unharness** is a fast, privacy-owned client and minimal Session Protocol (**USP v1**) for durable
personal AI assistants and remote agents.

Rather than wrapping interactive CLI terminals with brittle hook parsers or forcing agents onto a
heavy central hub (Postgres + Redis), Unharness inverts the seam:

1. **Standardize a tiny HTTP + resumable SSE session protocol** (`docs/protocol.md`).
2. **Native agent daemons** implement that protocol directly as a channel—preserving 100% fidelity
   on token streaming, mid-run steering, cryptographically bound approvals, deep subagent work, and
   unsolicited proactive messages.
3. **CLI agents** (`pi`, `claude`, `codex`) plug into the _exact same_ client later through an
   optional adapter (`packages/bridge` over ACP v2 / Herdr).
4. **The client aggregates multiple backends locally on the device**, giving a single clean sidebar
   across a personal assistant, household containers, and remote coding sessions with zero central
   broker.

```text
  ┌──────────────────────────────────────────────────────────────────────┐
  │            UNHARNESS CLIENT (Desktop + Mobile PWA / SwiftUI)         │
  │  • Multi-backend aggregation (client-side, zero central hub)         │
  │  • Sidebar: Needs You · Favorites · Active · Recent                  │
  │  • Thread: 60fps streaming · Steer / Follow-up / Stop / Edit         │
  │  • Collapsible thinking, tool calls, and subagent/deep-worker pills  │
  │  • Inline SHA-256 approval cards · Sandboxed artifacts · Voice       │
  │  • IndexedDB cold-start cache · VAPID Web Push / APNs doorbell       │
  └──────────────────────────────────┬───────────────────────────────────┘
                                     │  Unharness Session Protocol (USP v1)
         ┌───────────────────────────┴───────────────────────────┐
         ▼                                                       ▼
  ┌──────────────────────────────┐            ┌──────────────────────────────┐
  │ BACKEND #1: Native Daemon    │            │ BACKEND #2: Optional Bridge  │
  │ Durable Personal Agent       │            │ (Phase 2: ACP v2 / Herdr)    │
  │ • Bun + SQLite (1 container  │            │ • Exposes pi / claude /      │
  │   per household member)      │            │   codex over USP v1          │
  │ • Thin host MCP bridges      │            │ • Optional daemon mode to    │
  │   across private network     │            │   spawn sessions from UI     │
  └──────────────────────────────┘            └──────────────────────────────┘
```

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

## 3. Recommended Stack

Single-language TypeScript monorepo on **Bun workspaces** with zero external database dependencies:

| Package / App               | Stack                                                                                | Responsibility                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| `packages/protocol`         | TypeScript (strict), Zod/TypeBox, OpenAPI 3.1 generator, `fetch`-based SSE reader    | Canonical USP v1 wire schemas, typed client SDK, capability helpers, conformance test suite  |
| `packages/reference-server` | Bun `Bun.serve` + `bun:sqlite`                                                       | Standalone mock/reference USP v1 backend for standalone client dev, E2E tests, and demos     |
| `apps/web`                  | Vite, React 19, TypeScript, Tailwind CSS v4, Base UI, Zustand, TanStack Virtual, PWA | Snappy Desktop + Mobile PWA (installable on iOS/macOS/Linux/Android, same-origin embeddable) |
| `packages/bridge` _(Ph. 2)_ | Bun + ACP v2 / Herdr adapter                                                         | Optional CLI/daemon exposing coding agents (`pi`, `claude`, `codex`) over USP v1             |
| `apps/ios` _(Ph. 2)_        | SwiftUI (iOS / iPadOS / macOS)                                                       | Thin native Apple client over USP v1 with APNs `.p8` doorbell, Live Activities, Face ID      |

### Why a Lean Custom Thread Renderer Over Heavy Chat Frameworks

Request-response chat UI kits assume every assistant message is initiated by a client `POST` and
streamed back on that same request. Durable personal assistants violate that assumption:

- Scheduled briefings, inbox alerts, and completed deep-worker summaries arrive **unsolicited** over
  a long-lived session stream.
- Two open devices (desktop + phone) must stay mirrored in real time, including mid-run `steer`
  updates and cross-device approval resolution.

Building the thread view with **React 19 + Zustand + TanStack Virtual + incremental block Markdown**
(while keeping USP v1 event payloads aligned with **AG-UI v1.0** so external adapters remain trivial)
avoids fighting framework assumptions and keeps the initial JS bundle under **150 KB gzipped**.

## 4. UX & Ergonomics Priorities

Every layout and interaction decision favors calmness, speed, and zero visual noise:

### Navigation & Session Triage

- **Ordered Sidebar / Mobile Drawer:**
    1. **Needs You** (pinned top only when pending approvals or explicit questions exist, with badge)
    2. **Favorites** (e.g. pinned Chief-of-Staff personal assistant)
    3. **Active** (subtle motion indicator for streaming or running background/subagent tasks)
    4. **Recent** (chronological across connected backends, filterable by backend)
- **Keyboard-first desktop ergonomics:** `Cmd+K` quick session switcher, `Cmd+Enter` send/steer,
  `Esc` stop active run, arrow navigation between pending approvals.

### Calm, Scannable Conversation View

- **Prose-first hierarchy:** Assistant responses take visual priority. Thinking blocks, Tier-1 tool
  calls, and subagent runs collapse into compact, single-line activity pills
  (`Calendar · 2 events`, `Deep worker · researching...`, `Watch · 3 deltas`) that expand cleanly on
  click/tap without flooding the transcript.
- **No unwanted auto-popups:** Artifacts and rich previews open on explicit tap into a desktop
  split drawer or mobile bottom sheet—never hijacking viewport focus on session reopen.
- **Dedicated Copy Cards:** Outbound drafts (messages, emails, PR replies) render in clean copyable
  cards with one-tap copy and inline quick-edit before copying.

### Responsive Mid-Run Control (Replacing Turn-by-Turn Rigidity)

- **Always-unlocked composer:** Typing while a run is active never locks the input.
    - Default action while busy: **Steer** (interrupts/redirects the active turn at a safe boundary).
    - Secondary toggle: **Queue** (`follow_up` after current turn completes).
    - Instant **Stop** control positioned beside Send, plus **Edit & resend** on prior user turns when
      the backend advertises `capabilities.edit`.
- **Sub-16ms optimistic feedback:** User messages appear immediately with a client-generated
  `idempotency_key` and reconcile seamlessly when echoed on the SSE stream.

### High-Signal Approval Cards

- Clear visual contrast with **action summary**, **host/trust badge** (including prominent
  `CROSS-HOST WARNING` or `RESTRICTED` indicators when supplied by the backend), **exact bound
  payload preview** (recipient, message body, calendar time, worktree/command), **expiry countdown**,
  and thumb-sized `[Approve]` / `[Deny]` controls (plus batch approval when backend policy allows).

### Voice & OS Hooks

- **Thumb-zone Voice button:** Tap-to-record or press-and-hold with live audio level meter, swipe or
  tap to cancel, automatic codec selection (`audio/webm;codecs=opus` on Chromium/Firefox,
  `audio/mp4` AAC on iOS Safari), uploading directly to the backend's STT endpoint (e.g., local
  `mlx_whisper` / Whisper).
- **OS integration:**
    - **PWA (Phase 1):** Installable Home Screen app, Web Share Target (share URLs/text/images into a
      session), iOS Shortcuts / Action Button compatible REST endpoint over Tailscale HTTPS.
    - **Native SwiftUI (Phase 2):** iOS Share Extension, Siri / App Intents, Lock Screen / Dynamic
      Island Live Activities, Face ID confirmation on high-risk approvals, on-device Speech dictation.

## 5. Performance Architecture & Budgets

| Metric                        | Target Budget                  | Mechanism                                                                          |
| ----------------------------- | ------------------------------ | ---------------------------------------------------------------------------------- |
| Cold-start perceived render   | `< 100 ms`                     | Render cached sessions + recent messages from IndexedDB, reconcile SSE delta async |
| Initial PWA JS bundle (gzip)  | `< 150 KB`                     | Lazy-load syntax highlighter, artifact viewers, and voice recorder on demand       |
| Streaming frame rate (mobile) | `60 fps` steady                | Accumulate SSE deltas in a mutable ref; flush to React state once per `rAF` tick   |
| Markdown re-parse cost        | `O(active block)`              | Freeze completed Markdown blocks with `React.memo`; only parse the streaming tail  |
| Long thread DOM node count    | Bounded (`@tanstack/virtual`)  | Virtualized timeline with sticky-bottom autoscroll that yields immediately on drag |
| Initial replay payload        | Bounded (inline preview <=4KB) | Server truncates large tool outputs; full artifacts/diffs fetched lazily by ID     |

## 6. Technical Pitfalls & Concrete Mitigations

1. **iOS Safari kills background `EventSource` connections within seconds.**
    - _Mitigation:_ Never treat an SSE connection as permanent. Every event carries a monotonic
      per-session `seq`. On `visibilitychange` (`visible`), `online`, or reconnect, resume with
      `Last-Event-ID`, render deterministic catch-up until `replay_complete`, and deduplicate by
      `seq`.
2. **Browser mixed-content blocking breaks HTTPS PWA -> HTTP LAN backends.**
    - _Mitigation:_ Support **same-origin static serving** as the primary self-hosted deployment
      (each agent container serves `apps/web/dist` directly behind a single Tailscale Serve HTTPS
      origin—zero CORS, zero mixed content). Multi-backend mode requires HTTPS endpoints (e.g.
      Tailscale `*.ts.net` certs) with strict backend CORS allowlists.
3. **iOS Safari virtual keyboard breaks `100vh` chat layouts.**
    - _Mitigation:_ Layout strictly around `100dvh`, `window.visualViewport` height tracking, and
      `env(safe-area-inset-bottom)` so the composer stays pinned cleanly above the keyboard.
4. **iOS Safari MediaRecorder does not support WebM/Opus.**
    - _Mitigation:_ Probe `MediaRecorder.isTypeSupported` in priority order (`audio/webm;codecs=opus`
      -> `audio/mp4` -> default) and send exact MIME type headers to the backend STT route.
5. **Cross-device approval races.**
    - _Mitigation:_ Backend enforces single-use atomic approval consumption (`409 Conflict` on
      duplicate/expired) and broadcasts `approval.resolved` on the session SSE stream so every open
      device collapses the card immediately.
6. **iOS Web Push requires HTTPS + Home Screen installation + explicit user gesture.**
    - _Mitigation:_ Never prompt for notification permission on boot; guide users through an explicit
      in-app notification setup flow showing connection status and fallback alert guidance.

## 7. Multi-Scenario Topologies

1. **Solo Personal Assistant (Containerized):** One lightweight Bun + SQLite agent container on a
   home server serving the Unharness PWA same-origin over Tailscale HTTPS, connecting outward over
   SSH/Tailscale MCP to narrow host bridges (macOS EventKit/JXA, Herdr, Watch, Tell).
2. **Segregated Household Access:** One isolated container per household member (separate SQLite
   volume, secrets, `SOUL.local.md`, and strictly scoped MCP servers—e.g. shared family calendar
   only, zero access to personal work/dev bridges). Each person installs the PWA pointing strictly
   to their own container.
3. **Personal Assistant + Remote Coding Fleet (Phase 2):** Client connects to both the personal
   agent container and an optional `packages/bridge` instance running on a workstation (exposing
   `pi`, `claude`, and `codex` sessions via ACP v2 / Herdr), merging them into one sidebar.
4. **Third-Party Agent Adoption:** Any custom backend (Bun, Go, Python, Rust) implementing the
   6-endpoint USP v1 contract and passing `packages/protocol` conformance tests works out of the
   box with the Unharness client.
