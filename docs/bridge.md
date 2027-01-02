# Coding-Agent Bridge (`packages/bridge`)

`packages/bridge` is a standalone Bun CLI and daemon that exposes headless coding agents over the
Unharness Session Protocol (**USP**, `usp/1`). It is built directly on
`@unharness/protocol/server` with a SQLite durable log, same-origin PWA serving, pairing links
with terminal QR codes, content-free push doorbells with sealed previews, and an optional
content-free attention webhook.

One install covers three adapter tiers behind a single `AgentAdapter` contract:

- **ACP (`tier: "acp"`)**: Any agent speaking the Agent Client Protocol—negotiating ACP v2 with
  automatic fallback to ACP v1 (Claude Code, Codex, and other ACP agents).
- **Pi RPC (`tier: "pi_rpc"`)**: Native `pi --mode rpc` over strict LF-only JSONL with mid-run
  steering, native follow-up queueing, model/thinking options, compaction markers, retry waits,
  and terminal session continuity.
- **Text-only `exec` (`tier: "exec"`)**: Fallback for any CLI with no structured protocol—runs
  only operator-configured `argv` (`shell: false`) with the prompt on `stdin` and bounded
  ANSI-stripped `stdout`.

## Adapter Tier Support Matrix

| Capability                      | ACP v2              | ACP v1                | Pi RPC (`pi_rpc`)        | Text-Only (`exec`)            |
| ------------------------------- | ------------------- | --------------------- | ------------------------ | ----------------------------- |
| Streaming text & thinking       | Yes                 | Yes                   | Yes                      | Text only (ANSI-stripped)     |
| Tool events & run-linked diffs  | Yes (patch + ops)   | Yes                   | Yes                      | No                            |
| Enriched `RunUsage` & traces    | Yes (`run_traces`)  | Yes (`run_traces`)    | Yes (`run_traces`)       | Root span (`run_traces`)      |
| Content-bound approvals         | Yes                 | Yes                   | No (`approvals: false`)  | No (`approvals: false`)       |
| Interactive questions           | Yes (elicit)        | No                    | Yes (extension dialogs)  | No (`questions: false`)       |
| Mid-run `steer`                 | No                  | No                    | Yes (native)             | No (`steer: false`)           |
| `follow_up` queue & cancel      | Yes (bridge DB)     | Yes (bridge DB)       | Yes (native)             | Yes (bridge DB)               |
| Stop / abort                    | `session/cancel`    | `session/cancel`      | `abort` / `abort_retry`  | `SIGINT` -> `SIGKILL`         |
| Session options (model/effort)  | Yes                 | Yes (`configOptions`) | Yes (model + thinking)   | No (`session_options: false`) |
| Plans                           | Yes                 | Yes                   | No (`plans: false`)      | No (`plans: false`)           |
| Compaction markers & retry wait | Yes                 | Quota/auth            | Yes                      | No                            |
| Session list & terminal resume  | Yes (`replayFrom`)  | Yes (deduped load)    | Yes (Pi JSONL files)     | No (CLI-managed memory)       |
| Portable handoff seeding        | Yes (deterministic) | Yes (deterministic)   | Yes (deterministic)      | Yes (deterministic)           |
| Operator opt-in required        | Safe by default     | Safe by default       | `allow_unprompted_tools` | Safe by default (argv-only)   |

## Install & Build

```sh
bun install
bun run --cwd apps/web build
```

Run the CLI from the workspace with:

```sh
bun run --cwd packages/bridge start -- <command> [options]
```

## Configuration

Start from [`packages/bridge/examples/bridge.example.json`](../packages/bridge/examples/bridge.example.json).
All paths, agent commands, and policies live in one operator-owned JSON file:

- **`roots`**: Explicit list of allowed workspace roots (`id`, `label`, absolute `path`). Every
  root and target directory is canonicalized via `realpath` at startup and before every child
  spawn. Clients select workspaces strictly by opaque `context_id` and never send filesystem paths.
