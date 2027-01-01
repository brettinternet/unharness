import type { ApprovalRequest, QuestionRequest, SessionSummary } from "@unharness/protocol";
import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  MAX_IN_MEMORY_TAIL_EVENTS,
  MAX_PERSISTED_THREAD_EVENTS,
  type OptimisticMessage,
  type ThreadState,
} from "../state/reducer";
import { useAppStore } from "../state/store";
import type { LiveTailResult, TimelineRow } from "./timeline";

/** Maximum settled timeline rows kept in the DOM at once (`docs/architecture.md` §4). */
export const MAX_RENDERED_ROWS = 80;
const WINDOW_STEP = 30;
const HISTORY_PAGE_LIMIT = 100;
const TOP_PAGING_THRESHOLD_PX = 240;
const BOTTOM_PAGING_THRESHOLD_PX = 240;
/** Distance from bottom within which scrolling back down magnetically re-engages bottom pinning. */
export const PIN_REENGAGE_THRESHOLD_PX = 40;
/** Distance from bottom that an upward scroll must cross to break bottom pinning and reveal Jump-to-Latest. */
export const UNPIN_THRESHOLD_PX = 80;
/** Cumulative vertical touch movement required before treating a touch as an intentional scroll drag rather than tap jitter. */
const TOUCH_SCROLL_UP_THRESHOLD_PX = 10;
const USER_SCROLL_UP_WINDOW_MS = 160;
/** Window during which an opening disclosure (including CSS grid transitions) guides scroll follow. */
const DISCLOSURE_FOLLOW_WINDOW_MS = 450;
export const DISCLOSURE_TOP_PADDING_PX = 12;
const READ_CURSOR_DEBOUNCE_MS = 120;
const SEARCH_HIGHLIGHT_MS = 1800;

export interface ScrollPinInput {
  pinned: boolean;
  atLiveTail: boolean;
  currentTop: number;
  lastScrollTop: number;
  clientHeight: number;
  lastClientHeight: number;
  scrollHeight: number;
  lastScrollHeight: number;
  containerResizePending: boolean;
  userScrollingUp: boolean;
}

export interface ScrollPinDecision {
  pinned: boolean;
  shouldRepin: boolean;
}

export function evaluateScrollPinState(input: ScrollPinInput): ScrollPinDecision {
  const {
    pinned,
    atLiveTail,
    currentTop,
    lastScrollTop,
    clientHeight,
    lastClientHeight,
    scrollHeight,
    lastScrollHeight,
    containerResizePending,
    userScrollingUp,
  } = input;

  const distFromBottom = Math.max(0, scrollHeight - currentTop - clientHeight);
  const clientHeightChanged = Math.abs(clientHeight - lastClientHeight) > 0.5;
  const scrollHeightChanged = Math.abs(scrollHeight - lastScrollHeight) > 0.5;
  const scrolledUp = currentTop < lastScrollTop - 2;

  if (!atLiveTail) return { pinned: false, shouldRepin: false };

  // Viewport, composer, or dock resize while pinned must never unpin or flash Jump-to-Latest.
  if ((containerResizePending || clientHeightChanged) && !userScrollingUp) {
    if (pinned) return { pinned: true, shouldRepin: true };
    return { pinned: distFromBottom <= PIN_REENGAGE_THRESHOLD_PX, shouldRepin: false };
  }

  // Content height changed while pinned (settled row shrank & clamped, or grew before ResizeObserver).
  if (pinned && scrollHeightChanged) {
    if (distFromBottom <= 2) return { pinned: true, shouldRepin: false };
    if (!scrolledUp && !userScrollingUp) return { pinned: true, shouldRepin: true };
  }

  if (pinned) {
    return {
      pinned: !(scrolledUp && distFromBottom > UNPIN_THRESHOLD_PX),
      shouldRepin: false,
    };
  }

  return { pinned: distFromBottom <= PIN_REENGAGE_THRESHOLD_PX, shouldRepin: false };
}

export interface DisclosureFollowInput {
  currentTop: number;
  clientHeight: number;
  scrollHeight: number;
  /** Disclosure element's top edge relative to the scroll container's visible top edge. */
  elementTop: number;
}

export interface DisclosureFollowResult {
  targetScrollTop: number;
  pinned: boolean;
}

/**
 * Compute the scroll position when a disclosure opens while pinned to latest:
 * follows growth to the bottom so newly opened content stays above the composer,
 * clamped so the disclosure's own header never scrolls off the top of the viewport.
 */
export function computeDisclosureFollowScroll(
  input: DisclosureFollowInput,
): DisclosureFollowResult {
  const { currentTop, clientHeight, scrollHeight, elementTop } = input;
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const maxTopForHeader = Math.max(
    currentTop,
    Math.min(maxScrollTop, currentTop + elementTop - DISCLOSURE_TOP_PADDING_PX),
  );
  const targetScrollTop = Math.max(0, Math.min(maxScrollTop, maxTopForHeader));
  const distFromBottom = Math.max(0, scrollHeight - targetScrollTop - clientHeight);
  return {
    targetScrollTop,
    pinned: distFromBottom <= PIN_REENGAGE_THRESHOLD_PX,
  };
}

