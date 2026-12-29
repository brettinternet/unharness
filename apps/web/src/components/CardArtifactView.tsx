import {
  CARD_MAX_SECTION_DEPTH,
  type CardAction,
  type CardActionsBlock,
  type CardArtifact,
  type CardBlock,
  type CardCodeBlock,
  type CardFieldsBlock,
  type CardResolveAction,
  type CardSectionBlock,
  type CardTableAlign,
  type CardTableBlock,
  type CardTableCell,
  type CardTone,
  type MessageResolutionRequest,
  type MessageResolutionState,
  parseCardArtifact,
  parseSafeCardUrl,
} from "@unharness/protocol";
import {
  Fragment,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { copyTextToClipboard } from "../lib/artifacts";
import { openExternalLinkInNewTab } from "../lib/external-link";
import { splitTextWithBareLinks } from "../lib/markdown";
import type { ArtifactRef, MessageRow } from "../lib/timeline";
import { ArtifactChip } from "./ArtifactChip";
import { HighlightedCode } from "./HighlightedCode";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  ExpandIcon,
  MoreHorizontalIcon,
} from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";

export interface CardActionHandlers {
  /** Prefill the composer with `text` for user review (never blind auto-send). */
  onSendMessage?: (text: string) => void;
  /** Open an artifact referenced in the current session by ID. */
  onOpenArtifactById?: (artifactId: string) => void;
  /** Artifact IDs referenced in the current session; unreferenced IDs are refused. */
  availableArtifactIds?: ReadonlySet<string>;
  /** Directly mark or snooze the owning proactive message via `PUT .../resolution`. */
  onResolve?: (request: MessageResolutionRequest) => Promise<void> | void;
  /** Current resolution state of the owning message (hides redundant resolve actions). */
  resolutionState?: MessageResolutionState | null;
  /** True while a resolution update is in flight. */
  pendingResolve?: boolean;
}

export interface CardArtifactViewProps extends CardActionHandlers {
  card: CardArtifact;
  compact?: boolean;
  /** Optional inline accessory placed beside the header badge (e.g. overflow menu). */
  headerAccessory?: ReactNode;
  /** Hide `placement: "overflow"` actions from inline action rows (when hosted in header overflow menu). */
  hideOverflowActions?: boolean;
  /** Optional primary Done button appended to the card's primary action row. */
  doneButton?: ReactNode;
}

const TONE_BADGE_CLASS: Record<CardTone, string> = {
  neutral:
    "border border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-secondary)]",
  accent:
    "border border-[var(--callout-note-border)]/35 bg-[var(--callout-note-bg)] text-[var(--callout-note-title)]",
  ok: "border border-[var(--callout-tip-border)]/35 bg-[var(--callout-tip-bg)] text-[var(--callout-tip-title)]",
  warn: "border border-[var(--callout-warning-border)]/40 bg-[var(--callout-warning-bg)] text-[var(--callout-warning-title)]",
  error:
    "border border-[var(--callout-caution-border)]/40 bg-[var(--callout-caution-bg)] text-[var(--callout-caution-title)]",
};

const TONE_CALLOUT_CLASS: Record<CardTone, string> = {
  neutral: "border-l-[var(--border-strong)] bg-[var(--surface-subtle)] text-[var(--text-primary)]",
  accent:
    "border-l-[var(--callout-note-border)] bg-[var(--callout-note-bg)] text-[var(--callout-note-title)]",
  ok: "border-l-[var(--callout-tip-border)] bg-[var(--callout-tip-bg)] text-[var(--callout-tip-title)]",
  warn: "border-l-[var(--callout-warning-border)] bg-[var(--callout-warning-bg)] text-[var(--callout-warning-title)]",
  error:
    "border-l-[var(--callout-caution-border)] bg-[var(--callout-caution-bg)] text-[var(--callout-caution-title)]",
};

const ALIGN_CLASS: Record<CardTableAlign, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

const NUMERIC_CELL_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function renderLinkedCardText(text: string): ReactNode {
  const segments = splitTextWithBareLinks(text, { httpOnly: true });
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0]?.type === "text") return text;
  return segments.map((segment, index) => {
    if (segment.type === "text") {
      return <Fragment key={`text:${index}`}>{segment.text}</Fragment>;
    }
    return (
      <a
        key={`url:${index}:${segment.href}`}
        href={segment.href}
        target="_blank"
        rel="noopener noreferrer"
        data-card-inline-link="true"
        onClick={(e) => openExternalLinkInNewTab(e, segment.href)}
        className="break-all text-[var(--text-link)] underline decoration-current/45 underline-offset-2 hover:text-[var(--text-link-hover)]"
      >
        {segment.text}
      </a>
    );
  });
}

function extractCellText(cell: CardTableCell | undefined): string {
  if (cell === undefined) return "";
  if (typeof cell === "string") return cell;
  if (typeof cell === "number" || typeof cell === "boolean") return String(cell);
  return cell.text;
}

