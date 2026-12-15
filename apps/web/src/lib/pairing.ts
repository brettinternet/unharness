import { assertSecureUspUrl, UspTransportError } from "@unharness/protocol";

export interface LocationLike {
  readonly href: string;
  readonly origin: string;
  readonly pathname: string;
  readonly search: string;
  readonly hash: string;
}

export interface HistoryLike {
  replaceState(data: unknown, unused: string, url?: string | URL | null): void;
}

export type ParsedPairingInput =
  | { ok: true; code: string }
  | {
      ok: false;
      code: "empty" | "insecure_transport" | "cross_origin" | "invalid";
      message: string;
    };

/**
 * Extract the pairing code from a URL fragment (`#pair=<code>`).
 * Returns `null` when absent or empty.
 */
export function extractPairingCodeFromHash(hash: string): string | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw.trim() === "") {
    return null;
  }
  const params = new URLSearchParams(raw);
  const code = params.get("pair")?.trim();
  return code && code.length > 0 ? code : null;
}

/**
 * Read `#pair=<code>` from `location.hash` and immediately strip it from browser history
 * via `history.replaceState` so the single-use secret never lingers in the URL bar or history.
 */
export function consumePairingFragment(
  location: LocationLike,
  history: HistoryLike,
): string | null {
  const code = extractPairingCodeFromHash(location.hash);
  if (code === null) {
    return null;
  }

  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(raw);
  params.delete("pair");
  const remaining = params.toString();
  const nextUrl = `${location.pathname}${location.search}${remaining.length > 0 ? `#${remaining}` : ""}`;
  history.replaceState(null, "", nextUrl);
  return code;
}

/**
 * Validate that the home backend origin satisfies USP transport security:
 * HTTPS required for all non-loopback hosts; plaintext HTTP allowed only on
 * `127.0.0.1`, `[::1]`, or `localhost`.
 */
export function checkHomeOriginTransport(
  origin: string,
): { ok: true; url: URL } | { ok: false; message: string } {
  try {
    const url = assertSecureUspUrl(origin);
    return { ok: true, url };
  } catch (err) {
    if (err instanceof UspTransportError) {
      return { ok: false, message: err.message };
    }
    return { ok: false, message: "Invalid backend origin" };
  }
}

/**
 * Parse manual pairing input: accepts either a raw pairing code or a full `#pair=` URL
 * matching the home origin (enforcing non-loopback HTTPS).
 */
export function parsePairingInput(rawInput: string, homeOrigin: string): ParsedPairingInput {
  const trimmed = rawInput.trim();
  if (trimmed.length === 0) {
    return { ok: false, code: "empty", message: "Enter a pairing link or code" };
  }

  if (trimmed.startsWith("#")) {
    const code = extractPairingCodeFromHash(trimmed);
    if (code === null) {
      return { ok: false, code: "invalid", message: "No pairing code found in link" };
    }
    return { ok: true, code };
  }

  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = assertSecureUspUrl(trimmed);
    } catch (err) {
      const message =
        err instanceof UspTransportError
          ? err.message
          : "Plaintext http:// is refused for non-loopback origins";
      return { ok: false, code: "insecure_transport", message };
    }

    if (parsed.origin !== homeOrigin) {
      return {
        ok: false,
        code: "cross_origin",
        message: `Pairing link belongs to ${parsed.origin}, not this home backend`,
      };
    }

    const code = extractPairingCodeFromHash(parsed.hash);
    if (code === null) {
      return { ok: false, code: "invalid", message: "Pairing link is missing #pair=<code>" };
    }
    return { ok: true, code };
  }

  // Raw code pasted directly
  if (/\s/.test(trimmed)) {
    return { ok: false, code: "invalid", message: "Pairing code cannot contain spaces" };
  }
  return { ok: true, code: trimmed };
}

export function detectDeviceName(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
): string {
  const ua = userAgent.toLowerCase();
  if (ua.includes("iphone")) return "iPhone";
  if (ua.includes("ipad")) return "iPad";
  if (ua.includes("android")) return "Android";
  if (ua.includes("macintosh") || ua.includes("mac os")) return "Mac";
  if (ua.includes("linux")) return "Linux";
  if (ua.includes("windows")) return "Windows";
  return "Web Client";
}
