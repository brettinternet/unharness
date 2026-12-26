import {
  createContext,
  Fragment,
  lazy,
  memo,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { openExternalLinkInNewTab } from "../lib/external-link";
import {
  type CalloutKind,
  extractPlainText,
  formatDisplayHost,
  formatTableAsDelimited,
  type InlineNode,
  type MarkdownBlock,
  type MessageJumpTarget,
  parseMarkdownBlock,
  parseUserMessageBlocks,
  splitMarkdownBlocks,
  type TableAlignment,
  type UserMessageBlock,
  type UserMessageInline,
} from "../lib/markdown";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { HighlightedCode } from "./HighlightedCode";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon, CopyIcon } from "./Icons";

const MathContent = lazy(() => import("./MathContent").then((m) => ({ default: m.MathContent })));

const MermaidBlock = lazy(() =>
  import("./MermaidBlock").then((m) => ({ default: m.MermaidBlock })),
);

const CODE_COLLAPSE_THRESHOLD = 40;
const CODE_COLLAPSE_PREVIEW_LINES = 20;
const COMPACT_CODE_COLLAPSE_LINES = 4;
const COMPACT_CODE_PREVIEW_LINES = 3;
const COMPACT_CODE_COLLAPSE_CHARS = 220;
const COMPACT_CODE_PREVIEW_CHARS = 180;
const WIDE_CODE_LINE_CHARS = 68;
const WIDE_TABLE_COLUMN_COUNT = 5;
const WIDE_TABLE_TOTAL_CHARS = 68;

function isTableWideByContent(headers: InlineNode[][], rows: InlineNode[][][]): boolean {
  if (headers.length >= WIDE_TABLE_COLUMN_COUNT) return true;
  const colWidths = headers.map((h) => extractPlainText(h).trim().length);
  const sampleLimit = Math.min(rows.length, 25);
  for (let r = 0; r < sampleLimit; r += 1) {
    const row = rows[r];
    if (!row) continue;
    for (let c = 0; c < colWidths.length; c += 1) {
      const cell = row[c];
      if (!cell) continue;
      const len = extractPlainText(cell).trim().length;
      if (len > (colWidths[c] ?? 0)) colWidths[c] = len;
    }
  }
  const totalChars =
    colWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, colWidths.length - 1) * 3;
  return totalChars > WIDE_TABLE_TOTAL_CHARS;
}

function CodeBlock({
  lang,
  code,
  allowBreakout = false,
  compact = false,
  className = "my-2",
}: {
  lang: string;
  code: string;
  allowBreakout?: boolean;
  compact?: boolean;
  className?: string;
}) {
  const { copied, copy } = useCopyFeedback(code);
  const [wrapped, setWrapped] = useState(compact);
  const [expanded, setExpanded] = useState(false);

  const lines = useMemo(() => code.split("\n"), [code]);
  const isWide = useMemo(
    () => !compact && allowBreakout && lines.some((line) => line.length > WIDE_CODE_LINE_CHARS),
    [allowBreakout, compact, lines],
  );
  const lineCount = lines.length;
  const isTall = compact
    ? lineCount > COMPACT_CODE_COLLAPSE_LINES || code.length > COMPACT_CODE_COLLAPSE_CHARS
    : lineCount > CODE_COLLAPSE_THRESHOLD;
  const isCollapsed = isTall && !expanded;
  const displayCode = useMemo(() => {
    if (!isCollapsed) return code;
    if (compact) {
      const slicedLines = lines.slice(0, COMPACT_CODE_PREVIEW_LINES).join("\n");
      if (slicedLines.length > COMPACT_CODE_PREVIEW_CHARS) {
        return `${slicedLines.slice(0, COMPACT_CODE_PREVIEW_CHARS).trimEnd()}…`;
      }
      return slicedLines;
    }
    return lines.slice(0, CODE_COLLAPSE_PREVIEW_LINES).join("\n");
  }, [code, compact, isCollapsed, lines]);

  return (
    <div
      data-code-lang={lang || undefined}
      data-breakout={isWide ? "true" : undefined}
      className={`md-breakout ${className} overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)]`}
    >
      <div className="flex items-center justify-between gap-2 bg-[var(--surface-code-header)] py-1 pr-1.5 pl-3 text-xs text-[var(--text-muted)]">
        <span className="truncate font-mono">{lang || "code"}</span>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            data-testid="wrap-code-button"
            aria-pressed={wrapped}
            aria-label={wrapped ? "Disable word wrap" : "Enable word wrap"}
            onClick={() => setWrapped((prev) => !prev)}
            className={`state-transition rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${
              wrapped ? "bg-[var(--surface-subtle)] text-[var(--text-primary)]" : ""
            }`}
          >
            Wrap
          </button>
          <button
            type="button"
            data-testid="copy-code-button"
            aria-label="Copy code"
            onClick={copy}
            className="state-transition flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <div className="relative">
        <pre
          data-code-wrapped={wrapped ? "true" : "false"}
          data-code-collapsed={isCollapsed ? "true" : "false"}
          className={`${compact ? "p-2.5 text-xs" : "p-3 text-sm"} leading-[1.5] text-[var(--text-primary)] ${
            wrapped ? "whitespace-pre-wrap break-words" : "overflow-x-auto"
          }`}
        >
          <HighlightedCode code={displayCode} lang={lang} />
        </pre>
        {isCollapsed ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--surface-code)] to-transparent"
          />
        ) : null}
      </div>
      {isTall ? (
        <button
          type="button"
          data-testid="expand-code-button"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
          className="state-transition flex w-full items-center justify-center gap-1 border-t border-[var(--border-subtle)] bg-[var(--surface-code-header)] py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {expanded ? (
            <>
              <ChevronUpIcon size={14} />
              Collapse
            </>
          ) : (
            <>
              <ChevronDownIcon size={14} />
              {compact && lineCount <= COMPACT_CODE_COLLAPSE_LINES
                ? "Show full command"
                : `Show all ${lineCount} lines`}
            </>
          )}
        </button>
      ) : null}
    </div>
  );
}

