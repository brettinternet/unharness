---
id: UNH-82
title: Add native Pi RPC and text-only exec adapters to the bridge
status: done
priority: medium
labels: [bridge, security]
milestone: m7-general-client
blocked_by: [UNH-81]
rank: e
created: 2026-12-17T19:47:45Z
updated: 2026-12-17T23:42:03Z
---

Complete the bridge's adapter tiers (`docs/architecture.md` §1 "Bridge Seam") on the `AgentAdapter` interface from UNH-81.

### Pi RPC Adapter (Native)

ACP v1 cannot steer a running turn, and Pi's own RPC mode maps onto USP one to one. Run `pi --mode rpc` as one child process per session:

- `prompt` and its `disposition`, `steer`, `follow_up`, `abort`, and `clear_queue` map to USP sending, steering, queueing, stop, and cancelling a queued message. The adapter advertises `steer` and `follow_up` natively.
- `set_model` and `set_thinking_level` (with the available lists) back the session options from UNH-78.
- Compaction events become `marker.created`, `auto_retry_start` and `auto_retry_end` become the wait state from UNH-69, and tool execution events become `tool.*`.
- Extension UI requests map to questions where they fit.
- Pi's session files back list and resume, so a session moves between a terminal and the client by ID.
- Framing is strict JSONL split on LF only. Never use a line reader that also splits on U+2028 or U+2029, which are valid inside JSON strings.
- Pi runs tools without per-call permission prompts. The adapter says so in the session's capabilities, and an operator must opt in to running it (the UNH-15 security model).

### `exec` Adapter (Text-Only)

The fallback for any CLI with no structured interface:

- Each prompt runs an operator-configured argv once, with the prompt on stdin. Nothing from the client is interpolated into a command line.
- stdout streams as assistant text with ANSI stripped and a bounded size; the exit status ends the run.
- Stop sends SIGINT, then SIGKILL after a grace period.
- It advertises no approvals, no steering, and no options. Conversation memory is whatever the command keeps itself; document two working examples.

### Verification

- Pi: a fake RPC peer in CI, plus a recorded live run that includes a mid-run steer, a queued follow-up cancelled before it starts, and a resume from a session started in a terminal.
- `exec`: tests for prompts that try to inject arguments or shell syntax, for the output bound, and for stop escalation.
- Both pass USP conformance through the bridge and appear in `apps/web` with no adapter-specific client code. The bridge guide gains a table of what each adapter tier supports.

## Acceptance criteria

- [x] The Pi RPC adapter maps prompt dispositions, steer, follow-up, abort, queued-message cancel, model and thinking options, compaction markers, retry waits, tool events, and session list/resume with strict LF-only JSONL framing, verified against a fake RPC peer in CI and by a recorded live run including a mid-run steer and a terminal-started session resumed in the client
  Evidence: bun test packages/bridge/src/__tests__/pi-rpc-adapter.test.ts (4/4 pass: strict LF-only JSONL preserving U+2028/U+2029, prompt dispositions started/handled, mid-run steer, follow_up queue, queued cancel via clear_queue, abort, model/thinking options, compaction markers, retry waits, tool events, extension UI dialogs, and terminal JSONL list/resume); plus live run against pi v1.10.0 (pi --mode rpc) verifying terminal session discovery+resume (recalled COBALT-77), live bash tool turn, mid-run steer (STEERED-OK), and cancelled queued follow-up (message.updated canceled, suppressed).
- [x] The exec adapter runs only operator-configured argv with the prompt on stdin, streams bounded ANSI-stripped stdout as text, maps exit status, and stops with SIGINT then SIGKILL; tests cover argument and shell injection attempts, the output bound, and stop escalation
  Evidence: bun test packages/bridge/src/__tests__/exec-adapter.test.ts (3/3 pass: operator-configured argv only with shell:false and prompt on stdin resisting argument/shell injection, ANSI-stripped stdout bounded by max_output_bytes with truncation notice, exit status 0/non-zero mapping with bounded stderr, bridge-side follow_up queue, and SIGINT->SIGKILL stop escalation).
- [x] Both adapters pass USP conformance through the bridge and work in apps/web with no adapter-specific client code; running Pi requires an explicit operator opt-in; the bridge guide documents what each adapter tier supports
  Evidence: bun test packages/bridge/src/__tests__/conformance.test.ts (3/3 pass: USP conformance suite 100% pass for ACP, Pi RPC including messages.steer_queue_stop_and_cancel + session_options.contract, and exec including session_options.capability_gating); bun test e2e/bridge.test.ts (2/2 pass in apps/web with zero adapter-specific client code); fail-closed allow_unprompted_tools:true enforced in config.ts and PiRpcAdapter; docs/bridge.md updated with Adapter Tier Support Matrix, Pi RPC setup, and two working exec examples.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on final commit 6e94afd (betterleaks, Biome, ShellCheck, Prettier, tsc, contract, web-bundle, bl check, all workspace unit/conformance tests, and 64/64 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD items checked with concrete verification commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat 3d010e8..6e94afd confirms no tests were deleted, skipped, or weakened; 9 new unit/conformance/E2E tests added.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/bridge.md updated with Adapter Tier Support Matrix, Pi RPC setup/opt-in/continuity, and two exec examples; packages/bridge/examples/bridge.example.json updated with pi_rpc and exec entries.

## Notes

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Pi RPC and text-only exec adapters on AgentAdapter per docs/protocol.md §10.3-10.4, docs/architecture.md §9, and docs/security.md §8 (Pi requires operator opt-in allow_unprompted_tools: true and sets SessionSummary.capabilities.approvals: false; exec uses shell: false operator-configured argv with prompt on stdin and bridge-side follow-up queue).
