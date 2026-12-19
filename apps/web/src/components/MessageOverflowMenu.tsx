import { Fragment, type ReactNode, type RefObject, useEffect, useState } from "react";
import { canNativeShare, shareMessageText } from "../lib/markdown-export";
import { CheckIcon, CopyIcon, MarkdownIcon, ShareIcon, TrashIcon } from "./Icons";

export interface MessageOverflowPopoverProps {
  mode: "assistant" | "compact";
  align: "start" | "end";
  openUpward: boolean;
  text: string;
  onCopyPlain?: () => void;
  onCopyMarkdown?: () => void;
  onRemove?: () => void;
  deleting?: boolean;
  onClose: () => void;
  onEscapeClose: () => void;
  wrapRef: RefObject<HTMLDivElement | null>;
}

interface MenuEntry {
  id: string;
  label: string;
  testId: string;
  icon: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export function MessageOverflowPopover({
  mode,
  align,
  openUpward,
  text,
  onCopyPlain,
  onCopyMarkdown,
  onRemove,
  deleting = false,
  onClose,
  onEscapeClose,
  wrapRef,
}: MessageOverflowPopoverProps) {
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onEscapeClose();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, onEscapeClose, wrapRef]);

  const hasText = text.length > 0;
  const items: MenuEntry[] = [];

  if (mode === "assistant") {
    if (hasText && onCopyMarkdown) {
      items.push({
        id: "copy-markdown",
        label: "Copy as Markdown",
        testId: "copy-markdown-button",
        icon: <MarkdownIcon size={15} />,
        onSelect: onCopyMarkdown,
      });
    }
    if (hasText && canNativeShare()) {
      items.push({
        id: "share",
        label: "Share",
        testId: "share-message-button",
        icon: <ShareIcon size={15} />,
        onSelect: () => {
          void shareMessageText(text);
        },
      });
    }
  } else if (hasText && onCopyPlain) {
    items.push({
      id: "copy",
      label: "Copy",
      testId: "copy-message-button",
      icon: <CopyIcon size={15} />,
      onSelect: onCopyPlain,
    });
  }

  if (onRemove) {
    items.push({
      id: "remove",
      label: "Remove from thread",
      testId: "remove-message-button",
      icon: <TrashIcon size={15} />,
      destructive: true,
      disabled: deleting,
      onSelect: onRemove,
    });
  }

  if (items.length === 0) return null;

  const firstDestructiveIdx = items.findIndex((item) => item.destructive);
  const showDivider = firstDestructiveIdx > 0;

  return (
    <div
      role="menu"
      aria-label="Message actions"
      data-testid="message-overflow-menu"
      className={`absolute z-30 w-52 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-composer)] p-1.5 [box-shadow:var(--shadow-float)] ${
        align === "end" ? "right-0" : "left-0"
      } ${openUpward ? "bottom-full mb-1.5" : "top-full mt-1.5"}`}
    >
      {items.map((item, idx) => (
        <Fragment key={item.id}>
          {showDivider && idx === firstDestructiveIdx ? (
            <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />
          ) : null}
          <button
            type="button"
            role="menuitem"
            data-testid={item.testId}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
            className={`state-transition flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50 ${
              item.destructive ? "text-[var(--attention)]" : "text-[var(--text-primary)]"
            }`}
          >
            <span className="shrink-0">{item.icon}</span>
            <span className="truncate">{item.label}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}

export interface CompactMobileActionBarProps {
  testId: string;
  align: "start" | "end";
  timestamp?: string;
  shortTime: string | null;
  fullTime: string | null;
  hasText: boolean;
  copied: boolean;
  onCopy: () => void;
  onRemove?: () => void;
  deleting?: boolean;
}

export function CompactMobileActionBar({
  testId,
  align,
  timestamp,
  shortTime,
  fullTime,
  hasText,
  copied,
  onCopy,
  onRemove,
  deleting,
}: CompactMobileActionBarProps) {
  return (
    <div
      data-testid={testId}
      className={`flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)] md:hidden ${
        align === "end" ? "justify-end" : "justify-start"
      }`}
    >
      {shortTime ? (
        <time dateTime={timestamp} title={fullTime ?? undefined} className="mr-1">
          <span aria-hidden={fullTime ? "true" : undefined}>{shortTime}</span>
          {fullTime ? <span className="sr-only">{fullTime}</span> : null}
        </time>
      ) : null}
      {hasText ? (
        <button
          type="button"
          data-testid="copy-message-button"
          aria-label="Copy message"
          onClick={onCopy}
          className="state-transition inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
        >
          {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          data-testid="remove-message-button"
          aria-label="Remove from thread"
          disabled={deleting}
          onClick={onRemove}
          className="state-transition inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-2.5 py-1 text-[var(--attention)] hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <TrashIcon size={13} />
          <span>Remove from thread</span>
        </button>
      ) : null}
    </div>
  );
}

export function MessageFeedbackNote({
  initial,
  onSubmit,
  onClose,
}: {
  initial: string;
  onSubmit: (note: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <form
      data-testid="feedback-note-form"
      className="flex items-center gap-2 text-xs"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(value.trim());
      }}
    >
      <input
        // biome-ignore lint/a11y/noAutofocus: the note field opens on explicit user action
        autoFocus
        data-testid="feedback-note-input"
        aria-label="Feedback note"
        placeholder="What went wrong?"
        maxLength={500}
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
        className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-transparent px-2 py-1 text-base text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
      />
      <button
        type="submit"
        data-testid="feedback-note-save"
        className="state-transition rounded-lg px-1.5 py-1 text-[var(--text-primary)] hover:bg-[var(--surface-subtle)]"
      >
        Save
      </button>
      <button
        type="button"
        data-testid="feedback-note-cancel"
        onClick={onClose}
        className="state-transition rounded-lg px-1.5 py-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        Cancel
      </button>
    </form>
  );
}
