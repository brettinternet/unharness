import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { isFnModifierActive } from "../lib/a11y";
import { filterSentHistory } from "../lib/composer-history";
import { CloseIcon } from "./Icons";

export interface ComposerHistorySearchProps {
  entries: readonly string[];
  onSelect: (entry: string) => void;
  onClose: () => void;
}

export function ComposerHistorySearch({ entries, onSelect, onClose }: ComposerHistorySearchProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);

  const matches = useMemo(() => filterSentHistory(entries, query), [entries, query]);
  const activeIdx = matches.length > 0 ? Math.min(selectedIdx, matches.length - 1) : 0;

  useEffect(() => {
    inputRef.current?.focus();
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, [onClose]);

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;

    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }

    if (
      event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isFnModifierActive(event) &&
      event.key.toLowerCase() === "r"
    ) {
      event.preventDefault();
      if (matches.length > 0) {
        setSelectedIdx((idx) => (idx + 1) % matches.length);
      }
      return;
    }

    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (matches.length > 0) {
        setSelectedIdx((idx) => (idx + 1) % matches.length);
      }
      return;
    }

    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (matches.length > 0) {
        setSelectedIdx((idx) => (idx - 1 + matches.length) % matches.length);
      }
      return;
    }

    if (event.key === "Enter") {
      event.preventDefault();
      const chosen = matches[activeIdx];
      if (chosen !== undefined) {
        onSelect(chosen);
      } else {
        onClose();
      }
    }
  }

  return (
    <div
      ref={containerRef}
      data-testid="history-search-popover"
      className="absolute bottom-full left-3 right-3 z-20 mb-2 rounded-2xl border border-[var(--border-strong)] bg-[var(--surface-canvas)] p-1.5 shadow-lg sm:left-4 sm:right-4"
    >
      <div className="flex items-center gap-1.5 px-1.5 pb-1">
        <input
          ref={inputRef}
          type="search"
          data-testid="history-search-input"
          aria-label="Search sent prompts"
          placeholder="Search sent prompts"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIdx(0);
          }}
          onKeyDown={handleKeyDown}
          className="min-w-0 flex-1 rounded-xl bg-[var(--surface-subtle)] px-2.5 py-1.5 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus-visible:outline-none"
        />
        <button
          type="button"
          data-testid="history-search-close"
          aria-label="Close history search"
          onClick={onClose}
          className="touch-target state-transition flex shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          <CloseIcon size={16} />
        </button>
      </div>

      {matches.length > 0 ? (
        <div
          role="listbox"
          aria-label="Recent sent prompts"
          data-testid="history-search-results"
          className="max-h-52 overflow-y-auto"
        >
          {matches.map((entry, idx) => {
            const selected = idx === activeIdx;
            const singleLine = entry.replace(/\s+/g, " ");
            return (
              <button
                key={`${idx}-${entry.slice(0, 32)}`}
                type="button"
                role="option"
                aria-selected={selected}
                data-testid="history-search-option"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onSelect(entry)}
                className={`touch-target state-transition flex w-full items-center rounded-xl px-3 py-2 text-left text-sm ${
                  selected
                    ? "bg-[var(--accent-subtle)] text-[var(--text-primary)]"
                    : "text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
                }`}
              >
                <span className="truncate">{singleLine}</span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
