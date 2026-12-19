# 2027 Roadmap: Inspectable USP, Bridge Interop & Native Ambient Clients

This document extends [`docs/architecture.md`](./architecture.md) §8 with the protocol additions
planned around the freeze, the coding-bridge expansion, and the native Apple work, including the
desktop **call guide**. It follows the same rule as the delivery order there: nothing is designed
into the contract ahead of evidence from real use.

## 1. Repository & Client Topology Decisions

### 1.1 First-Party Clients Live in the `unharness` Monorepo

A client belongs here when it is first-party and a contract change should break its build in the same
commit. Each platform gets one protocol kit and one app under `apps/<platform>`. Clients share the
contract's artifacts and none of its code: a Swift client imports no TypeScript.

```text
unharness/
  packages/
    protocol/          # @unharness/protocol: normative usp/1 schemas, SDK, server helpers, conformance
      schemas/         #   generated JSON Schema + OpenAPI (language-neutral)
      golden/          #   event stream and expected snapshot per scenario (UNH-98)
      vectors/         #   action-hash and JCS vectors as JSON (UNH-98)
    live-voice/        # @unharness/live-voice: provider-agnostic WebRTC + WS voice controller
    bridge/            # @unharness/bridge: ACP v1/v2, Pi RPC, exec adapters
    reference-server/  # Deterministic simulator + golden generator
  apps/
    web/               # @unharness/web: mobile + desktop PWA (<150 KB gzipped initial JS)
    apple/             # SwiftPM, outside the Bun workspace; before the freeze, once chosen (UNH-93)
      Packages/UnharnessKit/  # Models, SSE, JCS/SHA-256, reducer, ML-DSA-65
      UnharnessApp/           # iOS/iPadOS app, macOS app, and the call guide
  spikes/              # Throwaway prototypes (UNH-97); outside workspaces, CI, and published packages
```

- **One check for every client (`UNH-98`).** A client verifies hashes against `vectors/` and replays
  every golden stream to the state its expected `session.snapshot` describes. `apps/web` is held to
  the same check, so the reducer's behavior is specified by the contract and not by the web client.
- **Toolchains stay separate.** `task ci` remains the Linux gate and needs no Xcode. A platform adds
  its own target (`task ci:apple`) and a CI job that runs only when its app or the contract artifacts
  change.
- **Signing stays out of the repository.** Team, bundle, and provisioning identifiers live in
  gitignored local configuration; committed files carry placeholders.
- **Each app carries its own `AGENTS.md`** for platform rules.

What lives elsewhere:

| Case                                                                | Where                                                                 |
| ------------------------------------------------------------------- | --------------------------------------------------------------------- |
| A first-party client gated on every contract change                 | Here, under `apps/<platform>`                                         |
| A community or third-party client                                   | Its own repository, on the published packages and fixtures (`UNH-70`) |
| Backends (`../agent`, a future multiplayer relay)                   | Their own repositories, as now                                        |
| A client needing signing or CI secrets that cannot stay public-safe | Its own repository or a private overlay                               |

### 1.2 `../unharness-amp` Is Parked, Not Retired

The earlier Go messaging control plane showed that a central hub database and a generic orchestration
bus add operational weight without improving daily assistant use. The parts of that idea worth having
now (running Pi, Claude Code, and the personal assistant side by side and moving a thread between
them) are covered by multi-backend USP, `packages/bridge`, and handoff artifacts, with no hub.

What a hub would still add is multiplayer: several people in one thread, shared delegation, and
presence. That remains a possible later direction. Revisit it when there is a concrete second person
who needs a shared session, and start from a thin sync relay over USP sessions, not from a bus.

## 2. Protocol Additions Around the Freeze

**What the freeze needs** (`UNH-84`): the last breaking changes in one pass, forward-compatibility
conformance (§2.5), the shared client fixtures (`UNH-98`), and the client set declared ready to
publicize (`UNH-99`). The release waits for clients worth publicizing, not for a date, and a second
client built while the contract can still change is its best test.

