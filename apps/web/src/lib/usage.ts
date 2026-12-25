import {
  type UsageBudget,
  type UsageGroup,
  type UsageGroupRow,
  type UsageSummaryResponse,
  UsageSummaryResponseSchema,
  type UspAuth,
  type WellKnownUsageDimension,
} from "@unharness/protocol";
import { buildHomeEndpoint, type FetchLike, readProblem } from "./api";
import { UspApiError } from "./api-error";
import { buildAuthRequestInit, resolveRequestAuth } from "./auth";
import { formatCostUsd, formatDurationCompact, formatTokenCount } from "./run-inspector";

export const USAGE_RANGES = [
  { days: 1, label: "Today" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
] as const;
export type UsageRangeDays = (typeof USAGE_RANGES)[number]["days"];

// Last response per backend and range for this page lifetime, so reopening renders at once
// while the refetch runs. Never persisted: it is private metadata.
const lastSummaries = new Map<string, UsageSummaryResponse>();

function cacheKey(backendId: string, days: number): string {
  return `${backendId}\u0000${days}`;
}

export function getCachedUsageSummary(
  backendId: string,
  days: number,
): UsageSummaryResponse | undefined {
  return lastSummaries.get(cacheKey(backendId, days));
}

export async function fetchUsageSummary(
  origin: string,
  backendId: string,
  days: number,
  options?: { signal?: AbortSignal; fetchFn?: FetchLike; auth?: UspAuth },
): Promise<UsageSummaryResponse> {
  const fetchFn = options?.fetchFn ?? fetch;
  const url = buildHomeEndpoint(origin, `/usage?days=${days}`);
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
      problem?.code ?? "usage_summary_failed",
      problem?.detail ?? problem?.title ?? `Usage request failed (HTTP ${response.status})`,
      problem,
    );
  }

  const json: unknown = await response.json();
  const parsed = UsageSummaryResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new UspApiError(502, "invalid_response", "Invalid /usage payload from backend");
  }
  lastSummaries.set(cacheKey(backendId, days), parsed.data);
  return parsed.data;
}

const DIMENSION_TITLES: Record<WellKnownUsageDimension, string> = {
  caller: "Callers",
  model: "Models",
  session: "Sessions",
  tool: "Tools",
};

export function formatUsageDimension(dimension: string): string {
  return Object.hasOwn(DIMENSION_TITLES, dimension)
    ? DIMENSION_TITLES[dimension as WellKnownUsageDimension]
    : dimension;
}

export function formatBudgetAmount(unit: string, value: number): string {
  if (unit === "usd") return formatCostUsd(value);
  if (unit === "seconds") return formatDurationCompact(value * 1000);
  return `${Number.isInteger(value) ? value : value.toFixed(2)} ${unit}`;
}

/** Used fraction of a budget, clamped to `[0, 1]`; `0` when the limit is not positive. */
export function budgetFraction(budget: UsageBudget): number {
  if (!(budget.limit > 0) || !Number.isFinite(budget.used)) return 0;
  return Math.min(1, Math.max(0, budget.used / budget.limit));
}

export function totalTokens(row: {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
}): number | undefined {
  const fields = [
    row.input_tokens,
    row.output_tokens,
    row.cache_read_tokens,
    row.cache_write_tokens,
  ].filter((value): value is number => value !== undefined);
  return fields.length > 0 ? fields.reduce((sum, value) => sum + value, 0) : undefined;
}

export interface UsageColumn {
  id: "cost" | "tokens" | "calls" | "errors" | "p95";
  label: string;
  value: (row: UsageGroupRow) => string | undefined;
}

const USAGE_COLUMNS: readonly UsageColumn[] = [
  {
    id: "cost",
    label: "Cost",
    value: (row) => (row.cost_usd !== undefined ? formatCostUsd(row.cost_usd) : undefined),
  },
  {
    id: "tokens",
    label: "Tokens",
    value: (row) => {
      const tokens = totalTokens(row);
      return tokens !== undefined ? formatTokenCount(tokens) : undefined;
    },
  },
  {
    id: "calls",
    label: "Calls",
    value: (row) => (row.calls !== undefined ? formatTokenCount(row.calls) : undefined),
  },
  {
    id: "errors",
    label: "Errors",
    value: (row) => (row.errors !== undefined ? formatTokenCount(row.errors) : undefined),
  },
  {
    id: "p95",
    label: "p95",
    value: (row) => (row.p95_ms !== undefined ? formatDurationCompact(row.p95_ms) : undefined),
  },
];

/** Columns any row in the group reports, so every dimension (known or not) renders the same way. */
export function getUsageColumns(group: UsageGroup): UsageColumn[] {
  return USAGE_COLUMNS.filter((column) =>
    group.rows.some((row) => column.value(row) !== undefined),
  );
}

/** Per-day bar heights as fractions of the busiest day, by cost when reported, else tokens. */
export function getDayBarFractions(days: UsageSummaryResponse["days"]): number[] {
  const list = days ?? [];
  const byCost = list.some((day) => day.cost_usd !== undefined);
  const values = list.map((day) => (byCost ? (day.cost_usd ?? 0) : (totalTokens(day) ?? 0)));
  const max = Math.max(0, ...values);
  return values.map((value) => (max > 0 ? Math.max(0, value) / max : 0));
}
