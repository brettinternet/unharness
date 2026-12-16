/**
 * Client-local long-paste folding for the composer.
 *
 * Pasting more than `PASTE_FOLD_LINE_THRESHOLD` lines collapses into a readable inline
 * placeholder (`[Pasted text #1 · 240 lines]`) while storing the full raw text per
 * `(backendId, sessionId)` in `localStorage` under `unharness:<backendId>:pastes:<sessionId>`
 * so it survives reloads and is purged automatically on unpair.
 */
export const PASTE_FOLD_LINE_THRESHOLD = 20;
const MAX_PERSISTED_PASTES = 20;
const MAX_PERSISTED_BYTES = 512 * 1024;

export interface FoldedPaste {
  id: number;
  text: string;
  lineCount: number;
  placeholder: string;
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

export function countPasteLines(text: string): number {
  if (text.length === 0) return 0;
  return normalizeLineEndings(text).split("\n").length;
}

export function shouldFoldPaste(text: string): boolean {
  return countPasteLines(text) > PASTE_FOLD_LINE_THRESHOLD;
}

export function formatPastePlaceholder(id: number, lineCount: number): string {
  return `[Pasted text #${id} · ${lineCount} lines]`;
}

export function formatPasteChipLabel(id: number, lineCount: number): string {
  return `Pasted #${id} · ${lineCount} lines`;
}

export function createFoldedPaste(rawText: string, existing: readonly FoldedPaste[]): FoldedPaste {
  const text = normalizeLineEndings(rawText);
  const lineCount = countPasteLines(text);
  const maxId = existing.reduce((max, item) => Math.max(item.id, max), 0);
  const id = maxId + 1;
  return {
    id,
    text,
    lineCount,
    placeholder: formatPastePlaceholder(id, lineCount),
  };
}

/** Return only folded pastes whose placeholder is currently present in `draft`. */
export function getActiveFoldedPastes(
  draft: string,
  pastes: readonly FoldedPaste[],
): FoldedPaste[] {
  if (draft.length === 0 || pastes.length === 0) return [];
  return pastes.filter((paste) => draft.includes(paste.placeholder));
}

/**
 * Find the folded paste placeholder covering `offset` in `draft` (for desktop double-click
 * unfolding). Returns both the paste and its exact `[start, end)` range in `draft`.
 */
export function findFoldedPasteAtOffset(
  draft: string,
  pastes: readonly FoldedPaste[],
  offset: number,
): { paste: FoldedPaste; start: number; end: number } | null {
  if (draft.length === 0 || pastes.length === 0) return null;
  for (const paste of pastes) {
    let searchFrom = 0;
    while (searchFrom < draft.length) {
      const idx = draft.indexOf(paste.placeholder, searchFrom);
      if (idx === -1) break;
      const end = idx + paste.placeholder.length;
      if (offset >= idx && offset <= end) {
        return { paste, start: idx, end };
      }
      searchFrom = end;
    }
  }
  return null;
}

/**
 * Expand all folded paste placeholders in `draft` in a single pass so pasted text
 * containing literal `[Pasted text #...]` strings is never double-expanded.
 */
export function expandFoldedPastes(draft: string, pastes: readonly FoldedPaste[]): string {
  if (draft.length === 0 || pastes.length === 0) return draft;
  const byPlaceholder = new Map<string, string>();
  for (const paste of pastes) {
    byPlaceholder.set(paste.placeholder, paste.text);
  }
  return draft.replace(/\[Pasted text #\d+ · \d+ lines\]/g, (token) => {
    const expanded = byPlaceholder.get(token);
    return expanded !== undefined ? expanded : token;
  });
}

/** Compute the `[start, end)` range to remove a folded paste placeholder cleanly from `draft`. */
export function findPlaceholderRange(
  draft: string,
  placeholder: string,
): { start: number; end: number } | null {
  const start = draft.indexOf(placeholder);
  if (start === -1) return null;
  return { start, end: start + placeholder.length };
}

function pasteStorageKey(backendId: string, sessionId: string): string {
  return `unharness:${backendId}:pastes:${sessionId}`;
}

export function loadPersistedFoldedPastes(
  backendId: string,
  sessionId: string,
  draft?: string,
): FoldedPaste[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(pasteStorageKey(backendId, sessionId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const valid: FoldedPaste[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as FoldedPaste).id === "number" &&
        typeof (item as FoldedPaste).text === "string" &&
        typeof (item as FoldedPaste).lineCount === "number" &&
        typeof (item as FoldedPaste).placeholder === "string"
      ) {
        valid.push(item as FoldedPaste);
      }
    }
    if (typeof draft === "string") {
      return valid.filter((p) => draft.includes(p.placeholder));
    }
    return valid;
  } catch {
    return [];
  }
}

export function savePersistedFoldedPastes(
  backendId: string,
  sessionId: string,
  pastes: readonly FoldedPaste[],
): void {
  try {
    if (typeof localStorage === "undefined") return;
    const key = pasteStorageKey(backendId, sessionId);
    if (pastes.length === 0) {
      localStorage.removeItem(key);
      return;
    }
    // Keep the most recent pastes within bounded storage.
    const bounded: FoldedPaste[] = [];
    let totalChars = 0;
    for (let i = pastes.length - 1; i >= 0 && bounded.length < MAX_PERSISTED_PASTES; i -= 1) {
      const entry = pastes[i];
      if (!entry) continue;
      if (totalChars + entry.text.length > MAX_PERSISTED_BYTES && bounded.length > 0) {
        break;
      }
      bounded.unshift(entry);
      totalChars += entry.text.length;
    }
    localStorage.setItem(key, JSON.stringify(bounded));
  } catch {
    // Ignore quota or private-mode errors.
  }
}

export function clearPersistedFoldedPastes(backendId: string, sessionId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.removeItem(pasteStorageKey(backendId, sessionId));
  } catch {
    // Ignore storage errors.
  }
}
