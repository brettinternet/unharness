---
id: UNH-25
title: Add secondary cross-origin backends with bearer credentials
status: todo
priority: medium
labels: [pwa, security]
milestone: m7-general-client
blocked_by: [UNH-77, UNH-81]
related: [UNH-66, UNH-73]
rank: h
created: 2026-12-14T22:50:07Z
updated: 2026-12-17T19:47:47Z
---

Let the client add backends beyond its home backend from a `#pair=` link: cross-origin, HTTPS only, with a bearer token stored in IndexedDB and exact-origin CORS on the backend. Sessions and Needs You items from secondary backends merge into the switcher and the dock, labeled by backend and filterable (and feed cleanly into optional Priority grouping and Peek tiles in UNH-66). Secondary backends never register push; their attention reaches a closed phone through the home backend's agent or on next open. Client state is already keyed by backend ID, so this needs no migration.

The bridge (UNH-81) is the second backend this is built and verified against. It is the first backend anyone adds beside a personal assistant (`docs/architecture.md` §6, topology 3), and its attention webhook is how a needs-you event reaches a closed phone through the home backend's agent.

- Adding a backend lives in Settings under Connection: open or paste a pairing link whose origin differs from the home origin. Removing one sits beside it.
- One `GET /events` stream per backend, each with its own connection state (`docs/design.md` §7 applies per backend), so an unreachable secondary backend never degrades the home backend.
- Session rows reuse the metadata presentation from UNH-77. A backend label shows only when more than one backend is connected.
- Deep links must name the backend. Decide the path shape and keep existing home-backend links working.
- Live Voice on a secondary backend works through the `audio_ticket` flow from UNH-73 with no extra client code.

## Acceptance criteria

- [ ] A second backend (a second reference server, or the bridge) added from a pairing link shows its sessions and Needs You items beside the home backend's, labeled by backend
- [ ] The client refuses plaintext `http://` for non-loopback backends, stores the bearer token only in IndexedDB, and never sends it in a URL
- [ ] Removing a secondary backend revokes its credential and purges its local data without touching the home backend
- [ ] Only the home backend holds a push subscription

- [ ] An unreachable secondary backend leaves the home backend sessions, dock, and sends fully working and its own cached sessions readable, each backend showing its own connection state

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
