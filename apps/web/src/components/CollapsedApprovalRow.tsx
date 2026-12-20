import { memo, useMemo, useState } from "react";
import {
  extractBoundArgsFields,
  isPlanApproval,
  isUntrustedProvenance,
  parsePlanApprovalArgs,
  requiresHighRiskConfirmation,
} from "../lib/approvals";
import { useAnimatedPresence } from "../lib/motion";
import { formatFullTimestamp } from "../lib/thread-ergonomics";
import type { ApprovalRow, ArtifactRef } from "../lib/timeline";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons";

export interface CollapsedApprovalRowProps {
  row: ApprovalRow;
  artifacts?: Record<string, ArtifactRef>;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  defaultExpanded?: boolean;
}

export const CollapsedApprovalRow = memo(function CollapsedApprovalRow({
  row,
  artifacts,
  onOpenArtifact,
  defaultExpanded = false,
}: CollapsedApprovalRowProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const detailPresence = useAnimatedPresence(expanded);

  const resolution = row.resolution;
  const resolutionStatus = resolution?.status ?? "resolved";
  const resolutionStatusText =
    resolutionStatus === "expired"
      ? "Expired"
      : resolutionStatus === "withdrawn"
        ? "Withdrawn"
        : "Resolved";

  const statusPillLabel =
    resolutionStatus === "resolved" ? resolution?.optionLabel || "Resolved" : resolutionStatusText;

  const isPlan = isPlanApproval(row.approval);
  const planParse = useMemo(
    () => (isPlan ? parsePlanApprovalArgs(row.approval.args) : null),
    [isPlan, row.approval.args],
  );
  const untrustedProvenance = isUntrustedProvenance(row.approval);
  const isHighRisk = requiresHighRiskConfirmation(row.approval);
  const fields = useMemo(
    () => (isPlan && planParse?.valid ? [] : extractBoundArgsFields(row.approval.args)),
    [isPlan, planParse, row.approval.args],
  );
  const formattedResolvedAt = resolution?.resolvedAt
    ? (formatFullTimestamp(resolution.resolvedAt) ?? resolution.resolvedAt)
    : null;
  const toolOutcome = row.toolOutcome;
  const title = row.approval.title || row.approval.tool_name;

  return (
    <div
      data-row-kind="approval"
      data-row-key={row.key}
      data-approval-id={row.approval.approval_id}
      data-approval-status={resolutionStatus}
      data-seq-end={row.endSeq}
      className="thread-row flex flex-col overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-xs text-[var(--text-secondary)]"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="touch-target state-transition flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-[var(--surface-subtle)]"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
          </span>
          <span className="truncate font-medium text-[var(--text-primary)]">{title}</span>
          {row.approval.host_badge ? (
            <span className="shrink-0 font-mono text-[var(--text-muted)]">
              {row.approval.host_badge}
            </span>
          ) : null}
        </span>
        <span
          data-testid="approval-collapsed-status"
          className="shrink-0 rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 font-medium text-[var(--text-secondary)]"
        >
          {statusPillLabel}
        </span>
      </button>

      {detailPresence.mounted ? (
        <div
          className="collapse-grid"
          data-state={expanded && detailPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            <div
              data-testid="approval-expanded-detail"
              className="flex flex-col gap-2.5 border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 py-2.5 text-xs text-[var(--text-secondary)]"
            >
              {/* Full title & tool name */}
              <div className="flex flex-col gap-0.5">
                <div
                  data-testid="approval-expanded-title"
                  className="break-words text-sm font-semibold leading-[var(--leading-ui)] text-[var(--text-primary)]"
                >
                  {title}
                </div>
                <div
                  data-testid="approval-expanded-tool-name"
                  className="font-mono text-xs text-[var(--text-muted)]"
                >
                  {row.approval.tool_name}
                </div>
              </div>

              {/* Host, risk, and warning badges */}
              {row.approval.host_badge || row.approval.warnings.length > 0 || isHighRisk ? (
                <div data-testid="approval-badges" className="flex flex-wrap items-center gap-1.5">
                  {row.approval.host_badge ? (
                    <span
                      data-testid="approval-host-badge"
                      className="inline-flex shrink-0 items-center rounded-lg border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-2 py-0.5 font-mono text-xs font-semibold whitespace-normal break-words text-[var(--text-primary)]"
                    >
                      host: {row.approval.host_badge}
                    </span>
                  ) : null}
                  {isHighRisk ? (
                    <span
                      data-testid="approval-risk-badge"
                      className="inline-flex shrink-0 items-center rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-2 py-0.5 text-xs font-semibold whitespace-normal break-words text-[var(--attention-fg)]"
                    >
                      HIGH RISK
                    </span>
                  ) : null}
                  {row.approval.warnings.map((warning, idx) => (
                    <span
                      key={`${warning}:${idx}`}
                      data-testid="approval-warning-badge"
                      className="inline-flex shrink-0 items-center rounded-lg bg-[var(--attention)] px-2 py-0.5 text-xs font-bold uppercase tracking-wide whitespace-normal break-words text-white"
                    >
                      {warning}
                    </span>
                  ))}
                </div>
              ) : null}

              {/* Untrusted provenance metadata */}
              {untrustedProvenance ? (
                <div
                  data-testid="approval-provenance-banner"
                  className="flex flex-col gap-1 rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-2.5 py-2 text-xs text-[var(--attention-fg)]"
                >
                  <div className="font-semibold">Untrusted provenance</div>
                  {row.approval.provenance?.sources &&
                  row.approval.provenance.sources.length > 0 ? (
                    <ul className="flex flex-col gap-0.5 font-mono text-xs">
                      {row.approval.provenance.sources.map((source, idx) => (
                        <li key={`${source}:${idx}`} className="break-all">
                          {source}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </div>
              ) : null}

              {/* Bound args */}
              <div
                data-testid="approval-expanded-args"
                className="flex min-w-0 flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-2.5"
              >
                {isPlan && planParse?.valid ? (
                  <>
                    <ol className="flex min-w-0 flex-col gap-2">
                      {planParse.steps.map((step) => (
                        <li
                          key={`${step.index}:${step.toolName}`}
                          className="flex min-w-0 flex-col gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2"
                        >
                          <div className="flex min-w-0 items-center gap-1.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                            <span className="shrink-0 text-[var(--text-muted)]">
                              {step.index + 1}.
                            </span>
                            <span className="min-w-0 [overflow-wrap:anywhere]">
                              {step.toolName}
                            </span>
                          </div>
                          <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                            {step.argsJson}
                          </pre>
                          {step.extrasJson !== null ? (
                            <div className="mt-1 min-w-0 border-t border-[var(--border-subtle)] pt-1">
                              <div className="mb-0.5 font-mono text-[11px] font-medium text-[var(--text-muted)]">
                                step fields
                              </div>
                              <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                                {step.extrasJson}
                              </pre>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                    {planParse.extrasJson !== null ? (
                      <div className="min-w-0 rounded-md border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-2">
                        <div className="mb-0.5 font-mono text-[11px] font-medium text-[var(--text-muted)]">
                          plan fields
                        </div>
                        <pre className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                          {planParse.extrasJson}
                        </pre>
                      </div>
                    ) : null}
                  </>
                ) : null}
                {fields.length > 0 ? (
                  <dl className="flex min-w-0 flex-col gap-1.5">
                    {fields.map((field) => (
                      <div
                        key={field.key}
                        data-arg-field={field.key}
                        className="flex min-w-0 flex-col gap-0.5 border-t border-[var(--border-subtle)] pt-1.5 first:border-t-0 first:pt-0"
                      >
                        <dt className="min-w-0 [overflow-wrap:anywhere] font-mono text-xs text-[var(--text-muted)]">
                          {field.label}
                        </dt>
                        <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-[1.5] text-[var(--text-primary)]">
                          {field.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : isPlan && planParse?.valid ? null : (
                  <div className="font-mono text-xs text-[var(--text-muted)]">{"{}"}</div>
                )}
              </div>

              {/* Resolution metadata */}
              <div
                data-testid="approval-resolution-meta"
                className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--text-muted)]"
              >
                <span
                  data-testid="approval-resolution-status"
                  className="font-medium text-[var(--text-secondary)]"
                >
                  {resolutionStatusText}
                </span>
                {resolution?.optionLabel ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      data-testid="approval-resolution-option"
                      className="font-medium text-[var(--text-primary)]"
                    >
                      {resolution.optionLabel}
                    </span>
                  </>
                ) : null}
                {resolution?.resolvedBy ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span data-testid="approval-resolved-by">by {resolution.resolvedBy}</span>
                  </>
                ) : null}
                {formattedResolvedAt && resolution?.resolvedAt ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <time dateTime={resolution.resolvedAt} data-testid="approval-resolved-at">
                      {formattedResolvedAt}
                    </time>
                  </>
                ) : null}
              </div>

              {/* Linked tool.completed outcome */}
              {toolOutcome ? (
                <div
                  data-testid="approval-tool-outcome"
                  data-outcome-status={toolOutcome.status}
                  className="flex flex-col gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      data-testid="approval-tool-outcome-status"
                      className={`inline-flex items-center rounded-full px-2 py-0.5 font-mono text-xs font-medium ${
                        toolOutcome.status === "ok"
                          ? "bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
                          : "bg-[var(--attention-subtle)] text-[var(--attention-fg)]"
                      }`}
                    >
                      {toolOutcome.status}
                    </span>
                    {toolOutcome.summary ? (
                      <span
                        data-testid="approval-tool-outcome-summary"
                        className="whitespace-pre-wrap break-words text-[var(--text-primary)]"
                      >
                        {toolOutcome.summary}
                      </span>
                    ) : null}
                  </div>
                  {toolOutcome.artifactId && onOpenArtifact ? (
                    <div>
                      <button
                        type="button"
                        data-testid="approval-tool-outcome-artifact"
                        onClick={() => {
                          const id = toolOutcome.artifactId;
                          if (!id) return;
                          const ref = artifacts?.[id] ?? {
                            artifactId: id,
                            title: id,
                            kind: "text" as const,
                            mimeType: "text/plain; charset=utf-8",
                            byteSize: 0,
                          };
                          onOpenArtifact(ref);
                        }}
                        className="touch-target state-transition inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                      >
                        Open {artifacts?.[toolOutcome.artifactId]?.title ?? toolOutcome.artifactId}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
});
