import { type ProblemDetails, type Scope, ScopeSchema } from "../schemas/common";
import {
  type CredentialKind,
  type DeviceSummary,
  type PairRequest,
  PairRequestSchema,
  type PairResponse,
} from "../schemas/pairing";
import { constantTimeEqual, randomBase64Url, sha256Hex } from "./crypto";
import { problemDetails, problemResponse } from "./problem";

/** Default pairing code lifetime (90 seconds per USP §2.1). */
export const DEFAULT_PAIRING_CODE_TTL_MS = 90_000;

/** Default cookie name for same-origin home backend credentials. */
export const DEFAULT_SESSION_COOKIE_NAME = "usp_session";

/** Default cookie path covering all `/usp/*` routes so path migrations preserve pairing. */
export const DEFAULT_SESSION_COOKIE_PATH = "/usp";

/** Default persistent cookie lifetime (365 days; browsers cap at 400 days per RFC 6265bis). */
export const DEFAULT_SESSION_COOKIE_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

/** Default interactive pairing scopes (`admin` is never granted implicitly). */
export const DEFAULT_PAIRING_SCOPES: readonly Scope[] = ["read", "send", "approve"] as const;

/** All defined USP credential scopes. */
export const ALL_SCOPES: readonly Scope[] = ["read", "send", "approve", "admin"] as const;

/** Default per-device rate limit for `POST /usp/v1/devices/pairing-codes`. */
export const DEFAULT_PAIRING_MINT_RATE_LIMIT = {
  maxRequests: 10,
  windowMs: 60_000,
} as const;

export interface PairingMintRateLimitOptions {
  /** Maximum pairing codes a single admin device can mint per window (default: 10). */
  maxRequests?: number;
  /** Sliding window duration in milliseconds (default: 60_000). */
  windowMs?: number;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Persisted device record. Never contains the plaintext device token. */
export interface DeviceRecord {
  device_id: string;
  device_name: string;
  /** `SHA-256(token)` encoded as 64 lowercase hex characters. */
  token_hash: string;
  scopes: readonly Scope[];
  credential: CredentialKind;
  created_at: string;
  last_seen_at?: string;
  revoked_at: string | null;
}

/** Public/admin-visible device metadata (never includes `token_hash`). */
export type PublicDeviceInfo = Omit<DeviceRecord, "token_hash">;

export interface AuthenticatedDevice extends PublicDeviceInfo {
  readonly scopes: readonly Scope[];
}

export interface DeviceStore {
  save(record: DeviceRecord): void;
  get(deviceId: string): DeviceRecord | null;
  list(includeRevoked?: boolean): DeviceRecord[];
  revoke(deviceId: string, revokedAt: string): boolean;
  touchLastSeen?(deviceId: string, lastSeenAt: string): void;
}

/** Simple in-memory `DeviceStore` implementation (also suitable for tests and ephemeral servers). */
export class InMemoryDeviceStore implements DeviceStore {
  private readonly devices = new Map<string, DeviceRecord>();

  save(record: DeviceRecord): void {
    this.devices.set(record.device_id, {
      ...record,
      scopes: [...record.scopes],
    });
  }

  get(deviceId: string): DeviceRecord | null {
    const found = this.devices.get(deviceId);
    if (found === undefined) {
      return null;
    }
    return { ...found, scopes: [...found.scopes] };
  }

  list(includeRevoked = false): DeviceRecord[] {
    const result: DeviceRecord[] = [];
    for (const record of this.devices.values()) {
      if (!includeRevoked && record.revoked_at !== null) {
        continue;
      }
      result.push({ ...record, scopes: [...record.scopes] });
    }
    return result;
  }

  revoke(deviceId: string, revokedAt: string): boolean {
    const found = this.devices.get(deviceId);
    if (found === undefined || found.revoked_at !== null) {
      return false;
    }
    found.revoked_at = revokedAt;
    return true;
  }

