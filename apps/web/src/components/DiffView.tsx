import { memo, useCallback, useMemo, useRef } from "react";
import { type EnhancedDiffLine, parseEnhancedDiff } from "../lib/artifact-viewers";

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
