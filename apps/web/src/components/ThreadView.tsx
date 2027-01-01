import type {
  ApprovalRequest,
  MessageFeedbackRequest,
  MessageResolutionRequest,
  QuestionRequest,
  SessionSummary,
} from "@unharness/protocol";
import {
  Fragment,
  lazy,
  memo,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { MessageJumpTarget } from "../lib/markdown";
import { formatMessageDeepLinkPath } from "../lib/router";
import { getStoredRunTelemetry, subscribeRunTelemetry } from "../lib/theme";
import {
  formatDayDividerLabel,
  getLocalDayKey,
  getWaitingRunStartedAt,
  resolveActiveProviderWait,
} from "../lib/thread-ergonomics";
import {
  type ActivityRow,
  type ArtifactRef,
  buildLiveTail,
  buildSettledTimeline,
  getRowTimestamp,
  type RunTelemetry,
  type SettledTimelineResult,
  type TimelineRow,
} from "../lib/timeline";
import { focusComposerAtEnd, useArtifactCardActions } from "../lib/useArtifactCardActions";
import {
  MAX_RENDERED_ROWS,
  type ThreadSearchTarget,
  useThreadScrollWindow,
} from "../lib/useThreadScrollWindow";
import type { MessageSpeechCommand, MessageSpeechState } from "../lib/voice-tts";
import type { ThreadState } from "../state/reducer";
import { useAppStore } from "../state/store";
import type { CardActionHandlers } from "./CardArtifactView";
import { QuoteIcon } from "./Icons";
import type { OpenArtifactFn } from "./InlineArtifactPreview";
import { MessageRowView } from "./ThreadMessageRows";

export { MAX_RENDERED_ROWS, type ThreadSearchTarget };

const MarkerRowView = lazy(() =>
  import("./ThreadTailRows").then((m) => ({ default: m.MarkerRowView })),
);
const OptimisticMessageRowView = lazy(() =>
  import("./ThreadTailRows").then((m) => ({ default: m.OptimisticMessageRowView })),
);
const ProviderWaitLine = lazy(() =>
  import("./ThreadTailRows").then((m) => ({ default: m.ProviderWaitLine })),
);
const SessionErrorNotice = lazy(() =>
  import("./ThreadTailRows").then((m) => ({ default: m.SessionErrorNotice })),
);
const WaitingIndicator = lazy(() =>
  import("./ThreadTailRows").then((m) => ({ default: m.WaitingIndicator })),
);

const ActivityLine = lazy(() =>
  import("./ActivityLine").then((m) => ({ default: m.ActivityLine })),
);
const ApprovalCard = lazy(() =>
  import("./ApprovalCard").then((m) => ({ default: m.ApprovalCard })),
);
const CollapsedApprovalRow = lazy(() =>
  import("./CollapsedApprovalRow").then((m) => ({ default: m.CollapsedApprovalRow })),
);
const QuestionCard = lazy(() =>
  import("./QuestionCard").then((m) => ({ default: m.QuestionCard })),
);
const CollapsedQuestionRow = lazy(() =>
  import("./QuestionCard").then((m) => ({ default: m.CollapsedQuestionRow })),
);

export const SCRIPT_START_MARK = "unharness:script-start";
export const FIRST_THREAD_PAINT_MARK = "unharness:first-thread-paint";
export const COLD_START_MEASURE = "unharness:cold-start-to-first-paint";

let coldStartMeasured = false;

export interface ThreadViewProps {
  backendId: string;
  origin: string;
  sessionId: string;
  session: SessionSummary | undefined;
  thread: ThreadState | undefined;
  settledResult?: SettledTimelineResult;
  detachedHistory?: boolean;
  searchQuery?: string;
  searchTarget?: ThreadSearchTarget | null;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
  canApprove?: boolean;
  canSend?: boolean;
  canDismissQuestion?: boolean;
  canRetryWait?: boolean;
  canStop?: boolean;
  replyTargetQuestionId?: string | null;
  clearedThroughSeq?: number;
  scrollContainerRef: RefObject<HTMLElement | null>;
  /** Monotonically incremented whenever the user sends a message to this session; forces pin-to-bottom. */
  scrollToBottomSeq?: number;
  onRevealCleared?: () => void;
  onOpenArtifact?: OpenArtifactFn;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onFeedbackMessage?: (messageId: string, body: MessageFeedbackRequest) => Promise<void> | void;
  onResolveMessage?: (messageId: string, body: MessageResolutionRequest) => Promise<void> | void;
  speechState?: MessageSpeechState;
  onSpeechCommand?: (messageId: string, command: MessageSpeechCommand) => void;
  onInspectRun?: (run: RunTelemetry) => void;
  onRetryWait?: (runId?: string) => Promise<void> | void;
  onStopWait?: (runId?: string) => Promise<void> | void;
  onBindQuestionToComposer?: (question: QuestionRequest) => void;
  /** Reports when a pending approval card becomes fully visible in, or leaves, the thread viewport. */
  onApprovalInViewChange?: (approvalId: string, inView: boolean) => void;
  /** Reports when an open question card becomes visible in, or leaves, the thread viewport. */
  onQuestionInViewChange?: (questionId: string, inView: boolean) => void;
  /** Reports the jump-to-latest action while it applies, null otherwise (Shell renders the floating button). */
  onJumpToLatestChange?: (jump: (() => void) | null) => void;
  dismissUnreadRef?: RefObject<(() => boolean) | null>;
  onJumpToMessage?: (target: MessageJumpTarget) => void;
  onUnauthorized?: () => void;
}

/** Just under 1 for approvals so desktop hides the Dock shortcut only when the full card is on screen. */
const APPROVAL_IN_VIEW_RATIO = 0.98;
/** Relaxed threshold for questions so slight scrolling never flickers a duplicate Dock row. */
const QUESTION_IN_VIEW_RATIO = 0.25;

function isCardEntryInView(
  entry: IntersectionObserverEntry | undefined,
  minRatio: number,
): boolean {
  if (!entry?.isIntersecting) return false;
  if (entry.intersectionRatio >= minRatio) return true;
  // When a tall card exceeds the thread viewport height, ratio can stay small even when
  // the card fills the viewport. Treat it as in view if it covers a meaningful slice of viewport.
  const rootHeight = entry.rootBounds?.height ?? 0;
  return (
    rootHeight > 0 &&
    entry.boundingClientRect.height > rootHeight &&
    entry.intersectionRect.height >= rootHeight * minRatio
  );
}

const SettledRowList = memo(function SettledRowList({
  rows,
  unreadDividerRowKey,
  activeSearchRowKey,
  highlightedRowKey,
  backendId,
  homeBackendId,
  sessionId,
  origin,
  artifacts,
  pendingApprovals,
  openQuestions,
  canApprove,
  canSend,
  canDismissQuestion,
  replyTargetQuestionId,
  onOpenArtifact,
  onReviseDraft,
  cardActions,
  onQuote,
  onDeleteMessage,
  onFeedbackMessage,
  onResolveMessage,
  speechState,
  onSpeechCommand,
  showRunTelemetry,
  onInspectRun,
  onBindQuestionToComposer,
  onApprovalInViewChange,
  onQuestionInViewChange,
  onJumpToMessage,
  onUnauthorized,
}: {
  rows: readonly TimelineRow[];
  unreadDividerRowKey: string | null;
  activeSearchRowKey: string | null;
  highlightedRowKey: string | null;
  backendId: string;
  homeBackendId: string | null;
  sessionId: string;
  origin: string;
  artifacts: Record<string, ArtifactRef>;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
  canApprove: boolean;
  canSend: boolean;
  canDismissQuestion: boolean;
  replyTargetQuestionId: string | null;
  onOpenArtifact?: OpenArtifactFn;
  onReviseDraft?: (artifact: ArtifactRef) => void;
  cardActions?: CardActionHandlers;
  onQuote?: (text: string) => void;
  onDeleteMessage?: (messageId: string) => Promise<void> | void;
  onFeedbackMessage?: (messageId: string, body: MessageFeedbackRequest) => Promise<void> | void;
  onResolveMessage?: (messageId: string, body: MessageResolutionRequest) => Promise<void> | void;
  speechState?: MessageSpeechState;
  onSpeechCommand?: (messageId: string, command: MessageSpeechCommand) => void;
  showRunTelemetry?: boolean;
  onInspectRun?: (run: RunTelemetry) => void;
  onBindQuestionToComposer?: (question: QuestionRequest) => void;
  onApprovalInViewChange?: (approvalId: string, inView: boolean) => void;
  onQuestionInViewChange?: (questionId: string, inView: boolean) => void;
  onJumpToMessage?: (target: MessageJumpTarget) => void;
  onUnauthorized?: () => void;
}) {
  let prevDayKey: string | null = null;
  const seenOpenCardKeysRef = useRef<Set<string>>(new Set());
  const observeApprovalRow = useCallback(
    (row: HTMLDivElement) => {
      const approvalId = row.dataset.approvalId;
      if (!approvalId || !onApprovalInViewChange) return;
      const observer = new IntersectionObserver(
        (entries) => {
          onApprovalInViewChange(
            approvalId,
            isCardEntryInView(entries.at(-1), APPROVAL_IN_VIEW_RATIO),
          );
        },
        {
          root: row.closest('[data-region="thread"]'),
          threshold: [0, 0.5, APPROVAL_IN_VIEW_RATIO],
        },
      );
      observer.observe(row);
      return () => {
        observer.disconnect();
        onApprovalInViewChange(approvalId, false);
      };
    },
    [onApprovalInViewChange],
  );
  const observeQuestionRow = useCallback(
    (row: HTMLDivElement) => {
      const questionId = row.dataset.questionId;
      if (!questionId || !onQuestionInViewChange) return;
      const observer = new IntersectionObserver(
        (entries) => {
          onQuestionInViewChange(
            questionId,
            isCardEntryInView(entries.at(-1), QUESTION_IN_VIEW_RATIO),
          );
        },
        {
          root: row.closest('[data-region="thread"]'),
          threshold: [0, QUESTION_IN_VIEW_RATIO, 0.5],
        },
      );
      observer.observe(row);
      return () => {
        observer.disconnect();
        onQuestionInViewChange(questionId, false);
      };
    },
    [onQuestionInViewChange],
  );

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
                className="pointer-events-none select-none -my-[calc(var(--thread-row-gap)/2)] flex h-0 items-center gap-3 text-[11px] font-medium leading-none text-[var(--accent)]"
              >
                <span className="h-px flex-1 bg-[var(--accent)]/40" />
                <span>Unread</span>
                <span className="h-px flex-1 bg-[var(--accent)]/40" />
              </div>
            ) : null}
            {row.kind === "marker" ? (
              <Suspense fallback={null}>
                <MarkerRowView row={row} />
              </Suspense>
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
                  ref={observeApprovalRow}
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
                  ref={observeQuestionRow}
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
                      canDismiss={canDismissQuestion}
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
                messageHref={formatMessageDeepLinkPath(
                  sessionId,
                  row.messageId,
                  backendId,
                  homeBackendId,
                )}
                searchActive={isSearchActive}
                searchHighlighted={isSearchHighlighted}
                onOpenArtifact={onOpenArtifact}
                onReviseDraft={onReviseDraft}
                cardActions={cardActions}
                onQuote={onQuote}
                onDeleteMessage={onDeleteMessage}
                onFeedbackMessage={onFeedbackMessage}
                onResolveMessage={onResolveMessage}
                speechPhase={speechState?.messageId === row.messageId ? speechState.phase : "idle"}
                speechRate={speechState?.messageId === row.messageId ? speechState.rate : 1}
                onSpeechCommand={onSpeechCommand}
                showRunTelemetry={showRunTelemetry}
                onInspectRun={onInspectRun}
                onJumpToMessage={onJumpToMessage}
              />
            )}
          </Fragment>
        );
      })}
    </>
  );
});

