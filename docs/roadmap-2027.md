# 2027 Roadmap: Inspectable USP, Bridge Interop & Native Ambient Clients

This document extends [`docs/architecture.md`](./architecture.md) §8 with the concrete pre-freeze
protocol additions, coding-bridge expansions, and post-release native Apple architecture—including
the macOS **Silent Call Guide HUD**.

## 1. Repository & Client Topology Decisions

### 1.1 Keep All First-Party Open Clients in the `unharness` Monorepo

Do **not** split native clients into separate repositories. Keeping every first-party client
alongside `packages/protocol` guarantees one CI contract gate against `packages/protocol/schemas/`
and `packages/protocol/golden/*.jsonl`:

```text
unharness/
  packages/
    protocol/          # @unharness/protocol — normative usp/1 schemas, SDK, server helpers, conformance
    live-voice/        # @unharness/live-voice — provider-agnostic WebRTC + WS voice controller
    bridge/            # @unharness/bridge — ACP v1/v2, Pi RPC, exec adapters + portable handoff
    reference-server/  # Deterministic simulator + golden JSONL generator
  apps/
    web/               # @unharness/web — mobile + desktop PWA (<150 KB gzipped initial JS)
    apple/             # Post-freeze native SwiftUI multiplatform client (macOS + iOS/iPadOS)
      Packages/UnharnessKit/  # Shared Swift 6 USP client, JCS/SHA-256, ML-DSA-65, golden tests
      UnharnessApp/           # iOS/iPadOS app + macOS desktop app & Silent Call Guide HUD
```

### 1.2 Retire `../unharness-amp` (No Central Message Bus)

The earlier Go messaging control plane (`../unharness-amp`) proved that a central hub database and
generic orchestration bus add operational drag without solving daily assistant ergonomics. The
high-value multiplayer and multi-agent capabilities—running Pi (OpenRouter), Claude Code, and the
durable personal assistant side-by-side and handing threads cleanly between them—live directly on
**USP multi-backend federation + `packages/bridge` + portable handoff artifacts**. Revisit a thin
sync relay only if real-time multi-human co-editing becomes a concrete requirement.

## 2. Pre-Freeze `usp/1` Refinements (Land Before `UNH-84`)

While `usp/1` remains pre-release, fold these four minimal, high-leverage capabilities into the
contract before freezing (`UNH-84`) and publishing (`UNH-70`):

### 2.1 Enriched `RunUsage` & Optional `run_traces` (`capabilities.run_traces`)

Extend `RunUsageSchema` (`packages/protocol/src/schemas/events.ts`) with optional telemetry fields:

- `duration_ms`: non-negative integer wall time of the run
- `model_id`: string identifier of the primary model used
- `thinking_level`: string effort/thinking tier used
- `tool_calls_count`: non-negative integer count of tool invocations in the run
- `budget_remaining_usd`: optional remaining daily budget reported by the backend

Add optional endpoint `GET /usp/v1/sessions/:id/runs/:runId/trace` (gated by
`capabilities.run_traces: true`, requires `sessions:read` scope) returning a bounded flat array of
redacted `RunTraceSpan` records:

```ts
{
  run_id: string;
  trace_id: string;
  truncated?: boolean;
  spans: Array<{
    span_id: string;
    parent_span_id?: string;
    kind: "main_turn" | "llm_call" | "tool_call" | "mcp_relay" | "subagent" | "triage" | "compaction" | "live_voice";
    name: string;
    started_at: string; // RFC 3339
    duration_ms: number;
    usage?: RunUsage;
    status: "ok" | "error" | "budget_exceeded" | "denied" | "canceled";
    error_code?: string;
  }>;
}
```

Spans carry **metadata only**—never raw tool arguments, outputs, or secrets.

### 2.2 Portable Session Handoff Artifact (`kind: "handoff"`)

Add artifact kind `"handoff"` with MIME type `application/vnd.unharness.handoff+json`:

```json
{
    "version": 1,
    "source_backend_id": "personal-agent",
    "source_session_id": "sess_019...",
    "title": "Refactor relay config loader",
    "goal": "Split src/config.ts into modular v2 per-collector schemas",
    "summary": "Agreed on schema_version: 2 with fail-closed validation and migration CLI.",
    "constraints": ["Zero legacy v1 runtime fallback", "Preserve Varlock secret prefixes"],
    "files": [{ "path": "src/config.ts", "note": "Current 36 KB monolithic schema" }],
    "anchors": [{ "entry_id": 42, "preview": "Decision on relay.local.yaml layout" }],
    "git": { "repo": "acme/watch", "branch": "main", "base_sha": "9936399" },
    "open_questions": []
}
```

