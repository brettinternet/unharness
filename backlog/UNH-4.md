---
id: UNH-4
title: Build Bun and SQLite reference server with named scenarios
status: done
priority: high
labels: [server, protocol]
milestone: m1-protocol
blocked_by: [UNH-18]
created: 2026-12-14T21:36:41Z
updated: 2026-12-15T00:16:15Z
---

Implement `packages/reference-server` on `Bun.serve` + `bun:sqlite`, built on the server helpers, as a deterministic, zero-external-dependency USP backend. It simulates token/thinking streaming, mid-run steering, tool calls, deep subagent progress, questions, commands, context markers, content-bound approvals (with host/warning badges and expiry), lazy artifacts, unsolicited scheduled events, and mock STT. Ship named deterministic scenarios (`fast-stream`, `long-thread`, `approval-race`, `proactive-briefing`, `offline-resume`) as the single fixture for client development, `task e2e`, performance budgets, and demos. Push is added with the push work.

## Acceptance criteria

- [x] Simulates streaming tokens, tools, deep subagents, mid-run steer/stop + queued-message cancel (`message.updated`), `attention`, questions, commands (`handled` disposition with a system reply), context markers, unsolicited proactive events, cross-device resolution, and all three approval execution models (direct host execution with `approval_id` and no `run_id`, single-use grant consumed by an exact retry run, and resuming a paused run)
  Evidence: bun run --cwd packages/reference-server test (8 pass, 0 fail, 137 assertions): verified streaming thinking/text deltas, tool calls, deep subagents, mid-run steer, follow_up queue + cancel (durable message.updated), attention, questions + 409 question_closed, slash commands (handled + system reply), context markers, unsolicited proactive events, cross-device resolution, lazy artifacts, mock STT, and all three approval execution models (direct_host without run_id, single_use_grant retry run, resume_paused_run).
- [x] Each named scenario (`fast-stream`, `long-thread`, `approval-race`, `proactive-briefing`, `offline-resume`) starts from one command and replays identically across runs
  Evidence: bun run --cwd packages/reference-server test: verified all 5 named scenarios (fast-stream, long-thread with 2,000 events, approval-race, proactive-briefing, offline-resume) launch via one command (bun run --cwd packages/reference-server scenario <name>) and produce deep-equal sessions, attention, and history snapshots across independent runs.
- [x] Binds loopback by default, mints scoped pairing links and lists and revokes devices from its CLI, and persists session/event state with a stable epoch in SQLite
  Evidence: bun run --cwd packages/reference-server test: verified 127.0.0.1 loopback default, CLI pair/devices list/devices revoke against SQLite, fail-closed auth/scopes/cookie Origin CSRF, and identical epoch/last_seq/read_seq/events across SQLite restarts.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci exited 0 (betterleaks 0 leaks, biome, shellcheck, prettier, tsc across all workspaces, check:contract 23 files, bl check, worktree tests 4 pass, protocol tests 48 pass, reference-server tests 8 pass).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD items checked with concrete verification commands and pass results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms no existing tests were deleted, skipped, or weakened; added 8 new integration tests (137 assertions) in packages/reference-server/src/__tests__/reference-server.test.ts.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated README.md with Reference server section documenting default server launch, all 5 named scenarios, and CLI pair/devices commands; verified prettier --check passes.

## Summary

Implemented packages/reference-server on Bun.serve + bun:sqlite using @unharness/protocol and @unharness/protocol/server: full USP v0 HTTP/SSE surface with SQLite persistence (devices, single-use pairing codes, sessions with stable epoch, durable events, lazy artifacts with ETag/sandbox CSP, approvals with all 3 execution models, single-use grants, questions), deterministic simulation engine, 5 named scenarios (fast-stream, long-thread, approval-race, proactive-briefing, offline-resume), CLI (serve, scenario, pair, devices list/revoke), and README.md documentation. Verified with task ci (all checks and tests pass).