- **`agents`**: Operator-configured agents (`id`, `label`, `tier: "acp" | "pi_rpc" | "exec"`,
  explicit `argv` array, `env_allowlist`, `permission_policy`, optional `default_options`,
  `session_dir` for Pi RPC, `max_output_bytes` / `stop_grace_ms` for `exec`).
    - `argv` is spawned directly (`shell: false`); no shell interpolation ever occurs.
    - `env_allowlist` restricts which environment variables child processes inherit (defaulting to
      `PATH`, `HOME`, `USER`, `LANG`, `TMPDIR`) so ambient host secrets are not leaked.
    - `permission_policy.mode` defaults to `"safe"`. Permission-bypass flags in `argv`
      (`--dangerously-skip-permissions`, `--yolo`, `--permission-mode=auto`, etc.) are rejected
      fail-closed unless the operator explicitly sets `"mode": "allow_bypass"`. At session start,
      the bridge also enforces a safe permission mode when an agent defaults to an auto-approve mode.
    - Pi RPC (`tier: "pi_rpc"`) executes tools without per-call permission prompts and advertises
      `capabilities.approvals: false`; enabling it requires explicit
      `permission_policy.allow_unprompted_tools: true` (rejected fail-closed otherwise).
- **`bind` & `public_origin`**: Bind address (default `127.0.0.1:4175`) and public HTTPS origin
  (terminate TLS with Tailscale Serve, Traefik, or Caddy for remote access).
- **`db_path`**: Path to the bridge's SQLite database (durable event log, `epoch`/`seq`, device
  registry, pairing codes, push subscriptions, run-linked diff artifacts, bounded metadata-only run
  traces, and follow-up queue).
- **`doorbell`**: Controls which events ring (`on_approval`, `on_question`, `on_run_completed`,
  `on_run_failed`). Short retry backoffs, live deltas, plan updates, and archived sessions never
  ring, and focused devices are suppressed via `POST /usp/v1/presence`.
- **`attention_webhook`** _(optional)_: When running as a secondary backend beside a personal
  assistant home backend, POSTs a strictly content-free JSON payload (`kind`, `backend_id`,
  `session_id`, `target_id`, `urgency`, `expires_at`, `badge`) signed with HMAC-SHA256
  (`X-Unharness-Signature-256`) or authenticated with a bearer token.

## Per-Agent Setup (ACP)

### Claude Code (`@agentclientprotocol/claude-agent-acp`)

```json
{
    "id": "claude-acp",
    "label": "Claude Code (ACP)",
    "tier": "acp",
    "argv": ["bunx", "@agentclientprotocol/claude-agent-acp"],
    "env_allowlist": ["PATH", "HOME", "USER", "LANG", "TMPDIR", "ANTHROPIC_API_KEY"],
    "permission_policy": {
        "mode": "safe",
        "safe_mode_value": "default"
    }
}
```

Ensure Claude Code is signed in on the bridge host (or `ANTHROPIC_API_KEY` is present in the
environment). If the agent signs out, the bridge surfaces an actionable `auth_required` session
error in Unharness.

### Codex (`@agentclientprotocol/codex-acp`)

```json
{
    "id": "codex-acp",
    "label": "Codex (ACP)",
    "tier": "acp",
    "argv": ["bunx", "@agentclientprotocol/codex-acp"],
    "env_allowlist": ["PATH", "HOME", "USER", "LANG", "TMPDIR", "OPENAI_API_KEY"],
    "permission_policy": {
        "mode": "safe"
    }
}
```

### Any Other ACP Agent

Any stdio ACP v1 or v2 agent works with the same `"tier": "acp"` entry—point `argv` at its
executable and allowlist only the environment variables it needs.

### ACP v2 Preview Compatibility & Pinned Schema Tag

ACP v2 is in Preview (not yet frozen). `packages/bridge/src/acp/` keeps a lean, zero-dependency
hand-written JSON-RPC client (`jsonrpc.ts`, `adapter.ts`, `mapper.ts`) that negotiates
`protocolVersion: 2` with automatic fallback to `1` per connection instead of pulling in
`@agentclientprotocol/sdk/experimental/v2`. The implemented v2 message shapes are pinned to
upstream `agentclientprotocol/agent-client-protocol` tag **`schema-v2.0.0-beta.8`**
(`ACP_V2_PREVIEW_SCHEMA_TAG` in `packages/bridge/src/acp/mapper.ts`):

