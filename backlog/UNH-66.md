---
id: UNH-66
title: Add Priority session grouping and opt-in Peek tiles for multi-session monitoring
status: draft
priority: low
labels: [pwa, ux]
related: [UNH-15, UNH-25, UNH-83]
rank: v
created: 2026-12-16T22:34:43Z
updated: 2026-12-17T20:04:53Z
---

Once multi-session fleets arrive via secondary backends (UNH-25) and the coding-agent bridge (UNH-15, UNH-81, UNH-82), flat recency sorting becomes noisy for glanceable supervision:
- Priority session grouping: add an optional Priority view in the session sidebar grouping sessions into Needs you, Ready to read (with Mark all read), Working, and Quiet (folded by default), persisted per browser.
- Opt-in Peek tiles: add a toggleable Peek tiles surface (docked side column on wide desktop, swipeable top strip on narrow screens) showing 3-line live previews of active, waiting, unread, and pinned sessions. Clicking a tile swaps the session you left into that tile's slot so positions stay stable, and only tiles currently on screen subscribe to live previews.
- Security invariant: Peek tiles never allow one-tap approval of truncated or unhashed commands; tapping a waiting tile always opens the full content-bound ApprovalCard with client-recomputed action_hash.

## Acceptance criteria

- [ ] Sidebar supports switching between Recent and Priority grouping (Needs you, Ready to read with Mark all read, Working, Quiet) across single and multi-backend session lists
- [ ] Opt-in Peek tiles show bounded live previews for visible tiles only, preserve stable slot positions when switching sessions, and pause live subscriptions when hidden or off
- [ ] Pending approvals surfaced in Priority rows or Peek tiles strictly route to the full action_hash-verified ApprovalCard and never approve from truncated previews

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Decide after the general-client gate (UNH-83), from a week of real multi-session use. Priority grouping and Peek tiles can be promoted separately.
