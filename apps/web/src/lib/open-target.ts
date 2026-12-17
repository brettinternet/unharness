import type { HistoryLike, LocationLike } from "./pairing";

export interface OpenTarget {
  backendId?: string;
  sessionId: string;
  targetId: string;
}

/**
 * Extract `#open=<session_id>/<target_id>` from a URL hash fragment.
 */
export function extractOpenTargetFromHash(hash: string): OpenTarget | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw.trim() === "") return null;
  const openParam = new URLSearchParams(raw).get("open");
  if (!openParam) return null;
  const slash = openParam.indexOf("/");
  if (slash <= 0 || slash >= openParam.length - 1) return null;
  try {
    const sessionId = decodeURIComponent(openParam.slice(0, slash)).trim();
    const targetId = decodeURIComponent(openParam.slice(slash + 1)).trim();
    return sessionId && targetId ? { sessionId, targetId } : null;
  } catch {
    return null;
  }
}

/**
 * Read `#open=<session_id>/<target_id>` from `location.hash` and strip `open`
 * from browser history via `history.replaceState` (`docs/protocol.md` §9).
 */
export function consumeOpenTargetFragment(
  location: LocationLike,
  history: HistoryLike,
): OpenTarget | null {
  const target = extractOpenTargetFromHash(location.hash);
  if (target === null) return null;

  const raw = location.hash.startsWith("#") ? location.hash.slice(1) : location.hash;
  const params = new URLSearchParams(raw);
  params.delete("open");
  const remaining = params.toString();
  const nextUrl = `${location.pathname}${location.search}${remaining.length > 0 ? `#${remaining}` : ""}`;
  history.replaceState(null, "", nextUrl);
  return target;
}
