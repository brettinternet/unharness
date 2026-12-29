import type { MessageFeedbackRequest, MessageResolutionRequest } from "@unharness/protocol";
import {
  lazy,
  memo,
  type MouseEvent as ReactMouseEvent,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { MessageJumpTarget } from "../lib/markdown";
import { buildAbsoluteAppUrl } from "../lib/router";
import {
  copyCleanMessageToClipboard,
  formatFullTimestamp,
  formatMessageTime,
} from "../lib/thread-ergonomics";
import type { ArtifactRef, MessageRow, RunTelemetry } from "../lib/timeline";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import type { MessageSpeechCommand, MessageSpeechPhase } from "../lib/voice-tts";
import type { CardActionHandlers } from "./CardArtifactView";
import { CheckIcon, CopyIcon, MoreHorizontalIcon, VolumeIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";
import { MarkdownContent, UserMessageContent } from "./MarkdownContent";

const DraftCard = lazy(() => import("./DraftCard").then((m) => ({ default: m.DraftCard })));
const InlineArtifactPreview = lazy(() =>
  import("./InlineArtifactPreview").then((m) => ({ default: m.InlineArtifactPreview })),
);
const UserMessageAttachments = lazy(() =>
  import("./InlineArtifactPreview").then((m) => ({ default: m.UserMessageAttachments })),
);
const MessageOverflowPopover = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.MessageOverflowPopover })),
);
const CompactMobileActionBar = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.CompactMobileActionBar })),
);
const MessageFeedbackNote = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.MessageFeedbackNote })),
);

const COPIED_FEEDBACK_MS = 1600;

