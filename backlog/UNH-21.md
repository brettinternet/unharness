---
id: UNH-21
title: Spike iOS push on a real iPhone for declarative delivery, sealed previews, and tap-through
status: todo
priority: high
labels: [push, security]
milestone: m2-mirror
created: 2026-12-14T22:50:07Z
updated: 2026-12-14T23:19:36Z
---

Push is the weakest link in replacing Telegram, and the delivery format and sealed previews in `docs/protocol.md` §9 are unproven on iOS. Before any push code is built on them, test them with a throwaway page served over Tailscale HTTPS and installed to an iPhone Home Screen; no client or protocol code is needed. Answer each question on the device, then make §9 match what works.

## Acceptance criteria

- [ ] A declarative push message with `web_push: 8030` and `notification.mutable: true` shows its generic notification (and updates `notification.app_badge`) on a locked iPhone with the app closed, recorded for the cases where the service worker runs (reading `event.notification` when `event.data` is `null`), fails, and is absent
- [ ] The service worker reads a non-extractable AES-GCM key from IndexedDB on push wake and replaces the notification with a decrypted sealed preview, with Tailscale on and off
- [ ] Recorded on the device: whether a service-worker fetch to the tailnet backend succeeds on push wake, whether `navigate` accepts an origin-relative URL, whether a tap opens the installed app at `#open=`, and whether the app badge can be set from the doorbell
- [ ] `docs/protocol.md` §9 and `docs/security.md` §6 match the design that worked, the fetched-title path is kept or deleted on the evidence, and the Provisional label is removed
- [ ] If neither sealed previews nor declarative delivery works on iOS, the choice between a content-free PWA and a native client is recorded in `docs/architecture.md` and reflected in the backlog

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
