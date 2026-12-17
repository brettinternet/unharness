---
id: UNH-69
title: Support first-class rate-limit wait status in USP runs and thread live line
status: draft
priority: low
labels: [protocol, pwa, ux]
related: [UNH-15]
created: 2026-12-16T22:34:44Z
updated: 2026-12-17T18:45:13Z
---

When a backend hits a provider 429 or subscription-window reset (such as a multi-hour rolling quota), treating it as a generic run failure hides the reset time and forces manual resending. Add an optional USP live run/activity wait state so backends can communicate bounded provider waits cleanly:
- Protocol contract: optional structured wait metadata on active run/activity state (provider/model label, reset_at timestamp, short plain-text reason, and optional retry_now capability).
- Client UX: render a calm live status line ('Waiting for <provider> limit · resets HH:MM' with Retry now when supported and Stop), show a distinct waiting state in the session list, and keep the composer unlocked so follow-ups queue normally behind the wait.

## Acceptance criteria

- [ ] docs/protocol.md and packages/protocol define optional additive rate-limit wait metadata and optional retry-now control without breaking existing USP servers
- [ ] Client renders the wait countdown/reset time, bounded plain-text reason, and Stop/Retry-now controls in the thread live line and reflects waiting state in the session list
- [ ] Reference server scenario and conformance/unit tests cover entering, displaying, retrying, and aborting a rate-limit wait

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

ACP has a Draft Quotas and Limits RFD (2026-12-07, https://agentclientprotocol.com/rfds/quotas-and-limits): `quota/status` returns pools of meters (`usedPercent`, `limit`, `remaining`, `window`, `resetsAt`), and a `Quota exceeded` error names the limit reached and when it resets. Shape `reset_at` and the reason so the bridge (UNH-15) maps that error without loss. Provider retry backoff fits the same wait state: Pi emits `auto_retry_start` (`attempt`, `maxAttempts`, `delayMs`) and `auto_retry_end`.
