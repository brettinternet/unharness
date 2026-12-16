---
id: UNH-25
title: Add secondary cross-origin backends with bearer credentials
status: draft
priority: low
labels: [pwa, security]
milestone: m5-expansion
blocked_by: [UNH-14]
related: [UNH-66]
created: 2026-12-14T22:50:07Z
updated: 2026-12-16T22:35:40Z
---

Let the client add backends beyond its home backend from a `#pair=` link: cross-origin, HTTPS only, with a bearer token stored in IndexedDB and exact-origin CORS on the backend. Sessions and Needs You items from secondary backends merge into the switcher and the dock, labeled by backend and filterable (and feed cleanly into optional Priority grouping and Peek tiles in UNH-66). Secondary backends never register push; their attention reaches a closed phone through the home backend's agent or on next open. Client state is already keyed by backend ID, so this needs no migration.

## Acceptance criteria

- [ ] A second backend (a second reference server, or the bridge) added from a pairing link shows its sessions and Needs You items beside the home backend's, labeled by backend
- [ ] The client refuses plaintext `http://` for non-loopback backends, stores the bearer token only in IndexedDB, and never sends it in a URL
- [ ] Removing a secondary backend revokes its credential and purges its local data without touching the home backend
- [ ] Only the home backend holds a push subscription

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
