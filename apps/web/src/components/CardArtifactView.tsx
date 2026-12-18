import {
  CARD_MAX_SECTION_DEPTH,
  type CardAction,
  type CardActionsBlock,
  type CardArtifact,
  type CardBlock,
  type CardCodeBlock,
  type CardFieldsBlock,
  type CardSectionBlock,
  type CardTableAlign,
  type CardTableBlock,
  type CardTableCell,
  type CardTone,
  parseCardArtifact,
  parseSafeCardUrl,
} from "@unharness/protocol";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { copyTextToClipboard } from "../lib/artifacts";
import type { ArtifactRef } from "../lib/timeline";
import { ArtifactChip } from "./ArtifactChip";
import { HighlightedCode } from "./HighlightedCode";
import { ChevronDownIcon, ChevronRightIcon, ExpandIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";

export interface CardActionHandlers {
  /** Prefill the composer with `text` for user review (never blind auto-send). */
  onSendMessage?: (text: string) => void;
  /** Open an artifact referenced in the current session by ID. */
  onOpenArtifactById?: (artifactId: string) => void;
  /** Artifact IDs referenced in the current session; unreferenced IDs are refused. */
  availableArtifactIds?: ReadonlySet<string>;
}

export interface CardArtifactViewProps extends CardActionHandlers {
  card: CardArtifact;
  compact?: boolean;
  /** Optional inline accessory placed beside the header badge (e.g. expand button). */
  headerAccessory?: ReactNode;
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
const INLINE_CARD_URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

function trimCardUrlTrailingPunctuation(raw: string): string {
  let candidate = raw;
  while (candidate.length > 0) {
    const last = candidate[candidate.length - 1];
    if (last === ")" || last === "]" || last === "}") {
      const open = last === ")" ? "(" : last === "]" ? "[" : "{";
      const opens = candidate.split(open).length - 1;
      const closes = candidate.split(last).length - 1;
      if (closes > opens) {
        candidate = candidate.slice(0, -1);
        continue;
      }
      break;
    }
    if (last && ".,;:!?'".includes(last)) {
      candidate = candidate.slice(0, -1);
      continue;
    }
    break;
  }
  return candidate;
}

function renderLinkedCardText(text: string): ReactNode {
  if (!/https?:\/\//i.test(text)) return text;
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = 0;
  INLINE_CARD_URL_RE.lastIndex = 0;

  let match = INLINE_CARD_URL_RE.exec(text);
  while (match !== null) {
    const raw = match[0];
    const start = match.index;
    const candidate = trimCardUrlTrailingPunctuation(raw);
    const safe = candidate ? parseSafeCardUrl(candidate) : null;
    if (safe) {
      if (start > cursor) {
        parts.push(text.slice(cursor, start));
      }
      parts.push(
        <a
          key={`url:${matchIndex}:${safe.href}`}
          href={safe.href}
          target="_blank"
          rel="noopener noreferrer"
          data-card-inline-link="true"
          className="break-all text-[var(--text-link)] underline decoration-current/45 underline-offset-2 hover:text-[var(--text-link-hover)]"
        >
          {candidate}
        </a>,
      );
      cursor = start + candidate.length;
      matchIndex += 1;
    }
    match = INLINE_CARD_URL_RE.exec(text);
  }

  if (parts.length === 0) return text;
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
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

function CardActionsView({
  block,
  onSendMessage,
  onOpenArtifactById,
  availableArtifactIds,
}: { block: CardActionsBlock } & CardActionHandlers) {
  const [confirmingIndex, setConfirmingIndex] = useState<number | null>(null);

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
            className="touch-target state-transition inline-flex items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] px-3.5 text-sm font-medium text-[var(--text-link)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-link-hover)]"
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
    }
  };

  return (
    <div data-card-block="actions" className="flex flex-wrap items-center gap-2">
      {block.items.map(renderAction)}
    </div>
  );
}

function CardSectionView({
  block,
  depth,
  handlers,
}: {
  block: CardSectionBlock;
  depth: number;
  handlers: CardActionHandlers;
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
}: {
  block: CardBlock;
  depth: number;
  handlers: CardActionHandlers;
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
      return <CardSectionView block={block} depth={depth} handlers={handlers} />;

    case "actions":
      return <CardActionsView block={block} {...handlers} />;
  }
}

export const CardArtifactView = memo(function CardArtifactView({
  card,
  compact = false,
  headerAccessory,
  onSendMessage,
  onOpenArtifactById,
  availableArtifactIds,
}: CardArtifactViewProps) {
  const handlers: CardActionHandlers = useMemo(
    () => ({
      onSendMessage,
      onOpenArtifactById,
      availableArtifactIds,
    }),
    [availableArtifactIds, onOpenArtifactById, onSendMessage],
  );

  const hasRootHeader = Boolean(card.title || card.subtitle || card.badge);
  const firstBlockHeader =
    !hasRootHeader && card.blocks[0]?.type === "header" ? card.blocks[0] : null;
  const bodyBlocks = firstBlockHeader ? card.blocks.slice(1) : card.blocks;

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
        />
      ))}
    </div>
  );
});

export interface InlineCardPreviewProps {
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
  cardActions?: CardActionHandlers;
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
}: InlineCardPreviewProps) {
  const parsed = useMemo(() => {
    if (!artifact.inlinePreview) return null;
    const res = parseCardArtifact(artifact.inlinePreview);
    return res.ok ? res.card : null;
  }, [artifact.inlinePreview]);

  if (!parsed) {
    return <ArtifactChip artifact={artifact} onOpen={onOpen} />;
  }

  const cardHasHeader = Boolean(
    parsed.title || parsed.subtitle || parsed.badge || parsed.blocks[0]?.type === "header",
  );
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

  return (
    <div
      data-inline-artifact-preview={artifact.artifactId}
      data-artifact-kind="card"
      className="w-full max-w-xl overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
    >
      {cardHasHeader ? (
        <CardArtifactView card={parsed} compact headerAccessory={expandButton} {...cardActions} />
      ) : (
        <>
          <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
              {artifact.title}
            </span>
            {expandButton}
          </div>
          <CardArtifactView card={parsed} compact {...cardActions} />
        </>
      )}
    </div>
  );
});
