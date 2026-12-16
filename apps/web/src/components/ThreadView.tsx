import type { ApprovalRequest, QuestionRequest, SessionSummary } from "@unharness/protocol";
import {
  Fragment,
  lazy,
  memo,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { advanceSessionReadCursor } from "../lib/api";
import { buildDraftRevisePrompt } from "../lib/artifact-helpers";
import { editFailedOptimisticMessage, retryFailedOptimisticMessage } from "../lib/outbox";
import { savePersistedDraft } from "../lib/storage";
import {
  copyCleanMessageToClipboard,
  formatDayDividerLabel,
  formatElapsedSeconds,
  formatFullTimestamp,
  formatMessageTime,
  getLocalDayKey,
  getWaitingRunStartedAt,
} from "../lib/thread-ergonomics";
import {
  type ActivityRow,
  type ArtifactRef,
  buildLiveTail,
  buildSettledTimeline,
  getRowTimestamp,
  type MarkerRow,
  type MessageRow,
  type SettledTimelineResult,
  type TimelineRow,
} from "../lib/timeline";
import { useCopyFeedback } from "../lib/useCopyFeedback";
import type { OptimisticMessage, ThreadState } from "../state/reducer";
import { useAppStore } from "../state/store";
import type { CardActionHandlers } from "./CardArtifactView";
import { CheckIcon, CopyIcon, MoreHorizontalIcon, QuoteIcon } from "./Icons";
import { InlineArtifactPreview, type OpenArtifactFn } from "./InlineArtifactPreview";
import { MarkdownContent } from "./MarkdownContent";

const ActivityLine = lazy(() =>
  import("./ActivityLine").then((m) => ({ default: m.ActivityLine })),
);
const ApprovalCard = lazy(() =>
  import("./ApprovalCard").then((m) => ({ default: m.ApprovalCard })),
);
const CollapsedApprovalRow = lazy(() =>
  import("./CollapsedApprovalRow").then((m) => ({ default: m.CollapsedApprovalRow })),
);
const DraftCard = lazy(() => import("./DraftCard").then((m) => ({ default: m.DraftCard })));
const QuestionCard = lazy(() =>
  import("./QuestionCard").then((m) => ({ default: m.QuestionCard })),
);
const CollapsedQuestionRow = lazy(() =>
  import("./QuestionCard").then((m) => ({ default: m.CollapsedQuestionRow })),
);
const MessageOverflowPopover = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.MessageOverflowPopover })),
);
const CompactMobileActionBar = lazy(() =>
  import("./MessageOverflowMenu").then((m) => ({ default: m.CompactMobileActionBar })),
);

export const SCRIPT_START_MARK = "unharness:script-start";
export const FIRST_THREAD_PAINT_MARK = "unharness:first-thread-paint";
export const COLD_START_MEASURE = "unharness:cold-start-to-first-paint";

/** Maximum settled timeline rows kept in the DOM at once (`docs/architecture.md` §4). */
export const MAX_RENDERED_ROWS = 80;
const WINDOW_STEP = 30;
const HISTORY_PAGE_LIMIT = 100;
const TOP_PAGING_THRESHOLD_PX = 240;
const BOTTOM_PAGING_THRESHOLD_PX = 240;
const PIN_THRESHOLD_PX = 40;
const READ_CURSOR_DEBOUNCE_MS = 120;
const SEARCH_HIGHLIGHT_MS = 1800;

function isDocumentFocused(doc: Document): boolean {
  if (doc.visibilityState === "hidden") return false;
  return typeof doc.hasFocus === "function" ? doc.hasFocus() : true;
}

let coldStartMeasured = false;

export interface ThreadSearchTarget {
  rowKey: string;
  seq: number;
}

export interface ThreadViewProps {
  backendId: string;
  origin: string;
  sessionId: string;
  session: SessionSummary | undefined;
  thread: ThreadState | undefined;
  settledResult?: SettledTimelineResult;
  searchQuery?: string;
  searchTarget?: ThreadSearchTarget | null;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
  canApprove?: boolean;
  canSend?: boolean;
  replyTargetQuestionId?: string | null;
  clearedThroughSeq?: number;
  scrollContainerRef: RefObject<HTMLElement | null>;
  /** Monotonically incremented whenever the user sends a message to this session; forces pin-to-bottom. */
  scrollToBottomSeq?: number;
  onRevealCleared?: () => void;
  onOpenArtifact?: OpenArtifactFn;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onBindQuestionToComposer?: (question: QuestionRequest) => void;
  /** Reports the jump-to-latest action while it applies, null otherwise (Shell renders the floating button). */
  onJumpToLatestChange?: (jump: (() => void) | null) => void;
  onUnauthorized?: () => void;
}

interface ScrollAnchor {
  rowKey: string;
  topOffset: number;
}

function formatOriginLabel(row: MessageRow): string | null {
  if (row.origin === "schedule") {
    return row.channel ? `Scheduled · ${row.channel}` : "Scheduled";
  }
  if (row.origin === "proactive") {
    return row.channel ? `Proactive · ${row.channel}` : "Proactive";
  }
  if (row.channel) {
    return row.channel;
  }
  return null;
}

