import {
  type Attachment,
  type CreateSessionRequest,
  generateUuidV7,
  type MessageFeedbackRequest,
  type QuestionRequest,
  type SearchMatch,
  type SessionOption,
  type SessionOptionValue,
  type SessionSummary,
} from "@unharness/protocol";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { UspApiError } from "../lib/api-error";
import { clearClearedThroughSeq, getClearedThroughSeq, setClearedThroughSeq } from "../lib/clear";
import { useAnimatedPresence } from "../lib/motion";
import { NoticeManager } from "../lib/notices";
import {
  type AppRoute,
  getRouteBackendId,
  getRouteSessionId,
  navigateAppRoute,
} from "../lib/router";
import { resolveCreateSessionSpec, resolveSessionCapabilities } from "../lib/session-capabilities";
import { applyOptimisticOptionValue } from "../lib/session-options";
import {
  computeSessionMetadataVisibility,
  countNeedsYouBySession,
  orderMultiBackendSessions,
} from "../lib/sessions";
import { savePersistedBackend, savePersistedDraft } from "../lib/storage";
import { formatFullTimestamp, insertQuoteIntoDraft } from "../lib/thread-ergonomics";
import { buildSettledTimeline } from "../lib/timeline";
import { focusComposerAtEnd, useArtifactCardActions } from "../lib/useArtifactCardActions";
import { useArtifactNavigation } from "../lib/useArtifactNavigation";
import {
  useShellEnvironment,
  useShellGestures,
  useShellKeyboardShortcuts,
} from "../lib/useShellEnvironment";
import { useThreadSearch } from "../lib/useThreadSearch";
import { type BackendState, toPersistedBackendRecord, useAppStore } from "../state/store";
import { Composer } from "./Composer";
import { EdgeNoticeToast } from "./EdgeNoticeToast";
import { ArrowDownIcon } from "./Icons";
import type { LiveVoiceControllerHandle } from "./LiveVoiceController";
import type { DrawerDragHandle } from "./SessionDrawer";
import { ShellHeader } from "./ShellHeader";
import { ThreadView } from "./ThreadView";

const SessionSidebar = lazy(() =>
  import("./SessionSwitcher").then((m) => ({ default: m.SessionSidebar })),
);

const SessionDrawer = lazy(() =>
  import("./SessionDrawer").then((m) => ({ default: m.SessionDrawer })),
);
const SessionPalette = lazy(() =>
  import("./SessionPalette").then((m) => ({ default: m.SessionPalette })),
);
const ThreadSearchBar = lazy(() =>
  import("./ThreadSearchBar").then((m) => ({ default: m.ThreadSearchBar })),
);
const ArtifactViewer = lazy(() =>
  import("./ArtifactViewer").then((m) => ({ default: m.ArtifactViewer })),
);
const ArtifactIndexSheet = lazy(() =>
  import("./ArtifactIndexSheet").then((m) => ({ default: m.ArtifactIndexSheet })),
);
const Dock = lazy(() => import("./Dock").then((m) => ({ default: m.Dock })));
const SettingsView = lazy(() =>
  import("./SettingsView").then((m) => ({ default: m.SettingsView })),
);
const NewSessionSheet = lazy(() =>
  import("./NewSessionSheet").then((m) => ({ default: m.NewSessionSheet })),
);
const LiveVoiceController = lazy(() =>
  import("./LiveVoiceController").then((m) => ({ default: m.LiveVoiceController })),
);

const SIDEBAR_STORAGE_KEY = "unharness:sidebar-open";

function readStoredSidebarOpen(): boolean | null {
  try {
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // Ignore storage access errors.
  }
  return null;
}

function writeStoredSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, open ? "true" : "false");
  } catch {
    // Ignore storage access errors.
  }
}

