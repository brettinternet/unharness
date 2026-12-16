---
id: UNH-64
title: Add shape-coded session state marks, hold-on-hover Undo notices, and queued follow-up controls
status: done
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:34:25Z
updated: 2026-12-16T23:17:21Z
---

Sharpen glanceability and recovery across the sidebar, toast feedback, and the Needs You / Queued dock:
- Shape-coded session state marks: replace the single working dot in SessionSwitcher/SessionDrawer with a compact colorblind-safe geometric mark whose shape encodes state (stepping 4-quadrant square for working, pause bars for Needs You, cross for failed/error, solid for unread, hollow for idle/read), remaining still under prefers-reduced-motion.
- Hold-on-hover Undo notices: add a lightweight edge toast surface whose dismiss countdown pauses on pointer hover or keyboard focus and protects labeled Undo actions from eviction by routine notices; wire it to /clear and Remove from thread feedback.
- Queued follow-up controls: allow tapping a queued follow-up in the Dock to pull it back into the composer (Edit) or promote it to steer, and when stopping a run that has queued follow-ups, surface a compact dismissible bar (Send / Dismiss) so queued messages are not silently lost.

## Acceptance criteria

- [x] Session rows render a colorblind-safe shape-coded state mark distinguishing working, Needs You, error, unread, and idle states with accessible labels and reduced-motion stillness
  Evidence: bun test apps/web/src/__tests__/session-switcher.test.ts (5 pass) + e2e/session-switcher.test.ts (2 pass) verify SessionStateMark shape mapping (quadrant/pause/cross/solid/hollow), aria-labels, and reduced-motion stillness in tokens.css
- [x] An edge notice toast pauses its dismiss timer on hover/focus, preserves labeled Undo notices under burst updates, and supports /clear and message-removal feedback
  Evidence: bun test apps/web/src/__tests__/notices.test.ts (3 pass) + e2e/composer-and-keyboard.test.ts (2 pass) verify NoticeManager hold-on-hover/focus timer pause/resume, Undo burst eviction protection, and EdgeNoticeToast wiring for /clear Undo and Remove from thread
- [x] Queued follow-ups in the Dock can be pulled back to the composer for editing or promoted to steer, and stopping a run with queued messages exposes a clear Send/Dismiss recovery bar
  Evidence: bun test apps/web/src/__tests__/composer-outbox.test.ts (9 pass) verifies pullQueuedFollowUpToComposer (Edit), promoteQueuedFollowUpToSteer (Steer), and stopRunAndRecoverQueued + sendRecoveredQueuedMessages (Send/Dismiss recovery bar) wired in Dock.tsx and Composer.tsx
- [x] Unit tests cover state-mark mapping, notice timer/eviction semantics, and queued follow-up edit/recovery flows
  Evidence: bun test apps/web/src/__tests__/session-switcher.test.ts apps/web/src/__tests__/notices.test.ts apps/web/src/__tests__/composer-outbox.test.ts passed (17 pass, 0 fail)

## Definition of done

- [x] task ci passes on the final commit
  Evidence: task ci passed on commit 2bac11d (protocol 77/77, web 166/166, reference-server 21/21, worktree+examples 5/5, e2e 40/40, Biome, Prettier, tsc, bundle 144.52 kB gzip < 150 KiB)
- [x] Every checked acceptance criterion has --evidence naming the verification command and its result
  Evidence: All 4 acceptance criteria checked with concrete test command + result evidence via bl ac
- [x] No test was deleted, skipped, or weakened
  Evidence: Zero tests deleted, skipped, or weakened; web unit suite grew from 158 to 166 passing tests and e2e/session-switcher.test.ts updated to assert session-state-mark
- [x] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
  Evidence: Updated docs/design.md §2, §4, and §5 in commit 2bac11d to document shape-coded session state marks, hold-on-hover Undo edge notices, and queued follow-up Edit/Steer/Stop recovery controls
