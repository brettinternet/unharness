---
id: UNH-54
title: Add additive declarative card artifact schema (usp/1) and native renderer for custom tool UIs
status: todo
priority: high
labels: [protocol, pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:13:57Z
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

- [ ] packages/protocol defines additive kind: "card" and CardArtifactSchema (header, fields, table, list, callout, code, section, safe actions) on usp/1, regenerates packages/protocol/schemas/, and updates docs/protocol.md
- [ ] apps/web renders valid card artifacts inline (when inline_preview parses) and in ArtifactViewer with Card/Raw JSON toggle, falling back cleanly to JsonArtifactView on invalid payloads
- [ ] Card actions enforce strict security invariants: open_url allows only http:/https: and displays destination host, send_message prefills the composer for user review (never blind auto-send), open_artifact opens only referenced artifacts, and no raw HTML or JS executes
- [ ] packages/reference-server includes a declarative card artifact example and protocol + web unit tests cover schema validation, all block renderers, invalid fallback, and safe action handling

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
