import type { UsageBudget, UsageGroup, UsageSummaryResponse } from "@unharness/protocol";
import { memo, useEffect, useReducer, useRef, useState } from "react";
import { UspApiError } from "../lib/api-error";
import { formatCostUsd, formatTokenCount } from "../lib/run-inspector";
import {
  budgetFraction,
  fetchUsageSummary,
  formatBudgetAmount,
  formatUsageDimension,
  getCachedUsageSummary,
  getDayBarFractions,
  getUsageColumns,
  totalTokens,
  USAGE_RANGES,
  type UsageRangeDays,
} from "../lib/usage";
import { CacheHitCard, InspectorSheet, SegmentedTabs } from "./InspectorSheet";

export interface UsageBackend {
  backendId: string;
  origin: string;
  displayName: string;
}

export interface UsageSheetProps {
  open: boolean;
  visualState?: "open" | "closed";
  /** Backends advertising `usage_summary` with `read` scope; never empty. */
  backends: readonly UsageBackend[];
  initialBackendId?: string;
  onSelectSession: (sessionId: string, backendId: string) => void;
  onUnauthorized?: (backendId: string) => void;
  onClose: () => void;
}

const DEFAULT_RANGE: UsageRangeDays = 7;
const RANGE_ITEMS = USAGE_RANGES.map((range) => ({ id: String(range.days), label: range.label }));

function formatShortDate(date: string): string {
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return date;
  return new Date(ms).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}

function Headline({ summary }: { summary: UsageSummaryResponse }) {
  const totals = summary.totals;
  if (!totals) return null;
  const tokens = totalTokens(totals);
  const facts: string[] = [];
  if (totals.runs !== undefined) {
    facts.push(`${formatTokenCount(totals.runs)} ${totals.runs === 1 ? "run" : "runs"}`);
  }
  if (tokens !== undefined && totals.cost_usd !== undefined) {
    facts.push(`${formatTokenCount(tokens)} tok`);
  }
  const headline =
    totals.cost_usd !== undefined
      ? formatCostUsd(totals.cost_usd)
      : tokens !== undefined
        ? `${formatTokenCount(tokens)} tok`
        : null;
  if (headline === null && facts.length === 0) return null;
  return (
    <div data-testid="usage-headline" className="flex flex-col gap-0.5">
      {headline !== null ? (
        <span
          data-testid="usage-headline-cost"
          className="text-3xl font-semibold tabular-nums text-[var(--text-primary)]"
        >
          {headline}
        </span>
      ) : null}
      {facts.length > 0 ? (
        <span className="text-xs tabular-nums text-[var(--text-muted)]">{facts.join(" · ")}</span>
      ) : null}
    </div>
  );
}