export interface ShellProps {
  backend: BackendState;
  homeBackend?: BackendState;
  allBackends?: readonly BackendState[];
  unpairBusy: boolean;
  unpairError: string | null;
  onRetryConnection: (backendId?: string) => void;
  onAddSecondaryBackend?: (
    rawInput: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onRemoveSecondaryBackend?: (
    backendId: string,
  ) => Promise<{ ok: true } | { ok: false; error: string }>;
  onUnauthorized?: (backendId?: string) => void;
  onUnpair: () => void;
}

export function Shell({
  backend,
  homeBackend,
  allBackends,
  unpairBusy,
  unpairError,
  onRetryConnection,
  onAddSecondaryBackend,
  onRemoveSecondaryBackend,
  onUnauthorized,
  onUnpair,
}: ShellProps) {
  const effectiveHomeBackend = homeBackend ?? backend;
  const allBackendsList = useMemo(
    () => (allBackends && allBackends.length > 0 ? allBackends : [backend]),
    [allBackends, backend],
  );
  const secondaryBackends = useMemo(
    () => allBackendsList.filter((b) => !b.isHome),
    [allBackendsList],
  );
  const hasMultipleBackends = allBackendsList.length > 1;
  const [backendFilter, setBackendFilter] = useState<string | null>(null);
  const route = useAppStore((state) => state.route);
  const pendingArtifactTarget = useAppStore((state) => state.pendingArtifactTarget);
  const liveAnnouncement = useAppStore((state) => state.liveAnnouncement);
  const pendingOpenTarget = useAppStore((state) => state.pendingOpenTarget);

  const settingsOpen = route.kind === "settings";
  const settingsPushedInAppRef = useRef(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [newSessionOpen, setNewSessionOpen] = useState(false);
  const [creatingSession, setCreatingSession] = useState(false);
  const [createSessionError, setCreateSessionError] = useState<string | null>(null);
  const [explicitReplyQuestionId, setExplicitReplyQuestionId] = useState<string | null>(null);
  const [dismissedQuestionIds, setDismissedQuestionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [jumpToLatest, setJumpToLatest] = useState<(() => void) | null>(null);
  const [sendScrollSeq, setSendScrollSeq] = useState(0);

  const handleJumpToLatestChange = useCallback((jump: (() => void) | null) => {
    setJumpToLatest(() => jump);
  }, []);
  const handleMessageSent = useCallback(() => {
    setSendScrollSeq((seq) => seq + 1);
  }, []);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const mainColumnRef = useRef<HTMLDivElement | null>(null);
  const drawerDragHandleRef = useRef<DrawerDragHandle | null>(null);

  const sessionId = backend.activeSessionId;
  const totalSessionCount = useMemo(
    () => allBackendsList.reduce((sum, b) => sum + Object.keys(b.sessions).length, 0),
    [allBackendsList],
  );
  const hasMultipleSessions = totalSessionCount > 1 || hasMultipleBackends;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => readStoredSidebarOpen() ?? hasMultipleSessions,
  );
  const sidebarInitialOpenRef = useRef(sidebarOpen);
  if (!sidebarOpen) {
    sidebarInitialOpenRef.current = false;
  }
  const sidebarPresence = useAnimatedPresence(sidebarOpen);
  const palettePresence = useAnimatedPresence(paletteOpen);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const seenOptionsUpdateIdRef = useRef<number>(0);
  const pendingLocalOptionPutRef = useRef<{
    sessionId: string;
    expiresAt: number;
  } | null>(null);
  const [clearedThroughSeq, setClearedThroughSeqState] = useState<number>(() =>
    getClearedThroughSeq(backend.backendId, sessionId),
  );
  const noticeManager = useMemo(() => new NoticeManager(), []);
  const notices = useSyncExternalStore(noticeManager.subscribe, noticeManager.getSnapshot);

  useEffect(() => () => noticeManager.clear(), [noticeManager]);

  // Sync local `/clear` fold watermark when switching backend or session.
  useEffect(() => {
    setClearedThroughSeqState(getClearedThroughSeq(backend.backendId, sessionId));
    setOptionsOpen(false);
  }, [backend.backendId, sessionId]);

  // Sidebar opens itself the moment a second session appears unless the user saved an explicit choice.
  useEffect(() => {
    if (hasMultipleSessions && readStoredSidebarOpen() === null) {
      setSidebarOpen(true);
    }
  }, [hasMultipleSessions]);

  // Clear backend filter if that backend was removed.
  useEffect(() => {
    if (backendFilter && !allBackendsList.some((b) => b.backendId === backendFilter)) {
      setBackendFilter(null);
    }
  }, [allBackendsList, backendFilter]);

  const orderedSessions = useMemo(
    () => orderMultiBackendSessions(allBackendsList, backendFilter),
    [allBackendsList, backendFilter],
  );

  const unfilteredOrderedSessions = useMemo(
    () => (backendFilter === null ? orderedSessions : orderMultiBackendSessions(allBackendsList)),
    [allBackendsList, backendFilter, orderedSessions],
  );

  const metadataVisibility = useMemo(() => {
    const allSessions = allBackendsList.flatMap((b) => Object.values(b.sessions));
    return computeSessionMetadataVisibility(allSessions);
  }, [allBackendsList]);

  const backendFilterOptions = useMemo(
    () =>
      allBackendsList.map((b) => ({
        backendId: b.backendId,
        displayName: b.displayName,
        connectionState: b.connectionState,
      })),
    [allBackendsList],
  );

  const otherSessionAttention = useMemo(() => {
    let attention = 0;
    let unread = 0;
    for (const b of allBackendsList) {
      const counts = countNeedsYouBySession(b.pendingApprovals, b.openQuestions);
      for (const s of Object.values(b.sessions)) {
        if ((b.backendId === backend.backendId && s.id === sessionId) || s.archived) continue;
        attention += counts[s.id] ?? 0;
        unread += s.unread_count;
      }
    }
    return { attention, unread };
  }, [allBackendsList, backend.backendId, sessionId]);

  const handleSelectSession = useCallback(
    (nextSessionId: string, targetBackendId?: string) => {
      const resolvedBackendId = targetBackendId ?? backend.backendId;
      const store = useAppStore.getState();
      store.setActiveBackend(resolvedBackendId, nextSessionId);
      const updated = useAppStore.getState().backends[resolvedBackendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
      const nextRoute: AppRoute =
        updated && !updated.isHome
          ? { kind: "session", backendId: resolvedBackendId, sessionId: nextSessionId }
          : { kind: "session", sessionId: nextSessionId };
      navigateAppRoute(nextRoute, "push");
      useAppStore.getState().setRoute(nextRoute);
    },
    [backend.backendId],
  );

  const handleTogglePin = useCallback(
    (targetSessionId: string, targetBackendId?: string) => {
      const resolvedBackendId = targetBackendId ?? backend.backendId;
      useAppStore.getState().togglePinnedSession(resolvedBackendId, targetSessionId);
      const updated = useAppStore.getState().backends[resolvedBackendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
    },
    [backend.backendId],
  );

  // Sync route backend/session ID with active backend & session and fall back gracefully on unknown sessions.
  useEffect(() => {
    const targetSessionId =
      getRouteSessionId(route) ??
      pendingOpenTarget?.sessionId ??
      pendingArtifactTarget?.sessionId ??
      null;
    if (!targetSessionId) return;

    const explicitBackendId =
      getRouteBackendId(route) ??
      pendingOpenTarget?.backendId ??
      pendingArtifactTarget?.backendId ??
      null;
    const store = useAppStore.getState();
    const targetBackendId = explicitBackendId ?? store.homeBackendId ?? backend.backendId;
    const targetBackend = store.backends[targetBackendId];
    if (!targetBackend) {
      return;
    }

    if (targetSessionId in targetBackend.sessions) {
      if (targetBackendId !== backend.backendId || targetSessionId !== sessionId) {
        store.setActiveBackend(targetBackendId, targetSessionId);
      }
      return;
    }

    if (targetBackend.sessionsLoaded) {
      const fallbackSession =
        Object.values(targetBackend.sessions).find((s) => s.default) ??
        Object.values(targetBackend.sessions)[0];
      if (fallbackSession && fallbackSession.id !== targetBackend.activeSessionId) {
        store.setActiveBackend(targetBackendId, fallbackSession.id);
      }
      store.setPendingOpenTarget(null);
      store.setPendingArtifactTarget(null);
      const rootRoute: AppRoute = { kind: "root" };
      navigateAppRoute(rootRoute, "replace");
      store.setRoute(rootRoute);
    }
  }, [
    allBackendsList,
    backend.backendId,
    backend.sessions,
    backend.sessionsLoaded,
    pendingArtifactTarget,
    pendingOpenTarget,
    route,
    sessionId,
  ]);

  const activeSession = backend.sessions[sessionId];
  const activeThread = backend.threads[sessionId];
  const headerTitle = activeSession?.title || backend.displayName;
  const unreadCount = activeSession?.archived ? 0 : (activeSession?.unread_count ?? 0);
  const hasActiveRuns = activeThread ? Object.keys(activeThread.activeRuns).length > 0 : false;
  const isRunActive =
    hasActiveRuns || activeSession?.status === "working" || activeSession?.status === "waiting";
  const canRead = backend.scopes.includes("read");
  const canSend = backend.scopes.includes("send");
  const activeSessionCaps = useMemo(
    () => resolveSessionCapabilities(backend.capabilities, backend.defaultBusyMode, activeSession),
    [activeSession, backend.capabilities, backend.defaultBusyMode],
  );
  const createSessionSpec = useMemo(
    () => resolveCreateSessionSpec(backend.capabilities.create_session),
    [backend.capabilities.create_session],
  );
  const canCreateSession = canSend && createSessionSpec.supported;
  const canRenameSessionFor = useCallback(
    (target: SessionSummary, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      return (
        owner.scopes.includes("send") &&
        resolveSessionCapabilities(owner.capabilities, owner.defaultBusyMode, target).renameSession
      );
    },
    [backend],
  );
  const canArchiveSessionFor = useCallback(
    (target: SessionSummary, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      return (
        owner.scopes.includes("send") &&
        resolveSessionCapabilities(owner.capabilities, owner.defaultBusyMode, target).archiveSession
      );
    },
    [backend],
  );

  const canApprove = backend.scopes.includes("approve") && activeSessionCaps.approvals;
  const canStop = canSend && activeSessionCaps.stop;
  const canRetryWait = canSend && backend.capabilities.wait_status === true;
  const canDeleteMessage = activeSessionCaps.deleteMessage && canRead && canSend;
  const canFeedbackMessage = activeSessionCaps.messageFeedback && canRead && canSend;
  const canSearchBackend = backend.capabilities.search === true && canRead;
  const canSearchSession =
    (activeSession?.capabilities?.search ?? backend.capabilities.search) === true && canRead;
  const liveVoiceCap = activeSessionCaps.liveVoice;
  const canLiveVoice = liveVoiceCap !== null && canRead && canSend && !activeSession?.archived;
  const activeLiveCall = activeThread?.liveCall ?? null;
  const [localLiveCallId, setLocalLiveCallId] = useState<string | null>(null);
  const [liveVoiceMounted, setLiveVoiceMounted] = useState<boolean>(activeLiveCall !== null);
  const [liveVoiceStartSeq, setLiveVoiceStartSeq] = useState(0);
  const liveVoiceControllerRef = useRef<LiveVoiceControllerHandle | null>(null);

  useEffect(() => {
    if (activeLiveCall !== null) {
      setLiveVoiceMounted(true);
    }
  }, [activeLiveCall]);

  const liveVoiceActive = localLiveCallId !== null;
  const remoteLiveCall = activeLiveCall !== null && activeLiveCall.callId !== localLiveCallId;

  const handleStartLiveVoice = useCallback(() => {
    if (!canLiveVoice) return;
    if (liveVoiceControllerRef.current) {
      liveVoiceControllerRef.current.startOrFocus();
      return;
    }
    setLiveVoiceMounted(true);
    setLiveVoiceStartSeq((seq) => seq + 1);
  }, [canLiveVoice]);

  const handleStageLiveContext = useCallback(
    async (input: { text?: string; attachments?: Attachment[] }) => {
      if (!liveVoiceControllerRef.current) return false;
      return await liveVoiceControllerRef.current.stageContext(input);
    },
    [],
  );

  const handleLiveVoiceNotice = useCallback(
    (message: string) => {
      noticeManager.push({ message });
    },
    [noticeManager],
  );

  const handleFocusNeedsYou = useCallback(() => {
    const target = document.querySelector<HTMLElement>(
      '[data-region="dock"] [data-dock-nav-item="true"]',
    );
    if (target) {
      target.focus();
      target.scrollIntoView?.({ block: "nearest" });
    }
  }, []);

  const totalNeedsYouCount = useMemo(
    () =>
      allBackendsList.reduce(
        (sum, b) =>
          sum + Object.keys(b.pendingApprovals).length + Object.keys(b.openQuestions).length,
        0,
      ),
    [allBackendsList],
  );
  const plansDisabled =
    activeSession?.capabilities?.plans === false ||
    (activeSession?.capabilities?.plans === undefined && backend.capabilities.plans === false);
  const hasActivePlan =
    (backend.threads[sessionId]?.plan?.entries.length ?? 0) > 0 && !plansDisabled;
  const hasDockItems =
    totalNeedsYouCount > 0 ||
    hasActivePlan ||
    backend.dockItems.some((item) => item.group === "background" || item.group === "queued");
  const [dockMounted, setDockMounted] = useState(hasDockItems);

  useEffect(() => {
    if (hasDockItems) {
      setDockMounted(true);
    }
  }, [hasDockItems]);

  const totalUnreadCount = useMemo(
    () =>
      allBackendsList.reduce(
        (sum, b) =>
          sum +
          Object.values(b.sessions).reduce(
            (bSum, s) => bSum + (s.archived ? 0 : Math.max(0, s.unread_count)),
            0,
          ),
        0,
      ),
    [allBackendsList],
  );

  const { desktopViewport, dropActive } = useShellEnvironment({
    backendId: backend.backendId,
    origin: backend.origin,
    sessionId,
    canRead,
    canSend,
    maxAttachmentBytes: backend.maxAttachmentBytes,
    acceptedAttachmentTypes: backend.acceptedAttachmentTypes,
    settingsOpen,
    totalNeedsYouCount,
    totalUnreadCount,
  });

  const settledResult = useMemo(
    () => buildSettledTimeline(activeThread?.events ?? [], activeThread?.messageStatuses),
    [activeThread?.events, activeThread?.messageStatuses],
  );

  const artifacts = useArtifactNavigation({
    backendId: backend.backendId,
    origin: backend.origin,
    sessionId,
    route,
    pendingArtifactTarget,
    settledResult,
    hasMoreHistory: activeThread?.hasMoreHistory === true,
  });

  const search = useThreadSearch({
    backendId: backend.backendId,
    origin: backend.origin,
    sessionId,
    settledResult,
    hasMoreHistory: activeThread?.hasMoreHistory === true,
    canServerSearch: canSearchSession,
  });

  useEffect(() => {
    if (sendScrollSeq > 0 && search.historyWindow !== null) {
      search.exitHistoryWindow();
    }
  }, [search.exitHistoryWindow, search.historyWindow, sendScrollSeq]);

  const [pendingCrossSessionMatch, setPendingCrossSessionMatch] = useState<SearchMatch | null>(
    null,
  );

  const handleSelectPaletteSearchMatch = useCallback(
    (match: SearchMatch) => {
      if (match.session_id !== sessionId) {
        setPendingCrossSessionMatch(match);
        handleSelectSession(match.session_id);
      } else {
        void search.jumpToMatch(match);
      }
    },
    [handleSelectSession, search.jumpToMatch, sessionId],
  );

  useEffect(() => {
    if (pendingCrossSessionMatch !== null && pendingCrossSessionMatch.session_id === sessionId) {
      const match = pendingCrossSessionMatch;
      setPendingCrossSessionMatch(null);
      void search.jumpToMatch(match);
    }
  }, [pendingCrossSessionMatch, search.jumpToMatch, sessionId]);

  const effectiveThreadJumpTarget = search.activeTarget ?? artifacts.jumpTarget;
  const anyOverlayOpen =
    settingsOpen ||
    drawerOpen ||
    paletteOpen ||
    newSessionOpen ||
    artifacts.open !== null ||
    artifacts.indexOpen;

  const handleTogglePalette = useCallback(() => {
    setPaletteOpen((prev) => !prev);
  }, []);

  const handleToggleArtifactIndex = useCallback(() => {
    artifacts.setIndexOpen((prev) => !prev);
  }, [artifacts.setIndexOpen]);

  const handleComposerFocus = useCallback(() => {
    if (search.open) {
      search.close();
    }
  }, [search.close, search.open]);

  useShellKeyboardShortcuts({
    backendId: backend.backendId,
    sessionId,
    overlayOpen: anyOverlayOpen,
    searchOpen: search.open,
    canLiveVoice,
    onTogglePalette: handleTogglePalette,
    onOpenSearch: search.openSearch,
    onStartLiveVoice: handleStartLiveVoice,
  });

  const { drawerOpenDragHandlers, threadSwipeHandlers } = useShellGestures(
    mainColumnRef,
    drawerDragHandleRef,
    anyOverlayOpen,
    () => setDrawerOpen(true),
  );

  const replyTarget = useMemo<QuestionRequest | null>(() => {
    if (explicitReplyQuestionId) {
      const explicit = backend.openQuestions[explicitReplyQuestionId];
      if (explicit?.allow_text) {
        return explicit;
      }
    }
    for (const question of Object.values(backend.openQuestions)) {
      if (
        question.session_id === sessionId &&
        question.allow_text &&
        !dismissedQuestionIds.has(question.question_id)
      ) {
        return question;
      }
    }
    return null;
  }, [backend.openQuestions, dismissedQuestionIds, explicitReplyQuestionId, sessionId]);

  const replyTargetSessionTitle =
    replyTarget && replyTarget.session_id !== sessionId
      ? (backend.sessions[replyTarget.session_id]?.title ?? replyTarget.session_id)
      : undefined;

  const handleBindQuestionToComposer = useCallback(
    (question: QuestionRequest) => {
      if (!question.allow_text) return;
      if (search.open) {
        search.close();
      }
      setDismissedQuestionIds((prev) => {
        if (!prev.has(question.question_id)) return prev;
        const next = new Set(prev);
        next.delete(question.question_id);
        return next;
      });
      setExplicitReplyQuestionId(question.question_id);
      const input = document.getElementById("composer-input");
      if (input instanceof HTMLTextAreaElement) {
        input.focus();
      }
      if (search.open) {
        requestAnimationFrame(() => {
          const currentInput = document.getElementById("composer-input");
          if (currentInput instanceof HTMLTextAreaElement) {
            currentInput.focus();
          }
        });
      }
    },
    [search.close, search.open],
  );

  const handleDismissReplyTarget = useCallback(() => {
    if (!replyTarget) return;
    setDismissedQuestionIds((prev) => {
      const next = new Set(prev);
      next.add(replyTarget.question_id);
      return next;
    });
    setExplicitReplyQuestionId((prev) => (prev === replyTarget.question_id ? null : prev));
  }, [replyTarget]);

  const handleReplySent = useCallback((questionId: string) => {
    setExplicitReplyQuestionId((prev) => (prev === questionId ? null : prev));
  }, []);

  const handleToggleDesktopSidebar = useCallback(() => {
    setSidebarOpen((prev) => {
      const next = !prev;
      writeStoredSidebarOpen(next);
      return next;
    });
  }, []);

  const handleNavButton = useCallback(() => {
    if (window.matchMedia("(min-width: 768px)").matches) {
      handleToggleDesktopSidebar();
    } else {
      setDrawerOpen(true);
    }
  }, [handleToggleDesktopSidebar]);

  const handleClearScreen = useCallback(() => {
    const latestSeq = Math.max(
      activeSession?.last_seq ?? 0,
      activeThread?.lastSeq ?? 0,
      activeThread?.events.at(-1)?.data.seq ?? 0,
    );
    if (latestSeq <= 0) return;
    const prevSeq = getClearedThroughSeq(backend.backendId, sessionId);
    setClearedThroughSeq(backend.backendId, sessionId, latestSeq);
    setClearedThroughSeqState(latestSeq);
    noticeManager.push({
      id: `clear:${backend.backendId}:${sessionId}`,
      message: "Screen cleared",
      action: {
        label: "Undo",
        onAction: () => {
          setClearedThroughSeq(backend.backendId, sessionId, prevSeq);
          setClearedThroughSeqState(prevSeq);
        },
      },
    });
  }, [
    activeSession?.last_seq,
    activeThread?.events,
    activeThread?.lastSeq,
    backend.backendId,
    noticeManager,
    sessionId,
  ]);

  const handleRevealCleared = useCallback(() => {
    clearClearedThroughSeq(backend.backendId, sessionId);
    setClearedThroughSeqState(0);
    noticeManager.dismiss(`clear:${backend.backendId}:${sessionId}`);
  }, [backend.backendId, noticeManager, sessionId]);

  const handleQuoteText = useCallback(
    (rawText: string) => {
      const latestDraft =
        useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
      const nextDraft = insertQuoteIntoDraft(latestDraft, rawText);
      if (nextDraft === latestDraft) return;
      if (search.open) {
        search.close();
      }
      useAppStore.getState().setComposerDraft(backend.backendId, sessionId, nextDraft);
      void savePersistedDraft(backend.backendId, sessionId, nextDraft);
      focusComposerAtEnd();
    },
    [backend.backendId, search.close, search.open, sessionId],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      try {
        const { deleteSessionMessage } = await import("../lib/session-actions");
        await deleteSessionMessage(backend.origin, sessionId, messageId);
        useAppStore.getState().announce("Message removed from thread");
        noticeManager.push({
          id: `delete:${messageId}`,
          message: "Message removed from thread",
        });
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        noticeManager.push({
          id: `delete-error:${messageId}`,
          message: err instanceof Error ? err.message : "Could not remove message",
        });
      }
    },
    [backend.origin, noticeManager, onUnauthorized, sessionId],
  );

  const handleFeedbackMessage = useCallback(
    async (messageId: string, body: MessageFeedbackRequest) => {
      try {
        const { setMessageFeedback } = await import("../lib/session-actions");
        await setMessageFeedback(backend.origin, sessionId, messageId, body);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        noticeManager.push({
          id: `feedback-error:${messageId}`,
          message: err instanceof Error ? err.message : "Could not save feedback",
        });
      }
    },
    [backend.origin, noticeManager, onUnauthorized, sessionId],
  );

  const handleRetryWait = useCallback(
    async (runId?: string) => {
      try {
        const { retrySessionWait } = await import("../lib/session-actions");
        await retrySessionWait(backend.origin, sessionId, {
          ...(runId !== undefined ? { run_id: runId } : {}),
        });
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        noticeManager.push({
          id: `wait-retry-error:${sessionId}`,
          message: err instanceof Error ? err.message : "Could not retry right now",
        });
      }
    },
    [backend.origin, noticeManager, onUnauthorized, sessionId],
  );

  const handleStopWait = useCallback(
    async (runId?: string) => {
      try {
        const { stopSessionWork } = await import("../lib/session-actions");
        await stopSessionWork(backend.origin, sessionId, {
          ...(runId !== undefined ? { target_id: runId } : {}),
        });
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        noticeManager.push({
          id: `wait-stop-error:${sessionId}`,
          message: err instanceof Error ? err.message : "Could not stop wait",
        });
      }
    },
    [backend.origin, noticeManager, onUnauthorized, sessionId],
  );

  const settingsPresence = useAnimatedPresence(settingsOpen);
  const newSessionPresence = useAnimatedPresence(newSessionOpen && Boolean(createSessionSpec.spec));

  const { handleReviseDraft: handleReviseDraftFromViewer, cardActions: viewerCardActions } =
    useArtifactCardActions({
      backendId: backend.backendId,
      sessionId,
      artifacts: settledResult.artifacts,
      canSend,
      onOpenArtifact: artifacts.openArtifact,
      deferFocus: true,
    });

  const handleOpenSettings = useCallback(() => {
    settingsPushedInAppRef.current = true;
    const nextRoute: AppRoute = { kind: "settings" };
    navigateAppRoute(nextRoute, "push");
    useAppStore.getState().setRoute(nextRoute);
  }, []);

  const handleCloseSettings = useCallback(() => {
    const nextRoute: AppRoute = backend.isHome
      ? { kind: "session", sessionId }
      : { kind: "session", backendId: backend.backendId, sessionId };
    navigateAppRoute(nextRoute, settingsPushedInAppRef.current ? "push" : "replace");
    settingsPushedInAppRef.current = false;
    useAppStore.getState().setRoute(nextRoute);
  }, [backend.backendId, backend.isHome, sessionId]);

  const applySessionSummary = useCallback(
    (summary: SessionSummary, targetBackendId: string = backend.backendId) => {
      useAppStore.getState().applyStreamEvent(targetBackendId, {
        stream: "backend",
        event: {
          known: true,
          event: "session.updated",
          data: summary,
        },
      });
    },
    [backend.backendId],
  );

  const handleSubmitNewSession = useCallback(
    async (request: CreateSessionRequest) => {
      if (creatingSession || backend.connectionState === "unreachable") return;
      setCreatingSession(true);
      setCreateSessionError(null);
      try {
        const { createSession } = await import("../lib/session-actions");
        const res = await createSession(backend.origin, request);
        applySessionSummary(res.session);
        setNewSessionOpen(false);
        handleSelectSession(res.session.id);
        useAppStore.getState().announce(`Created session ${res.session.title}`);
        requestAnimationFrame(() => focusComposerAtEnd());
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        const message = err instanceof Error ? err.message : "Could not create session";
        if (newSessionOpen) {
          setCreateSessionError(message);
        } else {
          noticeManager.push({
            id: `create-session-error:${Date.now()}`,
            message,
          });
        }
      } finally {
        setCreatingSession(false);
      }
    },
    [
      applySessionSummary,
      backend.connectionState,
      backend.origin,
      creatingSession,
      handleSelectSession,
      newSessionOpen,
      noticeManager,
      onUnauthorized,
    ],
  );

  const handleStartNewSession = useCallback(() => {
    if (!canCreateSession || creatingSession || backend.connectionState === "unreachable") return;
    if (!createSessionSpec.hasFormFields) {
      void handleSubmitNewSession({ idempotency_key: generateUuidV7() });
      return;
    }
    setCreateSessionError(null);
    setNewSessionOpen(true);
  }, [
    backend.connectionState,
    canCreateSession,
    createSessionSpec.hasFormFields,
    creatingSession,
    handleSubmitNewSession,
  ]);

  const handleRenameSession = useCallback(
    async (targetSessionId: string, nextTitle: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      try {
        const { renameSession } = await import("../lib/session-actions");
        const res = await renameSession(owner.origin, targetSessionId, nextTitle);
        applySessionSummary(res.session, owner.backendId);
        useAppStore.getState().announce(`Renamed session to ${res.session.title}`);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.(owner.backendId);
          return;
        }
        noticeManager.push({
          id: `rename-error:${targetSessionId}`,
          message: err instanceof Error ? err.message : "Could not rename session",
        });
      }
    },
    [applySessionSummary, backend, noticeManager, onUnauthorized],
  );

  const handleRestoreSession = useCallback(
    async (targetSessionId: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      try {
        const { restoreSession } = await import("../lib/session-actions");
        const res = await restoreSession(owner.origin, targetSessionId);
        applySessionSummary(res.session, owner.backendId);
        useAppStore.getState().announce(`Restored session ${res.session.title}`);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.(owner.backendId);
          return;
        }
        noticeManager.push({
          id: `restore-error:${targetSessionId}`,
          message: err instanceof Error ? err.message : "Could not restore session",
        });
      }
    },
    [applySessionSummary, backend, noticeManager, onUnauthorized],
  );

  const handleArchiveSession = useCallback(
    async (targetSessionId: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      try {
        const { archiveSession } = await import("../lib/session-actions");
        const res = await archiveSession(owner.origin, targetSessionId);
        applySessionSummary(res.session, owner.backendId);
        useAppStore.getState().announce(`Archived session ${res.session.title}`);
        noticeManager.push({
          id: `archive:${targetSessionId}`,
          message: `Archived "${res.session.title}"`,
          action: {
            label: "Undo",
            onAction: () => {
              void handleRestoreSession(targetSessionId, owner.backendId);
            },
          },
        });
        if (owner.backendId === backend.backendId && targetSessionId === sessionId) {
          const allSessions = Object.values(
            useAppStore.getState().backends[owner.backendId]?.sessions ?? {},
          );
          const next =
            allSessions.find((s) => s.default && !s.archived) ??
            allSessions.find((s) => !s.archived && s.id !== targetSessionId);
          if (next) {
            handleSelectSession(next.id, owner.backendId);
          }
        }
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.(owner.backendId);
          return;
        }
        noticeManager.push({
          id: `archive-error:${targetSessionId}`,
          message: err instanceof Error ? err.message : "Could not archive session",
        });
      }
    },
    [
      applySessionSummary,
      backend,
      handleRestoreSession,
      handleSelectSession,
      noticeManager,
      onUnauthorized,
      sessionId,
    ],
  );

