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

export const PAIR_LOAD_ERROR = "Pairing didn't load. Try again.";

export const SECONDARY_SLOT = "pair-secondary";

/**
 * Keep a link or code that could not be used yet (its chunk did not load, or the backend was out of
 * reach), so neither a retry nor a reload needs the link again. Tab-scoped, dropped once it is used,
 * cancelled or rejected. It is never submitted without the user. A secondary backend's link has its
 * own slot, so it is never offered as a new home credential.
 */
export function keepPairingInput(input: string | null, slot = "pair"): void {
  try {
    if (input === null) sessionStorage.removeItem(`unharness:${slot}`);
    else sessionStorage.setItem(`unharness:${slot}`, input);
  } catch {
    // Restricted storage: the input only lasts until the reload.
  }
}

export function keptPairingInput(slot = "pair"): string | null {
  try {
    return sessionStorage.getItem(`unharness:${slot}`);
  } catch {
    return null;
  }
}
