---
id: UNH-16
title: Build thin native SwiftUI Apple client over USP v1
status: draft
priority: low
labels: [ios]
milestone: m4-expansion
blocked_by: [UNH-14]
created: 2026-12-14T21:36:42Z
updated: 2026-12-14T22:16:42Z
---

Only if PWA iOS limitations justify native maintenance after daily dogfooding: build a minimal SwiftUI iOS/iPadOS/macOS client (`apps/ios`) consuming the exact same USP v1 contract with direct personal Apple Developer APNs `.p8` doorbell (zero relay), Lock Screen / Dynamic Island Live Activities, hardware post-quantum Face ID confirmation on high-risk approvals (iOS 26+ CryptoKit `SecureEnclave.MLDSA65` behind `.biometryCurrentSet`, replacing WebAuthn passkeys omitted from the PWA), on-device Speech dictation, and iOS Share Extension.

## Acceptance criteria

- [ ] Native client consumes documented USP v1 endpoints with zero client-specific backend hacks
- [ ] Supports self-signed personal APNs `.p8` content-free doorbell and NSE fetch over private HTTPS
- [ ] Supports Live Activities for active runs / pending approvals and hardware post-quantum Face ID confirmation (`SecureEnclave.MLDSA65`) for high-risk approvals

## Definition of done

- [ ] task ci passes on the final commit
- [ ] Every checked acceptance criterion has --evidence naming the verification command and its result
- [ ] No test was deleted, skipped, or weakened
- [ ] User-visible behavior or protocol changes are reflected in README.md or docs/ in the same change