function parseSortableNumber(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, "");
  if (cleaned.length === 0 || !NUMERIC_CELL_RE.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function CardToneBadge({ text, tone = "neutral" }: { text: string; tone?: CardTone }) {
  return (
    <span
      data-card-badge-tone={tone}
      className={`inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-medium leading-tight ${TONE_BADGE_CLASS[tone]}`}
    >
      {text}
    </span>
  );
}

function CardHeaderBand({
  title,
  subtitle,
  badge,
  tone = "neutral",
  marker,
  accessory,
}: {
  title?: string;
  subtitle?: string;
  badge?: string;
  tone?: CardTone;
  marker: string;
  accessory?: ReactNode;
}) {
  return (
    <div
      data-card-header={marker}
      data-card-tone={tone}
      className="flex items-start justify-between gap-2"
    >
      <div className="min-w-0 flex-1">
        {title ? (
          <h3 className="text-sm font-semibold leading-[var(--leading-ui)] text-[var(--text-primary)]">
            {title}
          </h3>
        ) : null}
        {subtitle ? (
          <p className="mt-0.5 text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]">
            {subtitle}
          </p>
        ) : null}
      </div>
      {badge || accessory ? (
        <div className="flex shrink-0 items-center gap-1">
          {badge ? <CardToneBadge text={badge} tone={tone} /> : null}
          {accessory}
        </div>
      ) : null}
    </div>
  );
}

function CardFieldsView({ block }: { block: CardFieldsBlock }) {
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = useCallback((idx: number, value: string) => {
    void copyTextToClipboard(value).then((ok) => {
      if (!ok) return;
      setCopiedIndex(idx);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopiedIndex(null);
        timerRef.current = null;
      }, 1500);
    });
  }, []);

  return (
    <dl
      data-card-block="fields"
      className="grid grid-cols-1 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3 sm:grid-cols-2"
    >
      {block.items.map((item, idx) => (
        <div
          key={`${idx}:${item.label}`}
          className="flex min-w-0 items-start justify-between gap-2"
        >
          <div className="min-w-0 flex-1">
            <dt className="text-xs font-medium text-[var(--text-muted)]">{item.label}</dt>
            <dd
              className={`mt-0.5 break-words text-sm text-[var(--text-primary)] ${
                item.mono ? "font-mono text-xs" : ""
              }`}
            >
              {renderLinkedCardText(item.value)}
            </dd>
          </div>
          {item.copyable ? (
            <button
              type="button"
              data-card-copy-field={item.label}
              aria-label={`Copy ${item.label}`}
              onClick={() => handleCopy(idx, item.value)}
              className="touch-target state-transition shrink-0 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              {copiedIndex === idx ? "Copied" : "Copy"}
            </button>
          ) : null}
        </div>
      ))}
    </dl>
  );
}