function resolveDisclosureContainer(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;

  const summary = target.closest("summary");
  if (summary) {
    const details = summary.parentElement;
    if (details instanceof HTMLDetailsElement && !details.open) {
      return details;
    }
    return null;
  }

  const button = target.closest<HTMLElement>('[aria-expanded="false"]:not([aria-haspopup])');
  if (
    !button ||
    button.hasAttribute("disabled") ||
    button.getAttribute("aria-disabled") === "true"
  ) {
    return null;
  }

  return button.parentElement ?? button;
}

export interface ThreadSearchTarget {
  rowKey: string;
  seq: number;
}

interface ScrollAnchor {
  rowKey: string;
  topOffset: number;
}

function isDocumentFocused(doc: Document): boolean {
  if (doc.visibilityState === "hidden") return false;
  return typeof doc.hasFocus === "function" ? doc.hasFocus() : true;
}

export type UnreadDividerAction =
  | {
      type: "session_reset";
    }
  | {
      type: "session_land";
      readSeq: number;
      lastSeq: number;
      hasUnreadRow: boolean;
    }
  | {
      type: "message_sent";
    }
  | {
      type: "dismiss";
    }
  | {
      type: "focus_return";
      readSeq: number;
      lastSeq: number;
    }
  | {
      type: "events_arrived";
      readSeq: number;
      prevLastSeq: number;
      nextLastSeq: number;
      isFocused: boolean;
    };

export function reduceUnreadDividerAfterSeq(
  current: number | null,
  action: UnreadDividerAction,
): number | null {
  switch (action.type) {
    case "session_reset":
    case "message_sent":
    case "dismiss":
      return null;
    case "session_land":
      return action.readSeq < action.lastSeq && action.hasUnreadRow ? action.readSeq : null;
    case "focus_return":
      if (current === null) return null;
      return action.readSeq >= action.lastSeq ? null : current;
    case "events_arrived":
      if (action.nextLastSeq <= action.prevLastSeq) return current;
      if (action.isFocused) return current;
      return action.readSeq < action.nextLastSeq ? action.readSeq : current;
  }
}

export function isUnreadDividerCandidate(row: TimelineRow): boolean {
  switch (row.kind) {
    case "message":
      return row.role !== "user";
    case "approval":
    case "question":
      return true;
    case "marker":
    case "activity":
      return false;
  }
}

export function findFirstUnreadRowIndex(rows: readonly TimelineRow[], afterSeq: number): number {
  return rows.findIndex((row) => isUnreadDividerCandidate(row) && row.startSeq > afterSeq);
}

function getLastUnreadCandidateSeq(rows: readonly TimelineRow[]): number {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i];
    if (row && isUnreadDividerCandidate(row)) {
      return row.startSeq;
    }
  }
  return 0;
}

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

export interface UseThreadScrollWindowOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  session: SessionSummary | undefined;
  thread: ThreadState | undefined;
  allSettledRows: readonly TimelineRow[];
  settledRows: readonly TimelineRow[];
  hasFoldedHistory: boolean;
  liveTail: LiveTailResult;
  optimisticMessages: readonly OptimisticMessage[];
  waitingRunStartedAt: string | null;
  pendingApprovals?: Readonly<Record<string, ApprovalRequest>>;
  openQuestions?: Readonly<Record<string, QuestionRequest>>;
  searchTarget: ThreadSearchTarget | null;
  scrollContainerRef: RefObject<HTMLElement | null>;
  contentRef: RefObject<HTMLDivElement | null>;
  scrollToBottomSeq: number;
  onRevealCleared?: () => void;
  onJumpToLatestChange?: (jump: (() => void) | null) => void;
  onSessionReset?: () => void;
  dismissUnreadRef?: RefObject<(() => boolean) | null>;
}

export interface UseThreadScrollWindowResult {
  effectiveStart: number;
  effectiveEnd: number;
  atLiveTail: boolean;
  visibleSettledRows: readonly TimelineRow[];
  unreadDividerRowKey: string | null;
  highlightedRowKey: string | null;
  hasVisibleContent: boolean;
}

