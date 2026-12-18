import type { MessageFeedbackRequest } from "@unharness/protocol";
import {
  Fragment,
  lazy,
  memo,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { getLocalArtifactBlobUrl } from "../lib/artifact-helpers";
import { splitTextWithBareLinks } from "../lib/markdown";
import {
  copyCleanMessageToClipboard,
  formatFullTimestamp,
  formatMessageTime,
} from "../lib/thread-ergonomics";
import type { ArtifactRef, MessageRow } from "../lib/timeline";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import { ArtifactChip } from "./ArtifactChip";
import type { CardActionHandlers } from "./CardArtifactView";
import {
  CheckIcon,
  CopyIcon,
  MoreHorizontalIcon,
  QuoteIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";
import { MarkdownContent } from "./MarkdownContent";

const DraftCard = lazy(() => import("./DraftCard").then((m) => ({ default: m.DraftCard })));
const InlineArtifactPreview = lazy(() =>
  import("./InlineArtifactPreview").then((m) => ({ default: m.InlineArtifactPreview })),
);
const MessageOverflowPopover = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.MessageOverflowPopover })),
);
const CompactMobileActionBar = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.CompactMobileActionBar })),
);

const COPIED_FEEDBACK_MS = 1600;

function formatChannelLabel(channel: string): string {
  return channel === "live_voice" ? "Live Voice" : channel;
}

function renderUserMessageText(text: string): ReactNode {
  const segments = splitTextWithBareLinks(text);
  if (segments.length === 0) return text;
  if (segments.length === 1 && segments[0]?.type === "text") return text;
  return segments.map((segment, index) => {
    if (segment.type === "text") {
      return <Fragment key={`t:${index}`}>{segment.text}</Fragment>;
    }
    const isWebLink = segment.protocol === "http:" || segment.protocol === "https:";
    return (
      <a
        key={`l:${index}:${segment.href}`}
        href={segment.href}
        target={isWebLink ? "_blank" : undefined}
        rel="noopener noreferrer nofollow"
        title={segment.href}
        data-link-host={segment.host}
        data-user-inline-link="true"
        className="break-all text-[var(--text-link)] underline decoration-current/45 underline-offset-2 hover:text-[var(--text-link-hover)]"
      >
        {segment.text}
      </a>
    );
  });
}

function formatOriginLabel(row: MessageRow): string | null {
  const channelLabel = row.channel ? formatChannelLabel(row.channel) : null;
  if (row.origin === "schedule") {
    return channelLabel ? `Scheduled · ${channelLabel}` : "Scheduled";
  }
  if (row.origin === "proactive") {
    return channelLabel ? `Proactive · ${channelLabel}` : "Proactive";
  }
  if (channelLabel) {
    return channelLabel;
  }
  return null;
}

function shouldToggleTapActions(event: ReactMouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement | null;
  if (target?.closest('a, button, input, textarea, summary, [role="menu"], [role="menuitem"]')) {
    return false;
  }
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
    return false;
  }
  return true;
}

