const CSP_LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);

function isLoopbackHostname(hostname: string): boolean {
  return CSP_LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Canonical strict Content-Security-Policy for the Unharness PWA (`docs/security.md` §5).
 *
 * - Blocks inline scripts, eval, and all third-party script, font, image, media, and telemetry origins.
 * - Allows `blob:` in `img-src` for local SVG artifact previews rendered through `<img>`, and
 *   `blob:` in `media-src` for transient local playback of failed voice recordings before retry.
 * - `connect-src` enforcement lives in the HTTP response header served by `createStaticBundleHandler`
 *   (defaulting to `connect-src 'self'`, optionally extended with exact operator-configured
 *   `allowedConnectOrigins`). Because browsers intersect `<meta>` and HTTP CSP headers, the HTML
 *   `<meta>` policy (`STRICT_CSP_META`) enforces all non-connect directives while omitting
 *   `default-src` and `connect-src` so operator-configured secondary backends are never blocked
 *   at build time.
 * - `frame-ancestors` is only valid in HTTP headers, so `STRICT_CSP` omits it and
 *   `STRICT_CSP_HEADER` appends `frame-ancestors 'none'`.
 */
export const STRICT_CSP_DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
] as const;

export const STRICT_CSP_META_DIRECTIVES = [
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "media-src 'self' blob:",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
] as const;

export const STRICT_CSP = STRICT_CSP_DIRECTIVES.join("; ");

export const STRICT_CSP_META = STRICT_CSP_META_DIRECTIVES.join("; ");

export const STRICT_CSP_HEADER = `${STRICT_CSP}; frame-ancestors 'none'`;

export interface CspValidationResult {
  ok: boolean;
  errors: string[];
}

export interface ValidateStrictCspOptions {
  /** Allow exact `https:`/`wss:` (and loopback `http:`/`ws:`) secondary backend origins in `connect-src`. */
  allowConnectOrigins?: boolean;
  /** Validate a `<meta>` CSP policy (which omits `default-src` and `connect-src` so HTTP headers own `connect-src`). */
  meta?: boolean;
}

/**
 * Validate and normalize an operator-configured connect origin for `connect-src`.
 *
 * Accepts exact `https://<host>[:port]` origins or loopback `http://(127.0.0.1|localhost|[::1])[:port]`.
 * Rejects wildcards (`*`), bare schemes (`https:`), paths/query/hash, userinfo, and non-loopback `http:`.
 */
export function normalizeConnectOrigin(candidate: string): string {
  const trimmed = candidate.trim();
  if (trimmed.length === 0 || trimmed.includes("*")) {
    throw new Error(
      `Invalid connect origin "${candidate}": wildcards and empty values are forbidden`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid connect origin "${candidate}": must be an exact origin URL`);
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `Invalid connect origin "${candidate}": unsupported protocol "${parsed.protocol}"`,
    );
  }
  if (parsed.protocol === "http:" && !isLoopbackHostname(parsed.hostname)) {
    throw new Error(
      `Invalid connect origin "${candidate}": plaintext http:// is forbidden for non-loopback hosts`,
    );
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    throw new Error(
      `Invalid connect origin "${candidate}": must be a bare origin without credentials, path, query, or fragment`,
    );
  }
  if (parsed.origin === "null") {
    throw new Error(`Invalid connect origin "${candidate}": opaque origin is forbidden`);
  }
  return parsed.origin;
}

function isValidConnectSourceToken(token: string): boolean {
  if (token.includes("*")) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(token);
  } catch {
    return false;
  }
  if (
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== "" ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    return false;
  }
  if (parsed.host.length === 0) {
    return false;
  }
  if (parsed.protocol === "https:" || parsed.protocol === "wss:") {
    return true;
  }
  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    return isLoopbackHostname(parsed.hostname);
  }
  return false;
}

export interface BuildStrictCspHeaderOptions {
  /**
   * Exact secondary backend origins allowed in `connect-src` alongside `'self'`.
   * Each configured origin appends both its HTTP origin (`https://...` or loopback `http://...`)
   * and its WebSocket counterpart (`wss://...` or loopback `ws://...`).
   */
  allowedConnectOrigins?: readonly string[];
}

/**
 * Build the HTTP `Content-Security-Policy` header for the Unharness PWA.
 *
 * Defaults to `STRICT_CSP_HEADER` (`connect-src 'self'`). When `allowedConnectOrigins` is
 * non-empty, appends each validated origin and its WebSocket scheme (`wss:` / loopback `ws:`)
 * to `connect-src` without ever allowing wildcards (`*`) or bare scheme tokens (`https:`).
 */
