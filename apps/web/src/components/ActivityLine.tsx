import { memo, useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  type ActivityOutcomeChip,
  extractStepOutcomeChips,
  groupActivitySteps,
  parseActivityPayload,
  stripAnsi,
} from "../lib/activity-format";
import { formatByteSize } from "../lib/format";
import { useAnimatedPresence } from "../lib/motion";
import {
  getStoredThinkingVisibility,
  subscribeThinkingVisibility,
  type ThinkingVisibilityPreference,
} from "../lib/theme";
import {
  type ActivityRow,
  type ActivityStep,
  type ActivityStepStatus,
  type ArtifactRef,
  formatActivitySummary,
  formatDurationMs,
} from "../lib/timeline";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { useAppStore } from "../state/store";
import { HighlightedCode } from "./HighlightedCode";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, CopyIcon } from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

const JSON_COLLAPSE_THRESHOLD = 12;
const JSON_COLLAPSE_PREVIEW_LINES = 8;
const TEXT_COLLAPSE_LINE_THRESHOLD = 8;
const TEXT_COLLAPSE_PREVIEW_LINES = 6;
const TEXT_COLLAPSE_CHAR_THRESHOLD = 480;
const TEXT_COLLAPSE_PREVIEW_CHARS = 360;
const MAX_CACHED_SESSIONS = 20;

interface SessionActivityExpansion {
  rows: Map<string, boolean>;
  steps: Map<string, boolean>;
  liveAfterSeq: number | null;
}

const sessionActivityExpansionCache = new Map<string, SessionActivityExpansion>();

function getSessionExpansion(sessionKey: string): SessionActivityExpansion {
  let entry = sessionActivityExpansionCache.get(sessionKey);
  if (entry) {
    sessionActivityExpansionCache.delete(sessionKey);
    sessionActivityExpansionCache.set(sessionKey, entry);
    return entry;
  }
  entry = { rows: new Map(), steps: new Map(), liveAfterSeq: null };
  sessionActivityExpansionCache.set(sessionKey, entry);
  if (sessionActivityExpansionCache.size > MAX_CACHED_SESSIONS) {
    const oldestKey = sessionActivityExpansionCache.keys().next().value;
    if (oldestKey !== undefined) {
      sessionActivityExpansionCache.delete(oldestKey);
    }
  }
  return entry;
}

function readCurrentLiveBaselineSeq(override?: number): number {
  if (override !== undefined) return override;
  const state = useAppStore.getState();
  const activeId = state.activeBackendId ?? state.homeBackendId;
  const backend = activeId ? state.backends[activeId] : undefined;
  if (!backend) return 0;
  return backend.threads[backend.activeSessionId]?.lastSeq ?? 0;
}

function readCachedRowExpanded(
  sessionKey: string | undefined,
  row: ActivityRow,
  liveBaselineSeq: number,
  defaultExpanded: boolean,
): boolean {
  if (!sessionKey) return defaultExpanded;
  const entry = getSessionExpansion(sessionKey);
  if (row.key === "activity:live") {
    const cached = entry.rows.get("activity:live");
    if (cached !== undefined) {
      if (entry.liveAfterSeq !== null && liveBaselineSeq > entry.liveAfterSeq) {
        entry.rows.delete("activity:live");
        entry.liveAfterSeq = null;
        return defaultExpanded;
      }
      return cached;
    }
    return defaultExpanded;
  }
  const direct = entry.rows.get(row.key);
  if (direct !== undefined) {
    return direct;
  }
  const liveCached = entry.rows.get("activity:live");
  if (
    liveCached !== undefined &&
    entry.liveAfterSeq !== null &&
    Number.isFinite(row.startSeq) &&
    row.startSeq > entry.liveAfterSeq
  ) {
    entry.rows.delete("activity:live");
    entry.rows.set(row.key, liveCached);
    entry.liveAfterSeq = null;
    return liveCached;
  }
  return defaultExpanded;
}