  const activeSessionOptions: readonly SessionOption[] = activeSessionCaps.sessionOptions
    ? (activeThread?.options ?? [])
    : [];

  // Populate session options on demand when supported and not yet received via snapshot.
  useEffect(() => {
    if (
      !activeSessionCaps.sessionOptions ||
      activeThread?.options !== undefined ||
      backend.connectionState === "unreachable"
    ) {
      return;
    }
    let canceled = false;
    void import("../lib/session-actions")
      .then(({ fetchSessionOptions }) => fetchSessionOptions(backend.origin, sessionId))
      .then((res) => {
        if (canceled) return;
        useAppStore.getState().setSessionOptions(backend.backendId, sessionId, res.options, true);
      })
      .catch(() => {
        // Non-fatal: snapshot/SSE remains authoritative when available.
      });
    return () => {
      canceled = true;
    };
  }, [
    activeSessionCaps.sessionOptions,
    activeThread?.options,
    backend.backendId,
    backend.connectionState,
    backend.origin,
    sessionId,
  ]);

  // Surface a quiet notice when the backend or another device changes session options.
  useEffect(() => {
    const update = activeThread?.lastOptionsUpdate;
    if (!update || update.id <= seenOptionsUpdateIdRef.current) return;
    seenOptionsUpdateIdRef.current = update.id;

    if (update.changedBy === "backend" || update.reason !== undefined) {
      noticeManager.push({
        id: `session-options-update:${sessionId}`,
        message: update.summary,
      });
      return;
    }

    if (update.changedBy === "user") {
      const pending = pendingLocalOptionPutRef.current;
      if (pending && pending.sessionId === sessionId && Date.now() < pending.expiresAt) {
        pendingLocalOptionPutRef.current = null;
        return;
      }
      noticeManager.push({
        id: `session-options-update:${sessionId}`,
        message: update.summary,
      });
    }
  }, [activeThread?.lastOptionsUpdate, noticeManager, sessionId]);