**What it does not need:** every addition below is optional and capability-gated, which is exactly
what the post-freeze policy allows. Each lands when it has a consumer, before or after the freeze, and
the freeze audit checks each against the frozen schemas to confirm none needs a breaking change.

### 2.1 Enriched `RunUsage` and Run Traces (`UNH-90`)

Optional fields on `RunUsageSchema`: `duration_ms`, `model_id`, `thinking_level`, `tool_calls_count`,
and `budget_remaining_usd`.

Optional endpoint `GET /usp/v1/sessions/:id/runs/:runId/trace` (gated by `capabilities.run_traces`,
scope `sessions:read`) returning a bounded flat list:

```ts
{
  run_id: string;
  trace_id: string;
  truncated?: boolean;
  spans: Array<{
    span_id: string;
    parent_span_id?: string;
    kind: string; // open; well-known values below
    name: string;
    started_at: string; // RFC 3339
    duration_ms: number;
    usage?: RunUsage;
    status: "ok" | "error" | "budget_exceeded" | "denied" | "canceled";
    error_code?: string;
  }>;
}
```

- Spans carry metadata only: never raw tool arguments, outputs, or secrets.
- **`kind` is an open string.** Well-known values follow the OpenTelemetry GenAI
  `gen_ai.operation.name` vocabulary (`chat`, `execute_tool`, `invoke_agent`, and so on), so a bridge
  for any agent can report spans without mapping onto one backend's internals. Backends may add
  values, and clients render an unknown kind as a generic row. Those conventions are still in
  development upstream, so this document lists the values it borrows and does not track renames.

### 2.2 Portable Handoff (`UNH-96`)

Artifact kind `handoff`, MIME `application/vnd.unharness.handoff+json`:

```json
{
    "version": 1,
    "source_backend_id": "personal-agent",
    "source_session_id": "sess_019...",
    "title": "Refactor relay config loader",
    "goal": "Split the config loader into per-module schemas",
    "summary": "Agreed on schema_version: 2 with fail-closed validation.",
    "constraints": ["No legacy v1 runtime fallback", "Preserve secret prefixes"],
    "files": [{ "path": "src/config.ts", "note": "Current monolithic schema" }],
    "anchors": [{ "entry_id": 42, "preview": "Decision on the config layout" }],
    "git": { "repo": "acme/watch", "branch": "main", "base_sha": "0a1b2c3" },
    "open_questions": []
}
```

`POST /usp/v1/sessions` accepts an optional `handoff` payload when
`capabilities.create_session.handoff` is advertised. The client is the only party that can reach both
backends, so the client carries the handoff: it shows the full payload on a card and creates the
seeded session on the backend the user picks.

### 2.3 Surface Metadata (held for evidence)

`surface_id`, `revision`, and `ephemeral` on artifact metadata were proposed as one seam for
interactive cards (`UNH-67`) and the call guide. Neither has exercised it, and it is additive, so it
is not designed now. The desktop spike (`UNH-97`) records whether the call guide needs it, and it is
designed with `UNH-67` when one of them does.

### 2.4 Plan Approvals and Provenance (`UNH-95`)

**A plan is an ordinary approval.** `tool_name` is `propose_plan` and `args` is
`{ steps: [{ tool_name, args }] }`. The existing `SHA-256(tool_name || 0x00 || JCS(args))` therefore
covers every step's exact arguments, and the client verifies it the way it verifies any approval.
There is no second hash rule and no schema change; `docs/protocol.md` documents the convention, and
the client renders `args.steps` as an ordered list with every step's arguments **expanded by
default** (never hidden behind collapsed sections before approval). A step's arguments are never
replaced by a server summary: what is rendered is what is hashed.

A plan is one approval for an ordered batch, not a transaction. Backends run the steps in order, stop
at the first failure, and report what completed.