function formatChannelLabel(channel: string): string {
  return channel === "live_voice" ? "Live Voice" : channel;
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

function MessageArtifacts({
  refs,
  backendId,
  origin,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  resolution,
  onResolve,
  align,
}: {
  refs: ArtifactRef[];
  backendId: string;
  origin: string;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  resolution?: MessageRow["resolution"];
  onResolve?: (request: MessageResolutionRequest) => Promise<void> | void;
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
              resolution={resolution}
              onResolve={onResolve}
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
  onQuote,
  onCopyPlain,
  onCopyMarkdown,
  onCopyLink,
  onInspectRun,
  feedbackRating,
  onRate,
  onRemove,
  deleting = false,
  copied = false,
  triggerClassName = "",
  onOpenChange,
}: {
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
  copied?: boolean;
  triggerClassName?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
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
        onClick={() => setMenuOpen(!open)}
        className={`state-transition flex items-center justify-center hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${triggerClassName}`}
      >
        {copied ? <CheckIcon size={14} /> : <MoreHorizontalIcon size={14} />}
      </button>
      {open ? (
        <Suspense fallback={null}>
          <MessageOverflowPopover
            mode={mode}
            align={align}
            text={text}
            onQuote={onQuote}
            onCopyPlain={onCopyPlain}
            onCopyMarkdown={onCopyMarkdown}
            onCopyLink={onCopyLink}
            onInspectRun={onInspectRun}
            feedbackRating={feedbackRating}
            onRate={onRate}
            onRemove={onRemove}
            deleting={deleting}
            onClose={handleClose}
            onEscapeClose={handleEscapeClose}
            wrapRef={wrapRef}
            triggerRef={triggerRef}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

type FeedbackChange = (body: MessageFeedbackRequest) => Promise<void> | void;

function formatRunTelemetryLabel(telemetry: RunTelemetry, includeCache = false): string {
  const parts: string[] = [];
  const u = telemetry.usage;
  if (u?.duration_ms !== undefined && Number.isFinite(u.duration_ms)) {
    const ms = u.duration_ms;
    parts.push(
      ms < 1000
        ? `${Math.round(ms)}ms`
        : ms < 60_000
          ? `${(ms / 1000).toFixed(1)}s`
          : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`,
    );
  }
  let cacheLabel: string | null = null;
  if (u?.cache_read_tokens !== undefined) {
    const denom = (u.input_tokens ?? 0) + u.cache_read_tokens;
    if (denom > 0) {
      cacheLabel = `${Math.round((u.cache_read_tokens / denom) * 100)}% cache`;
      if (includeCache) {
        parts.push(cacheLabel);
      }
    }
  }
  if (u?.cost_usd !== undefined && Number.isFinite(u.cost_usd)) {
    const c = u.cost_usd;
    parts.push(
      c === 0
        ? "$0"
        : c >= 1
          ? `$${c.toFixed(2)}`
          : c >= 0.01
            ? `$${c.toFixed(3).replace(/0$/, "")}`
            : `$${c.toFixed(4).replace(/0+$/, "")}`,
    );
  }
  const n = telemetry.diffArtifacts.length;
  if (n > 0) {
    parts.push(`${n} ${n === 1 ? "diff" : "diffs"}`);
  }
  if (parts.length === 0) {
    if (cacheLabel) {
      parts.push(cacheLabel);
    } else {
      const tok = (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0);
      parts.push(tok > 0 ? `${tok} tok` : "Inspect");
    }
  }
  return parts.join(" · ");
}

const loadSpeechActiveControls = () => import("./SpeechActiveControls");
const SpeechActiveControls = lazy(() =>
  loadSpeechActiveControls().then((m) => ({ default: m.SpeechActiveControls })),
);

/** Idle: one speaker button. Active: the lazily loaded pause/speed/stop pill. */
function SpeechControls({
  phase,
  rate,
  buttonClassName,
  onCommand,
}: {
  phase: MessageSpeechPhase;
  rate: number;
  buttonClassName: string;
  onCommand: (command: MessageSpeechCommand) => void;
}) {
  const speakerButton = (
    <button
      type="button"
      data-testid="message-speech-button"
      data-speech-state={phase}
      aria-label="Read aloud"
      aria-busy={phase === "idle" ? undefined : "true"}
      title="Read aloud"
      onClick={() => {
        void loadSpeechActiveControls();
        onCommand("toggle");
      }}
      className={buttonClassName}
    >
      <VolumeIcon size={14} className={phase === "idle" ? undefined : "animate-pulse"} />
    </button>
  );
  if (phase === "idle") return speakerButton;
  return (
    <Suspense fallback={speakerButton}>
      <SpeechActiveControls
        phase={phase}
        rate={rate}
        buttonClassName={buttonClassName}
        onCommand={onCommand}
      />
    </Suspense>
  );
}

function MessageActions({
  text,
  timestamp,
  messageHref,
  copiedLink = false,
  onCopyLink,
  onQuote,
  onRemove,
  deleting = false,
  feedback,
  onFeedback,
  speechPhase = "idle",
  speechRate = 1,
  onSpeech,
  runTelemetry,
  showRunTelemetry = true,
  onInspectRun,
}: {
  text: string;
  timestamp?: string;
  messageHref?: string;
  copiedLink?: boolean;
  onCopyLink?: () => void;
  onQuote?: () => void;
  onRemove?: () => void;
  deleting?: boolean;
  /** Current rating; only meaningful when `onFeedback` is provided. */
  feedback?: MessageRow["feedback"];
  onFeedback?: FeedbackChange;
  speechPhase?: MessageSpeechPhase;
  speechRate?: number;
  onSpeech?: (command: MessageSpeechCommand) => void;
  runTelemetry?: RunTelemetry;
  showRunTelemetry?: boolean;
  onInspectRun?: (run: RunTelemetry) => void;
}) {
  const [editingNote, setEditingNote] = useState(false);
  const rating = feedback?.rating;
  const savedNote = feedback?.note;
  const { copied: copiedMarkdown, copy: copyMarkdown } = useCopyFeedback(text);
  const [copiedClean, setCopiedClean] = useState(false);
  const cleanTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasText = text.length > 0;
  const canInspectRun = runTelemetry !== undefined && onInspectRun !== undefined;
  const hasOverflow =
    hasText ||
    onCopyLink !== undefined ||
    onRemove !== undefined ||
    canInspectRun ||
    onFeedback !== undefined;

  useEffect(() => () => clearTimeout(cleanTimerRef.current), []);

  const handleCopyClean = useCallback(() => {
    void copyCleanMessageToClipboard(text).then((ok) => {
      if (!ok) return;
      setCopiedClean(true);
      clearTimeout(cleanTimerRef.current);
      cleanTimerRef.current = setTimeout(() => setCopiedClean(false), COPIED_FEEDBACK_MS);
    });
  }, [text]);

  const handleTimestampLinkClick = useCallback(
    (event: ReactMouseEvent<HTMLAnchorElement>) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        return;
      }
      event.preventDefault();
      onCopyLink?.();
    },
    [onCopyLink],
  );

  const time = formatMessageTime(timestamp);
  const fullTime = formatFullTimestamp(timestamp);
  const linkTitle = copiedLink ? "Link copied" : fullTime ? `${fullTime} · Copy link` : "Copy link";
  const btnCls =
    "touch-target state-transition flex items-center justify-center rounded-xl hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]";

  const showInlineTelemetry = showRunTelemetry && canInspectRun;
  const showSpeech = hasText && onSpeech !== undefined;

  if (!hasText && !hasOverflow && !time && !onFeedback && !showInlineTelemetry) {
    return null;
  }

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

  const inlineTelemetryLabel = showInlineTelemetry
    ? formatRunTelemetryLabel(runTelemetry, false)
    : null;
  const fullTelemetryLabel = showInlineTelemetry
    ? formatRunTelemetryLabel(runTelemetry, true)
    : null;

  return (
    <>
      <div
        data-testid="message-actions"
        className="flex flex-wrap items-center gap-0.5 text-xs text-[var(--text-muted)]"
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
        {showSpeech ? (
          <SpeechControls
            phase={speechPhase}
            rate={speechRate}
            buttonClassName={btnCls}
            onCommand={onSpeech}
          />
        ) : null}
        {hasOverflow ? (
          <MessageOverflowTrigger
            mode="assistant"
            align="start"
            text={text}
            onQuote={hasText ? onQuote : undefined}
            onCopyMarkdown={copyMarkdown}
            onCopyLink={onCopyLink}
            onInspectRun={canInspectRun ? () => onInspectRun(runTelemetry) : undefined}
            feedbackRating={rating}
            onRate={onFeedback ? handleRate : undefined}
            onRemove={onRemove}
            deleting={deleting}
            copied={copiedMarkdown || (!time && copiedLink)}
            triggerClassName={`touch-target rounded-xl ${hasText ? "" : "-ml-2.5"}`}
          />
        ) : null}
        {time ? (
          messageHref ? (
            <a
              href={messageHref}
              data-testid="message-link"
              data-copied={copiedLink ? "true" : undefined}
              aria-label={linkTitle}
              title={linkTitle}
              onClick={handleTimestampLinkClick}
              className="state-transition ml-0.5 inline-flex min-h-7 items-center gap-1 rounded-lg px-1.5 tabular-nums text-[var(--text-muted)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              <time dateTime={timestamp} title={fullTime ?? undefined}>
                <span aria-hidden={fullTime ? "true" : undefined}>{time}</span>
                {fullTime ? <span className="sr-only">{fullTime}</span> : null}
              </time>
              {copiedLink ? <CheckIcon size={12} className="text-[var(--accent)]" /> : null}
            </a>
          ) : (
            <time dateTime={timestamp} title={fullTime ?? undefined} className="ml-1 tabular-nums">
              <span aria-hidden={fullTime ? "true" : undefined}>{time}</span>
              {fullTime ? <span className="sr-only">{fullTime}</span> : null}
            </time>
          )
        ) : null}
        {showInlineTelemetry && inlineTelemetryLabel && fullTelemetryLabel ? (
          <>
            {time ? (
              <span aria-hidden="true" className="ml-1 opacity-55">
                ·
              </span>
            ) : null}
            <button
              type="button"
              data-testid="run-telemetry-trigger"
              data-run-id={runTelemetry.runId}
              title={fullTelemetryLabel}
              aria-label={`Inspect run: ${fullTelemetryLabel}`}
              onClick={() => onInspectRun(runTelemetry)}
              className={`state-transition inline-flex min-h-7 items-center rounded-lg px-1.5 text-xs tabular-nums text-[var(--text-muted)]/85 hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${
                time ? "ml-0.5" : "ml-1"
              }`}
            >
              {inlineTelemetryLabel}
            </button>
          </>
        ) : null}
      </div>
      {onFeedback && rating === "down" && editingNote ? (
        <Suspense fallback={null}>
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
        </Suspense>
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
  messageHref?: string;
  searchActive?: boolean;
  searchHighlighted?: boolean;
  canRemove: boolean;
  deleting: boolean;
  copiedPlain: boolean;
  copiedLink: boolean;
  onCopyPlain: () => void;
  onCopyLink?: () => void;
  onDelete: () => void;
  backendId?: string;
  origin?: string;
  onOpenArtifact?: OpenArtifactFn;
  onJumpToMessage?: (target: MessageJumpTarget) => void;
}

/**
 * Shared parameterized layout for compact message rows: handled slash commands,
 * user bubbles, and system rows.
 */
function CompactMessageRow({
  row,
  variant,
  messageHref,
  searchActive,
  searchHighlighted,
  canRemove,
  deleting,
  copiedPlain,
  copiedLink,
  onCopyPlain,
  onCopyLink,
  onDelete,
  backendId,
  origin,
  onOpenArtifact,
  onJumpToMessage,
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
        event.preventDefault();
        event.stopPropagation();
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
  const hasCompactOverflow = row.text.length > 0 || canRemove || onCopyLink !== undefined;
  const dispositionLabel = isUserBubble
    ? isCanceled
      ? "canceled"
      : row.disposition === "steered" || row.disposition === "queued"
        ? row.disposition
        : null
    : null;

  const bodyClassName = isUserBubble
    ? `min-w-0 max-w-[85%] whitespace-pre-wrap break-words rounded-[1.25rem] rounded-br-[0.375rem] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-base leading-[var(--leading-prose)] ${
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
            {row.artifactRefs.length > 0 ? (
              <Suspense fallback={null}>
                <UserMessageAttachments
                  refs={row.artifactRefs}
                  backendId={backendId}
                  origin={origin}
                  onOpenArtifact={onOpenArtifact}
                />
              </Suspense>
            ) : null}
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
                    onJumpToMessage={onJumpToMessage}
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
              <UserMessageContent text={row.text} />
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
              onCopyLink={onCopyLink}
              onRemove={canRemove ? handleRemove : undefined}
              deleting={deleting}
              copied={copiedPlain || copiedLink}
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
          {row.text.length > 0 && row.artifactRefs.length > 0 && backendId && origin ? (
            <Suspense fallback={null}>
              <UserMessageAttachments
                refs={row.artifactRefs}
                backendId={backendId}
                origin={origin}
                onOpenArtifact={onOpenArtifact}
              />
            </Suspense>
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
            messageHref={messageHref}
            copiedLink={copiedLink}
            onCopyLink={onCopyLink}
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
  messageHref,
  searchActive,
  searchHighlighted,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  onQuote,
  onDeleteMessage,
  onFeedbackMessage,
  onResolveMessage,
  speechPhase = "idle",
  speechRate = 1,
  onSpeechCommand,
  showRunTelemetry = true,
  onInspectRun,
  onJumpToMessage,
}: {
  row: MessageRow;
  backendId: string;
  origin: string;
  messageHref?: string;
  searchActive?: boolean;
  searchHighlighted?: boolean;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onFeedbackMessage?: (messageId: string, body: MessageFeedbackRequest) => Promise<void> | void;
  onResolveMessage?: (messageId: string, body: MessageResolutionRequest) => Promise<void> | void;
  speechPhase?: MessageSpeechPhase;
  speechRate?: number;
  onSpeechCommand?: (messageId: string, command: MessageSpeechCommand) => void;
  showRunTelemetry?: boolean;
  onInspectRun?: (run: RunTelemetry) => void;
  onJumpToMessage?: (target: MessageJumpTarget) => void;
}) {
  const articleRef = useRef<HTMLElement | null>(null);
  const [deleting, setDeleting] = useState(false);
  const { copied: copiedPlain, copy: copyPlain } = useCopyFeedback(row.text);
  const { copied: copiedLink, copy: copyLink } = useCopyFeedback(
    messageHref ? buildAbsoluteAppUrl(messageHref) : "",
  );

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
        messageHref={messageHref}
        searchActive={searchActive}
        searchHighlighted={searchHighlighted}
        canRemove={onDeleteMessage !== undefined && !isActivelyQueued}
        deleting={deleting}
        copiedPlain={copiedPlain}
        copiedLink={copiedLink}
        onCopyPlain={copyPlain}
        onCopyLink={messageHref ? copyLink : undefined}
        onDelete={handleDelete}
        backendId={variant === "user" ? backendId : undefined}
        origin={variant === "user" ? origin : undefined}
        onOpenArtifact={variant === "user" || variant === "system" ? onOpenArtifact : undefined}
        onJumpToMessage={variant === "system" ? onJumpToMessage : undefined}
      />
    );
  }

  const canRate =
    onFeedbackMessage !== undefined &&
    !row.live &&
    (row.origin === "proactive" || row.origin === "schedule");
  const canResolve =
    onResolveMessage !== undefined &&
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
            onJumpToMessage={onJumpToMessage}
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
        resolution={row.resolution}
        onResolve={canResolve ? (body) => onResolveMessage?.(row.messageId, body) : undefined}
      />
      {!row.live && (row.text.length > 0 || row.artifactRefs.length > 0 || row.runTelemetry) ? (
        <MessageActions
          text={row.text}
          timestamp={row.timestamp}
          messageHref={messageHref}
          copiedLink={copiedLink}
          onCopyLink={messageHref ? copyLink : undefined}
          onQuote={row.text.length > 0 ? handleQuoteMessage : undefined}
          onRemove={onDeleteMessage ? handleDelete : undefined}
          deleting={deleting}
          feedback={canRate ? row.feedback : undefined}
          onFeedback={canRate ? (body) => onFeedbackMessage?.(row.messageId, body) : undefined}
          speechPhase={speechPhase}
          speechRate={speechRate}
          onSpeech={
            onSpeechCommand && row.text.length > 0
              ? (command) => onSpeechCommand(row.messageId, command)
              : undefined
          }
          runTelemetry={row.runTelemetry}
          showRunTelemetry={showRunTelemetry}
          onInspectRun={onInspectRun}
        />
      ) : null}
    </article>
  );
});
