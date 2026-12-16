import {
  memo,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useFocusTrap } from "../lib/a11y";
import {
  clampLightboxPan,
  clampLightboxScale,
  computePinchTransform,
  countJsonNodes,
  type DelimitedFormat,
  detectDelimitedFormat,
  type EnhancedDiffLine,
  formatJsonPath,
  type LightboxPoint,
  type LightboxTransform,
  MIN_LIGHTBOX_SCALE,
  parseDelimitedText,
  parseEnhancedDiff,
  parseJsonForTree,
  serializeJsonNodeValue,
  sortTableRows,
} from "../lib/artifact-viewers";
import {
  type ArtifactFetchResult,
  copyTextToClipboard,
  decodeArtifactText,
  fetchArtifactBody,
  formatByteSize,
  getSafeImageMimeType,
} from "../lib/artifacts";
import { createInteractiveDragHandlers } from "../lib/gestures";
import type { ArtifactRef } from "../lib/timeline";
import { DraftCard } from "./DraftCard";
import { HighlightedCode } from "./HighlightedCode";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CompressIcon,
  DownloadIcon,
  ExpandIcon,
} from "./Icons";
import { MarkdownContent } from "./MarkdownContent";

export interface ArtifactViewerProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef | null;
  initialFullscreen?: boolean;
  visualState?: "open" | "closed";
  /** Optional ordered media gallery for lightbox prev/next stepping. */
  gallery?: readonly ArtifactRef[];
  onSelectArtifact?: (artifact: ArtifactRef) => void;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  onClose: () => void;
}

const KIND_LABELS: Record<ArtifactRef["kind"], string> = {
  markdown: "Markdown",
  html: "HTML",
  svg: "SVG",
  diff: "Diff",
  image: "Image",
  json: "JSON",
  text: "Text",
  draft: "Draft",
};

const TEXT_COPYABLE_KINDS = new Set<ArtifactRef["kind"]>([
  "markdown",
  "diff",
  "json",
  "text",
  "html",
  "svg",
]);

const DEFAULT_LIGHTBOX_TRANSFORM: LightboxTransform = { scale: 1, tx: 0, ty: 0 };

// ---------------------------------------------------------------------------
// Enhanced Diff View (line numbers, intra-line word highlights, multi-file jump)
// ---------------------------------------------------------------------------