function BudgetBar({ budget }: { budget: UsageBudget }) {
  const fraction = budgetFraction(budget);
  const over = budget.limit > 0 && budget.used >= budget.limit;
  const resets = budget.resets_at ? new Date(budget.resets_at) : null;
  return (
    <div
      data-testid="usage-budget"
      data-budget-key={budget.key}
      title={
        resets && Number.isFinite(resets.getTime())
          ? `Resets ${resets.toLocaleString()}`
          : undefined
      }
      className="flex flex-col gap-1.5"
    >
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="truncate font-medium text-[var(--text-secondary)]">{budget.key}</span>
        <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
          {formatBudgetAmount(budget.unit, budget.used)} /{" "}
          {formatBudgetAmount(budget.unit, budget.limit)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={budget.key}
        aria-valuenow={Math.round(fraction * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]"
      >
        <div
          className={`h-full rounded-full ${over ? "bg-[var(--status-danger)]" : "bg-[var(--accent)]"}`}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
    </div>
  );
}

function DayStrip({ days }: { days: NonNullable<UsageSummaryResponse["days"]> }) {
  const fractions = getDayBarFractions(days);
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return null;
  return (
    <div data-testid="usage-days" className="flex flex-col gap-1">
      <div role="img" aria-label="Daily usage" className="flex h-16 items-end gap-px">
        {days.map((day, index) => {
          const fraction = fractions[index] ?? 0;
          const value =
            day.cost_usd !== undefined
              ? formatCostUsd(day.cost_usd)
              : `${formatTokenCount(totalTokens(day) ?? 0)} tok`;
          return (
            <div
              key={day.date}
              data-testid="usage-day"
              data-date={day.date}
              title={`${formatShortDate(day.date)} · ${value}`}
              className="flex h-full min-w-0 flex-1 items-end"
            >
              <div
                className={`w-full rounded-sm ${fraction > 0 ? "bg-[var(--accent)]" : "bg-[var(--surface-subtle)]"}`}
                style={{ height: fraction > 0 ? `${Math.max(fraction * 100, 4)}%` : "2px" }}
              />
            </div>
          );
        })}
      </div>
      <div className="flex justify-between text-[11px] tabular-nums text-[var(--text-muted)]">
        <span>{formatShortDate(first.date)}</span>
        <span>{formatShortDate(last.date)}</span>
      </div>
    </div>
  );
}

function GroupTable({
  group,
  onSelectSession,
}: {
  group: UsageGroup;
  onSelectSession: (sessionId: string) => void;
}) {
  const columns = getUsageColumns(group);
  const gridTemplateColumns = `minmax(0,1fr) repeat(${columns.length}, auto)`;
  return (
    <section
      data-testid="usage-group"
      data-dimension={group.dimension}
      className="flex flex-col gap-1.5"
    >
      <h3 className="flex items-baseline gap-1.5 px-1 text-xs font-medium text-[var(--text-secondary)]">
        {formatUsageDimension(group.dimension)}
        {group.from ? (
          <span className="font-normal text-[var(--text-muted)]">
            since {formatShortDate(group.from)}
          </span>
        ) : null}
      </h3>
      <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-xs">
        {columns.length > 0 ? (
          <div
            className="grid gap-x-3 border-b border-[var(--border-subtle)] px-3.5 py-1.5 text-[11px] text-[var(--text-muted)]"
            style={{ gridTemplateColumns }}
          >
            <span />
            {columns.map((column) => (
              <span key={column.id} className="text-right">
                {column.label}
              </span>
            ))}
          </div>
        ) : null}
        <div className="divide-y divide-[var(--border-subtle)]">
          {group.rows.map((row) => {
            const cells = (
              <>
                <span className="min-w-0 truncate text-[var(--text-primary)]" title={row.key}>
                  {row.label || row.key}
                </span>
                {columns.map((column) => (
                  <span
                    key={column.id}
                    className="text-right font-mono tabular-nums text-[var(--text-secondary)]"
                  >
                    {column.value(row) ?? ""}
                  </span>
                ))}
              </>
            );
            const className = "grid min-h-10 items-center gap-x-3 px-3.5 py-2 text-left";
            const sessionId = row.session_id;
            return sessionId ? (
              <button
                key={row.key}
                type="button"
                data-testid="usage-row"
                data-session-id={sessionId}
                onClick={() => onSelectSession(sessionId)}
                className={`${className} state-transition w-full hover:bg-[var(--surface-subtle)]`}
                style={{ gridTemplateColumns }}
              >
                {cells}
              </button>
            ) : (
              <div
                key={row.key}
                data-testid="usage-row"
                className={className}
                style={{ gridTemplateColumns }}
              >
                {cells}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function UsageSummaryView({
  summary,
  onSelectSession,
}: {
  summary: UsageSummaryResponse;
  onSelectSession: (sessionId: string) => void;
}) {
  const budgets = summary.budgets ?? [];
  const days = summary.days ?? [];
  return (
    <>
      <Headline summary={summary} />
      {budgets.length > 0 ? (
        <div data-testid="usage-budgets" className="flex flex-col gap-3">
          {budgets.map((budget) => (
            <BudgetBar key={budget.key} budget={budget} />
          ))}
        </div>
      ) : null}
      {days.length > 1 ? <DayStrip days={days} /> : null}
      {summary.totals ? <CacheHitCard usage={summary.totals} /> : null}
      {(summary.groups ?? [])
        .filter((group) => group.rows.length > 0)
        .map((group, index) => (
          <GroupTable
            // Dimensions are open strings and may repeat, so the backend's ranking is the key.
            key={`${index}:${group.dimension}`}
            group={group}
            onSelectSession={onSelectSession}
          />
        ))}
    </>
  );
}

export const UsageSheet = memo(function UsageSheet({
  open,
  visualState,
  backends,
  initialBackendId,
  onSelectSession,
  onUnauthorized,
  onClose,
}: UsageSheetProps) {
  const [selectedBackendId, setSelectedBackendId] = useState(
    () => initialBackendId ?? backends[0]?.backendId ?? "",
  );
  const backend =
    backends.find((candidate) => candidate.backendId === selectedBackendId) ?? backends[0];
  const [days, setDays] = useState<UsageRangeDays>(DEFAULT_RANGE);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // One request per backend and range while the sheet is open; no polling.
  const requestedRef = useRef(new Set<string>());
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  const backendId = backend?.backendId ?? "";
  const origin = backend?.origin ?? "";
  const key = `${backendId}:${days}`;

  useEffect(() => {
    if (!backendId || requestedRef.current.has(key)) return;
    requestedRef.current.add(key);
    const controller = new AbortController();
    let settled = false;
    setLoadingKey(key);
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _cleared, ...rest } = prev;
      return rest;
    });
    void fetchUsageSummary(origin, backendId, days, { signal: controller.signal })
      .then(() => {
        settled = true;
        if (controller.signal.aborted) return;
        setLoadingKey((current) => (current === key ? null : current));
        rerender();
      })
      .catch((err: unknown) => {
        settled = true;
        if (controller.signal.aborted) return;
        setLoadingKey((current) => (current === key ? null : current));
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorizedRef.current?.(backendId);
        }
        const message =
          err instanceof UspApiError && err.status === 501
            ? "Usage unavailable"
            : err instanceof Error
              ? err.message
              : "Failed to load usage";
        setErrors((prev) => ({ ...prev, [key]: message }));
      });
    return () => {
      if (settled) return;
      controller.abort();
      // An interrupted request did not count; let the next visit to this range ask again.
      requestedRef.current.delete(key);
    };
  }, [backendId, origin, days, key, attempt]);

  const summary = backendId ? getCachedUsageSummary(backendId, days) : undefined;
  const error = errors[key];
  const loading = loadingKey === key;

  const handleRetry = () => {
    requestedRef.current.delete(key);
    setAttempt((n) => n + 1);
  };

  return (
    <InspectorSheet
      open={open}
      visualState={visualState}
      label="Usage"
      testIdPrefix="usage"
      focusKey="usage"
      bodyTestId="usage-body"
      onClose={onClose}
      header={
        <SegmentedTabs
          items={RANGE_ITEMS}
          value={String(days)}
          label="Usage range"
          testIdPrefix="usage-range"
          role="radio"
          onChange={(id) => setDays(Number(id) as UsageRangeDays)}
        />
      }
    >
      <div
        data-testid="usage-content"
        data-backend-id={backendId}
        data-days={days}
        data-refreshing={loading && summary ? "true" : undefined}
        className="flex flex-col gap-5 p-4"
      >
        {backends.length > 1 ? (
          <div className="-mx-4 overflow-x-auto px-4">
            <SegmentedTabs
              items={backends.map((candidate) => ({
                id: candidate.backendId,
                label: candidate.displayName,
              }))}
              value={backendId}
              label="Backend"
              testIdPrefix="usage-backend"
              role="radio"
              onChange={setSelectedBackendId}
            />
          </div>
        ) : null}
        {summary ? (
          <UsageSummaryView
            summary={summary}
            onSelectSession={(sessionId) => onSelectSession(sessionId, backendId)}
          />
        ) : error ? (
          <div
            data-testid="usage-error"
            className="flex flex-col items-center justify-center gap-3 py-12 text-center text-sm text-[var(--text-muted)]"
          >
            <span>{error}</span>
            <button
              type="button"
              data-testid="usage-retry"
              onClick={handleRetry}
              className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
            >
              Retry
            </button>
          </div>
        ) : (
          <div role="status" data-testid="usage-loading" className="flex flex-col gap-3">
            <div className="h-9 w-32 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
            <div className="h-16 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
            <div className="h-24 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
          </div>
        )}
      </div>
    </InspectorSheet>
  );
});