function buildInitialOpenStepIds(
  sessionKey: string | undefined,
  defaultOpenStepIds: readonly string[],
): Set<string> {
  const open = new Set<string>(defaultOpenStepIds);
  if (!sessionKey) return open;
  const overrides = getSessionExpansion(sessionKey).steps;
  for (const [stepId, isOpen] of overrides) {
    if (isOpen) {
      open.add(stepId);
    } else {
      open.delete(stepId);
    }
  }
  return open;
}

type TerminalAlertStatus = "error" | "denied" | "canceled";

function isTerminalAlertStatus(status: ActivityStepStatus): status is TerminalAlertStatus {
  return status === "error" || status === "denied" || status === "canceled";
}

const STATUS_BADGE_CLASSES: Record<TerminalAlertStatus, string> = {
  error:
    "border-[var(--callout-caution-border)]/40 bg-[var(--callout-caution-bg)] text-[var(--callout-caution-title)]",
  denied:
    "border-[var(--callout-warning-border)]/40 bg-[var(--callout-warning-bg)] text-[var(--callout-warning-title)]",
  canceled: "border-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
};

const DETAIL_ACCENT_CLASSES: Record<TerminalAlertStatus, string> = {
  error: "border-l-2 border-l-[var(--callout-caution-border)]",
  denied: "border-l-2 border-l-[var(--callout-warning-border)]",
  canceled: "border-l-2 border-l-[var(--border-strong)]",
};

const SUMMARY_BOX_CLASSES: Record<TerminalAlertStatus, string> = {
  error:
    "border-[var(--callout-caution-border)]/35 bg-[var(--callout-caution-bg)] text-[var(--text-primary)]",
  denied:
    "border-[var(--callout-warning-border)]/35 bg-[var(--callout-warning-bg)] text-[var(--text-primary)]",
  canceled: "border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
};

