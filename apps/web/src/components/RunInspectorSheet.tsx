import type { RunTraceResponse, RunTraceSpanStatus, RunUsage } from "@unharness/protocol";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "../lib/a11y";
import { UspApiError } from "../lib/api-error";
import { decodeArtifactText, fetchArtifactBody } from "../lib/artifacts";
import { formatByteSize } from "../lib/format";
import { useEnterTransition } from "../lib/motion";
import {
  buildSpanWaterfall,
  computeCacheHitRatio,
  fetchRunTrace,
  formatCostUsd,
  formatDurationCompact,
  formatSpanKind,
  formatTokenCount,
} from "../lib/run-inspector";
import type { ArtifactRef, RunTelemetry } from "../lib/timeline";
import { DiffView } from "./DiffView";
import { CloseIcon } from "./Icons";

export type RunInspectorTab = "trace" | "usage" | "diffs";

export interface RunInspectorSheetProps {
  open: boolean;
  visualState?: "open" | "closed";
  backendId: string;
  origin: string;
  sessionId: string;
  run: RunTelemetry;
  runTracesSupported: boolean;
  onUnauthorized?: () => void;
  onClose: () => void;
}

function getDefaultTab(run: RunTelemetry, runTracesSupported: boolean): RunInspectorTab {
  if (runTracesSupported) return "trace";
  if (run.usage) return "usage";
  if (run.diffArtifacts.length > 0) return "diffs";
  return "trace";
}

function getStatusBadgeClass(status: RunTraceSpanStatus): string {
  switch (status) {
    case "error":
    case "budget_exceeded":
      return "bg-[var(--status-danger-bg)] text-[var(--status-danger)]";
    case "denied":
    case "canceled":
      return "bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
    default:
      return "bg-[var(--surface-subtle)] text-[var(--text-muted)]";
  }
}

function getBarClass(status: RunTraceSpanStatus, known: boolean): string {
  if (status === "error" || status === "budget_exceeded") {
    return "bg-[var(--status-danger)]";
  }
  if (status === "denied" || status === "canceled") {
    return "bg-[var(--status-warn)]";
  }
  return known ? "bg-[var(--accent)]" : "bg-[var(--text-muted)]";
}

function formatStatusLabel(status: RunTraceSpanStatus): string {
  switch (status) {
    case "budget_exceeded":
      return "budget exceeded";
    default:
      return status;
  }
}