- **Patch-based diffs + structured file operations (`Diff`):** Maps `changes[]` (`add`, `delete`,
  `modify`, `move`, `copy`) and optional `patch: { format: "git_patch", text }` (synthesizing a
  readable summary when `patch` is omitted or `null`) into `diff` artifacts linked to `run_id`.
- **Tool-call upserts (`ToolCallUpdate`):** Upserts by `toolCallId` with v2 patch semantics
  (omitted fields preserve state, `null` clears/resets to defaults, concrete values replace).
- **Child sessions (`subagent_update`):** Maps child `sessionId`, `title`, `description`, and
  mirrored `state` (`running` / `idle` + `stopReason`) snapshots idempotently into
  `subagent.started` / `subagent.completed` events and `invoke_agent` trace spans.
- **Usage & safe prompt retries:** Maps `usage_update` cumulative cost and per-turn token/cache
  counters into enriched `RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`,
  `duration_ms`, `tool_calls_count`), and sends `idempotencyKey` on `session/prompt`.

## Per-Agent Setup (Pi RPC)

Pi's native RPC mode (`pi --mode rpc`) maps directly onto USP: prompt dispositions (`started`,
`queued`, `handled`), native steering and follow-ups (`prompt` with `streamingBehavior`),
`abort`, queued-message cancellation via `clear_queue`, model and thinking-level options,
compaction markers, retry backoff waits, tool execution events, run-linked `diff` artifacts for file edits (`edit` / `write`), enriched
`RunUsage` (`model_id`, `thinking_level`, tokens, cache, `cost_usd`, `duration_ms`,
`tool_calls_count`), interactive extension UI dialogs, and Pi session JSONL list/resume over strict
LF-only JSONL framing.

Because Pi runs tools without per-call permission prompts, `permission_policy.allow_unprompted_tools: true`
is required explicitly in configuration, and Pi sessions advertise `capabilities.approvals: false`:

```json
{
    "id": "pi-rpc",
    "label": "Pi (RPC)",
    "tier": "pi_rpc",
    "argv": ["pi", "--mode", "rpc"],
    "env_allowlist": ["PATH", "HOME", "USER", "LANG", "TMPDIR", "ANTHROPIC_API_KEY"],
    "permission_policy": {
        "mode": "safe",
        "allow_unprompted_tools": true
    }
}
```

Optionally set `"session_dir": "/path/to/sessions"` to override Pi's default
`~/.pi/agent/sessions` directory. Sessions started in a terminal inside an allowed root are
discovered by `--discover` and resumed in Unharness by native session ID without duplicating
history; sessions started in Unharness can be resumed in a terminal with `pi --session <file>`.

## Per-Agent Setup (`exec`, Text-Only Fallback)

Use `"tier": "exec"` for any CLI with no structured protocol. Each prompt spawns only the
operator-configured `argv` array (`shell: false`) with the prompt written to `stdin`, streams
ANSI-stripped `stdout` bounded by `max_output_bytes` (default `262144` bytes), maps exit status to
`completed` or `failed` (with a bounded `stderr` excerpt), and stops with `SIGINT` escalating to
`SIGKILL` after `stop_grace_ms` (default `2000` ms). Follow-ups are queued by the bridge in SQLite;
conversation memory is whatever the configured command maintains itself.

### Example 1: Stateless stdin-to-stdout CLI (`llm`)

Each prompt runs once with no cross-turn memory:

```json
{
    "id": "llm-cli",
    "label": "LLM CLI (stateless)",
    "tier": "exec",
    "argv": ["llm", "-m", "claude-sonnet-4.6"],
    "env_allowlist": ["PATH", "HOME", "USER", "LANG", "TMPDIR", "ANTHROPIC_API_KEY"],
    "max_output_bytes": 262144,
    "stop_grace_ms": 2000
}
```

### Example 2: CLI with self-managed conversation memory (`llm -c` / `claude -p --continue`)

When the underlying CLI maintains its own per-workspace or rolling conversation state, pass its
continue/resume flag in operator-configured `argv`:

```json
{
    "id": "llm-continue",
    "label": "LLM CLI (rolling conversation)",
    "tier": "exec",
    "argv": ["llm", "-c", "-m", "claude-sonnet-4.6"],
    "env_allowlist": ["PATH", "HOME", "USER", "LANG", "TMPDIR", "ANTHROPIC_API_KEY"],
    "max_output_bytes": 262144,
    "stop_grace_ms": 2000
}
```

