import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildSplitDiffRows,
  computeDiffHash,
  type DiffLayoutMode,
  type EnhancedDiffLine,
  getStoredDiffLayout,
  groupDiffLinesByFile,
  loadViewedDiffFiles,
  parseEnhancedDiff,
  resolveDiffLayout,
  saveViewedDiffFiles,
  setStoredDiffLayout,
} from "../lib/artifact-viewers";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "./Icons";

const LAYOUT_OPTIONS: { value: DiffLayoutMode; label: string }[] = [
  { value: "auto", label: "Auto" },
  { value: "unified", label: "Unified" },
  { value: "split", label: "Split" },
];

function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type.toLowerCase();
    return type !== "checkbox" && type !== "radio" && type !== "button";
  }
  return false;
}

function getLineRowClass(kind: EnhancedDiffLine["kind"]): string {
  switch (kind) {
    case "file":
      return "font-semibold text-[var(--text-secondary)]";
    case "hunk":
      return "bg-[var(--accent-subtle)] text-[var(--accent)]";
    case "add":
      return "bg-[var(--diff-add-bg)] text-[var(--diff-add-text)]";
    case "remove":
      return "bg-[var(--diff-remove-bg)] text-[var(--diff-remove-text)]";
    default:
      return "text-[var(--text-primary)]";
  }
}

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

function UnifiedDiffLines({ lines }: { lines: readonly EnhancedDiffLine[] }) {
  return (
    <div className="overflow-x-auto py-1.5 font-mono text-xs leading-[1.55]">
      <div className="min-w-fit">
        {lines.map((line, index) => (
          <div
            key={index}
            data-diff-line={line.kind}
            className={`flex items-baseline ${getLineRowClass(line.kind)}`}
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
        ))}
      </div>
    </div>
  );
}