Extend `POST /usp/v1/sessions` (when `capabilities.create_session` advertises `handoff: true`) with
optional `handoff` JSON so any client can seed a fresh session on another backend or coding-agent
adapter in one tap (e.g., Personal Agent → Pi, or Claude Code → Pi).

### 2.3 Revision-Bound Surface Metadata on Artifacts

Extend `ArtifactMetadataSchema` with optional additive fields:

- `surface_id?: string` — stable identifier for a live-updating declarative surface
- `revision?: number` — monotonic positive integer revision (`pv`) bound to user actions
- `ephemeral?: boolean` — hint that the surface belongs in an overlay/dock/HUD rather than cluttering
  the permanent transcript

This single seam unifies Tier-2 interactive revision-bound cards (`UNH-67`, stale-revision `409`
protection) and the macOS Silent Call Guide HUD without inventing a second UI event family.

### 2.4 Atomic Multi-Action Plan Approvals & Provenance Warnings

Extend `approval.requested` (`packages/protocol/src/schemas/approvals.ts`) with optional additive
fields while preserving the exact single-hash content-binding invariant:

- `kind?: "tool" | "plan"` (default `"tool"`)
- `steps?: Array<{ tool_name: string; summary: string; preview_args?: Record<string, unknown> }>`
  for coordinated multi-write proposals (bound client-side into the same canonical
  `SHA-256(tool_name || 0x00 || JCS(args))` digest over the exact ordered step array rendered to the
  user)
- `provenance?: { taint: "trusted_user" | "untrusted_external" | "restricted_phi"; sources?: string[] }`
  so clients render an unmistakable visual warning badge whenever an approval was triggered after
  reading untrusted web/mail/Watch content

### 2.5 Forward-Compatibility Conformance

Add explicit conformance tests in `packages/protocol/src/conformance/` asserting that client SDKs
tolerate unknown event types, unknown object fields, and unknown enum values, and servers ignore
unknown optional request fields—locking in safe post-freeze evolution for `UNH-84`.

## 3. Calm Per-Turn Cost, Cache, Trace, Diff & Plan Approval UX (`apps/web`)

Preserve the calm visual hierarchy in [`docs/design.md`](./design.md):

- **Default thread state stays uncluttered:** Completed runs show at most a quiet muted metadata
  trigger (`3.8s · 88% cache · $0.012 · 3 diffs`, toggleable in Settings).
- **Lazy-loaded Run Inspector Sheet:** Clicking/tapping the trigger dynamically imports the
  inspector (keeping initial JS strictly under the `150 KB` gzipped budget) with three tabs:
    1. **Trace:** Indented span waterfall showing `llm_call`, `tool_call`, `subagent`, and `mcp_relay`
       latencies and statuses.
    2. **Usage:** Input/output/cache-read/cache-write token breakdown, prompt-cache hit ratio
       (`cache_read / (input + cache_read)`), USD cost, model, thinking level, and remaining daily
       budget.
    3. **Diffs:** Unified multi-file diff switcher reusing `DiffView.tsx` across all `diff` artifacts
       emitted during the run.
- **Atomic Plan Approval & Provenance Card (`ApprovalCard.tsx`):** When `kind === "plan"`, renders
  the ordered step list with per-step previews, verifies the full-plan `action_hash` client-side
  (disabling approval on mismatch), and displays a clear warning banner when `provenance.taint` is
  `untrusted_external` or `restricted_phi`. Sandbox outputs (charts, CSVs, `browser_verify`
  screenshot proofs) reuse `ArtifactViewer.tsx`, `DelimitedTableView.tsx`, and `MediaLightbox.tsx`.

## 4. Expanding `packages/bridge` (First-Class Pi + Claude Code Interop)

To make daily switching between **Pi (OpenRouter)** and **Claude Code** seamless inside one client:

- **ACP v2 & Pi RPC telemetry parity:** Map provider token/cache/cost usage, `model_id`,
  `thinking_level`, and tool execution spans into USP `run.finished.usage` and the bridge's
  `GET /sessions/:id/runs/:runId/trace` store.
- **Rich multi-file diff artifacts:** Ensure both ACP (`tool_call_update` diffs) and Pi RPC file edit
  events emit structured `diff` artifacts linked to `run_id` so the Run Inspector Sheet renders full
  change sets on phone or desktop.
- **Cross-backend handoff:** Implement `handoff` seeding on `POST /sessions` in `packages/bridge`
  (rendering a crisp deterministic seed prompt for ACP/Pi/exec adapters) and expose a one-tap
  **"Continue in..."** action on `handoff` cards in `apps/web`.

