import { memo } from "react";
import type { ComposerAttachment } from "../lib/attachment-helpers";
import { formatByteSize } from "../lib/format";

export interface AttachmentChipsProps {
  attachments: readonly ComposerAttachment[];
  onRemove: (id: string) => void;
}

export const AttachmentChips = memo(function AttachmentChips({
  attachments,
  onRemove,
}: AttachmentChipsProps) {
  if (attachments.length === 0) {
    return null;
  }

  return (
    <ul
      data-testid="attachment-chips"
      className="mb-2 flex list-none flex-wrap items-center gap-2 p-0"
      aria-label="Attachments"
    >
      {attachments.map((att) => (
        <li
          key={att.id}
          data-testid="attachment-chip"
          data-attachment-name={att.name}
          data-attachment-image={att.isImage ? "true" : "false"}
          className="flex max-w-full items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] py-0.5 pl-1.5 pr-0.5 text-xs text-[var(--text-primary)]"
        >
          {att.isImage && att.previewUrl ? (
            <img
              src={att.previewUrl}
              alt={att.name}
              data-testid="attachment-thumbnail"
              className="h-8 w-8 shrink-0 rounded-lg object-cover"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-subtle)] text-[var(--text-secondary)]"
            >
              <svg
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                className="h-4 w-4"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M6 2.75h5.25L15.25 6.75V16a1.25 1.25 0 0 1-1.25 1.25H6A1.25 1.25 0 0 1 4.75 16V4A1.25 1.25 0 0 1 6 2.75Z"
                />
                <path strokeLinecap="round" strokeLinejoin="round" d="M11 2.75V7h4.25" />
              </svg>
            </span>
          )}

          <div className="flex min-w-0 flex-col">
            <span className="max-w-[11rem] truncate font-medium leading-tight">{att.name}</span>
            <span className="leading-tight text-[var(--text-muted)]">
              {formatByteSize(att.byteSize)}
            </span>
          </div>

          <button
            type="button"
            data-testid="attachment-remove"
            aria-label={`Remove ${att.name}`}
            onClick={() => onRemove(att.id)}
            className="touch-target state-transition flex shrink-0 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <svg
              viewBox="0 0 20 20"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              className="h-3.5 w-3.5"
              aria-hidden="true"
            >
              <path strokeLinecap="round" d="M5.5 5.5 14.5 14.5M14.5 5.5l-9 9" />
            </svg>
          </button>
        </li>
      ))}
    </ul>
  );
});
