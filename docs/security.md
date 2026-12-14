# Security Model

Unharness fronts high-trust personal assistants that read calendars, mail, messages, notes, and
supervise coding agents. Security is enforced in code and protocol invariants—never by UI hiding or
prompt instructions alone.

## 1. Threat Model

Primary threats considered in design:

1. **Indirect prompt injection** arriving via emails, messages, web pages, notes, or tool outputs
   attempting to exfiltrate credentials, execute XSS inside the client, or alter approval payloads.
2. **Credential & token leakage** via browser URLs, proxy access logs, third-party scripts/CDNs, or
   compromised push relays.
3. **Approval TOCTOU & replay races** across multiple connected devices (phone + desktop).
4. **Cross-user / household data bleed** when multiple household members run assistants on shared
   server hardware.
5. **Network eavesdropping** on local or remote connections, including harvest-now-decrypt-later
   threats.

## 2. Transport & Post-Quantum Readiness

- **HTTPS / TLS 1.3 mandatory for all non-loopback endpoints.** The client refuses plaintext `http://`
  for any host other than `127.0.0.1`, `[::1]`, or `localhost`.
- **Private network first:** Deploy behind Tailscale Serve / WireGuard private HTTPS rather than
  exposing personal agent endpoints to the public internet.
- **Post-quantum key exchange & primitives:**
    - Use **TLS 1.3 with hybrid post-quantum key exchange (`X25519MLKEM768`)** on reverse proxies and
      modern runtimes where supported; use **`mlkem768x25519-sha256`** KEX on SSH tunnels between
      containerized agents and Mac host MCP bridges.
    - All symmetric primitives, bearer tokens, HMACs, and approval hashes use **>=256-bit** security
      (`SHA-256`, 256-bit CSPRNG tokens, AES-256-GCM / ChaCha20-Poly1305 where symmetric encryption is
      applied).
    - _Documented external constraint:_ Browser Web Push (RFC 8291/8292) currently mandates classical
      P-256 ECDH / ECDSA VAPID keys in browser APIs. Unharness mitigates this explicitly by keeping
      push payloads **content-free doorbells** so no private message text or credentials traverse
      classical-only Web Push relays.

## 3. Authentication & Header-Only SSE

- **Per-device revocable tokens:** Each paired device receives a distinct >=256-bit random bearer
  token (stored on the backend strictly as `SHA-256(token)` and verified via constant-time
  comparison). Losing a phone requires revoking only that device's token.
- **Short-lived pairing exchange:** Optional QR / one-time pairing codes expire in <=90 seconds, are
  single-use, and exchange over HTTPS POST for a device bearer token.
- **No tokens in URLs—ever:** Native browser `EventSource` cannot set custom `Authorization`
  headers, which tempts implementations into `?token=...` query strings (leaking into reverse proxy
  logs, referrer headers, and browser history). Unharness uses **`fetch()`-based `ReadableStream`
  SSE** with `Authorization: Bearer ...` headers (or `HttpOnly; SameSite=Strict; Secure` cookies in
  same-origin deployment).
- **Strict CORS allowlisting:** When cross-origin multi-backend mode is enabled, backends must
  validate exact allowed origins—never `Access-Control-Allow-Origin: *` with credentials.

## 4. Approval Integrity (Anti-TOCTOU)

- Every pending approval carries an immutable server-computed `action_hash`:
  `SHA-256(toolName + canonicalJson(args))`.
- The client displays the exact human-readable preview derived from those bound arguments, including
  any backend-supplied `host_badge` and `warnings` (such as `CROSS-HOST WARNING` or `RESTRICTED`).
- Resolving an approval requires the client to echo `action_hash` back to the backend, which
  verifies the hash, checks expiry, consumes the approval atomically once, and broadcasts
  `approval.resolved` to all connected clients.
- High-risk approvals MUST NOT allow 1-tap resolution directly from a lock-screen notification
  without first opening the app and viewing the bound preview.

## 5. Untrusted Content & Sandboxed Artifact Rendering

Every string returned by an LLM or tool is treated as untrusted input:

- **Markdown sanitization:** Zero raw HTML pass-through (`rehype-raw` forbidden). Only safe URL
  schemes (`https:`, `http:`, `mailto:`) are linkified; `javascript:`, `data:`, and `vbscript:`
  links are stripped.
- **Sandboxed HTML/SVG artifacts:** Interactive HTML or SVG artifacts render strictly inside an
  **opaque-origin sandboxed iframe** (`sandbox="allow-scripts"` WITHOUT `allow-same-origin`, paired
  with a restrictive CSP blocking external network egress `default-src 'none'; style-src
'unsafe-inline'; img-src data: blob:; script-src 'unsafe-inline'` only when user explicitly opts in
  to interactive mode, and completely scriptless `sandbox=""` by default). A malicious artifact can
  never read `IndexedDB`, `localStorage`, cookies, or call `/v1/*` APIs.
- **Strict PWA CSP:** The Unharness web app ships with a strict Content-Security-Policy blocking
  inline scripts and all third-party script/font/image origins. All fonts and assets are bundled
  locally.

## 6. Content-Free Push & Privacy Ownership

- **Zero plaintext in push relays:** Push payloads contain only opaque wake metadata (`kind`,
  `backend_id`, `session_id`, `event_id`, `urgency`, `expires_at`). Actual content is fetched
  directly from the user's backend over private HTTPS once the client or Service Worker wakes.
- **Zero telemetry:** Unharness never phones home, sends crash reports to third parties, or loads
  external analytics/CDNs.
- **Clean local teardown:** Removing a backend immediately purges its bearer token, IndexedDB cached
  messages/artifacts, and push subscription locally and requests server-side revocation.

## 7. Household & Multi-User Isolation

Unharness does **not** attempt software multi-tenancy inside a single agent runtime. Household
segregation is enforced at the **OS / container boundary**:

- Run **one container per household member** with isolated `.state/` volumes, separate API keys,
  distinct bearer tokens, and strictly scoped MCP tool endpoints.
- Each member's Unharness client connects only to their own container URL—guaranteeing neither
  prompt injection nor UI bugs can cross personal or restricted-work boundaries.
