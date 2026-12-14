# Unharness

An open, snappy, privacy-owned client and minimal Session Protocol (**USP v1**) for durable
personal AI assistants and remote agents.

```text
  Unharness Client (Desktop + Mobile PWA · optional native SwiftUI later)
     │  • Thread-first · Needs You inbox across backends · Sessions
     │  • 60fps token streaming + instant mid-run Steer / Follow-up / Stop
     │  • Collapsible thinking, tool calls, and subagent/deep-worker blocks
     │  • Content-bound approvals, question quick replies, drafts, voice, Web Push
     │
     ▼  Unharness Session Protocol (USP v1 — tiny HTTP + resumable SSE contract)
     ├──▶ Personal Durable Agent (native channel, 1 container per user, zero hub)
     ├──▶ Household Agent Container (isolated state, keys, and MCP tools)
     └──▶ Remote Coding Agents (Phase 2: ACP / Herdr bridge for pi, claude, codex)
```

## Why Unharness

Chat apps like Telegram were never built for always-on durable agents: no token streaming, no
collapsible tool/subagent visibility, no mid-run steering, clunky approval buttons, and third-party
platform custody over personal messages. Meanwhile, open-source agent suites bundle bloated UIs,
tight backend lock-in, or non-MIT cloud dependencies.

Unharness separates a **razor-minimal, ergonomic client** from a **tiny open session protocol** so
any self-hosted agent can offer a native-feeling desktop and mobile experience without surrendering
ownership, privacy, or speed.

## Documentation

- [Architecture & UX Design](docs/architecture.md) — Home backend model, stack, UX and visual
  direction, performance budgets, topologies, agent experience, and explicit non-goals.
- [Unharness Session Protocol (USP v1)](docs/protocol.md) — Pairing, capability discovery,
  durable/live resumable SSE, event catalog, steering, read cursors, questions, content-bound
  approvals, push doorbell, and ACP bridge mapping.
- [Security Model](docs/security.md) — Transport & post-quantum verification, pairing and
  header-only auth, on-device `action_hash` verification, exfiltration-safe rendering, and
  content-free push.
- [Personal Agent Integration Guide](docs/agent-integration.md) — Refactoring a durable personal
  agent onto USP v1 and containerizing per household member.

## Quick start

Install [mise](https://mise.jdx.dev/):

```sh
mise trust
mise install
mise exec -- task init
mise exec -- task ci
```

Inspect the prioritized project backlog:

```sh
mise exec backlog -- bl ls
mise exec backlog -- bl next --explain
```

## Fast feedback & checks

```sh
task check:staged   # Staged files only (Biome, Prettier, ShellCheck, Betterleaks, Varlock)
task check:scripts  # Biome + ShellCheck
task check:format   # Prettier (YAML & Markdown)
task check:backlog  # Validate native bl backlog
task security       # Betterleaks secret scan
task test           # Automated tests
task ci             # Full local & CI gate
task fix            # Auto-format Biome + Prettier
```

Commits follow [Conventional Commits](https://www.conventionalcommits.org/), enforced locally by
`scripts/check-commit-message` via Lefthook.
