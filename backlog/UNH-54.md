---
id: UNH-54
title: Add additive declarative card artifact schema (usp/1) and native renderer for custom tool UIs
status: done
priority: high
labels: [protocol, pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:41:50Z
---

Enable any backend or custom user tool (e.g. Herdr snapshots, schedule receipts, Home Assistant, Linear, GitHub, homelab metrics) to render rich structured UI cards in the thread without executing untrusted tool JS/HTML, preserving Unharness's strict CSP, <150 KB bundle budget, and native SwiftUI portability.

### Protocol Design (additive in-place on `usp/1`, no version bump)
- Add `"card"` to `ArtifactKindSchema` in `packages/protocol/src/schemas/artifacts.ts` (canonical MIME `application/vnd.unharness.card+json`).
- Export a strict, small declarative `CardArtifactSchema` (`version: 1`, `blocks[]`, optional `title` / `subtitle` / `badge` / `tone`) with a focused set of safe blocks:
  - `header`: `title`, optional `subtitle`, `badge`, `tone` (`neutral | accent | ok | warn | error`)
  - `fields`: `items[]` of `{ label, value, mono?, copyable? }`
  - `table`: `columns[]` (`{ key, label, align? }`), `rows[]` (cell values as string/number/boolean or `{ text, badge?, tone?, mono? }`), optional `sortable`
  - `list`: `items[]` of `{ title, subtitle?, badge?, tone?, mono? }`
  - `callout`: `tone`, `text`
  - `code`: `code`, optional `language`, `label`
  - `section`: collapsible disclosure with `title`, optional `default_open`, nested `blocks[]` (bounded nesting depth, e.g. max 3)
  - `actions`: safe action buttons restricted strictly to `send_message` (`label`, `text`, optional `confirm?`), `open_artifact` (`label`, `artifact_id`), and `open_url` (`label`, `url` validated to `https:`/`http:` only). Actions MUST NEVER resolve approvals or execute scripts.
- Regenerate `packages/protocol/schemas/` and update `docs/protocol.md` and `docs/design.md`.
- Add a card artifact fixture/example to `packages/reference-server`.

### Web Client Renderer (`apps/web`)
- Add `apps/web/src/components/CardArtifactView.tsx` rendering all card block types natively with Unharness CSS tokens, dark/light mode, 44pt touch targets, and accessible markup.
- Support inline rendering in `InlineArtifactPreview.tsx` when `kind === "card"` and `inlinePreview` parses as a valid card (or compact chip when absent/truncated), plus full view in `ArtifactViewer.tsx` with a Card / Raw JSON view toggle.
- Gracefully fall back to `JsonArtifactView` if a `card` artifact fails schema validation.
- Wire safe `actions` in `ThreadView`/`App`/`ArtifactViewer`: `send_message` populates or sends via existing composer/outbox flow (pre-filling composer or confirming before send so prompt injection cannot silently auto-send!), `open_artifact` opens the referenced artifact, and `open_url` renders/opens a validated `http:`/`https:` link showing destination host.

## Acceptance criteria

- [x] packages/protocol defines additive kind: "card" and CardArtifactSchema (header, fields, table, list, callout, code, section, safe actions) on usp/1, regenerates packages/protocol/schemas/, and updates docs/protocol.md
  Evidence: bun run --cwd packages/protocol check:contract passed (23 schema files verified); bun test packages/protocol passed (74 pass, 0 fail); docs/protocol.md updated.
- [x] apps/web renders valid card artifacts inline (when inline_preview parses) and in ArtifactViewer with Card/Raw JSON toggle, falling back cleanly to JsonArtifactView on invalid payloads
  Evidence: bun test apps/web passed (133 pass, 0 fail) including InlineCardPreview/ArtifactBodyContent Card/Raw JSON toggle & JsonArtifactView fallback; bun test e2e/artifacts-inline.test.ts passed in Chromium (4 pass, 0 fail); check:web-bundle stayed under 150 KB gzip via lazy CardArtifactView chunk (3.80 KB gzip).
- [x] Card actions enforce strict security invariants: open_url allows only http:/https: and displays destination host, send_message prefills the composer for user review (never blind auto-send), open_artifact opens only referenced artifacts, and no raw HTML or JS executes
  Evidence: bun test packages/protocol & apps/web verified open_url restricts to http(s) without credentials and displays host, send_message prefills composer (with optional two-step confirm, never auto-send), open_artifact enables only session-referenced artifact IDs, and raw HTML/scripts are escaped.
- [x] packages/reference-server includes a declarative card artifact example and protocol + web unit tests cover schema validation, all block renderers, invalid fallback, and safe action handling
  Evidence: bun test packages/reference-server passed (18 pass, 0 fail) exercising buildSampleCardArtifact and live 'card' prompt serving application/vnd.unharness.card+json; protocol (74 pass), web (133 pass), and e2e (37 pass) suites all green.

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on rebased final commit 5893c70 (onto main 74325fc with UNH-50 + UNH-51 + UNH-52): security, biome, shellcheck, prettier, tsc, check:contract (23 files), check:web-bundle (<150 KB gzip), 76 protocol, 141 web, 19 reference-server, 37 e2e.
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete verification commands and pass counts.
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms only additive tests in packages/protocol, packages/reference-server, apps/web, and e2e; zero tests deleted, skipped, or weakened.
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md §7 and docs/design.md §3 in commit 2f3bf80.
