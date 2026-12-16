/**
 * Client-local per-session sent-message history for ArrowUp/ArrowDown recall and Ctrl+R search.
 *
 * Stored under `unharness:<backendId>:history:<sessionId>` with bounded count and byte size,
 * and cleared automatically on unpair by `purgeBackendStorage`.
 */
const MAX_HISTORY_ENTRIES = 50;
const MAX_ENTRY_CHARS = 8_000;
const MAX_TOTAL_CHARS = 64_000;

function historyStorageKey(backendId: string, sessionId: string): string {
  return `unharness:${backendId}:history:${sessionId}`;
}

/**
 * Load sent prompts for `(backendId, sessionId)` ordered most-recent-first (index 0 = latest).
 */
export function loadSentHistory(backendId: string, sessionId: string): string[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(historyStorageKey(backendId, sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.length > 0);
  } catch {
    return [];
  }
}

/**
 * Record a sent prompt at the front of the session's bounded history.
 * Deduplicates exact matches by moving the entry to the front.
 */
export function recordSentPrompt(backendId: string, sessionId: string, rawText: string): string[] {
  const trimmed = rawText.trim();
  if (trimmed.length === 0) return loadSentHistory(backendId, sessionId);
  const entry = trimmed.length > MAX_ENTRY_CHARS ? trimmed.slice(0, MAX_ENTRY_CHARS) : trimmed;

  const existing = loadSentHistory(backendId, sessionId).filter((item) => item !== entry);
  const next: string[] = [entry];
  let totalChars = entry.length;

  for (const item of existing) {
    if (next.length >= MAX_HISTORY_ENTRIES) break;
    if (totalChars + item.length > MAX_TOTAL_CHARS) break;
    next.push(item);
    totalChars += item.length;
  }

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(historyStorageKey(backendId, sessionId), JSON.stringify(next));
    }
  } catch {
    // Ignore quota or private-mode errors.
  }

  return next;
}

/** Filter sent history entries (most-recent-first) by case-insensitive substring query. */
export function filterSentHistory(entries: readonly string[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...entries];
  return entries.filter((entry) => entry.toLowerCase().includes(needle));
}

/** True when the caret is on the first visual/logical line of `value` with no selection. */
export function isCaretOnFirstLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  return value.lastIndexOf("\n", Math.max(0, selectionStart - 1)) === -1 || selectionStart === 0;
}

/** True when the caret is on the last logical line of `value` with no selection. */
export function isCaretOnLastLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  return value.indexOf("\n", selectionEnd) === -1;
}