const CALLOUT_LABELS: Record<CalloutKind, string> = {
  note: "Note",
  tip: "Tip",
  warning: "Warning",
  important: "Important",
  caution: "Caution",
};

const CALLOUT_STYLES: Record<CalloutKind, { container: string; title: string }> = {
  note: {
    container:
      "border-[var(--callout-note-border)] bg-[var(--callout-note-bg)] text-[var(--text-primary)]",
    title: "text-[var(--callout-note-title)]",
  },
  tip: {
    container:
      "border-[var(--callout-tip-border)] bg-[var(--callout-tip-bg)] text-[var(--text-primary)]",
    title: "text-[var(--callout-tip-title)]",
  },
  warning: {
    container:
      "border-[var(--callout-warning-border)] bg-[var(--callout-warning-bg)] text-[var(--text-primary)]",
    title: "text-[var(--callout-warning-title)]",
  },
  important: {
    container:
      "border-[var(--callout-important-border)] bg-[var(--callout-important-bg)] text-[var(--text-primary)]",
    title: "text-[var(--callout-important-title)]",
  },
  caution: {
    container:
      "border-[var(--callout-caution-border)] bg-[var(--callout-caution-bg)] text-[var(--text-primary)]",
    title: "text-[var(--callout-caution-title)]",
  },
};

function alignmentClass(align: TableAlignment | undefined): string {
  switch (align) {
    case "center":
      return "text-center";
    case "right":
      return "text-right";
    default:
      return "text-left";
  }
}

