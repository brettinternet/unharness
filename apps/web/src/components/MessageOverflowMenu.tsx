import {
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { canNativeShare, shareMessageText } from "../lib/markdown-export";
import {
  ActivityIcon,
  CheckIcon,
  CopyIcon,
  LinkIcon,
  MarkdownIcon,
  QuoteIcon,
  ShareIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
  TrashIcon,
} from "./Icons";

export interface MessageOverflowPopoverProps {
  mode: "assistant" | "compact";
  align: "start" | "end";
  text: string;
  onQuote?: () => void;
  onCopyPlain?: () => void;
  onCopyMarkdown?: () => void;
  onCopyLink?: () => void;
  onInspectRun?: () => void;
  feedbackRating?: "up" | "down";
  onRate?: (rating: "up" | "down") => void;
  onRemove?: () => void;
  deleting?: boolean;
  onClose: () => void;
  onEscapeClose: () => void;
  wrapRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
}

interface MenuEntry {
  id: string;
  label: string;
  testId: string;
  icon: ReactNode;
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  preserveSelection?: boolean;
  onSelect: () => void;
}

const MENU_GAP_PX = 6;
const VIEWPORT_MARGIN_PX = 8;

export function MessageOverflowPopover({
  mode,
  align,
  text,
  onQuote,
  onCopyPlain,
  onCopyMarkdown,
  onCopyLink,
  onInspectRun,
  feedbackRating,
  onRate,
  onRemove,
  deleting = false,
  onClose,
  onEscapeClose,
  wrapRef,
  triggerRef,
}: MessageOverflowPopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    placement: "up" | "down";
  } | null>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (wrapRef.current?.contains(target) || menuRef.current?.contains(target))) {
        return;
      }
      onClose();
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
    if (hasText && onQuote) {
      items.push({
        id: "quote",
        label: "Quote in reply",
        testId: "quote-message-button",
        icon: <QuoteIcon size={15} />,
        preserveSelection: true,
        onSelect: onQuote,
      });
    }
    if (hasText && onCopyMarkdown) {
      items.push({
        id: "copy-markdown",
        label: "Copy as Markdown",
        testId: "copy-markdown-button",
        icon: <MarkdownIcon size={15} />,
        onSelect: onCopyMarkdown,
      });
    }
    if (onCopyLink) {
      items.push({
        id: "copy-link",
        label: "Copy link",
        testId: "copy-link-button",
        icon: <LinkIcon size={15} />,
        onSelect: onCopyLink,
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
    if (onInspectRun) {
      items.push({
        id: "inspect-run",
        label: "Inspect run",
        testId: "inspect-run-menu-item",
        icon: <ActivityIcon size={15} />,
        onSelect: onInspectRun,
      });
    }
    if (onRate) {
      items.push({
        id: "feedback-up",
        label: "Good message",
        testId: "feedback-up-button",
        icon: <ThumbsUpIcon size={15} />,
        checked: feedbackRating === "up",
        onSelect: () => onRate("up"),
      });
      items.push({
        id: "feedback-down",
        label: "Bad message",
        testId: "feedback-down-button",
        icon: <ThumbsDownIcon size={15} />,
        checked: feedbackRating === "down",
        onSelect: () => onRate("down"),
      });
    }
  } else {
    if (hasText && onCopyPlain) {
      items.push({
        id: "copy",
        label: "Copy",
        testId: "copy-message-button",
        icon: <CopyIcon size={15} />,
        onSelect: onCopyPlain,
      });
    }
    if (onCopyLink) {
      items.push({
        id: "copy-link",
        label: "Copy link",
        testId: "copy-link-button",
        icon: <LinkIcon size={15} />,
        onSelect: onCopyLink,
      });
    }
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

  const itemCount = items.length;

  useLayoutEffect(() => {
    if (itemCount === 0 || typeof window === "undefined") return;

    const updatePosition = (closeIfOutOfView: boolean) => {
      const triggerEl = triggerRef.current;
      const menuEl = menuRef.current;
      if (!triggerEl || !menuEl) return;

      const triggerRect = triggerEl.getBoundingClientRect();
      const menuRect = menuEl.getBoundingClientRect();
      const scrollContainer = triggerEl.closest<HTMLElement>('[data-region="thread"]');
      const containerRect = scrollContainer?.getBoundingClientRect();
      const boundsTop = containerRect
        ? Math.max(containerRect.top, VIEWPORT_MARGIN_PX)
        : VIEWPORT_MARGIN_PX;
      const boundsBottom = containerRect
        ? Math.min(containerRect.bottom, window.innerHeight - VIEWPORT_MARGIN_PX)
        : window.innerHeight - VIEWPORT_MARGIN_PX;

      if (closeIfOutOfView && (triggerRect.bottom < boundsTop || triggerRect.top > boundsBottom)) {
        onClose();
        return;
      }

      const spaceBelow = boundsBottom - triggerRect.bottom - MENU_GAP_PX;
      const spaceAbove = triggerRect.top - boundsTop - MENU_GAP_PX;

      let placement: "up" | "down" = "down";
      let rawTop = triggerRect.bottom + MENU_GAP_PX;
      if (spaceBelow < menuRect.height && spaceAbove >= spaceBelow) {
        placement = "up";
        rawTop = triggerRect.top - MENU_GAP_PX - menuRect.height;
      }

      const maxTop = Math.max(
        VIEWPORT_MARGIN_PX,
        window.innerHeight - menuRect.height - VIEWPORT_MARGIN_PX,
      );
      const top = Math.min(Math.max(VIEWPORT_MARGIN_PX, rawTop), maxTop);

      const rawLeft = align === "end" ? triggerRect.right - menuRect.width : triggerRect.left;
      const maxLeft = Math.max(
        VIEWPORT_MARGIN_PX,
        window.innerWidth - menuRect.width - VIEWPORT_MARGIN_PX,
      );
      const left = Math.min(Math.max(VIEWPORT_MARGIN_PX, rawLeft), maxLeft);

      setCoords((prev) =>
        prev && prev.top === top && prev.left === left && prev.placement === placement
          ? prev
          : { top, left, placement },
      );
    };

    updatePosition(false);

    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      updatePosition(true);
    };
    const onResize = () => updatePosition(false);

    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [align, itemCount, onClose, triggerRef]);

  if (itemCount === 0) return null;

  const firstDestructiveIdx = items.findIndex((item) => item.destructive);
  const showDivider = firstDestructiveIdx > 0;

  const menu = (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Message actions"
      data-testid="message-overflow-menu"
      data-placement={coords?.placement}
      style={
        coords
          ? { top: `${coords.top}px`, left: `${coords.left}px` }
          : { top: 0, left: 0, visibility: "hidden" }
      }
      className="fixed z-50 w-52 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-composer)] p-1.5 [box-shadow:var(--shadow-float)]"
    >
      {items.map((item, idx) => {
        const cls = `state-transition flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm hover:bg-[var(--surface-subtle)] disabled:cursor-not-allowed disabled:opacity-50 ${
          item.destructive ? "text-[var(--attention)]" : "text-[var(--text-primary)]"
        }`;
        const onMouseDown = item.preserveSelection
          ? (event: ReactMouseEvent<HTMLButtonElement>) => event.preventDefault()
          : undefined;
        const onClick = () => {
          onClose();
          item.onSelect();
        };
        const content = (
          <>
            <span className="shrink-0">{item.icon}</span>
            <span className="min-w-0 flex-1 truncate">{item.label}</span>
            {item.checked ? (
              <CheckIcon size={14} className="shrink-0 text-[var(--accent)]" />
            ) : null}
          </>
        );
        return (
          <Fragment key={item.id}>
            {showDivider && idx === firstDestructiveIdx ? (
              <hr className="my-1 border-0 border-t border-[var(--border-subtle)]" />
            ) : null}
            {item.checked !== undefined ? (
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={item.checked}
                data-testid={item.testId}
                disabled={item.disabled}
                onMouseDown={onMouseDown}
                onClick={onClick}
                className={cls}
              >
                {content}
              </button>
            ) : (
              <button
                type="button"
                role="menuitem"
                data-testid={item.testId}
                disabled={item.disabled}
                onMouseDown={onMouseDown}
                onClick={onClick}
                className={cls}
              >
                {content}
              </button>
            )}
          </Fragment>
        );
      })}
    </div>
  );

  if (typeof document !== "undefined" && document.body) {
    return createPortal(menu, document.body);
  }
  return menu;
}

export interface CompactMobileActionBarProps {
  testId: string;
  align: "start" | "end";
  timestamp?: string;
  shortTime: string | null;
  fullTime: string | null;
  messageHref?: string;
  copiedLink?: boolean;
  onCopyLink?: () => void;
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
  messageHref,
  copiedLink = false,
  onCopyLink,
  hasText,
  copied,
  onCopy,
  onRemove,
  deleting,
}: CompactMobileActionBarProps) {
  const handleLinkClick = (event: ReactMouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    onCopyLink?.();
  };

  const linkTitle = copiedLink ? "Link copied" : fullTime ? `${fullTime} · Copy link` : "Copy link";

  return (
    <div
      data-testid={testId}
      className={`flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)] md:hidden ${
        align === "end" ? "justify-end" : "justify-start"
      }`}
    >
      {shortTime ? (
        messageHref && onCopyLink ? (
          <a
            href={messageHref}
            data-testid="message-link"
            data-copied={copiedLink ? "true" : undefined}
            aria-label={linkTitle}
            title={linkTitle}
            onClick={handleLinkClick}
            className="state-transition mr-1 inline-flex min-h-8 items-center gap-1 rounded-lg px-1.5 tabular-nums text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            <time dateTime={timestamp} title={fullTime ?? undefined}>
              <span aria-hidden={fullTime ? "true" : undefined}>{shortTime}</span>
              {fullTime ? <span className="sr-only">{fullTime}</span> : null}
            </time>
            {copiedLink ? <CheckIcon size={12} className="text-[var(--accent)]" /> : null}
          </a>
        ) : (
          <time dateTime={timestamp} title={fullTime ?? undefined} className="mr-1">
            <span aria-hidden={fullTime ? "true" : undefined}>{shortTime}</span>
            {fullTime ? <span className="sr-only">{fullTime}</span> : null}
          </time>
        )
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
