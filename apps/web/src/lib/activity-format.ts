import { stripAnsi } from "./activity-preview";
import type { ActivityStep } from "./timeline";

export { formatProgressPreviewLine, stripAnsi } from "./activity-preview";

const BRACKET_HEADER_RE = /^\[[^\]\r\n]+\]$/;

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
