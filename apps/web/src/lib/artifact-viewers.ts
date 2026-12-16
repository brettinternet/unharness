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
