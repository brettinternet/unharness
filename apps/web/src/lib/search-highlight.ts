export const SEARCH_HIGHLIGHT_NAME = "unharness-search-match";
export const SEARCH_ACTIVE_HIGHLIGHT_NAME = "unharness-search-active";

const MAX_HIGHLIGHT_RANGES = 500;

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): void;
}

function getHighlightRegistry(): HighlightRegistryLike | null {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) {
    return null;
  }
  const registry = (CSS as unknown as { highlights?: HighlightRegistryLike }).highlights;
  return registry && typeof registry.set === "function" && typeof registry.delete === "function"
    ? registry
    : null;
}

function shouldSkipTextNode(node: Text): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (
    parent.closest(
      '[data-testid="message-actions"], [data-testid="message-overflow-menu"], [data-testid="user-message-actions"], [data-testid="system-message-actions"], [data-testid="copy-code-button"], [data-testid="day-divider"], [data-testid="unread-divider"], [data-testid="selection-quote-button"], [data-testid="show-earlier-messages"]',
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Collect DOM `Range` objects for every case-insensitive match of `query` inside visible
 * thread rows (`[data-row-key]`) without mutating any DOM nodes.
 */
export function collectSearchMatchRanges(
  container: HTMLElement,
  rawQuery: string,
  activeRowKey: string | null,
): { allRanges: Range[]; activeRanges: Range[] } {
  const needle = rawQuery.trim().toLowerCase();
  if (needle.length === 0) {
    return { allRanges: [], activeRanges: [] };
  }

  const allRanges: Range[] = [];
  const activeRanges: Range[] = [];
  const doc = container.ownerDocument;
  const rows = container.querySelectorAll<HTMLElement>("[data-row-key]");

  for (const row of rows) {
    if (allRanges.length >= MAX_HIGHLIGHT_RANGES) break;
    const isActiveRow = activeRowKey !== null && row.dataset.rowKey === activeRowKey;
    const walker = doc.createTreeWalker(row, NodeFilter.SHOW_TEXT);

    let current = walker.nextNode();
    while (current !== null) {
      if (allRanges.length >= MAX_HIGHLIGHT_RANGES) break;
      const textNode = current as Text;
      const value = textNode.nodeValue;
      if (value && value.length > 0 && !shouldSkipTextNode(textNode)) {
        const lower = value.toLowerCase();
        let idx = lower.indexOf(needle, 0);
        while (idx !== -1 && allRanges.length < MAX_HIGHLIGHT_RANGES) {
          const range = doc.createRange();
          range.setStart(textNode, idx);
          range.setEnd(textNode, idx + needle.length);
          allRanges.push(range);
          if (isActiveRow) {
            activeRanges.push(range);
          }
          idx = lower.indexOf(needle, idx + needle.length);
        }
      }
      current = walker.nextNode();
    }
  }

  return { allRanges, activeRanges };
}

/** Clear all in-thread search CSS Custom Highlights. */
export function clearSearchHighlights(): void {
  const registry = getHighlightRegistry();
  if (!registry) return;
  registry.delete(SEARCH_HIGHLIGHT_NAME);
  registry.delete(SEARCH_ACTIVE_HIGHLIGHT_NAME);
}

/**
 * Highlight matched substrings across visible thread rows via the CSS Custom Highlight API.
 * Never mutates memoized Markdown DOM or alters scroll layout.
 */
export function applySearchHighlights(
  container: HTMLElement | null,
  query: string,
  activeRowKey: string | null,
): { supported: boolean; matchCount: number; activeCount: number } {
  const registry = getHighlightRegistry();
  const HighlightCtor = (
    globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
  ).Highlight;

  if (!registry || typeof HighlightCtor !== "function") {
    return { supported: false, matchCount: 0, activeCount: 0 };
  }

  if (!container || query.trim().length === 0) {
    registry.delete(SEARCH_HIGHLIGHT_NAME);
    registry.delete(SEARCH_ACTIVE_HIGHLIGHT_NAME);
    return { supported: true, matchCount: 0, activeCount: 0 };
  }

  const { allRanges, activeRanges } = collectSearchMatchRanges(container, query, activeRowKey);

  if (allRanges.length > 0) {
    registry.set(SEARCH_HIGHLIGHT_NAME, new HighlightCtor(...allRanges));
  } else {
    registry.delete(SEARCH_HIGHLIGHT_NAME);
  }

  if (activeRanges.length > 0) {
    registry.set(SEARCH_ACTIVE_HIGHLIGHT_NAME, new HighlightCtor(...activeRanges));
  } else {
    registry.delete(SEARCH_ACTIVE_HIGHLIGHT_NAME);
  }

  return {
    supported: true,
    matchCount: allRanges.length,
    activeCount: activeRanges.length,
  };
}
