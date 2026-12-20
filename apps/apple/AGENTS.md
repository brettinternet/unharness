# Apple Client & UnharnessKit (`apps/apple`)

## Layout

`apps/apple` follows the one-kit, one-app platform pattern defined in `docs/roadmap-2027.md` §1.1:

```text
apps/apple/
  AGENTS.md                  # Platform rules (this file)
  Config/
    Base.xcconfig            # Committed placeholder signing settings (#include? Local.xcconfig)
    Local.xcconfig.example   # Template for local signing overrides
    Local.xcconfig           # Gitignored local signing identifiers (never committed)
  Packages/
    UnharnessKit/            # Shared Swift 6 USP protocol kit (iOS, iPadOS, macOS)
      Package.swift
      Sources/UnharnessKit/
      Tests/UnharnessKitTests/
  UnharnessApp/              # Native iOS/iPadOS/macOS app and Call Guide (future)
```

## Contract & Workspace Boundary

- **Outside the Bun workspace:** `apps/apple` is built with SwiftPM and Xcode only. It has no
  `package.json` and imports no TypeScript code.
- **Shared contract artifacts only:** `UnharnessKit` consumes the language-neutral artifacts under
  `packages/protocol/schemas/`, `packages/protocol/vectors/`, and `packages/protocol/golden/`.
  Contract drift must fail `task ci:apple` in the same commit.
- **Linux CI stays Xcode-free:** `task ci` remains the Linux gate. Apple builds and tests run via
  `task ci:apple` and `.github/workflows/ci-apple.yaml` (path-filtered to `apps/apple/**` and the
  contract artifacts).

## Platform & Concurrency Rules

- **Swift 6 strict concurrency:** Every target compiles in Swift 6 language mode with complete
  concurrency checking (`Sendable` public models, actor-isolated mutable state, zero warnings).
- **Minimum deployment targets:** iOS 26.0 / iPadOS 26.0 and macOS 26.0 (required for CryptoKit
  `SecureEnclave.MLDSA65` and SwiftData).
- **Forward compatibility (`docs/protocol.md` §1):** All `Codable` models tolerate unknown JSON
  object fields, unknown SSE event types, unknown message parts, and unknown enum values via
  `.unknown(String)` cases.

## Security Invariants

- **Never put bearer tokens in URL query strings.** SSE and HTTP requests send credentials only in
  the `Authorization: Bearer <token>` header.
- **Content-bound approval verification:** Recompute
  `sha256:<hex(SHA-256(UTF8(tool_name) || 0x00 || UTF8(JCS(args))))>` from the rendered arguments
  and verify in constant time against `action_hash` before approving.
- **Post-quantum hardware approval signing:** Use `SecureEnclave.MLDSA65` (with
  `.biometryCurrentSet` for interactive approval confirmation on real hardware) and verify with
  `CryptoKit.MLDSA65.PublicKey`.
- **Content-free push doorbells:** Decrypt `sealed` previews with per-device AES-256-GCM using
  `UTF8(JCS(doorbell without sealed))` as associated data, failing closed on any mismatch.
- **Signing stays out of Git:** Real `DEVELOPMENT_TEAM`, bundle ID prefixes, and provisioning
  profiles belong strictly in gitignored `apps/apple/Config/Local.xcconfig`.

## Verification

- Full Apple gate (macOS tests + iOS/iPadOS compilation): `task ci:apple`
- SwiftPM unit tests only: `swift test --package-path apps/apple/Packages/UnharnessKit`
- iOS/iPadOS build check:
  `xcodebuild build -scheme UnharnessKit -destination 'generic/platform=iOS Simulator'` (from
  `apps/apple/Packages/UnharnessKit`)
