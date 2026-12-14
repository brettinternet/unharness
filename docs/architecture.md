# Architecture & UX Design

## 1. Product Thesis

**Unharness** is the client you carry when a terminal doesn't make sense: a fast, privacy-owned
surface for durable personal AI assistants and remote agents, plus the minimal Session Protocol
(**USP v1**) that lets any backend use it.

Rather than wrapping interactive CLI terminals with brittle hook parsers or forcing agents onto a
heavy central hub (Postgres + Redis), Unharness inverts the seam:

1. **Standardize a tiny HTTP + resumable SSE session protocol** (`docs/protocol.md`).
2. **Native agent daemons** implement that protocol directly as a channel—preserving 100% fidelity
   on token streaming, mid-run steering, content-bound approvals, deep subagent work, and
   unsolicited proactive messages.
3. **CLI agents** (`pi`, `claude`, `codex`) plug into the _exact same_ client later through an
   optional adapter (`packages/bridge` over ACP / Herdr).
4. **The client aggregates multiple backends locally on the device**, giving one view across a
   personal assistant, household containers, and remote coding sessions with zero central broker.

```text
  ┌──────────────────────────────────────────────────────────────────────┐
  │            UNHARNESS CLIENT (Desktop + Mobile PWA / SwiftUI)         │
  │  • Multi-backend aggregation (client-side, zero central hub)         │
  │  • Thread-first: opens into the default session · Needs You inbox    │
  │  • Thread: 60fps streaming · Steer / Follow-up / Stop                │
  │  • Collapsible thinking, tool calls, and subagent/deep-worker pills  │
  │  • Content-bound approval cards · Question quick replies · Voice     │
  │  • IndexedDB cold-start cache · VAPID Web Push / APNs doorbell       │
  └──────────────────────────────────┬───────────────────────────────────┘
                                     │  Unharness Session Protocol (USP v1)
         ┌───────────────────────────┴───────────────────────────┐
         ▼                                                       ▼
  ┌──────────────────────────────┐            ┌──────────────────────────────┐
  │ BACKEND #1: Native Daemon    │            │ BACKEND #2: Optional Bridge  │
  │ Durable Personal Agent       │            │ (Phase 2: ACP / Herdr)       │
  │ • Bun + SQLite (1 container  │            │ • Exposes pi / claude /      │
  │   per household member)      │            │   codex over USP v1          │
  │ • Thin host MCP bridges      │            │ • Optional daemon mode to    │
  │   across private network     │            │   spawn sessions from UI     │
  └──────────────────────────────┘            └──────────────────────────────┘
```

### Home Backend

Every backend may serve the client bundle at `/`. The one a user installs the PWA from is that
install's **home backend**: it is same-origin (cookie credential, zero CORS) and it is the only
backend that can send push doorbells, because Web Push binds a service worker registration to one
VAPID key. Other backends are added cross-origin with bearer tokens and stay live while the client
is open. Attention from them reaches a closed phone through the home backend's agent (for example,
a personal assistant that already watches coding sessions) or on next open.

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
- **No message edit/fork in v1.** Durable assistant logs are append-only; steering covers the
  correction case. Add it as a capability only when a backend needs it.

## 3. Recommended Stack

Single-language TypeScript monorepo on **Bun workspaces** with zero external database dependencies:

| Package / App               | Stack                                                                                | Responsibility                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `packages/protocol`         | TypeScript (strict), Zod 4 (`zod/mini` in the client), `fetch`-based SSE reader      | Canonical USP v1 schemas (JSON Schema + OpenAPI 3.2 output), client SDK, server helpers, conformance |
| `packages/reference-server` | Bun `Bun.serve` + `bun:sqlite`                                                       | Reference USP v1 backend for client dev, E2E tests, and demos, built on the server helpers           |
| `apps/web`                  | Vite, React 19, TypeScript, Tailwind CSS v4, Base UI, Zustand, TanStack Virtual, PWA | Snappy Desktop + Mobile PWA (installable on iOS/macOS/Linux/Android, same-origin embeddable)         |
| `packages/bridge` _(Ph. 2)_ | Bun + ACP / Herdr adapter                                                            | Optional CLI/daemon exposing coding agents (`pi`, `claude`, `codex`) over USP v1                     |
| `apps/ios` _(Ph. 2)_        | SwiftUI (iOS / iPadOS / macOS)                                                       | Thin native Apple client over USP v1 with APNs `.p8` doorbell, Live Activities, PQ Face ID           |

