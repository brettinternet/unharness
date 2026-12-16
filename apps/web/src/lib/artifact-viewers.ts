/**
 * Pure helpers for rich ArtifactViewer renderers (JSON tree, CSV/TSV tables,
 * multi-file word-level diffs, and media lightbox pinch-zoom/pan).
 *
 * Kept separate from `lib/artifacts.ts` so they remain in the lazy `ArtifactViewer` chunk
 * and do not add to the initial JS bundle budget.
 */

// ---------------------------------------------------------------------------
// 1. JSON Tree Helpers
// ---------------------------------------------------------------------------

export interface JsonNodeCounts {
  direct: number;
  total: number;
}

const SIMPLE_KEY_RE = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export function formatJsonPath(segments: readonly (string | number)[]): string {
  let path = "$";
  for (const segment of segments) {
    if (typeof segment === "number") {
      path += `[${segment}]`;
    } else if (SIMPLE_KEY_RE.test(segment)) {
      path += `.${segment}`;
    } else {
      path += `[${JSON.stringify(segment)}]`;
    }
  }
  return path;
}

export function serializeJsonNodeValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || typeof value !== "object") {
    return String(value);
  }
  return JSON.stringify(value, null, 2);
}

export function countJsonNodes(value: unknown): JsonNodeCounts {
  if (value === null || typeof value !== "object") {
    return { direct: 0, total: 1 };
  }
  const children = Array.isArray(value) ? value : Object.values(value);
  let total = 1;
  for (const child of children) {
    total += countJsonNodes(child).total;
  }
  return { direct: children.length, total };
}

export function parseJsonForTree(
  text: string,
): { ok: true; value: unknown; formatted: string } | { ok: false; formatted: string } {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value, formatted: JSON.stringify(value, null, 2) };
  } catch {
    return { ok: false, formatted: text };
  }
}

// ---------------------------------------------------------------------------
// 2. CSV / TSV Parsing & Sorting
// ---------------------------------------------------------------------------

export type DelimitedFormat = "csv" | "tsv";

export interface ParsedDelimitedTable {
  format: DelimitedFormat;
  headers: string[];
  rows: string[][];
}

export function detectDelimitedFormat(mimeType: string, title: string): DelimitedFormat | null {
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime === "text/csv" || normalizedMime === "application/csv") {
    return "csv";
  }
  if (
    normalizedMime === "text/tab-separated-values" ||
    normalizedMime === "text/tsv" ||
    normalizedMime === "application/tsv"
  ) {
    return "tsv";
  }
  const lowerTitle = title.trim().toLowerCase();
  if (lowerTitle.endsWith(".csv")) {
    return "csv";
  }
  if (lowerTitle.endsWith(".tsv")) {
    return "tsv";
  }
  return null;
}

export function parseDelimitedText(text: string, format: DelimitedFormat): ParsedDelimitedTable {
  const delimiter = format === "tsv" ? "\t" : ",";
  // Strip UTF-8 BOM if present.
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") {
        i += 1;
      }
      row.push(field);
      field = "";
      if (row.length > 1 || (row[0] ?? "").length > 0) {
        records.push(row);
      }
      row = [];
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row[0] ?? "").length > 0) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    return { format, headers: [], rows: [] };
  }

  const rawHeaders = records[0] ?? [];
  let maxCols = rawHeaders.length;
  for (let i = 1; i < records.length; i += 1) {
    const len = records[i]?.length ?? 0;
    if (len > maxCols) maxCols = len;
  }

  const headers: string[] = [];
  for (let col = 0; col < maxCols; col += 1) {
    const label = rawHeaders[col]?.trim() ?? "";
    headers.push(label.length > 0 ? label : `Column ${col + 1}`);
  }

  const rows: string[][] = [];
  for (let i = 1; i < records.length; i += 1) {
    const rec = records[i] ?? [];
    const padded: string[] = [];
    for (let col = 0; col < maxCols; col += 1) {
      padded.push(rec[col] ?? "");
    }
    rows.push(padded);
  }

  return { format, headers, rows };
}