export function useThreadScrollWindow({
  backendId,
  origin,
  sessionId,
  session,
  thread,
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
  onSessionReset,
  dismissUnreadRef,
}: UseThreadScrollWindowOptions): UseThreadScrollWindowResult {
  const prependThreadHistory = useAppStore((s) => s.prependThreadHistory);
  const trimThreadToTail = useAppStore((s) => s.trimThreadToTail);

  const [windowRange, setWindowRange] = useState<{ start: number; end: number } | null>(null);
  const [unreadDividerAfterSeq, setUnreadDividerAfterSeq] = useState<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [highlightedRowKey, setHighlightedRowKey] = useState<string | null>(null);

  const landedSessionKeyRef = useRef<string | null>(null);
  const pendingUnreadScrollRef = useRef(false);
  const pinnedToBottomRef = useRef(true);
  const atLiveTailRef = useRef(true);
  const programmaticTargetScrollTopRef = useRef<number | null>(null);
  const lastScrollTopRef = useRef(0);
  const lastClientHeightRef = useRef(0);
  const lastScrollHeightRef = useRef(0);
  const userScrollingUpRef = useRef(false);
  const scrollbarDraggingRef = useRef(false);
  const userScrollUpTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const lastTouchYRef = useRef<number | null>(null);
  const touchDragActiveRef = useRef(false);
  const activeDisclosureRef = useRef<HTMLElement | null>(null);
  const activeDisclosureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disclosureFollowRafRef = useRef<number | null>(null);
  const containerResizeRafRef = useRef<number | null>(null);
  const lastScrollToBottomSeqRef = useRef(scrollToBottomSeq);
  const anchorRef = useRef<ScrollAnchor | null>(null);
  const skipAnchorRestoreOnceRef = useRef(false);
  const historyLoadingRef = useRef(false);
  const lastSentReadSeqRef = useRef(0);
  const readTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightSourceRef = useRef<"search" | "open_target" | null>(null);
  const lastSearchJumpSeqRef = useRef(0);
  const pendingSearchJumpRef = useRef<ThreadSearchTarget | null>(null);
  const openTargetHistoryKeyRef = useRef<string | null>(null);
  const prevLastSeqRef = useRef<number | null>(null);
  const onSessionResetRef = useRef(onSessionReset);
  onSessionResetRef.current = onSessionReset;

  const sessionKey = `${backendId}:${sessionId}`;
  const effectiveLastSeq = session ? Math.max(session.last_seq, thread?.lastSeq ?? 0) : 0;
  const lastUnreadCandidateSeq = useMemo(
    () => getLastUnreadCandidateSeq(settledRows),
    [settledRows],
  );
  const sessionSeqRef = useRef<{ readSeq: number; lastSeq: number } | null>(null);
  sessionSeqRef.current = session
    ? { readSeq: session.read_seq, lastSeq: lastUnreadCandidateSeq }
    : null;

  // Track prepended history so windowRange shifts cleanly without jumping.
  const prevHistoryMetaRef = useRef<{ sessionKey: string; firstSeq: number; rowCount: number }>({
    sessionKey,
    firstSeq: settledRows[0]?.startSeq ?? 0,
    rowCount: settledRows.length,
  });

  const clearUserScrollUp = useCallback(() => {
    userScrollingUpRef.current = false;
    if (userScrollUpTimerRef.current !== null) {
      clearTimeout(userScrollUpTimerRef.current);
      userScrollUpTimerRef.current = null;
    }
  }, []);

  const clearActiveDisclosure = useCallback(() => {
    activeDisclosureRef.current = null;
    if (activeDisclosureTimerRef.current !== null) {
      clearTimeout(activeDisclosureTimerRef.current);
      activeDisclosureTimerRef.current = null;
    }
    if (disclosureFollowRafRef.current !== null) {
      cancelAnimationFrame(disclosureFollowRafRef.current);
      disclosureFollowRafRef.current = null;
    }
  }, []);

  const clearRowHighlight = useCallback(() => {
    highlightSourceRef.current = null;
    setHighlightedRowKey(null);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  const flashRowHighlight = useCallback((rowKey: string, source: "search" | "open_target") => {
    highlightSourceRef.current = source;
    setHighlightedRowKey(rowKey);
    if (highlightTimerRef.current !== null) {
      clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = setTimeout(() => {
      highlightTimerRef.current = null;
      highlightSourceRef.current = null;
      setHighlightedRowKey((prev) => (prev === rowKey ? null : prev));
    }, SEARCH_HIGHLIGHT_MS);
  }, []);

  const markUserScrollUp = useCallback(() => {
    clearActiveDisclosure();
    userScrollingUpRef.current = true;
    if (userScrollUpTimerRef.current !== null) {
      clearTimeout(userScrollUpTimerRef.current);
    }
    userScrollUpTimerRef.current = setTimeout(() => {
      userScrollUpTimerRef.current = null;
      userScrollingUpRef.current = false;
    }, USER_SCROLL_UP_WINDOW_MS);
  }, [clearActiveDisclosure]);

  // Reset per-session view state synchronously in useLayoutEffect (before landing effect) when switching sessions.
  useLayoutEffect(() => {
    landedSessionKeyRef.current = null;
    prevLastSeqRef.current = null;
    pendingUnreadScrollRef.current = false;
    pinnedToBottomRef.current = true;
    scrollbarDraggingRef.current = false;
    touchStartYRef.current = null;
    lastTouchYRef.current = null;
    touchDragActiveRef.current = false;
    clearUserScrollUp();
    clearActiveDisclosure();
    if (containerResizeRafRef.current !== null) {
      cancelAnimationFrame(containerResizeRafRef.current);
      containerResizeRafRef.current = null;
    }
    anchorRef.current = null;
    historyLoadingRef.current = false;
    lastSentReadSeqRef.current = session?.read_seq ?? 0;
    setWindowRange(null);
    setUnreadDividerAfterSeq((current) =>
      reduceUnreadDividerAfterSeq(current, { type: "session_reset" }),
    );
    setShowJumpToLatest(false);
    clearRowHighlight();
    onSessionResetRef.current?.();
    pendingSearchJumpRef.current = null;
    lastSearchJumpSeqRef.current = 0;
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
  atLiveTailRef.current = atLiveTail;

  const visibleSettledRows = useMemo(
    () => settledRows.slice(effectiveStart, effectiveEnd),
    [settledRows, effectiveStart, effectiveEnd],
  );

  // Scroll to target message on deep link (`/s/<session_id>/<message_id>` or `#open=`),
  // shifting the sliding window or paging older history on demand when needed.
  const pendingOpenTarget = useAppStore((state) => state.pendingOpenTarget);
  useEffect(() => {
    if (!pendingOpenTarget || pendingOpenTarget.sessionId !== sessionId) return;
    if (pendingOpenTarget.backendId && pendingOpenTarget.backendId !== backendId) return;
    const { targetId } = pendingOpenTarget;
    if (
      (pendingApprovals && targetId in pendingApprovals) ||
      (openQuestions && targetId in openQuestions)
    ) {
      return;
    }

    const container = scrollContainerRef.current;
    if (container) {
      // A message the backend never accepted is only known by its idempotency key.
      const id = CSS.escape(targetId);
      const el = container.querySelector(
        `[data-message-id="${id}"],[data-idempotency-key="${id}"]`,
      );
      if (el instanceof HTMLElement) {
        pendingUnreadScrollRef.current = false;
        pinnedToBottomRef.current = false;
        el.scrollIntoView({ block: "center" });
        syncScrollMetrics(container, true);
        const distFromBottom =
          container.scrollHeight - container.scrollTop - container.clientHeight;
        const isAtBottom = atLiveTailRef.current && distFromBottom <= PIN_REENGAGE_THRESHOLD_PX;
        pinnedToBottomRef.current = isAtBottom;
        setShowJumpToLatest(!isAtBottom);
        el.setAttribute("data-open-target", "true");
        const rowKey = el.dataset.rowKey;
        if (rowKey) {
          flashRowHighlight(rowKey, "open_target");
        }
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

          const { fetchSessionHistory } = await import("./session-actions");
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
    flashRowHighlight,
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
    const firstUnreadIdx = findFirstUnreadRowIndex(visibleSettledRows, unreadDividerAfterSeq);
    return firstUnreadIdx === -1 ? null : (visibleSettledRows[firstUnreadIdx]?.key ?? null);
  }, [visibleSettledRows, unreadDividerAfterSeq]);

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

    void import("./api")
      .then(({ advanceSessionReadCursor }) =>
        advanceSessionReadCursor(origin, sessionId, targetSeq),
      )
      .catch(() => {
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

  // Explicitly mark the active thread read up to `last_seq` and clear the inline Unread divider (`Esc`).
  const dismissUnread = useCallback((): boolean => {
    if (!session || session.archived) return false;
    const hasDivider = unreadDividerAfterSeq !== null;
    const hasUnread = session.unread_count > 0;
    if (!hasDivider && !hasUnread) return false;

    if (readTimerRef.current !== null) {
      clearTimeout(readTimerRef.current);
      readTimerRef.current = null;
    }
    pendingUnreadScrollRef.current = false;

    if (hasDivider) {
      setUnreadDividerAfterSeq((current) =>
        reduceUnreadDividerAfterSeq(current, { type: "dismiss" }),
      );
    }

    const floorSeq = Math.max(session.read_seq, lastSentReadSeqRef.current);
    if (session.last_seq > floorSeq) {
      const targetSeq = session.last_seq;
      lastSentReadSeqRef.current = targetSeq;
      void import("./api")
        .then(({ advanceSessionReadCursor }) =>
          advanceSessionReadCursor(origin, sessionId, targetSeq),
        )
        .catch(() => {
          if (lastSentReadSeqRef.current === targetSeq) {
            lastSentReadSeqRef.current = session.read_seq;
          }
        });
    }

    return true;
  }, [origin, session, sessionId, unreadDividerAfterSeq]);

  useEffect(() => {
    if (!dismissUnreadRef) return;
    dismissUnreadRef.current = dismissUnread;
    return () => {
      if (dismissUnreadRef.current === dismissUnread) {
        dismissUnreadRef.current = null;
      }
    };
  }, [dismissUnread, dismissUnreadRef]);

  const syncScrollMetrics = useCallback((container: HTMLElement, programmatic = false) => {
    const top = container.scrollTop;
    if (programmatic) programmaticTargetScrollTopRef.current = top;
    lastScrollTopRef.current = top;
    lastClientHeightRef.current = container.clientHeight;
    lastScrollHeightRef.current = container.scrollHeight;
  }, []);

  const pinContainerToBottom = useCallback(
    (container: HTMLElement) => {
      container.scrollTop = container.scrollHeight;
      syncScrollMetrics(container, true);
    },
    [syncScrollMetrics],
  );

  const applyDisclosureFollow = useCallback(
    (container: HTMLElement): boolean => {
      const element = activeDisclosureRef.current;
      if (!element?.isConnected) {
        clearActiveDisclosure();
        return false;
      }

      const containerRect = container.getBoundingClientRect();
      const elRect = element.getBoundingClientRect();
      const next = computeDisclosureFollowScroll({
        currentTop: container.scrollTop,
        clientHeight: container.clientHeight,
        scrollHeight: container.scrollHeight,
        elementTop: elRect.top - containerRect.top,
      });

      if (Math.abs(next.targetScrollTop - container.scrollTop) > 0.5) {
        container.scrollTop = next.targetScrollTop;
        syncScrollMetrics(container, true);
      } else {
        syncScrollMetrics(container);
      }

      const isPinned = atLiveTailRef.current && next.pinned;
      pinnedToBottomRef.current = isPinned;
      setShowJumpToLatest(!isPinned);
      return true;
    },
    [clearActiveDisclosure, syncScrollMetrics],
  );

  const armActiveDisclosure = useCallback(
    (element: HTMLElement, container: HTMLElement) => {
      clearUserScrollUp();
      clearActiveDisclosure();
      activeDisclosureRef.current = element;
      activeDisclosureTimerRef.current = setTimeout(() => {
        activeDisclosureTimerRef.current = null;
        activeDisclosureRef.current = null;
      }, DISCLOSURE_FOLLOW_WINDOW_MS);
      disclosureFollowRafRef.current = requestAnimationFrame(() => {
        disclosureFollowRafRef.current = null;
        if (
          activeDisclosureRef.current !== element ||
          userScrollingUpRef.current ||
          scrollbarDraggingRef.current ||
          touchDragActiveRef.current
        ) {
          return;
        }
        applyDisclosureFollow(container);
      });
    },
    [applyDisclosureFollow, clearActiveDisclosure, clearUserScrollUp],
  );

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
      clearUserScrollUp();
      clearActiveDisclosure();
      if (containerResizeRafRef.current !== null) {
        cancelAnimationFrame(containerResizeRafRef.current);
        containerResizeRafRef.current = null;
      }
    };
  }, [clearActiveDisclosure, clearUserScrollUp]);

  // Scroll to active search match, shifting the sliding window first if needed, and briefly highlight.
  useLayoutEffect(() => {
    if (!searchTarget) {
      pendingSearchJumpRef.current = null;
      if (highlightSourceRef.current === "search") {
        clearRowHighlight();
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
    syncScrollMetrics(container, true);

    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAtBottom = atLiveTail && distFromBottom <= PIN_REENGAGE_THRESHOLD_PX;
    pinnedToBottomRef.current = isAtBottom;
    setShowJumpToLatest(!isAtBottom);

    flashRowHighlight(pending.rowKey, "search");
  }, [
    allSettledRows,
    atLiveTail,
    clearRowHighlight,
    effectiveEnd,
    effectiveStart,
    flashRowHighlight,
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
    prevLastSeqRef.current = lastUnreadCandidateSeq;
    const container = scrollContainerRef.current;

    const hasUnread = session.read_seq < effectiveLastSeq;
    const firstUnreadIdx = hasUnread ? findFirstUnreadRowIndex(settledRows, session.read_seq) : -1;
    const nextDividerAfterSeq = reduceUnreadDividerAfterSeq(null, {
      type: "session_land",
      readSeq: session.read_seq,
      lastSeq: effectiveLastSeq,
      hasUnreadRow: firstUnreadIdx !== -1,
    });
    if (nextDividerAfterSeq !== null) {
      setUnreadDividerAfterSeq(nextDividerAfterSeq);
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

    // Caught up: pin to bottom.
    clearUserScrollUp();
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);
    if (container) {
      pinContainerToBottom(container);
    }
    scheduleReadCursorCheck();
  }, [
    clearUserScrollUp,
    effectiveLastSeq,
    hasVisibleContent,
    lastUnreadCandidateSeq,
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
    syncScrollMetrics(container, true);

    const distFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    const isAtBottom = atLiveTail && distFromBottom <= PIN_REENGAGE_THRESHOLD_PX;
    pinnedToBottomRef.current = isAtBottom;
    setShowJumpToLatest(!isAtBottom);

    scheduleReadCursorCheck();
  }, [
    atLiveTail,
    scheduleReadCursorCheck,
    scrollContainerRef,
    syncScrollMetrics,
    unreadDividerRowKey,
  ]);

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
      syncScrollMetrics(container, true);
    }
  });

  const scheduleContainerResizeRepin = useCallback(
    (container: HTMLElement) => {
      if (containerResizeRafRef.current !== null) {
        cancelAnimationFrame(containerResizeRafRef.current);
      }
      containerResizeRafRef.current = requestAnimationFrame(() => {
        containerResizeRafRef.current = null;
        if (
          !pinnedToBottomRef.current ||
          !atLiveTailRef.current ||
          userScrollingUpRef.current ||
          scrollbarDraggingRef.current
        ) {
          return;
        }
        pinContainerToBottom(container);
      });
    },
    [pinContainerToBottom],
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

    clearUserScrollUp();
    clearActiveDisclosure();
    setWindowRange(null);
    pendingUnreadScrollRef.current = false;
    setUnreadDividerAfterSeq((current) =>
      reduceUnreadDividerAfterSeq(current, { type: "message_sent" }),
    );
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);

    const container = scrollContainerRef.current;
    if (!container) return;
    pinContainerToBottom(container);
    scheduleContainerResizeRepin(container);
  }, [
    clearActiveDisclosure,
    clearUserScrollUp,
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
    if (
      !pinnedToBottomRef.current ||
      !atLiveTail ||
      userScrollingUpRef.current ||
      scrollbarDraggingRef.current
    ) {
      return;
    }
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

  // Keep pinned to bottom when inner content height changes (streaming wraps, content-visibility
  // settling) or the scroll container itself resizes (mobile keyboard open/close, composer resize).
  useEffect(() => {
    const contentEl = contentRef.current;
    const container = scrollContainerRef.current;
    if (!container) return;

    lastClientHeightRef.current = container.clientHeight;
    lastScrollHeightRef.current = container.scrollHeight;
    const repin = (containerResized: boolean, fromVisualViewport = false) => {
      const heightChanged = Math.abs(container.clientHeight - lastClientHeightRef.current) > 0.5;
      if (
        activeDisclosureRef.current !== null &&
        !containerResized &&
        !fromVisualViewport &&
        atLiveTailRef.current &&
        landedSessionKeyRef.current === sessionKey &&
        !scrollbarDraggingRef.current &&
        !userScrollingUpRef.current &&
        !touchDragActiveRef.current
      ) {
        if (applyDisclosureFollow(container)) {
          return;
        }
      }

      if (
        !pinnedToBottomRef.current ||
        !atLiveTailRef.current ||
        landedSessionKeyRef.current !== sessionKey ||
        scrollbarDraggingRef.current ||
        (!containerResized && !fromVisualViewport && userScrollingUpRef.current)
      ) {
        lastClientHeightRef.current = container.clientHeight;
        if (!pinnedToBottomRef.current) {
          lastScrollHeightRef.current = container.scrollHeight;
        }
        return;
      }
      lastClientHeightRef.current = container.clientHeight;
      lastScrollHeightRef.current = container.scrollHeight;
      if (containerResized || fromVisualViewport) {
        // Keep the resize guard armed across the next frame so Shell's visualViewport update
        // or any clamped scroll event settles without unpinning.
        scheduleContainerResizeRepin(container);
        if (fromVisualViewport && !heightChanged) return;
      }
      pinContainerToBottom(container);
    };

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => repin(entries.some((e) => e.target === container)));
    if (contentEl) observer?.observe(contentEl);
    observer?.observe(container);
    const onVvResize = () => repin(false, true);
    const vv = window.visualViewport;
    vv?.addEventListener("resize", onVvResize);
    return () => {
      observer?.disconnect();
      vv?.removeEventListener("resize", onVvResize);
    };
  }, [
    applyDisclosureFollow,
    contentRef,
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

  // Update the inline Unread divider when new unread events arrive while hidden or unfocused.
  useEffect(() => {
    if (landedSessionKeyRef.current !== sessionKey || !session) return;
    const prevLastSeq = prevLastSeqRef.current;
    prevLastSeqRef.current = lastUnreadCandidateSeq;
    if (prevLastSeq === null || lastUnreadCandidateSeq <= prevLastSeq) return;

    const isFocused = typeof document === "undefined" ? true : isDocumentFocused(document);
    const effectiveReadSeq = Math.max(session.read_seq, lastSentReadSeqRef.current);
    setUnreadDividerAfterSeq((current) =>
      reduceUnreadDividerAfterSeq(current, {
        type: "events_arrived",
        readSeq: effectiveReadSeq,
        prevLastSeq,
        nextLastSeq: lastUnreadCandidateSeq,
        isFocused,
      }),
    );
  }, [lastUnreadCandidateSeq, session, sessionKey]);

  // Load older history from GET /usp/v1/sessions/:id/history when scrolling near top.
  const loadOlderHistory = useCallback(async () => {
    if (historyLoadingRef.current || !thread || !thread.hasMoreHistory) return;
    const oldestSeq = thread.events[0]?.data.seq;
    if (!oldestSeq || oldestSeq <= 1) return;

    historyLoadingRef.current = true;
    try {
      const { fetchSessionHistory } = await import("./session-actions");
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

    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY !== 0) clearActiveDisclosure();
      if (event.deltaY < 0) markUserScrollUp();
      else if (event.deltaY > 0) clearUserScrollUp();
    };
    const handleTouchStart = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY ?? null;
      touchStartYRef.current = y;
      lastTouchYRef.current = y;
      touchDragActiveRef.current = false;
    };
    const handleTouchMove = (event: TouchEvent) => {
      const y = event.touches[0]?.clientY;
      if (y !== undefined && lastTouchYRef.current !== null && touchStartYRef.current !== null) {
        const totalDy = y - touchStartYRef.current;
        const dy = y - lastTouchYRef.current;
        if (!touchDragActiveRef.current && Math.abs(totalDy) >= TOUCH_SCROLL_UP_THRESHOLD_PX) {
          touchDragActiveRef.current = true;
          clearActiveDisclosure();
        }
        if (touchDragActiveRef.current) {
          if (dy > 2 || (dy >= 0 && totalDy >= TOUCH_SCROLL_UP_THRESHOLD_PX)) {
            markUserScrollUp();
          } else if (dy < -2) {
            clearUserScrollUp();
          }
        }
      }
      lastTouchYRef.current = y ?? null;
    };
    const handleTouchEnd = () => {
      touchStartYRef.current = null;
      lastTouchYRef.current = null;
      touchDragActiveRef.current = false;
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        event.target === container &&
        event.clientX >= container.getBoundingClientRect().left + container.clientWidth
      ) {
        clearActiveDisclosure();
        scrollbarDraggingRef.current = true;
      }
    };
    const handlePointerEnd = () => {
      scrollbarDraggingRef.current = false;
    };
    const handleClickCapture = (event: MouseEvent) => {
      const disclosureEl = resolveDisclosureContainer(event.target);
      if (!disclosureEl) {
        if (
          activeDisclosureRef.current !== null &&
          event.target instanceof Element &&
          (event.target.closest("summary") !== null ||
            event.target.closest('[aria-expanded="true"]:not([aria-haspopup])') !== null)
        ) {
          clearActiveDisclosure();
        }
        return;
      }
      if (
        !pinnedToBottomRef.current ||
        !atLiveTailRef.current ||
        landedSessionKeyRef.current !== sessionKey
      ) {
        return;
      }
      armActiveDisclosure(disclosureEl, container);
    };
    const handleToggleCapture = (event: Event) => {
      if (!(event.target instanceof HTMLDetailsElement)) return;
      if (!event.target.open) {
        if (activeDisclosureRef.current === event.target) {
          clearActiveDisclosure();
        }
        return;
      }
      if (activeDisclosureRef.current === event.target) {
        applyDisclosureFollow(container);
        return;
      }
      if (
        !pinnedToBottomRef.current ||
        !atLiveTailRef.current ||
        landedSessionKeyRef.current !== sessionKey
      ) {
        return;
      }
      armActiveDisclosure(event.target, container);
      applyDisclosureFollow(container);
    };

    const handleScroll = () => {
      const currentTop = container.scrollTop;
      if (
        programmaticTargetScrollTopRef.current !== null &&
        Math.abs(currentTop - programmaticTargetScrollTopRef.current) <= 2 &&
        Math.abs(container.clientHeight - lastClientHeightRef.current) <= 0.5
      ) {
        programmaticTargetScrollTopRef.current = null;
        syncScrollMetrics(container);
        return;
      }
      programmaticTargetScrollTopRef.current = null;

      if (
        activeDisclosureRef.current !== null &&
        !userScrollingUpRef.current &&
        !scrollbarDraggingRef.current &&
        !touchDragActiveRef.current
      ) {
        if (applyDisclosureFollow(container)) {
          scheduleReadCursorCheck();
          return;
        }
      }

      const wasPinned = pinnedToBottomRef.current;
      const decision = evaluateScrollPinState({
        pinned: wasPinned,
        atLiveTail,
        currentTop,
        lastScrollTop: lastScrollTopRef.current,
        clientHeight: container.clientHeight,
        lastClientHeight: lastClientHeightRef.current,
        scrollHeight: container.scrollHeight,
        lastScrollHeight: lastScrollHeightRef.current,
        containerResizePending: containerResizeRafRef.current !== null,
        userScrollingUp: userScrollingUpRef.current || scrollbarDraggingRef.current,
      });

      pinnedToBottomRef.current = decision.pinned;
      setShowJumpToLatest(!decision.pinned);
      if (decision.shouldRepin) {
        pinContainerToBottom(container);
        return;
      }

      syncScrollMetrics(container);
      if (!wasPinned && decision.pinned) clearUserScrollUp();

      const distFromBottom = container.scrollHeight - currentTop - container.clientHeight;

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
      if (!isDocumentFocused(document)) return;
      const seqs = sessionSeqRef.current;
      if (seqs && landedSessionKeyRef.current === sessionKey) {
        const effectiveReadSeq = Math.max(seqs.readSeq, lastSentReadSeqRef.current);
        setUnreadDividerAfterSeq((current) =>
          reduceUnreadDividerAfterSeq(current, {
            type: "focus_return",
            readSeq: effectiveReadSeq,
            lastSeq: seqs.lastSeq,
          }),
        );
      }
      scheduleReadCursorCheck();
    };

    const ac = new AbortController();
    const opts = { passive: true, signal: ac.signal } as const;
    const captureOpts = { capture: true, passive: true, signal: ac.signal } as const;
    container.addEventListener("scroll", handleScroll, opts);
    container.addEventListener("wheel", handleWheel, opts);
    container.addEventListener("touchstart", handleTouchStart, opts);
    container.addEventListener("touchmove", handleTouchMove, opts);
    container.addEventListener("touchend", handleTouchEnd, opts);
    container.addEventListener("touchcancel", handleTouchEnd, opts);
    container.addEventListener("pointerdown", handlePointerDown, opts);
    container.addEventListener("click", handleClickCapture, captureOpts);
    container.addEventListener("toggle", handleToggleCapture, captureOpts);
    window.addEventListener("pointerup", handlePointerEnd, opts);
    window.addEventListener("pointercancel", handlePointerEnd, opts);
    document.addEventListener("visibilitychange", handleFocusOrVisibility, { signal: ac.signal });
    window.addEventListener("focus", handleFocusOrVisibility, { signal: ac.signal });
    return () => ac.abort();
  }, [
    applyDisclosureFollow,
    armActiveDisclosure,
    atLiveTail,
    clearActiveDisclosure,
    clearUserScrollUp,
    effectiveEnd,
    effectiveStart,
    hasFoldedHistory,
    loadOlderHistory,
    markUserScrollUp,
    pinContainerToBottom,
    scheduleReadCursorCheck,
    scrollContainerRef,
    sessionKey,
    syncScrollMetrics,
    thread?.hasMoreHistory,
    totalSettled,
  ]);

  // Trim accumulated head events once back at the live tail so forever-sessions stay bounded in RAM.
  const loadedEventCount = thread?.events.length ?? 0;
  useEffect(() => {
    if (
      !atLiveTail ||
      !pinnedToBottomRef.current ||
      searchTarget !== null ||
      pendingOpenTarget !== null ||
      landedSessionKeyRef.current !== sessionKey ||
      loadedEventCount <= MAX_IN_MEMORY_TAIL_EVENTS
    ) {
      return;
    }
    setWindowRange(null);
    trimThreadToTail(backendId, sessionId, MAX_PERSISTED_THREAD_EVENTS);
  }, [
    atLiveTail,
    backendId,
    loadedEventCount,
    pendingOpenTarget,
    searchTarget,
    sessionId,
    sessionKey,
    trimThreadToTail,
  ]);

  const handleJumpToLatest = useCallback(() => {
    clearUserScrollUp();
    clearActiveDisclosure();
    scrollbarDraggingRef.current = false;
    setWindowRange(null);
    pinnedToBottomRef.current = true;
    setShowJumpToLatest(false);
    if (loadedEventCount > MAX_IN_MEMORY_TAIL_EVENTS) {
      trimThreadToTail(backendId, sessionId, MAX_PERSISTED_THREAD_EVENTS);
    }

    const container = scrollContainerRef.current;
    if (container) {
      pinContainerToBottom(container);
      scheduleContainerResizeRepin(container);
    }
    scheduleReadCursorCheck();
  }, [
    backendId,
    clearActiveDisclosure,
    clearUserScrollUp,
    loadedEventCount,
    pinContainerToBottom,
    scheduleContainerResizeRepin,
    scheduleReadCursorCheck,
    scrollContainerRef,
    sessionId,
    trimThreadToTail,
  ]);

  useEffect(() => {
    onJumpToLatestChange?.(showJumpToLatest ? handleJumpToLatest : null);
  }, [handleJumpToLatest, onJumpToLatestChange, showJumpToLatest]);

  useEffect(() => () => onJumpToLatestChange?.(null), [onJumpToLatestChange]);

  return {
    effectiveStart,
    effectiveEnd,
    atLiveTail,
    visibleSettledRows,
    unreadDividerRowKey,
    highlightedRowKey,
    hasVisibleContent,
  };
}