const UserAttachmentThumbnail = memo(function UserAttachmentThumbnail({
  backendId,
  origin,
  artifact,
  onOpen,
}: {
  backendId: string;
  origin: string;
  artifact: ArtifactRef;
  onOpen: OpenArtifactFn;
}) {
  const hostRef = useRef<HTMLButtonElement | null>(null);
  const initialLocalUrl = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
  const [visible, setVisible] = useState(initialLocalUrl !== null);
  const [blobUrl, setBlobUrl] = useState<string | null>(initialLocalUrl);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const seeded = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
    if (seeded !== null) {
      setBlobUrl(seeded);
      setVisible(true);
      setFailed(false);
      return;
    }
    const host = hostRef.current;
    if (typeof IntersectionObserver === "undefined" || !host) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(host);
    return () => observer.disconnect();
  }, [backendId, artifact.artifactId]);

  useEffect(() => {
    if (!visible) return;
    const seeded = getLocalArtifactBlobUrl(backendId, artifact.artifactId);
    if (seeded !== null) {
      setBlobUrl(seeded);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setFailed(false);
    void import("../lib/artifacts")
      .then(({ fetchArtifactBody, getSafeImageMimeType }) =>
        fetchArtifactBody(origin, backendId, artifact.artifactId, {
          signal: controller.signal,
        }).then(({ entry }) => ({ entry, getSafeImageMimeType })),
      )
      .then(({ entry, getSafeImageMimeType }) => {
        if (controller.signal.aborted) return;
        const safeMime = getSafeImageMimeType(entry.mimeType || artifact.mimeType, artifact.kind);
        if (safeMime === "application/octet-stream") {
          setFailed(true);
          return;
        }
        objectUrl = URL.createObjectURL(
          new Blob([new Uint8Array(entry.bytes)], { type: safeMime }),
        );
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [visible, origin, backendId, artifact.artifactId, artifact.kind, artifact.mimeType]);

  if (failed) {
    return <ArtifactChip artifact={artifact} onOpen={(art) => onOpen(art)} />;
  }

  const isSvg = artifact.kind === "svg";
  const imgMarker = isSvg
    ? { "data-inline-artifact-svg": "img" }
    : { "data-inline-artifact-image": "img" };

  return (
    <button
      ref={hostRef}
      type="button"
      data-artifact-ref={artifact.artifactId}
      data-artifact-kind={artifact.kind}
      data-user-attachment-thumbnail="true"
      aria-label={`View ${artifact.title} full screen`}
      onClick={() => onOpen(artifact, { fullscreen: true })}
      className="state-transition block h-28 w-28 shrink-0 cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-elevated)] hover:border-[var(--border-strong)]"
    >
      {blobUrl ? (
        <img
          src={blobUrl}
          alt={artifact.title}
          {...imgMarker}
          className="block h-full w-full object-cover"
        />
      ) : (
        <span
          role="status"
          aria-label="Loading image"
          data-inline-artifact-loading="true"
          className="block h-full w-full animate-pulse bg-[var(--surface-subtle)]"
        />
      )}
    </button>
  );
});

function UserMessageAttachments({
  refs,
  backendId,
  origin,
  onOpenArtifact,
}: {
  refs: ArtifactRef[];
  backendId: string;
  origin: string;
  onOpenArtifact?: OpenArtifactFn;
}) {
  if (refs.length === 0) return null;
  const mediaRefs = refs.filter((ref) => ref.kind === "image" || ref.kind === "svg");
  const fileRefs = refs.filter((ref) => ref.kind !== "image" && ref.kind !== "svg");
  const open: OpenArtifactFn = (art, options) => {
    const isMedia = art.kind === "image" || art.kind === "svg";
    onOpenArtifact?.(art, {
      ...options,
      gallery: options?.gallery ?? (isMedia && mediaRefs.length > 1 ? mediaRefs : undefined),
    });
  };

  return (
    <div data-testid="user-attachments" className="flex max-w-[85%] flex-col items-end gap-1.5">
      {mediaRefs.length > 0 ? (
        <div
          data-testid="user-attachment-thumbnails"
          className="flex flex-wrap justify-end gap-1.5"
        >
          {mediaRefs.map((ref) => (
            <UserAttachmentThumbnail
              key={ref.artifactId}
              backendId={backendId}
              origin={origin}
              artifact={ref}
              onOpen={open}
            />
          ))}
        </div>
      ) : null}
      {fileRefs.length > 0 ? (
        <div data-testid="user-attachment-files" className="flex flex-wrap justify-end gap-1.5">
          {fileRefs.map((ref) => (
            <ArtifactChip key={ref.artifactId} artifact={ref} onOpen={(art) => open(art)} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function MessageArtifacts({
  refs,
  backendId,
  origin,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  align,
}: {
  refs: ArtifactRef[];
  backendId: string;
  origin: string;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  align?: "end";
}) {
  if (refs.length === 0) return null;
  const mediaRefs = refs.filter((ref) => ref.kind === "image" || ref.kind === "svg");
  const open: OpenArtifactFn = (art, options) => {
    const isMedia = art.kind === "image" || art.kind === "svg";
    onOpenArtifact?.(art, {
      ...options,
      gallery: options?.gallery ?? (isMedia && mediaRefs.length > 1 ? mediaRefs : undefined),
    });
  };
  return (
    <div className={`mt-1 flex flex-col gap-2 ${align === "end" ? "items-end" : ""}`}>
      {refs
        .filter((ref) => ref.kind !== "draft")
        .map((ref) => (
          <Suspense key={ref.artifactId} fallback={null}>
            <InlineArtifactPreview
              backendId={backendId}
              origin={origin}
              artifact={ref}
              onOpen={open}
              cardActions={cardActions}
            />
          </Suspense>
        ))}
      {refs
        .filter((ref) => ref.kind === "draft")
        .map((ref) => (
          <Suspense key={ref.artifactId} fallback={null}>
            <DraftCard
              backendId={backendId}
              origin={origin}
              artifact={ref}
              onRevise={onReviseDraft}
            />
          </Suspense>
        ))}
    </div>
  );
}

function MessageOverflowTrigger({
  mode,
  align,
  text,
  onCopyPlain,
  onCopyMarkdown,
  onRemove,
  deleting = false,
  copied = false,
  triggerClassName = "",
  onOpenChange,
}: {
  mode: "assistant" | "compact";
  align: "start" | "end";
  text: string;
  onCopyPlain?: () => void;
  onCopyMarkdown?: () => void;
  onRemove?: () => void;
  deleting?: boolean;
  copied?: boolean;
  triggerClassName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const setMenuOpen = useCallback(
    (next: boolean) => {
      setOpen(next);
      onOpenChange?.(next);
    },
    [onOpenChange],
  );

  const handleClose = useCallback(() => setMenuOpen(false), [setMenuOpen]);
  const handleEscapeClose = useCallback(() => {
    setMenuOpen(false);
    triggerRef.current?.focus();
  }, [setMenuOpen]);

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        data-testid="message-overflow-button"
        data-menu-open={open ? "true" : undefined}
        aria-label="More message actions"
        aria-haspopup="menu"
        aria-expanded={open}
        title="More"
        onClick={() => {
          if (!open && triggerRef.current && typeof window !== "undefined") {
            const rect = triggerRef.current.getBoundingClientRect();
            setOpenUpward(window.innerHeight - rect.bottom < 180);
          }
          setMenuOpen(!open);
        }}
        className={`state-transition flex items-center justify-center hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${triggerClassName}`}
      >
        {copied ? <CheckIcon size={14} /> : <MoreHorizontalIcon size={14} />}
      </button>
      {open ? (
        <Suspense fallback={null}>
          <MessageOverflowPopover
            mode={mode}
            align={align}
            openUpward={openUpward}
            text={text}
            onCopyPlain={onCopyPlain}
            onCopyMarkdown={onCopyMarkdown}
            onRemove={onRemove}
            deleting={deleting}
            onClose={handleClose}
            onEscapeClose={handleEscapeClose}
            wrapRef={wrapRef}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

type FeedbackChange = (body: MessageFeedbackRequest) => Promise<void> | void;

function MessageFeedbackNote({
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

function MessageActions({
  text,
  timestamp,
  onQuote,
  onRemove,
  deleting = false,
  feedback,
  onFeedback,
}: {
  text: string;
  timestamp?: string;
  onQuote?: () => void;
  onRemove?: () => void;
  deleting?: boolean;
  /** Current rating; only meaningful when `onFeedback` is provided. */
  feedback?: MessageRow["feedback"];
  onFeedback?: FeedbackChange;
}) {
  const [editingNote, setEditingNote] = useState(false);
  const rating = feedback?.rating;
  const savedNote = feedback?.note;
  const { copied: copiedMarkdown, copy: copyMarkdown } = useCopyFeedback(text);
  const [copiedClean, setCopiedClean] = useState(false);
  const cleanTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasText = text.length > 0;
  const hasOverflow = hasText || onRemove !== undefined;

  useEffect(() => () => clearTimeout(cleanTimerRef.current), []);

  const handleCopyClean = useCallback(() => {
    void copyCleanMessageToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedClean(true);
      clearTimeout(cleanTimerRef.current);
      cleanTimerRef.current = setTimeout(() => setCopiedClean(false), COPIED_FEEDBACK_MS);
    });
  }, [text]);

  const time = formatMessageTime(timestamp);
  const fullTime = formatFullTimestamp(timestamp);
  const btnCls =
    "touch-target state-transition flex items-center justify-center rounded-xl hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]";

  if (!hasText && !hasOverflow && !time && !onFeedback) {
    return null;
  }

  const activeCls = "bg-[var(--surface-subtle)] text-[var(--text-primary)]";
  const handleRate = (next: "up" | "down") => {
    if (!onFeedback) return;
    if (rating === next) {
      setEditingNote(false);
      void onFeedback({ rating: null });
      return;
    }
    void onFeedback({ rating: next });
    setEditingNote(next === "down");
  };

  return (
    <>
      <div
        data-testid="message-actions"
        className="flex items-center gap-0.5 text-xs text-[var(--text-muted)]"
      >
        {hasText ? (
          <button
            type="button"
            data-testid="copy-message-button"
            aria-label="Copy message"
            title="Copy text"
            onClick={handleCopyClean}
            className={`${btnCls} -ml-2.5`}
          >
            {copiedClean ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
          </button>
        ) : null}
        {hasText && onQuote ? (
          <button
            type="button"
            data-testid="quote-message-button"
            aria-label="Quote message"
            title="Quote in reply"
            onMouseDown={(event) => event.preventDefault()}
            onClick={onQuote}
            className={btnCls}
          >
            <QuoteIcon size={14} />
          </button>
        ) : null}
        {onFeedback ? (
          <>
            <button
              type="button"
              data-testid="feedback-up-button"
              aria-label="Good message"
              title="Good message"
              aria-pressed={rating === "up"}
              onClick={() => handleRate("up")}
              className={`${btnCls} ${hasText ? "" : "-ml-2.5"} ${rating === "up" ? activeCls : ""}`}
            >
              <ThumbsUpIcon size={14} />
            </button>
            <button
              type="button"
              data-testid="feedback-down-button"
              aria-label="Bad message"
              title="Bad message"
              aria-pressed={rating === "down"}
              onClick={() => handleRate("down")}
              className={`${btnCls} ${rating === "down" ? activeCls : ""}`}
            >
              <ThumbsDownIcon size={14} />
            </button>
          </>
        ) : null}
        {hasOverflow ? (
          <MessageOverflowTrigger
            mode="assistant"
            align="start"
            text={text}
            onCopyMarkdown={copyMarkdown}
            onRemove={onRemove}
            deleting={deleting}
            copied={copiedMarkdown}
            triggerClassName={`touch-target rounded-xl ${hasText || onFeedback ? "" : "-ml-2.5"}`}
          />
        ) : null}
        {time ? (
          <time dateTime={timestamp} title={fullTime ?? undefined} className="ml-1">
            <span aria-hidden={fullTime ? "true" : undefined}>{time}</span>
            {fullTime ? <span className="sr-only">{fullTime}</span> : null}
          </time>
        ) : null}
      </div>
      {onFeedback && rating === "down" && editingNote ? (
        <MessageFeedbackNote
          initial={savedNote ?? ""}
          onClose={() => setEditingNote(false)}
          onSubmit={(note) => {
            setEditingNote(false);
            if (note.length > 0 || savedNote !== undefined) {
              void onFeedback(note.length > 0 ? { rating: "down", note } : { rating: "down" });
            }
          }}
        />
      ) : null}
      {onFeedback && rating === "down" && !editingNote && savedNote ? (
        <p
          data-testid="feedback-note"
          className="flex items-center gap-2 text-xs text-[var(--text-muted)]"
        >
          <span className="min-w-0 break-words">{savedNote}</span>
          <button
            type="button"
            data-testid="feedback-note-edit"
            onClick={() => setEditingNote(true)}
            className="state-transition shrink-0 hover:text-[var(--text-primary)]"
          >
            Edit
          </button>
        </p>
      ) : null}
    </>
  );
}

interface CompactMessageRowProps {
  row: MessageRow;
  variant: "handled" | "user" | "system";
  searchActive?: boolean;
  searchHighlighted?: boolean;
  canRemove: boolean;
  deleting: boolean;
  copiedPlain: boolean;
  onCopyPlain: () => void;
  onDelete: () => void;
  backendId?: string;
  origin?: string;
  onOpenArtifact?: OpenArtifactFn;
}

/**
 * Shared parameterized layout for compact message rows: handled slash commands,
 * user bubbles, and system rows.
 */
function CompactMessageRow({
  row,
  variant,
  searchActive,
  searchHighlighted,
  canRemove,
  deleting,
  copiedPlain,
  onCopyPlain,
  onDelete,
  backendId,
  origin,
  onOpenArtifact,
}: CompactMessageRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileActionsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (rowRef.current && !rowRef.current.contains(event.target as Node)) {
        setMobileActionsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMobileActionsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [mobileActionsOpen]);

  const handleToggleMobileActions = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!shouldToggleTapActions(event)) return;
    setMobileActionsOpen((open) => !open);
  }, []);

  const handleRemove = useCallback(() => {
    setMobileActionsOpen(false);
    onDelete();
  }, [onDelete]);

  const isUserBubble = variant === "user";
  const isCanceled = isUserBubble && row.queueStatus === "canceled";
  const seqEnd = Number.isFinite(row.endSeq) ? row.endSeq : undefined;
  const fullTimestamp = formatFullTimestamp(row.timestamp);
  const shortTimestamp = formatMessageTime(row.timestamp);
  const hasCompactOverflow = row.text.length > 0 || canRemove;
  const dispositionLabel = isUserBubble
    ? isCanceled
      ? "canceled"
      : row.disposition === "steered" || row.disposition === "queued"
        ? row.disposition
        : null
    : null;

  const bodyClassName = isUserBubble
    ? `max-w-[85%] whitespace-pre-wrap break-words rounded-[1.25rem] rounded-br-[0.375rem] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-base leading-[var(--leading-prose)] ${
        isCanceled
          ? "text-[var(--text-muted)] line-through opacity-75"
          : "text-[var(--text-primary)]"
      }`
    : variant === "handled"
      ? "min-w-0 flex-1 whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-subtle)] px-3 py-1 font-mono text-xs text-[var(--text-muted)]"
      : "min-w-0 flex-1 break-words rounded-xl bg-[var(--surface-elevated)] px-3 py-1.5 text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]";

  return (
    <div
      ref={rowRef}
      data-row-kind="message"
      data-role={variant === "system" ? "system" : "user"}
      data-disposition={
        variant === "handled" ? "handled" : isUserBubble ? row.disposition : undefined
      }
      data-queue-status={isUserBubble ? row.queueStatus : undefined}
      data-compact-system={isUserBubble ? undefined : "true"}
      data-row-key={row.key}
      data-message-id={row.messageId}
      data-seq-end={seqEnd}
      data-search-match={searchActive ? "active" : undefined}
      data-search-highlighted={searchHighlighted ? "true" : undefined}
      className={
        isUserBubble
          ? "thread-row group/msg flex flex-col items-end gap-1"
          : "thread-row group/msg flex flex-col gap-1"
      }
    >
      {isUserBubble && row.channel ? (
        <span data-testid="message-origin-label" className="text-xs text-[var(--text-muted)]">
          {formatChannelLabel(row.channel)}
        </span>
      ) : null}
      <div
        className={
          isUserBubble
            ? "flex w-full flex-row-reverse items-center justify-start gap-1"
            : "flex items-start gap-1.5"
        }
      >
        {isUserBubble && row.text.length === 0 && backendId && origin ? (
          /* biome-ignore lint/a11y/noStaticElementInteractions: mobile tap-to-reveal action bar around attachment-only user rows */
          /* biome-ignore lint/a11y/useKeyWithClickEvents: desktop keyboard users use the focus-within overflow trigger */
          <div
            title={fullTimestamp ?? undefined}
            onClick={handleToggleMobileActions}
            className="flex flex-1 justify-end"
          >
            <UserMessageAttachments
              refs={row.artifactRefs}
              backendId={backendId}
              origin={origin}
              onOpenArtifact={onOpenArtifact}
            />
          </div>
        ) : (
          /* biome-ignore lint/a11y/noStaticElementInteractions: mobile tap-to-reveal action bar while preserving text selection */
          /* biome-ignore lint/a11y/useKeyWithClickEvents: desktop keyboard users use the focus-within overflow trigger */
          <div
            title={fullTimestamp ?? undefined}
            onClick={handleToggleMobileActions}
            className={bodyClassName}
          >
            {variant === "system" ? (
              <div className="flex flex-wrap items-center gap-2">
                {row.text.length > 0 ? (
                  <MarkdownContent
                    text={row.text}
                    className="text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]"
                  />
                ) : null}
                {row.artifactRefs.map((ref) => (
                  <button
                    key={ref.artifactId}
                    type="button"
                    data-testid="system-artifact-link"
                    data-artifact-id={ref.artifactId}
                    onClick={() => onOpenArtifact?.(ref)}
                    className="touch-target state-transition inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-subtle)]"
                  >
                    <span className="truncate">{ref.title || "Call transcript"}</span>
                  </button>
                ))}
              </div>
            ) : isUserBubble ? (
              renderUserMessageText(row.text)
            ) : (
              row.text
            )}
          </div>
        )}
        {hasCompactOverflow ? (
          <div className="hidden shrink-0 md:flex">
            <MessageOverflowTrigger
              mode="compact"
              align="end"
              text={row.text}
              onCopyPlain={onCopyPlain}
              onRemove={canRemove ? handleRemove : undefined}
              deleting={deleting}
              copied={copiedPlain}
              onOpenChange={setDesktopMenuOpen}
              triggerClassName={`${
                isUserBubble ? "h-8 w-8 rounded-xl" : "h-7 w-7 rounded-lg"
              } text-[var(--text-muted)] transition-opacity ${
                desktopMenuOpen
                  ? "opacity-100"
                  : "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100"
              }`}
            />
          </div>
        ) : null}
      </div>
      {isUserBubble ? (
        <>
          {row.timestamp && fullTimestamp ? (
            <time dateTime={row.timestamp} title={fullTimestamp} className="sr-only">
              {fullTimestamp}
            </time>
          ) : null}
          {row.text.length > 0 && backendId && origin ? (
            <UserMessageAttachments
              refs={row.artifactRefs}
              backendId={backendId}
              origin={origin}
              onOpenArtifact={onOpenArtifact}
            />
          ) : null}
          {dispositionLabel ? (
            <span data-testid="message-disposition" className="text-xs text-[var(--text-muted)]">
              {dispositionLabel}
            </span>
          ) : null}
        </>
      ) : null}
      {mobileActionsOpen && (row.text.length > 0 || canRemove || shortTimestamp) ? (
        <Suspense fallback={null}>
          <CompactMobileActionBar
            testId={isUserBubble ? "user-message-actions" : "system-message-actions"}
            align={isUserBubble ? "end" : "start"}
            timestamp={row.timestamp}
            shortTime={shortTimestamp}
            fullTime={fullTimestamp}
            hasText={row.text.length > 0}
            copied={copiedPlain}
            onCopy={onCopyPlain}
            onRemove={canRemove ? handleRemove : undefined}
            deleting={deleting}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

export const MessageRowView = memo(function MessageRowView({
  row,
  backendId,
  origin,
  searchActive,
  searchHighlighted,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  onQuote,
  onDeleteMessage,
  onFeedbackMessage,
}: {
  row: MessageRow;
  backendId: string;
  origin: string;
  searchActive?: boolean;
  searchHighlighted?: boolean;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onFeedbackMessage?: (messageId: string, body: MessageFeedbackRequest) => Promise<void> | void;
}) {
  const articleRef = useRef<HTMLElement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { copied: copiedPlain, copy: copyPlain } = useCopyFeedback(row.text);

  const handleDelete = useCallback(() => {
    if (!onDeleteMessage || deleting) return;
    setDeleting(true);
    void Promise.resolve(onDeleteMessage(row.messageId)).finally(() => {
      setDeleting(false);
    });
  }, [deleting, onDeleteMessage, row.messageId]);

  if (row.role === "user" || row.role === "system") {
    const variant =
      row.role === "system" ? "system" : row.disposition === "handled" ? "handled" : "user";
    const isActivelyQueued =
      variant === "user" &&
      row.disposition === "queued" &&
      row.queueStatus !== "started" &&
      row.queueStatus !== "canceled";

    return (
      <CompactMessageRow
        row={row}
        variant={variant}
        searchActive={searchActive}
        searchHighlighted={searchHighlighted}
        canRemove={onDeleteMessage !== undefined && !isActivelyQueued}
        deleting={deleting}
        copiedPlain={copiedPlain}
        onCopyPlain={copyPlain}
        onDelete={handleDelete}
        backendId={variant === "user" ? backendId : undefined}
        origin={variant === "user" ? origin : undefined}
        onOpenArtifact={variant === "user" || variant === "system" ? onOpenArtifact : undefined}
      />
    );
  }

  const canRate =
    onFeedbackMessage !== undefined &&
    !row.live &&
    (row.origin === "proactive" || row.origin === "schedule");
  const seqEnd = Number.isFinite(row.endSeq) ? row.endSeq : undefined;
  const searchMatchAttr = searchActive ? "active" : undefined;
  const searchHighlightAttr = searchHighlighted ? "true" : undefined;
  const originLabel = formatOriginLabel(row);

  const handleQuoteMessage = onQuote
    ? () => {
        const sel = typeof window !== "undefined" ? window.getSelection() : null;
        if (sel && !sel.isCollapsed && articleRef.current) {
          const selected = sel.toString().trim();
          if (
            selected.length > 0 &&
            sel.anchorNode &&
            sel.focusNode &&
            articleRef.current.contains(sel.anchorNode) &&
            articleRef.current.contains(sel.focusNode)
          ) {
            sel.removeAllRanges();
            onQuote(selected);
            return;
          }
        }
        onQuote(row.text);
      }
    : undefined;

  return (
    <article
      ref={articleRef}
      data-row-kind="message"
      data-role="assistant"
      data-row-key={row.key}
      data-message-id={row.messageId}
      data-seq-end={seqEnd}
      data-live={row.live ? "true" : undefined}
      data-search-match={searchMatchAttr}
      data-search-highlighted={searchHighlightAttr}
      className={row.live ? "flex flex-col gap-1" : "thread-row flex flex-col gap-1"}
    >
      {originLabel ? (
        <span data-origin-label="true" className="text-xs font-medium text-[var(--text-muted)]">
          {originLabel}
        </span>
      ) : null}
      {row.text.length > 0 ? (
        <div data-assistant-prose="true">
          <MarkdownContent
            text={row.text}
            className="text-base leading-[var(--leading-prose)] text-[var(--text-primary)]"
          />
        </div>
      ) : null}
      <MessageArtifacts
        refs={row.artifactRefs}
        backendId={backendId}
        origin={origin}
        onOpenArtifact={onOpenArtifact}
        onReviseDraft={onReviseDraft}
        cardActions={cardActions}
      />
      {!row.live && (row.text.length > 0 || row.artifactRefs.length > 0) ? (
        <MessageActions
          text={row.text}
          timestamp={row.timestamp}
          onQuote={row.text.length > 0 ? handleQuoteMessage : undefined}
          onRemove={onDeleteMessage ? handleDelete : undefined}
          deleting={deleting}
          feedback={canRate ? row.feedback : undefined}
          onFeedback={canRate ? (body) => onFeedbackMessage?.(row.messageId, body) : undefined}
        />
      ) : null}
    </article>
  );
});
