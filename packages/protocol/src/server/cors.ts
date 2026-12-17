import { problemResponse } from "./problem";

/** HTTP methods allowed on cross-origin USP requests (`docs/security.md` §3). */
export const CORS_ALLOW_METHODS = "GET, POST, PUT, PATCH, DELETE, OPTIONS";

/** HTTP request headers allowed on cross-origin USP requests (`docs/security.md` §3). */
export const CORS_ALLOW_HEADERS =
  "Authorization, Content-Type, Last-Event-ID, Cache-Control, If-None-Match";

/**
 * Normalize an exact origin candidate (`https://host[:port]` or `http://host[:port]`).
 * Returns `null` for wildcards (`*`), opaque origins, or invalid URLs.
 */
export function normalizeAllowedOrigin(candidate: string | undefined | null): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.includes("*")) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    if (parsed.origin === "null") {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Build a deduplicated set of normalized exact origins for CORS checks.
 * Wildcard (`*`) and malformed entries are silently dropped (fail-closed).
 */
export function createCorsOriginSet(origins: readonly string[] | undefined): Set<string> {
  const set = new Set<string>();
  if (!origins) return set;
  for (const candidate of origins) {
    const normalized = normalizeAllowedOrigin(candidate);
    if (normalized !== null) {
      set.add(normalized);
    }
  }
  return set;
}

function isOriginAllowed(
  origin: string,
  allowedOrigins: ReadonlySet<string> | readonly string[],
): boolean {
  if (allowedOrigins instanceof Set) {
    return allowedOrigins.has(origin);
  }
  return (allowedOrigins as readonly string[]).includes(origin);
}

/**
 * Compute exact-origin CORS response headers for a request whose `Origin` header matches
 * `allowedOrigins`. Never emits `Access-Control-Allow-Origin: *`.
 * Returns `undefined` when the request carries no `Origin` or the origin is not allowlisted.
 */
export function buildCorsHeaders(
  request: Request,
  allowedOrigins: ReadonlySet<string> | readonly string[],
): Record<string, string> | undefined {
  const rawOrigin = request.headers.get("origin");
  const normalized = normalizeAllowedOrigin(rawOrigin);
  if (normalized === null || !isOriginAllowed(normalized, allowedOrigins)) {
    return undefined;
  }
  return {
    "Access-Control-Allow-Origin": normalized,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Methods": CORS_ALLOW_METHODS,
    "Access-Control-Allow-Headers": CORS_ALLOW_HEADERS,
    Vary: "Origin",
  };
}

/**
 * Clone a `Response` with exact-origin CORS headers applied when the request's `Origin`
 * is in `allowedOrigins`; otherwise returns the original response untouched.
 */
export function applyCorsHeaders(
  request: Request,
  response: Response,
  allowedOrigins: ReadonlySet<string> | readonly string[],
): Response {
  const corsHeaders = buildCorsHeaders(request, allowedOrigins);
  if (corsHeaders === undefined) {
    return response;
  }
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * Handle an `OPTIONS` CORS preflight request against an exact-origin allowlist.
 * Returns `204 No Content` with CORS headers for allowlisted origins, or `403 Forbidden`
 * RFC 9457 Problem Details otherwise.
 */
export function handleCorsPreflight(
  request: Request,
  allowedOrigins: ReadonlySet<string> | readonly string[],
): Response {
  const corsHeaders = buildCorsHeaders(request, allowedOrigins);
  if (corsHeaders === undefined) {
    return problemResponse(403, "forbidden", {
      title: "Origin Rejected",
      detail: "Preflight Origin is not in the server's allowlist",
    });
  }
  return new Response(null, { status: 204, headers: corsHeaders });
}