export const ThreadView = memo(function ThreadView({
  backendId,
  origin,
  sessionId,
  session,
  thread,
  settledResult: providedSettledResult,
  detachedHistory = false,
  searchQuery = "",
  searchTarget = null,
  pendingApprovals,
  openQuestions,
  canApprove = false,
  canSend = false,
  canDismissQuestion = false,
  canRetryWait = false,
  canStop = false,
  replyTargetQuestionId = null,
  clearedThroughSeq = 0,
  scrollContainerRef,
  scrollToBottomSeq = 0,
  onRevealCleared,
  onOpenArtifact,
  onQuote,
  onDeleteMessage,
  onFeedbackMessage,
  onResolveMessage,
  speechState,
  onSpeechCommand,
  onInspectRun,
  onRetryWait,
  onStopWait,
  onBindQuestionToComposer,
  onApprovalInViewChange,
  onQuestionInViewChange,
  onJumpToLatestChange,
  dismissUnreadRef,
  onJumpToMessage,
  onUnauthorized,
}: ThreadViewProps) {
  const homeBackendId = useAppStore((s) => s.homeBackendId);
  const showRunTelemetry = useSyncExternalStore(
    subscribeRunTelemetry,
    getStoredRunTelemetry,
    getStoredRunTelemetry,
  );

  const [selectionQuote, setSelectionQuote] = useState<{
    text: string;
    top: number;
    left: number;
  } | null>(null);

  const recordedColdStartRef = useRef(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const searchHighlightModRef = useRef<typeof import("../lib/search-highlight") | null>(null);

  // 1. Build settled timeline from durable events only (memoized independent of live deltas).
  const settledResult = useMemo(
    () =>
      providedSettledResult ?? buildSettledTimeline(thread?.events ?? [], thread?.messageStatuses),
    [providedSettledResult, thread?.events, thread?.messageStatuses],
  );

  const hasLiveDrafts = !detachedHistory && thread ? Object.keys(thread.drafts).length > 0 : false;
  const hasLiveToolProgress =
    !detachedHistory && thread ? Object.keys(thread.toolProgress).length > 0 : false;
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
      !detachedHistory && clearedThroughSeq > 0
        ? allSettledRows.filter((row) => row.endSeq > clearedThroughSeq)
        : allSettledRows,
    [allSettledRows, clearedThroughSeq, detachedHistory],
  );

  // 2. Build live tail (recomputed on rAF delta flushes without touching settled rows).
  const liveTail = useMemo(
    () =>
      !detachedHistory && thread
        ? buildLiveTail(thread.drafts, thread.toolProgress, trailingActivityForMerge)
        : { mergedActivity: null, draftRows: [] },
    [detachedHistory, thread, trailingActivityForMerge],
  );

  const optimisticMessages = useMemo(() => {
    if (detachedHistory) return [];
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
        opt.status !== "elsewhere" &&
        !settledKeys.has(opt.idempotencyKey) &&
        (opt.messageId === undefined || !settledIds.has(opt.messageId)),
    );
  }, [detachedHistory, settledResult.rows, thread?.optimisticMessages]);

  const activeProviderWait = useMemo(
    () => (detachedHistory ? null : resolveActiveProviderWait(thread, session)),
    [detachedHistory, session, thread],
  );
  const sessionError = detachedHistory ? null : (session?.error ?? null);

  const waitingRunStartedAt = useMemo(
    () =>
      detachedHistory || activeProviderWait !== null
        ? null
        : getWaitingRunStartedAt({
            thread,
            sessionId,
            settledResult,
            liveTail,
            pendingApprovals,
            openQuestions,
          }),
    [
      activeProviderWait,
      detachedHistory,
      liveTail,
      openQuestions,
      pendingApprovals,
      sessionId,
      settledResult,
      thread,
    ],
  );

  const handleSessionReset = useCallback(() => {
    setSelectionQuote(null);
  }, []);

  const {
    effectiveStart,
    effectiveEnd,
    atLiveTail,
    visibleSettledRows,
    unreadDividerRowKey,
    highlightedRowKey,
    hasVisibleContent,
  } = useThreadScrollWindow({
    backendId,
    origin,
    sessionId,
    session,
    thread: detachedHistory ? undefined : thread,
    allSettledRows,
    settledRows,
    hasFoldedHistory,
    liveTail,
    optimisticMessages,
    waitingRunStartedAt,
    pendingApprovals,
    openQuestions,
    searchTarget,
    scrollContainerRef,
    contentRef,
    scrollToBottomSeq,
    onRevealCleared,
    onJumpToLatestChange,
    onSessionReset: handleSessionReset,
    dismissUnreadRef,
  });

  const handleRetryOptimistic = useCallback(
    (idempotencyKey: string) => {
      void import("../lib/outbox").then(({ retryFailedOptimisticMessage }) =>
        retryFailedOptimisticMessage({
          backendId,
          origin,
          sessionId,
          idempotencyKey,
          onUnauthorized,
        }),
      );
    },
    [backendId, onUnauthorized, origin, sessionId],
  );

  const handleEditOptimistic = useCallback(
    (idempotencyKey: string) => {
      void import("../lib/outbox").then(({ editFailedOptimisticMessage }) => {
        if (editFailedOptimisticMessage(backendId, sessionId, idempotencyKey)) {
          focusComposerAtEnd();
        }
      });
    },
    [backendId, sessionId],
  );

  const handleDismissOptimistic = useCallback(
    (idempotencyKey: string) => {
      void import("../lib/outbox").then(({ discardFailedOptimisticMessage }) =>
        discardFailedOptimisticMessage(backendId, sessionId, idempotencyKey),
      );
    },
    [backendId, sessionId],
  );

  const { handleReviseDraft, cardActions } = useArtifactCardActions({
    backendId,
    sessionId,
    artifacts: settledResult.artifacts,
    canSend,
    onOpenArtifact,
  });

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

    document.addEventListener("selectionchange", syncSelectionQuote);
    document.addEventListener("pointerup", syncSelectionQuote);
    document.addEventListener("keyup", syncSelectionQuote);
    return () => {
      document.removeEventListener("selectionchange", syncSelectionQuote);
      document.removeEventListener("pointerup", syncSelectionQuote);
      document.removeEventListener("keyup", syncSelectionQuote);
    };
  }, [onQuote]);

  useEffect(() => {
    if (selectionQuote === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setSelectionQuote(null);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [selectionQuote]);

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

  if (!hasVisibleContent && activeProviderWait === null && sessionError === null) {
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
      data-has-more-history={!detachedHistory && thread?.hasMoreHistory ? "true" : "false"}
      data-detached-history={detachedHistory ? "true" : "false"}
      className="relative flex flex-col gap-[var(--thread-row-gap)]"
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
        homeBackendId={homeBackendId}
        sessionId={sessionId}
        origin={origin}
        artifacts={settledResult.artifacts}
        pendingApprovals={pendingApprovals}
        openQuestions={openQuestions}
        canApprove={canApprove}
        canSend={canSend}
        canDismissQuestion={canDismissQuestion}
        replyTargetQuestionId={replyTargetQuestionId}
        onOpenArtifact={onOpenArtifact}
        onReviseDraft={canSend ? handleReviseDraft : undefined}
        cardActions={cardActions}
        onQuote={onQuote}
        onDeleteMessage={onDeleteMessage}
        onFeedbackMessage={onFeedbackMessage}
        onResolveMessage={onResolveMessage}
        speechState={speechState}
        onSpeechCommand={onSpeechCommand}
        showRunTelemetry={showRunTelemetry}
        onInspectRun={onInspectRun}
        onBindQuestionToComposer={onBindQuestionToComposer}
        onApprovalInViewChange={onApprovalInViewChange}
        onQuestionInViewChange={onQuestionInViewChange}
        onJumpToMessage={onJumpToMessage}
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

      {atLiveTail && optimisticMessages.length > 0 ? (
        <Suspense fallback={null}>
          {optimisticMessages.map((item) => (
            <OptimisticMessageRowView
              key={item.idempotencyKey}
              item={item}
              onRetry={handleRetryOptimistic}
              onEdit={handleEditOptimistic}
              onDismiss={handleDismissOptimistic}
            />
          ))}
        </Suspense>
      ) : null}

      {atLiveTail && activeProviderWait !== null ? (
        <Suspense fallback={null}>
          <ProviderWaitLine
            wait={activeProviderWait.wait}
            canRetry={canRetryWait}
            canStop={canStop}
            onRetry={onRetryWait ? () => onRetryWait(activeProviderWait.runId) : undefined}
            onStop={onStopWait ? () => onStopWait(activeProviderWait.runId) : undefined}
          />
        </Suspense>
      ) : atLiveTail && waitingRunStartedAt !== null ? (
        <Suspense fallback={null}>
          <WaitingIndicator startedAt={waitingRunStartedAt} />
        </Suspense>
      ) : null}

      {atLiveTail && sessionError !== null ? (
        <Suspense fallback={null}>
          <SessionErrorNotice error={sessionError} />
        </Suspense>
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
