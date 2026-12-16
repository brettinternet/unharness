import { useEffect, useRef } from "react";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, SearchIcon } from "./Icons";

export interface ThreadSearchBarProps {
  query: string;
  matchCount: number;
  activeIndex: number;
  hasMoreHistory: boolean;
  loadingOlder: boolean;
  focusSeq: number;
  suspendGlobalEscape?: boolean;
  onQueryChange: (query: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onLoadOlder: () => void;
  onClose: () => void;
}

export function ThreadSearchBar({
  query,
  matchCount,
  activeIndex,
  hasMoreHistory,
  loadingOlder,
  focusSeq,
  suspendGlobalEscape = false,
  onQueryChange,
  onPrev,
  onNext,
  onLoadOlder,
  onClose,
}: ThreadSearchBarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const trimmed = query.trim();
  const hasQuery = trimmed.length > 0;

  useEffect(() => {
    const input = inputRef.current;
    if (!input || focusSeq < 0) return;
    input.focus();
    if (input.value.length > 0) {
      input.select();
    }
  }, [focusSeq]);

  // Global Esc closes search cleanly without stopping active runs (`docs/design.md` §5, §11).
  useEffect(() => {
    if (suspendGlobalEscape) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, suspendGlobalEscape]);

  const countLabel = !hasQuery
    ? ""
    : matchCount > 0 && activeIndex >= 0
      ? `${activeIndex + 1} / ${matchCount}`
      : "0 / 0";

  return (
    <search
      aria-label="Search thread"
      data-testid="thread-search-bar"
      className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-header-glass)] backdrop-blur-md"
    >
      <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center gap-1 px-3 py-1 sm:px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 rounded-xl bg-[var(--surface-subtle)] px-2.5">
          <SearchIcon size={16} className="shrink-0 text-[var(--text-muted)]" />
          <input
            ref={inputRef}
            type="search"
            data-testid="thread-search-input"
            aria-label="Search in thread"
            placeholder="Search…"
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onClose();
                return;
              }
              if (event.key === "Enter") {
                event.preventDefault();
                if (event.shiftKey) {
                  onPrev();
                } else if (matchCount === 0 && hasQuery && hasMoreHistory && !loadingOlder) {
                  onLoadOlder();
                } else {
                  onNext();
                }
              }
            }}
            className="min-h-10 min-w-0 flex-1 bg-transparent py-1.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          {hasQuery ? (
            <span
              data-testid="thread-search-count"
              aria-live="polite"
              className="shrink-0 font-mono text-xs tabular-nums text-[var(--text-muted)]"
            >
              {countLabel}
            </span>
          ) : null}
        </div>

        {hasQuery && hasMoreHistory ? (
          <button
            type="button"
            data-testid="thread-search-load-older"
            aria-label="Search older history"
            disabled={loadingOlder}
            onClick={onLoadOlder}
            className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-50"
          >
            {loadingOlder ? "…" : "Older"}
          </button>
        ) : null}

        <button
          type="button"
          data-testid="thread-search-prev"
          aria-label="Previous match"
          disabled={matchCount === 0 && !(hasQuery && hasMoreHistory && !loadingOlder)}
          onClick={onPrev}
          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
        >
          <ChevronUpIcon size={18} />
        </button>

        <button
          type="button"
          data-testid="thread-search-next"
          aria-label="Next match"
          disabled={matchCount === 0}
          onClick={onNext}
          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
        >
          <ChevronDownIcon size={18} />
        </button>

        <button
          type="button"
          data-testid="thread-search-close"
          aria-label="Close search"
          onClick={onClose}
          className="touch-target state-transition -mr-2 flex shrink-0 items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          <CloseIcon size={18} />
        </button>
      </div>
    </search>
  );
}