**Server helpers** (`@unharness/protocol/server`) own the parts every backend otherwise gets subtly
wrong: the epoch + `seq` event log, durable/live event split, `Last-Event-ID` replay and snapshot
fallback, keepalives, idempotency, read cursors, and `action_hash` computation and atomic approval
consumption. The reference server, the personal agent channel, and the bridge all use them, so
conformance fixes land once.

### Why a Lean Custom Thread Renderer Over Heavy Chat Frameworks

Request-response chat UI kits assume every assistant message is initiated by a client `POST` and
streamed back on that same request. Durable personal assistants violate that assumption:

- Scheduled briefings, inbox alerts, and completed deep-worker summaries arrive **unsolicited** over
  a long-lived session stream.
- Two open devices (desktop + phone) must stay mirrored in real time, including mid-run `steer`
  updates and cross-device approval resolution.

Building the thread view with **React 19 + Zustand + TanStack Virtual + incremental block Markdown**
(while keeping USP v1 events aligned with AG-UI concepts so external adapters stay trivial) avoids
fighting framework assumptions and keeps the initial JS bundle under **150 KB gzipped**.

## 4. UX & Ergonomics

Every layout and interaction decision favors calmness, speed, and zero visual noise.

### Navigation & Triage

- **Thread-first launch:** The app opens straight into the session marked `default` (or the last
  one viewed). There is no home screen to get past.
- **Two groups, in a desktop sidebar or mobile drawer:**
    1. **Needs You** lists individual approvals and questions across every connected backend, each
       answerable in place, with a badge count. It is hidden when empty.
    2. **Sessions** lists pinned sessions first (pins are client-local), then everything else by
       recency, filterable by backend. A small inline dot shows work in progress; rows never move
       between groups when a run starts or stops.
- **Read state syncs:** Opening a thread advances the backend read cursor, so the badge clears on
  every device and pending escalations are acknowledged.
- **Keyboard-first desktop:** `Cmd+K` session switcher, `Enter` send, arrow navigation through Needs
  You items.

### Calm, Scannable Conversation View

- **Prose-first hierarchy:** Assistant responses take visual priority. Thinking blocks, Tier-1 tool
  calls, and subagent runs collapse into compact, single-line activity pills
  (`Calendar · 2 events`, `Deep worker · researching...`, `Watch · 3 deltas`) that expand cleanly on
  click/tap without flooding the transcript. A running subagent's pill holds its own stop control.
- **Origin labels:** Proactive and scheduled messages carry a quiet label (`Scheduled · Morning
briefing`) so unsolicited content is never mistaken for a reply.
- **No unwanted auto-popups:** Artifacts and rich previews open on explicit tap into a desktop
  split drawer or mobile bottom sheet—never hijacking viewport focus on session reopen.
- **Draft cards:** Outbound drafts (messages, emails, PR replies) render as cards with inline edit,
  one-tap copy, and a hand-off: the system share sheet, or a prefilled `mailto:` / `sms:` link when
  the draft names a channel.
- **Questions as quick replies:** `question.requested` renders its options as buttons above the
  composer; tapping one sends the answer as a normal message. When `allow_text: true`, a dismissible
  "Answering: …" bar above the composer binds typed replies to `reply_to` while letting the user
  dismiss it to send an unrelated message without closing the question.

### Composer & Mid-Run Control

- **Always unlocked:** Typing while a run is active never locks the input.
- **Keys:** `Enter` sends, and steers while a run is active. `Shift+Enter` inserts a newline.
  `Opt+Enter` queues a follow-up instead. `Cmd+.` stops the run. `Esc` only closes overlays, so
  dismissing `Cmd+K` can never kill a long deep-worker run.
