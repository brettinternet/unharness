---
id: UNH-6
title: Build multi-backend Sidebar and Session Inbox with Cmd-K switcher
status: todo
priority: high
labels: [pwa, ux]
milestone: m2-pwa
blocked_by: [UNH-5]
created: 2026-12-14T21:36:41Z
updated: 2026-12-14T21:36:41Z
---

Build the calm, zero-clutter desktop sidebar and mobile drawer aggregating sessions across all connected backends into ordered groups (`Needs You`, `Favorites`, `Active`, `Recent`) with live unread/pending-approval badges, favorite pinning, per-backend filtering, and `Cmd+K` instant keyboard switcher.

## Acceptance criteria

- [ ] `Needs You` pins to the top whenever any backend has pending approvals or questions and clears automatically upon resolution
- [ ] Favorite sessions persist locally across reloads and support multi-backend aggregation without a central server
- [ ] `Cmd+K` filters and switches sessions cleanly via keyboard; mobile drawer operates smoothly with touch targets and safe-area insets

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
