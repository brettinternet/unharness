---
id: UNH-67
title: Extend declarative card artifacts into interactive revision-bound surfaces (Tier 2)
status: draft
priority: low
labels: [protocol, pwa, security, ux]
related: [UNH-53, UNH-54, UNH-90, UNH-94]
rank: w
created: 2026-12-16T22:34:44Z
updated: 2026-12-19T21:11:19Z
---

Tier 2 extensibility step sitting between read-only application/vnd.unharness.card+json artifacts (UNH-54) and a dedicated sandbox origin for interactive HTML/MCP Apps widgets (UNH-53). Lets backends render safe interactive checklists, forms, and live status cards in the thread with zero untrusted client code:
- Declarative schema: flat component tree with stable IDs (Column, Row, Card, Text, Divider, Button, TextField, CheckBox, ChoicePicker, Table, Status), JSON Pointer data bindings, and a closed set of pure computed expressions (no eval, no remote fetches, no raw HTML).
- Server-owned state & revision-bound actions: every user action submits the layout revision (pv) the client actually rendered; the backend rejects stale actions (409) if the layout or bound table rows mutated underneath the user—extending Unharness's content-bound approval guarantee to interactive surfaces.
- Graceful fallback: unsupported or finalized surfaces render cleanly as read-only text/summary in transcripts and native clients.

## Acceptance criteria

- [ ] docs/protocol.md and packages/protocol define additive interactive card surface schemas, pure expression bounds, and mandatory layout-revision (pv) action validation
- [ ] Client renders interactive declarative surfaces natively with zero untrusted script execution, rejecting stale pv mutations cleanly and syncing state across devices
- [ ] Security boundaries (no raw HTML, no remote image/URL exfiltration, explicit confirmation on destructive actions, fenced user-data delivery to agents) are documented in docs/security.md and verified by conformance/unit tests

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

A2UI 1.0 (https://a2ui.org/specification/v1.0-a2ui/, status Current) already specifies this shape: a flat component list with IDs, JSON Pointer data bindings, a closed function set, and a basic catalog (Text, Button, Row, Column, Card, TextField, CheckBox, ChoicePicker). Before designing a bespoke schema, evaluate carrying an A2UI 1.0 basic-catalog surface as the card payload and adding only the USP-specific part, revision-bound actions. The 1.0 page was last edited 2026-12-15, so pin a schema snapshot.

Surface metadata (surface_id, revision, ephemeral on artifact metadata) was proposed for the pre-freeze contract and is held here instead: it is additive, and neither this item nor the call guide has exercised it. The desktop spike (UNH-97) records whether the call guide needs it; design it with this item when one of them does.
