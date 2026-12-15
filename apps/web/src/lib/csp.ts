/**
 * Canonical strict Content-Security-Policy for the Unharness PWA (`docs/security.md` §5).
 *
 * - Blocks inline scripts, eval, and all third-party script, font, image, and telemetry origins.
 * - Allows `blob:` in `img-src` for local SVG artifact previews rendered through `<img>`.
 * - `frame-ancestors` is only valid in HTTP headers, so `STRICT_CSP` (for `<meta>`) omits it
 *   and `STRICT_CSP_HEADER` appends `frame-ancestors 'none'`.
 */
export const STRICT_CSP_DIRECTIVES = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
] as const;

export const STRICT_CSP = STRICT_CSP_DIRECTIVES.join("; ");

export const STRICT_CSP_HEADER = `${STRICT_CSP}; frame-ancestors 'none'`;

/**
 * Vite dev server needs inline module preamble and HMR WebSocket on localhost;
 * third-party origins remain blocked.
 */
export const DEV_CSP_HEADER = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self' ws: wss:",
  "manifest-src 'self'",
  "worker-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

export interface CspValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateStrictCsp(policy: string): CspValidationResult {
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

  const requiredExact: Record<string, string[]> = {
    "default-src": ["'none'"],
    "script-src": ["'self'"],
    "style-src": ["'self'"],
    "font-src": ["'self'"],
    "connect-src": ["'self'"],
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

  for (const [name, values] of directives.entries()) {
    for (const value of values) {
      if (value === "'unsafe-inline'" || value === "'unsafe-eval'") {
        errors.push(`Forbidden CSP token ${value} in ${name}`);
      }
      if (value === "*" || value.startsWith("http:") || value.startsWith("https:")) {
        errors.push(`Third-party or wildcard origin ${value} forbidden in ${name}`);
      }
    }
  }

  return { ok: errors.length === 0, errors };
}