function CardTableView({ block }: { block: CardTableBlock }) {
  const [sortState, setSortState] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);

  const toggleSort = useCallback((key: string) => {
    setSortState((prev) => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  }, []);

  const rows = useMemo(() => {
    if (!block.sortable || !sortState) return block.rows;
    const factor = sortState.dir === "asc" ? 1 : -1;
    const { key } = sortState;
    return [...block.rows].sort((a, b) => {
      const valA = extractCellText(a[key]).trim();
      const valB = extractCellText(b[key]).trim();
      if (valA.length === 0 && valB.length === 0) return 0;
      if (valA.length === 0) return 1;
      if (valB.length === 0) return -1;
      const numA = parseSortableNumber(valA);
      const numB = parseSortableNumber(valB);
      if (numA !== null && numB !== null) {
        if (numA === numB) return 0;
        return numA < numB ? -factor : factor;
      }
      return valA.localeCompare(valB, undefined, { numeric: true, sensitivity: "base" }) * factor;
    });
  }, [block.rows, block.sortable, sortState]);

  return (
    <div
      data-card-block="table"
      className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
    >
      <table
        data-card-table-sort-key={sortState?.key}
        data-card-table-sort-dir={sortState?.dir}
        className="w-full border-collapse text-xs leading-[1.5]"
      >
        <thead className="bg-[var(--surface-subtle)]">
          <tr>
            {block.columns.map((col) => {
              const align = ALIGN_CLASS[col.align ?? "left"];
              const isSorted = block.sortable && sortState?.key === col.key;
              const ariaSort = !block.sortable
                ? undefined
                : !isSorted
                  ? "none"
                  : sortState.dir === "asc"
                    ? "ascending"
                    : "descending";
              return (
                <th
                  key={col.key}
                  scope="col"
                  aria-sort={ariaSort}
                  className={`border-b border-[var(--border-subtle)] font-semibold text-[var(--text-primary)] ${align} ${
                    block.sortable ? "p-0" : "px-3 py-2"
                  }`}
                >
                  {block.sortable ? (
                    <button
                      type="button"
                      data-card-table-sort={col.key}
                      onClick={() => toggleSort(col.key)}
                      className={`touch-target flex w-full items-center gap-1.5 whitespace-nowrap px-3 py-1.5 hover:bg-[var(--surface-elevated)] ${
                        col.align === "right"
                          ? "justify-end"
                          : col.align === "center"
                            ? "justify-center"
                            : "justify-between"
                      }`}
                    >
                      <span>{col.label}</span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">
                        {isSorted ? (sortState.dir === "asc" ? "↑" : "↓") : "⇅"}
                      </span>
                    </button>
                  ) : (
                    col.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIdx) => (
            <tr
              key={rowIdx}
              className="border-b border-[var(--border-subtle)] last:border-b-0 odd:bg-[var(--surface-elevated)]/40"
            >
              {block.columns.map((col) => {
                const cell = row[col.key];
                const align = ALIGN_CLASS[col.align ?? "left"];
                if (cell !== undefined && cell !== null && typeof cell === "object") {
                  return (
                    <td
                      key={col.key}
                      className={`px-3 py-2 text-[var(--text-primary)] ${align} ${
                        cell.mono ? "font-mono" : ""
                      }`}
                    >
                      <span
                        className={`inline-flex flex-wrap items-center gap-1.5 ${
                          col.align === "right"
                            ? "justify-end"
                            : col.align === "center"
                              ? "justify-center"
                              : ""
                        }`}
                      >
                        <span className="break-words">{cell.text}</span>
                        {cell.badge ? <CardToneBadge text={cell.badge} tone={cell.tone} /> : null}
                      </span>
                    </td>
                  );
                }
                return (
                  <td
                    key={col.key}
                    className={`break-words px-3 py-2 text-[var(--text-primary)] ${align}`}
                  >
                    {extractCellText(cell)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CardCodeView({ block }: { block: CardCodeBlock }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = useCallback(() => {
    void copyTextToClipboard(block.code).then((ok) => {
      if (!ok) return;
      setCopied(true);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 1500);
    });
  }, [block.code]);

  return (
    <div
      data-card-block="code"
      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)]"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] pl-3 pr-1">
        <span className="min-w-0 truncate font-mono text-xs text-[var(--text-secondary)]">
          {block.label ?? block.language ?? "Code"}
        </span>
        <button
          type="button"
          data-card-copy-code="true"
          onClick={handleCopy}
          className="touch-target state-transition shrink-0 rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-xs leading-[1.55] text-[var(--text-primary)]">
        <HighlightedCode code={block.code} lang={block.language ?? ""} />
      </pre>
    </div>
  );
}

function buildResolveRequest(item: CardResolveAction): MessageResolutionRequest {
  if (item.state === "snoozed") {
    return {
      state: "snoozed",
      snooze_until: new Date(Date.now() + (item.snooze_seconds ?? 86_400) * 1000).toISOString(),
    };
  }
  return { state: item.state };
}

function hasPrimaryResolveDoneAction(blocks: readonly CardBlock[]): boolean {
  for (const block of blocks) {
    if (block.type === "actions") {
      if (
        block.items.some(
          (item) =>
            item.action === "resolve" && item.state === "done" && item.placement !== "overflow",
        )
      ) {
        return true;
      }
    } else if (block.type === "section" && hasPrimaryResolveDoneAction(block.blocks)) {
      return true;
    }
  }
  return false;
}

function formatSnoozeUntilLabel(iso: string | undefined): string {
  if (!iso) return "Snoozed";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Snoozed";
  try {
    const formatted = new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ms));
    return `Until ${formatted}`;
  } catch {
    return "Snoozed";
  }
}

function collectOverflowActions(blocks: readonly CardBlock[]): CardAction[] {
  const overflow: CardAction[] = [];
  const visit = (list: readonly CardBlock[]) => {
    for (const block of list) {
      if (block.type === "actions") {
        for (const item of block.items) {
          if (item.placement === "overflow") {
            overflow.push(item);
          }
        }
      } else if (block.type === "section") {
        visit(block.blocks);
      }
    }
  };
  visit(blocks);
  return overflow;
}

function CardActionsView({
  block,
  hideOverflow = false,
  doneButton,
  onSendMessage,
  onOpenArtifactById,
  availableArtifactIds,
  onResolve,
  resolutionState,
  pendingResolve,
}: {
  block: CardActionsBlock;
  hideOverflow?: boolean;
  doneButton?: ReactNode;
} & CardActionHandlers) {
  const [confirmingIndex, setConfirmingIndex] = useState<number | null>(null);
  const visibleItems = useMemo(
    () =>
      block.items.filter((item) => {
        if (hideOverflow && item.placement === "overflow") return false;
        if (item.action === "resolve" && resolutionState === item.state) return false;
        return true;
      }),
    [block.items, hideOverflow, resolutionState],
  );

  if (visibleItems.length === 0 && !doneButton) {
    return null;
  }

  const renderAction = (item: CardAction, idx: number) => {
    switch (item.action) {
      case "send_message": {
        const disabled = !onSendMessage;
        if (item.confirm && confirmingIndex === idx) {
          return (
            <div
              key={`${idx}:confirm:${item.label}`}
              data-card-action-confirm="send_message"
              className="inline-flex flex-wrap items-center gap-1.5 rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-2 py-1"
            >
              <span className="px-1 text-xs font-medium text-[var(--attention-fg)]">
                Prefill composer?
              </span>
              <button
                type="button"
                data-card-action="send_message_confirm"
                disabled={disabled}
                onClick={() => {
                  setConfirmingIndex(null);
                  onSendMessage?.(item.text);
                }}
                className="touch-target state-transition rounded-lg bg-[var(--action-primary-bg)] px-3 text-xs font-medium text-[var(--action-primary-fg)] hover:opacity-90 disabled:opacity-45"
              >
                {item.label}
              </button>
              <button
                type="button"
                data-card-action="send_message_cancel"
                onClick={() => setConfirmingIndex(null)}
                className="touch-target state-transition rounded-lg px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                Cancel
              </button>
            </div>
          );
        }

        return (
          <button
            key={`${idx}:send:${item.label}`}
            type="button"
            data-card-action="send_message"
            data-card-action-confirm-required={item.confirm ? "true" : "false"}
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              if (item.confirm) {
                setConfirmingIndex(idx);
              } else {
                onSendMessage(item.text);
              }
            }}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {item.label}
          </button>
        );
      }

      case "open_artifact": {
        const isReferenced =
          availableArtifactIds !== undefined ? availableArtifactIds.has(item.artifact_id) : false;
        const disabled = !onOpenArtifactById || !isReferenced;
        return (
          <button
            key={`${idx}:artifact:${item.artifact_id}`}
            type="button"
            data-card-action="open_artifact"
            data-card-artifact-id={item.artifact_id}
            disabled={disabled}
            title={disabled ? "Referenced artifact is not available in this session" : undefined}
            onClick={() => {
              if (disabled) return;
              onOpenArtifactById(item.artifact_id);
            }}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {item.label}
          </button>
        );
      }

      case "open_url": {
        const safe = parseSafeCardUrl(item.url);
        if (!safe) return null;
        return (
          <a
            key={`${idx}:url:${safe.href}`}
            href={safe.href}
            target="_blank"
            rel="noopener noreferrer"
            data-card-action="open_url"
            data-card-url-host={safe.host}
            onClick={(e) => openExternalLinkInNewTab(e, safe.href)}
            className="touch-target state-transition inline-flex items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-sm font-medium text-[var(--text-link)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-link-hover)]"
          >
            <span>{item.label}</span>
            <span
              data-card-url-host-label="true"
              className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[11px] font-normal text-[var(--text-muted)]"
            >
              {safe.host}
            </span>
          </a>
        );
      }

      case "resolve": {
        const disabled = !onResolve || pendingResolve === true;
        return (
          <button
            key={`${idx}:resolve:${item.state}:${item.snooze_seconds ?? ""}:${item.label}`}
            type="button"
            data-card-action={item.state === "done" ? "mark_done" : "snooze"}
            data-card-resolve-state={item.state}
            data-card-snooze-seconds={item.snooze_seconds}
            disabled={disabled}
            onClick={() => {
              if (disabled) return;
              void onResolve(buildResolveRequest(item));
            }}
            className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
          >
            {item.label}
          </button>
        );
      }
    }
  };

  return (
    <div data-card-block="actions" className="flex flex-wrap items-center gap-2">
      {visibleItems.map(renderAction)}
      {doneButton}
    </div>
  );
}

function CardSectionView({
  block,
  depth,
  handlers,
  hideOverflowActions,
}: {
  block: CardSectionBlock;
  depth: number;
  handlers: CardActionHandlers;
  hideOverflowActions?: boolean;
}) {
  const [open, setOpen] = useState(block.default_open === true);

  if (depth > CARD_MAX_SECTION_DEPTH) {
    return null;
  }

  return (
    <div
      data-card-block="section"
      data-card-section-depth={depth}
      data-card-section-open={open ? "true" : "false"}
      className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
    >
      <button
        type="button"
        aria-expanded={open}
        data-card-section-toggle={block.title}
        onClick={() => setOpen((prev) => !prev)}
        className="touch-target state-transition flex w-full items-center justify-between gap-2 px-3 text-left text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
      >
        <span className="min-w-0 flex-1 truncate">{block.title}</span>
        <span aria-hidden="true" className="shrink-0 text-[var(--text-muted)]">
          {open ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
        </span>
      </button>
      {open ? (
        <div className="flex flex-col gap-3 border-t border-[var(--border-subtle)] p-3">
          {block.blocks.map((child, idx) => (
            <CardBlockRenderer
              key={`${idx}:${child.type}`}
              block={child}
              depth={depth + 1}
              handlers={handlers}
              hideOverflowActions={hideOverflowActions}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CardBlockRenderer({
  block,
  depth,
  handlers,
  hideOverflowActions,
  doneButton,
}: {
  block: CardBlock;
  depth: number;
  handlers: CardActionHandlers;
  hideOverflowActions?: boolean;
  doneButton?: ReactNode;
}) {
  switch (block.type) {
    case "header":
      return (
        <div data-card-block="header">
          <CardHeaderBand
            title={block.title}
            subtitle={block.subtitle}
            badge={block.badge}
            tone={block.tone}
            marker="block"
          />
        </div>
      );

    case "fields":
      return <CardFieldsView block={block} />;

    case "table":
      return <CardTableView block={block} />;

    case "list":
      return (
        <ul
          data-card-block="list"
          className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
        >
          {block.items.map((item, idx) => (
            <li
              key={`${idx}:${item.title}`}
              className="flex items-start justify-between gap-2 px-3 py-2"
            >
              <div className="min-w-0 flex-1">
                <div
                  className={`break-words text-sm font-medium text-[var(--text-primary)] ${
                    item.mono ? "font-mono text-xs" : ""
                  }`}
                >
                  {renderLinkedCardText(item.title)}
                </div>
                {item.subtitle ? (
                  <div className="mt-0.5 break-words text-xs text-[var(--text-secondary)]">
                    {renderLinkedCardText(item.subtitle)}
                  </div>
                ) : null}
              </div>
              {item.badge ? <CardToneBadge text={item.badge} tone={item.tone} /> : null}
            </li>
          ))}
        </ul>
      );

    case "callout":
      return (
        <div
          data-card-block="callout"
          data-card-tone={block.tone}
          role={block.tone === "warn" || block.tone === "error" ? "status" : "note"}
          className={`whitespace-pre-line rounded-xl border border-[var(--border-subtle)] border-l-4 px-3 py-2.5 text-sm leading-[var(--leading-prose)] ${TONE_CALLOUT_CLASS[block.tone]}`}
        >
          {renderLinkedCardText(block.text)}
        </div>
      );

    case "code":
      return <CardCodeView block={block} />;

    case "section":
      return (
        <CardSectionView
          block={block}
          depth={depth}
          handlers={handlers}
          hideOverflowActions={hideOverflowActions}
        />
      );

    case "actions":
      return (
        <CardActionsView
          block={block}
          hideOverflow={hideOverflowActions}
          doneButton={doneButton}
          {...handlers}
        />
      );
  }
}

function CardHeaderOverflowMenu({
  artifactId,
  overflowActions,
  resolutionState,
  pendingResolve,
  onMarkOpen,
  onMarkDone,
  onOpenFullCard,
  handlers,
}: {
  artifactId: string;
  overflowActions: readonly CardAction[];
  resolutionState: MessageResolutionState | null;
  pendingResolve: boolean;
  onMarkOpen?: () => void;
  onMarkDone?: () => void;
  onOpenFullCard: () => void;
  handlers?: CardActionHandlers;
}) {
  const [open, setOpen] = useState(false);
  const [confirmingIdx, setConfirmingIdx] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmingIdx(null);
      return;
    }
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const menuItemClass =
    "state-transition flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-45";

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-card-overflow-trigger="true"
        data-menu-open={open ? "true" : undefined}
        aria-label="Card actions"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Card actions"
        onClick={() => setOpen((prev) => !prev)}
        className="state-transition flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      >
        <MoreHorizontalIcon size={15} />
      </button>
      {open ? (
        <div
          role="menu"
          data-card-overflow-menu="true"
          className="absolute right-0 top-full z-30 mt-1 min-w-44 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-1 shadow-lg"
        >
          {resolutionState !== null && onMarkOpen ? (
            <button
              type="button"
              role="menuitem"
              data-card-action="mark_open"
              disabled={pendingResolve}
              onClick={() => {
                setOpen(false);
                onMarkOpen();
              }}
              className={menuItemClass}
            >
              <span>Mark open</span>
            </button>
          ) : null}
          {resolutionState === "snoozed" && onMarkDone ? (
            <button
              type="button"
              role="menuitem"
              data-card-action="mark_done"
              disabled={pendingResolve}
              onClick={() => {
                setOpen(false);
                onMarkDone();
              }}
              className={menuItemClass}
            >
              <span>Mark done</span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            data-artifact-ref={artifactId}
            data-card-action="open_full_card"
            onClick={() => {
              setOpen(false);
              onOpenFullCard();
            }}
            className={menuItemClass}
          >
            <span>Open full card</span>
          </button>
          {overflowActions.map((item, idx) => {
            switch (item.action) {
              case "send_message": {
                const disabled = !handlers?.onSendMessage;
                if (item.confirm && confirmingIdx === idx) {
                  return (
                    <div
                      key={`overflow:${idx}:confirm`}
                      data-card-action-confirm="send_message"
                      className="mt-1 flex flex-col gap-1 rounded-lg border border-[var(--attention-border)] bg-[var(--attention-subtle)] p-1.5"
                    >
                      <span className="px-1 text-[11px] font-medium text-[var(--attention-fg)]">
                        Prefill composer?
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          role="menuitem"
                          data-card-action="send_message_confirm"
                          disabled={disabled}
                          onClick={() => {
                            setOpen(false);
                            setConfirmingIdx(null);
                            handlers?.onSendMessage?.(item.text);
                          }}
                          className="state-transition flex-1 rounded-md bg-[var(--action-primary-bg)] px-2 py-1 text-xs font-medium text-[var(--action-primary-fg)] hover:opacity-90 disabled:opacity-45"
                        >
                          {item.label}
                        </button>
                        <button
                          type="button"
                          data-card-action="send_message_cancel"
                          onClick={() => setConfirmingIdx(null)}
                          className="state-transition rounded-md px-2 py-1 text-xs text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  );
                }
                return (
                  <button
                    key={`overflow:${idx}:send:${item.label}`}
                    type="button"
                    role="menuitem"
                    data-card-action="send_message"
                    data-card-action-placement="overflow"
                    data-card-action-confirm-required={item.confirm ? "true" : "false"}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      if (item.confirm) {
                        setConfirmingIdx(idx);
                      } else {
                        setOpen(false);
                        handlers?.onSendMessage?.(item.text);
                      }
                    }}
                    className={menuItemClass}
                  >
                    <span>{item.label}</span>
                  </button>
                );
              }

              case "open_artifact": {
                const isReferenced =
                  handlers?.availableArtifactIds !== undefined
                    ? handlers.availableArtifactIds.has(item.artifact_id)
                    : false;
                const disabled = !handlers?.onOpenArtifactById || !isReferenced;
                return (
                  <button
                    key={`overflow:${idx}:artifact:${item.artifact_id}`}
                    type="button"
                    role="menuitem"
                    data-card-action="open_artifact"
                    data-card-action-placement="overflow"
                    data-card-artifact-id={item.artifact_id}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      setOpen(false);
                      handlers?.onOpenArtifactById?.(item.artifact_id);
                    }}
                    className={menuItemClass}
                  >
                    <span>{item.label}</span>
                  </button>
                );
              }

              case "open_url": {
                const safe = parseSafeCardUrl(item.url);
                if (!safe) return null;
                return (
                  <a
                    key={`overflow:${idx}:url:${safe.href}`}
                    role="menuitem"
                    href={safe.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-card-action="open_url"
                    data-card-action-placement="overflow"
                    data-card-url-host={safe.host}
                    onClick={(e) => {
                      openExternalLinkInNewTab(e, safe.href);
                      setOpen(false);
                    }}
                    className={menuItemClass}
                  >
                    <span className="text-[var(--text-link)]">{item.label}</span>
                    <span
                      data-card-url-host-label="true"
                      className="rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-mono text-[10px] font-normal text-[var(--text-muted)]"
                    >
                      {safe.host}
                    </span>
                  </a>
                );
              }

              case "resolve": {
                if (resolutionState === item.state) return null;
                const disabled = !handlers?.onResolve || pendingResolve;
                return (
                  <button
                    key={`overflow:${idx}:resolve:${item.state}:${item.snooze_seconds ?? ""}`}
                    type="button"
                    role="menuitem"
                    data-card-action={item.state === "done" ? "mark_done" : "snooze"}
                    data-card-action-placement="overflow"
                    data-card-resolve-state={item.state}
                    data-card-snooze-seconds={item.snooze_seconds}
                    disabled={disabled}
                    onClick={() => {
                      if (disabled) return;
                      setOpen(false);
                      void handlers.onResolve?.(buildResolveRequest(item));
                    }}
                    className={menuItemClass}
                  >
                    <span>{item.label}</span>
                  </button>
                );
              }
            }
            return null;
          })}
        </div>
      ) : null}
    </div>
  );
}

export const CardArtifactView = memo(function CardArtifactView({
  card,
  compact = false,
  headerAccessory,
  hideOverflowActions = false,
  doneButton,
  onSendMessage,
  onOpenArtifactById,
  availableArtifactIds,
  onResolve,
  resolutionState,
  pendingResolve,
}: CardArtifactViewProps) {
  const handlers: CardActionHandlers = useMemo(
    () => ({
      onSendMessage,
      onOpenArtifactById,
      availableArtifactIds,
      onResolve,
      resolutionState,
      pendingResolve,
    }),
    [
      availableArtifactIds,
      onOpenArtifactById,
      onResolve,
      onSendMessage,
      pendingResolve,
      resolutionState,
    ],
  );

  const hasRootHeader = Boolean(card.title || card.subtitle || card.badge);
  const firstBlockHeader =
    !hasRootHeader && card.blocks[0]?.type === "header" ? card.blocks[0] : null;
  const bodyBlocks = firstBlockHeader ? card.blocks.slice(1) : card.blocks;

  let lastTopLevelActionsIdx = -1;
  for (let i = bodyBlocks.length - 1; i >= 0; i -= 1) {
    if (bodyBlocks[i]?.type === "actions") {
      lastTopLevelActionsIdx = i;
      break;
    }
  }

  return (
    <div
      data-artifact-card="true"
      data-card-version={card.version}
      data-card-compact={compact ? "true" : "false"}
      className={`flex min-w-0 flex-col gap-3 ${compact ? "p-3" : ""}`}
    >
      {hasRootHeader ? (
        <CardHeaderBand
          title={card.title}
          subtitle={card.subtitle}
          badge={card.badge}
          tone={card.tone}
          marker="root"
          accessory={headerAccessory}
        />
      ) : firstBlockHeader ? (
        <CardHeaderBand
          title={firstBlockHeader.title}
          subtitle={firstBlockHeader.subtitle}
          badge={firstBlockHeader.badge}
          tone={firstBlockHeader.tone}
          marker="block"
          accessory={headerAccessory}
        />
      ) : null}
      {bodyBlocks.map((block, idx) => (
        <CardBlockRenderer
          key={`${idx}:${block.type}`}
          block={block}
          depth={1}
          handlers={handlers}
          hideOverflowActions={hideOverflowActions}
          doneButton={idx === lastTopLevelActionsIdx ? doneButton : undefined}
        />
      ))}
      {doneButton && lastTopLevelActionsIdx === -1 ? (
        <div data-card-block="actions" className="flex flex-wrap items-center gap-2">
          {doneButton}
        </div>
      ) : null}
    </div>
  );
});

export interface InlineCardPreviewProps {
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
  cardActions?: CardActionHandlers;
  resolution?: MessageRow["resolution"];
  onResolve?: (request: MessageResolutionRequest) => Promise<void> | void;
}

/**
 * Inline thread renderer for `kind === "card"` artifacts.
 * Parses `artifact.inlinePreview` against `CardArtifactSchema`; if absent, truncated,
 * or invalid, falls back cleanly to a compact `ArtifactChip`.
 */
export const InlineCardPreview = memo(function InlineCardPreview({
  artifact,
  onOpen,
  cardActions,
  resolution,
  onResolve,
}: InlineCardPreviewProps) {
  const parsed = useMemo(() => {
    if (!artifact.inlinePreview) return null;
    const res = parseCardArtifact(artifact.inlinePreview);
    return res.ok ? res.card : null;
  }, [artifact.inlinePreview]);

  const serverState: MessageResolutionState | null = resolution?.state ?? null;
  const serverSnoozeUntil: string | undefined = resolution?.snoozeUntil;
  const [optimisticResolution, setOptimisticResolution] = useState<
    { state: MessageResolutionState | null; snoozeUntil?: string } | undefined
  >(undefined);
  const [pendingResolve, setPendingResolve] = useState(false);
  const [peekExpanded, setPeekExpanded] = useState(false);

  useEffect(() => {
    if (
      optimisticResolution !== undefined &&
      serverState === optimisticResolution.state &&
      (serverState !== "snoozed" || serverSnoozeUntil === optimisticResolution.snoozeUntil)
    ) {
      setOptimisticResolution(undefined);
    }
  }, [optimisticResolution, serverSnoozeUntil, serverState]);

  const effectiveState =
    optimisticResolution !== undefined ? optimisticResolution.state : serverState;
  const effectiveSnoozeUntil =
    optimisticResolution !== undefined ? optimisticResolution.snoozeUntil : serverSnoozeUntil;
  const isDone = effectiveState === "done";
  const isSnoozed = effectiveState === "snoozed";
  const isResolved = isDone || isSnoozed;

  const handleResolve = useCallback(
    (request: MessageResolutionRequest) => {
      if (!onResolve || pendingResolve) return;
      setOptimisticResolution({ state: request.state, snoozeUntil: request.snooze_until });
      if (request.state !== null) {
        setPeekExpanded(false);
      }
      setPendingResolve(true);
      void Promise.resolve(onResolve(request))
        .catch(() => {
          setOptimisticResolution(undefined);
        })
        .finally(() => {
          setPendingResolve(false);
        });
    },
    [onResolve, pendingResolve],
  );

  const overflowActions = useMemo(
    () => (parsed ? collectOverflowActions(parsed.blocks) : []),
    [parsed],
  );

  const hasExplicitPrimaryDone = useMemo(
    () => (parsed ? hasPrimaryResolveDoneAction(parsed.blocks) : false),
    [parsed],
  );

  const resolvedCardActions = useMemo<CardActionHandlers>(
    () => ({
      ...cardActions,
      onResolve: onResolve ? handleResolve : undefined,
      resolutionState: effectiveState,
      pendingResolve,
    }),
    [cardActions, effectiveState, handleResolve, onResolve, pendingResolve],
  );

  if (!parsed) {
    return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }

  const firstHeaderBlock = parsed.blocks[0]?.type === "header" ? parsed.blocks[0] : null;
  const cardTitle = parsed.title || firstHeaderBlock?.title || artifact.title || "Card";
  const cardHasHeader = Boolean(
    parsed.title || parsed.subtitle || parsed.badge || firstHeaderBlock,
  );

  const overflowMenu = (
    <CardHeaderOverflowMenu
      artifactId={artifact.artifactId}
      overflowActions={overflowActions}
      resolutionState={effectiveState}
      pendingResolve={pendingResolve}
      onMarkOpen={onResolve ? () => handleResolve({ state: null }) : undefined}
      onMarkDone={onResolve ? () => handleResolve({ state: "done" }) : undefined}
      onOpenFullCard={() => onOpen(artifact)}
      handlers={resolvedCardActions}
    />
  );

  if (isResolved && !peekExpanded) {
    const snoozeLabel = isSnoozed ? formatSnoozeUntilLabel(effectiveSnoozeUntil) : null;
    return (
      <div
        data-inline-artifact-preview={artifact.artifactId}
        data-artifact-kind="card"
        data-card-resolved={effectiveState ?? undefined}
        data-card-collapsed="true"
        data-card-snooze-until={isSnoozed ? effectiveSnoozeUntil : undefined}
        className="flex w-full max-w-xl items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)]/70 px-3 py-1.5 text-[var(--text-muted)]"
      >
        <span
          aria-hidden="true"
          className={
            isDone
              ? "shrink-0 text-[var(--callout-tip-title)]"
              : "shrink-0 text-[var(--text-muted)]"
          }
        >
          {isDone ? <CheckIcon size={14} /> : <ClockIcon size={14} />}
        </span>
        <button
          type="button"
          data-card-peek-toggle="true"
          aria-expanded={false}
          aria-label={`Expand ${effectiveState} card: ${cardTitle}`}
          onClick={() => setPeekExpanded(true)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          <span className="min-w-0 flex-1 truncate">{cardTitle}</span>
          {snoozeLabel ? (
            <span
              data-card-snooze-label="true"
              className="shrink-0 text-[11px] font-normal text-[var(--text-muted)]"
            >
              {snoozeLabel}
            </span>
          ) : null}
          <span aria-hidden="true" className="shrink-0">
            <ChevronRightIcon size={14} />
          </span>
        </button>
        {overflowMenu}
      </div>
    );
  }

  const expandButton = (
    <button
      type="button"
      data-artifact-ref={artifact.artifactId}
      aria-label="Open card"
      title="Open card"
      onClick={() => onOpen(artifact)}
      className="state-transition flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
    >
      <ExpandIcon />
    </button>
  );

  const hasOverflowMenu = overflowActions.length > 0 || isResolved;

  const headerAccessory = (
    <>
      {isResolved ? (
        <button
          type="button"
          data-card-peek-toggle="true"
          aria-expanded={true}
          aria-label={`Collapse ${effectiveState} card: ${cardTitle}`}
          title="Collapse"
          onClick={() => setPeekExpanded(false)}
          className="state-transition flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          <ChevronDownIcon size={15} />
        </button>
      ) : null}
      {hasOverflowMenu ? overflowMenu : expandButton}
    </>
  );

  const doneButton =
    onResolve && !isDone && !hasExplicitPrimaryDone ? (
      <button
        type="button"
        data-card-action="mark_done"
        disabled={pendingResolve}
        onClick={() => handleResolve({ state: "done" })}
        className="touch-target state-transition inline-flex items-center justify-center rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)] disabled:opacity-45"
      >
        Done
      </button>
    ) : undefined;

  return (
    <div
      data-inline-artifact-preview={artifact.artifactId}
      data-artifact-kind="card"
      data-card-resolved={isResolved ? (effectiveState ?? undefined) : undefined}
      data-card-collapsed={isResolved ? "false" : undefined}
      data-card-snooze-until={isSnoozed ? effectiveSnoozeUntil : undefined}
      className="w-full max-w-xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
    >
      {cardHasHeader ? (
        <CardArtifactView
          card={parsed}
          compact
          headerAccessory={headerAccessory}
          hideOverflowActions
          doneButton={doneButton}
          {...resolvedCardActions}
        />
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
              {artifact.title}
            </span>
            <div className="flex shrink-0 items-center gap-1">{headerAccessory}</div>
          </div>
          <CardArtifactView
            card={parsed}
            compact
            hideOverflowActions
            doneButton={doneButton}
            {...resolvedCardActions}
          />
        </>
      )}
    </div>
  );
});
