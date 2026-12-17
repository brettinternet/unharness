import {
  assertSecureUspUrl,
  type PairResponse,
  PairResponseSchema,
  UspTransportError,
} from "@unharness/protocol";
import {
  buildHomeEndpoint,
  type FetchLike,
  parseRetryAfterSeconds,
  readProblem,
  UspApiError,
} from "./api";
import { extractPairingCodeFromHash } from "./pairing-boot";

export {
  checkHomeOriginTransport,
  consumePairingFragment,
  extractPairingCodeFromHash,
  type HistoryLike,
  type LocationLike,
} from "./pairing-boot";

export type ParsedPairingInput =
  | { ok: true; code: string }
  | {
      ok: false;
      code: "empty" | "insecure_transport" | "cross_origin" | "invalid";
      message: string;
    };

export async function pairHomeBackend(
  origin: string,
  input: { code: string; deviceName: string },
  fetchFn: FetchLike = fetch,
): Promise<PairResponse> {
  const url = buildHomeEndpoint(origin, "/pair");
  const response = await fetchFn(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      code: input.code,
      device_name: input.deviceName,
      credential: "cookie",
    }),
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get("retry-after"));
    if (response.status === 429) {
      const fallbackMessage =
        retryAfterSeconds !== undefined
          ? `Too many pairing attempts; try again in ${retryAfterSeconds}s`
          : "Too many pairing attempts; wait a moment and try again";
      throw new UspApiError(
        response.status,
        problem?.code ?? "rate_limited",
        problem?.detail ?? problem?.title ?? fallbackMessage,
        problem,
        retryAfterSeconds,
      );
    }
    throw new UspApiError(
      response.status,
      problem?.code ?? "pairing_invalid",
      problem?.detail ?? problem?.title ?? "Pairing link expired or invalid",
      problem,
      retryAfterSeconds,
    );
  }

  const json: unknown = await response.json();
  const parsed = PairResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /usp/v1/pair payload from backend");
  }
  return parsed.data;
}

export async function unpairHomeBackend(
  origin: string,
  fetchFn: FetchLike = fetch,
): Promise<"revoked" | "already_unauthenticated"> {
  const url = buildHomeEndpoint(origin, "/devices/current");
  const response = await fetchFn(url, {
    method: "DELETE",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });

  if (response.status === 401) {
    return "already_unauthenticated";
  }

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "revoke_failed",
      problem?.detail ?? problem?.title ?? `Unpair failed (HTTP ${response.status})`,
      problem,
    );
  }

  return "revoked";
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
