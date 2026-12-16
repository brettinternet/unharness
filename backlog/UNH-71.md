---
id: UNH-71
title: Add capability-gated proactive message feedback (+1/-1) to USP and web client
status: in-progress
priority: high
created: 2026-12-16T23:31:05Z
updated: 2026-12-16T23:31:31Z
---

Add an optional, capability-gated +1/-1 feedback primitive to USP (usp/1) and the Unharness web client so proactive and scheduled messages can be rated without cluttering the thread or Needs You dock.

Protocol (packages/protocol, strictly additive on usp/1):
- Add capabilities.message_feedback?: boolean to GET /usp/v1/info.
- Add PUT /usp/v1/sessions/:id/messages/:message_id/feedback (requires read + send scopes; 501 capability_unsupported when disabled; 400 invalid_request on malformed payload; 404 not_found for unknown session/message or deleted message; 409 invalid_request if target is not a settled assistant message).
  - Request: { rating: "up" | "down" | null, note?: string } (note optional, trimmed, max 500 chars; ignored/cleared when rating is null).
  - Response 200: { message_id, rating, note?, updated_at }.
- Add durable event message.feedback ({ seq, ts, message_id, rating, note?, updated_by? }) and regenerate packages/protocol/schemas/.
- Update SessionEventLog to track message role/settled state + feedback, omit message.feedback for deleted messages, and clear state on resetEpoch.
- Add capability-gated messages.message_feedback conformance check (passes when advertised, skips cleanly when unsupported).

Reference server (packages/reference-server):
- Advertise capabilities.message_feedback: true and implement PUT /usp/v1/sessions/:id/messages/:message_id/feedback with SQLite persistence across restarts.

Web client (apps/web):
- Gate feedback controls strictly on backend.capabilities.message_feedback === true && canRead && canSend; when unsupported, render nothing.
- Apply durable message.feedback events in timeline state (MessageRow.feedback) so ratings and notes sync live across devices and survive reload/IndexedDB cache.
- Render quiet thumbs-up / thumbs-down buttons in MessageActions exclusively on settled assistant messages with origin "proactive" or "schedule" (including artifact-only proactive card messages; never on origin "user", user bubbles, system rows, or live drafts).
- Active button reflects aria-pressed and clicking again clears (rating: null). Clicking thumbs-down submits immediately in 1 tap and reveals a compact, dismissible inline note input (Enter saves, Esc dismisses); saved notes display quietly with an edit affordance.

Docs:
- Update docs/protocol.md, docs/design.md, and docs/agent-integration.md.

## Acceptance criteria

- [ ] USP schemas, contract.ts, and regenerated packages/protocol/schemas/ define capabilities.message_feedback, PUT /sessions/:id/messages/:message_id/feedback, and durable message.feedback event; check:contract passes
- [ ] SessionEventLog handles message.feedback replay/snapshot/delete-suppression and messages.message_feedback conformance check passes when advertised and skips cleanly when unsupported
- [ ] packages/reference-server advertises message_feedback: true, enforces read+send scopes and message checks, emits durable message.feedback events, and persists feedback across SQLite restarts
- [ ] apps/web renders quiet thumbs-up/down exclusively on settled proactive/scheduled assistant messages (including artifact-only cards) when message_feedback is advertised with read+send scopes, hides them when unsupported, syncs live across reload, and supports 1-tap toggle plus optional non-blocking inline note on thumbs-down
- [ ] docs/protocol.md, docs/design.md, and docs/agent-integration.md document the feature and task ci passes cleanly

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