function DiffLineBody({ line }: { line: EnhancedDiffLine }) {
  if (!line.segments || line.segments.length === 0) {
    return <>{line.text.length > 0 ? line.text : " "}</>;
  }
  const prefix = line.text.slice(0, 1);
  const markClass =
    line.kind === "add"
      ? "rounded-[2px] bg-[var(--diff-add-word-bg)] text-inherit"
      : "rounded-[2px] bg-[var(--diff-remove-word-bg)] text-inherit";

  return (
    <>
      {prefix}
      {line.segments.map((seg, idx) =>
        seg.changed ? (
          <mark key={idx} data-diff-word-change="true" className={markClass}>
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </>
  );
}

export const DiffView = memo(function DiffView({ text }: { text: string }) {
  const parsed = useMemo(() => parseEnhancedDiff(text), [text]);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const jumpToFile = useCallback((fileIndex: number) => {
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-diff-file-index="${fileIndex}"]`,
    );
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  const fileStartLineMap = useMemo(() => {
    const map = new Map<number, number>();
    for (const file of parsed.files) {
      map.set(file.lineIndex, file.index);
    }
    return map;
  }, [parsed.files]);

  return (
    <div ref={containerRef} className="flex min-w-0 flex-col gap-2">
      {parsed.files.length > 1 ? (
        <nav
          aria-label="Diff files"
          data-testid="diff-file-nav"
          className="flex flex-wrap items-center gap-1.5"
        >
          {parsed.files.map((file) => {
            const shortName = file.path.split("/").at(-1) || file.path;
            return (
              <button
                key={`${file.index}:${file.path}`}
                type="button"
                title={file.path}
                data-diff-file-jump={file.index}
                onClick={() => jumpToFile(file.index)}
                className="state-transition inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 font-mono text-xs text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
              >
                <span className="max-w-[14rem] truncate">{shortName}</span>
                {file.additions > 0 ? (
                  <span className="text-[var(--diff-add-text)]">+{file.additions}</span>
                ) : null}
                {file.deletions > 0 ? (
                  <span className="text-[var(--diff-remove-text)]">-{file.deletions}</span>
                ) : null}
              </button>
            );
          })}
        </nav>
      ) : null}

      <div
        data-artifact-diff="true"
        className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] py-2 font-mono text-xs leading-[1.55]"
      >
        <div className="min-w-fit">
          {parsed.lines.map((line, index) => {
            let rowClass = "text-[var(--text-primary)]";
            if (line.kind === "file") {
              rowClass = "font-semibold text-[var(--text-secondary)]";
            } else if (line.kind === "hunk") {
              rowClass = "bg-[var(--accent-subtle)] text-[var(--accent)]";
            } else if (line.kind === "add") {
              rowClass = "bg-[var(--diff-add-bg)] text-[var(--diff-add-text)]";
            } else if (line.kind === "remove") {
              rowClass = "bg-[var(--diff-remove-bg)] text-[var(--diff-remove-text)]";
            }
            const fileStartIndex = fileStartLineMap.get(index);
            return (
              <div
                key={index}
                data-diff-line={line.kind}
                data-diff-file-index={fileStartIndex}
                className={`flex items-baseline ${rowClass}`}
              >
                <span
                  data-diff-old-line={line.oldLine ?? undefined}
                  aria-hidden="true"
                  className="w-10 shrink-0 select-none pr-2 text-right text-[var(--text-muted)] opacity-70"
                >
                  {line.oldLine ?? ""}
                </span>
                <span
                  data-diff-new-line={line.newLine ?? undefined}
                  aria-hidden="true"
                  className="w-10 shrink-0 select-none border-r border-[var(--border-subtle)] pr-2 text-right text-[var(--text-muted)] opacity-70"
                >
                  {line.newLine ?? ""}
                </span>
                <span className="whitespace-pre px-3">
                  <DiffLineBody line={line} />
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
});

// ---------------------------------------------------------------------------
// Collapsible JSON Tree View (node counts, copy path/value, raw toggle)
// ---------------------------------------------------------------------------

interface JsonTreeNodeProps {
  label: string | number | null;
  value: unknown;
  segments: readonly (string | number)[];
  depth: number;
  expandedOverride: { version: number; expanded: boolean } | null;
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
}

const JsonTreeNode = memo(function JsonTreeNode({
  label,
  value,
  segments,
  depth,
  expandedOverride,
  copiedKey,
  onCopy,
}: JsonTreeNodeProps) {
  const isObject = value !== null && typeof value === "object";
  const isArray = Array.isArray(value);
  const path = useMemo(() => formatJsonPath(segments), [segments]);
  const [expanded, setExpanded] = useState(depth < 2);

  useEffect(() => {
    if (expandedOverride !== null) {
      setExpanded(expandedOverride.expanded);
    }
  }, [expandedOverride]);

  const counts = useMemo(() => (isObject ? countJsonNodes(value) : null), [isObject, value]);

  const pathCopyKey = `path:${path}`;
  const valueCopyKey = `value:${path}`;

  const renderKey = () => {
    if (label === null) return null;
    if (typeof label === "number") {
      return <span className="text-[var(--text-muted)]">[{label}]: </span>;
    }
    return <span className="text-[var(--syntax-property)]">{JSON.stringify(label)}: </span>;
  };

  const renderCopyActions = () => (
    <span className="ml-2 inline-flex shrink-0 items-center gap-1 opacity-75 group-hover/node:opacity-100 group-focus-within/node:opacity-100 md:opacity-0">
      <button
        type="button"
        data-json-copy-path={path}
        onClick={(event) => {
          event.stopPropagation();
          onCopy(pathCopyKey, path);
        }}
        className="rounded px-1.5 py-0.5 text-[11px] font-sans text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      >
        {copiedKey === pathCopyKey ? "Copied" : "Copy path"}
      </button>
      <button
        type="button"
        data-json-copy-value={path}
        onClick={(event) => {
          event.stopPropagation();
          onCopy(valueCopyKey, serializeJsonNodeValue(value));
        }}
        className="rounded px-1.5 py-0.5 text-[11px] font-sans text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
      >
        {copiedKey === valueCopyKey ? "Copied" : "Copy value"}
      </button>
    </span>
  );

  if (!isObject) {
    let valueClass = "text-[var(--text-primary)]";
    let displayText: string;
    if (typeof value === "string") {
      valueClass = "text-[var(--syntax-string)]";
      displayText = JSON.stringify(value);
    } else if (typeof value === "number") {
      valueClass = "text-[var(--syntax-number)]";
      displayText = String(value);
    } else if (typeof value === "boolean" || value === null) {
      valueClass = "text-[var(--syntax-keyword)]";
      displayText = String(value);
    } else {
      displayText = String(value);
    }

    return (
      <div
        data-json-node={path}
        className="group/node flex items-baseline rounded px-1.5 py-0.5 hover:bg-[var(--surface-subtle)]/60"
        style={{ paddingLeft: `${depth * 14 + 20}px` }}
      >
        <span className="min-w-0 break-all">
          {renderKey()}
          <span className={valueClass}>{displayText}</span>
        </span>
        {renderCopyActions()}
      </div>
    );
  }

  const entries: Array<[string | number, unknown]> = isArray
    ? value.map((item, idx) => [idx, item])
    : Object.entries(value as Record<string, unknown>);
  const directCount = counts?.direct ?? entries.length;
  const countLabel = isArray
    ? `${directCount} ${directCount === 1 ? "item" : "items"}`
    : `${directCount} ${directCount === 1 ? "key" : "keys"}`;
  const openBracket = isArray ? "[" : "{";
  const closeBracket = isArray ? "]" : "}";

  return (
    <div data-json-node={path} data-json-expanded={expanded ? "true" : "false"}>
      <div
        className="group/node flex items-center rounded px-1.5 py-0.5 hover:bg-[var(--surface-subtle)]/60"
        style={{ paddingLeft: `${depth * 14 + 4}px` }}
      >
        <button
          type="button"
          aria-expanded={expanded}
          data-json-toggle={path}
          onClick={() => setExpanded((prev) => !prev)}
          className="mr-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        </button>
        <span className="min-w-0 truncate">
          {renderKey()}
          <span className="text-[var(--syntax-punctuation)]">{openBracket}</span>
          {!expanded ? <span className="mx-1 text-[var(--text-muted)]">…</span> : null}
          {!expanded ? (
            <span className="text-[var(--syntax-punctuation)]">{closeBracket}</span>
          ) : null}
          <span
            data-json-count={path}
            className="ml-1.5 rounded bg-[var(--surface-subtle)] px-1.5 py-0.5 font-sans text-[11px] text-[var(--text-muted)]"
          >
            {countLabel}
          </span>
        </span>
        {renderCopyActions()}
      </div>

      {expanded ? (
        <div>
          {entries.map(([childKey, childVal]) => (
            <JsonTreeNode
              key={String(childKey)}
              label={childKey}
              value={childVal}
              segments={[...segments, childKey]}
              depth={depth + 1}
              expandedOverride={expandedOverride}
              copiedKey={copiedKey}
              onCopy={onCopy}
            />
          ))}
          <div
            className="px-1.5 py-0.5 text-[var(--syntax-punctuation)]"
            style={{ paddingLeft: `${depth * 14 + 24}px` }}
          >
            {closeBracket}
          </div>
        </div>
      ) : null}
    </div>
  );
});

export const JsonArtifactView = memo(function JsonArtifactView({ text }: { text: string }) {
  const parsed = useMemo(() => parseJsonForTree(text), [text]);
  const [mode, setMode] = useState<"tree" | "raw">("tree");
  const [expandedOverride, setExpandedOverride] = useState<{
    version: number;
    expanded: boolean;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = useCallback((key: string, payload: string) => {
    void copyTextToClipboard(payload).then((ok) => {
      if (!ok) return;
      setCopiedKey(key);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey(null);
        copyTimerRef.current = null;
      }, 1500);
    });
  }, []);

  if (!parsed.ok) {
    return (
      <pre
        data-artifact-json="true"
        className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] p-3 font-mono text-xs leading-[1.55] text-[var(--text-primary)]"
      >
        <HighlightedCode code={parsed.formatted} lang="json" />
      </pre>
    );
  }

  const rootIsContainer = parsed.value !== null && typeof parsed.value === "object";
  const totalCount = useMemo(() => countJsonNodes(parsed.value).total, [parsed.value]);

  const tabClass = (active: boolean) =>
    `state-transition rounded-lg px-2.5 py-1 text-xs font-medium ${
      active
        ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div data-artifact-json="true" className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="JSON view mode"
          className="inline-flex shrink-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "tree"}
            data-testid="json-mode-tree"
            onClick={() => setMode("tree")}
            className={tabClass(mode === "tree")}
          >
            Tree
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            data-testid="json-mode-raw"
            onClick={() => setMode("raw")}
            className={tabClass(mode === "raw")}
          >
            Raw
          </button>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
          <span data-testid="json-total-nodes">
            {totalCount} {totalCount === 1 ? "node" : "nodes"}
          </span>
          {mode === "tree" && rootIsContainer ? (
            <>
              <button
                type="button"
                data-testid="json-expand-all"
                onClick={() =>
                  setExpandedOverride((prev) => ({
                    version: (prev?.version ?? 0) + 1,
                    expanded: true,
                  }))
                }
                className="rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                Expand all
              </button>
              <button
                type="button"
                data-testid="json-collapse-all"
                onClick={() =>
                  setExpandedOverride((prev) => ({
                    version: (prev?.version ?? 0) + 1,
                    expanded: false,
                  }))
                }
                className="rounded-lg px-2 py-1 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                Collapse all
              </button>
            </>
          ) : null}
        </div>
      </div>

      {mode === "tree" ? (
        <div
          data-testid="json-tree"
          className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] p-2 font-mono text-xs leading-[1.6]"
        >
          <JsonTreeNode
            label={null}
            value={parsed.value}
            segments={[]}
            depth={0}
            expandedOverride={expandedOverride}
            copiedKey={copiedKey}
            onCopy={handleCopy}
          />
        </div>
      ) : (
        <pre
          data-testid="json-raw"
          className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-code)] p-3 font-mono text-xs leading-[1.55] text-[var(--text-primary)]"
        >
          <HighlightedCode code={parsed.formatted} lang="json" />
        </pre>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Sortable CSV / TSV Table View
// ---------------------------------------------------------------------------

export const DelimitedTableView = memo(function DelimitedTableView({
  text,
  format,
}: {
  text: string;
  format: DelimitedFormat;
}) {
  const table = useMemo(() => parseDelimitedText(text, format), [text, format]);
  const [mode, setMode] = useState<"table" | "raw">("table");
  const [sortState, setSortState] = useState<{ col: number; dir: "asc" | "desc" } | null>(null);

  const sortedRows = useMemo(() => {
    if (!sortState) return table.rows;
    return sortTableRows(table.rows, sortState.col, sortState.dir);
  }, [sortState, table.rows]);

  const toggleSort = useCallback((colIndex: number) => {
    setSortState((prev) => {
      if (!prev || prev.col !== colIndex) return { col: colIndex, dir: "asc" };
      if (prev.dir === "asc") return { col: colIndex, dir: "desc" };
      return null;
    });
  }, []);

  const tabClass = (active: boolean) =>
    `state-transition rounded-lg px-2.5 py-1 text-xs font-medium ${
      active
        ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
    }`;

  return (
    <div
      data-artifact-csv="true"
      data-delimited-format={format}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Table view mode"
          className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "table"}
            data-testid="csv-mode-table"
            onClick={() => setMode("table")}
            className={tabClass(mode === "table")}
          >
            Table
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "raw"}
            data-testid="csv-mode-raw"
            onClick={() => setMode("raw")}
            className={tabClass(mode === "raw")}
          >
            Raw
          </button>
        </div>

        <span className="text-xs text-[var(--text-muted)]">
          {table.rows.length} {table.rows.length === 1 ? "row" : "rows"} · {table.headers.length}{" "}
          {table.headers.length === 1 ? "col" : "cols"}
        </span>
      </div>

      {mode === "table" && table.headers.length > 0 ? (
        <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]">
          <table
            data-artifact-csv-table="true"
            data-sort-col={sortState?.col}
            data-sort-dir={sortState?.dir}
            className="w-full border-collapse text-left text-xs leading-[1.5]"
          >
            <thead className="sticky top-0 bg-[var(--surface-subtle)]">
              <tr>
                {table.headers.map((header, colIdx) => {
                  const isSorted = sortState?.col === colIdx;
                  const ariaSort = !isSorted
                    ? "none"
                    : sortState.dir === "asc"
                      ? "ascending"
                      : "descending";
                  return (
                    <th
                      key={`${colIdx}:${header}`}
                      scope="col"
                      aria-sort={ariaSort}
                      className="border-b border-[var(--border-subtle)] p-0 font-semibold text-[var(--text-primary)]"
                    >
                      <button
                        type="button"
                        data-csv-sort-col={colIdx}
                        onClick={() => toggleSort(colIdx)}
                        className="flex w-full items-center justify-between gap-1.5 whitespace-nowrap px-3 py-2 text-left hover:bg-[var(--surface-canvas)]/60"
                      >
                        <span>{header}</span>
                        <span aria-hidden="true" className="text-[var(--text-muted)]">
                          {isSorted ? (sortState.dir === "asc" ? "↑" : "↓") : "⇅"}
                        </span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sortedRows.map((row, rowIdx) => (
                <tr
                  key={rowIdx}
                  className="border-b border-[var(--border-subtle)] last:border-b-0 odd:bg-[var(--surface-canvas)]/40"
                >
                  {row.map((cell, colIdx) => (
                    <td
                      key={colIdx}
                      className="whitespace-pre-wrap break-words px-3 py-1.5 text-[var(--text-primary)]"
                    >
                      {cell}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]"
        >
          {text}
        </pre>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// ArtifactBodyContent
// ---------------------------------------------------------------------------

export interface ArtifactBodyContentProps {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  bytes: Uint8Array;
  mimeType: string;
  blobUrl: string | null;
}

/**
 * Pure renderer for fetched artifact bytes.
 *
 * Security invariants (`docs/security.md` §5):
 * - `html` renders ONLY inside `<iframe sandbox="" srcDoc={...}>` (scriptless, opaque origin,
 *   no `allow-same-origin`, inherits parent strict CSP).
 * - `svg` renders ONLY through `<img src="blob:...">` (scripts and subresources never execute).
 * - `markdown` renders through safe `MarkdownContent` (no raw HTML, remote images inert).
 */
export const ArtifactBodyContent = memo(function ArtifactBodyContent({
  backendId,
  origin,
  artifact,
  bytes,
  mimeType,
  blobUrl,
}: ArtifactBodyContentProps) {
  const text = useMemo(() => {
    if (artifact.kind === "image" || artifact.kind === "svg") {
      return "";
    }
    return decodeArtifactText(bytes);
  }, [artifact.kind, bytes]);

  switch (artifact.kind) {
    case "html":
      return (
        <iframe
          sandbox=""
          srcDoc={text}
          title={artifact.title}
          referrerPolicy="no-referrer"
          data-artifact-sandbox="html"
          className="h-[65dvh] w-full rounded-xl border border-[var(--border-subtle)] bg-white md:h-full md:min-h-[26rem]"
        />
      );

    case "svg":
      if (!blobUrl) return null;
      return (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
          <img
            src={blobUrl}
            alt={artifact.title}
            data-artifact-svg="img"
            className="max-h-[70dvh] w-full max-w-full object-contain"
          />
        </div>
      );

    case "image": {
      const safeMime = getSafeImageMimeType(mimeType, "image");
      if (!blobUrl || safeMime === "application/octet-stream") {
        return (
          <p className="text-sm text-[var(--text-secondary)]">
            Unsupported image type ({mimeType}).
          </p>
        );
      }
      return (
        <div className="flex items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-4">
          <img
            src={blobUrl}
            alt={artifact.title}
            data-artifact-image="img"
            className="max-h-[70dvh] max-w-full rounded-lg object-contain"
          />
        </div>
      );
    }

    case "markdown":
      return (
        <MarkdownContent
          text={text}
          className="text-base leading-[var(--leading-prose)] text-[var(--text-primary)]"
        />
      );

    case "diff":
      return <DiffView text={text} />;

    case "json":
      return <JsonArtifactView text={text} />;

    case "draft":
      return <DraftCard backendId={backendId} origin={origin} artifact={artifact} />;

    default: {
      const delimited = detectDelimitedFormat(mimeType || artifact.mimeType, artifact.title);
      if (delimited) {
        return <DelimitedTableView text={text} format={delimited} />;
      }
      return (
        <pre
          data-artifact-text="true"
          className="whitespace-pre-wrap break-words rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] p-3 font-mono text-xs leading-[var(--leading-prose)] text-[var(--text-primary)]"
        >
          {text}
        </pre>
      );
    }
  }
});

// ---------------------------------------------------------------------------
// ArtifactViewer (Side Drawer / Mobile Sheet + Interactive Media Lightbox)
// ---------------------------------------------------------------------------

export const ArtifactViewer = memo(function ArtifactViewer({
  backendId,
  origin,
  artifact,
  initialFullscreen = false,
  visualState = "open",
  gallery,
  onSelectArtifact,
  onReviseDraft,
  onClose,
}: ArtifactViewerProps) {
  const [result, setResult] = useState<ArtifactFetchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retryState, setRetryState] = useState<{ artifactId: string; count: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(initialFullscreen);
  const [transform, setTransformState] = useState<LightboxTransform>(DEFAULT_LIGHTBOX_TRANSFORM);
  const transformRef = useRef<LightboxTransform>(DEFAULT_LIGHTBOX_TRANSFORM);

  const setTransform = useCallback(
    (next: LightboxTransform | ((prev: LightboxTransform) => LightboxTransform)) => {
      setTransformState((prev) => {
        const resolved = typeof next === "function" ? next(prev) : next;
        transformRef.current = resolved;
        return resolved;
      });
    },
    [],
  );

  const zoomed = transform.scale > MIN_LIGHTBOX_SCALE + 0.01;

  // Re-sync when a different artifact (or open mode) is requested.
  useEffect(() => {
    setFullscreen(initialFullscreen);
    setTransform(DEFAULT_LIGHTBOX_TRANSFORM);
  }, [artifact, initialFullscreen, setTransform]);

  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const viewerContainerRef = useRef<HTMLElement | null>(null);
  const lightboxStageRef = useRef<HTMLDivElement | null>(null);

  // Gesture refs for lightbox touch pinch-zoom, single-finger pan, swipe, and mouse drag pan.
  const pinchStateRef = useRef<{
    initialTransform: LightboxTransform;
    initialPoints: [LightboxPoint, LightboxPoint];
  } | null>(null);
  const panStateRef = useRef<{
    startX: number;
    startY: number;
    initialTx: number;
    initialTy: number;
  } | null>(null);
  const unzoomedSwipeRef = useRef<{ startX: number; startY: number } | null>(null);
  const lastTapTimeRef = useRef(0);

  const galleryList = gallery && gallery.length > 1 ? gallery : null;
  const galleryIndex =
    galleryList && artifact
      ? galleryList.findIndex((item) => item.artifactId === artifact.artifactId)
      : -1;
  const canStepPrev = galleryList !== null && galleryIndex > 0 && Boolean(onSelectArtifact);
  const canStepNext =
    galleryList !== null &&
    galleryIndex >= 0 &&
    galleryIndex < galleryList.length - 1 &&
    Boolean(onSelectArtifact);

  const handleStepPrev = useCallback(() => {
    if (!galleryList || galleryIndex <= 0 || !onSelectArtifact) return;
    const prev = galleryList[galleryIndex - 1];
    if (prev) onSelectArtifact(prev);
  }, [galleryIndex, galleryList, onSelectArtifact]);

  const handleStepNext = useCallback(() => {
    if (
      !galleryList ||
      galleryIndex < 0 ||
      galleryIndex >= galleryList.length - 1 ||
      !onSelectArtifact
    )
      return;
    const next = galleryList[galleryIndex + 1];
    if (next) onSelectArtifact(next);
  }, [galleryIndex, galleryList, onSelectArtifact]);

  useFocusTrap(viewerContainerRef, {
    active: artifact !== null,
    focusKey: `${artifact?.artifactId ?? ""}:${fullscreen ? "full" : "sheet"}`,
  });

  // Close on Esc without stopping any active run (`docs/design.md` §11); ArrowLeft/Right step gallery.
  useEffect(() => {
    if (!artifact) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (fullscreen && (artifact.kind === "image" || artifact.kind === "svg")) {
        if (event.key === "ArrowLeft" && canStepPrev) {
          event.preventDefault();
          handleStepPrev();
        } else if (event.key === "ArrowRight" && canStepNext) {
          event.preventDefault();
          handleStepNext();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [artifact, canStepNext, canStepPrev, fullscreen, handleStepNext, handleStepPrev, onClose]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Lazy fetch on explicit open only; aborts cleanly on close or switch.
  useEffect(() => {
    if (!artifact) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }

    if (artifact.kind === "draft") {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    const forceRevalidate = retryState?.artifactId === artifact.artifactId && retryState.count > 0;
    setLoading(true);
    setError(null);
    setResult(null);

    void fetchArtifactBody(origin, backendId, artifact.artifactId, {
      forceRevalidate,
      signal: controller.signal,
    })
      .then((fetched) => {
        if (!controller.signal.aborted) {
          setResult(fetched);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Failed to load artifact");
        setLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [artifact, backendId, origin, retryState]);

  // Create & revoke `blob:` URL for SVG and raster image artifacts.
  useEffect(() => {
    if (!artifact || !result) {
      setBlobUrl(null);
      return;
    }
    if (artifact.kind !== "svg" && artifact.kind !== "image") {
      setBlobUrl(null);
      return;
    }

    const safeMime = getSafeImageMimeType(
      result.entry.mimeType || artifact.mimeType,
      artifact.kind,
    );
    if (safeMime === "application/octet-stream") {
      setBlobUrl(null);
      return;
    }

    const bytesCopy = new Uint8Array(result.entry.bytes);
    const url = URL.createObjectURL(new Blob([bytesCopy], { type: safeMime }));
    setBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [artifact, result]);

  const handleCopy = useCallback(async () => {
    if (!result) return;
    const ok = await copyTextToClipboard(decodeArtifactText(result.entry.bytes));
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1600);
    }
  }, [result]);

  const toggleZoom = useCallback(() => {
    setTransform((prev) =>
      prev.scale > MIN_LIGHTBOX_SCALE + 0.01
        ? DEFAULT_LIGHTBOX_TRANSFORM
        : { scale: 2, tx: 0, ty: 0 },
    );
  }, []);

  const getStageMetrics = useCallback(() => {
    const rect = lightboxStageRef.current?.getBoundingClientRect();
    const width = rect?.width || window.innerWidth || 360;
    const height = rect?.height || window.innerHeight || 640;
    const center: LightboxPoint = {
      x: (rect?.left ?? 0) + width / 2,
      y: (rect?.top ?? 0) + height / 2,
    };
    return { width, height, center };
  }, []);

  // Attach native non-passive touch listeners on the lightbox stage so mobile browsers
  // do not hijack pinch-to-zoom or drag-pan gestures.
  useEffect(() => {
    const isMediaLightbox =
      fullscreen && artifact !== null && (artifact.kind === "image" || artifact.kind === "svg");
    if (!isMediaLightbox) return;
    const stage = lightboxStageRef.current;
    if (!stage) return;

    const onTouchStart = (event: TouchEvent) => {
      const current = transformRef.current;
      if (event.touches.length === 2) {
        const t0 = event.touches[0];
        const t1 = event.touches[1];
        if (!t0 || !t1) return;
        event.preventDefault();
        pinchStateRef.current = {
          initialTransform: current,
          initialPoints: [
            { x: t0.clientX, y: t0.clientY },
            { x: t1.clientX, y: t1.clientY },
          ],
        };
        panStateRef.current = null;
        unzoomedSwipeRef.current = null;
        return;
      }

      if (event.touches.length === 1) {
        const t0 = event.touches[0];
        if (!t0) return;
        pinchStateRef.current = null;

        if (current.scale > MIN_LIGHTBOX_SCALE + 0.01) {
          panStateRef.current = {
            startX: t0.clientX,
            startY: t0.clientY,
            initialTx: current.tx,
            initialTy: current.ty,
          };
          unzoomedSwipeRef.current = null;
        } else {
          panStateRef.current = null;
          unzoomedSwipeRef.current = { startX: t0.clientX, startY: t0.clientY };
        }
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      if (event.touches.length === 2 && pinchStateRef.current) {
        const t0 = event.touches[0];
        const t1 = event.touches[1];
        if (!t0 || !t1) return;
        event.preventDefault();
        const { width, height, center } = getStageMetrics();
        const next = computePinchTransform({
          initialTransform: pinchStateRef.current.initialTransform,
          initialPoints: pinchStateRef.current.initialPoints,
          currentPoints: [
            { x: t0.clientX, y: t0.clientY },
            { x: t1.clientX, y: t1.clientY },
          ],
          stageCenter: center,
          stageWidth: width,
          stageHeight: height,
        });
        transformRef.current = next;
        setTransform(next);
        return;
      }

      if (event.touches.length === 1 && panStateRef.current) {
        const t0 = event.touches[0];
        if (!t0) return;
        event.preventDefault();
        const { width, height } = getStageMetrics();
        const pan = panStateRef.current;
        const dx = t0.clientX - pan.startX;
        const dy = t0.clientY - pan.startY;
        const current = transformRef.current;
        const clamped = clampLightboxPan(
          pan.initialTx + dx,
          pan.initialTy + dy,
          current.scale,
          width,
          height,
        );
        const next = { ...current, tx: clamped.tx, ty: clamped.ty };
        transformRef.current = next;
        setTransform(next);
      }
    };

    const onTouchEnd = (event: TouchEvent) => {
      const current = transformRef.current;
      if (event.touches.length === 1 && pinchStateRef.current) {
        pinchStateRef.current = null;
        const remaining = event.touches[0];
        if (remaining && current.scale > MIN_LIGHTBOX_SCALE + 0.01) {
          panStateRef.current = {
            startX: remaining.clientX,
            startY: remaining.clientY,
            initialTx: current.tx,
            initialTy: current.ty,
          };
        }
        return;
      }

      if (event.touches.length === 0) {
        pinchStateRef.current = null;
        panStateRef.current = null;

        const swipe = unzoomedSwipeRef.current;
        unzoomedSwipeRef.current = null;
        const changed = event.changedTouches[0];
        if (swipe && changed && current.scale <= MIN_LIGHTBOX_SCALE + 0.01) {
          const dx = changed.clientX - swipe.startX;
          const dy = changed.clientY - swipe.startY;
          if (dy > 64 && Math.abs(dy) > Math.abs(dx) * 1.4) {
            onClose();
            return;
          }
          if (Math.abs(dx) > 56 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            if (dx < 0 && canStepNext) {
              handleStepNext();
              return;
            }
            if (dx > 0 && canStepPrev) {
              handleStepPrev();
              return;
            }
          }
          // Double-tap toggles zoom between 1x and 2x.
          if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
            const now = Date.now();
            if (now - lastTapTimeRef.current < 300) {
              lastTapTimeRef.current = 0;
              toggleZoom();
            } else {
              lastTapTimeRef.current = now;
            }
          }
        }
      }
    };

    stage.addEventListener("touchstart", onTouchStart, { passive: false });
    stage.addEventListener("touchmove", onTouchMove, { passive: false });
    stage.addEventListener("touchend", onTouchEnd);
    stage.addEventListener("touchcancel", onTouchEnd);
    return () => {
      stage.removeEventListener("touchstart", onTouchStart);
      stage.removeEventListener("touchmove", onTouchMove);
      stage.removeEventListener("touchend", onTouchEnd);
      stage.removeEventListener("touchcancel", onTouchEnd);
    };
  }, [
    artifact,
    canStepNext,
    canStepPrev,
    fullscreen,
    getStageMetrics,
    handleStepNext,
    handleStepPrev,
    onClose,
    setTransform,
    toggleZoom,
  ]);

  const handleStagePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || !zoomed || event.button !== 0) return;
      panStateRef.current = {
        startX: event.clientX,
        startY: event.clientY,
        initialTx: transform.tx,
        initialTy: transform.ty,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [transform.tx, transform.ty, zoomed],
  );

  const handleStagePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "touch" || !panStateRef.current) return;
      const { width, height } = getStageMetrics();
      const dx = event.clientX - panStateRef.current.startX;
      const dy = event.clientY - panStateRef.current.startY;
      setTransform((prev) => {
        const clamped = clampLightboxPan(
          panStateRef.current ? panStateRef.current.initialTx + dx : prev.tx,
          panStateRef.current ? panStateRef.current.initialTy + dy : prev.ty,
          prev.scale,
          width,
          height,
        );
        return { ...prev, tx: clamped.tx, ty: clamped.ty };
      });
    },
    [getStageMetrics],
  );

  const handleStagePointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    panStateRef.current = null;
  }, []);

  const handleStageWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const { width, height } = getStageMetrics();
      const factor = event.deltaY < 0 ? 1.15 : 0.87;
      setTransform((prev) => {
        const nextScale = clampLightboxScale(prev.scale * factor);
        const clamped = clampLightboxPan(prev.tx, prev.ty, nextScale, width, height);
        return { scale: nextScale, tx: clamped.tx, ty: clamped.ty };
      });
    },
    [getStageMetrics],
  );

  const backdropRef = useRef<HTMLDivElement | null>(null);
  const backdropGuardCleanupRef = useRef<(() => void) | null>(null);
  const sheetHeaderGuardCleanupRef = useRef<(() => void) | null>(null);
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;

  const setBackdropRef = useCallback((node: HTMLDivElement | null) => {
    backdropGuardCleanupRef.current?.();
    backdropGuardCleanupRef.current = null;
    backdropRef.current = node;
    if (node) {
      const onTouchMove = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
      };
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      backdropGuardCleanupRef.current = () => node.removeEventListener("touchmove", onTouchMove);
    }
  }, []);

  const setSheetHeaderRef = useCallback((node: HTMLDivElement | null) => {
    sheetHeaderGuardCleanupRef.current?.();
    sheetHeaderGuardCleanupRef.current = null;
    if (node) {
      const onTouchMove = (event: TouchEvent) => {
        if (
          event.cancelable &&
          !fullscreenRef.current &&
          !window.matchMedia("(min-width: 768px)").matches
        ) {
          event.preventDefault();
        }
      };
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      sheetHeaderGuardCleanupRef.current = () => node.removeEventListener("touchmove", onTouchMove);
    }
  }, []);

  const sheetHeaderSwipe = useMemo(() => {
    const base = createInteractiveDragHandlers({
      axis: "y",
      direction: "positive",
      minFlickDistance: 56,
      canStart: () => !fullscreen && !window.matchMedia("(min-width: 768px)").matches,
      getMaxDistance: () => viewerContainerRef.current?.getBoundingClientRect().height || 420,
      onDragStart: () => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          panel.dataset.dragging = "true";
          panel.style.transform = "translate3d(0, 0, 0)";
        }
        if (backdrop) {
          backdrop.dataset.dragging = "true";
          backdrop.style.opacity = "1";
        }
      },
      onDragMove: (offsetPx, progress) => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          panel.style.transform = `translate3d(0, ${offsetPx}px, 0)`;
        }
        if (backdrop) {
          backdrop.style.opacity = String(1 - progress);
        }
      },
      onDragEnd: (committed) => {
        const panel = viewerContainerRef.current;
        const backdrop = backdropRef.current;
        if (panel) {
          delete panel.dataset.dragging;
          panel.style.transform = "";
        }
        if (backdrop) {
          delete backdrop.dataset.dragging;
          backdrop.style.opacity = "";
        }
        if (committed) onClose();
      },
    });
    return {
      onTouchStart: (event: Parameters<typeof base.onTouchStart>[0]) => {
        event.stopPropagation();
        base.onTouchStart(event);
      },
      onTouchMove: (event: Parameters<typeof base.onTouchMove>[0]) => {
        event.stopPropagation();
        base.onTouchMove(event);
      },
      onTouchEnd: (event: Parameters<typeof base.onTouchEnd>[0]) => {
        event.stopPropagation();
        base.onTouchEnd(event);
      },
      onTouchCancel: (event: Parameters<typeof base.onTouchStart>[0]) => {
        event.stopPropagation();
        base.onTouchCancel();
      },
    };
  }, [fullscreen, onClose]);

  if (!artifact) {
    return null;
  }

  const kindLabel = KIND_LABELS[artifact.kind] ?? artifact.kind;
  const byteSize = result?.entry.bytes.byteLength ?? artifact.byteSize;
  const canCopy = result !== null && TEXT_COPYABLE_KINDS.has(artifact.kind);
  const isMedia = artifact.kind === "image" || artifact.kind === "svg";

  if (fullscreen && isMedia) {
    const toolbarButton =
      "touch-target state-transition flex items-center justify-center rounded-xl px-3 text-sm font-medium text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-35";
    return (
      <div
        ref={(node) => {
          viewerContainerRef.current = node;
        }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={artifact.title}
        data-testid="artifact-lightbox"
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        className="fixed inset-0 z-50 flex flex-col bg-black/92 text-white"
      >
        <div
          aria-hidden="true"
          data-testid="lightbox-backdrop"
          onClick={onClose}
          className="absolute inset-0"
        />
        <header
          className="relative z-10 flex shrink-0 items-center justify-between gap-2 pb-2"
          style={{
            paddingTop: "max(0.5rem, env(safe-area-inset-top))",
            paddingLeft: "max(1rem, env(safe-area-inset-left))",
            paddingRight: "max(1rem, env(safe-area-inset-right))",
          }}
        >
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{artifact.title}</h2>
            <div className="flex items-center gap-2 font-mono text-xs text-white/60">
              {galleryList && galleryIndex >= 0 ? (
                <span data-testid="lightbox-counter">
                  {galleryIndex + 1} / {galleryList.length}
                </span>
              ) : null}
              {byteSize > 0 ? <span>{formatByteSize(byteSize)}</span> : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {blobUrl ? (
              <>
                <button
                  type="button"
                  data-testid="lightbox-zoom-toggle"
                  aria-pressed={zoomed}
                  onClick={toggleZoom}
                  className={toolbarButton}
                >
                  {zoomed ? "Fit" : "Zoom"}
                </button>
                <a
                  href={blobUrl}
                  download={artifact.title}
                  aria-label="Download"
                  data-testid="lightbox-download"
                  className={toolbarButton}
                >
                  <DownloadIcon />
                </a>
              </>
            ) : null}
            <button
              type="button"
              aria-label="Close artifact viewer"
              data-testid="artifact-viewer-close"
              onClick={onClose}
              className={toolbarButton}
            >
              <CloseIcon />
            </button>
          </div>
        </header>
        <div
          ref={lightboxStageRef}
          data-testid="lightbox-stage"
          onPointerDown={handleStagePointerDown}
          onPointerMove={handleStagePointerMove}
          onPointerUp={handleStagePointerUp}
          onPointerCancel={handleStagePointerUp}
          onWheel={handleStageWheel}
          className={`relative flex min-h-0 flex-1 touch-none select-none items-center justify-center overflow-hidden p-4 ${
            zoomed ? "cursor-grab active:cursor-grabbing" : ""
          }`}
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom))" }}
        >
          {loading ? (
            <p role="status" className="m-auto text-sm text-white/70">
              Loading…
            </p>
          ) : error ? (
            <p role="alert" className="m-auto text-sm text-white/90">
              {error}
            </p>
          ) : blobUrl ? (
            <img
              src={blobUrl}
              alt={artifact.title}
              draggable={false}
              data-lightbox-media="img"
              data-zoomed={zoomed ? "true" : "false"}
              data-zoom-scale={transform.scale.toFixed(2)}
              data-pan-x={Math.round(transform.tx)}
              data-pan-y={Math.round(transform.ty)}
              onDoubleClick={toggleZoom}
              style={{
                transform: `translate3d(${transform.tx}px, ${transform.ty}px, 0) scale(${transform.scale})`,
                transformOrigin: "center center",
              }}
              className={
                artifact.kind === "svg"
                  ? "h-full max-h-full w-full max-w-full object-contain"
                  : "max-h-full max-w-full object-contain"
              }
            />
          ) : result ? (
            <p className="m-auto text-sm text-white/70">Unsupported image type.</p>
          ) : null}

          {galleryList ? (
            <>
              <button
                type="button"
                data-testid="lightbox-prev"
                aria-label="Previous image"
                disabled={!canStepPrev}
                onClick={(event) => {
                  event.stopPropagation();
                  handleStepPrev();
                }}
                className="touch-target state-transition absolute left-3 top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 disabled:opacity-30"
              >
                <ChevronLeftIcon size={22} />
              </button>
              <button
                type="button"
                data-testid="lightbox-next"
                aria-label="Next image"
                disabled={!canStepNext}
                onClick={(event) => {
                  event.stopPropagation();
                  handleStepNext();
                }}
                className="touch-target state-transition absolute right-3 top-1/2 z-10 flex -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white hover:bg-black/75 disabled:opacity-30"
              >
                <ChevronRightIcon size={22} />
              </button>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  const asideClass = fullscreen
    ? "state-transition fixed inset-0 z-50 flex h-[100dvh] w-screen max-w-none flex-col overflow-hidden rounded-none bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    : "sheet-panel fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] w-full max-w-full flex-col overflow-hidden overflow-x-hidden overscroll-none rounded-t-2xl border-t border-[var(--border-subtle)] bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-2xl md:static md:inset-auto md:z-auto md:h-full md:max-h-none md:w-[min(36rem,45vw)] md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none";

  return (
    <>
      {/* Mobile bottom-sheet backdrop */}
      {fullscreen ? null : (
        <div
          ref={setBackdropRef}
          aria-hidden="true"
          data-testid="artifact-backdrop"
          data-state={visualState}
          onClick={onClose}
          onTouchStart={(event) => event.stopPropagation()}
          onTouchMove={(event) => event.stopPropagation()}
          className="sheet-backdrop fixed inset-0 z-40 touch-none overscroll-none bg-black/45 md:hidden"
        />
      )}

      {/* Mobile bottom sheet (< md) / Desktop side drawer (>= md) */}
      <aside
        ref={(node) => {
          viewerContainerRef.current = node;
        }}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={artifact.title}
        data-testid="artifact-viewer"
        data-state={visualState}
        data-artifact-viewer={artifact.artifactId}
        data-artifact-kind={artifact.kind}
        data-artifact-source={result?.source ?? (loading ? "loading" : "idle")}
        data-fullscreen={fullscreen ? "true" : "false"}
        onTouchStart={(event) => event.stopPropagation()}
        className={asideClass}
        style={{
          paddingTop: fullscreen ? "env(safe-area-inset-top)" : undefined,
          paddingBottom: "env(safe-area-inset-bottom)",
        }}
      >
        {/* Mobile drag-handle + header swipe-down to dismiss */}
        <div
          ref={setSheetHeaderRef}
          {...sheetHeaderSwipe}
          className="shrink-0 touch-none select-none md:touch-auto md:select-auto"
        >
          <div
            className={fullscreen ? "hidden" : "flex justify-center pt-2 md:hidden"}
            aria-hidden="true"
          >
            <span className="h-1 w-9 rounded-full bg-[var(--border-strong)]" />
          </div>

          <header className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5 md:h-12 md:py-0">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-base font-semibold leading-[var(--leading-ui)]">
                {artifact.title}
              </h2>
              <div className="mt-0.5 flex items-center gap-2 text-xs leading-tight text-[var(--text-muted)] md:mt-0">
                <span>{kindLabel}</span>
                {byteSize > 0 ? (
                  <span className="font-mono">{formatByteSize(byteSize)}</span>
                ) : null}
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              {canCopy ? (
                <button
                  type="button"
                  onClick={() => void handleCopy()}
                  className="touch-target state-transition rounded-xl px-3 text-sm font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  {copied ? "Copied" : "Copy"}
                </button>
              ) : null}
              <button
                type="button"
                aria-label={fullscreen ? "Exit full screen" : "View full screen"}
                data-testid="artifact-fullscreen-toggle"
                onClick={() => setFullscreen((f) => !f)}
                className="touch-target state-transition flex items-center justify-center rounded-xl text-lg text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                {fullscreen ? <CompressIcon /> : <ExpandIcon />}
              </button>
              <button
                ref={closeButtonRef}
                type="button"
                aria-label="Close artifact viewer"
                data-testid="artifact-viewer-close"
                onClick={onClose}
                className="touch-target state-transition flex items-center justify-center rounded-xl text-lg text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <CloseIcon />
              </button>
            </div>
          </header>
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain p-4">
          {artifact.kind === "draft" ? (
            <DraftCard
              key={artifact.artifactId}
              backendId={backendId}
              origin={origin}
              artifact={artifact}
              onRevise={
                onReviseDraft
                  ? (target) => {
                      onClose();
                      onReviseDraft(target);
                    }
                  : undefined
              }
            />
          ) : loading ? (
            <div
              role="status"
              aria-label="Loading artifact"
              className="py-8 text-center text-sm text-[var(--text-muted)]"
            >
              Loading…
            </div>
          ) : error ? (
            <div className="flex flex-col items-start gap-3 py-4">
              <p role="alert" className="text-sm text-[var(--attention)]">
                {error}
              </p>
              <button
                type="button"
                onClick={() =>
                  setRetryState((prev) => ({
                    artifactId: artifact.artifactId,
                    count: prev?.artifactId === artifact.artifactId ? prev.count + 1 : 1,
                  }))
                }
                className="touch-target state-transition rounded-xl border border-[var(--border-strong)] bg-[var(--surface-elevated)] px-3.5 text-sm font-medium text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
              >
                Retry
              </button>
            </div>
          ) : result ? (
            <ArtifactBodyContent
              backendId={backendId}
              origin={origin}
              artifact={artifact}
              bytes={result.entry.bytes}
              mimeType={result.entry.mimeType || artifact.mimeType}
              blobUrl={blobUrl}
            />
          ) : null}
        </div>
      </aside>
    </>
  );
});
