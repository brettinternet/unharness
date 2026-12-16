import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  filterSentHistory,
  isCaretOnFirstLine,
  isCaretOnLastLine,
  loadSentHistory,
  recordSentPrompt,
} from "../lib/composer-history";
import {
  createFoldedPaste,
  expandFoldedPastes,
  findFoldedPasteAtOffset,
  formatPasteChipLabel,
  getActiveFoldedPastes,
  loadPersistedFoldedPastes,
  PASTE_FOLD_LINE_THRESHOLD,
  savePersistedFoldedPastes,
  shouldFoldPaste,
} from "../lib/composer-paste";
import {
  findQuoteDirectlyAboveCaret,
  getQuoteRemovalRange,
  parseDraftQuoteBlocks,
  parseDraftSegments,
} from "../lib/composer-quotes";
import { purgeBackendStorage } from "../lib/storage";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

const originalLocalStorage = globalThis.localStorage;

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: originalLocalStorage,
    configurable: true,
    writable: true,
  });
});

describe("composer long-paste folding", () => {
  it("folds only pastes exceeding 20 lines and expands in a single pass", () => {
    const twentyLines = Array.from(
      { length: PASTE_FOLD_LINE_THRESHOLD },
      (_, i) => `L${i + 1}`,
    ).join("\n");
    const twentyOneLines = `${twentyLines}\nL21`;

    expect(shouldFoldPaste(twentyLines)).toBe(false);
    expect(shouldFoldPaste(twentyOneLines)).toBe(true);

    const p1 = createFoldedPaste(twentyOneLines, []);
    expect(p1.id).toBe(1);
    expect(p1.lineCount).toBe(21);
    expect(p1.placeholder).toBe("[Pasted text #1 · 21 lines]");
    expect(formatPasteChipLabel(p1.id, p1.lineCount)).toBe("Pasted #1 · 21 lines");

    // Pasted text containing a literal placeholder string must not double-expand.
    const trickyText = `${twentyOneLines}\nLiteral ${p1.placeholder}`;
    const p2 = createFoldedPaste(trickyText, [p1]);
    expect(p2.id).toBe(2);

    const draft = `Intro ${p1.placeholder} and ${p2.placeholder}`;
    expect(getActiveFoldedPastes(draft, [p1, p2]).map((p) => p.id)).toEqual([1, 2]);
    expect(expandFoldedPastes(draft, [p1, p2])).toBe(`Intro ${twentyOneLines} and ${trickyText}`);

    // Desktop double-click offset hit-testing.
    const hitOffset = draft.indexOf(p2.placeholder) + 4;
    const hit = findFoldedPasteAtOffset(draft, [p1, p2], hitOffset);
    expect(hit?.paste.id).toBe(2);
    expect(draft.slice(hit?.start, hit?.end)).toBe(p2.placeholder);
  });

  it("persists folded pastes per session and purges them on unpair", async () => {
    const bigText = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join("\n");
    const p1 = createFoldedPaste(bigText, []);
    savePersistedFoldedPastes("b1", "s1", [p1]);

    expect(loadPersistedFoldedPastes("b1", "s1")).toEqual([p1]);
    expect(loadPersistedFoldedPastes("b1", "s2")).toEqual([]);

    await purgeBackendStorage("b1");
    expect(loadPersistedFoldedPastes("b1", "s1")).toEqual([]);
  });
});

describe("composer sent-message history", () => {
  it("records deduplicated most-recent-first history, filters locally, and purges on unpair", async () => {
    recordSentPrompt("b1", "s1", "first prompt");
    recordSentPrompt("b1", "s1", "second prompt");
    recordSentPrompt("b1", "s1", "first prompt");

    const loaded = loadSentHistory("b1", "s1");
    expect(loaded).toEqual(["first prompt", "second prompt"]);
    expect(filterSentHistory(loaded, "SEC")).toEqual(["second prompt"]);
    expect(filterSentHistory(loaded, "")).toEqual(["first prompt", "second prompt"]);

    await purgeBackendStorage("b1");
    expect(loadSentHistory("b1", "s1")).toEqual([]);
  });

  it("detects first-line and last-line caret boundaries accurately", () => {
    const multi = "line 1\nline 2\nline 3";
    expect(isCaretOnFirstLine(multi, 0, 0)).toBe(true);
    expect(isCaretOnFirstLine(multi, 6, 6)).toBe(true);
    expect(isCaretOnFirstLine(multi, 7, 7)).toBe(false);
    expect(isCaretOnFirstLine(multi, 0, 3)).toBe(false);

    expect(isCaretOnLastLine(multi, multi.length, multi.length)).toBe(true);
    expect(isCaretOnLastLine(multi, 14, 14)).toBe(true);
    expect(isCaretOnLastLine(multi, 13, 13)).toBe(false);
  });
});

describe("composer layered quote blocks", () => {
  it("parses stacked quote blocks and computes clean removal ranges for two-step Backspace and ×", () => {
    const stacked = "> First quote\n> continued\n\n> Second quote\n\n";
    const blocks = parseDraftQuoteBlocks(stacked);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.text).toBe("> First quote\n> continued");
    expect(blocks[1]?.text).toBe("> Second quote");

    const { segments } = parseDraftSegments(stacked);
    expect(segments.filter((s) => s.kind === "quote")).toHaveLength(2);

    // Caret directly below second quote after `\n\n`.
    const directlyAbove = findQuoteDirectlyAboveCaret(stacked, stacked.length, stacked.length);
    expect(directlyAbove?.index).toBe(1);

    const [firstBlock, secondBlock] = blocks;
    if (!firstBlock || !secondBlock) throw new Error("Expected two quote blocks");

    // Removing second quote leaves first quote intact with trailing `\n\n`.
    const r2 = getQuoteRemovalRange(stacked, secondBlock);
    const afterRemovingSecond = stacked.slice(0, r2.start) + stacked.slice(r2.end);
    expect(afterRemovingSecond).toBe("> First quote\n> continued\n\n");

    // Removing first quote from stacked leaves second quote cleanly at top.
    const r1 = getQuoteRemovalRange(stacked, firstBlock);
    const afterRemovingFirst = stacked.slice(0, r1.start) + stacked.slice(r1.end);
    expect(afterRemovingFirst).toBe("> Second quote\n\n");

    // Removing trailing quote after plain text trims separator newlines.
    const withNote = "My note\n\n> Trailing quote\n\n";
    const [noteBlock] = parseDraftQuoteBlocks(withNote);
    if (!noteBlock) throw new Error("Expected trailing quote block");
    const rn = getQuoteRemovalRange(withNote, noteBlock);
    expect(withNote.slice(0, rn.start) + withNote.slice(rn.end)).toBe("My note");
  });
});
