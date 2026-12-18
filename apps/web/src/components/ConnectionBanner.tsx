import { memo } from "react";
import { useAnimatedPresence } from "../lib/motion";

export interface ConnectionBannerProps {
  open: boolean;
  displayName: string;
  retrying: boolean;
  onRetry: () => void;
}

/**
 * Floating connection-status pill anchored beneath the header over the thread
 * (`docs/design.md` §7) so transient connection changes never shift thread layout
 * or scroll position.
 */
export const ConnectionBanner = memo(function ConnectionBanner({
  open,
  displayName,
  retrying,
  onRetry,
}: ConnectionBannerProps) {
  const { mounted, visible } = useAnimatedPresence(open);
  if (!mounted) return null;

  const visualState = open && visible ? "open" : "closed";

  return (
    <div className="pointer-events-none absolute inset-x-3 top-2 z-20 flex justify-center sm:inset-x-4">
      <div
        role="status"
        data-region="connection-banner"
        data-state={visualState}
        className="top-pill pointer-events-auto flex max-w-full items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-0.5 pl-3.5 pr-1 text-sm text-[var(--text-primary)] [box-shadow:var(--shadow-float)]"
      >
        <span className="min-w-0 truncate text-xs font-medium text-[var(--text-secondary)] sm:text-sm">
          Can&apos;t reach {displayName}
        </span>
        <button
          type="button"
          disabled={retrying}
          aria-busy={retrying || undefined}
          onClick={onRetry}
          className="touch-target state-transition shrink-0 rounded-full px-3 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-subtle)] disabled:opacity-60 sm:text-sm"
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      </div>
    </div>
  );
});