## 5. Native Apple Suite & macOS Silent Call Guide HUD (`apps/apple`, `m9-apple-ambient`)

Built after `usp/1` freezes (`UNH-84`) and packages publish (`UNH-70`):

### 5.1 Shared `UnharnessKit` Swift Package

- Pure Swift 6 package under `apps/apple/Packages/UnharnessKit/`.
- Implements typed USP models, resumable `URLSession` SSE streaming (`Last-Event-ID`), RFC 8785 JCS
  and SHA-256 `action_hash` verification, AES-256-GCM sealed push preview decryption, hardware
  post-quantum approval signing via `SecureEnclave.MLDSA65` (Apple Silicon / iOS 26+), and
  offline-first local SwiftData queueing with UUIDv7 idempotent replay on reconnect.
- CI validates `UnharnessKit` directly against `packages/protocol/golden/*.jsonl`.

### 5.2 iOS / iPadOS Native App (`UNH-16`)

- Consumes documented `usp/1` endpoints with zero backend hacks.
- Adds content-free APNs doorbells + Notification Service Extension preview decryption, Lock Screen
  / Dynamic Island Live Activities for active runs and pending approvals, Share Extension, and
  Face ID hardware PQ approval confirmation.

### 5.3 macOS Desktop App & Silent Call Guide HUD

Unlike bidirectional `live_voice` (where the agent speaks back over your speakers), live meetings
and phone calls require **asymmetric listen-and-whisper assistance**:

```text
  macOS CoreAudio Process Tap / ScreenCaptureKit
    ├── Mic stream ("me")
    └── Call app audio stream ("other")
              │
              ▼  100% On-Device (Apple Silicon MLX / CoreML)
  Local VAD + Real-Time STT (Parakeet / WhisperKit)
  • Raw call audio NEVER leaves the Mac
  • Optional opt-in active-window OCR/title with visible capture indicator
              │
              ▼  Selective transcript deltas (USP live context staging: ambient_hud)
  Durable Personal Agent (../agent over usp/1)
  • Searches Memory, Mail, Notes, Calendar, Watch, Linear
  • Emits ephemeral revision-bound CardArtifacts (surface_id: "call_hud")
              │
              ▼
  Floating Non-Activating NSPanel HUD (always-on-top, never steals focus)
  • Context Card (people, tickets, prior commitments mentioned)
  • Talking Points (2–3 crisp answers or clarifying questions)
  • Live Commitments (one-click promote to Reminders / create_draft follow-up)
  • "End Call & Summarize" → commits durable summary to thread, drops raw buffer
```

- **Privacy defaults:** Explicit per-call start/stop with menu-bar + HUD recording indicator; zero
  cloud audio upload; raw ephemeral transcript discarded on call end unless explicitly saved.

## 6. Cryptography & Post-Quantum Constraints

- **Standardized post-quantum & 256-bit primitives:** Native Apple approvals use
  `SecureEnclave.MLDSA65`; sealed push previews use per-device AES-256-GCM; approval action hashes
  use SHA-256 over canonical JCS.
- **Explicit external protocol constraints:** Web Push VAPID (`RFC 8292`) currently mandates ECDSA
  P-256, and browser WebRTC DTLS cipher negotiation is controlled by the browser engine. Unharness
  surfaces these constraints transparently and mitigates relay exposure by keeping push doorbells
  content-free and sealing optional previews end-to-end under 256-bit symmetric keys.

## 7. Delivery Sequence Across Repositories

1. **Close active hardware gates:** `UNH-76` (Live Voice on real iPhone) and `UNH-83` (1 week of
   coding agents beside personal assistant via `packages/bridge`).
2. **Land pre-freeze `usp/1` refinements + inspector + bridge parity:** Run traces, enriched
   `RunUsage`, portable `handoff` artifacts, revision-bound surface metadata, Run Inspector Sheet in
   `apps/web`, and ACP/Pi bridge upgrades (in lockstep with `../agent` Phase 0–2 work).
3. **Freeze & publish:** `UNH-84` (`usp/1` stable) → `UNH-70` (publish `@unharness/protocol`,
   `@unharness/live-voice`, `@unharness/web`, `@unharness/bridge`) → `../agent` `BL-44` standalone
   decoupling.
4. **Build `apps/apple` (`m9-apple-ambient`):** `UnharnessKit` Swift package → iOS/macOS base USP
   client (`UNH-16`) → macOS Silent Call Guide HUD.