const NUMERIC_CELL_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function parseSortableNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "");
  if (cleaned.length === 0 || !NUMERIC_CELL_RE.test(cleaned)) {
    return null;
  }
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

export function sortTableRows(
  rows: readonly (readonly string[])[],
  colIndex: number,
  direction: "asc" | "desc",
): string[][] {
  const factor = direction === "asc" ? 1 : -1;
  return rows
    .map((r) => [...r])
    .sort((a, b) => {
      const valA = (a[colIndex] ?? "").trim();
      const valB = (b[colIndex] ?? "").trim();
      if (valA.length === 0 && valB.length === 0) return 0;
      if (valA.length === 0) return 1;
      if (valB.length === 0) return -1;

      const numA = parseSortableNumber(valA);
      const numB = parseSortableNumber(valB);
      if (numA !== null && numB !== null) {
        if (numA === numB) return 0;
        return numA < numB ? -factor : factor;
      }

      return valA.localeCompare(valB, undefined, { numeric: true, sensitivity: "base" }) * factor;
    });
}

// ---------------------------------------------------------------------------
// 3. Enhanced Diff Parser (Line Numbers, Word Highlights, Multi-File Jump)
// ---------------------------------------------------------------------------

export interface DiffWordSegment {
  text: string;
  changed: boolean;
}

export interface EnhancedDiffLine {
  kind: "file" | "hunk" | "add" | "remove" | "context";
  text: string;
  oldLine: number | null;
  newLine: number | null;
  fileIndex: number;
  segments?: DiffWordSegment[];
}

export interface DiffFileSummary {
  index: number;
  path: string;
  lineIndex: number;
  additions: number;
  deletions: number;
}

