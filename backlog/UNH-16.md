---
id: UNH-16
title: Build thin native SwiftUI Apple client over USP
status: draft
priority: low
labels: [ios]
milestone: m9-apple-ambient
blocked_by: [UNH-14, UNH-93]
related: [UNH-73, UNH-75, UNH-76, UNH-94, UNH-97]
rank: q
created: 2026-12-14T21:36:42Z
updated: 2026-12-19T21:45:33Z
---

Only if PWA iOS limitations justify native maintenance after daily dogfooding: build a minimal SwiftUI iOS/iPadOS/macOS client (`apps/apple/UnharnessApp` on `UnharnessKit`) consuming the exact same USP contract, with an APNs doorbell whose sealed preview is opened in a Notification Service Extension, Lock Screen / Dynamic Island Live Activities, hardware post-quantum Face ID confirmation on high-risk approvals (iOS 26+ CryptoKit `SecureEnclave.MLDSA65` behind `.biometryCurrentSet`, replacing WebAuthn passkeys omitted from the PWA), on-device Speech dictation, and iOS Share Extension. A self-built app sends doorbells with a personal Apple Developer `.p8` key and no relay; public distribution needs a stateless doorbell relay that sees only content-free metadata and sealed ciphertext.

## Acceptance criteria

- [ ] Native client consumes documented USP endpoints with zero client-specific backend hacks
- [ ] Supports a content-free APNs doorbell from a personal `.p8` key with the sealed preview opened in a Notification Service Extension, and documents the relay a public build would need
- [ ] Supports Live Activities for active runs / pending approvals and hardware post-quantum Face ID confirmation (`SecureEnclave.MLDSA65`) for high-risk approvals

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change

## Notes

Platform-scoped card actions & URL routing: when building the native Apple client (and optionally mobile web/PWA), support filtering desktop-only CardAction links on iOS/iPadOS (for example terminal/workspace focus links such as /focus/herdr) via an optional client-evaluated platform hint on CardAction rather than dropping them server-side, since one card renders across both macOS and mobile. On macOS, open CardAction open_url links via NSWorkspace so user URL routers (e.g. Tell.app) handle custom desktop focus, Slack deep links, and browser profile routing in one click without browser-tab hops.

Decision input arrives from the UNH-73 spike (measured lock and background limits for a call) and the Live Voice gate in UNH-76. Promote only if they show the PWA cannot carry a call the way it is needed.

UNH-73 iOS Live Voice spike (physical iPhone, Safari 27.2 / iOS WebKit, Safari tab + Home Screen PWA): Foreground Live Voice works cleanly over both transports—same-origin wss: passes connect-src 'self' with zero CSP violations, AudioContext(24000) + AudioWorklet PCM16 + echoCancellation + barge-in flush + navigator.audioSession ('play-and-record' -> 'auto') + Screen Wake Lock + clean track teardown all succeeded. PWA limits requiring native AVAudioSession (UNH-16) if continuous pocket/locked calls become essential: (1) Home Screen PWA releases Wake Lock and WebKit mutes the mic track on visibilitychange 'hidden' / screen lock (unmuting ~0.9s after returning to foreground), so PWA calls must hold Screen Wake Lock and pause on background/lock; (2) mic permission resets to 'prompt' across reloads and Home Screen relaunches; (3) WebRTC negotiates classical DTLS 1.3 (0xFEFC, TLS_AES_128_GCM_SHA256) + SRTP_AES128_CM_HMAC_SHA1_80.