function StepStatusBadge({ status }: { status: TerminalAlertStatus }) {
  return (
    <span
      data-step-status-badge={status}
      className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 text-[11px] font-medium leading-none ${STATUS_BADGE_CLASSES[status]}`}
    >
      {status}
    </span>
  );
}

function StepOutcomeChips({ chips }: { chips: readonly ActivityOutcomeChip[] }) {
  if (chips.length === 0) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {chips.map((chip) => {
        if (chip.kind === "diff") {
          return (
            <span
              key={`diff:${chip.label}`}
              data-activity-outcome-chip="diff"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums"
            >
              {chip.added > 0 ? (
                <span className="text-[var(--diff-add-text)]">+{chip.added}</span>
              ) : null}
              {chip.removed > 0 ? (
                <span className="text-[var(--diff-remove-text)]">-{chip.removed}</span>
              ) : null}
            </span>
          );
        }
        if (chip.kind === "exit_code") {
          return (
            <span
              key={`exit:${chip.code}`}
              data-activity-outcome-chip="exit_code"
              className={`inline-flex shrink-0 items-center rounded-full border px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums ${STATUS_BADGE_CLASSES.error}`}
            >
              {chip.label}
            </span>
          );
        }
        return (
          <span
            key={`matches:${chip.unit}:${chip.count}`}
            data-activity-outcome-chip="matches"
            className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none tabular-nums text-[var(--text-secondary)]"
          >
            {chip.label}
          </span>
        );
      })}
    </span>
  );
}

function ActivityCopyButton({ text, label = "Copy output" }: { text: string; label?: string }) {
  const { copied, copy } = useCopyFeedback(text);
  return (
    <button
      type="button"
      data-activity-copy="true"
      aria-label={label}
      onClick={copy}
      className="state-transition inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
    >
      {copied ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
      <span>{copied ? "Copied" : "Copy"}</span>
    </button>
  );
}

function ActivityPayloadBlock({
  text,
  field,
  status,
  copyable = false,
}: {
  text: string;
  field: "args" | "summary";
  status?: ActivityStepStatus;
  copyable?: boolean;
}) {
  const parsed = useMemo(() => parseActivityPayload(text), [text]);
  const [expanded, setExpanded] = useState(false);

  if (parsed.kind === "json" || parsed.kind === "diff") {
    const lines = parsed.formatted.split("\n");
    const isLong = parsed.lineCount > JSON_COLLAPSE_THRESHOLD;
    const isCollapsed = isLong && !expanded;
    const displayCode = isCollapsed
      ? lines.slice(0, JSON_COLLAPSE_PREVIEW_LINES).join("\n")
      : parsed.formatted;
    const copyPayload = parsed.header ? `${parsed.header}\n${parsed.formatted}` : parsed.formatted;

    return (
      <div
        data-activity-payload={field}
        data-activity-json={parsed.kind === "json" ? "true" : undefined}
        data-activity-diff={parsed.kind === "diff" ? "true" : undefined}
        className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-code)]"
      >
        {parsed.header || copyable ? (
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] px-2 py-1 text-[11px] text-[var(--text-muted)]">
            {parsed.header ? (
              <span data-activity-json-header="true" className="truncate font-mono">
                {parsed.header}
              </span>
            ) : (
              <span className="font-mono">{parsed.kind}</span>
            )}
            {copyable ? <ActivityCopyButton text={copyPayload} label={`Copy ${field}`} /> : null}
          </div>
        ) : null}

        <div className="relative">
          <pre
            data-activity-json-collapsed={isCollapsed ? "true" : "false"}
            className="overflow-x-auto p-2 font-mono text-xs leading-[1.5] text-[var(--text-primary)]"
          >
            <HighlightedCode code={displayCode} lang={parsed.kind} />
          </pre>
          {isCollapsed ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--surface-code)] to-transparent"
            />
          ) : null}
        </div>

        {isLong ? (
          <button
            type="button"
            data-activity-json-toggle="true"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="state-transition flex w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)] bg-[var(--surface-code-header)] py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            {expanded ? (
              <>
                <ChevronUpIcon size={12} />
                <span>Collapse</span>
              </>
            ) : (
              <>
                <ChevronDownIcon size={12} />
                <span>Show all {parsed.lineCount} lines</span>
              </>
            )}
          </button>
        ) : null}
      </div>
    );
  }

  if (field === "args") {
    return (
      <pre
        data-activity-payload="args"
        className="overflow-x-auto rounded-lg bg-[var(--surface-subtle)] p-2 font-mono text-xs text-[var(--text-primary)]"
      >
        {parsed.text}
      </pre>
    );
  }

  const textLines = parsed.text.split("\n");
  const isLongLines = textLines.length > TEXT_COLLAPSE_LINE_THRESHOLD;
  const isLongChars = parsed.text.length > TEXT_COLLAPSE_CHAR_THRESHOLD;
  const isLongText = isLongLines || isLongChars;
  const isTextCollapsed = isLongText && !expanded;
  let displayText = parsed.text;
  if (isTextCollapsed) {
    const lineSliced = isLongLines
      ? textLines.slice(0, TEXT_COLLAPSE_PREVIEW_LINES).join("\n")
      : parsed.text;
    displayText =
      lineSliced.length > TEXT_COLLAPSE_PREVIEW_CHARS
        ? `${lineSliced.slice(0, TEXT_COLLAPSE_PREVIEW_CHARS).trimEnd()}…`
        : lineSliced;
  }
  const expandTextLabel = isLongLines ? `Show all ${textLines.length} lines` : "Show more";

  if (status && isTerminalAlertStatus(status)) {
    return (
      <div
        data-activity-payload="summary"
        data-activity-alert={status}
        data-activity-text-collapsed={isTextCollapsed ? "true" : "false"}
        className={`overflow-hidden rounded-lg border ${SUMMARY_BOX_CLASSES[status]}`}
      >
        <div className="flex items-start justify-between gap-2 px-2.5 py-2">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-[1.5]">
            {displayText}
          </div>
          {copyable ? (
            <ActivityCopyButton text={parsed.text} label={`Copy ${status} output`} />
          ) : null}
        </div>
        {isLongText ? (
          <button
            type="button"
            data-activity-text-toggle="true"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
            className="state-transition flex w-full items-center justify-center gap-1 border-t border-current/15 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]/50 hover:text-[var(--text-primary)]"
          >
            {expanded ? (
              <>
                <ChevronUpIcon size={12} />
                <span>Collapse</span>
              </>
            ) : (
              <>
                <ChevronDownIcon size={12} />
                <span>{expandTextLabel}</span>
              </>
            )}
          </button>
        ) : null}
      </div>
    );
  }

  if (isLongText) {
    return (
      <div
        data-activity-payload="summary"
        data-activity-text-collapsed={isTextCollapsed ? "true" : "false"}
        className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)]"
      >
        <div className="relative flex items-start justify-between gap-2 px-2.5 py-2">
          <div className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono text-xs leading-[1.5]">
            {displayText}
          </div>
          {copyable ? <ActivityCopyButton text={parsed.text} label="Copy output" /> : null}
          {isTextCollapsed ? (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-7 bg-gradient-to-t from-[var(--surface-canvas)] to-transparent"
            />
          ) : null}
        </div>
        <button
          type="button"
          data-activity-text-toggle="true"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="state-transition flex w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)]/60 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {expanded ? (
            <>
              <ChevronUpIcon size={12} />
              <span>Collapse</span>
            </>
          ) : (
            <>
              <ChevronDownIcon size={12} />
              <span>{expandTextLabel}</span>
            </>
          )}
        </button>
      </div>
    );
  }

  return (
    <div
      data-activity-payload="summary"
      className="flex items-start justify-between gap-2 text-[var(--text-primary)]"
    >
      <div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{parsed.text}</div>
      {copyable ? <ActivityCopyButton text={parsed.text} label="Copy output" /> : null}
    </div>
  );
}

function ActivityProgressBlock({ text, copyable = false }: { text: string; copyable?: boolean }) {
  const cleaned = useMemo(() => stripAnsi(text), [text]);
  const isMultiline = cleaned.includes("\n");

  if (isMultiline) {
    return (
      <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-code)]">
        {copyable ? (
          <div className="flex items-center justify-end border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] px-2 py-0.5">
            <ActivityCopyButton text={cleaned} label="Copy progress log" />
          </div>
        ) : null}
        <pre
          data-activity-progress="log"
          className="max-h-48 overflow-auto p-2 font-mono text-xs leading-[1.5] text-[var(--text-primary)]"
        >
          {cleaned}
        </pre>
      </div>
    );
  }

  return (
    <div className="flex items-start justify-between gap-2">
      <div data-activity-progress="inline" className="min-w-0 flex-1 text-[var(--text-secondary)]">
        {cleaned}
      </div>
      {copyable ? <ActivityCopyButton text={cleaned} label="Copy output" /> : null}
    </div>
  );
}

function getStepDuration(step: ActivityStep): string | null {
  if (!step.startedAt || !step.completedAt) return null;
  const start = Date.parse(step.startedAt);
  const end = Date.parse(step.completedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  return formatDurationMs(end - start);
}

function hasStepDetail(
  step: ActivityStep,
  onOpenArtifact?: unknown,
  childrenSteps: readonly ActivityStep[] = [],
): boolean {
  if (childrenSteps.length > 0) return true;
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

const ActivityStepDetail = memo(function ActivityStepDetail({
  step,
  childrenSteps,
  artifacts,
  onOpenArtifact,
  openStepIds,
  onStepOpenChange,
}: {
  step: ActivityStep;
  childrenSteps: readonly ActivityStep[];
  artifacts?: Record<string, ArtifactRef>;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  openStepIds?: ReadonlySet<string>;
  onStepOpenChange?: (stepId: string, open: boolean) => void;
}) {
  const detail = step.detail;
  if (!detail && childrenSteps.length === 0) return null;

  const accentClass = isTerminalAlertStatus(step.status) ? DETAIL_ACCENT_CLASSES[step.status] : "";
  const subagentKey =
    step.kind === "subagent" && step.id.startsWith("subagent:")
      ? step.id.slice("subagent:".length)
      : step.id;
  const copyProgressFallback = Boolean(
    detail?.progress && !detail?.summary && isTerminalAlertStatus(step.status),
  );

  return (
    <div
      data-activity-step-detail={step.id}
      data-step-status={step.status}
      className={`space-y-1.5 bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)] ${accentClass}`}
    >
      {detail?.thinkingText ? (
        <MarkdownContent text={detail.thinkingText} className="activity-thinking-prose" />
      ) : null}
      {detail?.name && detail.name !== step.label ? (
        <div className="font-mono text-[var(--text-muted)]">{detail.name}</div>
      ) : null}
      {detail?.model ? (
        <div className="font-mono text-[var(--text-muted)]">{detail.model}</div>
      ) : null}
      {detail?.argsPreview ? <ActivityPayloadBlock text={detail.argsPreview} field="args" /> : null}
      {detail?.progress ? (
        <ActivityProgressBlock text={detail.progress} copyable={copyProgressFallback} />
      ) : null}
      {detail?.summary ? (
        <ActivityPayloadBlock text={detail.summary} field="summary" status={step.status} copyable />
      ) : null}
      {childrenSteps.length > 0 ? (
        <ul
          data-subagent-steps={subagentKey}
          className="mt-1.5 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
        >
          {childrenSteps.map((child) => (
            <ActivityStepItem
              key={child.id}
              step={child}
              childrenSteps={[]}
              artifacts={artifacts}
              onOpenArtifact={onOpenArtifact}
              open={openStepIds ? openStepIds.has(child.id) : undefined}
              onOpenChange={onStepOpenChange}
              openStepIds={openStepIds}
            />
          ))}
        </ul>
      ) : null}
      {detail?.artifactId && onOpenArtifact ? (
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
            className="touch-target state-transition inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
          >
            <span>Open {artifacts?.[detail.artifactId]?.title ?? detail.artifactId}</span>
            {(artifacts?.[detail.artifactId]?.byteSize ?? 0) > 0 ? (
              <span className="font-normal text-[var(--text-muted)]">
                · {formatByteSize(artifacts?.[detail.artifactId]?.byteSize ?? 0)}
              </span>
            ) : null}
          </button>
        </div>
      ) : null}
    </div>
  );
});

export const ActivityStepItem = memo(function ActivityStepItem({
  step,
  childrenSteps = [],
  artifacts,
  onOpenArtifact,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  openStepIds,
}: {
  step: ActivityStep;
  childrenSteps?: readonly ActivityStep[];
  artifacts?: Record<string, ArtifactRef>;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (stepId: string, open: boolean) => void;
  openStepIds?: ReadonlySet<string>;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = controlledOpen ?? internalOpen;
  const expandable = hasStepDetail(step, onOpenArtifact, childrenSteps);
  const detailPresence = useAnimatedPresence(expandable && open);
  const duration = getStepDuration(step);
  const alertStatus = isTerminalAlertStatus(step.status) ? step.status : null;
  const outcomeChips = useMemo(() => extractStepOutcomeChips(step), [step]);

  const metaParts: string[] = [];
  if (step.kind === "subagent" && step.detail?.tier) {
    metaParts.push(step.detail.tier);
  }
  if (childrenSteps.length > 0) {
    metaParts.push(childrenSteps.length === 1 ? "1 tool" : `${childrenSteps.length} tools`);
  }
  if (duration) {
    metaParts.push(duration);
  }
  if (step.status === "running") {
    metaParts.push("running");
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
          if (!expandable) return;
          const nextOpen = !open;
          if (controlledOpen === undefined) {
            setInternalOpen(nextOpen);
          }
          onOpenChange?.(step.id, nextOpen);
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
        {outcomeChips.length > 0 || metaParts.length > 0 || alertStatus ? (
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-[var(--text-muted)]">
            <StepOutcomeChips chips={outcomeChips} />
            {metaParts.length > 0 ? <span>{metaParts.join(" · ")}</span> : null}
            {alertStatus ? <StepStatusBadge status={alertStatus} /> : null}
          </span>
        ) : null}
      </button>

      {detailPresence.mounted && (step.detail || childrenSteps.length > 0) ? (
        <div
          className="collapse-grid"
          data-state={expandable && open && detailPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            <ActivityStepDetail
              step={step}
              childrenSteps={childrenSteps}
              artifacts={artifacts}
              onOpenArtifact={onOpenArtifact}
              openStepIds={openStepIds}
              onStepOpenChange={onOpenChange}
            />
          </div>
        </div>
      ) : null}
    </li>
  );
});

export interface ActivityLineProps {
  row: ActivityRow;
  sessionKey?: string;
  liveBaselineSeq?: number;
  artifacts?: Record<string, ArtifactRef>;
  searchActive?: boolean;
  searchHighlighted?: boolean;
  onOpenArtifact?: (artifact: ArtifactRef) => void;
  defaultExpanded?: boolean;
  expanded?: boolean;
  onExpandedChange?: (rowKey: string, expanded: boolean) => void;
  openStepIds?: ReadonlySet<string>;
  onStepOpenChange?: (stepId: string, open: boolean) => void;
  thinkingVisibility?: ThinkingVisibilityPreference;
}

export const ActivityLine = memo(function ActivityLine({
  row,
  sessionKey: propSessionKey,
  liveBaselineSeq,
  artifacts,
  searchActive,
  searchHighlighted,
  onOpenArtifact,
  defaultExpanded = false,
  expanded: controlledExpanded,
  onExpandedChange,
  openStepIds: controlledOpenStepIds,
  onStepOpenChange,
  thinkingVisibility: propThinkingVisibility,
}: ActivityLineProps) {
  const storedThinkingVisibility = useSyncExternalStore(
    subscribeThinkingVisibility,
    getStoredThinkingVisibility,
    getStoredThinkingVisibility,
  );
  const thinkingVisibility = propThinkingVisibility ?? storedThinkingVisibility;

  const storeSessionKey = useAppStore((state) => {
    const activeId = state.activeBackendId ?? state.homeBackendId;
    if (!activeId) return undefined;
    const activeSessionId = state.backends[activeId]?.activeSessionId;
    return activeSessionId ? `${activeId}:${activeSessionId}` : undefined;
  });
  const sessionKey = propSessionKey ?? storeSessionKey;

  const visibleSteps = useMemo(
    () =>
      thinkingVisibility === "off"
        ? row.steps.filter((step) => step.kind !== "thinking")
        : row.steps,
    [row.steps, thinkingVisibility],
  );
  const isLiveRow = Boolean(row.live || row.active);

  const liveThinkingSteps = useMemo(
    () =>
      thinkingVisibility === "open" && isLiveRow
        ? visibleSteps.filter(
            (step) => step.kind === "thinking" && Boolean(step.detail?.thinkingText),
          )
        : [],
    [isLiveRow, thinkingVisibility, visibleSteps],
  );

  const settledThinkingStepIds = useMemo(
    () =>
      thinkingVisibility === "open" && !isLiveRow
        ? visibleSteps
            .filter((step) => step.kind === "thinking" && Boolean(step.detail?.thinkingText))
            .map((step) => step.id)
        : [],
    [isLiveRow, thinkingVisibility, visibleSteps],
  );
  const settledThinkingKey = settledThinkingStepIds.join("|");

  const effectiveDefaultExpanded = defaultExpanded || settledThinkingStepIds.length > 0;

  const [internalExpanded, setInternalExpanded] = useState(() =>
    readCachedRowExpanded(
      sessionKey,
      row,
      readCurrentLiveBaselineSeq(liveBaselineSeq),
      effectiveDefaultExpanded,
    ),
  );
  const [internalOpenStepIds, setInternalOpenStepIds] = useState<ReadonlySet<string>>(() =>
    buildInitialOpenStepIds(sessionKey, settledThinkingStepIds),
  );
  const expanded = controlledExpanded ?? internalExpanded;
  const effectiveOpenStepIds = controlledOpenStepIds ?? internalOpenStepIds;

  // Sync cached expansion when row.key promotes (activity:live -> activity:<seq>) or session changes.
  useEffect(() => {
    if (!sessionKey || controlledExpanded !== undefined) return;
    const entry = getSessionExpansion(sessionKey);
    const liveCached = entry.rows.get("activity:live");
    if (liveCached !== undefined && row.key !== "activity:live" && !entry.rows.has(row.key)) {
      entry.rows.delete("activity:live");
      entry.rows.set(row.key, liveCached);
      entry.liveAfterSeq = null;
    }
  }, [controlledExpanded, row.key, sessionKey]);

  useEffect(() => {
    if (controlledExpanded === undefined) {
      setInternalExpanded(
        readCachedRowExpanded(
          sessionKey,
          row,
          readCurrentLiveBaselineSeq(liveBaselineSeq),
          effectiveDefaultExpanded,
        ),
      );
    }
    if (controlledOpenStepIds === undefined) {
      setInternalOpenStepIds(
        buildInitialOpenStepIds(
          sessionKey,
          settledThinkingKey ? settledThinkingKey.split("|") : [],
        ),
      );
    }
    // Re-sync only on session/row identity or thinking-visibility default changes.
  }, [
    controlledExpanded,
    controlledOpenStepIds,
    effectiveDefaultExpanded,
    row.key,
    sessionKey,
    settledThinkingKey,
  ]);

  const handleStepOpenChange = useCallback(
    (stepId: string, nextOpen: boolean) => {
      if (sessionKey) {
        const entry = getSessionExpansion(sessionKey);
        entry.steps.set(stepId, nextOpen);
      }
      if (controlledOpenStepIds === undefined) {
        setInternalOpenStepIds((prev) => {
          if (nextOpen ? prev.has(stepId) : !prev.has(stepId)) return prev;
          const next = new Set(prev);
          if (nextOpen) {
            next.add(stepId);
          } else {
            next.delete(stepId);
          }
          return next;
        });
      }
      onStepOpenChange?.(stepId, nextOpen);
    },
    [controlledOpenStepIds, onStepOpenChange, sessionKey],
  );

  const groupedSteps = useMemo(() => groupActivitySteps(visibleSteps), [visibleSteps]);
  const singleEntry = groupedSteps.length === 1 ? groupedSteps[0] : undefined;
  const singleOutcomeChips = useMemo(
    () => (singleEntry ? extractStepOutcomeChips(singleEntry.step) : []),
    [singleEntry],
  );
  const expandable = singleEntry
    ? hasStepDetail(singleEntry.step, onOpenArtifact, singleEntry.children)
    : groupedSteps.length > 0;
  const isExpanded = expandable && expanded;
  const stepsPresence = useAnimatedPresence(isExpanded);
  const singleAlertStatus =
    singleEntry && isTerminalAlertStatus(singleEntry.step.status) ? singleEntry.step.status : null;

  const displayActive =
    thinkingVisibility === "off"
      ? visibleSteps.some((step) => step.status === "running")
      : row.active;
  const displaySummary = useMemo(() => {
    if (thinkingVisibility === "off" && visibleSteps.length !== row.steps.length) {
      return formatActivitySummary(visibleSteps, displayActive);
    }
    return row.summary;
  }, [displayActive, row.steps.length, row.summary, thinkingVisibility, visibleSteps]);

  // Keep a single flattened step marked open so transitioning 1 -> 2+ steps preserves it expanded.
  useEffect(() => {
    if (isExpanded && singleEntry && !effectiveOpenStepIds.has(singleEntry.step.id)) {
      handleStepOpenChange(singleEntry.step.id, true);
    }
  }, [effectiveOpenStepIds, handleStepOpenChange, isExpanded, singleEntry]);

  if (visibleSteps.length === 0) {
    return null;
  }

  const liveThinkingText =
    liveThinkingSteps.length > 0
      ? liveThinkingSteps
          .map((step) => step.detail?.thinkingText ?? "")
          .filter((text) => text.length > 0)
          .join("\n\n")
      : "";
  const liveThinkingRunning = liveThinkingSteps.some((step) => step.status === "running");

  return (
    <div
      data-row-kind="activity"
      data-row-key={row.key}
      data-seq-end={Number.isFinite(row.endSeq) ? row.endSeq : undefined}
      data-activity-active={displayActive ? "true" : undefined}
      data-step-count={visibleSteps.length}
      data-thinking-visibility={thinkingVisibility}
      data-search-match={searchActive ? "active" : undefined}
      data-search-highlighted={searchHighlighted ? "true" : undefined}
      className="thread-row flex flex-col"
    >
      {liveThinkingText.length > 0 ? (
        <div
          data-activity-live-thinking="true"
          className="mb-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-2 text-xs text-[var(--text-secondary)]"
        >
          <div className="mb-1 flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
            {liveThinkingRunning ? (
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-calm-pulse"
              />
            ) : null}
            <span>Thinking</span>
          </div>
          <MarkdownContent text={liveThinkingText} className="activity-thinking-prose" />
        </div>
      ) : null}

      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? isExpanded : undefined}
        aria-label={`Activity: ${displaySummary}`}
        onClick={() => {
          const nextExpanded = !expanded;
          if (sessionKey) {
            const entry = getSessionExpansion(sessionKey);
            entry.rows.set(row.key, nextExpanded);
            if (row.key === "activity:live") {
              entry.liveAfterSeq = nextExpanded
                ? readCurrentLiveBaselineSeq(liveBaselineSeq)
                : null;
            }
          }
          if (controlledExpanded === undefined) {
            setInternalExpanded(nextExpanded);
          }
          onExpandedChange?.(row.key, nextExpanded);
          if (singleEntry) {
            handleStepOpenChange(singleEntry.step.id, nextExpanded);
          }
        }}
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
        {displayActive ? (
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-calm-pulse"
          />
        ) : null}
        <span className="truncate">{displaySummary}</span>
        {singleOutcomeChips.length > 0 ? <StepOutcomeChips chips={singleOutcomeChips} /> : null}
        {singleAlertStatus ? <StepStatusBadge status={singleAlertStatus} /> : null}
      </button>

      {stepsPresence.mounted ? (
        <div
          className="collapse-grid"
          data-state={isExpanded && stepsPresence.visible ? "open" : "closed"}
        >
          <div className="collapse-grid-inner">
            {singleEntry ? (
              <div className="mt-1 overflow-hidden rounded-xl border border-[var(--border-subtle)]">
                <ActivityStepDetail
                  step={singleEntry.step}
                  childrenSteps={singleEntry.children}
                  artifacts={artifacts}
                  onOpenArtifact={onOpenArtifact}
                  openStepIds={effectiveOpenStepIds}
                  onStepOpenChange={handleStepOpenChange}
                />
              </div>
            ) : (
              <ul
                data-activity-steps="true"
                className="mt-1 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
              >
                {groupedSteps.map((entry) => (
                  <ActivityStepItem
                    key={entry.step.id}
                    step={entry.step}
                    childrenSteps={entry.children}
                    artifacts={artifacts}
                    onOpenArtifact={onOpenArtifact}
                    open={effectiveOpenStepIds.has(entry.step.id)}
                    onOpenChange={handleStepOpenChange}
                    openStepIds={effectiveOpenStepIds}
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