export interface EnhancedDiffResult {
  files: DiffFileSummary[];
  lines: EnhancedDiffLine[];
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;
const WORD_TOKEN_RE = /\s+|\w+|[^\s\w]+/g;
const MAX_LCS_TOKENS = 220;

function stripDiffPathPrefix(rawPath: string): string {
  const trimmed = rawPath.trim().split("\t")[0]?.trim() ?? "";
  if (trimmed === "/dev/null") return trimmed;
  if (trimmed.startsWith("a/") || trimmed.startsWith("b/")) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function mergeSegments(segments: DiffWordSegment[]): DiffWordSegment[] {
  const merged: DiffWordSegment[] = [];
  for (const seg of segments) {
    if (seg.text.length === 0) continue;
    const prev = merged.at(-1);
    if (prev && prev.changed === seg.changed) {
      prev.text += seg.text;
    } else {
      merged.push({ ...seg });
    }
  }
  return merged;
}

/**
 * Compute intra-line word-level diff segments for a paired remove/add line.
 * Uses bounded LCS on word/punctuation/whitespace tokens, falling back to
 * common prefix/suffix diff for very long lines so main-thread cost stays O(N).
 */
export function computeWordDiffSegments(
  oldBody: string,
  newBody: string,
): { oldSegments: DiffWordSegment[]; newSegments: DiffWordSegment[] } {
  const oldTokens = oldBody.match(WORD_TOKEN_RE) ?? [];
  const newTokens = newBody.match(WORD_TOKEN_RE) ?? [];

  let prefixLen = 0;
  const minLen = Math.min(oldTokens.length, newTokens.length);
  while (prefixLen < minLen && oldTokens[prefixLen] === newTokens[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldTokens[oldTokens.length - 1 - suffixLen] === newTokens[newTokens.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const oldMid = oldTokens.slice(prefixLen, oldTokens.length - suffixLen);
  const newMid = newTokens.slice(prefixLen, newTokens.length - suffixLen);

  const prefixText = oldTokens.slice(0, prefixLen).join("");
  const suffixText = suffixLen > 0 ? oldTokens.slice(oldTokens.length - suffixLen).join("") : "";

  const oldSegments: DiffWordSegment[] = [];
  const newSegments: DiffWordSegment[] = [];

  if (prefixText.length > 0) {
    oldSegments.push({ text: prefixText, changed: false });
    newSegments.push({ text: prefixText, changed: false });
  }

  if (oldMid.length === 0 || newMid.length === 0) {
    if (oldMid.length > 0) {
      oldSegments.push({ text: oldMid.join(""), changed: true });
    }
    if (newMid.length > 0) {
      newSegments.push({ text: newMid.join(""), changed: true });
    }
  } else if (oldMid.length * newMid.length > MAX_LCS_TOKENS * MAX_LCS_TOKENS) {
    oldSegments.push({ text: oldMid.join(""), changed: true });
    newSegments.push({ text: newMid.join(""), changed: true });
  } else {
    const m = oldMid.length;
    const n = newMid.length;
    const dp = new Uint16Array((m + 1) * (n + 1));
    const stride = n + 1;

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (oldMid[i] === newMid[j]) {
          dp[i * stride + j] = (dp[(i + 1) * stride + (j + 1)] ?? 0) + 1;
        } else {
          const down = dp[(i + 1) * stride + j] ?? 0;
          const right = dp[i * stride + (j + 1)] ?? 0;
          dp[i * stride + j] = Math.max(down, right);
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (oldMid[i] === newMid[j]) {
        const token = oldMid[i] ?? "";
        oldSegments.push({ text: token, changed: false });
        newSegments.push({ text: token, changed: false });
        i += 1;
        j += 1;
      } else if ((dp[(i + 1) * stride + j] ?? 0) >= (dp[i * stride + (j + 1)] ?? 0)) {
        oldSegments.push({ text: oldMid[i] ?? "", changed: true });
        i += 1;
      } else {
        newSegments.push({ text: newMid[j] ?? "", changed: true });
        j += 1;
      }
    }
    while (i < m) {
      oldSegments.push({ text: oldMid[i] ?? "", changed: true });
      i += 1;
    }
    while (j < n) {
      newSegments.push({ text: newMid[j] ?? "", changed: true });
      j += 1;
    }
  }

  if (suffixText.length > 0) {
    oldSegments.push({ text: suffixText, changed: false });
    newSegments.push({ text: suffixText, changed: false });
  }

  return {
    oldSegments: mergeSegments(oldSegments),
    newSegments: mergeSegments(newSegments),
  };
}

export function parseEnhancedDiff(text: string): EnhancedDiffResult {
  const normalized = text.replace(/\r\n/g, "\n");
  const rawLines = normalized.split("\n");
  const files: DiffFileSummary[] = [];
  const lines: EnhancedDiffLine[] = [];

  let currentFileIndex = -1;
  let oldLineNum: number | null = null;
  let newLineNum: number | null = null;
  let seenDiffGitForCurrentFile = false;

  const startNewFile = (path: string, lineIndex: number) => {
    currentFileIndex = files.length;
    files.push({
      index: currentFileIndex,
      path,
      lineIndex,
      additions: 0,
      deletions: 0,
    });
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? "";

    if (line.startsWith("diff --git ")) {
      const parts = line.slice("diff --git ".length).split(" ");
      const candidatePath = stripDiffPathPrefix(parts[1] ?? parts[0] ?? `File ${files.length + 1}`);
      startNewFile(candidatePath, i);
      seenDiffGitForCurrentFile = true;
      oldLineNum = null;
      newLineNum = null;
      lines.push({
        kind: "file",
        text: line,
        oldLine: null,
        newLine: null,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    if (line.startsWith("--- ")) {
      const candidatePath = stripDiffPathPrefix(line.slice(4));
      if (!seenDiffGitForCurrentFile) {
        startNewFile(candidatePath === "/dev/null" ? `File ${files.length + 1}` : candidatePath, i);
      }
      oldLineNum = null;
      newLineNum = null;
      lines.push({
        kind: "file",
        text: line,
        oldLine: null,
        newLine: null,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    if (line.startsWith("+++ ")) {
      const candidatePath = stripDiffPathPrefix(line.slice(4));
      if (currentFileIndex >= 0 && candidatePath !== "/dev/null" && candidatePath.length > 0) {
        const currentFile = files[currentFileIndex];
        if (currentFile) {
          currentFile.path = candidatePath;
        }
      } else if (currentFileIndex < 0) {
        startNewFile(candidatePath || `File ${files.length + 1}`, i);
      }
      seenDiffGitForCurrentFile = false;
      lines.push({
        kind: "file",
        text: line,
        oldLine: null,
        newLine: null,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    if (line.startsWith("@@")) {
      seenDiffGitForCurrentFile = false;
      const match = HUNK_HEADER_RE.exec(line);
      if (match) {
        oldLineNum = Number.parseInt(match[1] ?? "1", 10);
        newLineNum = Number.parseInt(match[2] ?? "1", 10);
      }
      lines.push({
        kind: "hunk",
        text: line,
        oldLine: null,
        newLine: null,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    if (line.startsWith("+")) {
      const curNew = newLineNum;
      if (newLineNum !== null) newLineNum += 1;
      if (currentFileIndex >= 0) {
        const currentFile = files[currentFileIndex];
        if (currentFile) currentFile.additions += 1;
      }
      lines.push({
        kind: "add",
        text: line,
        oldLine: null,
        newLine: curNew,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    if (line.startsWith("-")) {
      const curOld = oldLineNum;
      if (oldLineNum !== null) oldLineNum += 1;
      if (currentFileIndex >= 0) {
        const currentFile = files[currentFileIndex];
        if (currentFile) currentFile.deletions += 1;
      }
      lines.push({
        kind: "remove",
        text: line,
        oldLine: curOld,
        newLine: null,
        fileIndex: currentFileIndex,
      });
      continue;
    }

    const isNoNewlineMarker = line.startsWith("\\ No newline at end of file");
    const curOld = !isNoNewlineMarker ? oldLineNum : null;
    const curNew = !isNoNewlineMarker ? newLineNum : null;
    if (!isNoNewlineMarker) {
      if (oldLineNum !== null) oldLineNum += 1;
      if (newLineNum !== null) newLineNum += 1;
    }
    lines.push({
      kind: "context",
      text: line,
      oldLine: curOld,
      newLine: curNew,
      fileIndex: currentFileIndex,
    });
  }

  // Pair contiguous remove + add runs for intra-line word highlights.
  let idx = 0;
  while (idx < lines.length) {
    if (lines[idx]?.kind !== "remove") {
      idx += 1;
      continue;
    }
    const removeStart = idx;
    while (idx < lines.length && lines[idx]?.kind === "remove") {
      idx += 1;
    }
    const removeEnd = idx;
    const addStart = idx;
    while (idx < lines.length && lines[idx]?.kind === "add") {
      idx += 1;
    }
    const addEnd = idx;

    const pairCount = Math.min(removeEnd - removeStart, addEnd - addStart);
    for (let k = 0; k < pairCount; k += 1) {
      const remLine = lines[removeStart + k];
      const addLine = lines[addStart + k];
      if (!remLine || !addLine) continue;
      const { oldSegments, newSegments } = computeWordDiffSegments(
        remLine.text.slice(1),
        addLine.text.slice(1),
      );
      remLine.segments = oldSegments;
      addLine.segments = newSegments;
    }
  }

  return { files, lines };
}

export type DiffLayoutMode = "auto" | "unified" | "split";

export const DIFF_LAYOUT_STORAGE_KEY = "unharness:diff-layout";
export const DIFF_VIEWED_STORAGE_KEY = "unharness:diff-viewed";
export const DIFF_SPLIT_MIN_WIDTH_PX = 720;
const MAX_STORED_DIFF_ENTRIES = 50;

export function getStoredDiffLayout(): DiffLayoutMode {
  try {
    const value = localStorage.getItem(DIFF_LAYOUT_STORAGE_KEY);
    return value === "unified" || value === "split" ? value : "auto";
  } catch {
    return "auto";
  }
}

export function setStoredDiffLayout(mode: DiffLayoutMode): void {
  try {
    if (mode === "auto") {
      localStorage.removeItem(DIFF_LAYOUT_STORAGE_KEY);
    } else {
      localStorage.setItem(DIFF_LAYOUT_STORAGE_KEY, mode);
    }
  } catch {
    // Storage unavailable.
  }
}

export function resolveDiffLayout(
  mode: DiffLayoutMode,
  containerWidth: number,
): "unified" | "split" {
  if (mode === "unified" || mode === "split") return mode;
  return containerWidth >= DIFF_SPLIT_MIN_WIDTH_PX ? "split" : "unified";
}

/**
 * Deterministic non-cryptographic fingerprint used strictly as a localStorage key
 * to persist per-file Viewed folding state for a diff across reloads.
 */
export function computeDiffHash(text: string, artifactId?: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i & 0xff) << 8);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  const hex = `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
  return artifactId ? `${artifactId}:${hex}` : hex;
}

export function getDiffFileKey(file: Pick<DiffFileSummary, "index" | "path">): string {
  return `${file.index}:${file.path}`;
}

interface StoredDiffViewedMap {
  order: string[];
  entries: Record<string, string[]>;
}

function readDiffViewedStore(): StoredDiffViewedMap {
  try {
    const raw = localStorage.getItem(DIFF_VIEWED_STORAGE_KEY);
    if (!raw) return { order: [], entries: {} };
    const parsed = JSON.parse(raw) as Partial<StoredDiffViewedMap>;
    if (!parsed || typeof parsed !== "object") return { order: [], entries: {} };
    const entries = parsed.entries && typeof parsed.entries === "object" ? parsed.entries : {};
    const order = Array.isArray(parsed.order)
      ? parsed.order.filter((k): k is string => typeof k === "string" && k in entries)
      : Object.keys(entries);
    return { order, entries };
  } catch {
    return { order: [], entries: {} };
  }
}

export function loadViewedDiffFiles(diffHash: string): Set<string> {
  const store = readDiffViewedStore();
  const list = store.entries[diffHash];
  if (!Array.isArray(list)) return new Set();
  return new Set(list.filter((item): item is string => typeof item === "string"));
}

export function saveViewedDiffFiles(diffHash: string, viewed: ReadonlySet<string>): void {
  try {
    const store = readDiffViewedStore();
    const nextOrder = store.order.filter((k) => k !== diffHash);
    if (viewed.size === 0) {
      delete store.entries[diffHash];
    } else {
      store.entries[diffHash] = Array.from(viewed);
      nextOrder.push(diffHash);
      while (nextOrder.length > MAX_STORED_DIFF_ENTRIES) {
        const evicted = nextOrder.shift();
        if (evicted) delete store.entries[evicted];
      }
    }
    store.order = nextOrder;
    if (store.order.length === 0) {
      localStorage.removeItem(DIFF_VIEWED_STORAGE_KEY);
    } else {
      localStorage.setItem(DIFF_VIEWED_STORAGE_KEY, JSON.stringify(store));
    }
  } catch {
    // Storage unavailable.
  }
}

export interface DiffFileSection {
  file: DiffFileSummary;
  fileKey: string;
  lines: EnhancedDiffLine[];
}

export function groupDiffLinesByFile(parsed: EnhancedDiffResult): DiffFileSection[] {
  if (parsed.files.length === 0) return [];
  const sections: DiffFileSection[] = parsed.files.map((file) => ({
    file,
    fileKey: getDiffFileKey(file),
    lines: [],
  }));
  for (const line of parsed.lines) {
    const section = sections[line.fileIndex];
    if (section) {
      section.lines.push(line);
    }
  }
  return sections;
}

export type SplitDiffRow =
  | { kind: "meta"; line: EnhancedDiffLine }
  | { kind: "pair"; left: EnhancedDiffLine | null; right: EnhancedDiffLine | null };

export function buildSplitDiffRows(lines: readonly EnhancedDiffLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line) break;

    if (line.kind === "file" || line.kind === "hunk") {
      rows.push({ kind: "meta", line });
      i += 1;
      continue;
    }

    if (line.kind === "context") {
      rows.push({ kind: "pair", left: line, right: line });
      i += 1;
      continue;
    }

    if (line.kind === "remove") {
      const removes: EnhancedDiffLine[] = [];
      while (i < lines.length && lines[i]?.kind === "remove") {
        const cur = lines[i];
        if (cur) removes.push(cur);
        i += 1;
      }
      const adds: EnhancedDiffLine[] = [];
      while (i < lines.length && lines[i]?.kind === "add") {
        const cur = lines[i];
        if (cur) adds.push(cur);
        i += 1;
      }
      const maxLen = Math.max(removes.length, adds.length);
      for (let k = 0; k < maxLen; k += 1) {
        rows.push({
          kind: "pair",
          left: removes[k] ?? null,
          right: adds[k] ?? null,
        });
      }
      continue;
    }

    // Standalone add line
    rows.push({ kind: "pair", left: null, right: line });
    i += 1;
  }
  return rows;
}

// ---------------------------------------------------------------------------
// 4. Media Lightbox Pinch-to-Zoom & Drag Pan Math
// ---------------------------------------------------------------------------

export const MIN_LIGHTBOX_SCALE = 1;
export const MAX_LIGHTBOX_SCALE = 4;

export interface LightboxPoint {
  x: number;
  y: number;
}

export interface LightboxTransform {
  scale: number;
  tx: number;
  ty: number;
}

export function clampLightboxScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_LIGHTBOX_SCALE;
  return Math.max(MIN_LIGHTBOX_SCALE, Math.min(MAX_LIGHTBOX_SCALE, scale));
}

export function clampLightboxPan(
  tx: number,
  ty: number,
  scale: number,
  stageWidth: number,
  stageHeight: number,
): { tx: number; ty: number } {
  if (scale <= MIN_LIGHTBOX_SCALE + 0.01) {
    return { tx: 0, ty: 0 };
  }
  const maxX = Math.max(0, ((scale - 1) * stageWidth) / 2);
  const maxY = Math.max(0, ((scale - 1) * stageHeight) / 2);
  return {
    tx: Math.max(-maxX, Math.min(maxX, tx)),
    ty: Math.max(-maxY, Math.min(maxY, ty)),
  };
}

export function computePinchTransform(params: {
  initialTransform: LightboxTransform;
  initialPoints: [LightboxPoint, LightboxPoint];
  currentPoints: [LightboxPoint, LightboxPoint];
  stageCenter: LightboxPoint;
  stageWidth: number;
  stageHeight: number;
}): LightboxTransform {
  const { initialTransform, initialPoints, currentPoints, stageCenter, stageWidth, stageHeight } =
    params;

  const initialDist = Math.hypot(
    initialPoints[1].x - initialPoints[0].x,
    initialPoints[1].y - initialPoints[0].y,
  );
  const currentDist = Math.hypot(
    currentPoints[1].x - currentPoints[0].x,
    currentPoints[1].y - currentPoints[0].y,
  );
  if (initialDist < 1) {
    return initialTransform;
  }

  const nextScale = clampLightboxScale(initialTransform.scale * (currentDist / initialDist));
  const scaleRatio = nextScale / initialTransform.scale;

  const initialMid = {
    x: (initialPoints[0].x + initialPoints[1].x) / 2 - stageCenter.x,
    y: (initialPoints[0].y + initialPoints[1].y) / 2 - stageCenter.y,
  };
  const currentMid = {
    x: (currentPoints[0].x + currentPoints[1].x) / 2 - stageCenter.x,
    y: (currentPoints[0].y + currentPoints[1].y) / 2 - stageCenter.y,
  };

  const rawTx = currentMid.x - (initialMid.x - initialTransform.tx) * scaleRatio;
  const rawTy = currentMid.y - (initialMid.y - initialTransform.ty) * scaleRatio;
  const clamped = clampLightboxPan(rawTx, rawTy, nextScale, stageWidth, stageHeight);

  return {
    scale: nextScale,
    tx: clamped.tx,
    ty: clamped.ty,
  };
}
