import { memo } from "react";
import type { NoticeItem } from "../lib/notices";
import { CloseIcon } from "./Icons";

export interface EdgeNoticeToastProps {
  notices: readonly NoticeItem[];
  offsetForJumpPill?: boolean;
  onHoverChange: (id: string, hovered: boolean) => void;
  onFocusChange: (id: string, focused: boolean) => void;
  onTriggerAction: (id: string) => void;
  onDismiss: (id: string) => void;
}

/**
 * Lightweight edge toast surface whose dismiss countdown pauses on pointer hover or
 * keyboard focus and protects labeled Undo actions from routine burst eviction.
 */
export const EdgeNoticeToast = memo(function EdgeNoticeToast({
  notices,
  offsetForJumpPill = false,
  onHoverChange,
  onFocusChange,
  onTriggerAction,
  onDismiss,
}: EdgeNoticeToastProps) {
  if (notices.length === 0) return null;

  return (
    <div
      data-region="edge-notices"
      aria-live="polite"
      aria-relevant="additions text"
      className={`pointer-events-none absolute inset-x-3 z-20 flex flex-col items-center gap-2 sm:top-2 sm:bottom-auto sm:left-auto sm:right-4 sm:items-end ${
        offsetForJumpPill ? "bottom-16" : "bottom-3"
      }`}
    >
      {notices.map((notice) => (
        <div
          key={notice.id}
          role="status"
          data-testid="edge-notice-toast"
          data-notice-id={notice.id}
          data-paused={notice.paused ? "true" : "false"}
          data-protected={notice.protected ? "true" : "false"}
          onPointerEnter={() => onHoverChange(notice.id, true)}
          onPointerLeave={() => onHoverChange(notice.id, false)}
          onFocus={() => onFocusChange(notice.id, true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
              onFocusChange(notice.id, false);
            }
          }}
          className="animate-pill-in pointer-events-auto flex w-full max-w-sm items-center gap-1 rounded-[1.375rem] border border-[var(--border-strong)] bg-[var(--surface-elevated)] py-0.5 pl-3.5 pr-1 text-sm text-[var(--text-primary)] [box-shadow:var(--shadow-float)] sm:w-auto"
        >
          <span className="min-w-0 flex-1 break-words pr-1">{notice.message}</span>
          {notice.action ? (
            <button
              type="button"
              data-testid="edge-notice-action"
              onClick={() => onTriggerAction(notice.id)}
              className="touch-target state-transition shrink-0 rounded-full px-2.5 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent-subtle)] sm:text-sm"
            >
              {notice.action.label}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="edge-notice-dismiss"
            aria-label="Dismiss notice"
            onClick={() => onDismiss(notice.id)}
            className="touch-target state-transition flex shrink-0 items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <CloseIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
});
