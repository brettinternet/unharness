---
id: UNH-69
title: Support first-class provider wait status (rate limit, quota reset, retry backoff) in USP runs and thread live line
status: todo
priority: medium
labels: [protocol, pwa, ux]
milestone: m7-general-client
related: [UNH-15]
rank: a
created: 2026-12-16T22:34:44Z
updated: 2026-12-17T19:52:59Z
---

When a backend hits a provider 429, a subscription-window reset (such as a multi-hour rolling quota), or a transient provider failure it is retrying, treating it as a generic run failure hides the reset time and forces manual resending. Add an optional USP wait state so a run can pause and resume in the open:

- **Protocol contract:** optional structured wait metadata on an active run: a provider or model label, a reason kind (rate limit, quota reset, retry backoff with attempt counts), `reset_at` when known, a short plain-text reason, and an optional `retry_now` capability. It is live state. A device that connects mid-wait gets it from the snapshot, and it adds nothing to the durable log until the run finishes. The session summary carries it as well, alongside a status older clients already understand.
- **Client UX:** render a calm live status line ('Waiting for <provider> limit · resets HH:MM' with Retry now when supported and Stop), show a distinct waiting state in the session list, and keep the composer unlocked so follow-ups queue normally behind the wait. A short retry backoff uses the same line and never notifies.
- **Alignment:** shape the fields so ACP's quota error and Pi's `auto_retry_start` / `auto_retry_end` events map without loss (see Notes), and keep the naming consistent with the session-model contract in UNH-15.

When this lands, promote `../agent` BL-54 to `todo` (`bl -C ../agent set BL-54 status=todo`).

## Acceptance criteria

- [ ] docs/protocol.md and packages/protocol define optional additive wait metadata (rate limit, quota reset, retry backoff), its reconnect state in the snapshot and session summary, and optional retry-now control without breaking existing USP servers
- [ ] Client renders the wait countdown/reset time, bounded plain-text reason, and Stop/Retry-now controls in the thread live line and reflects waiting state in the session list
- [ ] Reference server scenario and conformance/unit tests cover entering, displaying, reconnecting during, retrying, and aborting a rate-limit wait and a retry backoff

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

ACP has a Draft Quotas and Limits RFD (2026-12-07, https://agentclientprotocol.com/rfds/quotas-and-limits): `quota/status` returns pools of meters (`usedPercent`, `limit`, `remaining`, `window`, `resetsAt`), and a `Quota exceeded` error names the limit reached and when it resets. Shape `reset_at` and the reason so the bridge (UNH-15) maps that error without loss. Provider retry backoff fits the same wait state: Pi emits `auto_retry_start` (`attempt`, `maxAttempts`, `delayMs`) and `auto_retry_end`.
