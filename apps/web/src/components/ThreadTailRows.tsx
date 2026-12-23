import type { RunWait, SessionError } from "@unharness/protocol";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  base64ToBytes,
  createBlobPreviewUrl,
  estimateDecodedBase64Bytes,
  isImageMimeType,
} from "../lib/attachment-helpers";
import { formatByteSize } from "../lib/format";
import {
  formatElapsedSeconds,
  formatSessionErrorLabel,
  formatWaitHeadline,
} from "../lib/thread-ergonomics";
import type { MarkerRow } from "../lib/timeline";
import type { OptimisticMessage } from "../state/reducer";
import { UserMessageContent } from "./MarkdownContent";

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

export function ProviderWaitLine({
  wait,
  canRetry,
  canStop,
  onRetry,
  onStop,
}: {
  wait: RunWait;
  canRetry?: boolean;
  canStop?: boolean;
  onRetry?: () => Promise<void> | void;
  onStop?: () => Promise<void> | void;
}) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [busyAction, setBusyAction] = useState<"retry" | "stop" | null>(null);

  useEffect(() => {
    if (wait.reset_at === undefined) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [wait.reset_at]);

  const headline = formatWaitHeadline(wait, nowMs);
  const boundedReason = wait.reason.trim().slice(0, 500);
  const showRetry = wait.retry_now === true && canRetry === true && onRetry !== undefined;
  const showStop = canStop === true && onStop !== undefined;

  const handleRetry = () => {
    if (busyAction !== null || !onRetry) return;
    setBusyAction("retry");
    void Promise.resolve(onRetry()).finally(() => {
      setBusyAction(null);
    });
  };

  const handleStop = () => {
    if (busyAction !== null || !onStop) return;
    setBusyAction("stop");
    void Promise.resolve(onStop()).finally(() => {
      setBusyAction(null);
    });
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="provider-wait-line"
      data-wait-kind={wait.kind}
      className="flex flex-col gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3 py-2 text-xs text-[var(--text-secondary)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--callout-warning-title)] animate-calm-pulse"
          />
          <span
            data-testid="provider-wait-headline"
            className="font-medium tabular-nums text-[var(--text-primary)]"
          >
            {headline}
          </span>
        </div>
        {showRetry || showStop ? (
          <div className="flex shrink-0 items-center gap-2.5">
            {showRetry ? (
              <button
                type="button"
                data-testid="wait-retry-button"
                disabled={busyAction !== null}
                onClick={handleRetry}
                className="state-transition font-medium text-[var(--accent)] hover:underline disabled:opacity-50"
              >
                {busyAction === "retry" ? "Retrying…" : "Retry now"}
              </button>
            ) : null}
            {showStop ? (
              <button
                type="button"
                data-testid="wait-stop-button"
                disabled={busyAction !== null}
                onClick={handleStop}
                className="state-transition text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline disabled:opacity-50"
              >
                Stop
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      {boundedReason.length > 0 ? (
        <p
          data-testid="provider-wait-reason"
          className="whitespace-pre-wrap break-words pl-3.5 text-[var(--text-muted)]"
        >
          {boundedReason}
        </p>
      ) : null}
    </div>
  );
}

export const SessionErrorNotice = memo(function SessionErrorNotice({
  error,
}: {
  error: SessionError;
}) {
  const label = formatSessionErrorLabel(error.kind);
  const boundedMessage = error.message.trim().slice(0, 500);
  const boundedHint = error.hint?.trim().slice(0, 500) ?? "";

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="session-error-notice"
      data-error-kind={error.kind}
      className="flex flex-col gap-1 rounded-xl border border-[var(--callout-caution-border)]/40 bg-[var(--callout-caution-bg)] px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
    >
      <div className="font-medium text-[var(--callout-caution-title)]">{label}</div>
      {boundedMessage.length > 0 ? (
        <p data-testid="session-error-message" className="whitespace-pre-wrap break-words">
          {boundedMessage}
        </p>
      ) : null}
      {boundedHint.length > 0 ? (
        <p
          data-testid="session-error-hint"
          className="whitespace-pre-wrap break-words text-[var(--text-secondary)]"
        >
          {boundedHint}
        </p>
      ) : null}
    </div>
  );
});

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

  const optimisticAttachments = useMemo(() => {
    if (!item.attachments || item.attachments.length === 0) {
      return [];
    }
    return item.attachments.map((att, idx) => {
      const isImage = isImageMimeType(att.mime_type);
      let previewUrl: string | null = null;
      let byteSize = estimateDecodedBase64Bytes(att.data);
      if (isImage) {
        try {
          const bytes = base64ToBytes(att.data);
          byteSize = bytes.byteLength;
          previewUrl = createBlobPreviewUrl(bytes, att.mime_type);
        } catch {
          previewUrl = null;
        }
      }
      return {
        key: `${att.name}-${idx}`,
        name: att.name,
        isImage,
        previewUrl,
        byteSize,
      };
    });
  }, [item.attachments]);

  useEffect(() => {
    return () => {
      if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
        return;
      }
      for (const att of optimisticAttachments) {
        if (att.previewUrl) {
          try {
            URL.revokeObjectURL(att.previewUrl);
          } catch {
            // Ignore revoke errors.
          }
        }
      }
    };
  }, [optimisticAttachments]);

  const optimisticMedia = optimisticAttachments.filter((att) => att.isImage && att.previewUrl);
  const optimisticFiles = optimisticAttachments.filter((att) => !(att.isImage && att.previewUrl));
  const fallbackNames =
    optimisticAttachments.length === 0 && item.attachmentNames && item.attachmentNames.length > 0
      ? item.attachmentNames
      : [];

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
      {item.text.length > 0 ? (
        <div
          className={`min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-[1.25rem] rounded-br-[0.375rem] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-base leading-[var(--leading-prose)] text-[var(--text-primary)] ${
            item.status === "waiting" ? "opacity-75" : ""
          }`}
        >
          <UserMessageContent text={item.text} />
        </div>
      ) : null}
      {optimisticAttachments.length > 0 || fallbackNames.length > 0 ? (
        <div
          data-testid="optimistic-attachments"
          className={`flex max-w-[85%] flex-col items-end gap-1.5 ${
            item.status === "waiting" ? "opacity-75" : ""
          }`}
        >
          {optimisticMedia.length > 0 ? (
            <div className="flex flex-wrap justify-end gap-1.5">
              {optimisticMedia.map((att) => (
                <div
                  key={att.key}
                  className="h-28 w-28 shrink-0 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
                >
                  <img
                    src={att.previewUrl ?? undefined}
                    alt={att.name}
                    data-optimistic-thumbnail="true"
                    className="block h-full w-full object-cover"
                  />
                  <span className="sr-only">{att.name}</span>
                </div>
              ))}
            </div>
          ) : null}
          {optimisticFiles.length > 0 ? (
            <div className="flex flex-wrap justify-end gap-1.5">
              {optimisticFiles.map((att) => (
                <span
                  key={att.key}
                  className="inline-flex max-w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-sm text-[var(--text-primary)]"
                >
                  <span className="truncate font-medium">{att.name}</span>
                  {att.byteSize > 0 ? (
                    <span className="shrink-0 font-mono text-xs text-[var(--text-muted)]">
                      {formatByteSize(att.byteSize)}
                    </span>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
          {fallbackNames.length > 0 ? (
            <div className="flex flex-wrap justify-end gap-1.5">
              {fallbackNames.map((name, idx) => (
                <span
                  key={`${name}-${idx}`}
                  className="inline-flex max-w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-3 py-1.5 text-sm font-medium text-[var(--text-primary)]"
                >
                  {name}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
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
