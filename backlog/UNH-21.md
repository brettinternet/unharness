---
id: UNH-21
title: Spike iOS push on a real iPhone for declarative delivery, sealed previews, and tap-through
status: done
priority: high
labels: [push, security]
milestone: m2-mirror
created: 2026-12-14T22:50:07Z
updated: 2026-12-15T19:43:06Z
---

Push is the weakest link in replacing Telegram, and the delivery format and sealed previews in `docs/protocol.md` §9 are unproven on iOS. Before any push code is built on them, test them with a throwaway page served over Tailscale HTTPS and installed to an iPhone Home Screen; no client or protocol code is needed. Answer each question on the device, then make §9 match what works.

## Acceptance criteria

- [x] A declarative push message with `web_push: 8030` and `notification.mutable: true` shows its generic notification (and updates `notification.app_badge`) on a locked iPhone with the app closed, recorded for the cases where the service worker runs (reading `event.notification` when `event.data` is `null`), fails, and is absent
  Evidence: Verified on physical iPhone Home Screen PWA (web.push.apple.com, window.pushManager present): declarative push (web_push: 8030, mutable: true, top-level integer app_badge) delivered event.data===null, event.notification populated, and event.appBadge populated when SW ran (replaced in 5-7ms); fell back to generic notification + badge when SW hung/failed (v1/v2 navigator.setAppBadge hang) and when SW was unregistered (case5 showed fallback + badge 5 with zero SW wake).
- [x] The service worker reads a non-extractable AES-GCM key from IndexedDB on push wake and replaces the notification with a decrypted sealed preview, with Tailscale on and off
  Evidence: Verified on physical iPhone: non-extractable AES-256-GCM CryptoKey (extractable: false) persisted in IndexedDB across force-quit and decrypted sealed preview with RFC 8785 JCS AAD both online (case1/case2) and with backend completely offline (Cloudflare tunnel stopped, HTTP 530, badge updated to 4 and decrypted preview shown); tampered ciphertext (case4) threw OperationError and fell back cleanly.
- [x] Recorded on the device: whether a service-worker fetch to the tailnet backend succeeds on push wake, whether `navigate` accepts an origin-relative URL, whether a tap opens the installed app at `#open=`, and whether the app badge can be set from the doorbell
  Evidence: Recorded on device: SW fetch('/api/ping') succeeded in 49-265ms on push wake; origin-relative navigate ('/#open=...') was rejected by WebKit declarative parser (fell back to classic push with event.data!==null, event.notification===null), confirming full absolute HTTPS URL is required; tapping notification delivered #open=main/appr_... via hashchange and history.replaceState stripped it cleanly; top-level integer app_badge updated Home Screen icon badge natively (while awaiting navigator.setAppBadge() inside a declarative push SW handler hangs and must be avoided).
- [x] `docs/protocol.md` §9 and `docs/security.md` §6 match the design that worked, the fetched-title path is kept or deleted on the evidence, and the Provisional label is removed
  Evidence: Updated docs/protocol.md §9 and docs/security.md §6 in commit db22806 (merged 8030400): removed Provisional/unproven labels, kept fetched-title fallback based on 49-265ms SW fetch evidence, and documented top-level app_badge, required absolute HTTPS navigate, declarative setAppBadge hang avoidance, VAPID real-domain sub requirement, and WebKit Bug 319860 tag-stacking caveat.
- [x] If neither sealed previews nor declarative delivery works on iOS, the choice between a content-free PWA and a native client is recorded in `docs/architecture.md` and reflected in the backlog
  Evidence: Not applicable: both declarative Web Push fallback and offline non-extractable AES-256-GCM sealed previews succeeded on physical iPhone Home Screen PWA, so no fallback to native client is needed.

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
