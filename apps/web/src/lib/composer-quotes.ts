/**
 * Parser and range helpers for layered Markdown quote blocks inside the composer `<textarea>`.
 *
 * Contiguous lines beginning with `>` (standard Markdown blockquotes inserted by the
 * selection Quote pill or message Quote button) are detected directly from the plain draft
 * string so native `<textarea>` undo, IME, and voice dictation stay completely intact.
 */
export interface DraftQuoteBlock {
  /** Zero-based index among quote blocks in the draft. */
  index: number;
  /** Character offset in `draft` of the first `>`. */
  start: number;
  /** Character offset in `draft` immediately after the last character of the last quoted line. */
  end: number;
  /** Exact raw substring `draft.slice(start, end)`. */
  text: string;
}

export type DraftSegment =
  | { kind: "text"; key: string; text: string }
  | { kind: "quote"; key: string; block: DraftQuoteBlock };

function isQuoteLine(line: string): boolean {
  return line === ">" || line.startsWith("> ");
}

/** Parse all contiguous Markdown quote blocks from `draft`. */
export function parseDraftQuoteBlocks(draft: string): DraftQuoteBlock[] {
  if (draft.length === 0 || !draft.includes(">")) return [];

  const blocks: DraftQuoteBlock[] = [];
  const lines = draft.split("\n");
  let offset = 0;
  let quoteStart: number | null = null;
  let quoteEnd = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const lineStart = offset;
    const lineEnd = lineStart + line.length;

    if (isQuoteLine(line)) {
      if (quoteStart === null) {
        quoteStart = lineStart;
      }
      quoteEnd = lineEnd;
    } else if (quoteStart !== null) {
      blocks.push({
        index: blocks.length,
        start: quoteStart,
        end: quoteEnd,
        text: draft.slice(quoteStart, quoteEnd),
      });
      quoteStart = null;
    }

    offset = lineEnd + 1; // +1 for the `\n`
  }

  if (quoteStart !== null) {
    blocks.push({
      index: blocks.length,
      start: quoteStart,
      end: quoteEnd,
      text: draft.slice(quoteStart, quoteEnd),
    });
  }

  return blocks;
}

/**
 * Split `draft` into line-aligned plain text and quote block segments for the backdrop mirror.
 * Every segment represents one or more complete lines so line wrapping matches `<textarea>`.
 */
export function parseDraftSegments(draft: string): {
  segments: DraftSegment[];
  quotes: DraftQuoteBlock[];
} {
  const quotes = parseDraftQuoteBlocks(draft);
  if (quotes.length === 0) {
    return {
      segments: draft.length > 0 ? [{ kind: "text", key: "t-0", text: draft }] : [],
      quotes,
    };
  }

  const segments: DraftSegment[] = [];
  let cursor = 0;

  for (const block of quotes) {
    if (block.start > cursor) {
      // Exclude the single `\n` immediately before the quote block because block `<div>`s
      // already break onto a new line.
      const sliceEnd = draft[block.start - 1] === "\n" ? block.start - 1 : block.start;
      if (sliceEnd >= cursor) {
        segments.push({
          kind: "text",
          key: `t-${cursor}`,
          text: draft.slice(cursor, sliceEnd),
        });
      }
    }

    segments.push({
      kind: "quote",
      key: `q-${block.index}-${block.start}`,
      block,
    });

    // Skip the single `\n` immediately following the quote block (block boundary).
    cursor = draft[block.end] === "\n" ? block.end + 1 : block.end;
  }

  if (cursor <= draft.length) {
    const trailing = draft.slice(cursor);
    if (trailing.length > 0 || draft.endsWith("\n")) {
      segments.push({
        kind: "text",
        key: `t-${cursor}`,
        text: trailing,
      });
    }
  }

  return { segments, quotes };
}

/**
 * Return the quote block directly above the caret when Backspace should arm/remove it:
 * - Caret is collapsed (`selectionStart === selectionEnd`)
 * - Caret is at column 0 immediately below the quote (`quote.end + 1`, after `\n`)
 *   OR after the standard blank separator line (`quote.end + 2`, after `\n\n`).
 */
export function findQuoteDirectlyAboveCaret(
  draft: string,
  selectionStart: number,
  selectionEnd: number,
): DraftQuoteBlock | null {
  if (selectionStart !== selectionEnd) return null;
  const quotes = parseDraftQuoteBlocks(draft);
  for (const quote of quotes) {
    if (selectionStart === quote.end + 1 && draft[quote.end] === "\n") {
      return quote;
    }
    if (selectionStart === quote.end + 2 && draft.slice(quote.end, quote.end + 2) === "\n\n") {
      return quote;
    }
  }
  return null;
}

/**
 * Compute the `[start, end)` range to delete a quote block cleanly without leaving
 * orphan blank lines or collapsing adjacent quote separators.
 */
export function getQuoteRemovalRange(
  draft: string,
  quote: DraftQuoteBlock,
): { start: number; end: number } {
  // Count up to two trailing newlines directly after the quote block.
  let afterEnd = quote.end;
  if (draft.slice(quote.end, quote.end + 2) === "\n\n") {
    afterEnd = quote.end + 2;
  } else if (draft[quote.end] === "\n") {
    afterEnd = quote.end + 1;
  }

  const hasContentAfter = draft.slice(afterEnd).length > 0;
  if (hasContentAfter) {
    return { start: quote.start, end: afterEnd };
  }

  // Nothing after this quote block.
  if (quote.start === 0) {
    return { start: 0, end: draft.length };
  }

  // Check if preceded by another quote block separated by `\n\n`: preserve the preceding
  // quote's `\n\n` so the caret remains directly below it.
  const before = draft.slice(0, quote.start);
  const trimmedBefore = before.replace(/\n+$/, "");
  const prevLine = trimmedBefore.slice(trimmedBefore.lastIndexOf("\n") + 1);
  if (isQuoteLine(prevLine)) {
    return { start: quote.start, end: draft.length };
  }

  // Preceded by plain text: also trim the separator newlines before this trailing quote.
  return { start: trimmedBefore.length, end: draft.length };
}