function SplitDiffLines({ lines }: { lines: readonly EnhancedDiffLine[] }) {
  const rows = useMemo(() => buildSplitDiffRows(lines), [lines]);

  return (
    <div className="overflow-x-auto py-1.5 font-mono text-xs leading-[1.55]">
      <div className="min-w-[40rem]">
        {rows.map((row, index) => {
          if (row.kind === "meta") {
            return (
              <div
                key={index}
                data-diff-line={row.line.kind}
                className={`px-3 py-0.5 whitespace-pre ${getLineRowClass(row.line.kind)}`}
              >
                <DiffLineBody line={row.line} />
              </div>
            );
          }

          const left = row.left;
          const right = row.right;
          const leftClass = left ? getLineRowClass(left.kind) : "bg-[var(--surface-subtle)]/40";
          const rightClass = right ? getLineRowClass(right.kind) : "bg-[var(--surface-subtle)]/40";

          return (
            <div key={index} data-diff-split-row="true" className="grid grid-cols-2">
              <div
                data-diff-line={left?.kind}
                className={`flex min-w-0 items-baseline border-r border-[var(--border-subtle)] ${leftClass}`}
              >
                <span
                  data-diff-old-line={left?.oldLine ?? undefined}
                  aria-hidden="true"
                  className="w-10 shrink-0 select-none border-r border-[var(--border-subtle)] pr-2 text-right text-[var(--text-muted)] opacity-70"
                >
                  {left?.oldLine ?? ""}
                </span>
                <span className="min-w-0 flex-1 overflow-x-auto whitespace-pre px-2.5">
                  {left ? <DiffLineBody line={left} /> : " "}
                </span>
              </div>

              <div
                data-diff-line={right?.kind}
                className={`flex min-w-0 items-baseline ${rightClass}`}
              >
                <span
                  data-diff-new-line={right?.newLine ?? undefined}
                  aria-hidden="true"
                  className="w-10 shrink-0 select-none border-r border-[var(--border-subtle)] pr-2 text-right text-[var(--text-muted)] opacity-70"
                >
                  {right?.newLine ?? ""}
                </span>
                <span className="min-w-0 flex-1 overflow-x-auto whitespace-pre px-2.5">
                  {right ? <DiffLineBody line={right} /> : " "}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export const DiffView = memo(function DiffView({
  text,
  artifactId,
}: {
  text: string;
  artifactId?: string;
}) {
  const parsed = useMemo(() => parseEnhancedDiff(text), [text]);
  const sections = useMemo(() => groupDiffLinesByFile(parsed), [parsed]);
  const diffHash = useMemo(() => computeDiffHash(text, artifactId), [artifactId, text]);

  const [viewedFiles, setViewedFiles] = useState<Set<string>>(() => loadViewedDiffFiles(diffHash));
  const [expandedOverrides, setExpandedOverrides] = useState<Set<string>>(() => new Set());
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);
  const [layoutMode, setLayoutMode] = useState<DiffLayoutMode>(getStoredDiffLayout);
  const [containerWidth, setContainerWidth] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);

  // Re-hydrate viewed state when switching diff artifacts.
  useEffect(() => {
    setViewedFiles(loadViewedDiffFiles(diffHash));
    setExpandedOverrides(new Set());
    setActiveFileIndex(null);
  }, [diffHash]);

  // Measure container width so Auto mode switches cleanly between Unified and Split.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const syncWidth = () => {
      setContainerWidth(el.clientWidth);
    };
    syncWidth();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const resolvedLayout = resolveDiffLayout(layoutMode, containerWidth);

  const scrollToFile = useCallback((fileIndex: number) => {
    const target = containerRef.current?.querySelector<HTMLElement>(
      `[data-diff-file-index="${fileIndex}"]`,
    );
    target?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, []);

  const jumpToFile = useCallback(
    (fileIndex: number) => {
      setActiveFileIndex(fileIndex);
      scrollToFile(fileIndex);
    },
    [scrollToFile],
  );

  const toggleFileViewed = useCallback(
    (fileKey: string) => {
      setViewedFiles((prev) => {
        const next = new Set(prev);
        if (next.has(fileKey)) {
          next.delete(fileKey);
        } else {
          next.add(fileKey);
        }
        saveViewedDiffFiles(diffHash, next);
        return next;
      });
      setExpandedOverrides((prev) => {
        if (!prev.has(fileKey)) return prev;
        const next = new Set(prev);
        next.delete(fileKey);
        return next;
      });
    },
    [diffHash],
  );

  const toggleFileFold = useCallback((fileKey: string, currentlyFolded: boolean) => {
    setExpandedOverrides((prev) => {
      const next = new Set(prev);
      if (currentlyFolded) {
        next.add(fileKey);
      } else {
        next.delete(fileKey);
      }
      return next;
    });
  }, []);

  const handleLayoutChange = useCallback((mode: DiffLayoutMode) => {
    setLayoutMode(mode);
    setStoredDiffLayout(mode);
  }, []);

  // j/k/v keyboard navigation inside ArtifactViewer.
  useEffect(() => {
    if (sections.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTextEntryTarget(event.target)) return;
      const container = containerRef.current;
      if (!container?.closest('[data-testid="artifact-viewer"]')) return;

      const key = event.key.toLowerCase();
      if (key === "j") {
        event.preventDefault();
        setActiveFileIndex((prev) => {
          const next = prev === null ? 0 : Math.min(prev + 1, sections.length - 1);
          scrollToFile(next);
          return next;
        });
      } else if (key === "k") {
        event.preventDefault();
        setActiveFileIndex((prev) => {
          const next = prev === null ? 0 : Math.max(prev - 1, 0);
          scrollToFile(next);
          return next;
        });
      } else if (key === "v") {
        event.preventDefault();
        const targetIndex = activeFileIndex ?? 0;
        const targetSection = sections[targetIndex];
        if (targetSection) {
          setActiveFileIndex(targetIndex);
          toggleFileViewed(targetSection.fileKey);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeFileIndex, scrollToFile, sections, toggleFileViewed]);

  const viewedCount = useMemo(
    () => sections.filter((section) => viewedFiles.has(section.fileKey)).length,
    [sections, viewedFiles],
  );

  if (sections.length === 0) {
    return (
      <div
        ref={containerRef}
        data-artifact-diff="true"
        data-diff-layout="unified"
        data-diff-layout-mode={layoutMode}
        className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
      >
        <UnifiedDiffLines lines={parsed.lines} />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-artifact-diff="true"
      data-diff-hash={diffHash}
      data-diff-layout={resolvedLayout}
      data-diff-layout-mode={layoutMode}
      className="flex min-w-0 flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          data-testid="diff-viewed-summary"
          className="font-mono text-xs text-[var(--text-secondary)]"
        >
          {viewedCount}/{sections.length} viewed
        </span>

        <div
          role="radiogroup"
          aria-label="Diff layout"
          data-testid="diff-layout-toggle"
          className="hidden shrink-0 items-center gap-0.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] p-0.5 md:inline-flex"
        >
          {LAYOUT_OPTIONS.map((option) => {
            const selected = layoutMode === option.value;
            return (
              // biome-ignore lint/a11y/useSemanticElements: segmented control styled as buttons
              <button
                key={option.value}
                type="button"
                role="radio"
                aria-checked={selected}
                data-diff-layout-option={option.value}
                onClick={() => handleLayoutChange(option.value)}
                className={`state-transition rounded-lg px-2.5 py-1 text-xs font-medium ${
                  selected
                    ? "bg-[var(--surface-canvas)] text-[var(--text-primary)] shadow-xs"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>

      {sections.length > 1 ? (
        <nav
          aria-label="Diff files"
          data-testid="diff-file-nav"
          className="flex flex-wrap items-center gap-1.5"
        >
          {sections.map(({ file, fileKey }) => {
            const shortName = file.path.split("/").at(-1) || file.path;
            const isViewed = viewedFiles.has(fileKey);
            const isActive = activeFileIndex === file.index;
            return (
              <button
                key={fileKey}
                type="button"
                title={file.path}
                data-diff-file-jump={file.index}
                data-diff-file-viewed={isViewed ? "true" : "false"}
                onClick={() => jumpToFile(file.index)}
                className={`state-transition inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-xs ${
                  isActive
                    ? "border-[var(--accent)] bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                    : isViewed
                      ? "border-[var(--border-subtle)] bg-[var(--surface-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      : "border-[var(--border-subtle)] bg-[var(--surface-elevated)] text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                {isViewed ? <CheckIcon size={12} /> : null}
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

      <div className="flex min-w-0 flex-col gap-2.5">
        {sections.map(({ file, fileKey, lines }) => {
          const isViewed = viewedFiles.has(fileKey);
          const isFolded = isViewed && !expandedOverrides.has(fileKey);
          const isActive = activeFileIndex === file.index;

          return (
            <section
              key={fileKey}
              data-diff-file-index={file.index}
              data-diff-file-path={file.path}
              data-diff-file-viewed={isViewed ? "true" : "false"}
              data-diff-file-folded={isFolded ? "true" : "false"}
              data-diff-file-active={isActive ? "true" : "false"}
              className={`overflow-hidden rounded-xl border bg-[var(--surface-elevated)] ${
                isActive
                  ? "border-[var(--accent)] ring-1 ring-[var(--accent)]"
                  : "border-[var(--border-subtle)]"
              }`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface-code-header)] px-3 py-1.5">
                <button
                  type="button"
                  aria-expanded={!isFolded}
                  onClick={() => {
                    setActiveFileIndex(file.index);
                    if (isViewed) {
                      toggleFileFold(fileKey, isFolded);
                    }
                  }}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-xs font-medium text-[var(--text-primary)]"
                >
                  <span className="shrink-0 text-[var(--text-muted)]" aria-hidden="true">
                    {isFolded ? <ChevronRightIcon size={14} /> : <ChevronDownIcon size={14} />}
                  </span>
                  <span className="truncate" title={file.path}>
                    {file.path}
                  </span>
                  {file.additions > 0 ? (
                    <span className="shrink-0 text-[var(--diff-add-text)]">+{file.additions}</span>
                  ) : null}
                  {file.deletions > 0 ? (
                    <span className="shrink-0 text-[var(--diff-remove-text)]">
                      -{file.deletions}
                    </span>
                  ) : null}
                </button>

                <label className="inline-flex shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-lg px-2 py-0.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]">
                  <input
                    type="checkbox"
                    data-testid={`diff-file-viewed-${file.index}`}
                    checked={isViewed}
                    onChange={() => {
                      setActiveFileIndex(file.index);
                      toggleFileViewed(fileKey);
                    }}
                    className="h-3.5 w-3.5 rounded border-[var(--border-strong)] accent-[var(--accent)]"
                  />
                  <span>Viewed</span>
                </label>
              </div>

              {isFolded ? null : resolvedLayout === "split" ? (
                <SplitDiffLines lines={lines} />
              ) : (
                <UnifiedDiffLines lines={lines} />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
});
