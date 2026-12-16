import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  countJsonNodes,
  formatJsonPath,
  parseJsonForTree,
  serializeJsonNodeValue,
} from "../lib/artifact-viewers";
import { copyTextToClipboard } from "../lib/artifacts";
import { HighlightedCode } from "./HighlightedCode";
import { ChevronDownIcon, ChevronRightIcon } from "./Icons";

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

  const totalCount = useMemo(() => (parsed.ok ? countJsonNodes(parsed.value).total : 0), [parsed]);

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