  touchLastSeen(deviceId: string, lastSeenAt: string): void {
    const found = this.devices.get(deviceId);
    if (found !== undefined && found.revoked_at === null) {
      found.last_seen_at = lastSeenAt;
    }
  }
}

export interface MintedPairingCode {
  code: string;
  scopes: readonly Scope[];
  expires_at: string;
  expires_at_ms: number;
  pair_fragment: string;
}

export interface MintPairingCodeOptions {
  scopes?: readonly Scope[];
  ttlMs?: number;
  now?: number;
}

export interface CookieOptions {
  name?: string;
  path?: string;
  /** Defaults to `true` (`Secure` attribute). Set `false` only for explicit loopback HTTP dev. */
  secure?: boolean;
  /**
   * Persistent cookie lifetime in seconds. Defaults to `DEFAULT_SESSION_COOKIE_MAX_AGE_SECONDS`
   * (365 days) so restarts and iOS PWA purges keep devices paired; pass `null` for a session-only
   * cookie.
   */
  maxAgeSeconds?: number | null;
}

export type PairExchangeResult =
  | {
      ok: true;
      device: PublicDeviceInfo;
      /** Plaintext 256-bit token (returned once; never stored by the registry). */
      token: string;
      /** JSON response body for `POST /usp/v1/pair` (`token` omitted when `credential: "cookie"`). */
      response: PairResponse;
      /** `Set-Cookie` header value when `credential === "cookie"`. */
      setCookieHeader?: string;
    }
  | {
      ok: false;
      status: 400 | 401;
      problem: ProblemDetails;
    };

export type OriginCheckResult =
  | { ok: true; origin: string | null }
  | { ok: false; reason: string; problem: ProblemDetails };

export type AuthResult =
  | {
      ok: true;
      device: AuthenticatedDevice;
      authMode: CredentialKind;
    }
  | {
      ok: false;
      status: 401 | 403;
      problem: ProblemDetails;
      response: () => Response;
    };

export interface AuthenticateRequestOptions {
  /** Required scope for this endpoint, or `null`/`undefined` if any valid credential suffices. */
  requiredScope?: Scope | null;
  /** Multiple required scopes (all must be held by the calling credential). */
  requiredScopes?: readonly Scope[];
  /** Exact allowed origins for cookie-authenticated requests (e.g. `["https://agent.example.ts.net"]`). */
  allowedOrigins?: readonly string[];
  /** Session cookie name (default: `"usp_session"`). */
  cookieName?: string;
  now?: number;
}

/** Persisted single-use pairing code record (never contains the plaintext code). */
export interface PairingCodeRecord {
  /** `SHA-256(code)` encoded as 64 lowercase hex characters. */
  code_hash: string;
  scopes: readonly Scope[];
  expires_at_ms: number;
}

/**
 * Pluggable persistence backend for single-use pairing codes (e.g. SQLite shared between
 * an out-of-band CLI `task pair` command and a running daemon).
 */
export interface PairingCodeStore {
  save(record: PairingCodeRecord): void;
  /**
   * Atomically locate and consume the pairing code matching `codeHash` in constant time.
   * Returns the consumed record (even if expired; the registry rejects expired records) or `null`.
   */
  consume(codeHash: string): PairingCodeRecord | null;
  pruneExpired?(nowMs: number): number;
}

/** Simple in-memory `PairingCodeStore` implementation. */
export class InMemoryPairingCodeStore implements PairingCodeStore {
  private readonly codes = new Map<string, PairingCodeRecord>();

  save(record: PairingCodeRecord): void {
    this.codes.set(record.code_hash, {
      code_hash: record.code_hash,
      scopes: [...record.scopes],
      expires_at_ms: record.expires_at_ms,
    });
  }

  consume(codeHash: string): PairingCodeRecord | null {
    let matchedKey: string | null = null;
    let matchedRecord: PairingCodeRecord | null = null;
    for (const [key, entry] of this.codes) {
      if (constantTimeEqual(entry.code_hash, codeHash)) {
        matchedKey = key;
        matchedRecord = entry;
      }
    }
    if (matchedKey !== null) {
      this.codes.delete(matchedKey);
    }
    if (matchedRecord === null) {
      return null;
    }
    return {
      code_hash: matchedRecord.code_hash,
      scopes: [...matchedRecord.scopes],
      expires_at_ms: matchedRecord.expires_at_ms,
    };
  }