**Provenance** is an optional field on the approval request, outside the hash like `warnings`:

```ts
provenance?: {
  integrity: "trusted" | "untrusted";
  confidentiality?: "public" | "private" | "restricted";
  sources?: string[];
}
```

When `integrity` is `untrusted` the client shows a banner naming the sources that cannot be
dismissed and enforces high-risk hold-to-approve confirmation, so an approval requested after
reading web, mail, or inbox content stands out and cannot be single-tapped. The two axes match the
personal agent's information-flow labels (`../agent/docs/harness-2027.md` §9).

### 2.5 Forward-Compatibility Conformance (`UNH-84`)

Conformance asserts that the client SDK tolerates unknown event types, object fields, and enum values
(artifact `kind`, draft `channel`, span `kind`, error `code`, `status`), and that servers ignore
unknown optional request fields. This is what makes every addition above safe after the freeze.

## 3. Calm Per-Turn Cost, Cache, Trace, and Diff Inspection (`UNH-91`)

Preserve the hierarchy in [`docs/design.md`](./design.md):

- **The thread stays uncluttered.** A completed run shows at most a quiet metadata trigger
  (`3.8s · 88% cache · $0.012 · 3 diffs`), which can be turned off in Settings.
- **Lazy-loaded Run Inspector sheet** (initial JS stays under the 150 KB gzipped budget):
    1. **Trace:** an indented span waterfall with latency and status; unknown kinds render generically.
    2. **Usage:** input, output, cache-read, and cache-write tokens, prompt-cache hit ratio
       (`cache_read / (input + cache_read)`), cost, model, thinking level, and remaining budget.
    3. **Diffs:** a multi-file switcher over the run's `diff` artifacts, reusing `DiffView.tsx`.

## 4. Expanding `packages/bridge` (`UNH-92`, `UNH-96`)

- **Usage and trace parity:** ACP and Pi RPC adapters map token, cache, and cost usage, `model_id`,
  `thinking_level`, and tool spans into `run.finished.usage` and the bridge's trace store.
- **Run-linked diffs:** file edits from both adapters become `diff` artifacts tied to `run_id`.
- **ACP v2 is in Preview, not frozen**, and remote transports and prompt steering are not in it yet.
  The bridge keeps its lean, hand-written JSON-RPC client (`src/acp/jsonrpc.ts`, `adapter.ts`)
  negotiating v1 and v2 per connection (rather than adding `@agentclientprotocol/sdk`), pins its
  implemented v2 shapes to an explicit upstream ACP v2 Preview schema tag (`schema-v2.0.0-beta.N`),
  and maps what v2 changes: diffs as git patch text plus structured file operations, tool calls as
  upserts keyed by `toolCallId`, child sessions through `subagent_update`, and `idempotencyKey` for
  safe prompt retries.
- **Handoff seeding:** ACP, Pi RPC, and `exec` adapters start a session from a handoff payload with a
  deterministic seed prompt (§2.2).

## 5. Native Apple Suite & the Call Guide (`m9-apple-ambient`)

### 5.1 `UnharnessKit` (`UNH-93`)

A Swift 6 package under `apps/apple/Packages/UnharnessKit/`, built before the freeze once a native
client is chosen (the Live Voice gate or the call guide spike records that decision): typed USP models,
resumable `URLSession` SSE (`Last-Event-ID`), RFC 8785 JCS and SHA-256 `action_hash` verification,
AES-256-GCM sealed push preview decryption, hardware post-quantum approval signing through
`SecureEnclave.MLDSA65`, and offline SwiftData queueing with UUIDv7 idempotent replay. A macOS CI job
validates it against the shared vectors, golden streams, and expected snapshots (§1.1). As the first
non-TypeScript client, it also scaffolds `apps/apple` and sets the pattern later platforms follow.

### 5.2 iOS and iPadOS (`UNH-16`)