export function buildStrictCspHeader(options: BuildStrictCspHeaderOptions = {}): string {
  const configured = options.allowedConnectOrigins;
  if (!configured || configured.length === 0) {
    return STRICT_CSP_HEADER;
  }

  const connectTokens: string[] = ["'self'"];
  const seen = new Set<string>(connectTokens);
  for (const candidate of configured) {
    const origin = normalizeConnectOrigin(candidate);
    const parsed = new URL(origin);
    const wsOrigin = `${parsed.protocol === "https:" ? "wss:" : "ws:"}//${parsed.host}`;
    if (!seen.has(origin)) {
      seen.add(origin);
      connectTokens.push(origin);
    }
    if (!seen.has(wsOrigin)) {
      seen.add(wsOrigin);
      connectTokens.push(wsOrigin);
    }
  }

  const directives = STRICT_CSP_DIRECTIVES.map((directive) =>
    directive.startsWith("connect-src ") ? `connect-src ${connectTokens.join(" ")}` : directive,
  );
  return `${directives.join("; ")}; frame-ancestors 'none'`;
}

export function validateStrictCsp(
  policy: string,
  options: ValidateStrictCspOptions = {},
): CspValidationResult {
  const errors: string[] = [];
  const trimmed = policy.trim();
  if (trimmed.length === 0) {
    return { ok: false, errors: ["CSP is empty"] };
  }

  const directives = new Map<string, string[]>();
  for (const part of trimmed.split(";")) {
    const clean = part.trim();
    if (clean.length === 0) continue;
    const tokens = clean.split(/\s+/);
    const name = tokens[0]?.toLowerCase();
    if (!name) continue;
    directives.set(name, tokens.slice(1));
  }

  const requiredExact: Record<string, string[]> = options.meta
    ? {
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        "img-src": ["'self'", "blob:"],
        "media-src": ["'self'", "blob:"],
        "font-src": ["'self'"],
        "manifest-src": ["'self'"],
        "worker-src": ["'self'"],
        "frame-src": ["'none'"],
        "object-src": ["'none'"],
        "base-uri": ["'none'"],
        "form-action": ["'none'"],
      }
    : {
        "default-src": ["'none'"],
        "script-src": ["'self'"],
        "style-src": ["'self'"],
        "font-src": ["'self'"],
        "object-src": ["'none'"],
        "base-uri": ["'none'"],
        "form-action": ["'none'"],
      };

  for (const [name, expected] of Object.entries(requiredExact)) {
    const actual = directives.get(name);
    if (!actual) {
      errors.push(`Missing required CSP directive: ${name}`);
      continue;
    }
    if (actual.length !== expected.length || actual.some((v, i) => v !== expected[i])) {
      errors.push(`Directive ${name} must be "${expected.join(" ")}", got "${actual.join(" ")}"`);
    }
  }

  if (options.meta) {
    if (directives.has("connect-src")) {
      errors.push("Meta CSP must omit connect-src so HTTP response headers own connect-src");
    }
    if (directives.has("default-src")) {
      errors.push("Meta CSP must omit default-src so it does not implicitly lock connect-src");
    }
  } else {
    const connectValues = directives.get("connect-src");
    if (!connectValues) {
      errors.push("Missing required CSP directive: connect-src");
    } else if (!options.allowConnectOrigins) {
      if (connectValues.length !== 1 || connectValues[0] !== "'self'") {
        errors.push(`Directive connect-src must be "'self'", got "${connectValues.join(" ")}"`);
      }
    } else {
      if (connectValues[0] !== "'self'") {
        errors.push(
          `Directive connect-src must start with "'self'", got "${connectValues.join(" ")}"`,
        );
      }
      for (const value of connectValues.slice(1)) {
        if (!isValidConnectSourceToken(value)) {
          errors.push(`Invalid or wildcard origin ${value} forbidden in connect-src`);
        }
      }
    }
  }

  for (const [name, values] of directives.entries()) {
    for (const value of values) {
      if (value === "'unsafe-inline'" || value === "'unsafe-eval'") {
        errors.push(`Forbidden CSP token ${value} in ${name}`);
      }
      if (name === "connect-src" && options.allowConnectOrigins && value !== "'self'") {
        // Already validated above with isValidConnectSourceToken.
        continue;
      }
      if (
        value === "*" ||
        value.startsWith("http:") ||
        value.startsWith("https:") ||
        value.startsWith("ws:") ||
        value.startsWith("wss:")
      ) {
        errors.push(`Third-party or wildcard origin ${value} forbidden in ${name}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
