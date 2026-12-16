import type { ActivityStep } from "./timeline";

const BRACKET_HEADER_RE = /^\[[^\]\r\n]+\]$/;

function skipCsi(text: string, start: number): number {
  const len = text.length;
  let j = start;
  while (j < len && text.charCodeAt(j) >= 0x30 && text.charCodeAt(j) <= 0x3f) j += 1;
  while (j < len && text.charCodeAt(j) >= 0x20 && text.charCodeAt(j) <= 0x2f) j += 1;
  if (j < len && text.charCodeAt(j) >= 0x40 && text.charCodeAt(j) <= 0x7e) j += 1;
  return j;
}

/** Strip ANSI SGR/CSI/OSC terminal escape sequences from tool output or progress text. */
export function stripAnsi(text: string): string {
  if (!text.includes("\u001b") && !text.includes("\u009b")) {
    return text;
  }

  let out = "";
  let chunkStart = 0;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const code = text.charCodeAt(i);
    if (code === 0x9b) {
      out += text.slice(chunkStart, i);
      i = skipCsi(text, i + 1);
      chunkStart = i;
      continue;
    }
    if (code === 0x1b && i + 1 < len) {
      const next = text.charCodeAt(i + 1);
      if (next === 0x5b) {
        out += text.slice(chunkStart, i);
        i = skipCsi(text, i + 2);
        chunkStart = i;
        continue;
      }
      if (next === 0x5d) {
        out += text.slice(chunkStart, i);
        let j = i + 2;
        while (j < len) {
          const c = text.charCodeAt(j);
          if (c === 0x07) {
            j += 1;
            break;
          }
          if (c === 0x1b && j + 1 < len && text.charCodeAt(j + 1) === 0x5c) {
            j += 2;
            break;
          }
          j += 1;
        }
        i = j;
        chunkStart = i;
        continue;
      }
    }
    i += 1;
  }

  return chunkStart === 0 ? text : out + text.slice(chunkStart);
}

/**
 * Normalize progress text for a single-line activity summary by stripping ANSI codes and
 * picking the latest non-empty line.
 */
export function formatProgressPreviewLine(progress: string): string {
  const cleaned = stripAnsi(progress).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = cleaned
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.at(-1) ?? "";
}

export type ParsedActivityPayload =
  | {
      kind: "json";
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

/**
 * Detect valid JSON objects/arrays in tool `argsPreview` or `summary` text—including MCP responses
 * prefixed with a single bracketed metadata line like `[host=baja server=mac_host]\n{...}`.
 * Always strips ANSI escape sequences first.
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
    }
  }

  return { kind: "text", text: cleaned };
}

export interface GroupedActivityStep {
  step: ActivityStep;
  children: ActivityStep[];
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
