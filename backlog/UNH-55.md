---
id: UNH-55
title: Allow users to remove messages from the timeline and declutter message actions
status: done
priority: medium
created: 2026-12-16T17:25:37Z
updated: 2026-12-16T18:29:18Z
---

Give the user (never the agent) permanent timeline removal for settled messages across all connected devices, and clean up per-message action chrome with an overflow menu.

### Semantics & Protocol
- **Permanent timeline removal, not reversible hide:** Do not add inline "hidden message" stubs or an unhide view (client-local `/clear` already handles temporary privacy folding). Label the UI action **"Remove from thread"** so it stays honest that removing a message clears the UI timeline without rewriting the agent's LLM context or backend transcript unless a backend explicitly supports it.
- **Endpoint & capability:** Add `DELETE /sessions/:id/messages/:message_id` gated by capability `delete_message` in `GET /info`. Require an interactive user credential holding both `read` and `send` scopes (so a leaked `send`-only automation/Shortcut token cannot wipe thread history, and agents can never invoke it).
- **Durable tombstone & replay:** Append a durable `message.deleted` event (`{ message_id }`) without mutating historical `seq` rows so live streams and resuming clients stay in sync. On `session.snapshot` and `GET /sessions/:id/history`, omit/scrub superseded `message.created` payloads (per USP §3) so deleted message bodies are not re-sent over the wire while `seq` remains strictly monotonic.
- **Uniform message scope:** Accept any settled durable message with a server `message_id` (`assistant`, `user`, and `system` / handled slash-command rows, including canceled queued user messages and artifact-only assistant messages). In-flight/failed optimistic messages keep Retry / Edit in composer / Dismiss; active queued messages keep Cancel in the dock.
- **Derived surfaces:** Removing a message drops it from in-thread search and removes any artifacts/links referenced *only* by that message from the thread and session Artifacts & Links index.

### Message Actions & Overflow Layout
- **Assistant messages:** Keep the inline row to three quiet icons plus timestamp: **`Copy` · `Quote` · `⋯` · `3:42 PM`** (for artifact-only messages with no text, show `⋯` · timestamp). Tuck secondary and destructive actions into the anchored `⋯` overflow menu: `Copy as Markdown`, `Share` (when `canNativeShare()`), divider, and destructive-tinted `Remove from thread` (instant from the menu—no confirmation modal, since the overflow menu already prevents accidental taps).
- **User messages:** Keep compact right-aligned bubbles free of a permanent toolbar. On desktop, reveal a quiet `⋯` trigger on row hover / `focus-within` (`Copy`, divider, `Remove from thread`). On mobile, avoid long-press (preserves native iOS text selection); tap the bubble to toggle a compact action bar (`Copy` · `Remove from thread` + timestamp, also surfacing user timestamps on mobile).
- **System / handled slash-command rows:** Expose the same quiet hover/`focus-within` (desktop) or tap-to-reveal (mobile) `⋯` menu (`Copy`, `Remove from thread`).

## Acceptance criteria

- [x] USP protocol defines capability-gated DELETE /sessions/:id/messages/:message_id (requiring read + send scopes) and durable message.deleted tombstone event syncing live streams, replay, and snapshot/history (omitting superseded message.created payloads without mutating seq)
  Evidence: packages/protocol schemas/contract/event-log/pairing updated & regenerated; bun test --cwd packages/protocol (77 pass, 0 fail) & task check:contract (24 schemas verified) passed
- [x] Web client declutters assistant message actions into Copy, Quote, overflow (⋯), and timestamp, moving Copy as Markdown, Share, and Remove from thread into an anchored overflow menu (and supporting artifact-only assistant messages)
  Evidence: apps/web/src/components/ThreadView.tsx + MessageOverflowMenu.tsx; bun test --cwd apps/web (145 pass, 0 fail) & e2e/thread-ergonomics.test.ts (2 pass, 0 fail) passed
- [x] Web client supports removing settled assistant, user (including canceled queued), and system/handled-command messages via hover/focus-within ⋯ on desktop and tap-to-reveal action bar (+ timestamp) on mobile without breaking native text selection
  Evidence: Desktop hover/focus-within overflow & mobile tap-to-reveal bar (+ timestamp) with selection guard verified in Chromium by e2e/thread-ergonomics.test.ts (2 pass, 0 fail)

- [x] Removed messages disappear live and across reload on all connected devices, drop out of in-thread search, and remove exclusively referenced artifacts/links from the session Artifacts & Links index
  Evidence: timeline.ts + reducer.ts + Shell.tsx drop deleted messages from timeline, search, and exclusively-referenced artifacts/links; verified by apps/web unit tests (145 pass) and e2e/thread-ergonomics.test.ts reload & Artifacts/Links index checks (2 pass)

- [x] Reference server and protocol tests cover delete_message capability, read+send scope enforcement (rejecting send-only tokens), uniform role removal, live sync, and replay/snapshot/history omission
  Evidence: bun test --cwd packages/protocol (77 pass) and bun test --cwd packages/reference-server (20 pass, including DELETE /sessions/:id/messages/:message_id capability, read+send scope enforcement, uniform role removal, active-queue guard, live sync, snapshot/history omission, and SQLite restart)

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 8a40f55 (77 protocol, 145 web, 20 reference-server, 38 e2e tests; web bundle 149.21 KB gzip <= 150 KB)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 5 acceptance criteria checked with command and result evidence
- [x] No test was deleted, skipped, or weakened
  Evidence: git diff confirms existing tests were updated only for moved UI controls and expanded with new unit, server, protocol, and E2E coverage; zero tests deleted or skipped
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/protocol.md, docs/design.md, and packages/protocol/schemas/ in commit 8a40f55
