---
id: UNH-42
title: Align desktop header borders, center jump-to-latest button, and hide mobile composer during search
status: done
priority: high
created: 2026-12-16T03:55:57Z
updated: 2026-12-16T04:04:06Z
---

Fix three layout and ergonomics bugs in the main shell:
1. Sidebar header (`SessionSwitcher.tsx`: `div.h-12.border-b` = 48px) and main chat header (`Shell.tsx`: `header.border-b > div.h-12` = 49px) misalign by 1px. Put `h-12 border-b` directly on `<header>` (with inner `div` `h-full`) so both share the exact same 48px (`3rem`) outer border-box height.
2. Jump-to-latest floating down-arrow button (`Shell.tsx` + `tokens.css`) is shifted ~22px left of center because Tailwind v4 `-translate-x-1/2` sets CSS `translate: -50% 0` while `@keyframes unharness-pill-in` also sets `transform: translate3d(-50%, 0, 0)` with `animation-fill-mode: both`, double-shifting X by -100%. Remove `-50%` from `@keyframes unharness-pill-in` so centering is exact.
3. On mobile (`< md`), hide `<Composer>` while `searchOpen` is true so search matches above the soft keyboard have maximum vertical space, restoring it when search closes. On desktop (`>= md`), keep the composer visible and auto-close open search when the composer textarea receives focus.

Scope: `apps/web/src/components/Shell.tsx`, `apps/web/src/components/SessionSwitcher.tsx`, `apps/web/src/components/Composer.tsx`, `apps/web/src/styles/tokens.css`, `docs/design.md`, and relevant tests.

## Acceptance criteria

- [x] Sidebar header and main chat header share the exact same 3rem (`h-12` border-box) outer height so their bottom borders align with 0px vertical offset.
  Evidence: Commit 10c08c3 puts h-12 border-b on <header> with h-full inner div in Shell.tsx; e2e/session-switcher.test.ts verified sidebarHeader.height === 48, mainHeader.height === 48, bottomDiff === 0 (bun test e2e/session-switcher.test.ts: 2 pass, 0 fail).
- [x] Jump-to-latest down-arrow button is horizontally centered (`@keyframes unharness-pill-in` does not duplicate `-50%` X translation alongside Tailwind v4 `-translate-x-1/2`).
  Evidence: Commit 10c08c3 removed -50% X translation from @keyframes unharness-pill-in in apps/web/src/styles/tokens.css; e2e/thread-search.test.ts verified jump-to-latest center offset <= 1px after animation settle (bun test e2e/thread-search.test.ts: 2 pass, 0 fail).
- [x] On mobile (`< md`), opening thread search hides the composer and closing search restores it; on desktop (`>= md`), focusing the composer closes open search.
  Evidence: Commit 10c08c3 added hiddenOnMobile (hidden md:block) and onFocus on Composer wired to searchOpen and handleComposerFocus in Shell.tsx; e2e/thread-search.test.ts verified mobile composer hidden during search and restored on Esc, and desktop composer focus closes open search (2 pass, 0 fail).
- [x] Focused tests and `docs/design.md` reflect the search/composer behavior and `task ci` passes.
  Evidence: Updated docs/design.md §3 and added Playwright assertions in e2e/session-switcher.test.ts and e2e/thread-search.test.ts; full task ci passed on commit 10c08c3 (security, check, test: 69+115+17+worktree pass, e2e: 35/35 pass across 15 files).

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed with exit code 0 on final commit 10c08c3 (security, biome/shellcheck, prettier, typecheck, contract, web-bundle, backlog, unit tests, and 35/35 Playwright E2E tests).
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked via bl ac UNH-42 check 1..4 with concrete commands and results.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff 9dfb9d4..10c08c3 only added assertions in e2e/session-switcher.test.ts and e2e/thread-search.test.ts; zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §3 In-thread search in commit 10c08c3 to document mobile composer hiding and desktop focus-to-close behavior.