const MarkerRowView = memo(function MarkerRowView({ row }: { row: MarkerRow }) {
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

function focusComposerAtEnd(): void {
  const input = document.getElementById("composer-input");
  if (input instanceof HTMLTextAreaElement) {
    input.focus();
    requestAnimationFrame(() => {
      const len = input.value.length;
      input.setSelectionRange(len, len);
    });
  }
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
          <InlineArtifactPreview
            key={ref.artifactId}
            backendId={backendId}
            origin={origin}
            artifact={ref}
            onOpen={open}
            cardActions={cardActions}
          />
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

const MessageRowView = memo(function MessageRowView({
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
}) {
  const articleRef = useRef<HTMLElement | null>(null);
  const compactRowRef = useRef<HTMLDivElement | null>(null);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const { copied: copiedPlain, copy: copyPlain } = useCopyFeedback(row.text);
  const seqEnd = Number.isFinite(row.endSeq) ? row.endSeq : undefined;
  const searchMatchAttr = searchActive ? "active" : undefined;
  const searchHighlightAttr = searchHighlighted ? "true" : undefined;
  const fullTimestamp = formatFullTimestamp(row.timestamp);
  const shortTimestamp = formatMessageTime(row.timestamp);

  useEffect(() => {
    if (!mobileActionsOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (compactRowRef.current && !compactRowRef.current.contains(event.target as Node)) {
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

  const handleDelete = useCallback(() => {
    if (!onDeleteMessage || deleting) return;
    setDeleting(true);
    setMobileActionsOpen(false);
    void Promise.resolve(onDeleteMessage(row.messageId)).finally(() => {
      setDeleting(false);
    });
  }, [deleting, onDeleteMessage, row.messageId]);

  const handleToggleMobileActions = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!shouldToggleTapActions(event)) return;
    setMobileActionsOpen((open) => !open);
  }, []);

  // A handled slash command renders as a compact system row, not a conversation bubble (`docs/design.md` §5).
  if (row.role === "user" && row.disposition === "handled") {
    const canRemove = onDeleteMessage !== undefined;
    const hasCompactOverflow = row.text.length > 0 || canRemove;

    return (
      <div
        ref={compactRowRef}
        data-row-kind="message"
        data-role="user"
        data-disposition="handled"
        data-compact-system="true"
        data-row-key={row.key}
        data-message-id={row.messageId}
        data-seq-end={seqEnd}
        data-search-match={searchMatchAttr}
        data-search-highlighted={searchHighlightAttr}
        className="thread-row group/msg flex flex-col gap-1"
      >
        <div className="flex items-start gap-1.5">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: mobile tap-to-reveal action bar while preserving text selection */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: desktop keyboard users use the focus-within overflow trigger */}
          <div
            title={fullTimestamp ?? undefined}
            onClick={handleToggleMobileActions}
            className="min-w-0 flex-1 whitespace-pre-wrap break-words rounded-xl bg-[var(--surface-subtle)] px-3 py-1 font-mono text-xs text-[var(--text-muted)]"
          >
            {row.text}
          </div>
          {hasCompactOverflow ? (
            <div className="hidden shrink-0 md:flex">
              <MessageOverflowTrigger
                mode="compact"
                align="end"
                text={row.text}
                onCopyPlain={copyPlain}
                onRemove={canRemove ? handleDelete : undefined}
                deleting={deleting}
                copied={copiedPlain}
                onOpenChange={setDesktopMenuOpen}
                triggerClassName={`h-7 w-7 rounded-lg text-[var(--text-muted)] transition-opacity ${
                  desktopMenuOpen
                    ? "opacity-100"
                    : "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100"
                }`}
              />
            </div>
          ) : null}
        </div>
        {mobileActionsOpen && (row.text.length > 0 || canRemove || shortTimestamp) ? (
          <Suspense fallback={null}>
            <CompactMobileActionBar
              testId="system-message-actions"
              align="start"
              timestamp={row.timestamp}
              shortTime={shortTimestamp}
              fullTime={fullTimestamp}
              hasText={row.text.length > 0}
              copied={copiedPlain}
              onCopy={copyPlain}
              onRemove={canRemove ? handleDelete : undefined}
              deleting={deleting}
            />
          </Suspense>
        ) : null}
      </div>
    );
  }

  if (row.role === "user") {
    const channelLabel = row.channel ?? null;
    const isCanceled = row.queueStatus === "canceled";
    const isActivelyQueued =
      row.disposition === "queued" &&
      row.queueStatus !== "started" &&
      row.queueStatus !== "canceled";
    const canRemove = onDeleteMessage !== undefined && !isActivelyQueued;
    const dispositionLabel = isCanceled
      ? "canceled"
      : row.disposition === "steered" || row.disposition === "queued"
        ? row.disposition
        : null;
    const hasCompactOverflow = row.text.length > 0 || canRemove;

    return (
      <div
        ref={compactRowRef}
        data-row-kind="message"
        data-role="user"
        data-disposition={row.disposition}
        data-queue-status={row.queueStatus}
        data-row-key={row.key}
        data-message-id={row.messageId}
        data-seq-end={seqEnd}
        data-search-match={searchMatchAttr}
        data-search-highlighted={searchHighlightAttr}
        className="thread-row group/msg flex flex-col items-end gap-1"
      >
        {channelLabel ? (
          <span className="text-xs text-[var(--text-muted)]">{channelLabel}</span>
        ) : null}
        <div className="flex max-w-full flex-row-reverse items-center justify-start gap-1">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: mobile tap-to-reveal action bar while preserving text selection */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: desktop keyboard users use the focus-within overflow trigger */}
          <div
            title={fullTimestamp ?? undefined}
            onClick={handleToggleMobileActions}
            className={`max-w-[85%] whitespace-pre-wrap break-words rounded-[1.25rem] rounded-br-[0.375rem] bg-[var(--surface-user-bubble)] px-3.5 py-2 text-base leading-[var(--leading-prose)] ${
              isCanceled
                ? "text-[var(--text-muted)] line-through opacity-75"
                : "text-[var(--text-primary)]"
            }`}
          >
            {row.text}
          </div>
          {hasCompactOverflow ? (
            <div className="hidden shrink-0 md:flex">
              <MessageOverflowTrigger
                mode="compact"
                align="end"
                text={row.text}
                onCopyPlain={copyPlain}
                onRemove={canRemove ? handleDelete : undefined}
                deleting={deleting}
                copied={copiedPlain}
                onOpenChange={setDesktopMenuOpen}
                triggerClassName={`h-8 w-8 rounded-xl text-[var(--text-muted)] transition-opacity ${
                  desktopMenuOpen
                    ? "opacity-100"
                    : "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100"
                }`}
              />
            </div>
          ) : null}
        </div>
        {row.timestamp && fullTimestamp ? (
          <time dateTime={row.timestamp} title={fullTimestamp} className="sr-only">
            {fullTimestamp}
          </time>
        ) : null}
        <MessageArtifacts
          refs={row.artifactRefs}
          backendId={backendId}
          origin={origin}
          onOpenArtifact={onOpenArtifact}
          cardActions={cardActions}
          align="end"
        />
        {dispositionLabel ? (
          <span data-testid="message-disposition" className="text-xs text-[var(--text-muted)]">
            {dispositionLabel}
          </span>
        ) : null}
        {mobileActionsOpen && (row.text.length > 0 || canRemove || shortTimestamp) ? (
          <Suspense fallback={null}>
            <CompactMobileActionBar
              testId="user-message-actions"
              align="end"
              timestamp={row.timestamp}
              shortTime={shortTimestamp}
              fullTime={fullTimestamp}
              hasText={row.text.length > 0}
              copied={copiedPlain}
              onCopy={copyPlain}
              onRemove={canRemove ? handleDelete : undefined}
              deleting={deleting}
            />
          </Suspense>
        ) : null}
      </div>
    );
  }

  if (row.role === "system") {
    const canRemove = onDeleteMessage !== undefined;
    const hasCompactOverflow = row.text.length > 0 || canRemove;

    return (
      <div
        ref={compactRowRef}
        data-row-kind="message"
        data-role="system"
        data-compact-system="true"
        data-row-key={row.key}
        data-message-id={row.messageId}
        data-seq-end={seqEnd}
        data-search-match={searchMatchAttr}
        data-search-highlighted={searchHighlightAttr}
        className="thread-row group/msg flex flex-col gap-1"
      >
        <div className="flex items-start gap-1.5">
          {/* biome-ignore lint/a11y/noStaticElementInteractions: mobile tap-to-reveal action bar while preserving text selection */}
          {/* biome-ignore lint/a11y/useKeyWithClickEvents: desktop keyboard users use the focus-within overflow trigger */}
          <div
            title={fullTimestamp ?? undefined}
            onClick={handleToggleMobileActions}
            className="min-w-0 flex-1 break-words rounded-xl bg-[var(--surface-elevated)] px-3 py-1.5 text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]"
          >
            <MarkdownContent
              text={row.text}
              className="text-xs leading-[var(--leading-ui)] text-[var(--text-secondary)]"
            />
          </div>
          {hasCompactOverflow ? (
            <div className="hidden shrink-0 md:flex">
              <MessageOverflowTrigger
                mode="compact"
                align="end"
                text={row.text}
                onCopyPlain={copyPlain}
                onRemove={canRemove ? handleDelete : undefined}
                deleting={deleting}
                copied={copiedPlain}
                onOpenChange={setDesktopMenuOpen}
                triggerClassName={`h-7 w-7 rounded-lg text-[var(--text-muted)] transition-opacity ${
                  desktopMenuOpen
                    ? "opacity-100"
                    : "opacity-0 group-hover/msg:opacity-100 group-focus-within/msg:opacity-100 focus-visible:opacity-100"
                }`}
              />
            </div>
          ) : null}
        </div>
        {mobileActionsOpen && (row.text.length > 0 || canRemove || shortTimestamp) ? (
          <Suspense fallback={null}>
            <CompactMobileActionBar
              testId="system-message-actions"
              align="start"
              timestamp={row.timestamp}
              shortTime={shortTimestamp}
              fullTime={fullTimestamp}
              hasText={row.text.length > 0}
              copied={copiedPlain}
              onCopy={copyPlain}
              onRemove={canRemove ? handleDelete : undefined}
              deleting={deleting}
            />
          </Suspense>
        ) : null}
      </div>
    );
  }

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
        />
      ) : null}
    </article>
  );
});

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

const COPIED_FEEDBACK_MS = 1600;

