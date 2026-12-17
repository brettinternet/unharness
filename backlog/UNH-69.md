---
id: UNH-69
title: Support provider wait status (rate limit, quota reset, retry backoff) and actionable session errors
status: done
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
blocked_by: [UNH-15]
rank: a
created: 2026-12-16T22:34:44Z
updated: 2026-12-17T21:38:22Z
---

When a backend hits a provider 429, a subscription-window reset (such as a multi-hour rolling quota), or a transient provider failure it is retrying, treating it as a generic run failure hides the reset time and forces manual resending. Similarly, when a coding agent in `packages/bridge` (UNH-81) is signed out or unhealthy, showing only a silent error mark in the session list leaves the user guessing why sends fail. Implement both surfaces in the reference server, conformance suite, and client against the wait and agent-health contract settled in UNH-15:

- **Reference server & conformance:** implement the UNH-15 live wait metadata on active runs (provider/model label, reason kind—rate limit, quota reset, retry backoff with attempt counts—`reset_at` when known, bounded plain-text reason, optional `retry_now`) and actionable session/agent-health error state (e.g., signed-out agent) on the `multi-agent` or dedicated reference scenario. Both restore from the reconnect snapshot and session summary without bloating the durable log. Add conformance checks covering entering, reconnecting during, retrying, and aborting a wait, plus surfacing and clearing a session error.
- **Client UX — waits:** render a calm live status line ('Waiting for <provider> limit · resets HH:MM' with Retry now when supported and Stop), show a distinct waiting state in the session list, and keep the composer unlocked so follow-ups queue normally behind the wait. A short retry backoff uses the same line and never notifies.
- **Client UX — actionable session/agent-health errors:** render a calm inline error notice in the thread (bounded plain text, never raw HTML or links) alongside the session list error mark whenever a session carries an actionable error state (such as a signed-out ACP agent in UNH-81), so bridge sessions work in `apps/web` with zero bridge-specific client code.
- **Docs:** update `docs/design.md` §2, §3, and §7 in the same change.

When this lands, promote `../agent` BL-54 to `todo` (`bl -C ../agent set BL-54 status=todo`).

## Acceptance criteria

- [x] packages/reference-server and conformance implement the UNH-15 wait metadata (rate limit, quota reset, retry backoff, optional retry-now) and actionable session/agent-health error state, including snapshot reconnect and session-summary state without breaking existing USP servers
  Evidence: bun test packages/reference-server/src/__tests__/conformance.test.ts: 4/4 passed (21/21 conformance checks incl. wait_status.wait_lifecycle and wait_status.session_error; capability-gated skip verified for wait_status:false; golden streams matched all 6 scenarios)
- [x] Client renders the wait countdown/reset time, bounded plain-text reason, and Stop/Retry-now controls in the thread live line, renders actionable session/agent-health errors calmly in the thread without bridge-specific code, reflects waiting and error states in the session list, and keeps the composer unlocked
  Evidence: bun test apps/web/src/__tests__/session-switcher.test.ts apps/web/src/__tests__/reducer-and-streams.test.ts apps/web/src/__tests__/thread-ergonomics.test.ts (18/18 passed) & bun test e2e/wait-and-errors.test.ts (2/2 passed) & task check:web-bundle (127.38 KB gzip < 150 KB budget)
- [x] Unit and E2E tests cover entering, displaying, reconnecting during, retrying, and aborting a rate-limit wait and retry backoff as well as rendering and clearing an actionable session error; docs/design.md §2, §3, and §7 are updated
  Evidence: bun test e2e/wait-and-errors.test.ts (2/2 passed covering rate_limit, retry_backoff, reload reconnect, Retry now, Stop abort, SessionError render/clear) & task check:format passed on updated docs/design.md §2, §3, §7

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 90dfbff (betterleaks, biome, shellcheck, prettier, typecheck, check:contract, check:web-bundle 127.38 KB gzip, check:backlog, all unit/package tests, and 46/46 Playwright E2E tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria checked with concrete command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: No tests deleted, skipped, or weakened; added conformance, unit, and E2E tests
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §2, §3, and §7 in commit 90dfbff

## Notes

ACP has a Draft Quotas and Limits RFD (2026-12-07, https://agentclientprotocol.com/rfds/quotas-and-limits): `quota/status` returns pools of meters (`usedPercent`, `limit`, `remaining`, `window`, `resetsAt`), and a `Quota exceeded` error names the limit reached and when it resets. Shape `reset_at` and the reason so the bridge (UNH-15) maps that error without loss. Provider retry backoff fits the same wait state: Pi emits `auto_retry_start` (`attempt`, `maxAttempts`, `delayMs`) and `auto_retry_end`.

Reconciled with settled UNH-15 contract (no criterion adjustments needed): implement Capabilities.wait_status, SessionStatus 'waiting', RunWait (kind: rate_limit|quota_reset|retry_backoff, provider, pool, bounded reason <=500 chars, reset_at, attempt/max_attempts, retry_now), non-durable run.wait.updated, POST /sessions/:id/retry, ActiveRun.wait, SessionSummary.wait, and SessionError (kind: auth_required|agent_crashed|quota_exceeded|unavailable|other, bounded message/hint <=500 chars) on SessionSummary.error per docs/protocol.md §4.4.
