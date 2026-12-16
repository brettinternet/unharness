import { memo, useState } from "react";
import { useAnimatedPresence } from "../lib/motion";
import {
  type ActivityRow,
  type ActivityStep,
  type ArtifactRef,
  formatDurationMs,
} from "../lib/timeline";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

function getStepDuration(step: ActivityStep): string | null {
  if (!step.startedAt || !step.completedAt) return null;
  const start = Date.parse(step.startedAt);
  const end = Date.parse(step.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return formatDurationMs(end - start);
}

function hasStepDetail(step: ActivityStep, onOpenArtifact?: unknown): boolean {
  const d = step.detail;
  if (!d) return false;
  return Boolean(
    d.thinkingText ||
      d.argsPreview ||
      d.progress ||
      d.summary ||
      d.name ||
      d.model ||
      (d.artifactId && onOpenArtifact),
  );
}

function renderStepDetail(
  step: ActivityStep,
  artifacts?: Record<string, ArtifactRef>,
  onOpenArtifact?: (artifact: ArtifactRef) => void,
) {
  const detail = step.detail;
  if (!detail) return null;

  return (
    <div
      data-activity-step-detail={step.id}
      className="space-y-1.5 bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]"
    >
      {detail.thinkingText ? (
        <MarkdownContent text={detail.thinkingText} className="activity-thinking-prose" />
      ) : null}
      {detail.name ? <div className="font-mono text-[var(--text-muted)]">{detail.name}</div> : null}
      {detail.model ? (
        <div className="font-mono text-[var(--text-muted)]">{detail.model}</div>
      ) : null}
      {detail.argsPreview ? (
        <pre className="overflow-x-auto rounded-lg bg-[var(--surface-subtle)] p-2 font-mono text-xs text-[var(--text-primary)]">
          {detail.argsPreview}
        </pre>
      ) : null}
      {detail.progress ? (
        <div className="text-[var(--text-secondary)]">{detail.progress}</div>
      ) : null}
      {detail.summary ? (
        <div className="whitespace-pre-wrap break-words text-[var(--text-primary)]">
          {detail.summary}
        </div>
      ) : null}
      {detail.artifactId && onOpenArtifact ? (
        <div>
          <button
            type="button"
            onClick={() => {
              const id = detail.artifactId;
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
            Open {artifacts?.[detail.artifactId]?.title ?? detail.artifactId}
          </button>
        </div>
      ) : null}
    </div>
  );
}

const ActivityStepItem = memo(function ActivityStepItem({
  step,
  artifacts,
  onOpenArtifact,
}: {
  step: ActivityStep;
  artifacts?: Record<string, ArtifactRef>;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
}) {
  const [open, setOpen] = useState(false);
  const expandable = hasStepDetail(step, onOpenArtifact);
  const detailPresence = useAnimatedPresence(expandable && open);
  const duration = getStepDuration(step);
  const statusLabel =
    step.status === "running" ? "running" : step.status === "ok" ? null : step.status;

  const metaParts: string[] = [];
  if (step.kind === "subagent" && step.detail?.tier) {
    metaParts.push(step.detail.tier);
  }
  if (duration) {
    metaParts.push(duration);
  }
  if (statusLabel) {
    metaParts.push(statusLabel);
  }

  return (
    <li
      data-activity-step={step.kind}
      data-step-status={step.status}
      className="border-t border-[var(--border-subtle)] first:border-t-0"
    >
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => {
          if (expandable) setOpen((prev) => !prev);
        }}
        className="touch-target state-transition flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-sm text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:hover:bg-transparent"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="shrink-0 text-xs text-[var(--text-muted)]">
            {expandable ? (
              open ? (
                <ChevronDownIcon size={12} />
              ) : (
                <ChevronRightIcon size={12} />
              )
            ) : (
              "·"
            )}
          </span>
          <span className="truncate">{step.label}</span>
        </span>
        {metaParts.length > 0 ? (
          <span className="shrink-0 text-xs text-[var(--text-muted)]">{metaParts.join(" · ")}</span>
        ) : null}
      </button>

      {detailPresence.mounted && step.detail ? (
        <div
          className="collapse-grid"
          data-state={expandable && open && detailPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            {renderStepDetail(step, artifacts, onOpenArtifact)}
          </div>
        </div>
      ) : null}
    </li>
  );
});

export interface ActivityLineProps {
  row: ActivityRow;
  artifacts?: Record<string, ArtifactRef>;
  searchActive?: boolean;
  searchHighlighted?: boolean;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  defaultExpanded?: boolean;
}

export const ActivityLine = memo(function ActivityLine({
  row,
  artifacts,
  searchActive,
  searchHighlighted,
  onOpenArtifact,
  defaultExpanded = false,
}: ActivityLineProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const singleStep = row.steps.length === 1 ? row.steps[0] : undefined;
  const expandable = singleStep ? hasStepDetail(singleStep, onOpenArtifact) : row.steps.length > 0;
  const isExpanded = expandable && expanded;
  const stepsPresence = useAnimatedPresence(isExpanded);

  return (
    <div
      data-row-kind="activity"
      data-row-key={row.key}
      data-seq-end={Number.isFinite(row.endSeq) ? row.endSeq : undefined}
      data-activity-active={row.active ? "true" : undefined}
      data-step-count={row.steps.length}
      data-search-match={searchActive ? "active" : undefined}
      data-search-highlighted={searchHighlighted ? "true" : undefined}
      className="thread-row flex flex-col"
    >
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? isExpanded : undefined}
        aria-label={`Activity: ${row.summary}`}
        onClick={() => setExpanded((prev) => !prev)}
        className="touch-target state-transition flex w-full items-center gap-2 rounded-xl px-1 text-left text-xs text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-secondary)] disabled:pointer-events-none"
      >
        <span aria-hidden="true" className="shrink-0">
          {expandable ? (
            isExpanded ? (
              <ChevronDownIcon size={12} />
            ) : (
              <ChevronRightIcon size={12} />
            )
          ) : (
            "·"
          )}
        </span>
        {row.active ? (
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-calm-pulse"
          />
        ) : null}
        <span className="truncate">{row.summary}</span>
      </button>

      {stepsPresence.mounted ? (
        <div
          className="collapse-grid"
          data-state={isExpanded && stepsPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            {singleStep ? (
              <div className="mt-1 overflow-hidden rounded-xl border border-[var(--border-subtle)]">
                {renderStepDetail(singleStep, artifacts, onOpenArtifact)}
              </div>
            ) : (
              <ul
                data-activity-steps="true"
                className="mt-1 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
              >
                {row.steps.map((step) => (
                  <ActivityStepItem
                    key={step.id}
                    step={step}
                    artifacts={artifacts}
                    onOpenArtifact={onOpenArtifact}
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
});
