@AGENTS.local.md

# Agents

## Overview

**Unharness** (`unharness.dev`) is an open, privacy-owned client and minimal Session Protocol
(**USP**) for durable personal AI assistants and remote agents. It is deliberately lean: no
central hub database, no Kanban boards, no built-in LLM runtime, and no vendor lock-in.

Read [`docs/architecture.md`](./docs/architecture.md), [`docs/protocol.md`](./docs/protocol.md),
and [`docs/security.md`](./docs/security.md) before changing protocol contracts, client state, or
security boundaries, and [`docs/design.md`](./docs/design.md) before changing anything a user sees.

The project is in pre-release, single-user development on `usp/1` (`/usp/v1`). Do not bump the
protocol version or add backwards-compatibility shims for pre-release changes—modify `usp/1` in
place, update `docs/protocol.md`, and regenerate `packages/protocol/schemas/` in the same change
until an explicit public release freezes the contract.

## Tooling & Fast Feedback

- Install pinned tools, local env files, and Git hooks with `task init`.
- Use project `task` targets instead of reconstructing commands. Invoke managed tools via
  `mise exec <tool> -- <cmd>` (or `mise exec -- <cmd>`).
- Use the smallest verification loop that covers your change:

| Change                                  | Run                  |
| --------------------------------------- | -------------------- |
| Before every commit (staged files only) | `task check:staged`  |
| TypeScript, JSON, or shell scripts      | `task check:scripts` |
| YAML or Markdown docs                   | `task check:format`  |
| Backlog integrity                       | `task check:backlog` |
| Tests                                   | `task test`          |
| Full local and CI gate                  | `task ci`            |
| Full CI gate on Ubuntu 24.04 (Docker)   | `task ci:linux`      |

- Format with `task fix`. Never run Prettier from a subdirectory (it resolves `.prettierignore`
  relative to cwd).
- Use Conventional Commits (`type(scope): summary`); enforced by Lefthook's `commit-msg` hook.

## Architecture & Security Invariants

Treat every tracked file and commit as public-safe:

- Never commit credentials, real hostnames, tailnet names, personal emails, local directory paths,
  or private transcripts. Use generic synthetic placeholders (`acme`, `example.test`, `example.com`).
- **Never pass bearer tokens in URL query strings** (including SSE endpoints). Always use
  `fetch`-based SSE with `Authorization: Bearer ...` headers or same-origin `HttpOnly` cookies
  paired with strict server-side `Origin` validation.
- **Bind approvals to what the user saw:** The client recomputes
  `SHA-256(tool_name || 0x00 || JCS(args))` from the exact `args` it renders, disables approval on
  mismatch, and echoes the hash on resolve. Never approve by ID alone or from a server summary.
- **Sanitize untrusted content:** Never execute raw HTML in Markdown or load remote Markdown images
  (exfiltration channel). Render HTML artifacts only in scriptless opaque-origin sandboxed iframes
  and SVG only through `<img>`, so prompt-injected artifacts cannot access client credentials or
  IndexedDB.
- **Content-free push doorbells:** Push notifications carry opaque wake metadata and, at most, a
  preview sealed under a per-device AES-256-GCM key. Never send plaintext private content through
  third-party push relays.
- **Zero telemetry / zero third-party CDNs:** Bundle assets and fonts locally.
- **No iOS Safari input auto-zoom:** Every text-entry `<input>`, `<textarea>`, and `<select>` in
  `apps/web` must use `text-base` (never `text-sm` or `text-xs`), and the `@media (pointer: coarse)`
  `font-size: max(1rem, 16px)` floor in `apps/web/src/styles/tokens.css` must stay **unlayered**
  (outside `@layer base`) so it wins over Tailwind `@layer utilities` and the `Small` text-size
  scale.
- **Stay bloat-free:** The client stays a fast, responsive session/approval/artifact surface. Refuse
  feature creep (Kanban, generic shell execution, central hub DBs) unless an explicit backlog item
  and architecture decision authorize it.

## Backlog (`bl`)

- `backlog/` is the native `bl` task queue configured in `backlog.yaml` (prefix `UNH`). Read and
  modify tasks strictly through `mise exec backlog -- bl`; never edit item Markdown directly.
- Run `mise exec backlog -- bl instructions workflow` once per session before changing items.
- Pick and claim work in one step with one stable session:
  `mise exec backlog -- bl next --claim --start --session SESSION --json`.
- Renew with `mise exec backlog -- bl heartbeat --session SESSION` before half TTL.
- Record concrete verification evidence on each acceptance criterion (`bl ac ID check N --evidence ...`)
  before completing with `bl done ID --session SESSION`.
- Priority is horizon, following the delivery order in `docs/architecture.md` §8: `high` is work up
  to the next gate, `medium` is the rest of the road to the public release, and `low` is everything
  after. Re-rank when a gate closes.
- `todo` is decided work whose order is encoded in `blocked_by`; `draft` waits on a decision or on
  evidence. Gate items need a person with real hardware: finish everything else in the item, then
  prompt the user for the device steps.

## Git & Worktrees

- Agent-created branches MUST be Worktrunk worktrees under `.worktrees/`; do not create feature
  branches in the primary checkout unless explicitly instructed.
- Create one with
  `mise exec worktrunk -- wt switch --create <branch> --base main --no-cd --format=json`.
- Remove finished worktrees via `wt remove <branch> --foreground` so `[pre-remove]` stops Hum and
  cleans up any optional local broker route.
- Use `gh` for GitHub operations. Never run `git push` or open pull requests without explicit
  instruction.