## Validate with `doctor`

Before starting the daemon, validate your configuration, workspace roots, agent binaries, web
bundle, and TLS setup:

```sh
bun run --cwd packages/bridge doctor -- --config ./bridge.json
```

Pass `--json` for machine-readable output. `doctor` exits `0` when all checks pass (warnings are
allowed for loopback HTTP during local development) and `1` if any check fails.

## Start the Bridge & Pair a Device

Start the bridge in home-backend + daemon mode (serving the PWA same-origin at `/` beside
`/usp/v1/*`):

```sh
bun run --cwd packages/bridge serve -- --config ./bridge.json --pair
```

Or mint a fresh 90-second single-use pairing link and terminal QR code at any time:

```sh
bun run --cwd packages/bridge pair -- --config ./bridge.json
```

Options for `pair`:

- `--scopes read,send,approve,admin` — mint least-privilege or admin-scoped credentials.
- `--ttl 90` — override code TTL in seconds.
- `--url https://bridge.acme.example.test` — override the public origin in the printed link.
- `--no-qr` — print only the `#pair=` link without the terminal QR code.

## Session Continuity, Queueing & Crash Recovery

- **Daemon session creation**: `GET /usp/v1/info` advertises `capabilities.create_session` with
  your configured agents and allowed roots so you can start new sessions from `apps/web`.
- **On-disk discovery & deduplicated resume**: Start with `--discover` (or call
  `discoverExternalSessions()`) to list sessions an agent already has on disk inside allowed roots.
  Resuming uses ACP v2 `replayFrom` (or ACP v1 `native_event_key` deduplication) so history is
  never duplicated across restarts or terminal handoffs.
- **Follow-up queue**: While an ACP run is active, additional messages are queued in SQLite
  (`disposition: "queued"`), dispatched automatically when the active run finishes, and individually
  cancelable via `POST /usp/v1/sessions/:id/stop` (`target_id: message_id`).
- **Run traces (`capabilities.run_traces`):** Completed runs persist a bounded (max 500 spans),
  metadata-only `RunTraceResponse` in SQLite (`run_traces`) and serve it at
  `GET /usp/v1/sessions/:id/runs/:run_id/trace` (`read` scope). Spans use the well-known OpenTelemetry
  GenAI operation kinds (`chat`, `execute_tool`, `invoke_agent`) and never store raw tool arguments,
  tool outputs, prompts, or secrets.
- **Usage summary (`capabilities.usage_summary`):** Every persisted `run.finished` adds its
  `usage` to a per-UTC-day rollup keyed by day, session, and model in SQLite (`usage_rollup`), in
  the same transaction as the event. `GET /usp/v1/usage?days=N` (`read` scope) reads only that
  table, never events or spans, and returns `totals`, zero-filled `days`, and the `model` and
  `session` groups (runs without a `model_id` count under `unknown`). It reports only what the
  adapters observe: `runs` and the `RunUsage` token and cost fields, with no `requests`, `budgets`,
  or `tool` group. Totals survive session deletion; the `session` group lists only sessions that
  still exist. Rows older than the protocol's 90-day maximum window are pruned on write and at
  startup.
- **Idle shutdown & crash recovery**: Idle child processes close cleanly after `idle_timeout_ms`
  and lazily resume on the next message. If an agent process crashes mid-run, the run is marked
  failed with a recoverable `agent_crashed` session error and the next message resumes it without
  losing durable events. Messages that Pi had queued but not started are gone with its process and
  are marked canceled. Archiving a session closes its agent process (`session/close`).

## Security Model

Every bridge security invariant is enforced in code (never UI hiding or prompt instructions):
content-bound raw-input approval hashing (`SHA-256(tool_name || 0x00 || JCS(raw_input))`),
batch approval rejection of `allow_always` and `risk: "high"` requests, fail-closed permission
modes, `realpath` root confinement against `..` and symlink escapes, argv-only spawns with
environment allowlists, and zero terminal or file-browsing endpoints (`fs/*` and `terminal/*` ACP
client capabilities are never advertised and are rejected with JSON-RPC `-32601`). See
[`docs/security.md`](./security.md) §8 for the full threat model.