const TraceTabPanel = memo(function TraceTabPanel({
  origin,
  sessionId,
  runId,
  usage,
  runTracesSupported,
  onUnauthorized,
}: {
  origin: string;
  sessionId: string;
  runId: string;
  usage?: RunUsage;
  runTracesSupported: boolean;
  onUnauthorized?: () => void;
}) {
  const [trace, setTrace] = useState<RunTraceResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<{ message: string; retryable: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    if (!runTracesSupported) {
      setTrace(null);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setTrace(null);
    setLoading(true);
    setError(null);

    void fetchRunTrace(origin, sessionId, runId, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setTrace(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoading(false);
        if (err instanceof UspApiError) {
          if (err.status === 401) {
            onUnauthorizedRef.current?.();
          }
          if (err.status === 404 || err.status === 501) {
            setError({ message: "No trace recorded for this run", retryable: false });
            return;
          }
          setError({ message: err.message, retryable: true });
          return;
        }
        setError({
          message: err instanceof Error ? err.message : "Failed to load trace",
          retryable: true,
        });
      });

    return () => {
      controller.abort();
    };
  }, [origin, sessionId, runId, runTracesSupported, attempt]);

  const waterfall = useMemo(() => buildSpanWaterfall(trace?.spans ?? []), [trace]);

  if (!runTracesSupported) {
    return (
      <div
        data-testid="run-inspector-trace-empty"
        className="flex items-center justify-center py-12 text-sm text-[var(--text-muted)]"
      >
        Run traces unavailable
      </div>
    );
  }

  if (loading && !trace) {
    return (
      <div
        role="status"
        data-testid="run-inspector-trace-loading"
        className="flex flex-col gap-2.5 p-4"
      >
        <div className="h-9 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
        <div className="ml-4 h-9 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
        <div className="ml-4 h-9 animate-pulse rounded-xl bg-[var(--surface-subtle)]" />
      </div>
    );
  }

  if (error) {
    return (
      <div
        data-testid="run-inspector-trace-error"
        className="flex flex-col items-center justify-center gap-3 px-4 py-12 text-center text-sm text-[var(--text-muted)]"
      >
        <span>{error.message}</span>
        {error.retryable ? (
          <button
            type="button"
            data-testid="run-inspector-trace-retry"
            onClick={() => setAttempt((n) => n + 1)}
            className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
          >
            Retry
          </button>
        ) : null}
      </div>
    );
  }

  if (!trace || waterfall.nodes.length === 0) {
    return (
      <div
        data-testid="run-inspector-trace-empty"
        className="flex items-center justify-center py-12 text-sm text-[var(--text-muted)]"
      >
        No spans recorded
      </div>
    );
  }

  const runCacheRatio = computeCacheHitRatio(usage);
  const runCachePct = runCacheRatio !== null ? Math.round(runCacheRatio * 100) : null;

  return (
    <div data-testid="trace-waterfall" className="flex flex-col gap-1.5 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1 text-xs text-[var(--text-muted)]">
        <span className="tabular-nums">
          {waterfall.nodes.length} {waterfall.nodes.length === 1 ? "span" : "spans"} ·{" "}
          {formatDurationCompact(waterfall.totalDurationMs)}
          {runCachePct !== null ? (
            <>
              {" "}
              · <span data-testid="trace-cache-ratio">{runCachePct}% cache</span>
            </>
          ) : null}
          {usage?.cost_usd !== undefined ? ` · ${formatCostUsd(usage.cost_usd)}` : null}
        </span>
        {trace.truncated ? (
          <span
            data-testid="trace-truncated-badge"
            className="rounded-md bg-[var(--status-warn-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--status-warn)]"
          >
            Truncated
          </span>
        ) : null}
      </div>

      {waterfall.nodes.map((node) => {
        const kindInfo = formatSpanKind(node.span.kind);
        const indentPx = Math.min(node.depth, 6) * 16;
        const spanTokens =
          (node.span.usage?.input_tokens ?? 0) + (node.span.usage?.output_tokens ?? 0);
        const spanCacheRatio = computeCacheHitRatio(node.span.usage);
        const spanCachePct = spanCacheRatio !== null ? Math.round(spanCacheRatio * 100) : null;

        return (
          <div
            key={node.span.span_id}
            data-testid="trace-span-row"
            data-span-id={node.span.span_id}
            data-span-kind={node.span.kind}
            data-span-known={kindInfo.known ? "true" : "false"}
            data-span-depth={node.depth}
            data-span-status={node.span.status}
            style={indentPx > 0 ? { paddingLeft: `${indentPx}px` } : undefined}
            className="min-w-0"
          >
            <div className="flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span
                    data-testid="trace-span-kind"
                    className={`shrink-0 rounded-md px-1.5 py-0.5 font-mono text-[11px] font-medium ${
                      kindInfo.known
                        ? "bg-[var(--accent-subtle)] text-[var(--accent)]"
                        : "bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
                    }`}
                  >
                    {kindInfo.label}
                  </span>
                  <span
                    title={node.span.name}
                    className="min-w-0 truncate text-xs font-medium text-[var(--text-primary)]"
                  >
                    {node.span.name}
                  </span>
                  {node.span.status !== "ok" ? (
                    <span
                      data-testid="trace-span-status"
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${getStatusBadgeClass(node.span.status)}`}
                    >
                      {formatStatusLabel(node.span.status)}
                      {node.span.error_code ? ` · ${node.span.error_code}` : ""}
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-[var(--text-muted)]">
                  {spanCachePct !== null ? (
                    <span data-testid="trace-span-cache">{spanCachePct}% cache</span>
                  ) : null}
                  {spanTokens > 0 ? <span>{formatTokenCount(spanTokens)} tok</span> : null}
                  {node.span.usage?.cost_usd !== undefined ? (
                    <span>{formatCostUsd(node.span.usage.cost_usd)}</span>
                  ) : null}
                  <span data-testid="trace-span-duration" className="text-[var(--text-secondary)]">
                    {formatDurationCompact(node.span.duration_ms)}
                  </span>
                </div>
              </div>

              <div
                aria-hidden="true"
                className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]"
              >
                <div
                  className={`absolute top-0 bottom-0 rounded-full ${getBarClass(node.span.status, kindInfo.known)}`}
                  style={{
                    left: `${node.offsetPct}%`,
                    width: `${Math.max(node.widthPct, 1.5)}%`,
                  }}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
});

const UsageTabPanel = memo(function UsageTabPanel({ usage }: { usage?: RunUsage }) {
  if (!usage) {
    return (
      <div
        data-testid="run-inspector-usage-empty"
        className="flex items-center justify-center py-12 text-sm text-[var(--text-muted)]"
      >
        No usage reported
      </div>
    );
  }

  const cacheRatio = computeCacheHitRatio(usage);
  const cachePct = cacheRatio !== null ? Math.round(cacheRatio * 100) : null;
  const cacheDenom = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0);

  const metrics: Array<{ label: string; value: string; testId: string }> = [];
  if (usage.cost_usd !== undefined) {
    metrics.push({
      label: "Cost",
      value: formatCostUsd(usage.cost_usd),
      testId: "usage-metric-cost",
    });
  }
  if (usage.duration_ms !== undefined) {
    metrics.push({
      label: "Duration",
      value: formatDurationCompact(usage.duration_ms),
      testId: "usage-metric-duration",
    });
  }
  if (usage.budget_remaining_usd !== undefined) {
    metrics.push({
      label: "Budget remaining",
      value: formatCostUsd(usage.budget_remaining_usd),
      testId: "usage-metric-budget",
    });
  }
  if (usage.model_id) {
    metrics.push({ label: "Model", value: usage.model_id, testId: "usage-metric-model" });
  }
  if (usage.thinking_level) {
    metrics.push({
      label: "Thinking",
      value: usage.thinking_level,
      testId: "usage-metric-thinking",
    });
  }
  if (usage.tool_calls_count !== undefined) {
    metrics.push({
      label: "Tool calls",
      value: String(usage.tool_calls_count),
      testId: "usage-metric-tools",
    });
  }

  const tokenRows: Array<{ label: string; count: number; testId: string }> = [];
  if (usage.input_tokens !== undefined) {
    tokenRows.push({ label: "Input", count: usage.input_tokens, testId: "usage-tokens-input" });
  }
  if (usage.output_tokens !== undefined) {
    tokenRows.push({ label: "Output", count: usage.output_tokens, testId: "usage-tokens-output" });
  }
  if (usage.cache_read_tokens !== undefined) {
    tokenRows.push({
      label: "Cache read",
      count: usage.cache_read_tokens,
      testId: "usage-tokens-cache-read",
    });
  }
  if (usage.cache_write_tokens !== undefined) {
    tokenRows.push({
      label: "Cache write",
      count: usage.cache_write_tokens,
      testId: "usage-tokens-cache-write",
    });
  }
  const totalTokens = tokenRows.reduce((sum, row) => sum + row.count, 0);

  return (
    <div className="flex flex-col gap-4 p-4">
      {cachePct !== null ? (
        <div
          data-testid="usage-cache-ratio"
          className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              Prompt cache hit
            </span>
            <div className="flex items-baseline gap-2 tabular-nums">
              <span className="text-xs text-[var(--text-muted)]">
                {formatTokenCount(usage.cache_read_tokens ?? 0)} / {formatTokenCount(cacheDenom)}
              </span>
              <span
                data-testid="usage-cache-ratio-value"
                className="text-sm font-semibold text-[var(--text-primary)]"
              >
                {cachePct}%
              </span>
            </div>
          </div>
          <div
            role="progressbar"
            aria-label="Prompt cache hit ratio"
            aria-valuenow={cachePct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]"
          >
            <div
              className="h-full rounded-full bg-[var(--accent)]"
              style={{ width: `${cachePct}%` }}
            />
          </div>
        </div>
      ) : null}

      {metrics.length > 0 ? (
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          {metrics.map((item) => (
            <div
              key={item.label}
              data-testid={item.testId}
              className="flex flex-col gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5"
            >
              <dt className="text-[11px] font-medium text-[var(--text-muted)]">{item.label}</dt>
              <dd className="truncate font-mono text-xs font-medium tabular-nums text-[var(--text-primary)]">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {tokenRows.length > 0 ? (
        <div
          data-testid="usage-token-breakdown"
          className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
        >
          <div className="divide-y divide-[var(--border-subtle)]">
            {tokenRows.map((row) => (
              <div
                key={row.label}
                data-testid={row.testId}
                className="flex items-center justify-between px-3.5 py-2 text-xs"
              >
                <span className="text-[var(--text-secondary)]">{row.label}</span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                  {formatTokenCount(row.count)}
                </span>
              </div>
            ))}
            <div className="flex items-center justify-between bg-[var(--surface-subtle)]/50 px-3.5 py-2 text-xs font-medium">
              <span className="text-[var(--text-primary)]">Total</span>
              <span className="font-mono tabular-nums text-[var(--text-primary)]">
                {formatTokenCount(totalTokens)}
              </span>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});

const DiffsTabPanel = memo(function DiffsTabPanel({
  backendId,
  origin,
  diffArtifacts,
  onUnauthorized,
}: {
  backendId: string;
  origin: string;
  diffArtifacts: readonly ArtifactRef[];
  onUnauthorized?: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string>(() => diffArtifacts[0]?.artifactId ?? "");
  const [loadedTexts, setLoadedTexts] = useState<Record<string, string>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selected = useMemo(
    () => diffArtifacts.find((item) => item.artifactId === selectedId) ?? diffArtifacts[0] ?? null,
    [diffArtifacts, selectedId],
  );

  useEffect(() => {
    if (!selected) return;
    if (selected.artifactId !== selectedId) {
      setSelectedId(selected.artifactId);
    }
  }, [selected, selectedId]);

  const cachedText = selected ? loadedTexts[selected.artifactId] : undefined;
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;

  useEffect(() => {
    if (!selected || cachedText !== undefined) {
      setLoadingId(null);
      setErrorMsg(null);
      return;
    }

    const controller = new AbortController();
    setLoadingId(selected.artifactId);
    setErrorMsg(null);

    void fetchArtifactBody(origin, backendId, selected.artifactId, { signal: controller.signal })
      .then(({ entry }) => {
        if (controller.signal.aborted) return;
        const decoded = decodeArtifactText(entry.bytes);
        setLoadedTexts((prev) => ({ ...prev, [selected.artifactId]: decoded }));
        setLoadingId(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadingId(null);
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorizedRef.current?.();
        }
        setErrorMsg(err instanceof Error ? err.message : "Failed to load diff");
      });

    return () => {
      controller.abort();
    };
  }, [selected, cachedText, origin, backendId]);

  if (diffArtifacts.length === 0 || !selected) {
    return (
      <div
        data-testid="run-inspector-diffs-empty"
        className="flex items-center justify-center py-12 text-sm text-[var(--text-muted)]"
      >
        No diffs in this run
      </div>
    );
  }

  const displayText = cachedText ?? selected.inlinePreview;

  return (
    <div className="flex flex-col gap-3 p-3 sm:p-4">
      {diffArtifacts.length > 1 ? (
        <fieldset
          data-testid="run-inspector-diff-switcher"
          aria-label="Run diff artifacts"
          className="flex flex-wrap items-center gap-1.5 border-0 p-0"
        >
          {diffArtifacts.map((art) => {
            const active = art.artifactId === selected.artifactId;
            return (
              <button
                key={art.artifactId}
                type="button"
                data-testid="run-inspector-diff-option"
                data-artifact-id={art.artifactId}
                aria-pressed={active}
                onClick={() => setSelectedId(art.artifactId)}
                className={`state-transition inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs ${
                  active
                    ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="max-w-[14rem] truncate">{art.title}</span>
                {art.byteSize > 0 ? (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {formatByteSize(art.byteSize)}
                  </span>
                ) : null}
              </button>
            );
          })}
        </fieldset>
      ) : null}

      {errorMsg && displayText === undefined ? (
        <div
          data-testid="run-inspector-diff-error"
          className="py-8 text-center text-sm text-[var(--text-muted)]"
        >
          {errorMsg}
        </div>
      ) : displayText !== undefined ? (
        <DiffView text={displayText} artifactId={selected.artifactId} />
      ) : loadingId === selected.artifactId ? (
        <div
          role="status"
          data-testid="run-inspector-diff-loading"
          className="h-32 animate-pulse rounded-xl bg-[var(--surface-subtle)]"
        />
      ) : null}
    </div>
  );
});

export const RunInspectorSheet = memo(function RunInspectorSheet({
  open,
  visualState,
  backendId,
  origin,
  sessionId,
  run,
  runTracesSupported,
  onUnauthorized,
  onClose,
}: RunInspectorSheetProps) {
  const [tab, setTab] = useState<RunInspectorTab>(() => getDefaultTab(run, runTracesSupported));
  const containerRef = useRef<HTMLDivElement | null>(null);
  const targetVisualState = visualState ?? (open ? "open" : "closed");
  const effectiveVisualState = useEnterTransition(targetVisualState);

  useEffect(() => {
    setTab(getDefaultTab(run, runTracesSupported));
  }, [run.runId, runTracesSupported]);

  useFocusTrap(containerRef, { active: open, focusKey: open ? run.runId : "closed" });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  const tabs: Array<{ id: RunInspectorTab; label: string; count?: number }> = [
    { id: "trace", label: "Trace" },
    { id: "usage", label: "Usage" },
    {
      id: "diffs",
      label: "Diffs",
      count: run.diffArtifacts.length > 0 ? run.diffArtifacts.length : undefined,
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Run inspector"
      data-testid="run-inspector-sheet"
      data-run-id={run.runId}
      data-state={effectiveVisualState}
      className={`fixed inset-0 z-50 flex items-end justify-center overflow-clip sm:items-start sm:px-4 sm:pt-[10vh] ${
        open ? "" : "pointer-events-none"
      }`}
    >
      <button
        type="button"
        data-no-touch-press="true"
        data-testid="run-inspector-backdrop"
        data-state={effectiveVisualState}
        aria-label="Close run inspector"
        onClick={handleClose}
        className="sheet-backdrop fixed inset-0 touch-none overscroll-none bg-black/45"
      />
      <div
        ref={containerRef}
        tabIndex={-1}
        data-state={effectiveVisualState}
        className="responsive-sheet-panel relative z-10 flex max-h-[85dvh] w-full max-w-full flex-col overflow-hidden rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl pb-[env(safe-area-inset-bottom)] sm:h-[min(74dvh,38rem)] sm:max-h-[80dvh] sm:max-w-2xl sm:rounded-2xl sm:pb-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <div
            role="tablist"
            aria-label="Run inspector tabs"
            className="inline-flex items-center rounded-xl bg-[var(--surface-canvas)] p-0.5 ring-1 ring-[var(--border-subtle)]"
          >
            {tabs.map((item) => {
              const selected = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  data-testid={`run-inspector-tab-${item.id}`}
                  aria-selected={selected}
                  onClick={() => setTab(item.id)}
                  className={`state-transition rounded-lg px-2.5 py-1 text-sm font-medium ${
                    selected
                      ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                  {item.count !== undefined ? (
                    <span className="ml-1 font-normal text-[var(--text-muted)]">
                      ({item.count})
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-label="Close run inspector"
            data-testid="run-inspector-close"
            onClick={handleClose}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon />
          </button>
        </div>

        <div
          role="tabpanel"
          data-testid={`run-inspector-panel-${tab}`}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {tab === "trace" ? (
            <TraceTabPanel
              origin={origin}
              sessionId={sessionId}
              runId={run.runId}
              usage={run.usage}
              runTracesSupported={runTracesSupported}
              onUnauthorized={onUnauthorized}
            />
          ) : tab === "usage" ? (
            <UsageTabPanel usage={run.usage} />
          ) : (
            <DiffsTabPanel
              backendId={backendId}
              origin={origin}
              diffArtifacts={run.diffArtifacts}
              onUnauthorized={onUnauthorized}
            />
          )}
        </div>
      </div>
    </div>
  );
});
