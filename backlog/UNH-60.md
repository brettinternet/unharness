---
id: UNH-60
title: Clear and update the inline Unread divider on explicit session boundaries
status: todo
priority: medium
labels: [pwa, ux]
created: 2026-12-16T22:10:54Z
updated: 2026-12-16T22:10:54Z
---

In apps/web/src/lib/useThreadScrollWindow.ts, unreadDividerAfterSeq is captured once on initial session landing and only cleared when switching sessions. Single-session users (or users staying in one thread) therefore see a stale Unread divider indefinitely after catching up and replying, and new unread messages arriving while a tab is unfocused do not establish a fresh divider boundary. Keep the inline Unread divider decoupled from immediate read_seq advancement (no timer or instant vanish on scroll), and manage its lifecycle on explicit user/window boundaries instead.

## Acceptance criteria

- [ ] Inline Unread divider remains visible as a reading bookmark while scrolling through unread messages and does not clear immediately when read_seq advances or on a timer
- [ ] Sending a message in the active thread clears the inline Unread divider
- [ ] Returning focus/visibility to the active thread clears a stale Unread divider when the session is already caught up (read_seq >= last_seq)
- [ ] When new unread events arrive while the window is hidden or unfocused on the active session, the Unread divider updates to the new read_seq boundary
- [ ] docs/design.md documents the Unread divider lifecycle and automated tests cover the state transitions

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
