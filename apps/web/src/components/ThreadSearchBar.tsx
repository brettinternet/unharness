import type { SearchMatch } from "@unharness/protocol";
import { useEffect, useRef } from "react";
import { formatFullTimestamp } from "../lib/thread-ergonomics";
import { ChevronDownIcon, ChevronUpIcon, CloseIcon, SearchIcon } from "./Icons";

export interface ThreadSearchBarProps {
  query: string;
  matchCount: number;
  activeIndex: number;
  hasMoreHistory: boolean;
  loadingOlder: boolean;
  focusSeq: number;
  suspendGlobalEscape?: boolean;
  canServerSearch?: boolean;
  serverMatches?: readonly SearchMatch[];
  serverHasMore?: boolean;
  serverLoading?: boolean;
  serverLoadingMore?: boolean;
  serverResultsExpanded?: boolean;
  jumpingToMatch?: boolean;
  onQueryChange: (query: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onLoadOlder: () => void;
  onSelectServerMatch?: (match: SearchMatch) => void;
  onLoadMoreServerMatches?: () => void;
  onToggleServerResults?: (expanded: boolean) => void;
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
  canServerSearch = false,
  serverMatches = [],
  serverHasMore = false,
  serverLoading = false,
  serverLoadingMore = false,
  serverResultsExpanded = false,
  jumpingToMatch = false,
  onQueryChange,
  onPrev,
  onNext,
  onLoadOlder,
  onSelectServerMatch,
  onLoadMoreServerMatches,
  onToggleServerResults,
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

  const showServerResults =
    canServerSearch &&
    hasQuery &&
    serverResultsExpanded &&
    (serverLoading || serverMatches.length > 0);

  return (
    <search
      aria-label="Search thread"
      data-testid="thread-search-bar"
      className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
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
            onFocus={() => {
              if (canServerSearch && hasQuery && serverMatches.length > 0) {
                onToggleServerResults?.(true);
              }
            }}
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

        {canServerSearch && hasQuery && serverMatches.length > 0 && !serverResultsExpanded ? (
          <button
            type="button"
            data-testid="thread-search-server-toggle"
            aria-label="Show history matches"
            onClick={() => onToggleServerResults?.(true)}
            className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
          >
            {serverMatches.length}
            {serverHasMore ? "+" : ""}
          </button>
        ) : null}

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

      {showServerResults ? (
        <div
          data-testid="thread-search-server-results"
          className="mx-auto max-h-60 w-full max-w-[var(--column-max-width)] overflow-y-auto border-t border-[var(--border-subtle)] px-3 py-1.5 sm:px-4"
        >
          {serverLoading && serverMatches.length === 0 ? (
            <div className="px-2 py-2 text-xs text-[var(--text-muted)]">Searching…</div>
          ) : (
            <div
              role="listbox"
              aria-label="History search matches"
              className="flex flex-col gap-0.5"
            >
              {serverMatches.map((match) => {
                const timeLabel = formatFullTimestamp(match.ts);
                return (
                  <button
                    key={`${match.session_id}:${match.seq}:${match.kind}`}
                    type="button"
                    role="option"
                    aria-selected={false}
                    disabled={jumpingToMatch}
                    data-testid="thread-search-server-match"
                    data-seq={match.seq}
                    data-kind={match.kind}
                    onClick={() => onSelectServerMatch?.(match)}
                    className="state-transition flex w-full flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left hover:bg-[var(--surface-subtle)] disabled:opacity-60"
                  >
                    <span className="line-clamp-2 text-sm text-[var(--text-primary)]">
                      {match.snippet}
                    </span>
                    {timeLabel ? (
                      <span className="text-xs text-[var(--text-muted)]">{timeLabel}</span>
                    ) : null}
                  </button>
                );
              })}
              {serverHasMore && onLoadMoreServerMatches ? (
                <button
                  type="button"
                  data-testid="thread-search-server-load-more"
                  disabled={serverLoadingMore}
                  onClick={onLoadMoreServerMatches}
                  className="touch-target state-transition mt-1 w-full rounded-xl py-1.5 text-center text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-50"
                >
                  {serverLoadingMore ? "…" : "Load more"}
                </button>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </search>
  );
}
