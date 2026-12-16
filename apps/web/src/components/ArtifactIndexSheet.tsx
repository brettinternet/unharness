import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFocusTrap } from "../lib/a11y";
import { filterSessionArtifacts, type SessionArtifactEntry } from "../lib/artifact-index";
import { formatByteSize } from "../lib/artifacts";
import type { ArtifactRef } from "../lib/timeline";
import { CloseIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";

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

export interface ArtifactIndexSheetProps {
  open: boolean;
  entries: readonly SessionArtifactEntry[];
  onOpenArtifact: OpenArtifactFn;
  onJumpToRow: (rowKey: string) => void;
  onClose: () => void;
}

export const ArtifactIndexSheet = memo(function ArtifactIndexSheet({
  open,
  entries,
  onOpenArtifact,
  onJumpToRow,
  onClose,
}: ArtifactIndexSheetProps) {
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const backdropGuardCleanupRef = useRef<(() => void) | null>(null);

  const setBackdropRef = useCallback((node: HTMLButtonElement | null) => {
    backdropGuardCleanupRef.current?.();
    backdropGuardCleanupRef.current = null;
    if (node) {
      const onTouchMove = (event: TouchEvent) => {
        if (event.cancelable) event.preventDefault();
      };
      node.addEventListener("touchmove", onTouchMove, { passive: false });
      backdropGuardCleanupRef.current = () => node.removeEventListener("touchmove", onTouchMove);
    }
  }, []);

  const filtered = useMemo(() => filterSessionArtifacts(entries, query), [entries, query]);
  const sessionMedia = useMemo(
    () =>
      entries
        .map((e) => e.artifact)
        .filter((a) => a.kind === "image" || a.kind === "svg")
        .reverse(),
    [entries],
  );

  useFocusTrap(containerRef, { active: open, focusKey: open ? "open" : "closed" });

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const isCoarsePointer =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(pointer: coarse)").matches;
    if (!isCoarsePointer) {
      queueMicrotask(() => inputRef.current?.focus());
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      data-testid="artifact-index"
      role="dialog"
      aria-modal="true"
      aria-label="Session artifacts"
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      className="fixed inset-0 z-50 flex items-end justify-center overflow-x-hidden md:items-start md:px-4 md:pt-[12vh]"
    >
      <button
        ref={setBackdropRef}
        type="button"
        data-testid="artifact-index-backdrop"
        aria-label="Close session artifacts"
        onClick={onClose}
        className="fixed inset-0 touch-none overscroll-none bg-black/45"
      />
      <div
        ref={containerRef}
        tabIndex={-1}
        className="relative z-10 flex max-h-[80dvh] w-full max-w-full flex-col overflow-hidden overflow-x-hidden rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl md:max-h-[65dvh] md:max-w-lg md:rounded-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          <h2 className="text-base font-semibold text-[var(--text-primary)]">
            Artifacts{" "}
            <span className="font-normal text-[var(--text-muted)]">({entries.length})</span>
          </h2>
          <button
            type="button"
            aria-label="Close session artifacts"
            data-testid="artifact-index-close"
            onClick={onClose}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon />
          </button>
        </div>

        <div className="border-b border-[var(--border-subtle)] px-3 py-2">
          <input
            ref={inputRef}
            type="text"
            value={query}
            data-testid="artifact-index-filter"
            aria-label="Filter session artifacts"
            placeholder="Filter artifacts…"
            onChange={(event) => setQuery(event.target.value)}
            className="w-full rounded-xl bg-[var(--surface-canvas)] px-3 py-2 text-base text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-subtle)] placeholder:text-[var(--text-muted)] focus:ring-[var(--accent)]"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-[var(--text-muted)]">
              No matching artifacts
            </div>
          ) : (
            filtered.map(({ artifact, rowKey }) => {
              const isMedia = artifact.kind === "image" || artifact.kind === "svg";
              return (
                <div
                  key={artifact.artifactId}
                  data-testid="artifact-index-row"
                  data-artifact-id={artifact.artifactId}
                  data-artifact-kind={artifact.kind}
                  className="flex items-center gap-1 rounded-xl hover:bg-[var(--surface-subtle)]"
                >
                  <button
                    type="button"
                    data-testid="artifact-index-open"
                    onClick={() => {
                      onClose();
                      onOpenArtifact(artifact, {
                        fullscreen: isMedia,
                        gallery: isMedia && sessionMedia.length > 1 ? sessionMedia : undefined,
                      });
                    }}
                    className="touch-target flex min-w-0 flex-1 items-center gap-2 rounded-xl px-3 py-2 text-left"
                  >
                    <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--text-primary)]">
                      {artifact.title}
                    </span>
                    <span className="shrink-0 rounded-md bg-[var(--surface-canvas)] px-1.5 py-0.5 text-xs text-[var(--text-muted)]">
                      {KIND_LABELS[artifact.kind] ?? artifact.kind}
                    </span>
                    {artifact.byteSize > 0 ? (
                      <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
                        {formatByteSize(artifact.byteSize)}
                      </span>
                    ) : null}
                  </button>
                  {rowKey ? (
                    <button
                      type="button"
                      data-testid="artifact-index-jump"
                      aria-label={`Jump to ${artifact.title} in thread`}
                      onClick={() => {
                        onClose();
                        onJumpToRow(rowKey);
                      }}
                      className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
                    >
                      Jump
                    </button>
                  ) : null}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
