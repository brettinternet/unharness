---
id: UNH-44
title: Polish inline Markdown link display with crisp host pill
status: done
priority: high
created: 2026-12-16T03:55:57Z
updated: 2026-12-16T04:06:06Z
---

Improve the visual rendering of inline Markdown links in `apps/web/src/components/MarkdownContent.tsx`:
- Currently `<a>` carries `underline` and wraps `<span className="... no-underline">({node.host})</span>`; CSS text-decoration propagates visually across inline descendants, leaking an ugly accent underline beneath `(www.amazon.com)`.
- Move `underline` onto an inner `<span>` wrapping the link label only so the destination host indicator is never underlined.
- Strip a leading `www.` when displaying the host (keeping full sanitized `node.host` on `data-link-host` and full `href` on `title`, preserving the `docs/security.md` §5 host-preview invariant).
- Render the host (when `showHost` is true) as a subtle, non-underlined inline pill badge with a quiet external arrow `↗` (e.g. `Amazon` + `[amazon.com ↗]`), and apply the same clean styling to `inert_image` links.
- Add `--text-link` / `--text-link-hover` tokens in `apps/web/src/styles/tokens.css` (`#2563eb`/`#1d4ed8` light, `#60a5fa`/`#93c5fd` dark) for comfortable dark-mode prose legibility.

Scope: `apps/web/src/components/MarkdownContent.tsx`, `apps/web/src/lib/markdown.ts`, `apps/web/src/styles/tokens.css` (token vars only), `apps/web/src/__tests__/markdown.test.ts`.

## Acceptance criteria

- [x] Inline Markdown links underline only the link label span, never the destination host badge.
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts (19 pass): verified <a> carries no-underline and inner label <span> carries underline only, never the host pill
- [x] Displayed host strips a leading `www.` while continuing to show destination host before opening and preserving `data-link-host` and `title`.
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts (19 pass): verified formatDisplayHost strips leading www. while preserving data-link-host and title and showing host pills for spoofed lookalikes
- [x] Destination host renders as a subtle non-underlined inline pill with `↗` (and inert image links match), with bright legible `--text-link` contrast in dark mode.
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts & task ci: verified rounded-full non-underlined host pill with ↗ on links and inert_image links and --text-link/#60a5fa + --text-link-hover/#93c5fd dark tokens in apps/web/src/styles/tokens.css
- [x] Markdown unit tests cover the host formatting and link rendering without weakening any URL sanitization or security checks.
  Evidence: bun test apps/web/src/__tests__/markdown.test.ts (19 pass, 307 expect() calls): covers formatDisplayHost, link/inert_image rendering, and preserves all URL sanitization & XSS/exfiltration assertions

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 1b2afa1 (security, biome, shellcheck, prettier, typecheck, contract, web-bundle under 150KB gzip, 202 unit/integration tests, 35 Playwright e2e tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff apps/web/src/__tests__/markdown.test.ts: 0 tests deleted/skipped/weakened; added new host-pill & formatDisplayHost test and strengthened link assertions
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/security.md §5 host-preview invariant preserved; purely visual polish scoped to MarkdownContent.tsx, markdown.ts, tokens.css, and markdown.test.ts per item scope