  const handleChangeSessionOption = useCallback(
    async (optionId: string, value: SessionOptionValue) => {
      const store = useAppStore.getState();
      const currentThread = store.backends[backend.backendId]?.threads[sessionId];
      const previousOptions = currentThread?.options;
      if (!previousOptions || previousOptions.length === 0) return;

      const previousVersion = currentThread.optionsVersion ?? 0;
      const optimistic = applyOptimisticOptionValue(previousOptions, optionId, value);
      store.setSessionOptions(backend.backendId, sessionId, optimistic, false);
      pendingLocalOptionPutRef.current = {
        sessionId,
        expiresAt: Date.now() + 4000,
      };

      try {
        const { setSessionOption } = await import("../lib/session-actions");
        const res = await setSessionOption(backend.origin, sessionId, optionId, value);
        useAppStore.getState().setSessionOptions(backend.backendId, sessionId, res.options, true);
      } catch (err) {
        pendingLocalOptionPutRef.current = null;
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          return;
        }
        const latestThread = useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
        if ((latestThread?.optionsVersion ?? 0) === previousVersion) {
          useAppStore
            .getState()
            .setSessionOptions(backend.backendId, sessionId, previousOptions, false);
        }
        noticeManager.push({
          id: `session-options-error:${sessionId}`,
          message: err instanceof Error ? err.message : "Could not update session option",
        });
      }
    },
    [backend.backendId, backend.origin, noticeManager, onUnauthorized, sessionId],
  );

  const canRenameActiveSession = Boolean(
    activeSession &&
      !activeSession.archived &&
      backend.connectionState !== "unreachable" &&
      canRenameSessionFor(activeSession, backend.backendId),
  );
  const handleRenameActiveSession = useCallback(
    (nextTitle: string) => handleRenameSession(sessionId, nextTitle, backend.backendId),
    [backend.backendId, handleRenameSession, sessionId],
  );

  const navProps = {
    hasMultipleSessions,
    status: backend.connectionState,
    backendFilterOptions: hasMultipleBackends ? backendFilterOptions : undefined,
    selectedBackendFilter: backendFilter,
    onSelectBackendFilter: hasMultipleBackends ? setBackendFilter : undefined,
    canCreateSession,
    creatingSession,
    onCreateSession: handleStartNewSession,
    artifactCount: artifacts.entries.length,
    linkCount: artifacts.links.length,
    onOpenArtifactIndex: () => artifacts.setIndexOpen(true),
    ordered: orderedSessions,
    activeSessionId: sessionId,
    activeBackendId: backend.backendId,
    showBackendLabel: hasMultipleBackends,
    metadataVisibility,
    onSelect: handleSelectSession,
    onTogglePin: handleTogglePin,
    canRenameSession: canRenameSessionFor,
    canArchiveSession: canArchiveSessionFor,
    onRenameSession: handleRenameSession,
    onArchiveSession: handleArchiveSession,
    onRestoreSession: handleRestoreSession,
    onOpenPalette: () => setPaletteOpen(true),
    onOpenSettings: handleOpenSettings,
  };

  return (
    <div
      data-region="app-shell"
      data-drop-active={dropActive ? "true" : undefined}
      className="app-shell relative flex overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    >
      {/* biome-ignore lint/a11y/useValidAnchor: in-page skip link moves focus to #composer-input without mutating URL hash */}
      <a
        href="#composer-input"
        data-testid="skip-to-composer"
        onClick={(event) => {
          event.preventDefault();
          const input = document.getElementById("composer-input");
          if (input instanceof HTMLElement) {
            input.focus();
          }
        }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:inline-flex focus:min-h-[var(--touch-target-min)] focus:items-center focus:rounded-xl focus:border focus:border-[var(--border-strong)] focus:bg-[var(--surface-canvas)] focus:px-4 focus:text-sm focus:font-medium focus:text-[var(--text-primary)] focus:shadow-lg"
      >
        Skip to composer
      </a>
      {sidebarPresence.mounted ? (
        <Suspense
          fallback={
            sidebarInitialOpenRef.current ? (
              <aside
                aria-hidden="true"
                className="hidden md:flex md:w-60 md:shrink-0 md:flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-canvas)]"
              />
            ) : null
          }
        >
          <SessionSidebar
            {...navProps}
            visualState={sidebarOpen && sidebarPresence.visible ? "open" : "closed"}
            skipInitialEnter={sidebarInitialOpenRef.current}
            onCollapseSidebar={handleToggleDesktopSidebar}
          />
        </Suspense>
      ) : null}

      <div
        ref={mainColumnRef}
        {...drawerOpenDragHandlers}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <ShellHeader
          sessionKey={`${backend.backendId}:${sessionId}`}
          headerTitle={headerTitle}
          unreadCount={unreadCount}
          connectionState={backend.connectionState}
          sidebarOpen={sidebarOpen}
          otherSessionAttention={otherSessionAttention}
          sessionIndexCount={artifacts.indexCount}
          sessionIndexLabel={artifacts.indexLabel}
          artifactIndexOpen={artifacts.indexOpen}
          searchOpen={search.open}
          canRename={canRenameActiveSession}
          onRename={canRenameActiveSession ? handleRenameActiveSession : undefined}
          canLiveVoice={canLiveVoice}
          liveVoiceActive={liveVoiceActive}
          remoteLiveCall={remoteLiveCall}
          onStartLiveVoice={handleStartLiveVoice}
          onNavClick={handleNavButton}
          onToggleArtifactIndex={handleToggleArtifactIndex}
          onToggleSearch={search.toggle}
        />

        {search.open ? (
          <Suspense fallback={null}>
            <ThreadSearchBar
              query={search.query}
              matchCount={search.matches.length}
              activeIndex={search.activeIndex}
              hasMoreHistory={activeThread?.hasMoreHistory === true}
              loadingOlder={search.loadingOlder}
              focusSeq={search.focusSeq}
              suspendGlobalEscape={anyOverlayOpen}
              canServerSearch={canSearchSession}
              serverMatches={search.serverMatches}
              serverHasMore={search.serverHasMore}
              serverLoading={search.serverLoading}
              serverLoadingMore={search.serverLoadingMore}
              serverResultsExpanded={search.serverResultsExpanded}
              jumpingToMatch={search.jumpingToMatch}
              onQueryChange={search.setQuery}
              onPrev={search.prev}
              onNext={search.next}
              onLoadOlder={() => {
                void search.loadOlder();
              }}
              onSelectServerMatch={(match) => {
                void search.jumpToMatch(match);
              }}
              onLoadMoreServerMatches={() => {
                void search.loadMoreServerMatches();
              }}
              onToggleServerResults={search.setServerResultsExpanded}
              onClose={search.close}
            />
          </Suspense>
        ) : null}

        {search.historyWindow !== null ? (
          <div
            data-testid="history-window-banner"
            className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
          >
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-between gap-3 px-3 py-1.5 sm:px-4">
              <span className="truncate text-xs font-medium text-[var(--text-secondary)]">
                Earlier history
              </span>
              <button
                type="button"
                data-testid="history-window-return"
                onClick={search.exitHistoryWindow}
                className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
              >
                Back to latest
              </button>
            </div>
          </div>
        ) : null}

        {search.snippetFallback !== null ? (
          <div
            data-testid="search-snippet-fallback"
            className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
          >
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-start justify-between gap-3 px-3 py-2 sm:px-4">
              <div className="min-w-0 flex-1">
                <p className="whitespace-pre-wrap break-words text-sm text-[var(--text-primary)]">
                  {search.snippetFallback.snippet}
                </p>
                {formatFullTimestamp(search.snippetFallback.ts) ? (
                  <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                    {formatFullTimestamp(search.snippetFallback.ts)}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                data-testid="search-snippet-fallback-close"
                aria-label="Dismiss match preview"
                onClick={search.dismissSnippetFallback}
                className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)]"
              >
                Dismiss
              </button>
            </div>
          </div>
        ) : null}

        {/* Region 1: Thread (fills viewport above dock & composer; empty thread carries no copy) */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <EdgeNoticeToast
            notices={notices}
            offsetForJumpPill={jumpToLatest !== null}
            onHoverChange={(id, hovered) => noticeManager.setHovered(id, hovered)}
            onFocusChange={(id, focused) => noticeManager.setFocused(id, focused)}
            onTriggerAction={(id) => {
              noticeManager.triggerAction(id);
            }}
            onDismiss={(id) => noticeManager.dismiss(id)}
          />
          <main
            ref={scrollContainerRef}
            data-region="thread"
            role="log"
            aria-label="Thread"
            aria-live="off"
            {...threadSwipeHandlers}
            className="thread-scroll-container min-h-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain"
          >
            <div className="mx-auto flex min-h-full w-full max-w-[var(--column-max-width)] flex-col px-3 py-[var(--thread-pad-y)] sm:px-4">
              <ThreadView
                backendId={backend.backendId}
                origin={backend.origin}
                sessionId={sessionId}
                session={activeSession}
                thread={activeThread}
                settledResult={
                  search.historyWindow ? search.historyWindow.settledResult : settledResult
                }
                detachedHistory={search.historyWindow !== null}
                searchQuery={search.open ? search.query : ""}
                searchTarget={effectiveThreadJumpTarget}
                pendingApprovals={backend.pendingApprovals}
                openQuestions={backend.openQuestions}
                canApprove={canApprove}
                canSend={canSend}
                canRetryWait={canRetryWait}
                canStop={canStop}
                replyTargetQuestionId={replyTarget?.question_id ?? null}
                clearedThroughSeq={clearedThroughSeq}
                scrollContainerRef={scrollContainerRef}
                scrollToBottomSeq={sendScrollSeq}
                onRevealCleared={handleRevealCleared}
                onOpenArtifact={artifacts.openArtifact}
                onQuote={canSend ? handleQuoteText : undefined}
                onDeleteMessage={canDeleteMessage ? handleDeleteMessage : undefined}
                onFeedbackMessage={canFeedbackMessage ? handleFeedbackMessage : undefined}
                onRetryWait={canRetryWait ? handleRetryWait : undefined}
                onStopWait={canStop ? handleStopWait : undefined}
                onBindQuestionToComposer={handleBindQuestionToComposer}
                onJumpToLatestChange={handleJumpToLatestChange}
                onUnauthorized={onUnauthorized}
              />
            </div>
          </main>
          {jumpToLatest ? (
            <button
              type="button"
              data-testid="jump-to-latest"
              aria-label="Jump to latest"
              onMouseDown={(event) => event.preventDefault()}
              onClick={jumpToLatest}
              className="touch-target state-transition animate-pill-in absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center justify-center rounded-full bg-[var(--surface-composer)] text-[var(--text-primary)] [box-shadow:var(--shadow-float)] hover:bg-[var(--surface-subtle)]"
            >
              <ArrowDownIcon size={20} />
            </button>
          ) : null}
        </div>

        {/* Connection unreachable bar: one line above the dock (`docs/design.md` §7) */}
        {backend.connectionState === "unreachable" ? (
          <div
            role="status"
            data-region="connection-banner"
            className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
          >
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-between gap-3 px-3 py-1 sm:px-4">
              <span className="truncate text-sm text-[var(--text-secondary)]">
                Can&apos;t reach {backend.displayName}
              </span>
              <button
                type="button"
                onClick={() => onRetryConnection(backend.backendId)}
                className="touch-target state-transition shrink-0 rounded-xl px-3 text-sm font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
              >
                Retry
              </button>
            </div>
          </div>
        ) : null}

        {/* Region 2: Dock (directly above composer; disappears when empty, max 1/3 viewport) */}
        {dockMounted ? (
          <Suspense fallback={null}>
            <Dock
              backend={backend}
              allBackends={allBackendsList}
              sessionId={sessionId}
              replyTargetQuestionId={replyTarget?.question_id ?? null}
              onBindQuestionToComposer={handleBindQuestionToComposer}
              onMessageSent={handleMessageSent}
              onUnauthorized={onUnauthorized}
            />
          </Suspense>
        ) : null}

        {/* Lazy-loaded Live Voice docked strip & expandable hands-free sheet */}
        {liveVoiceMounted && liveVoiceCap && canLiveVoice ? (
          <Suspense fallback={null}>
            <LiveVoiceController
              controllerRef={liveVoiceControllerRef}
              backendId={backend.backendId}
              origin={backend.origin}
              sessionId={sessionId}
              capability={liveVoiceCap}
              liveCall={activeLiveCall}
              lastEndedLiveCall={activeThread?.lastEndedLiveCall ?? null}
              needsYouCount={totalNeedsYouCount}
              startRequestSeq={liveVoiceStartSeq}
              onLocalCallChange={setLocalLiveCallId}
              onNotice={handleLiveVoiceNotice}
              onFocusNeedsYou={handleFocusNeedsYou}
              onUnauthorized={() => onUnauthorized?.(backend.backendId)}
            />
          </Suspense>
        ) : null}

        {/* Region 3: Composer (always unlocked, single thumb-zone action button; archived sessions offer Restore) */}
        {activeSession?.archived ? (
          <footer
            data-testid="archived-session-bar"
            className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
            style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
          >
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-between gap-3 px-3 py-2 sm:px-4">
              <span className="truncate text-sm text-[var(--text-secondary)]">
                Archived session
              </span>
              {canArchiveSessionFor(activeSession) ? (
                <button
                  type="button"
                  data-testid="archived-session-restore-button"
                  onClick={() => void handleRestoreSession(activeSession.id)}
                  className="touch-target state-transition shrink-0 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white hover:opacity-90"
                >
                  Restore
                </button>
              ) : null}
            </div>
          </footer>
        ) : (
          <Composer
            backend={backend}
            sessionId={sessionId}
            isRunActive={isRunActive}
            hiddenOnMobile={search.open}
            replyTarget={replyTarget}
            replyTargetSessionTitle={replyTargetSessionTitle}
            optionsOpen={optionsOpen}
            onOptionsOpenChange={setOptionsOpen}
            onChangeSessionOption={handleChangeSessionOption}
            canLiveVoice={canLiveVoice}
            liveVoiceActive={liveVoiceActive}
            remoteLiveCall={remoteLiveCall}
            liveContextStagingEnabled={liveVoiceCap?.context_staging === true}
            onStartLiveVoice={handleStartLiveVoice}
            onStageLiveContext={handleStageLiveContext}
            onFocus={handleComposerFocus}
            onClearScreen={handleClearScreen}
            onDismissReplyTarget={handleDismissReplyTarget}
            onMessageSent={handleMessageSent}
            onReplySent={handleReplySent}
            onUnauthorized={onUnauthorized}
          />
        )}

        {/* Polite live region for future approval/question announcements (`docs/design.md` §10) */}
        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveAnnouncement}
        </div>
      </div>

      {artifacts.presence.mounted && artifacts.rendered ? (
        <Suspense fallback={null}>
          <ArtifactViewer
            backendId={backend.backendId}
            origin={backend.origin}
            artifact={artifacts.rendered.artifact}
            initialFullscreen={artifacts.rendered.fullscreen}
            visualState={artifacts.open !== null && artifacts.presence.visible ? "open" : "closed"}
            gallery={artifacts.rendered.gallery}
            onSelectArtifact={artifacts.selectFromGallery}
            onReviseDraft={canSend ? handleReviseDraftFromViewer : undefined}
            cardActions={viewerCardActions}
            onClose={artifacts.close}
          />
        </Suspense>
      ) : null}

      {artifacts.indexPresence.mounted ? (
        <Suspense fallback={null}>
          <ArtifactIndexSheet
            open={artifacts.indexOpen}
            visualState={artifacts.indexOpen && artifacts.indexPresence.visible ? "open" : "closed"}
            entries={artifacts.entries}
            links={artifacts.links}
            onOpenArtifact={artifacts.openArtifact}
            onJumpToRow={artifacts.jumpToRow}
            onClose={() => artifacts.setIndexOpen(false)}
          />
        </Suspense>
      ) : null}

      {settingsPresence.mounted ? (
        <Suspense fallback={null}>
          <SettingsView
            backend={effectiveHomeBackend}
            secondaryBackends={secondaryBackends}
            unpairBusy={unpairBusy}
            unpairError={unpairError}
            visualState={settingsOpen && settingsPresence.visible ? "open" : "closed"}
            onAddSecondaryBackend={onAddSecondaryBackend}
            onRemoveSecondaryBackend={onRemoveSecondaryBackend}
            onRetrySecondaryBackend={(id) => onRetryConnection(id)}
            onUnpair={onUnpair}
            onClose={handleCloseSettings}
          />
        </Suspense>
      ) : null}

      {drawerOpen || !desktopViewport ? (
        <Suspense fallback={null}>
          <SessionDrawer
            {...navProps}
            open={drawerOpen}
            dragHandleRef={drawerDragHandleRef}
            onClose={() => setDrawerOpen(false)}
          />
        </Suspense>
      ) : null}
      {palettePresence.mounted ? (
        <Suspense fallback={null}>
          <SessionPalette
            open={paletteOpen}
            visualState={paletteOpen && palettePresence.visible ? "open" : "closed"}
            hasMultipleSessions={hasMultipleSessions}
            ordered={unfilteredOrderedSessions}
            activeSessionId={sessionId}
            showBackendLabel={hasMultipleBackends}
            metadataVisibility={metadataVisibility}
            canCreateSession={canCreateSession}
            createDisabled={backend.connectionState === "unreachable" || creatingSession}
            onCreateSession={handleStartNewSession}
            sessionOptions={activeSessionOptions}
            isRunActive={isRunActive}
            canSend={canSend}
            onOpenSessionOptions={() => setOptionsOpen(true)}
            onChangeSessionOption={handleChangeSessionOption}
            artifactCount={artifacts.entries.length}
            linkCount={artifacts.links.length}
            canSearchBackend={canSearchBackend}
            origin={backend.origin}
            onOpenArtifactIndex={() => artifacts.setIndexOpen(true)}
            onOpenSearch={search.openSearch}
            onOpenSettings={handleOpenSettings}
            canLiveVoice={canLiveVoice}
            liveVoiceActive={liveVoiceActive}
            remoteLiveCall={remoteLiveCall}
            onStartLiveVoice={handleStartLiveVoice}
            onSelectSearchMatch={handleSelectPaletteSearchMatch}
            onSelect={handleSelectSession}
            onClose={() => setPaletteOpen(false)}
          />
        </Suspense>
      ) : null}
      {newSessionPresence.mounted && createSessionSpec.spec ? (
        <Suspense fallback={null}>
          <NewSessionSheet
            open={newSessionOpen}
            visualState={newSessionOpen && newSessionPresence.visible ? "open" : "closed"}
            spec={createSessionSpec.spec}
            disabled={backend.connectionState === "unreachable"}
            busy={creatingSession}
            error={createSessionError}
            onSubmit={handleSubmitNewSession}
            onClose={() => {
              setNewSessionOpen(false);
              setCreateSessionError(null);
            }}
          />
        </Suspense>
      ) : null}

      {dropActive ? (
        <div
          data-testid="shell-drop-overlay"
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-[var(--surface-canvas)]/80 p-4 backdrop-blur-[2px]"
        >
          <div className="flex h-full w-full items-center justify-center rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--accent-subtle)]/40">
            <span className="rounded-xl bg-[var(--surface-canvas)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] shadow-sm">
              Drop files to attach
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
