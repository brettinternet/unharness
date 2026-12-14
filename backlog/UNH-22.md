---
id: UNH-22
title: Add scenario-driven E2E and performance checks (`task e2e`)
status: todo
priority: medium
labels: [pwa, setup]
milestone: m3-parity
blocked_by: [UNH-7]
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T22:50:11Z
---

Add `task e2e`: Playwright runs the built client against reference-server named scenarios. Keep it small. It exists to guard the flows where a regression costs trust (resume without duplicates, approval hash binding, Markdown injection) and to measure the performance budgets in `docs/architecture.md` §4. Each later client item adds the one scenario check that proves its critical path.

## Acceptance criteria

- [ ] `task e2e` starts the reference server in a named scenario, runs the built client in Playwright, and is part of `task ci`
- [ ] A trace-based check reports long tasks during `fast-stream` at 4x CPU throttle and DOM node count during `long-thread`, failing when a budget in `docs/architecture.md` §4 is missed
- [ ] `README.md` documents how an item adds a scenario check

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
