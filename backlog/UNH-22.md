---
id: UNH-22
title: Add scenario-driven E2E and performance checks (`task e2e`)
status: done
priority: medium
labels: [pwa, setup]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T22:50:07Z
updated: 2026-12-15T01:19:05Z
---

Add `task e2e`: Playwright runs the built client against reference-server named scenarios. Keep it small. It exists to guard the flows where a regression costs trust (resume without duplicates, approval hash binding, Markdown injection) and to measure the performance budgets in `docs/architecture.md` §4. Each later client item adds the one scenario check that proves its critical path.

## Acceptance criteria

- [x] `task e2e` starts the reference server in a named scenario, runs the built client in Playwright, and is part of `task ci`
  Evidence: mise exec -- task e2e built apps/web/dist and ran 4/4 Playwright scenario tests against packages/reference-server (26 expect() calls, 1.90s); task ci runs task e2e as its final stage and passed on commit cf478ff.
- [x] A trace-based check reports long tasks during `fast-stream` at 4x CPU throttle and DOM node count during `long-thread`, failing when a budget in `docs/architecture.md` §4 is missed
  Evidence: mise exec -- task e2e reported [perf] fast-stream @ 4x CPU: tasks=31, max=2.96ms, >50ms=0, distFromBottom=0.0px and [perf] long-thread: events=100->400, maxRenderedRows=80 (budget <=80), maxDomNodes=242 (budget <=1500), maxScrollJump=0.47px; assertions fail when budgets in docs/architecture.md section 4 are exceeded.
- [x] `README.md` documents how an item adds a scenario check
  Evidence: README.md adds E2E and performance checks (task e2e) and Adding a scenario check with a concrete e2e/<scenario>.test.ts example; verified with mise exec -- task check:format (Prettier passed).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: mise exec -- task ci passed on commit cf478ff (security, biome, shellcheck, prettier, typecheck, contract, web-bundle 119.31 KB gzip, backlog, 4 script tests, 60 protocol tests, 24 web tests, 13 reference-server tests, 4 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 3 acceptance criteria and 4 DoD items checked with --evidence naming verification commands and observed results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff --stat main..HEAD shows 0 tests deleted, skipped, or weakened; added 4 new Playwright E2E scenario test files in e2e/.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: README.md updated in commit cf478ff to document task e2e, task setup:browsers, and how items add scenario checks.
