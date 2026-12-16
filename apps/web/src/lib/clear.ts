/**
 * Client-local `/clear` viewport fold watermark per `(backendId, sessionId)`.
 *
 * Stored under `unharness:<backendId>:clear:<sessionId>` so `purgeBackendStorage`
 * clears it automatically on unpair while keeping server history and LLM context intact.
 */
function clearKey(backendId: string, sessionId: string): string {
  return `unharness:${backendId}:clear:${sessionId}`;
}

export function getClearedThroughSeq(backendId: string, sessionId: string): number {
  try {
    const raw = localStorage.getItem(clearKey(backendId, sessionId));
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function setClearedThroughSeq(backendId: string, sessionId: string, seq: number): void {
  try {
    if (seq > 0) {
      localStorage.setItem(clearKey(backendId, sessionId), String(Math.floor(seq)));
    } else {
      localStorage.removeItem(clearKey(backendId, sessionId));
    }
  } catch {
    // Ignore storage errors (private browsing / quota).
  }
}

export function clearClearedThroughSeq(backendId: string, sessionId: string): void {
  try {
    localStorage.removeItem(clearKey(backendId, sessionId));
  } catch {
    // Ignore storage errors.
  }
}
