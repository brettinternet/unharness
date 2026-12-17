import type { SessionSummary } from "@unharness/protocol";
import { memo } from "react";
import { resolveSessionStateMark } from "../lib/sessions";

export interface SessionStateMarkProps {
  status: SessionSummary["status"];
  needsYouCount: number;
  unreadCount: number;
}

/**
 * Compact, colorblind-safe geometric mark whose shape encodes session state:
 * - working: stepping 4-quadrant square (still under `prefers-reduced-motion`)
 * - waiting: clock ring
 * - needs_you: pause bars
 * - error: cross
 * - unread: solid circle
 * - idle: hollow ring
 */
export const SessionStateMark = memo(function SessionStateMark({
  status,
  needsYouCount,
  unreadCount,
}: SessionStateMarkProps) {
  const mark = resolveSessionStateMark({ status, needsYouCount, unreadCount });

  const colorClass =
    mark.kind === "needs_you"
      ? "text-[var(--attention)]"
      : mark.kind === "error"
        ? "text-[var(--callout-caution-title)]"
        : mark.kind === "waiting"
          ? "text-[var(--callout-warning-title)]"
          : mark.kind === "working" || mark.kind === "unread"
            ? "text-[var(--accent)]"
            : "text-[var(--text-muted)] opacity-75";

  return (
    <span
      role="img"
      aria-label={mark.label}
      data-testid="session-state-mark"
      data-state={mark.kind}
      data-shape={mark.shape}
      className={`inline-flex h-3 w-3 shrink-0 items-center justify-center ${colorClass}`}
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" className="block">
        {mark.kind === "working" ? (
          <>
            <rect
              x="1.5"
              y="1.5"
              width="3.75"
              height="3.75"
              rx="0.9"
              fill="currentColor"
              className="session-mark-quad session-mark-quad-1"
            />
            <rect
              x="6.75"
              y="1.5"
              width="3.75"
              height="3.75"
              rx="0.9"
              fill="currentColor"
              className="session-mark-quad session-mark-quad-2"
            />
            <rect
              x="6.75"
              y="6.75"
              width="3.75"
              height="3.75"
              rx="0.9"
              fill="currentColor"
              className="session-mark-quad session-mark-quad-3"
            />
            <rect
              x="1.5"
              y="6.75"
              width="3.75"
              height="3.75"
              rx="0.9"
              fill="currentColor"
              className="session-mark-quad session-mark-quad-4"
            />
          </>
        ) : mark.kind === "waiting" ? (
          <>
            <circle cx="6" cy="6" r="4.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M6 3.5V6L7.75 7.25"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        ) : mark.kind === "needs_you" ? (
          <>
            <rect x="2.5" y="2" width="2.5" height="8" rx="0.75" fill="currentColor" />
            <rect x="7" y="2" width="2.5" height="8" rx="0.75" fill="currentColor" />
          </>
        ) : mark.kind === "error" ? (
          <path
            d="M2.75 2.75L9.25 9.25M9.25 2.75L2.75 9.25"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
          />
        ) : mark.kind === "unread" ? (
          <circle cx="6" cy="6" r="3.5" fill="currentColor" />
        ) : (
          <circle cx="6" cy="6" r="3.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
        )}
      </svg>
    </span>
  );
});
