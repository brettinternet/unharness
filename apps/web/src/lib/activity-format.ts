import { stripAnsi } from "./activity-preview";
import type { ActivityStep } from "./timeline";

export { formatProgressPreviewLine, stripAnsi } from "./activity-preview";

const BRACKET_HEADER_RE = /^\[[^\]\r\n]+\]$/;
const UNIFIED_DIFF_HEADER_RE = /(?:^|\n)(?:diff --git |--- .+\n\+\+\+ )/;

export type ParsedActivityPayload =
  | {
      kind: "json";
      header: string | null;
      formatted: string;
      lineCount: number;
    }
  | {
      kind: "diff";
      header: string | null;
      formatted: string;
      lineCount: number;
    }
  | {
      kind: "text";
      text: string;
    };

function tryParseJsonObjectOrArray(candidate: string): string | null {
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed !== null && typeof parsed === "object") {
      return JSON.stringify(parsed, null, 2);
    }
  } catch {
    // Not valid JSON.
  }
  return null;
}

function tryParseUnifiedDiff(candidate: string): string | null {
  const trimmed = candidate.replace(/\r\n/g, "\n").trim();
  if (!UNIFIED_DIFF_HUNK_RE.test(trimmed) || !UNIFIED_DIFF_HEADER_RE.test(trimmed)) {
    return null;
  }
  return trimmed;
}

/**
 * Detect valid JSON objects/arrays or unified diffs in tool `argsPreview` or `summary` text—
 * including MCP responses prefixed with a single bracketed metadata line like
 * `[host=baja server=mac_host]\n{...}`. Always strips ANSI escape sequences first.
 */
export function parseActivityPayload(rawText: string): ParsedActivityPayload {
  const cleaned = stripAnsi(rawText);
  const direct = tryParseJsonObjectOrArray(cleaned);
  if (direct !== null) {
    return {
      kind: "json",
      header: null,
      formatted: direct,
      lineCount: direct.split("\n").length,
    };
  }

  const directDiff = tryParseUnifiedDiff(cleaned);
  if (directDiff !== null) {
    return {
      kind: "diff",
      header: null,
      formatted: directDiff,
      lineCount: directDiff.split("\n").length,
    };
  }

  const normalized = cleaned.replace(/\r\n/g, "\n");
  const firstNewline = normalized.indexOf("\n");
  if (firstNewline > 0) {
    const firstLine = normalized.slice(0, firstNewline).trim();
    if (BRACKET_HEADER_RE.test(firstLine)) {
      const rest = normalized.slice(firstNewline + 1);
      const prefixed = tryParseJsonObjectOrArray(rest);
      if (prefixed !== null) {
        return {
          kind: "json",
          header: firstLine,
          formatted: prefixed,
          lineCount: prefixed.split("\n").length,
        };
      }
      const prefixedDiff = tryParseUnifiedDiff(rest);
      if (prefixedDiff !== null) {
        return {
          kind: "diff",
          header: firstLine,
          formatted: prefixedDiff,
          lineCount: prefixedDiff.split("\n").length,
        };
      }
    }
  }

  return { kind: "text", text: cleaned };
}

export interface GroupedActivityStep {
  step: ActivityStep;
  children: ActivityStep[];
}

export type ActivityOutcomeChip =
  | {
      kind: "diff";
      added: number;
      removed: number;
      label: string;
    }
  | {
      kind: "matches";
      count: number;
      unit: "match" | "result" | "file";
      label: string;
    }
  | {
      kind: "exit_code";
      code: number;
      label: string;
    };

const EXIT_CODE_TEXT_RE =
  /(?:^|[\s([,:;])(?:exit(?:ed)?(?:\s+with)?(?:\s+(?:code|status))?|exit_code)\s*[:=]?\s*\(?(\d+)\)?(?=$|[\s)\],.;:])/i;
const INLINE_DIFF_DELTA_RE = /(?:^|[\s([,:;])\+(\d+)\s*[,/]?\s*-(\d+)(?=$|[\s)\],.;:])/;
const GIT_INSERTIONS_RE = /\b(\d+)\s+insertions?\(\+\)/i;
const GIT_DELETIONS_RE = /\b(\d+)\s+deletions?\(-\)/i;
const UNIFIED_DIFF_HUNK_RE = /(?:^|\n)@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/;
const MATCHES_TEXT_RE = /\b(\d+)\s+match(?:es)?\b/i;
const RESULTS_TEXT_RE = /\b(\d+)\s+results?\b/i;
const FILES_CHANGED_TEXT_RE = /\b(\d+)\s+files?\s+(?:changed|modified|updated|matched|edited)\b/i;

const MAX_OUTCOME_CHIPS = 2;

function asNonNegativeInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) return null;
  return value;
}

function asNonZeroInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value) || value === 0) return null;
  return value;
}

function formatDiffLabel(added: number, removed: number): string {
  if (added > 0 && removed > 0) return `+${added} -${removed}`;
  if (added > 0) return `+${added}`;
  return `-${removed}`;
}

function formatCountChip(
  count: number,
  unit: "match" | "result" | "file",
): Extract<ActivityOutcomeChip, { kind: "matches" }> {
  const plural = unit === "match" ? "matches" : `${unit}s`;
  return {
    kind: "matches",
    count,
    unit,
    label: `${count} ${count === 1 ? unit : plural}`,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface ExtractedOutcomeSet {
  exitCode?: Extract<ActivityOutcomeChip, { kind: "exit_code" }>;
  diff?: Extract<ActivityOutcomeChip, { kind: "diff" }>;
  matches?: Extract<ActivityOutcomeChip, { kind: "matches" }>;
}

function extractChipsFromRecord(
  record: Record<string, unknown>,
  target: ExtractedOutcomeSet,
): void {
  if (!target.exitCode) {
    for (const key of ["exit_code", "exitCode", "returncode", "return_code"]) {
      const code = asNonZeroInt(record[key]);
      if (code !== null) {
        target.exitCode = { kind: "exit_code", code, label: `exit ${code}` };
        break;
      }
    }
  }

  if (!target.diff) {
    const diffPairs: [string, string, boolean][] = [
      ["additions", "deletions", false],
      ["lines_added", "lines_removed", false],
      ["linesAdded", "linesRemoved", false],
      ["insertions", "deletions", false],
      ["added", "removed", true],
    ];
    for (const [addKey, remKey, requireBoth] of diffPairs) {
      const rawAdd = asNonNegativeInt(record[addKey]);
      const rawRem = asNonNegativeInt(record[remKey]);
      if (requireBoth ? rawAdd !== null && rawRem !== null : rawAdd !== null || rawRem !== null) {
        const added = rawAdd ?? 0;
        const removed = rawRem ?? 0;
        if (added + removed > 0) {
          target.diff = {
            kind: "diff",
            added,
            removed,
            label: formatDiffLabel(added, removed),
          };
          break;
        }
      }
    }
  }

  if (!target.matches) {
    for (const key of ["match_count", "matchCount", "total_matches", "totalMatches"]) {
      const n = asNonNegativeInt(record[key]);
      if (n !== null) {
        target.matches = formatCountChip(n, "match");
        break;
      }
    }
  }

  if (!target.matches) {
    for (const key of ["matches", "hits"]) {
      const val = record[key];
      const n = Array.isArray(val) ? val.length : asNonNegativeInt(val);
      if (n !== null) {
        target.matches = formatCountChip(n, "match");
        break;
      }
    }
  }

  if (!target.matches) {
    for (const key of ["result_count", "resultCount", "total_results", "totalResults"]) {
      const n = asNonNegativeInt(record[key]);
      if (n !== null) {
        target.matches = formatCountChip(n, "result");
        break;
      }
    }
  }

  if (!target.matches && Array.isArray(record.results)) {
    target.matches = formatCountChip(record.results.length, "result");
  }

  if (!target.matches) {
    for (const key of ["files_changed", "filesChanged"]) {
      const n = asNonNegativeInt(record[key]);
      if (n !== null && n > 0) {
        target.matches = formatCountChip(n, "file");
        break;
      }
    }
  }
}

function extractUnifiedDiffCounts(text: string): { added: number; removed: number } | null {
  const match = UNIFIED_DIFF_HUNK_RE.exec(text);
  if (!match) return null;
  let added = 0;
  let removed = 0;
  const lines = text.slice(match.index).replace(/\r\n/g, "\n").split("\n");
  for (const line of lines) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return added + removed > 0 ? { added, removed } : null;
}

function extractChipsFromText(rawText: string, target: ExtractedOutcomeSet): void {
  const payload = parseActivityPayload(rawText);
  if (payload.kind === "json") {
    try {
      const parsed: unknown = JSON.parse(payload.formatted);
      if (isPlainRecord(parsed)) {
        extractChipsFromRecord(parsed, target);
        for (const nestedKey of ["stats", "diff", "summary"]) {
          const nested = parsed[nestedKey];
          if (isPlainRecord(nested)) {
            extractChipsFromRecord(nested, target);
          }
        }
      }
    } catch {
      // Ignore unexpected JSON parse error.
    }
    return;
  }

  const text = payload.kind === "diff" ? payload.formatted : payload.text;

  if (!target.exitCode) {
    const exitMatch = EXIT_CODE_TEXT_RE.exec(text);
    if (exitMatch?.[1]) {
      const code = Number.parseInt(exitMatch[1], 10);
      if (Number.isInteger(code) && code !== 0) {
        target.exitCode = { kind: "exit_code", code, label: `exit ${code}` };
      }
    }
  }

  if (!target.diff) {
    const deltaMatch = INLINE_DIFF_DELTA_RE.exec(text);
    if (deltaMatch?.[1] && deltaMatch[2]) {
      const added = Number.parseInt(deltaMatch[1], 10);
      const removed = Number.parseInt(deltaMatch[2], 10);
      if (added + removed > 0) {
        target.diff = {
          kind: "diff",
          added,
          removed,
          label: formatDiffLabel(added, removed),
        };
      }
    }
  }

  if (!target.diff) {
    const insMatch = GIT_INSERTIONS_RE.exec(text);
    const delMatch = GIT_DELETIONS_RE.exec(text);
    if (insMatch?.[1] || delMatch?.[1]) {
      const added = insMatch?.[1] ? Number.parseInt(insMatch[1], 10) : 0;
      const removed = delMatch?.[1] ? Number.parseInt(delMatch[1], 10) : 0;
      if (added + removed > 0) {
        target.diff = {
          kind: "diff",
          added,
          removed,
          label: formatDiffLabel(added, removed),
        };
      }
    }
  }

  if (!target.diff) {
    const hunkCounts = extractUnifiedDiffCounts(text);
    if (hunkCounts) {
      target.diff = {
        kind: "diff",
        added: hunkCounts.added,
        removed: hunkCounts.removed,
        label: formatDiffLabel(hunkCounts.added, hunkCounts.removed),
      };
    }
  }

  if (!target.matches) {
    const mMatch = MATCHES_TEXT_RE.exec(text);
    if (mMatch?.[1]) {
      target.matches = formatCountChip(Number.parseInt(mMatch[1], 10), "match");
    }
  }

  if (!target.matches) {
    const rMatch = RESULTS_TEXT_RE.exec(text);
    if (rMatch?.[1]) {
      target.matches = formatCountChip(Number.parseInt(rMatch[1], 10), "result");
    }
  }

  if (!target.matches) {
    const fMatch = FILES_CHANGED_TEXT_RE.exec(text);
    if (fMatch?.[1]) {
      const count = Number.parseInt(fMatch[1], 10);
      if (count > 0) {
        target.matches = formatCountChip(count, "file");
      }
    }
  }
}

/**
 * Extract compact, high-signal outcome chips (diff line deltas, match/result/file counts,
 * non-zero exit codes) from a tool step's structured JSON or recognizable summary/progress text.
 * Plain steps without recognizable outcome metadata return an empty list.
 */
export function extractStepOutcomeChips(step: ActivityStep): ActivityOutcomeChip[] {
  if (step.kind !== "tool") return [];
  const detail = step.detail;
  if (!detail) return [];

  const extracted: ExtractedOutcomeSet = {};
  if (detail.summary) {
    extractChipsFromText(detail.summary, extracted);
  }
  if (detail.progress && (!extracted.exitCode || !extracted.diff || !extracted.matches)) {
    extractChipsFromText(detail.progress, extracted);
  }

  const chips: ActivityOutcomeChip[] = [];
  if (extracted.exitCode) chips.push(extracted.exitCode);
  if (extracted.diff) chips.push(extracted.diff);
  if (extracted.matches) chips.push(extracted.matches);
  return chips.slice(0, MAX_OUTCOME_CHIPS);
}

/**
 * Group tool steps that carry `subagentId` under their matching `subagent` step within the same
 * `ActivityRow`. Tool steps whose parent subagent is not in this stretch stay at the top level.
 */
export function groupActivitySteps(steps: readonly ActivityStep[]): GroupedActivityStep[] {
  const subagentEntries = new Map<string, GroupedActivityStep>();

  for (const step of steps) {
    if (step.kind === "subagent" && step.id.startsWith("subagent:")) {
      subagentEntries.set(step.id.slice("subagent:".length), { step, children: [] });
    }
  }

  if (subagentEntries.size === 0) {
    return steps.map((step) => ({ step, children: [] }));
  }

  const ordered: GroupedActivityStep[] = [];
  for (const step of steps) {
    if (step.kind === "subagent" && step.id.startsWith("subagent:")) {
      const entry = subagentEntries.get(step.id.slice("subagent:".length));
      if (entry) ordered.push(entry);
      continue;
    }
    if (step.kind === "tool" && step.subagentId) {
      const parent = subagentEntries.get(step.subagentId);
      if (parent) {
        parent.children.push(step);
        continue;
      }
    }
    ordered.push({ step, children: [] });
  }

  return ordered;
}
