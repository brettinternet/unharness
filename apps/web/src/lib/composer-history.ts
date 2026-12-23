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

const MIRROR_STYLE_PROPS = [
  "direction",
  "fontFamily",
  "fontSize",
  "fontStretch",
  "fontStyle",
  "fontVariant",
  "fontWeight",
  "letterSpacing",
  "lineHeight",
  "overflowWrap",
  "paddingBottom",
  "paddingLeft",
  "paddingRight",
  "paddingTop",
  "tabSize",
  "textAlign",
  "textIndent",
  "textTransform",
  "wordBreak",
  "wordSpacing",
] as const;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function getCharRectAt(range: Range, textNode: Text, index: number): DOMRect | null {
  const text = textNode.data;
  if (index < 0 || index >= text.length) return null;
  let start = index;
  if (
    start > 0 &&
    isLowSurrogate(text.charCodeAt(start)) &&
    isHighSurrogate(text.charCodeAt(start - 1))
  ) {
    start -= 1;
  }
  let end = start + 1;
  if (
    end < text.length &&
    isHighSurrogate(text.charCodeAt(start)) &&
    isLowSurrogate(text.charCodeAt(end))
  ) {
    end += 1;
  }
  range.setStart(textNode, start);
  range.setEnd(textNode, end);
  for (const rect of range.getClientRects()) {
    if (rect.height > 0) return rect;
  }
  const bounding = range.getBoundingClientRect();
  return bounding.height > 0 ? bounding : null;
}

function getNearestCharRect(range: Range, textNode: Text, index: number): DOMRect | null {
  for (let i = index; i >= 0; i -= 1) {
    const rect = getCharRectAt(range, textNode, i);
    if (rect) return rect;
  }
  for (let i = index + 1; i < textNode.data.length; i += 1) {
    const rect = getCharRectAt(range, textNode, i);
    if (rect) return rect;
  }
  return null;
}

function measureParagraphLines(
  textarea: HTMLTextAreaElement,
  paragraph: string,
  caretOffset: number,
  edge: "first" | "last",
): boolean | null {
  if (
    paragraph.length === 0 ||
    typeof document === "undefined" ||
    !document.body ||
    typeof getComputedStyle !== "function" ||
    textarea.clientWidth <= 0 ||
    textarea.wrap === "off"
  ) {
    return null;
  }

  const computed = getComputedStyle(textarea);
  if (computed.whiteSpace === "pre" || computed.whiteSpace === "nowrap") {
    return null;
  }

  const mirror = document.createElement("div");
  mirror.setAttribute("aria-hidden", "true");
  mirror.style.position = "fixed";
  mirror.style.top = "-9999px";
  mirror.style.left = "-9999px";
  mirror.style.visibility = "hidden";
  mirror.style.pointerEvents = "none";
  mirror.style.overflow = "hidden";
  mirror.style.boxSizing = "border-box";
  mirror.style.border = "0";
  mirror.style.margin = "0";
  mirror.style.whiteSpace = "pre-wrap";
  mirror.style.width = `${textarea.clientWidth}px`;

  for (const prop of MIRROR_STYLE_PROPS) {
    mirror.style[prop] = computed[prop];
  }

  const textNode = document.createTextNode(paragraph);
  mirror.appendChild(textNode);
  document.body.appendChild(mirror);

  try {
    const range = document.createRange();
    const edgeIndex = edge === "first" ? 0 : paragraph.length - 1;
    const edgeRect = getNearestCharRect(range, textNode, edgeIndex);
    const caretIndex = Math.min(caretOffset, paragraph.length - 1);
    const caretRect = getNearestCharRect(range, textNode, caretIndex);
    if (!edgeRect || !caretRect) return null;

    const parsedLineHeight = Number.parseFloat(computed.lineHeight);
    const lineHeight =
      Number.isFinite(parsedLineHeight) && parsedLineHeight > 0
        ? parsedLineHeight
        : edgeRect.height;
    const tolerance = Math.max(2, lineHeight * 0.5);
    return Math.abs(caretRect.top - edgeRect.top) <= tolerance;
  } finally {
    mirror.remove();
  }
}

/** True when the caret is on the first visual/logical line of `value` with no selection. */
export function isCaretOnFirstLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  textarea?: HTMLTextAreaElement | null,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  if (selectionStart === 0) return true;
  if (value.lastIndexOf("\n", selectionStart - 1) !== -1) return false;
  if (!textarea) return true;

  const firstBreak = value.indexOf("\n");
  const paragraph = firstBreak === -1 ? value : value.slice(0, firstBreak);
  return measureParagraphLines(textarea, paragraph, selectionStart, "first") ?? true;
}

/** True when the caret is on the last visual/logical line of `value` with no selection. */
export function isCaretOnLastLine(
  value: string,
  selectionStart: number,
  selectionEnd: number,
  textarea?: HTMLTextAreaElement | null,
): boolean {
  if (selectionStart !== selectionEnd) return false;
  if (selectionEnd === value.length) return true;
  if (value.indexOf("\n", selectionEnd) !== -1) return false;
  if (!textarea) return true;

  const lastBreak = value.lastIndexOf("\n");
  const paragraphStart = lastBreak === -1 ? 0 : lastBreak + 1;
  const paragraph = value.slice(paragraphStart);
  return measureParagraphLines(textarea, paragraph, selectionEnd - paragraphStart, "last") ?? true;
}