- **One action button:** It is Send when the composer has text and Stop when the composer is empty
  during a run. Stop never sits next to Send, so a mis-tap cannot kill a run. On mobile, long-press
  Send queues a follow-up.
- **Visible disposition:** Sent bubbles show `steered` or `queued` from the server's response. A
  queued follow-up can be canceled until it runs.
- **Sub-16ms optimistic feedback:** User messages appear immediately with a client-generated
  `idempotency_key` and reconcile when echoed on the SSE stream.
- **Nothing typed is lost:** Unsent text persists per session across reloads, and messages sent
  offline wait in an IndexedDB outbox and retry with the same `idempotency_key` when the network
  returns.

### High-Signal Approval Cards

- Clear visual contrast with **action summary**, **host/trust badge** (including prominent
  `CROSS-HOST WARNING` or `RESTRICTED` indicators when supplied by the backend), **exact bound
  payload preview** rendered on-device from the hashed `args` (recipient, message body, calendar
  time, worktree/command), **expiry countdown**, thumb-sized option buttons (**hold-to-approve** on
  `risk: "high"` cards to prevent accidental taps), and batch approval (`allow_once` only, excluding
  unreviewed `risk: "high"` cards) when backend policy allows.

### Voice & OS Hooks

- **Thumb-zone Voice button:** Tap-to-record or press-and-hold with live audio level meter, swipe or
  tap to cancel, automatic codec selection by probing `MediaRecorder.isTypeSupported`, and upload to
  the backend's STT endpoint (e.g., local `mlx_whisper`). The transcript lands in the composer for
  review before sending.
- **OS integration:**
    - **PWA (Phase 1):** Installable Home Screen app, Web Share Target (share URLs/text/images into a
      session), iOS Shortcuts / Action Button compatible REST endpoint over Tailscale HTTPS (using a
      bearer device token minted via `POST /v1/pair`).
    - **Native SwiftUI (Phase 2):** iOS Share Extension, Siri / App Intents, Lock Screen / Dynamic
      Island Live Activities, hardware post-quantum Face ID confirmation on high-risk approvals
      (iOS 26+ CryptoKit `SecureEnclave.MLDSA65`), on-device Speech dictation.

### Visual Direction

- **System type:** `system-ui` and `ui-monospace` stacks give native feel on every platform with
  zero font bytes to bundle. Sizes are `rem`-based so the user's text size setting applies.
- **Color means attention:** Neutral surfaces and one accent for interactive elements. A single
  attention hue is reserved for Needs You items and approval cards, so color always means "act".
- **Shape follows role:** Assistant prose runs full-width without a bubble; user messages are
  compact, right-aligned bubbles; activity pills are single quiet lines.
- **Motion only for state change** (pill expand, card collapse on resolve), at most 150 ms, and none
  under `prefers-reduced-motion`. Light and dark follow the system.
- **Accessible by default:** 44 pt minimum touch targets, labeled pills and cards for VoiceOver, and
  a polite live region that announces new approvals and questions—never individual tokens.

## 5. Performance Architecture & Budgets

| Metric                        | Target Budget                  | Mechanism                                                                            |
| ----------------------------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| Cold-start perceived render   | `< 100 ms`                     | Render cached sessions + recent messages from IndexedDB, reconcile SSE delta async   |
| Initial PWA JS bundle (gzip)  | `< 150 KB`                     | Lazy-load syntax highlighter, artifact viewers, and voice recorder on demand         |
| Streaming frame rate (mobile) | `60 fps` steady                | Accumulate SSE deltas in a mutable ref; flush to React state once per `rAF` tick     |
| Markdown re-parse cost        | `O(active block)`              | Freeze completed Markdown blocks with `React.memo`; only parse the streaming tail    |
| Long thread DOM node count    | Bounded (`@tanstack/virtual`)  | Virtualized timeline with sticky-bottom autoscroll that yields immediately on drag   |
| Replay payload                | Bounded (inline preview <=4KB) | Deltas are never replayed; tool outputs are truncated; full artifacts fetched lazily |

