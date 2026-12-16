---
id: UNH-42
title: Align desktop header borders, center jump-to-latest button, and hide mobile composer during search
status: todo
priority: high
created: 2026-12-16T03:55:57Z
updated: 2026-12-16T03:55:57Z
---

Fix three layout and ergonomics bugs in the main shell:
1. Sidebar header (`SessionSwitcher.tsx`: `div.h-12.border-b` = 48px) and main chat header (`Shell.tsx`: `header.border-b > div.h-12` = 49px) misalign by 1px. Put `h-12 border-b` directly on `<header>` (with inner `div` `h-full`) so both share the exact same 48px (`3rem`) outer border-box height.
2. Jump-to-latest floating down-arrow button (`Shell.tsx` + `tokens.css`) is shifted ~22px left of center because Tailwind v4 `-translate-x-1/2` sets CSS `translate: -50% 0` while `@keyframes unharness-pill-in` also sets `transform: translate3d(-50%, 0, 0)` with `animation-fill-mode: both`, double-shifting X by -100%. Remove `-50%` from `@keyframes unharness-pill-in` so centering is exact.
3. On mobile (`< md`), hide `<Composer>` while `searchOpen` is true so search matches above the soft keyboard have maximum vertical space, restoring it when search closes. On desktop (`>= md`), keep the composer visible and auto-close open search when the composer textarea receives focus.

Scope: `apps/web/src/components/Shell.tsx`, `apps/web/src/components/SessionSwitcher.tsx`, `apps/web/src/components/Composer.tsx`, `apps/web/src/styles/tokens.css`, `docs/design.md`, and relevant tests.

## Acceptance criteria

- [ ] Sidebar header and main chat header share the exact same 3rem (`h-12` border-box) outer height so their bottom borders align with 0px vertical offset.
- [ ] Jump-to-latest down-arrow button is horizontally centered (`@keyframes unharness-pill-in` does not duplicate `-50%` X translation alongside Tailwind v4 `-translate-x-1/2`).
- [ ] On mobile (`< md`), opening thread search hides the composer and closing search restores it; on desktop (`>= md`), focusing the composer closes open search.
- [ ] Focused tests and `docs/design.md` reflect the search/composer behavior and `task ci` passes.

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