Built only if the PWA's measured limits justify it: content-free APNs doorbells with preview
decryption in a Notification Service Extension, Live Activities for active runs and pending approvals,
a Share Extension, and Face ID hardware approval confirmation.

### 5.3 The Desktop Call Guide (`UNH-97`, then `UNH-94`)

Live Voice is a conversation with the agent. A meeting or phone call needs the opposite shape: the
agent listens and offers help silently.

```text
  Core Audio process tap / ScreenCaptureKit
    ├── Microphone ("me")
    └── Call app audio ("other")
              │
              ▼  on-device VAD and speech-to-text; raw audio never leaves the Mac
  Bounded transcript deltas over USP
              │
              ▼
  Personal agent: pre-call briefing + fast read-only ambient turns (../agent BL-81)
              │
              ▼
  Floating non-activating panel: context, talking points, commitments
  "End Call & Summarize" → durable summary in the thread; transcript buffer dropped
```

**The spike comes first (`UNH-97`).** The risk is not the panel. It is whether the loop from speech to
a useful card closes fast enough to matter, and what the contract must carry. A throwaway desktop
prototype measures that on real, consented calls, the way the push and Live Voice spikes did, and it
runs before the freeze in case the answer touches `usp/1`. It tries the cheapest capture path first
(Chrome system-audio capture with a Document Picture-in-Picture window and on-device recognition)
against a minimal Swift menu-bar prototype, and records what each can do.

The spike's outputs are a latency budget and trigger policy for the agent's ambient loop, a decision
on surface metadata (§2.3), and a promote-or-defer decision on `UNH-94` and `UNH-16`.

**The product (`UNH-94`)** depends on `UnharnessKit`, the spike, and the agent's ambient loop. It does
not depend on the iOS client or on the npm packages being published.

- **Privacy:** raw call audio never leaves the machine, and the transcript buffer is discarded at the
  end of a call unless the user keeps it.
- **Consent:** guidance starts only on an explicit per-call action, a recording indicator stays
  visible, and the app makes telling the other party easy. Recording law differs by jurisdiction, so
  the default is the cautious one.
- **Untrusted by construction:** a transcript is other people's words. The agent treats it as
  untrusted input, so an ambient turn can read and suggest but never write.

## 6. Cryptography & Post-Quantum Constraints

- **Standardized post-quantum and 256-bit primitives:** native Apple approvals use
  `SecureEnclave.MLDSA65`, sealed push previews use per-device AES-256-GCM, and approval hashes use
  SHA-256 over canonical JCS.
- **External protocol constraints, stated plainly:** Web Push VAPID (RFC 8292) mandates ECDSA P-256,
  and browser WebRTC cipher negotiation belongs to the browser engine. Unharness keeps push doorbells
  content-free and seals optional previews under 256-bit symmetric keys.

## 7. Delivery Sequence Across Repositories

1. **Hardware gates and groundwork:** `UNH-76` (Live Voice on a real iPhone), then `UNH-83` (a week of
   a coding agent beside the personal assistant). In parallel, the call guide spike (`UNH-97`) and the
   shared client fixtures (`UNH-98`).
2. **Additive protocol work as consumers arrive:** run usage and traces (`UNH-90`) with the inspector
   (`UNH-91`) and bridge parity (`UNH-92`); plan approvals and provenance (`UNH-95`); handoff
   (`UNH-96`). None of these blocks the freeze.
3. **Native clients, when chosen:** `UNH-93` → `UNH-94`, and `UNH-16` if the PWA's limits justify it.
   They are built against the contract while it can still change.
4. **Client readiness, then release:** `UNH-99` (the operator declares the client set ready to
   publicize) → `UNH-84` (freeze) → `UNH-70` (publish) → `../agent` `BL-44`.

The wave table that lines this up with the `../agent` and `../watch` work is in
`../agent/docs/harness-2027.md` §16.
