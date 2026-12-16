import { memo, useEffect, useRef, useState } from "react";
import { formatElapsedSeconds } from "../lib/thread-ergonomics";
import type { MarkerRow } from "../lib/timeline";
import type { OptimisticMessage } from "../state/reducer";

export const MarkerRowView = memo(function MarkerRowView({ row }: { row: MarkerRow }) {
  return (
    <div
      data-row-kind="marker"
      data-row-key={row.key}
      data-seq-end={row.endSeq}
      className="thread-row my-2 flex items-center gap-3 text-xs text-[var(--text-muted)]"
    >
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
      <span>{row.label}</span>
      <span className="h-px flex-1 bg-[var(--border-subtle)]" />
    </div>
  );
});

export function WaitingIndicator({ startedAt }: { startedAt: string }) {
  const fallbackStartRef = useRef<number>(Date.now());
  const parsedStart = Date.parse(startedAt);
  const startMs = Number.isFinite(parsedStart) ? parsedStart : fallbackStartRef.current;

  const [elapsedSeconds, setElapsedSeconds] = useState<number>(() =>
    Math.max(0, Math.floor((Date.now() - startMs) / 1000)),
  );

  useEffect(() => {
    const compute = () => Math.max(0, Math.floor((Date.now() - startMs) / 1000));
    setElapsedSeconds(compute());
    const timer = setInterval(() => {
      setElapsedSeconds(compute());
    }, 1000);
    return () => clearInterval(timer);
  }, [startMs]);

  return (
    <div
      role="status"
      aria-live="off"
      data-testid="ttft-waiting-indicator"
      data-elapsed-seconds={elapsedSeconds}
      className="flex items-center gap-2 px-1 py-1 text-xs text-[var(--text-muted)]"
    >
      <span
        aria-hidden="true"
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)] animate-calm-pulse"
      />
      <span className="tabular-nums">Waiting · {formatElapsedSeconds(elapsedSeconds)}</span>
    </div>
  );
}

export const OptimisticMessageRowView = memo(function OptimisticMessageRowView({
  item,
  onRetry,
  onEdit,
  onDismiss,
}: {
  item: OptimisticMessage;
  onRetry: (idempotencyKey: string) => void;
  onEdit: (idempotencyKey: string) => void;
  onDismiss: (idempotencyKey: string) => void;
}) {
  if (item.disposition === "handled") {
    return (
      <div
        data-row-kind="message"
        data-role="user"
        data-optimistic="true"
        data-disposition="handled"
        data-compact-system="true"
        data-idempotency-key={item.idempotencyKey}
        data-row-key={`opt:${item.idempotencyKey}`}
        className="whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-subtle)] px-3 py-1 font-mono text-xs text-[var(--text-muted)]"
      >
        {item.text}
      </div>
    );
  }

  const label =
    item.status === "failed"
      ? (item.error ?? "Failed to send")
      : item.status === "waiting"
        ? "waiting"
        : item.disposition === "steered" || item.disposition === "queued"
          ? item.disposition
          : null;

  return (
    <div
      data-row-kind="message"
      data-role="user"
      data-optimistic="true"
      data-optimistic-status={item.status}
      data-disposition={item.disposition}
      data-idempotency-key={item.idempotencyKey}
      data-row-key={`opt:${item.idempotencyKey}`}
      className="flex flex-col items-end gap-1"
    >
      <div
        className={`max-w-[85%] whitespace-pre-wrap break-words rounded-[1.25rem] rounded-br-[0.375rem] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-base leading-[var(--leading-prose)] text-[var(--text-primary)] ${
          item.status === "waiting" ? "opacity-75" : ""
        }`}
      >
        {item.text.length > 0 ? <div>{item.text}</div> : null}
        {item.attachmentNames && item.attachmentNames.length > 0 ? (
          <div
            data-testid="optimistic-attachments"
            className={`flex flex-wrap gap-1.5 text-xs text-[var(--text-secondary)] ${
              item.text.length > 0 ? "mt-1.5" : ""
            }`}
          >
            {item.attachmentNames.map((name, idx) => (
              <span
                key={`${name}-${idx}`}
                className="rounded-lg bg-[var(--surface-subtle)] px-2 py-0.5 font-medium"
              >
                {name}
              </span>
            ))}
          </div>
        ) : null}
      </div>
      {label ? (
        <div className="flex flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-xs">
          <span
            data-testid="message-disposition"
            className={
              item.status === "failed" ? "text-[var(--attention)]" : "text-[var(--text-muted)]"
            }
          >
            {label}
          </span>
          {item.status === "failed" ? (
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                data-testid="optimistic-retry"
                onClick={() => onRetry(item.idempotencyKey)}
                className="font-medium text-[var(--accent)] underline hover:opacity-80"
              >
                Retry
              </button>
              <button
                type="button"
                data-testid="optimistic-edit"
                onClick={() => onEdit(item.idempotencyKey)}
                className="text-[var(--text-secondary)] underline hover:text-[var(--text-primary)]"
              >
                Edit in composer
              </button>
              <button
                type="button"
                data-testid="optimistic-dismiss"
                onClick={() => onDismiss(item.idempotencyKey)}
                className="text-[var(--text-secondary)] underline hover:text-[var(--text-primary)]"
              >
                Dismiss
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});
