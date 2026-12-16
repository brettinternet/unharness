---
id: UNH-51
title: Improve tool output rendering in ActivityLine and binary artifact fallback in ArtifactViewer
status: done
priority: high
labels: [pwa, ux]
created: 2026-12-16T16:13:57Z
updated: 2026-12-16T16:35:37Z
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

- [x] ActivityLine auto-formats and syntax-highlights JSON in argsPreview and summary (including single-line [host=...] prefixed JSON) with collapse/expand for long payloads
  Evidence: task test (apps/web/src/__tests__/timeline-and-thread.test.ts: JSON and [host=...] prefixed JSON auto-formatting, HighlightedCode, and long-payload collapse toggle passed; 134/134 web tests passed)
- [x] ActivityLine strips ANSI escape codes, styles multi-line tool.progress in a scrollable monospace block, and visually distinguishes error/denied/canceled tool steps with a Copy action
  Evidence: task test (apps/web/src/__tests__/timeline-and-thread.test.ts: ANSI escape stripping in progress/summary, scrollable monospace log box for multi-line tool.progress, and error/denied/canceled badges with Copy action passed)
- [x] Tool steps with subagent_id nest under their parent subagent step inside the same ActivityRow when the parent step is present
  Evidence: task test (apps/web/src/__tests__/timeline-and-thread.test.ts: subagent_id preserved on ActivityStep from tool.started/tool.completed and child tools nested under parent subagent step in ActivityLine passed)
- [x] ArtifactViewer renders a safe metadata + Download card for binary/non-text MIME types (e.g. application/pdf, application/octet-stream) instead of decoding bytes as UTF-8 text
  Evidence: task test (apps/web/src/__tests__/artifacts.test.ts: isBinaryArtifactMimeType and ArtifactBodyContent binary metadata + Download card for application/pdf and application/octet-stream without UTF-8 decoding or script execution passed)
- [x] Focused web unit tests verify JSON/prefixed-JSON formatting, ANSI stripping, subagent nesting, error styling, and binary artifact fallback
  Evidence: task test (134 pass, 0 fail across 20 web test files covering JSON/prefixed-JSON formatting, ANSI stripping, subagent nesting, error styling, and binary artifact fallback)

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on rebased commit 52f81f8 (betterleaks, biome, shellcheck, prettier, typecheck, contract, web-bundle <150KB gzip, 73 protocol + 138 web + 18 reference-server + 36 E2E tests)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with concrete verification commands and results
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms zero existing tests were deleted, skipped, or weakened; 4 new focused tests added
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: docs/design.md updated in commit 11e7581 with activity step rendering improvements and binary artifact fallback