function TableBlock({
  alignments,
  headers,
  rows,
  keyPrefix,
  allowBreakout = false,
}: {
  alignments: TableAlignment[];
  headers: InlineNode[][];
  rows: InlineNode[][][];
  keyPrefix: string;
  allowBreakout?: boolean;
}) {
  const csvText = useMemo(() => formatTableAsDelimited(headers, rows, ","), [headers, rows]);
  const tsvText = useMemo(() => formatTableAsDelimited(headers, rows, "\t"), [headers, rows]);
  const { copied: copiedCsv, copy: copyCsv } = useCopyFeedback(csvText);
  const { copied: copiedTsv, copy: copyTsv } = useCopyFeedback(tsvText);

  const wideByContent = useMemo(
    () => allowBreakout && isTableWideByContent(headers, rows),
    [allowBreakout, headers, rows],
  );
  const [measuredWide, setMeasuredWide] = useState(false);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [canScrollRight, setCanScrollRight] = useState(false);

  useEffect(() => {
    setMeasuredWide(false);
  }, [csvText]);

  const updateScrollCue = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const overflows = el.scrollWidth - el.clientWidth > 2;
    if (allowBreakout && overflows) {
      setMeasuredWide(true);
    }
    setCanScrollRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
  }, [allowBreakout]);

  useEffect(() => {
    updateScrollCue();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateScrollCue);
    observer.observe(el);
    return () => observer.disconnect();
  }, [updateScrollCue]);

  const isWide = allowBreakout && (wideByContent || measuredWide);

  return (
    <div
      data-breakout={isWide ? "true" : undefined}
      className="md-breakout my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
    >
      <div className="flex items-center justify-end gap-1 border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] px-1.5 py-1 text-xs text-[var(--text-muted)]">
        <button
          type="button"
          data-testid="copy-table-csv"
          aria-label="Copy table as CSV"
          onClick={copyCsv}
          className="state-transition flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copiedCsv ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          {copiedCsv ? "Copied" : "CSV"}
        </button>
        <button
          type="button"
          data-testid="copy-table-tsv"
          aria-label="Copy table as TSV"
          onClick={copyTsv}
          className="state-transition flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copiedTsv ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          {copiedTsv ? "Copied" : "TSV"}
        </button>
      </div>
      <div className="relative">
        <div
          ref={scrollRef}
          onScroll={updateScrollCue}
          data-table-scroll="true"
          data-scroll-overflow={canScrollRight ? "right" : "none"}
          className="overflow-x-auto overscroll-x-contain"
        >
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border-strong)]">
                {headers.map((header, idx) => {
                  const align = alignments[idx] ?? null;
                  return (
                    <th
                      key={`${keyPrefix}-th-${idx}`}
                      data-align={align ?? undefined}
                      className={`whitespace-nowrap px-2.5 py-1.5 font-semibold text-[var(--text-primary)] ${alignmentClass(align)}`}
                    >
                      {renderInlineNodes(header, `${keyPrefix}-th-${idx}`)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr
                  key={`${keyPrefix}-tr-${rowIdx}`}
                  className="border-b border-[var(--border-subtle)] last:border-b-0"
                >
                  {row.map((cell, cellIdx) => {
                    const align = alignments[cellIdx] ?? null;
                    return (
                      <td
                        key={`${keyPrefix}-td-${rowIdx}-${cellIdx}`}
                        data-align={align ?? undefined}
                        className={`px-2.5 py-1.5 text-[var(--text-primary)] ${alignmentClass(align)}`}
                      >
                        {renderInlineNodes(cell, `${keyPrefix}-td-${rowIdx}-${cellIdx}`)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {canScrollRight ? (
          <div
            aria-hidden="true"
            data-testid="table-scroll-fade"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--surface-canvas)] to-transparent"
          />
        ) : null}
      </div>
    </div>
  );
}

const LINK_CLASS = "group text-[var(--text-link)] no-underline hover:text-[var(--text-link-hover)]";
const LINK_LABEL_CLASS =
  "underline decoration-[var(--text-link)]/40 underline-offset-2 group-hover:decoration-[var(--text-link-hover)]";

const MessageJumpContext = createContext<((target: MessageJumpTarget) => void) | undefined>(
  undefined,
);

function MessageJumpInline({
  messageId,
  seq,
  children,
}: {
  messageId: string;
  seq: number;
  children: ReactNode;
}) {
  const onJumpToMessage = useContext(MessageJumpContext);
  if (!onJumpToMessage) {
    return <>{children}</>;
  }
  return (
    <button
      type="button"
      data-message-jump-id={messageId}
      data-message-jump-seq={seq}
      onClick={(event) => {
        event.stopPropagation();
        onJumpToMessage({ messageId, seq });
      }}
      className={`${LINK_CLASS} inline cursor-pointer border-0 bg-transparent p-0 font-inherit text-left align-baseline`}
    >
      <span className={LINK_LABEL_CLASS}>{children}</span>
    </button>
  );
}

function renderHostPill(host: string): ReactNode {
  return (
    <span className="ml-1 inline-flex items-center gap-0.5 whitespace-nowrap rounded-full border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-xs font-normal leading-tight text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]">
      {host}
      <span aria-hidden="true" className="opacity-75">
        ↗
      </span>
    </span>
  );
}

function renderInlineNodes(
  nodes: readonly InlineNode[],
  keyPrefix: string,
  insideLink = false,
): ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-1.5 py-0.5 text-[0.875em] text-[var(--text-primary)]"
          >
            {node.text}
          </code>
        );
      case "math":
        return (
          <Suspense
            key={key}
            fallback={<code>{node.display ? `$$${node.tex}$$` : `$${node.tex}$`}</code>}
          >
            <MathContent tex={node.tex} displayMode={node.display} />
          </Suspense>
        );
      case "strong":
        return (
          <strong key={key} className="font-semibold">
            {renderInlineNodes(node.children, key, insideLink)}
          </strong>
        );
      case "em":
        return <em key={key}>{renderInlineNodes(node.children, key, insideLink)}</em>;
      case "del":
        return <del key={key}>{renderInlineNodes(node.children, key, insideLink)}</del>;
      case "link": {
        if (insideLink) {
          return <Fragment key={key}>{renderInlineNodes(node.children, key, true)}</Fragment>;
        }
        const visibleText = extractPlainText(node.children).toLowerCase();
        const displayHost = formatDisplayHost(node.host);
        const showHost = displayHost.length > 0 && !visibleText.includes(displayHost.toLowerCase());
        const isWebLink = node.href.startsWith("http://") || node.href.startsWith("https://");
        return (
          <a
            key={key}
            href={node.href}
            target={isWebLink ? "_blank" : undefined}
            rel="noopener noreferrer nofollow"
            title={node.href}
            data-link-host={node.host}
            onClick={isWebLink ? (e) => openExternalLinkInNewTab(e, node.href) : undefined}
            className={LINK_CLASS}
          >
            <span className={LINK_LABEL_CLASS}>{renderInlineNodes(node.children, key, true)}</span>
            {showHost ? renderHostPill(displayHost) : null}
          </a>
        );
      }
      case "message_jump": {
        if (insideLink) {
          return <Fragment key={key}>{renderInlineNodes(node.children, key, true)}</Fragment>;
        }
        return (
          <MessageJumpInline key={key} messageId={node.messageId} seq={node.seq}>
            {renderInlineNodes(node.children, key, true)}
          </MessageJumpInline>
        );
      }
      case "inert_image": {
        const label = node.alt.length > 0 ? node.alt : "Image";
        if (node.href && node.host && !insideLink) {
          const href = node.href;
          return (
            <a
              key={key}
              href={href}
              target="_blank"
              rel="noopener noreferrer nofollow"
              title={href}
              data-inert-image="true"
              data-link-host={node.host}
              onClick={(e) => openExternalLinkInNewTab(e, href)}
              className={`${LINK_CLASS} text-sm`}
            >
              <span className={LINK_LABEL_CLASS}>{label}</span>
              {renderHostPill(formatDisplayHost(node.host))}
            </a>
          );
        }
        return (
          <span key={key} data-inert-image="true" className="text-sm text-[var(--text-muted)]">
            [{label}]
          </span>
        );
      }
      default:
        return null;
    }
  });
}

function renderBlock(
  block: MarkdownBlock,
  keyPrefix: string,
  nested = false,
  compact = false,
): ReactNode {
  switch (block.type) {
    case "heading": {
      const content = renderInlineNodes(block.inlines, keyPrefix);
      switch (block.level) {
        case 1:
          return (
            <h1 className="mt-3 mb-1.5 text-[1.25rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h1>
          );
        case 2:
          return (
            <h2 className="mt-3 mb-1.5 text-[1.125rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h2>
          );
        case 3:
          return (
            <h3 className="mt-2.5 mb-1 text-[1rem] font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h3>
          );
        default:
          return (
            <h4 className="mt-2 mb-1 text-sm font-semibold leading-[var(--leading-ui)] first:mt-0">
              {content}
            </h4>
          );
      }
    }
    case "code":
      return (
        <CodeBlock
          lang={block.lang}
          code={block.code}
          allowBreakout={!nested && !compact}
          compact={compact}
          className={compact ? "my-1.5" : "my-2"}
        />
      );
    case "mermaid":
      return (
        <Suspense
          fallback={
            <div
              data-mermaid-block="true"
              className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] px-3 py-2 text-xs text-[var(--text-muted)]"
            >
              Diagram
            </div>
          }
        >
          <MermaidBlock code={block.code} closed={block.closed} />
        </Suspense>
      );
    case "math":
      return (
        <Suspense
          fallback={
            <div
              data-math-block="true"
              data-math-loading="true"
              className="my-2 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] px-3 py-2 text-center font-mono text-sm text-[var(--text-secondary)]"
            >
              <code>{`$$${block.tex}$$`}</code>
            </div>
          }
        >
          <MathContent tex={block.tex} displayMode />
        </Suspense>
      );
    case "blockquote":
      return (
        <blockquote className="my-2 border-l-[3px] border-[var(--border-strong)] pl-3.5 text-[var(--text-secondary)]">
          {block.blocks.map((inner, idx) => (
            <Fragment key={`${keyPrefix}-bq-${idx}`}>
              {renderBlock(inner, `${keyPrefix}-bq-${idx}`, true)}
            </Fragment>
          ))}
        </blockquote>
      );
    case "callout": {
      const style = CALLOUT_STYLES[block.kind];
      return (
        <aside
          data-callout={block.kind}
          role="note"
          className={`my-2 rounded-r-xl border-l-[3px] px-3.5 py-2.5 ${style.container}`}
        >
          <div className={`mb-1 text-xs font-semibold uppercase tracking-wide ${style.title}`}>
            {CALLOUT_LABELS[block.kind]}
          </div>
          {block.blocks.map((inner, idx) => (
            <Fragment key={`${keyPrefix}-co-${idx}`}>
              {renderBlock(inner, `${keyPrefix}-co-${idx}`, true)}
            </Fragment>
          ))}
        </aside>
      );
    }
    case "details":
      return (
        <details
          data-markdown-details="true"
          className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
        >
          <summary className="cursor-pointer select-none px-3 py-2 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]">
            {renderInlineNodes(block.summary, `${keyPrefix}-summary`)}
          </summary>
          {block.blocks.length > 0 ? (
            <div className="border-t border-[var(--border-subtle)] px-3 py-2 text-sm">
              {block.blocks.map((inner, idx) => (
                <Fragment key={`${keyPrefix}-det-${idx}`}>
                  {renderBlock(inner, `${keyPrefix}-det-${idx}`, true)}
                </Fragment>
              ))}
            </div>
          ) : null}
        </details>
      );
    case "list": {
      const listSpacing = nested ? "mt-1 mb-0" : "my-2";
      const renderItems = () =>
        block.items.map((item, idx) => {
          const itemKey = `${keyPrefix}-li-${idx}`;
          if (item.checked !== undefined) {
            return (
              <li
                key={itemKey}
                data-task-item={item.checked ? "checked" : "unchecked"}
                className="-ml-5 list-none break-words"
              >
                <div className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    checked={item.checked}
                    disabled
                    readOnly
                    aria-label={item.checked ? "Completed task" : "Incomplete task"}
                    className="mt-1 h-4 w-4 shrink-0 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                  />
                  <span
                    className={item.checked ? "text-[var(--text-muted)] line-through" : undefined}
                  >
                    {renderInlineNodes(item.inlines, itemKey)}
                  </span>
                </div>
                {item.children.length > 0 ? (
                  <div className="pl-5">
                    {item.children.map((child, childIdx) => (
                      <Fragment key={`${itemKey}-c-${childIdx}`}>
                        {renderBlock(child, `${itemKey}-c-${childIdx}`, true)}
                      </Fragment>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          }

          return (
            <li key={itemKey} className="break-words">
              {renderInlineNodes(item.inlines, itemKey)}
              {item.children.map((child, childIdx) => (
                <Fragment key={`${itemKey}-c-${childIdx}`}>
                  {renderBlock(child, `${itemKey}-c-${childIdx}`, true)}
                </Fragment>
              ))}
            </li>
          );
        });

      if (block.ordered) {
        return (
          <ol
            start={block.start}
            className={`${listSpacing} list-decimal space-y-1 pl-5 leading-[var(--leading-prose)]`}
          >
            {renderItems()}
          </ol>
        );
      }
      return (
        <ul className={`${listSpacing} list-disc space-y-1 pl-5 leading-[var(--leading-prose)]`}>
          {renderItems()}
        </ul>
      );
    }
    case "hr":
      return <hr className="my-3 border-0 border-t border-[var(--border-subtle)]" />;
    case "table":
      return (
        <TableBlock
          alignments={block.alignments}
          headers={block.headers}
          rows={block.rows}
          keyPrefix={keyPrefix}
          allowBreakout={!nested}
        />
      );
    case "paragraph":
      return (
        <p
          className={`${compact ? "my-1.5" : "my-[var(--prose-block-gap)]"} whitespace-pre-wrap break-words first:mt-0 last:mb-0`}
        >
          {renderInlineNodes(block.inlines, keyPrefix)}
        </p>
      );
  }
}

const MemoizedMarkdownBlock = memo(function MemoizedMarkdownBlock({
  blockText,
  index,
  compact = false,
}: {
  blockText: string;
  index: number;
  compact?: boolean;
}) {
  const parsed = useMemo(() => parseMarkdownBlock(blockText), [blockText]);
  return <>{renderBlock(parsed, `b${index}`, false, compact)}</>;
});

export interface MarkdownContentProps {
  text: string;
  className?: string;
  compact?: boolean;
  onJumpToMessage?: (target: MessageJumpTarget) => void;
}

/**
 * Incremental block-memoized Markdown renderer.
 * Finished blocks stay memoized while only the trailing block re-parses during streaming.
 */
export const MarkdownContent = memo(function MarkdownContent({
  text,
  className,
  compact = false,
  onJumpToMessage,
}: MarkdownContentProps) {
  const blocks = useMemo(() => splitMarkdownBlocks(text), [text]);

  if (blocks.length === 0) {
    return null;
  }

  const content = (
    <div className={className}>
      {blocks.map((blockText, index) => (
        <MemoizedMarkdownBlock key={index} blockText={blockText} index={index} compact={compact} />
      ))}
    </div>
  );

  if (!onJumpToMessage) {
    return content;
  }
  return (
    <MessageJumpContext.Provider value={onJumpToMessage}>{content}</MessageJumpContext.Provider>
  );
});

function renderUserMessageInlines(
  nodes: readonly UserMessageInline[],
  keyPrefix: string,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-i${index}`;
    switch (node.type) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "code":
        return (
          <code
            key={key}
            data-user-inline-code="true"
            className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-code)] px-1.5 py-0.5 font-mono text-[0.875em] text-[var(--text-primary)]"
          >
            {node.text}
          </code>
        );
      case "link": {
        const isWebLink = node.protocol === "http:" || node.protocol === "https:";
        return (
          <a
            key={`${key}:${node.href}`}
            href={node.href}
            target={isWebLink ? "_blank" : undefined}
            rel="noopener noreferrer nofollow"
            title={node.href}
            data-link-host={node.host}
            data-user-inline-link="true"
            onClick={isWebLink ? (e) => openExternalLinkInNewTab(e, node.href) : undefined}
            className="break-all text-[var(--text-link)] underline decoration-current/45 underline-offset-2 hover:text-[var(--text-link-hover)]"
          >
            {node.text}
          </a>
        );
      }
      default:
        return null;
    }
  });
}

function renderUserMessageBlocks(
  blocks: readonly UserMessageBlock[],
  keyPrefix: string,
): ReactNode {
  if (blocks.length === 1 && blocks[0]?.type === "text") {
    return renderUserMessageInlines(blocks[0].inlines, `${keyPrefix}-0`);
  }
  return blocks.map((block, index) => {
    const key = `${keyPrefix}-b${index}`;
    switch (block.type) {
      case "text":
        return (
          <div key={key} className="whitespace-pre-wrap break-words">
            {renderUserMessageInlines(block.inlines, key)}
          </div>
        );
      case "code":
        return (
          <CodeBlock
            key={key}
            lang={block.lang}
            code={block.code}
            allowBreakout={false}
            className="my-1.5 first:mt-0 last:mb-0"
          />
        );
      case "blockquote":
        return (
          <blockquote
            key={key}
            data-user-blockquote="true"
            className="my-1.5 rounded-r-lg border-l-[3px] border-[var(--border-strong)] bg-[var(--surface-canvas)]/45 py-1 pr-2.5 pl-3 text-[0.9375em] text-[var(--text-secondary)] first:mt-0 last:mb-0"
          >
            {renderUserMessageBlocks(block.blocks, key)}
          </blockquote>
        );
      default:
        return null;
    }
  });
}

/**
 * Chat-safe Markdown renderer for user bubbles: renders fenced code blocks, inline code spans,
 * `> ` blockquotes, and code-aware bare links while keeping single line breaks and leaving
 * headings, lists, emphasis, tables, horizontal rules, and math as literal text.
 */
export const UserMessageContent = memo(function UserMessageContent({ text }: { text: string }) {
  const blocks = useMemo(() => parseUserMessageBlocks(text), [text]);
  if (blocks.length === 0) return null;
  return <>{renderUserMessageBlocks(blocks, "u")}</>;
});
