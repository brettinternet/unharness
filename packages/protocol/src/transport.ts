const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "::1", "localhost"]);

const FORBIDDEN_TOKEN_QUERY_PARAMS = new Set([
  "token",
  "access_token",
  "auth",
  "authorization",
  "bearer",
  "api_key",
  "apikey",
]);

export class UspTransportError extends Error {
  readonly code: "insecure_transport" | "invalid_url" | "credentials_in_url";

  constructor(code: "insecure_transport" | "invalid_url" | "credentials_in_url", message: string) {
    super(message);
    this.name = "UspTransportError";
    this.code = code;
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

/**
 * Validate a USP endpoint URL against the security invariants in `docs/security.md`:
 * - Only `https:` is allowed for non-loopback hosts.
 * - `http:` is permitted solely for `127.0.0.1`, `[::1]`, or `localhost`.
 * - Userinfo (`user:pass@host`) and credential query parameters (`?token=...`, etc.) are rejected.
 */
export function assertSecureUspUrl(input: string | URL): URL {
  let url: URL;
  try {
    url = input instanceof URL ? new URL(input.toString()) : new URL(input);
  } catch {
    throw new UspTransportError("invalid_url", `Invalid USP URL: ${String(input)}`);
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UspTransportError(
      "insecure_transport",
      `Unsupported USP transport protocol "${url.protocol}"; use https:`,
    );
  }

  if (url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    throw new UspTransportError(
      "insecure_transport",
      `Plaintext http:// is forbidden for non-loopback host "${url.hostname}"; use https://`,
    );
  }

  if (url.username !== "" || url.password !== "") {
    throw new UspTransportError(
      "credentials_in_url",
      "Credentials must never appear in USP URLs; use Authorization header or same-origin cookie",
    );
  }

  for (const key of url.searchParams.keys()) {
    if (FORBIDDEN_TOKEN_QUERY_PARAMS.has(key.toLowerCase())) {
      throw new UspTransportError(
        "credentials_in_url",
        `Credential query parameter "${key}" is forbidden in USP URLs`,
      );
    }
  }

  return url;
}