Measure the cold-start budget on a real iPhone: IndexedDB open time on iOS Safari varies widely.

## 6. Technical Pitfalls & Concrete Mitigations

1. **iOS Safari kills background SSE connections within seconds.**
    - _Mitigation:_ Never treat an SSE connection as permanent. Durable events carry
      `<epoch>:<seq>` IDs. On `visibilitychange` (`visible`), `online`, or reconnect, resume with
      `Last-Event-ID`, render catch-up until `replay.complete`, and deduplicate by `seq`.
2. **Browser mixed-content blocking breaks HTTPS PWA -> HTTP LAN backends.**
    - _Mitigation:_ Same-origin static serving from the home backend is the primary deployment
      (each agent container serves `apps/web/dist` behind a single Tailscale Serve HTTPS origin—zero
      CORS, zero mixed content). Additional backends require HTTPS endpoints (e.g. Tailscale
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
6. **iOS Web Push requires HTTPS + Home Screen installation + explicit user gesture, and revokes
   subscriptions that receive silent pushes.**
    - _Mitigation:_ Never prompt for notification permission on boot; guide users through an
      explicit in-app setup flow showing connection status. Every doorbell shows a notification.
7. **Web Push allows one VAPID key per service worker registration.**
    - _Mitigation:_ Only the home backend subscribes to push (§1). Secondary backends never ask.
8. **Sandboxed `srcdoc` iframes inherit the app's CSP.**
    - _Mitigation:_ Render HTML artifacts scriptless and SVG through `<img>`; defer interactive
      artifacts until a dedicated sandbox origin exists.
9. **Virtualized rows are invisible to browser find (`Cmd+F`) and to assistive tech while
   unmounted.**
    - _Mitigation:_ Give the timeline `role="log"` with stable item labels, keep the streaming tail
      and any focused card mounted, and accept that browser find covers only rendered rows.

## 7. Multi-Scenario Topologies

1. **Solo Personal Assistant (Containerized):** One lightweight Bun + SQLite agent container on a
   home server serving the Unharness PWA same-origin over Tailscale HTTPS as the home backend,
   connecting outward over SSH/Tailscale MCP to narrow host bridges (macOS EventKit/JXA, Herdr,
   Watch, Tell).
2. **Segregated Household Access:** One isolated container per household member (separate SQLite
   volume, secrets, `SOUL.local.md`, and strictly scoped MCP servers—e.g. shared family calendar
   only, zero access to personal work/dev bridges). Each person installs the PWA from their own
   container.
3. **Personal Assistant + Remote Coding Fleet (Phase 2):** Client connects to both the personal
   agent container (home) and an optional `packages/bridge` instance running on a workstation
   (exposing `pi`, `claude`, and `codex` sessions via ACP / Herdr), merging them into one view.
4. **Coding Agents Only (Phase 2):** For people without a personal assistant, the bridge itself is
   the home backend: it serves the PWA, prints a pairing QR, and sends doorbells when an agent needs
   an answer or approval.
5. **Third-Party Agent Adoption:** Any custom backend (Bun, Go, Python, Rust) implementing the ten
   required USP v1 endpoints and passing the `packages/protocol` conformance suite works out of the
   box with the Unharness client.

## 8. Agent Experience

Unharness is built for agents on both sides of the wire.

- **A small UI vocabulary for agents:** Agents shape the interface only through typed events—
  `question.requested` for a choice, `approval.requested` for a consequential action,
  `artifact.created` with `kind: "draft"` for text the user will send, `subagent.*` for background
  work. The client never parses free text for UI intent.
- **Context for adapting replies:** `client_context` tells the agent whether the user is on a phone,
  speaking, or sharing content, and their local time zone.
- **Machine-checkable contract:** Per-event JSON Schema and OpenAPI 3.2 are generated from
  `packages/protocol`, and the conformance runner emits JSON results, so a coding agent can
  implement a backend and iterate to green without a human reading the spec.
