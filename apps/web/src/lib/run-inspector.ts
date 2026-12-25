import {
  type RunTraceResponse,
  RunTraceResponseSchema,
  type RunTraceSpan,
  type RunUsage,
  type UspAuth,
  type WellKnownRunTraceSpanKind,
} from "@unharness/protocol";
import { buildHomeEndpoint, type FetchLike, readProblem } from "./api";
import { UspApiError } from "./api-error";
import { buildAuthRequestInit, resolveRequestAuth } from "./auth";

const WELL_KNOWN_KIND_LABELS: Record<WellKnownRunTraceSpanKind, string> = {
  chat: "LLM",
  execute_tool: "Tool",
  invoke_agent: "Subagent",
  generate_content: "Generate",
  text_completion: "Completion",
  embeddings: "Embeddings",
  create_agent: "Create agent",
};

export interface SpanKindDisplay {
  label: string;
  known: boolean;
}

/**
 * Format a `RunTraceSpan.kind` for display.
 * Well-known OpenTelemetry GenAI kinds map to short human labels; unknown/custom
 * kinds render generically with their raw kind string instead of failing.
 */
export function formatSpanKind(kind: string): SpanKindDisplay {
  if (Object.hasOwn(WELL_KNOWN_KIND_LABELS, kind)) {
    return {
      label: WELL_KNOWN_KIND_LABELS[kind as WellKnownRunTraceSpanKind],
      known: true,
    };
  }
  return { label: kind, known: false };
}

export interface SpanWaterfallNode {
  span: RunTraceSpan;
  depth: number;
  offsetPct: number;
  widthPct: number;
}

export interface SpanWaterfallResult {
  nodes: SpanWaterfallNode[];
  totalDurationMs: number;
}

/**
 * Build a chronologically ordered, depth-indented waterfall list from a flat
 * `RunTraceSpan[]` response. Orphaned `parent_span_id` references promote to
 * root depth and parent cycles are broken safely so no span is ever dropped.
 */
export function buildSpanWaterfall(spans: readonly RunTraceSpan[]): SpanWaterfallResult {
  if (spans.length === 0) {
    return { nodes: [], totalDurationMs: 0 };
  }

  const indexById = new Map<string, number>();
  const startMsByIdx: number[] = [];
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    if (!indexById.has(span.span_id)) {
      indexById.set(span.span_id, i);
    }
    const parsed = Date.parse(span.started_at);
    const startMs = Number.isFinite(parsed) ? parsed : 0;
    startMsByIdx[i] = startMs;
    const endMs = startMs + Math.max(0, span.duration_ms);
    if (startMs < minStart) minStart = startMs;
    if (endMs > maxEnd) maxEnd = endMs;
  }

  if (!Number.isFinite(minStart)) minStart = 0;
  if (!Number.isFinite(maxEnd) || maxEnd < minStart) maxEnd = minStart;
  const totalDurationMs = Math.max(0, maxEnd - minStart);

  const childrenByParentIdx = new Map<number, number[]>();
  const rootIndices: number[] = [];

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i];
    if (!span) continue;
    const parentId = span.parent_span_id;
    const parentIdx =
      parentId !== undefined && parentId !== span.span_id ? indexById.get(parentId) : undefined;
    if (parentIdx === undefined) {
      rootIndices.push(i);
    } else {
      const list = childrenByParentIdx.get(parentIdx) ?? [];
      list.push(i);
      childrenByParentIdx.set(parentIdx, list);
    }
  }

  const compareIndices = (a: number, b: number): number => {
    const diff = (startMsByIdx[a] ?? 0) - (startMsByIdx[b] ?? 0);
    return diff !== 0 ? diff : a - b;
  };

  rootIndices.sort(compareIndices);
  for (const list of childrenByParentIdx.values()) {
    list.sort(compareIndices);
  }

  const nodes: SpanWaterfallNode[] = [];
  const visited = new Set<number>();

  const visit = (idx: number, depth: number): void => {
    if (visited.has(idx)) return;
    visited.add(idx);
    const span = spans[idx];
    if (!span) return;
    const startMs = startMsByIdx[idx] ?? minStart;
    const offsetPct =
      totalDurationMs > 0
        ? Math.min(100, Math.max(0, ((startMs - minStart) / totalDurationMs) * 100))
        : 0;
    const rawWidthPct =
      totalDurationMs > 0 ? (Math.max(0, span.duration_ms) / totalDurationMs) * 100 : 100;
    const widthPct = Math.min(100 - offsetPct, Math.max(0, rawWidthPct));

    nodes.push({ span, depth, offsetPct, widthPct });

    const children = childrenByParentIdx.get(idx);
    if (children) {
      for (const childIdx of children) {
        visit(childIdx, depth + 1);
      }
    }
  };

  for (const rootIdx of rootIndices) {
    visit(rootIdx, 0);
  }

  // Fallback for any disconnected cycle so no span is silently omitted.
  for (let i = 0; i < spans.length; i += 1) {
    if (!visited.has(i)) {
      visit(i, 0);
    }
  }

  return { nodes, totalDurationMs };
}

/**
 * Prompt-cache hit ratio per `docs/roadmap-2027.md` §3:
 * `cache_read_tokens / (input_tokens + cache_read_tokens)`.
 */
export function computeCacheHitRatio(
  usage?: Pick<RunUsage, "input_tokens" | "cache_read_tokens">,
): number | null {
  if (!usage || usage.cache_read_tokens === undefined) return null;
  const denom = (usage.input_tokens ?? 0) + usage.cache_read_tokens;
  if (denom <= 0) return null;
  return usage.cache_read_tokens / denom;
}

export function formatDurationCompact(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0ms";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const totalSeconds = Math.round(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
}

export function formatCostUsd(usd: number): string {
  if (!Number.isFinite(usd)) return "$0";
  const sign = usd < 0 ? "-" : "";
  const abs = Math.abs(usd);
  if (abs === 0) return "$0";
  if (abs >= 1) return `${sign}$${abs.toFixed(2)}`;
  if (abs >= 0.01) return `${sign}$${abs.toFixed(3).replace(/0$/, "")}`;
  return `${sign}$${abs.toFixed(4).replace(/0+$/, "")}`;
}

export function formatTokenCount(count: number): string {
  return Math.max(0, Math.round(count)).toLocaleString("en-US");
}

export async function fetchRunTrace(
  origin: string,
  sessionId: string,
  runId: string,
  options?: { signal?: AbortSignal; fetchFn?: FetchLike; auth?: UspAuth },
): Promise<RunTraceResponse> {
  const fetchFn = options?.fetchFn ?? fetch;
  const url = buildHomeEndpoint(
    origin,
    `/sessions/${encodeURIComponent(sessionId)}/runs/${encodeURIComponent(runId)}/trace`,
  );
  const { credentials, headers } = buildAuthRequestInit(resolveRequestAuth(origin, options?.auth), {
    Accept: "application/json",
  });
  const response = await fetchFn(url, {
    method: "GET",
    credentials,
    headers,
    signal: options?.signal,
  });

  if (!response.ok) {
    const problem = await readProblem(response);
    throw new UspApiError(
      response.status,
      problem?.code ?? "run_trace_failed",
      problem?.detail ?? problem?.title ?? `Run trace request failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = RunTraceResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /trace payload from backend");
  }
  return parsed.data;
}
