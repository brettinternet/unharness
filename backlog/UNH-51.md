---
id: UNH-51
title: Improve tool output rendering in ActivityLine and binary artifact fallback in ArtifactViewer
status: todo
priority: high
labels: [pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:13:57Z
---

Tool steps in `ActivityLine` currently render `argsPreview` and `summary` as raw unformatted text (causing single-line JSON dumps and muted error states), ignore `subagent_id` nesting, and `ArtifactViewer` decodes unrecognized binary MIME types as UTF-8 text.

### Requirements
- **JSON auto-formatting in `ActivityLine` (`apps/web/src/components/ActivityLine.tsx`):**
  - Detect valid JSON in `argsPreview` and `summary`—including MCP responses prefixed with a single bracketed metadata line like `[host=baja server=mac_host]\n{...}`—and render the metadata header quietly above pretty-printed syntax-highlighted JSON (`HighlightedCode` with `lang="json"`), collapsing long payloads with an explicit expand toggle.
- **Distinct tool error/denial & log progress styling in `ActivityLine`:**
  - Give `error`, `denied`, and `canceled` tool steps clear visual status badges/styling and an easy Copy action on expanded error/output text.
  - Strip ANSI SGR/CSI escape sequences from `tool.progress` and `summary` text, and render multi-line `tool.progress` in a compact scrollable monospace log box.
- **Nested subagent tool grouping (`apps/web/src/lib/timeline.ts` + `ActivityLine.tsx`):**
  - Preserve `subagent_id` on tool `ActivityStep`s from `tool.started` / `tool.completed`. When a matching `subagent` step exists in the same activity stretch, nest those child tool steps under the subagent step's expanded detail instead of flattening them alongside top-level steps.
- **Binary / non-text artifact fallback (`apps/web/src/components/ArtifactViewer.tsx` + `apps/web/src/lib/artifacts.ts`):**
  - Stop falling through to `decodeArtifactText(bytes)` for binary MIME types (`application/pdf`, `application/octet-stream`, `application/zip`, `audio/*`, `video/*`, etc.).
  - Render a safe metadata + Blob Download card for binary artifacts (preserving strict CSP and zero script execution).
- Update `docs/design.md` with the improved activity step rendering and binary artifact fallback.

## Acceptance criteria

- [ ] ActivityLine auto-formats and syntax-highlights JSON in argsPreview and summary (including single-line [host=...] prefixed JSON) with collapse/expand for long payloads
- [ ] ActivityLine strips ANSI escape codes, styles multi-line tool.progress in a scrollable monospace block, and visually distinguishes error/denied/canceled tool steps with a Copy action
- [ ] Tool steps with subagent_id nest under their parent subagent step inside the same ActivityRow when the parent step is present
- [ ] ArtifactViewer renders a safe metadata + Download card for binary/non-text MIME types (e.g. application/pdf, application/octet-stream) instead of decoding bytes as UTF-8 text
- [ ] Focused web unit tests verify JSON/prefixed-JSON formatting, ANSI stripping, subagent nesting, error styling, and binary artifact fallback

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