function MessageActions({
  text,
  timestamp,
  onQuote,
  onRemove,
  deleting = false,
}: {
  text: string;
  timestamp?: string;
  onQuote?: () => void;
  onRemove?: () => void;
  deleting?: boolean;
}) {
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

  if (!hasText && !hasOverflow && !time) {
    return null;
  }

  return (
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
      {hasOverflow ? (
        <MessageOverflowTrigger
          mode="assistant"
          align="start"
          text={text}
          onCopyMarkdown={copyMarkdown}
          onRemove={onRemove}
          deleting={deleting}
          copied={copiedMarkdown}
          triggerClassName={`touch-target rounded-xl ${hasText ? "" : "-ml-2.5"}`}
        />
      ) : null}
      {time ? (
        <time dateTime={timestamp} title={fullTime ?? undefined} className="ml-1">
          <span aria-hidden={fullTime ? "true" : undefined}>{time}</span>
          {fullTime ? <span className="sr-only">{fullTime}</span> : null}
        </time>
      ) : null}
    </div>
  );
}

function WaitingIndicator({ startedAt }: { startedAt: string }) {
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

const OptimisticMessageRowView = memo(function OptimisticMessageRowView({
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

const SettledRowList = memo(function SettledRowList({
  rows,
  unreadDividerRowKey,
  activeSearchRowKey,
  highlightedRowKey,
  backendId,
  origin,
  artifacts,
  pendingApprovals,
  openQuestions,
  canApprove,
  canSend,
  replyTargetQuestionId,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  onQuote,
  onDeleteMessage,
  onBindQuestionToComposer,
  onUnauthorized,
}: {
  rows: readonly TimelineRow[];
  unreadDividerRowKey: string | null;
  activeSearchRowKey: string | null;
  highlightedRowKey: string | null;
  backendId: string;
  origin: string;
  artifacts: Record<string, ArtifactRef>;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
  canApprove: boolean;
  canSend: boolean;
  replyTargetQuestionId: string | null;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onBindQuestionToComposer?: (question: QuestionRequest) => void;
  onUnauthorized?: () => void;
}) {
  let prevDayKey: string | null = null;
  const seenOpenCardKeysRef = useRef<Set<string>>(new Set());

  return (
    <>
      {rows.map((row) => {
        const isSearchActive = activeSearchRowKey === row.key;
        const isSearchHighlighted = highlightedRowKey === row.key;
        const rowTs = getRowTimestamp(row);
        const dayKey = getLocalDayKey(rowTs);
        let dayDividerLabel: string | null = null;
        if (dayKey !== null && dayKey !== prevDayKey) {
          dayDividerLabel = formatDayDividerLabel(rowTs);
          prevDayKey = dayKey;
        }
        const isApprovalCollapsed =
          row.kind === "approval" &&
          (row.resolution !== undefined ||
            (pendingApprovals !== undefined && !(row.approval.approval_id in pendingApprovals)));
        const isQuestionCollapsed =
          row.kind === "question" &&
          (row.resolution !== undefined ||
            (openQuestions !== undefined && !(row.question.question_id in openQuestions)));
        if (
          (row.kind === "approval" && !isApprovalCollapsed) ||
          (row.kind === "question" && !isQuestionCollapsed)
        ) {
          seenOpenCardKeysRef.current.add(row.key);
        }
        const justResolved = seenOpenCardKeysRef.current.has(row.key);
        return (
          <Fragment key={row.key}>
            {dayDividerLabel && dayKey ? (
              <div
                data-testid="day-divider"
                data-day-key={dayKey}
                className="thread-row my-2 flex items-center justify-center gap-3 text-xs text-[var(--text-muted)]"
              >
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                <span>{dayDividerLabel}</span>
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>
            ) : null}
            {unreadDividerRowKey === row.key ? (
              <div
                data-testid="unread-divider"
                className="my-2 flex items-center gap-3 text-xs font-medium text-[var(--accent)]"
              >
                <span className="h-px flex-1 bg-[var(--accent)]/40" />
                <span>Unread</span>
                <span className="h-px flex-1 bg-[var(--accent)]/40" />
              </div>
            ) : null}
            {row.kind === "marker" ? (
              <MarkerRowView row={row} />
            ) : row.kind === "activity" ? (
              <Suspense fallback={null}>
                <ActivityLine
                  row={row}
                  artifacts={artifacts}
                  searchActive={isSearchActive}
                  searchHighlighted={isSearchHighlighted}
                  onOpenArtifact={onOpenArtifact}
                />
              </Suspense>
            ) : row.kind === "approval" ? (
              isApprovalCollapsed ? (
                <div className={justResolved ? "animate-resolved-settle" : undefined}>
                  <Suspense fallback={null}>
                    <CollapsedApprovalRow
                      row={row}
                      artifacts={artifacts}
                      onOpenArtifact={onOpenArtifact}
                    />
                  </Suspense>
                </div>
              ) : (
                <div
                  data-row-kind="approval"
                  data-row-key={row.key}
                  data-approval-id={row.approval.approval_id}
                  data-approval-status="pending"
                  data-seq-end={row.endSeq}
                  data-search-match={isSearchActive ? "active" : undefined}
                  data-search-highlighted={isSearchHighlighted ? "true" : undefined}
                  className="thread-row"
                >
                  <Suspense fallback={null}>
                    <ApprovalCard
                      origin={origin}
                      approval={row.approval}
                      canApprove={canApprove}
                      surface="thread"
                      onUnauthorized={onUnauthorized}
                    />
                  </Suspense>
                </div>
              )
            ) : row.kind === "question" ? (
              isQuestionCollapsed ? (
                <div className={justResolved ? "animate-resolved-settle" : undefined}>
                  <Suspense fallback={null}>
                    <CollapsedQuestionRow row={row} />
                  </Suspense>
                </div>
              ) : (
                <div
                  data-row-kind="question"
                  data-row-key={row.key}
                  data-question-id={row.question.question_id}
                  data-question-status="open"
                  data-seq-end={row.endSeq}
                  data-search-match={isSearchActive ? "active" : undefined}
                  data-search-highlighted={isSearchHighlighted ? "true" : undefined}
                  className="thread-row"
                >
                  <Suspense fallback={null}>
                    <QuestionCard
                      backendId={backendId}
                      origin={origin}
                      question={row.question}
                      canSend={canSend}
                      surface="thread"
                      isBoundToComposer={replyTargetQuestionId === row.question.question_id}
                      onBindToComposer={onBindQuestionToComposer}
                      onUnauthorized={onUnauthorized}
                    />
                  </Suspense>
                </div>
              )
            ) : (
              <MessageRowView
                row={row}
                backendId={backendId}
                origin={origin}
                searchActive={isSearchActive}
                searchHighlighted={isSearchHighlighted}
                onOpenArtifact={onOpenArtifact}
                onReviseDraft={onReviseDraft}
                cardActions={cardActions}
                onQuote={onQuote}
                onDeleteMessage={onDeleteMessage}
              />
            )}
          </Fragment>
        );
      })}
    </>
  );
});

function captureVisibleAnchor(container: HTMLElement): ScrollAnchor | null {
  const containerRect = container.getBoundingClientRect();
  const nodes = container.querySelectorAll<HTMLElement>("[data-row-key]");
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom > containerRect.top + 4) {
      const rowKey = node.dataset.rowKey;
      if (rowKey) {
        return {
          rowKey,
          topOffset: rect.top - containerRect.top,
        };
      }
    }
  }
  return null;
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export const ThreadView = memo(function ThreadView({
  backendId,
  origin,
  sessionId,
  session,
  thread,
  settledResult: providedSettledResult,
  searchQuery = "",
  searchTarget = null,
  pendingApprovals,
  openQuestions,
  canApprove = false,
  canSend = false,
  replyTargetQuestionId = null,
  clearedThroughSeq = 0,
  scrollContainerRef,
  scrollToBottomSeq = 0,
  onRevealCleared,
  onOpenArtifact,
  onQuote,
  onDeleteMessage,
  onBindQuestionToComposer,
  onJumpToLatestChange,
  onUnauthorized,
}: ThreadViewProps) {
  const prependThreadHistory = useAppStore((s) => s.prependThreadHistory);
  const removeOptimisticMessage = useAppStore((s) => s.removeOptimisticMessage);

  const [windowRange, setWindowRange] = useState<{ start: number; end: number } | null>(null);
  const [unreadDividerAfterSeq, setUnreadDividerAfterSeq] = useState<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [highlightedRowKey, setHighlightedRowKey] = useState<string | null>(null);
  const [selectionQuote, setSelectionQuote] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);

  const recordedColdStartRef = useRef(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const landedSessionKeyRef = useRef<string | null>(null);
  const pendingUnreadScrollRef = useRef(false);
  const pinnedToBottomRef = useRef(true);
  const programmaticTargetScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const lastClientHeightRef = useRef(0);
  const containerResizeRafRef = useRef<number | null>(null);
  const lastScrollToBottomSeqRef = useRef(scrollToBottomSeq);
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const skipAnchorRestoreOnceRef = useRef(false);
  const historyLoadingRef = useRef(false);
  const lastSentReadSeqRef = useRef(0);
  const readTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSearchJumpSeqRef = useRef(0);
  const pendingSearchJumpRef = useRef<ThreadSearchTarget | null>(null);

  const sessionKey = `${backendId}:${sessionId}`;

  // 1. Build settled timeline from durable events only (memoized independent of live deltas).
  const computedSettledResult = useMemo(
    () =>
      providedSettledResult ?? buildSettledTimeline(thread?.events ?? [], thread?.messageStatuses),
    [providedSettledResult, thread?.events, thread?.messageStatuses],
  );
  const settledResult = computedSettledResult;

  const hasLiveDrafts = thread ? Object.keys(thread.drafts).length > 0 : false;
  const hasLiveToolProgress = thread ? Object.keys(thread.toolProgress).length > 0 : false;
  const shouldMergeTrailingActivity =
    settledResult.trailingOpenActivity && (hasLiveDrafts || hasLiveToolProgress);

  const trailingActivityForMerge: ActivityRow | null = shouldMergeTrailingActivity
    ? (settledResult.rows.at(-1) as ActivityRow)
    : null;

  const allSettledRows = useMemo(
    () => (shouldMergeTrailingActivity ? settledResult.rows.slice(0, -1) : settledResult.rows),
    [settledResult.rows, shouldMergeTrailingActivity],
  );

  const hasFoldedHistory =
    clearedThroughSeq > 0 &&
    (allSettledRows.some((row) => row.endSeq <= clearedThroughSeq) ||
      Boolean(thread?.hasMoreHistory));

  const settledRows = useMemo(
    () =>
      clearedThroughSeq > 0
        ? allSettledRows.filter((row) => row.endSeq > clearedThroughSeq)
        : allSettledRows,
    [allSettledRows, clearedThroughSeq],
  );

  // 2. Build live tail (recomputed on rAF delta flushes without touching settled rows).
  const liveTail = useMemo(
    () =>
      thread
        ? buildLiveTail(thread.drafts, thread.toolProgress, trailingActivityForMerge)
        : { mergedActivity: null, draftRows: [] },
    [thread, trailingActivityForMerge],
  );

  // Track prepended history so windowRange shifts cleanly without jumping.
  const prevHistoryMetaRef = useRef<{ sessionKey: string; firstSeq: number; rowCount: number }>({
    sessionKey,
    firstSeq: settledRows[0]?.startSeq ?? 0,
    rowCount: settledRows.length,
  });

  // Reset per-session view state synchronously in useLayoutEffect (before landing effect) when switching sessions.
  useLayoutEffect(() => {
    landedSessionKeyRef.current = null;
    pendingUnreadScrollRef.current = false;
    pinnedToBottomRef.current = true;
    if (containerResizeRafRef.current !== null) {
      cancelAnimationFrame(containerResizeRafRef.current);
      containerResizeRafRef.current = null;
    }
    anchorRef.current = null;
    historyLoadingRef.current = false;
    lastSentReadSeqRef.current = session?.read_seq ?? 0;
    setWindowRange(null);
    setUnreadDividerAfterSeq(null);
    setShowJumpToLatest(false);
    setHighlightedRowKey(null);
    setSelectionQuote(null);
    pendingSearchJumpRef.current = null;
    lastSearchJumpSeqRef.current = 0;
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    prevHistoryMetaRef.current = {
      sessionKey,
      firstSeq: 0,
      rowCount: 0,
    };
  }, [sessionKey]);

  // Keep lastSentReadSeqRef synced with authoritative server read_seq.
  useEffect(() => {
    if (session && session.read_seq > lastSentReadSeqRef.current) {
      lastSentReadSeqRef.current = session.read_seq;
    }
  }, [session]);

  const openTargetHistoryKeyRef = useRef<string | null>(null);

  // Adjust sliding window when older history events are prepended at the top.
  useLayoutEffect(() => {
    const prev = prevHistoryMetaRef.current;
    const currentFirstSeq = settledRows[0]?.startSeq ?? 0;
    const currentCount = settledRows.length;

    if (
      prev.sessionKey === sessionKey &&
      prev.rowCount > 0 &&
      currentCount > prev.rowCount &&
      currentFirstSeq < prev.firstSeq
    ) {
      const addedRows = currentCount - prev.rowCount;
      skipAnchorRestoreOnceRef.current = true;
      setWindowRange((prevRange) => {
        const prevStart = prevRange
          ? prevRange.start
          : Math.max(0, prev.rowCount - MAX_RENDERED_ROWS);
        const nextStart = Math.max(0, prevStart + addedRows - WINDOW_STEP);
        const nextEnd = Math.min(currentCount, nextStart + MAX_RENDERED_ROWS);
        return { start: nextStart, end: nextEnd };
      });
    }

    prevHistoryMetaRef.current = {
      sessionKey,
      firstSeq: currentFirstSeq,
      rowCount: currentCount,
    };
  }, [sessionKey, settledRows]);

  // Effective sliding window over settledRows.
  const totalSettled = settledRows.length;
  const effectiveStart = windowRange
    ? Math.max(0, Math.min(windowRange.start, Math.max(0, totalSettled - 1)))
    : Math.max(0, totalSettled - MAX_RENDERED_ROWS);
  const effectiveEnd = windowRange
    ? Math.min(totalSettled, Math.max(effectiveStart + 1, windowRange.end))
    : totalSettled;
  const atLiveTail = effectiveEnd >= totalSettled;

  const visibleSettledRows = useMemo(
    () => settledRows.slice(effectiveStart, effectiveEnd),
    [settledRows, effectiveStart, effectiveEnd],
  );

  // Scroll to target message on deep link (`/s/<session_id>/<message_id>` or `#open=`),
  // shifting the sliding window or paging older history on demand when needed.
  const pendingOpenTarget = useAppStore((state) => state.pendingOpenTarget);
  useEffect(() => {
    if (!pendingOpenTarget || pendingOpenTarget.sessionId !== sessionId) return;
    const { targetId } = pendingOpenTarget;
    if (
      (pendingApprovals && targetId in pendingApprovals) ||
      (openQuestions && targetId in openQuestions)
    ) {
      return;
    }

    const container = scrollContainerRef.current;
    if (container) {
      const el = container.querySelector(`[data-message-id="${CSS.escape(targetId)}"]`);
      if (el instanceof HTMLElement) {
        pinnedToBottomRef.current = false;
        el.scrollIntoView({ block: "center" });
        el.setAttribute("data-open-target", "true");
        openTargetHistoryKeyRef.current = null;
        useAppStore.getState().setPendingOpenTarget(null);
        return;
      }
    }

    const targetIdx = settledRows.findIndex(
      (row) => row.kind === "message" && row.messageId === targetId,
    );
    if (targetIdx !== -1) {
      if (targetIdx < effectiveStart || targetIdx >= effectiveEnd) {
        const start = Math.max(0, targetIdx - Math.floor(MAX_RENDERED_ROWS / 2));
        const end = Math.min(totalSettled, start + MAX_RENDERED_ROWS);
        setWindowRange({ start, end });
      }
      return;
    }

    if (hasFoldedHistory) {
      onRevealCleared?.();
      return;
    }

    if (!thread?.hasMoreHistory) {
      return;
    }

    const loadKey = `${backendId}:${sessionId}:${targetId}`;
    if (openTargetHistoryKeyRef.current === loadKey) {
      return;
    }
    openTargetHistoryKeyRef.current = loadKey;

    let cancelled = false;
    void (async () => {
      try {
        for (let page = 0; page < 20; page += 1) {
          if (cancelled) return;
          const currentThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
          if (!currentThread?.hasMoreHistory) return;
          const oldestSeq = currentThread.events[0]?.data.seq;
          if (!oldestSeq || oldestSeq <= 1) return;

          const { fetchSessionHistory } = await import("../lib/session-actions");
          const response = await fetchSessionHistory(origin, sessionId, {
            beforeSeq: oldestSeq,
            limit: HISTORY_PAGE_LIMIT,
          });
          if (cancelled) return;

          prependThreadHistory(backendId, sessionId, response.events, response.has_more);

          const foundInPage = response.events.some(
            (ev) => ev.event === "message.created" && ev.data.message_id === targetId,
          );
          if (foundInPage || !response.has_more || response.events.length === 0) {
            return;
          }
        }
      } catch {
        // Network/offline failure: leave current thread intact.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    backendId,
    effectiveEnd,
    effectiveStart,
    hasFoldedHistory,
    onRevealCleared,
    openQuestions,
    origin,
    pendingApprovals,
    pendingOpenTarget,
    prependThreadHistory,
    scrollContainerRef,
    sessionId,
    settledRows,
    thread?.hasMoreHistory,
    totalSettled,
  ]);

  // Locate the first unread row key for the unread divider.
  const unreadDividerRowKey = useMemo(() => {
    if (unreadDividerAfterSeq === null) return null;
    const firstUnread = visibleSettledRows.find((r) => r.endSeq > unreadDividerAfterSeq);
    return firstUnread?.key ?? null;
  }, [visibleSettledRows, unreadDividerAfterSeq]);

  const optimisticMessages = useMemo(() => {
    const raw = thread?.optimisticMessages ?? [];
    if (raw.length === 0) return raw;
    const settledKeys = new Set<string>();
    const settledIds = new Set<string>();
    for (const row of settledResult.rows) {
      if (row.kind === "message") {
        settledIds.add(row.messageId);
        if (row.idempotencyKey) {
          settledKeys.add(row.idempotencyKey);
        }
      }
    }
    return raw.filter(
      (opt) =>
        !settledKeys.has(opt.idempotencyKey) &&
        (opt.messageId === undefined || !settledIds.has(opt.messageId)),
    );
  }, [settledResult.rows, thread?.optimisticMessages]);

  const waitingRunStartedAt = useMemo(
    () =>
      getWaitingRunStartedAt({
        thread,
        sessionId,
        settledResult,
        liveTail,
        pendingApprovals,
        openQuestions,
      }),
    [liveTail, openQuestions, pendingApprovals, sessionId, settledResult, thread],
  );

  const hasVisibleContent =
    hasFoldedHistory ||
    visibleSettledRows.length > 0 ||
    (atLiveTail &&
      (liveTail.mergedActivity !== null ||
        liveTail.draftRows.length > 0 ||
        optimisticMessages.length > 0 ||
        waitingRunStartedAt !== null));

  // Evaluate which durable rows are scrolled into view and advance the read cursor.
  const evaluateReadCursor = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || !session) return;
    if (typeof document !== "undefined" && !isDocumentFocused(document)) return;
    if (session.read_seq >= session.last_seq) return;

    const containerRect = container.getBoundingClientRect();
    const nodes = container.querySelectorAll<HTMLElement>("[data-seq-end]");
    let maxSeenSeq = 0;

    for (const node of nodes) {
      const seqAttr = node.dataset.seqEnd;
      if (!seqAttr) continue;
      const seq = Number.parseInt(seqAttr, 10);
      if (!Number.isFinite(seq)) continue;
      const rect = node.getBoundingClientRect();
      // A row is viewed once its bottom has scrolled into (or above) the viewport.
      if (rect.bottom <= containerRect.bottom + 24) {
        if (seq > maxSeenSeq) maxSeenSeq = seq;
      }
    }

    // If scrolled all the way to the bottom at the live tail, cover trailing non-visual events up to last_seq.
    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    if (atLiveTail && distFromBottom <= 8) {
      maxSeenSeq = Math.max(maxSeenSeq, session.last_seq);
    }

    const floorSeq = Math.max(session.read_seq, lastSentReadSeqRef.current);
    if (maxSeenSeq <= floorSeq) return;

    const targetSeq = Math.min(maxSeenSeq, session.last_seq);
    lastSentReadSeqRef.current = targetSeq;

    void advanceSessionReadCursor(origin, sessionId, targetSeq).catch(() => {
      if (lastSentReadSeqRef.current === targetSeq) {
        lastSentReadSeqRef.current = session.read_seq;
      }
    });
  }, [atLiveTail, origin, scrollContainerRef, session, sessionId]);

  const scheduleReadCursorCheck = useCallback(() => {
    if (readTimerRef.current !== null) {
      clearTimeout(readTimerRef.current);
    }
    readTimerRef.current = setTimeout(() => {
      readTimerRef.current = null;
      evaluateReadCursor();
    }, READ_CURSOR_DEBOUNCE_MS);
  }, [evaluateReadCursor]);

  const pinContainerToBottom = useCallback((container: HTMLElement) => {
    container.scrollTop = container.scrollHeight;
    programmaticTargetScrollTopRef.current = container.scrollTop;
    lastScrollTopRef.current = container.scrollTop;
    lastClientHeightRef.current = container.clientHeight;
  }, []);

  useEffect(() => {
    return () => {
      if (readTimerRef.current !== null) {
        clearTimeout(readTimerRef.current);
        readTimerRef.current = null;
      }
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      if (containerResizeRafRef.current !== null) {
        cancelAnimationFrame(containerResizeRafRef.current);
        containerResizeRafRef.current = null;
      }
    };
  }, []);

  // Scroll to active search match, shifting the sliding window first if needed, and briefly highlight.
  useLayoutEffect(() => {
    if (!searchTarget) {
      pendingSearchJumpRef.current = null;
      setHighlightedRowKey(null);
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current);
        highlightTimerRef.current = null;
      }
      return;
    }

    if (searchTarget.seq !== lastSearchJumpSeqRef.current) {
      lastSearchJumpSeqRef.current = searchTarget.seq;
      pendingSearchJumpRef.current = searchTarget;
    }

    const pending = pendingSearchJumpRef.current;
    if (!pending) return;

    const targetIdx = settledRows.findIndex((row) => row.key === pending.rowKey);
    if (targetIdx === -1) {
      if (hasFoldedHistory && allSettledRows.some((row) => row.key === pending.rowKey)) {
        onRevealCleared?.();
      }
      return;
    }

    if (targetIdx < effectiveStart || targetIdx >= effectiveEnd) {
      const half = Math.floor(MAX_RENDERED_ROWS / 2);
      let nextStart = Math.max(0, targetIdx - half);
      const nextEnd = Math.min(totalSettled, nextStart + MAX_RENDERED_ROWS);
      if (nextEnd - nextStart < MAX_RENDERED_ROWS) {
        nextStart = Math.max(0, nextEnd - MAX_RENDERED_ROWS);
      }
      skipAnchorRestoreOnceRef.current = true;
      anchorRef.current = null;
      if (nextEnd >= totalSettled) {
        setWindowRange(null);
      } else {
        setWindowRange({ start: nextStart, end: nextEnd });
      }
      return;
    }

    const container = scrollContainerRef.current;
    if (!container) return;
    const el = container.querySelector<HTMLElement>(
      `[data-row-key="${escapeAttrValue(pending.rowKey)}"]`,
    );
    if (!el) return;

    pendingSearchJumpRef.current = null;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const targetScrollTop = Math.max(
      0,
      container.scrollTop +
        (elRect.top - containerRect.top) -
        Math.max(0, (container.clientHeight - elRect.height) / 2),
    );
    container.scrollTop = targetScrollTop;
    programmaticTargetScrollTopRef.current = container.scrollTop;
    lastScrollTopRef.current = container.scrollTop;

    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAtBottom = atLiveTail && distFromBottom <= PIN_THRESHOLD_PX;
    pinnedToBottomRef.current = isAtBottom;
    setShowJumpToLatest(!isAtBottom);

    setHighlightedRowKey(pending.rowKey);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedRowKey((prev) => (prev === pending.rowKey ? null : prev));
    }, SEARCH_HIGHLIGHT_MS);
  }, [
    allSettledRows,
    atLiveTail,
    effectiveEnd,
    effectiveStart,
    hasFoldedHistory,
    onRevealCleared,
    scrollContainerRef,
    searchTarget,
    settledRows,
    totalSettled,
  ]);

  // Initial landing: land on first unread under a divider, or pin to bottom when caught up.
  useLayoutEffect(() => {
    if (landedSessionKeyRef.current === sessionKey) return;
    if (!hasVisibleContent) return;
    // Wait for session summary if thread arrived first without summary, unless no summary exists.
    if (!session) return;

    landedSessionKeyRef.current = sessionKey;
    const container = scrollContainerRef.current;

    const hasUnread = session.read_seq < session.last_seq;
    if (hasUnread) {
      const firstUnreadIdx = settledRows.findIndex((r) => r.endSeq > session.read_seq);
      if (firstUnreadIdx !== -1) {
        setUnreadDividerAfterSeq(session.read_seq);
        pinnedToBottomRef.current = false;
        pendingUnreadScrollRef.current = true;

        if (firstUnreadIdx < Math.max(0, totalSettled - MAX_RENDERED_ROWS)) {
          const start = Math.max(0, firstUnreadIdx - 5);
          setWindowRange({
            start,
            end: Math.min(totalSettled, start + MAX_RENDERED_ROWS),
          });
        }
        return;
      }
    }

    // Caught up: pin to bottom.
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);
    if (container) {
      pinContainerToBottom(container);
    }
    scheduleReadCursorCheck();
  }, [
    hasVisibleContent,
    pinContainerToBottom,
    scheduleReadCursorCheck,
    scrollContainerRef,
    session,
    sessionKey,
    settledRows,
    totalSettled,
  ]);

  // Position viewport on the unread divider once it renders.
  useLayoutEffect(() => {
    if (!pendingUnreadScrollRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    const divider = container.querySelector<HTMLElement>('[data-testid="unread-divider"]');
    if (!divider) return;

    pendingUnreadScrollRef.current = false;
    const containerRect = container.getBoundingClientRect();
    const dividerRect = divider.getBoundingClientRect();
    const nextScrollTop = Math.max(
      0,
      container.scrollTop + (dividerRect.top - containerRect.top) - 16,
    );
    container.scrollTop = nextScrollTop;
    programmaticTargetScrollTopRef.current = container.scrollTop;
    lastScrollTopRef.current = container.scrollTop;

    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAtBottom = atLiveTail && distFromBottom <= PIN_THRESHOLD_PX;
    pinnedToBottomRef.current = isAtBottom;
    setShowJumpToLatest(!isAtBottom);

    scheduleReadCursorCheck();
  }, [atLiveTail, scheduleReadCursorCheck, scrollContainerRef, unreadDividerRowKey]);

  // Restore exact anchor row position after window shifts or history prepends (zero scroll jump).
  useLayoutEffect(() => {
    if (skipAnchorRestoreOnceRef.current) {
      skipAnchorRestoreOnceRef.current = false;
      return;
    }
    const anchor = anchorRef.current;
    const container = scrollContainerRef.current;
    if (!anchor || !container) return;
    anchorRef.current = null;

    const target = container.querySelector<HTMLElement>(
      `[data-row-key="${escapeAttrValue(anchor.rowKey)}"]`,
    );
    if (!target) return;

    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const currentOffset = targetRect.top - containerRect.top;
    const delta = currentOffset - anchor.topOffset;
    if (Math.abs(delta) > 0.5) {
      container.scrollTop += delta;
      programmaticTargetScrollTopRef.current = container.scrollTop;
      lastScrollTopRef.current = container.scrollTop;
    }
  });

  const handleRetryOptimistic = useCallback(
    (idempotencyKey: string) => {
      void retryFailedOptimisticMessage({
        backendId,
        origin,
        sessionId,
        idempotencyKey,
        onUnauthorized,
      });
    },
    [backendId, onUnauthorized, origin, sessionId],
  );

  const handleEditOptimistic = useCallback(
    (idempotencyKey: string) => {
      if (editFailedOptimisticMessage(backendId, sessionId, idempotencyKey)) {
        focusComposerAtEnd();
      }
    },
    [backendId, sessionId],
  );

  const handleDismissOptimistic = useCallback(
    (idempotencyKey: string) => {
      removeOptimisticMessage(backendId, sessionId, idempotencyKey);
    },
    [backendId, removeOptimisticMessage, sessionId],
  );

  const handleReviseDraft = useCallback(
    (artifact: ArtifactRef) => {
      const prompt = buildDraftRevisePrompt(artifact);
      const store = useAppStore.getState();
      const existing = store.backends[backendId]?.composerDrafts[sessionId] ?? "";
      const nextDraft =
        existing.trim().length > 0 && !existing.startsWith(prompt)
          ? `${prompt}${existing}`
          : existing.startsWith(prompt)
            ? existing
            : prompt;
      store.setComposerDraft(backendId, sessionId, nextDraft);
      void savePersistedDraft(backendId, sessionId, nextDraft);
      focusComposerAtEnd();
    },
    [backendId, sessionId],
  );

  const handleCardSendMessage = useCallback(
    (text: string) => {
      const store = useAppStore.getState();
      store.setComposerDraft(backendId, sessionId, text);
      void savePersistedDraft(backendId, sessionId, text);
      focusComposerAtEnd();
    },
    [backendId, sessionId],
  );

  const availableArtifactIds = useMemo(
    () => new Set(Object.keys(settledResult.artifacts)),
    [settledResult.artifacts],
  );

  const handleCardOpenArtifactById = useCallback(
    (artifactId: string) => {
      const target = settledResult.artifacts[artifactId];
      if (!target || !onOpenArtifact) return;
      onOpenArtifact(target);
    },
    [onOpenArtifact, settledResult.artifacts],
  );

  const cardActions = useMemo<CardActionHandlers>(
    () => ({
      onSendMessage: canSend ? handleCardSendMessage : undefined,
      onOpenArtifactById: onOpenArtifact ? handleCardOpenArtifactById : undefined,
      availableArtifactIds,
    }),
    [
      availableArtifactIds,
      canSend,
      handleCardOpenArtifactById,
      handleCardSendMessage,
      onOpenArtifact,
    ],
  );

  const scheduleContainerResizeRepin = useCallback(
    (container: HTMLElement) => {
      if (containerResizeRafRef.current !== null) {
        cancelAnimationFrame(containerResizeRafRef.current);
      }
      containerResizeRafRef.current = requestAnimationFrame(() => {
        containerResizeRafRef.current = null;
        if (!pinnedToBottomRef.current || !atLiveTail) return;
        pinContainerToBottom(container);
      });
    },
    [atLiveTail, pinContainerToBottom],
  );

  // Always follow newly sent messages to the bottom (even if scrolled up or viewing earlier history).
  const prevSessionKeyForSendRef = useRef(sessionKey);
  useLayoutEffect(() => {
    if (prevSessionKeyForSendRef.current !== sessionKey) {
      prevSessionKeyForSendRef.current = sessionKey;
      lastScrollToBottomSeqRef.current = scrollToBottomSeq;
      return;
    }
    if (scrollToBottomSeq === lastScrollToBottomSeqRef.current) return;
    lastScrollToBottomSeqRef.current = scrollToBottomSeq;

    setWindowRange(null);
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);

    const container = scrollContainerRef.current;
    if (!container) return;
    pinContainerToBottom(container);
    scheduleContainerResizeRepin(container);
  }, [
    pinContainerToBottom,
    scheduleContainerResizeRepin,
    scrollContainerRef,
    scrollToBottomSeq,
    sessionKey,
  ]);

  // Auto-pin to bottom when new durable events, live deltas, or optimistic bubbles arrive while pinned.
  const liveTextSignature = liveTail.draftRows.map((d) => d.text.length).join(":");
  const liveActivitySummary = liveTail.mergedActivity?.summary ?? "";
  const optimisticSignature = optimisticMessages.map((m) => m.idempotencyKey).join(":");

  useLayoutEffect(() => {
    if (!pinnedToBottomRef.current || !atLiveTail) return;
    if (landedSessionKeyRef.current !== sessionKey) return;
    const container = scrollContainerRef.current;
    if (!container) return;

    pinContainerToBottom(container);
  }, [
    atLiveTail,
    liveActivitySummary,
    liveTextSignature,
    optimisticSignature,
    pinContainerToBottom,
    scrollContainerRef,
    sessionKey,
    settledRows.length,
    waitingRunStartedAt,
  ]);

  const searchHighlightModRef = useRef<typeof import("../lib/search-highlight") | null>(null);

  // Highlight matched search substrings across visible rows via the CSS Custom Highlight API
  // without mutating memoized Markdown DOM or altering scroll geometry.
  useEffect(() => {
    if (searchQuery.trim().length === 0) {
      searchHighlightModRef.current?.clearSearchHighlights();
      return;
    }
    let cancelled = false;
    const apply = (mod: typeof import("../lib/search-highlight")) => {
      if (cancelled) return;
      mod.applySearchHighlights(contentRef.current, searchQuery, searchTarget?.rowKey ?? null);
    };
    if (searchHighlightModRef.current) {
      apply(searchHighlightModRef.current);
    } else {
      void import("../lib/search-highlight").then((mod) => {
        searchHighlightModRef.current = mod;
        apply(mod);
      });
    }
    return () => {
      cancelled = true;
      searchHighlightModRef.current?.clearSearchHighlights();
    };
  }, [effectiveEnd, effectiveStart, searchQuery, searchTarget?.rowKey, settledRows]);

  // Floating selection Quote pill when selecting prose inside an assistant message.
  useEffect(() => {
    if (!onQuote) {
      setSelectionQuote(null);
      return;
    }

    const syncSelectionQuote = () => {
      const contentEl = contentRef.current;
      const sel = typeof window !== "undefined" ? window.getSelection() : null;
      if (!contentEl || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionQuote(null);
        return;
      }

      const selectedText = sel.toString().trim();
      if (selectedText.length === 0) {
        setSelectionQuote(null);
        return;
      }

      const toElement = (node: Node | null): Element | null =>
        node
          ? node.nodeType === Node.ELEMENT_NODE
            ? (node as Element)
            : node.parentElement
          : null;

      const anchorProse = toElement(sel.anchorNode)?.closest('[data-assistant-prose="true"]');
      const focusProse = toElement(sel.focusNode)?.closest('[data-assistant-prose="true"]');
      if (!anchorProse || anchorProse !== focusProse || !contentEl.contains(anchorProse)) {
        setSelectionQuote(null);
        return;
      }

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) {
        setSelectionQuote(null);
        return;
      }

      const contentRect = contentEl.getBoundingClientRect();
      const rawTop = rect.top - contentRect.top - 48;
      const top = rawTop >= 0 ? rawTop : rect.bottom - contentRect.top + 8;
      const rawLeft = rect.left - contentRect.left + rect.width / 2;
      const minLeft = 48;
      const maxLeft = Math.max(minLeft, contentRect.width - 48);
      const left = Math.min(Math.max(minLeft, rawLeft), maxLeft);

      setSelectionQuote({ text: selectedText, top, left });
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setSelectionQuote(null);
      }
    };

    document.addEventListener("selectionchange", syncSelectionQuote);
    document.addEventListener("pointerup", syncSelectionQuote);
    document.addEventListener("keyup", syncSelectionQuote);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("selectionchange", syncSelectionQuote);
      document.removeEventListener("pointerup", syncSelectionQuote);
      document.removeEventListener("keyup", syncSelectionQuote);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onQuote]);

  // Keep pinned to bottom when inner content height changes (streaming wraps, content-visibility
  // settling) or the scroll container itself resizes (mobile keyboard open/close, composer resize).
  useEffect(() => {
    const contentEl = contentRef.current;
    const container = scrollContainerRef.current;
    if (!container) return;

    lastClientHeightRef.current = container.clientHeight;
    const repin = (viewportChanged: boolean) => {
      const heightChanged = container.clientHeight !== lastClientHeightRef.current;
      lastClientHeightRef.current = container.clientHeight;
      if (!pinnedToBottomRef.current || !atLiveTail || landedSessionKeyRef.current !== sessionKey) {
        return;
      }
      if (viewportChanged) {
        // Defer to rAF so Shell's visualViewport listener updates --app-viewport-height first.
        scheduleContainerResizeRepin(container);
        if (!heightChanged) return;
      }
      pinContainerToBottom(container);
    };

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => repin(entries.some((e) => e.target === container)));
    if (contentEl) observer?.observe(contentEl);
    observer?.observe(container);
    const onVvResize = () => repin(true);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", onVvResize);
    return () => {
      observer?.disconnect();
      vv?.removeEventListener("resize", onVvResize);
    };
  }, [
    atLiveTail,
    hasVisibleContent,
    pinContainerToBottom,
    scheduleContainerResizeRepin,
    scrollContainerRef,
    sessionKey,
  ]);

  // Advance read cursor when new durable events arrive while pinned at the bottom.
  useEffect(() => {
    if (pinnedToBottomRef.current && atLiveTail && landedSessionKeyRef.current === sessionKey) {
      scheduleReadCursorCheck();
    }
  }, [atLiveTail, scheduleReadCursorCheck, sessionKey, thread?.lastSeq]);

  // Load older history from GET /usp/v1/sessions/:id/history when scrolling near top.
  const loadOlderHistory = useCallback(async () => {
    if (historyLoadingRef.current || !thread || !thread.hasMoreHistory) return;
    const oldestSeq = thread.events[0]?.data.seq;
    if (!oldestSeq || oldestSeq <= 1) return;

    historyLoadingRef.current = true;
    try {
      const { fetchSessionHistory } = await import("../lib/session-actions");
      const response = await fetchSessionHistory(origin, sessionId, {
        beforeSeq: oldestSeq,
        limit: HISTORY_PAGE_LIMIT,
      });
      const container = scrollContainerRef.current;
      if (container) {
        anchorRef.current = captureVisibleAnchor(container);
      }
      prependThreadHistory(backendId, sessionId, response.events, response.has_more);
    } catch {
      // Network/offline failure: keep current thread intact and retry on next scroll.
    } finally {
      historyLoadingRef.current = false;
    }
  }, [backendId, origin, prependThreadHistory, scrollContainerRef, sessionId, thread]);

  // Scroll & visibility listeners for pinning, upward/downward windowing, history paging, and read cursor.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return;

    const handleScroll = () => {
      const currentTop = container.scrollTop;
      // Viewport resize (keyboard / composer height change) while pinned must never unpin or reveal Jump-to-Latest.
      if (
        containerResizeRafRef.current !== null ||
        container.clientHeight !== lastClientHeightRef.current
      ) {
        lastClientHeightRef.current = container.clientHeight;
        if (pinnedToBottomRef.current && atLiveTail) {
          pinContainerToBottom(container);
          return;
        }
      }
      if (
        programmaticTargetScrollTopRef.current !== null &&
        Math.abs(currentTop - programmaticTargetScrollTopRef.current) <= 2
      ) {
        programmaticTargetScrollTopRef.current = null;
        lastScrollTopRef.current = currentTop;
        return;
      }
      programmaticTargetScrollTopRef.current = null;

      const distFromBottom = container.scrollHeight - currentTop - container.clientHeight;
      const scrolledUp = currentTop < lastScrollTopRef.current - 2;
      lastScrollTopRef.current = currentTop;

      if (scrolledUp && distFromBottom > PIN_THRESHOLD_PX) {
        pinnedToBottomRef.current = false;
        setShowJumpToLatest(true);
      } else if (atLiveTail && distFromBottom <= PIN_THRESHOLD_PX) {
        pinnedToBottomRef.current = true;
        setShowJumpToLatest(false);
      } else if (!atLiveTail) {
        pinnedToBottomRef.current = false;
        setShowJumpToLatest(true);
      }

      // Upward window shift or server history paging near top.
      if (currentTop < TOP_PAGING_THRESHOLD_PX) {
        if (effectiveStart > 0) {
          anchorRef.current = captureVisibleAnchor(container);
          const nextStart = Math.max(0, effectiveStart - WINDOW_STEP);
          const nextEnd = Math.min(totalSettled, nextStart + MAX_RENDERED_ROWS);
          setWindowRange({ start: nextStart, end: nextEnd });
        } else if (!hasFoldedHistory && thread?.hasMoreHistory && !historyLoadingRef.current) {
          void loadOlderHistory();
        }
      }

      // Downward window shift near bottom when browsing earlier history.
      if (!atLiveTail && distFromBottom < BOTTOM_PAGING_THRESHOLD_PX) {
        anchorRef.current = captureVisibleAnchor(container);
        const nextEnd = Math.min(totalSettled, effectiveEnd + WINDOW_STEP);
        if (nextEnd >= totalSettled) {
          setWindowRange(null);
        } else {
          const nextStart = Math.max(0, nextEnd - MAX_RENDERED_ROWS);
          setWindowRange({ start: nextStart, end: nextEnd });
        }
      }

      scheduleReadCursorCheck();
    };

    const handleFocusOrVisibility = () => {
      if (isDocumentFocused(document)) {
        scheduleReadCursorCheck();
      }
    };

    container.addEventListener("scroll", handleScroll, { passive: true });
    document.addEventListener("visibilitychange", handleFocusOrVisibility);
    window.addEventListener("focus", handleFocusOrVisibility);
    return () => {
      container.removeEventListener("scroll", handleScroll);
      document.removeEventListener("visibilitychange", handleFocusOrVisibility);
      window.removeEventListener("focus", handleFocusOrVisibility);
    };
  }, [
    atLiveTail,
    effectiveEnd,
    effectiveStart,
    hasFoldedHistory,
    loadOlderHistory,
    pinContainerToBottom,
    scheduleReadCursorCheck,
    scrollContainerRef,
    thread?.hasMoreHistory,
    totalSettled,
  ]);

  // Measure script-start-to-first-paint once when the thread first paints content.
  useLayoutEffect(() => {
    if (coldStartMeasured || recordedColdStartRef.current || !hasVisibleContent) {
      return;
    }
    recordedColdStartRef.current = true;
    const rafId = requestAnimationFrame(() => {
      if (coldStartMeasured) return;
      coldStartMeasured = true;
      try {
        if (performance.getEntriesByName(SCRIPT_START_MARK, "mark").length > 0) {
          performance.mark(FIRST_THREAD_PAINT_MARK);
          performance.measure(COLD_START_MEASURE, SCRIPT_START_MARK, FIRST_THREAD_PAINT_MARK);
        }
      } catch {
        // Performance API unavailable or mark missing.
      }
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (!coldStartMeasured) {
        recordedColdStartRef.current = false;
      }
    };
  }, [hasVisibleContent]);

  const handleJumpToLatest = useCallback(() => {
    setWindowRange(null);
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);

    requestAnimationFrame(() => {
      const container = scrollContainerRef.current;
      if (!container) return;
      pinContainerToBottom(container);
      scheduleReadCursorCheck();
    });
  }, [pinContainerToBottom, scheduleReadCursorCheck, scrollContainerRef]);

  useEffect(() => {
    onJumpToLatestChange?.(showJumpToLatest ? handleJumpToLatest : null);
  }, [handleJumpToLatest, onJumpToLatestChange, showJumpToLatest]);

  useEffect(() => () => onJumpToLatestChange?.(null), [onJumpToLatestChange]);

  if (!hasVisibleContent) {
    return null;
  }

  const totalEvents = thread?.events.length ?? 0;
  const renderedRowCount =
    visibleSettledRows.length +
    (atLiveTail
      ? (liveTail.mergedActivity ? 1 : 0) + liveTail.draftRows.length + optimisticMessages.length
      : 0);

  return (
    <div
      ref={contentRef}
      data-testid="thread-items"
      data-event-count={totalEvents}
      data-rendered-rows={renderedRowCount}
      data-window-start={effectiveStart}
      data-window-end={effectiveEnd}
      data-has-more-history={thread?.hasMoreHistory ? "true" : "false"}
      className="relative flex flex-col gap-5"
    >
      {hasFoldedHistory ? (
        <div className="flex justify-center">
          <button
            type="button"
            data-testid="show-earlier-messages"
            onClick={onRevealCleared}
            className="touch-target state-transition rounded-full border border-[var(--border-subtle)] bg-[var(--surface-elevated)] px-4 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
          >
            Show earlier messages
          </button>
        </div>
      ) : null}

      <SettledRowList
        rows={visibleSettledRows}
        unreadDividerRowKey={unreadDividerRowKey}
        activeSearchRowKey={searchTarget?.rowKey ?? null}
        highlightedRowKey={highlightedRowKey}
        backendId={backendId}
        origin={origin}
        artifacts={settledResult.artifacts}
        pendingApprovals={pendingApprovals}
        openQuestions={openQuestions}
        canApprove={canApprove}
        canSend={canSend}
        replyTargetQuestionId={replyTargetQuestionId}
        onOpenArtifact={onOpenArtifact}
        onReviseDraft={canSend ? handleReviseDraft : undefined}
        cardActions={cardActions}
        onQuote={onQuote}
        onDeleteMessage={onDeleteMessage}
        onBindQuestionToComposer={onBindQuestionToComposer}
        onUnauthorized={onUnauthorized}
      />

      {atLiveTail && liveTail.mergedActivity ? (
        <Suspense fallback={null}>
          <ActivityLine
            row={liveTail.mergedActivity}
            artifacts={settledResult.artifacts}
            onOpenArtifact={onOpenArtifact}
          />
        </Suspense>
      ) : null}

      {atLiveTail
        ? liveTail.draftRows.map((draftRow) => (
            <MessageRowView
              key={draftRow.key}
              row={draftRow}
              backendId={backendId}
              origin={origin}
              onOpenArtifact={onOpenArtifact}
            />
          ))
        : null}

      {atLiveTail
        ? optimisticMessages.map((item) => (
            <OptimisticMessageRowView
              key={item.idempotencyKey}
              item={item}
              onRetry={handleRetryOptimistic}
              onEdit={handleEditOptimistic}
              onDismiss={handleDismissOptimistic}
            />
          ))
        : null}

      {atLiveTail && waitingRunStartedAt !== null ? (
        <WaitingIndicator startedAt={waitingRunStartedAt} />
      ) : null}

      {selectionQuote && onQuote ? (
        <button
          type="button"
          data-testid="selection-quote-button"
          aria-label="Quote selection"
          onPointerDown={(event) => event.preventDefault()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            const quoted = selectionQuote.text;
            setSelectionQuote(null);
            window.getSelection()?.removeAllRanges();
            onQuote(quoted);
          }}
          style={{ top: `${selectionQuote.top}px`, left: `${selectionQuote.left}px` }}
          className="touch-target state-transition absolute z-20 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface-composer)] px-3.5 text-xs font-medium text-[var(--text-primary)] [box-shadow:var(--shadow-float)] hover:bg-[var(--surface-subtle)]"
        >
          <QuoteIcon size={14} />
          <span>Quote</span>
        </button>
      ) : null}
    </div>
  );
});
