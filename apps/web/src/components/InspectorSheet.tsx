import { type ReactNode, useEffect, useRef } from "react";
import { useFocusTrap } from "../lib/focus-trap";
import { useEnterTransition } from "../lib/motion";
import { computeCacheHitRatio, formatTokenCount } from "../lib/run-inspector";
import { CloseIcon } from "./Icons";

/**
 * Bottom sheet on mobile, top-anchored fixed-height modal on desktop. Shared by the Run Inspector
 * and the Usage view so both open, trap focus, and close the same way.
 */
export function InspectorSheet({
  open,
  visualState,
  label,
  testIdPrefix,
  focusKey,
  header,
  bodyTestId,
  bodyRole,
  rootAttributes,
  onClose,
  children,
}: {
  open: boolean;
  visualState?: "open" | "closed";
  label: string;
  testIdPrefix: string;
  focusKey: string;
  header: ReactNode;
  bodyTestId?: string;
  bodyRole?: "tabpanel";
  rootAttributes?: Record<`data-${string}`, string>;
  onClose: () => void;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const effectiveVisualState = useEnterTransition(visualState ?? (open ? "open" : "closed"));

  useFocusTrap(containerRef, { active: open, focusKey: open ? focusKey : "closed" });

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-testid={`${testIdPrefix}-sheet`}
      {...rootAttributes}
      data-state={effectiveVisualState}
      className={`fixed inset-0 z-50 flex items-end justify-center overflow-clip sm:items-start sm:px-4 sm:pt-[10vh] ${
        open ? "" : "pointer-events-none"
      }`}
    >
      <button
        type="button"
        data-no-touch-press="true"
        data-testid={`${testIdPrefix}-backdrop`}
        data-state={effectiveVisualState}
        aria-label={`Close ${label.toLowerCase()}`}
        onClick={onClose}
        className="sheet-backdrop fixed inset-0 touch-none overscroll-none bg-black/45"
      />
      <div
        ref={containerRef}
        tabIndex={-1}
        data-state={effectiveVisualState}
        className="responsive-sheet-panel relative z-10 flex max-h-[85dvh] w-full max-w-full flex-col overflow-hidden rounded-t-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] shadow-2xl pb-[env(safe-area-inset-bottom)] sm:h-[min(74dvh,38rem)] sm:max-h-[80dvh] sm:max-w-2xl sm:rounded-2xl sm:pb-0"
      >
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-2.5">
          {header}
          <button
            type="button"
            aria-label={`Close ${label.toLowerCase()}`}
            data-testid={`${testIdPrefix}-close`}
            onClick={onClose}
            className="touch-target state-transition -mr-2 flex items-center justify-center rounded-xl text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon />
          </button>
        </div>
        <div
          role={bodyRole}
          data-testid={bodyTestId}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/** Prompt-cache hit ratio bar; renders nothing when the ratio is unknown. */
export function CacheHitCard({
  usage,
}: {
  usage: { input_tokens?: number; cache_read_tokens?: number };
}) {
  const ratio = computeCacheHitRatio(usage);
  if (ratio === null) return null;
  const pct = Math.round(ratio * 100);
  const denom = (usage.input_tokens ?? 0) + (usage.cache_read_tokens ?? 0);
  return (
    <div
      data-testid="usage-cache-ratio"
      className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] p-3.5"
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-[var(--text-secondary)]">Prompt cache hit</span>
        <div className="flex items-baseline gap-2 tabular-nums">
          <span className="text-xs text-[var(--text-muted)]">
            {formatTokenCount(usage.cache_read_tokens ?? 0)} / {formatTokenCount(denom)}
          </span>
          <span
            data-testid="usage-cache-ratio-value"
            className="text-sm font-semibold text-[var(--text-primary)]"
          >
            {pct}%
          </span>
        </div>
      </div>
      <div
        role="progressbar"
        aria-label="Prompt cache hit ratio"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-subtle)]"
      >
        <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** Segmented control styled like the Run Inspector tabs. */
export function SegmentedTabs<T extends string>({
  items,
  value,
  label,
  testIdPrefix,
  role = "tab",
  onChange,
}: {
  items: ReadonlyArray<{ id: T; label: string; count?: number }>;
  value: T;
  label: string;
  testIdPrefix: string;
  role?: "tab" | "radio";
  onChange: (id: T) => void;
}) {
  return (
    <div
      {...{ role: role === "tab" ? "tablist" : "radiogroup", "aria-label": label }}
      className="inline-flex min-w-0 items-center rounded-xl bg-[var(--surface-canvas)] p-0.5 ring-1 ring-[var(--border-subtle)]"
    >
      {items.map((item) => {
        const selected = value === item.id;
        return (
          <button
            key={item.id}
            type="button"
            data-testid={`${testIdPrefix}-${item.id}`}
            {...(role === "tab"
              ? { role: "tab", "aria-selected": selected }
              : { role: "radio", "aria-checked": selected })}
            onClick={() => onChange(item.id)}
            className={`state-transition rounded-lg px-2.5 py-1 text-sm font-medium whitespace-nowrap ${
              selected
                ? "bg-[var(--surface-elevated)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {item.label}
            {item.count !== undefined ? (
              <span className="ml-1 font-normal text-[var(--text-muted)]">({item.count})</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