  pruneExpired(nowMs: number): number {
    let removed = 0;
    for (const [key, entry] of this.codes) {
      if (nowMs >= entry.expires_at_ms) {
        this.codes.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}

export interface MintPairingCodeForDeviceOptions {
  /**
   * Requested scopes. Must be a non-empty subset of the caller's scopes.
   * When omitted, defaults to the caller's scopes excluding `"admin"`.
   */
  scopes?: readonly Scope[];
  /** Pairing code lifetime in ms (capped at `DEFAULT_PAIRING_CODE_TTL_MS` / 90s). */
  ttlMs?: number;
  /** Optional base URL used to construct `pair_url` (`<baseUrl>/#pair=<code>`). */
  baseUrl?: string | URL;
  now?: number;
}

export type MintPairingCodeForDeviceResult =
  | {
      ok: true;
      minted: MintedPairingCode;
      pair_url?: string;
    }
  | {
      ok: false;
      status: 400 | 403 | 429;
      problem: ProblemDetails;
      retryAfterSeconds?: number;
    };

export interface DeviceRegistryOptions {
  store?: DeviceStore;
  pairingStore?: PairingCodeStore;
  cookie?: CookieOptions;
  defaultPairingTtlMs?: number;
  pairingMintRateLimit?: PairingMintRateLimitOptions;
  /** Invoked whenever `revokeDevice` transitions an active device to revoked. */
  onRevoke?: (deviceId: string) => void;
  now?: () => number;
}

function toPublicDevice(record: DeviceRecord): PublicDeviceInfo {
  const { token_hash: _omitted, ...pub } = record;
  return {
    ...pub,
    scopes: [...pub.scopes],
  };
}

function normalizeOrigin(origin: string, strict = false): string | null {
  const trimmed = origin.trim();
  if (trimmed === "" || trimmed === "*" || trimmed.toLowerCase() === "null") {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    if (strict && parsed.origin !== trimmed) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/** Build a pairing link whose secret stays in the URL fragment (`#pair=<code>`). */
export function formatPairingUrl(baseUrl: string | URL, code: string): string {
  const url = baseUrl instanceof URL ? new URL(baseUrl.toString()) : new URL(baseUrl);
  url.hash = `pair=${code}`;
  return url.toString();
}

/** Parse an HTTP `Cookie` header into a name->value map. */
export function parseCookieHeader(header: string | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (header === null || header.trim() === "") {
    return cookies;
  }
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name.length > 0 && !cookies.has(name)) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

/** Build the `HttpOnly; SameSite=Strict` persistent session `Set-Cookie` header value. */
export function buildSessionCookieHeader(token: string, options: CookieOptions = {}): string {
  const name = options.name ?? DEFAULT_SESSION_COOKIE_NAME;
  const path = options.path ?? DEFAULT_SESSION_COOKIE_PATH;
  const secure = options.secure ?? true;
  const maxAgeSeconds =
    options.maxAgeSeconds === undefined
      ? DEFAULT_SESSION_COOKIE_MAX_AGE_SECONDS
      : options.maxAgeSeconds;
  const parts = [`${name}=${token}`, `Path=${path}`, "HttpOnly", "SameSite=Strict"];
  if (secure) {
    parts.push("Secure");
  }
  if (maxAgeSeconds !== null) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`);
  }
  return parts.join("; ");
}

/**
 * Re-emit a persistent `Set-Cookie` header for an already-authenticated cookie request
 * (rolling `Max-Age` refresh on `GET /usp/v1/info`). Returns `null` when no session cookie is
 * present.
 */
export function buildRefreshCookieHeader(
  request: Request,
  options: CookieOptions = {},
): string | null {
  const name = options.name ?? DEFAULT_SESSION_COOKIE_NAME;
  const token = parseCookieHeader(request.headers.get("cookie")).get(name);
  if (token === undefined || token.length === 0) {
    return null;
  }
  return buildSessionCookieHeader(token, options);
}

/** Build a `Set-Cookie` header that clears the session cookie on `DELETE /devices/current`. */
export function buildClearCookieHeader(options: CookieOptions = {}): string {
  return buildSessionCookieHeader("", { ...options, maxAgeSeconds: 0 });
}

/** Check whether an authenticated device holds the requested scope. */
export function hasScope(device: Pick<AuthenticatedDevice, "scopes">, scope: Scope): boolean {
  return device.scopes.includes(scope);
}

/**
 * Validate `Origin` and `Sec-Fetch-Site` on cookie-authenticated requests per USP §1 and
 * `docs/security.md` §3 (same-site CSRF defense across sibling hosts such as `*.ts.net`).
 *
 * Fails closed when:
 * - `allowedOrigins` contains no valid origins;
 * - `Sec-Fetch-Site` is present and not `"same-origin"`;
 * - `Origin` is present and does not exactly match an allowed origin;
 * - `Origin` is absent on a mutating request (method other than `GET`/`HEAD`/`OPTIONS`).
 */
export function validateCookieOrigin(
  request: Request,
  allowedOrigins: readonly string[],
): OriginCheckResult {
  const normalizedAllowed = new Set<string>();
  for (const candidate of allowedOrigins) {
    const normalized = normalizeOrigin(candidate);
    if (normalized !== null) {
      normalizedAllowed.add(normalized);
    }
  }

  if (normalizedAllowed.size === 0) {
    return {
      ok: false,
      reason: "no_allowed_origins",
      problem: problemDetails(403, "forbidden", {
        title: "Origin Rejected",
        detail: "Cookie-authenticated requests require at least one configured allowed origin",
      }),
    };
  }

  const secFetchSite = request.headers.get("sec-fetch-site");
  if (secFetchSite !== null && secFetchSite.trim().toLowerCase() !== "same-origin") {
    return {
      ok: false,
      reason: "sec_fetch_site_mismatch",
      problem: problemDetails(403, "forbidden", {
        title: "Cross-Origin Request Rejected",
        detail: `Sec-Fetch-Site "${secFetchSite}" is not same-origin`,
      }),
    };
  }

  const originHeader = request.headers.get("origin");
  if (originHeader !== null) {
    const normalizedOrigin = normalizeOrigin(originHeader, true);
    if (normalizedOrigin === null || !normalizedAllowed.has(normalizedOrigin)) {
      return {
        ok: false,
        reason: "origin_mismatch",
        problem: problemDetails(403, "forbidden", {
          title: "Origin Mismatch",
          detail: "Request Origin does not match the backend origin",
        }),
      };
    }
    return { ok: true, origin: normalizedOrigin };
  }

  const method = request.method.toUpperCase();
  if (!SAFE_METHODS.has(method)) {
    return {
      ok: false,
      reason: "missing_origin",
      problem: problemDetails(403, "forbidden", {
        title: "Missing Origin Header",
        detail: "Mutating cookie-authenticated requests must include an Origin header",
      }),
    };
  }

  return { ok: true, origin: null };
}

/**
 * Pairing code minter and device credential registry for USP backends.
 *
 * - Pairing codes are 256-bit random, single-use, scoped, expiring (90s default), and stored hashed.
 * - Device tokens are 256-bit random, stored strictly as `SHA-256(token)`, and verified in
 *   constant time across active devices without early exit.
 * - Admin methods (`listDevices`, `revokeDevice`, `getDevice`) never expose `token_hash`.
 */
export class DeviceRegistry {
  private readonly store: DeviceStore;
  private readonly pairingStore: PairingCodeStore;
  private readonly cookieOptions: CookieOptions;
  private readonly defaultPairingTtlMs: number;
  private readonly mintMaxRequests: number;
  private readonly mintWindowMs: number;
  private readonly mintHistory = new Map<string, number[]>();
  private readonly onRevoke?: (deviceId: string) => void;
  private readonly now: () => number;

  constructor(options: DeviceRegistryOptions = {}) {
    this.store = options.store ?? new InMemoryDeviceStore();
    this.pairingStore = options.pairingStore ?? new InMemoryPairingCodeStore();
    this.cookieOptions = options.cookie ?? {};
    this.defaultPairingTtlMs = options.defaultPairingTtlMs ?? DEFAULT_PAIRING_CODE_TTL_MS;
    this.mintMaxRequests =
      options.pairingMintRateLimit?.maxRequests ?? DEFAULT_PAIRING_MINT_RATE_LIMIT.maxRequests;
    this.mintWindowMs =
      options.pairingMintRateLimit?.windowMs ?? DEFAULT_PAIRING_MINT_RATE_LIMIT.windowMs;
    this.onRevoke = options.onRevoke;
    this.now = options.now ?? Date.now;
  }

  /** Mint a single-use, expiring 256-bit pairing code carrying the given scopes. */
  async mintPairingCode(options: MintPairingCodeOptions = {}): Promise<MintedPairingCode> {
    const rawScopes = options.scopes ?? DEFAULT_PAIRING_SCOPES;
    if (rawScopes.length === 0) {
      throw new TypeError("Pairing code must carry at least one scope");
    }
    const uniqueScopes: Scope[] = [];
    for (const scope of rawScopes) {
      const parsed = ScopeSchema.safeParse(scope);
      if (!parsed.success) {
        throw new TypeError(`Invalid USP scope: ${String(scope)}`);
      }
      if (!uniqueScopes.includes(parsed.data)) {
        uniqueScopes.push(parsed.data);
      }
    }

    const ttlMs = options.ttlMs ?? this.defaultPairingTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new RangeError(`ttlMs must be > 0, got ${String(ttlMs)}`);
    }

    const nowMs = options.now ?? this.now();
    this.pruneExpiredCodes(nowMs);

    const code = randomBase64Url(32);
    const codeHash = await sha256Hex(code);
    const expiresAtMs = nowMs + ttlMs;

    this.pairingStore.save({
      code_hash: codeHash,
      scopes: uniqueScopes,
      expires_at_ms: expiresAtMs,
    });

    return {
      code,
      scopes: uniqueScopes,
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_at_ms: expiresAtMs,
      pair_fragment: `#pair=${code}`,
    };
  }

  /** Consume a pairing code in constant time and issue a scoped device credential. */
  async exchangePairingCode(
    input: PairRequest | unknown,
    options: { now?: number } = {},
  ): Promise<PairExchangeResult> {
    const parsed = PairRequestSchema.safeParse(input);
    if (!parsed.success) {
      return {
        ok: false,
        status: 400,
        problem: problemDetails(400, "invalid_request", {
          title: "Invalid Pairing Request",
          detail: "Request must include code, device_name, and credential ('cookie' or 'bearer')",
        }),
      };
    }

    const req = parsed.data;
    const candidateHash = await sha256Hex(req.code);
    const nowMs = options.now ?? this.now();

    const matchedCode = this.pairingStore.consume(candidateHash);

    if (matchedCode === null || nowMs >= matchedCode.expires_at_ms) {
      return {
        ok: false,
        status: 401,
        problem: problemDetails(401, "pairing_invalid", {
          title: "Invalid or Expired Pairing Code",
          detail: "The pairing code is unknown, expired, or has already been used",
        }),
      };
    }

    const token = randomBase64Url(32);
    const tokenHash = await sha256Hex(token);
    const deviceId = `dev_${randomBase64Url(12)}`;
    const createdAt = new Date(nowMs).toISOString();

    const record: DeviceRecord = {
      device_id: deviceId,
      device_name: req.device_name,
      token_hash: tokenHash,
      scopes: [...matchedCode.scopes],
      credential: req.credential,
      created_at: createdAt,
      revoked_at: null,
    };
    this.store.save(record);

    const pub = toPublicDevice(record);
    if (req.credential === "cookie") {
      return {
        ok: true,
        device: pub,
        token,
        response: {
          device_id: deviceId,
          scopes: [...matchedCode.scopes],
        },
        setCookieHeader: buildSessionCookieHeader(token, this.cookieOptions),
      };
    }

    return {
      ok: true,
      device: pub,
      token,
      response: {
        device_id: deviceId,
        token,
        scopes: [...matchedCode.scopes],
      },
    };
  }

  /**
   * Verify a plaintext device token against stored `SHA-256(token)` hashes in constant time.
   * Scans all active devices without early exit so lookup timing does not leak device presence.
   */
  async authenticateToken(
    token: string,
    options: { now?: number } = {},
  ): Promise<AuthenticatedDevice | null> {
    if (token.length === 0) {
      return null;
    }
    const candidateHash = await sha256Hex(token);
    const activeDevices = this.store.list(false);

    let matched: DeviceRecord | null = null;
    for (const record of activeDevices) {
      if (constantTimeEqual(record.token_hash, candidateHash)) {
        matched = record;
      }
    }

    if (matched === null) {
      return null;
    }

    const seenAt = new Date(options.now ?? this.now()).toISOString();
    this.store.touchLastSeen?.(matched.device_id, seenAt);
    return toPublicDevice({ ...matched, last_seen_at: seenAt });
  }

  /**
   * Authenticate an HTTP `Request` via `Authorization: Bearer` header or same-origin `HttpOnly`
   * cookie (never URL query strings), enforce cookie `Origin`/`Sec-Fetch-Site` CSRF checks,
   * and enforce the endpoint's required scope with `403 forbidden`.
   */
  async authenticateRequest(
    request: Request,
    options: AuthenticateRequestOptions = {},
  ): Promise<AuthResult> {
    const authHeader = request.headers.get("authorization");
    let token: string | null = null;
    let authMode: CredentialKind | null = null;

    if (authHeader !== null) {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (match?.[1] !== undefined) {
        token = match[1];
        authMode = "bearer";
      } else {
        const problem = problemDetails(401, "unauthorized", {
          detail: "Malformed Authorization header",
        });
        return {
          ok: false,
          status: 401,
          problem,
          response: () => problemResponse(401, "unauthorized", { detail: problem.detail }),
        };
      }
    } else {
      const cookieName =
        options.cookieName ?? this.cookieOptions.name ?? DEFAULT_SESSION_COOKIE_NAME;
      const cookies = parseCookieHeader(request.headers.get("cookie"));
      const cookieToken = cookies.get(cookieName);
      if (cookieToken !== undefined && cookieToken.length > 0) {
        token = cookieToken;
        authMode = "cookie";
      }
    }

    if (token === null || authMode === null) {
      const problem = problemDetails(401, "unauthorized", {
        detail: "Missing device credential",
      });
      return {
        ok: false,
        status: 401,
        problem,
        response: () => problemResponse(401, "unauthorized", { detail: problem.detail }),
      };
    }

    if (authMode === "cookie") {
      const originCheck = validateCookieOrigin(request, options.allowedOrigins ?? []);
      if (!originCheck.ok) {
        return {
          ok: false,
          status: 403,
          problem: originCheck.problem,
          response: () =>
            problemResponse(403, "forbidden", {
              title: originCheck.problem.title,
              detail: originCheck.problem.detail,
            }),
        };
      }
    }

    const device = await this.authenticateToken(token, { now: options.now });
    if (device === null) {
      const problem = problemDetails(401, "unauthorized", {
        detail: "Invalid or revoked device credential",
      });
      return {
        ok: false,
        status: 401,
        problem,
        response: () => problemResponse(401, "unauthorized", { detail: problem.detail }),
      };
    }

    const requiredScopes: Scope[] = [];
    if (options.requiredScope !== undefined && options.requiredScope !== null) {
      requiredScopes.push(options.requiredScope);
    }
    if (options.requiredScopes !== undefined) {
      for (const scope of options.requiredScopes) {
        if (!requiredScopes.includes(scope)) {
          requiredScopes.push(scope);
        }
      }
    }
    for (const scope of requiredScopes) {
      if (!hasScope(device, scope)) {
        const problem = problemDetails(403, "forbidden", {
          title: "Insufficient Scope",
          detail: `Credential is missing required scope "${scope}"`,
        });
        return {
          ok: false,
          status: 403,
          problem,
          response: () =>
            problemResponse(403, "forbidden", {
              title: problem.title,
              detail: problem.detail,
            }),
        };
      }
    }

    return { ok: true, device, authMode };
  }

  /**
   * Mint a pairing code on behalf of an authenticated `admin` device (`POST /devices/pairing-codes`).
   *
   * Enforces:
   * - Caller holds `admin` scope (`403 forbidden` otherwise).
   * - Per-device sliding-window rate limit (`429 rate_limited` with `retryAfterSeconds`).
   * - Requested scopes never exceed the caller's scopes (`403 forbidden` on escalation).
   * - `admin` is never granted implicitly when `options.scopes` is omitted.
   * - TTL never exceeds `DEFAULT_PAIRING_CODE_TTL_MS` (90 seconds).
   */
  async mintPairingCodeForDevice(
    caller: Pick<AuthenticatedDevice, "device_id" | "scopes">,
    options: MintPairingCodeForDeviceOptions = {},
  ): Promise<MintPairingCodeForDeviceResult> {
    if (!hasScope(caller, "admin")) {
      return {
        ok: false,
        status: 403,
        problem: problemDetails(403, "forbidden", {
          title: "Insufficient Scope",
          detail: 'Credential is missing required scope "admin"',
        }),
      };
    }

    const nowMs = options.now ?? this.now();
    const cutoff = nowMs - this.mintWindowMs;
    const recent = (this.mintHistory.get(caller.device_id) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= this.mintMaxRequests) {
      this.mintHistory.set(caller.device_id, recent);
      const oldest = recent[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.mintWindowMs - nowMs) / 1000));
      return {
        ok: false,
        status: 429,
        retryAfterSeconds,
        problem: problemDetails(429, "rate_limited", {
          title: "Too Many Pairing Codes",
          detail: `Pairing code minting rate limit exceeded; try again in ${retryAfterSeconds}s`,
        }),
      };
    }

    let resolvedScopes: Scope[];
    if (options.scopes === undefined) {
      resolvedScopes = caller.scopes.filter((s) => s !== "admin");
      if (resolvedScopes.length === 0) {
        return {
          ok: false,
          status: 400,
          problem: problemDetails(400, "invalid_request", {
            title: "Explicit Scopes Required",
            detail:
              "Caller holds no non-admin scopes; pass scopes explicitly to mint a pairing code",
          }),
        };
      }
    } else {
      if (options.scopes.length === 0) {
        return {
          ok: false,
          status: 400,
          problem: problemDetails(400, "invalid_request", {
            title: "Invalid Scopes",
            detail: "scopes must contain at least one valid USP scope",
          }),
        };
      }
      resolvedScopes = [];
      for (const scope of options.scopes) {
        const parsed = ScopeSchema.safeParse(scope);
        if (!parsed.success) {
          return {
            ok: false,
            status: 400,
            problem: problemDetails(400, "invalid_request", {
              title: "Invalid Scopes",
              detail: `Unknown USP scope "${String(scope)}"`,
            }),
          };
        }
        if (!hasScope(caller, parsed.data)) {
          return {
            ok: false,
            status: 403,
            problem: problemDetails(403, "forbidden", {
              title: "Scope Escalation Forbidden",
              detail: `Requested scope "${parsed.data}" exceeds caller's scopes`,
            }),
          };
        }
        if (!resolvedScopes.includes(parsed.data)) {
          resolvedScopes.push(parsed.data);
        }
      }
    }

    const ttlMs =
      options.ttlMs !== undefined
        ? Math.min(options.ttlMs, DEFAULT_PAIRING_CODE_TTL_MS)
        : Math.min(this.defaultPairingTtlMs, DEFAULT_PAIRING_CODE_TTL_MS);

    recent.push(nowMs);
    this.mintHistory.set(caller.device_id, recent);

    const minted = await this.mintPairingCode({
      scopes: resolvedScopes,
      ttlMs,
      now: nowMs,
    });

    return {
      ok: true,
      minted,
      ...(options.baseUrl !== undefined
        ? { pair_url: formatPairingUrl(options.baseUrl, minted.code) }
        : {}),
    };
  }

  /** Admin helper: list paired devices (omits `token_hash`). */
  listDevices(options: { includeRevoked?: boolean } = {}): PublicDeviceInfo[] {
    return this.store.list(options.includeRevoked ?? false).map(toPublicDevice);
  }

  /**
   * Protocol helper for `GET /usp/v1/devices`: list active paired devices with `current` marker
   * and zero token material.
   */
  listDeviceSummaries(callerDeviceId: string): DeviceSummary[] {
    return this.store.list(false).map((record) => {
      const summary: DeviceSummary = {
        device_id: record.device_id,
        device_name: record.device_name,
        scopes: [...record.scopes],
        credential: record.credential,
        created_at: record.created_at,
        current: record.device_id === callerDeviceId,
      };
      if (record.last_seen_at !== undefined) {
        summary.last_seen_at = record.last_seen_at;
      }
      return summary;
    });
  }

  /** Admin helper: inspect one paired device by ID (omits `token_hash`). */
  getDevice(deviceId: string): PublicDeviceInfo | null {
    const record = this.store.get(deviceId);
    return record === null ? null : toPublicDevice(record);
  }

  /** Admin & `DELETE /devices/current` helper: revoke a device credential by ID. */
  revokeDevice(deviceId: string, options: { now?: number } = {}): boolean {
    const revokedAt = new Date(options.now ?? this.now()).toISOString();
    const revoked = this.store.revoke(deviceId, revokedAt);
    if (revoked) {
      this.onRevoke?.(deviceId);
    }
    return revoked;
  }

  /** Prune expired unused pairing codes. */
  pruneExpiredCodes(nowMs = this.now()): number {
    return this.pairingStore.pruneExpired?.(nowMs) ?? 0;
  }
}
