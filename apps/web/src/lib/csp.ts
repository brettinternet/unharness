export {
  type BuildStrictCspHeaderOptions,
  buildStrictCspHeader,
  type CspValidationResult,
  normalizeConnectOrigin,
  STRICT_CSP,
  STRICT_CSP_DIRECTIVES,
  STRICT_CSP_HEADER,
  STRICT_CSP_META,
  STRICT_CSP_META_DIRECTIVES,
  type ValidateStrictCspOptions,
  validateStrictCsp,
} from "@unharness/protocol/csp";

/**
 * Vite dev server needs inline module preamble and HMR WebSocket on localhost;
 * third-party origins remain blocked.
 */
export const DEV_CSP_HEADER = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob:",
  "media-src 'self' blob:",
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
