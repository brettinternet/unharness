import {
  type Attachment,
  type CreateSessionRequest,
  generateUuidV7,
  type LiveComposerPresence,
  type MessageFeedbackRequest,
  type MessageResolutionRequest,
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
import { focusNeedsYouDock } from "../lib/a11y";
import { UspApiError } from "../lib/api-error";
import { clearClearedThroughSeq, getClearedThroughSeq, setClearedThroughSeq } from "../lib/clear";
import {
  DEFAULT_LOCAL_DRAFT_TITLE,
  isLocalDraftSessionId,
  type LocalDraftSession,
  localDraftToSessionSummary,
  mergeSessionsWithLocalDrafts,
} from "../lib/draft-sessions";
import type { MessageJumpTarget } from "../lib/markdown";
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
import { savePersistedBackend, savePersistedDraft } from "../lib/storage";
import { hasWaitingAppUpdate, onAppUpdateReady } from "../lib/sw";
import { formatFullTimestamp, insertQuoteIntoDraft } from "../lib/thread-ergonomics";
import { buildSettledTimeline, type RunTelemetry } from "../lib/timeline";
import { focusComposerAtEnd, useArtifactCardActions } from "../lib/useArtifactCardActions";
import { useArtifactNavigation } from "../lib/useArtifactNavigation";
import {
  useShellEnvironment,
  useShellGestures,
  useShellKeyboardShortcuts,
} from "../lib/useShellEnvironment";
import { useThreadSearch } from "../lib/useThreadSearch";
import type { MessageSpeechPhase, MessageSpeechPlayer } from "../lib/voice-tts";
import { type BackendState, toPersistedBackendRecord, useAppStore } from "../state/store";
import { Composer, type ComposerLiveHandle } from "./Composer";
import { ConnectionBanner } from "./ConnectionBanner";
import { EdgeNoticeToast } from "./EdgeNoticeToast";
import { ArrowDownIcon } from "./Icons";
import type { LiveVoiceControllerHandle } from "./LiveVoiceController";
import type { DrawerDragHandle } from "./SessionDrawer";
import type { PaletteSearchBackend } from "./SessionPalette";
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
const RunInspectorSheet = lazy(() =>
  import("./RunInspectorSheet").then((m) => ({ default: m.RunInspectorSheet })),
);
const UsageSheet = lazy(() => import("./UsageSheet").then((m) => ({ default: m.UsageSheet })));
const Dock = lazy(() => import("./Dock").then((m) => ({ default: m.Dock })));
const SettingsView = lazy(() =>
  import("./SettingsView").then((m) => ({ default: m.SettingsView })),
);
const NewSessionSheet = lazy(() =>
  import("./NewSessionSheet").then((m) => ({ default: m.NewSessionSheet })),
);
const DeleteSessionDialog = lazy(() =>
  import("./Dialogs").then((m) => ({ default: m.DeleteSessionDialog })),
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
  const migratedPushKeyBackendRef = useRef<string | null>(null);
  const homeSealedPreviews =
    typeof effectiveHomeBackend.capabilities.push === "object" &&
    effectiveHomeBackend.capabilities.push !== null &&
    effectiveHomeBackend.capabilities.push.sealed_previews === true;

  useEffect(() => {
    if (!effectiveHomeBackend.isHome || !homeSealedPreviews) return;
    if (effectiveHomeBackend.connectionState !== "live") return;
    if (migratedPushKeyBackendRef.current === effectiveHomeBackend.backendId) return;
    migratedPushKeyBackendRef.current = effectiveHomeBackend.backendId;
    void import("../lib/push").then(({ migrateLegacyPushPreviewKey }) =>
      migrateLegacyPushPreviewKey({
        backendId: effectiveHomeBackend.backendId,
        origin: effectiveHomeBackend.origin,
        displayName: effectiveHomeBackend.displayName,
        sealedPreviewsSupported: true,
      }),
    );
  }, [
    effectiveHomeBackend.backendId,
    effectiveHomeBackend.connectionState,
    effectiveHomeBackend.displayName,
    effectiveHomeBackend.isHome,
    effectiveHomeBackend.origin,
    homeSealedPreviews,
  ]);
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
  const [pendingDeleteSession, setPendingDeleteSession] = useState<{
    backendId: string;
    sessionId: string;
    title: string;
  } | null>(null);
  const [deletingSession, setDeletingSession] = useState(false);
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
    () =>
      allBackendsList.reduce(
        (sum, b) => sum + Object.keys(b.sessions).length + Object.keys(b.localDraftSessions).length,
        0,
      ),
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
  const [inspectedRun, setInspectedRun] = useState<RunTelemetry | null>(null);
  const lastInspectedRunRef = useRef<RunTelemetry | null>(null);
  if (inspectedRun !== null) {
    lastInspectedRunRef.current = inspectedRun;
  }
  const runInspectorPresence = useAnimatedPresence(inspectedRun !== null);
  const handleCloseRunInspector = useCallback(() => {
    setInspectedRun(null);
  }, []);
  const usageBackends = useMemo(
    () =>
      allBackendsList.filter(
        (candidate) =>
          candidate.capabilities.usage_summary === true && candidate.scopes.includes("read"),
      ),
    [allBackendsList],
  );
  const [usageView, setUsageView] = useState<{ backendId?: string } | null>(null);
  const lastUsageViewRef = useRef<{ backendId?: string }>({});
  if (usageView !== null) {
    lastUsageViewRef.current = usageView;
  }
  const usageOpen = usageView !== null && usageBackends.length > 0;
  const usagePresence = useAnimatedPresence(usageOpen);
  const handleOpenUsage = useCallback(() => setUsageView({}), []);
  const handleCloseUsage = useCallback(() => setUsageView(null), []);
  const canOpenActiveBackendUsage = usageBackends.some(
    (candidate) => candidate.backendId === backend.backendId,
  );
  const handleOpenUsageFromRun = useCallback(() => {
    setInspectedRun(null);
    setUsageView({ backendId: backend.backendId });
  }, [backend.backendId]);
  const handleActiveBackendUnauthorized = useMemo(
    () => (onUnauthorized ? () => onUnauthorized(backend.backendId) : undefined),
    [backend.backendId, onUnauthorized],
  );
  useEffect(() => {
    setInspectedRun(null);
  }, [backend.backendId, sessionId]);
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

  // Surface newly precached PWA builds without interrupting an active session, and apply
  // automatically when returning to the tab if idle (no live voice call or focused input).
  useEffect(() => {
    let applyPendingUpdate: (() => void) | null = null;
    const unsubscribe = onAppUpdateReady((applyUpdate) => {
      applyPendingUpdate = applyUpdate;
      noticeManager.push({
        id: "app-update-ready",
        message: "Update ready",
        action: {
          label: "Reload",
          onAction: applyUpdate,
        },
        durationMs: 30_000,
      });
    });

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible" || !applyPendingUpdate || !hasWaitingAppUpdate()) {
        return;
      }
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLTextAreaElement || activeEl instanceof HTMLInputElement) {
        return;
      }
      const { backends } = useAppStore.getState();
      for (const b of Object.values(backends)) {
        for (const t of Object.values(b.threads)) {
          if (t.liveCall) return;
        }
      }
      applyPendingUpdate();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [noticeManager]);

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

  const backendsForOrdering = useMemo(
    () =>
      allBackendsList.map((b) => ({
        ...b,
        sessions: mergeSessionsWithLocalDrafts(b.sessions, b.localDraftSessions),
      })),
    [allBackendsList],
  );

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
      const counts: Record<string, number> = {};
      for (const a of Object.values(b.pendingApprovals)) {
        counts[a.session_id] = (counts[a.session_id] ?? 0) + 1;
      }
      for (const q of Object.values(b.openQuestions)) {
        counts[q.session_id] = (counts[q.session_id] ?? 0) + 1;
      }
      for (const s of Object.values(b.sessions)) {
        if ((b.backendId === backend.backendId && s.id === sessionId) || s.archived) continue;
        attention += counts[s.id] ?? 0;
        unread += s.unread_count;
      }
    }
    return { attention, unread };
  }, [allBackendsList, backend.backendId, sessionId]);

  const cleanupEmptyLocalDraft = useCallback((targetBackendId: string, targetSessionId: string) => {
    if (!isLocalDraftSessionId(targetSessionId)) return;
    const store = useAppStore.getState();
    const targetBackend = store.backends[targetBackendId];
    if (!targetBackend || !(targetSessionId in targetBackend.localDraftSessions)) return;
    const hasText = (targetBackend.composerDrafts[targetSessionId]?.trim().length ?? 0) > 0;
    const hasAttachments = (targetBackend.composerAttachments[targetSessionId]?.length ?? 0) > 0;
    if (!hasText && !hasAttachments) {
      store.removeLocalDraftSession(targetBackendId, targetSessionId);
    }
  }, []);

  const handleSelectSession = useCallback(
    (nextSessionId: string, targetBackendId?: string) => {
      const resolvedBackendId = targetBackendId ?? backend.backendId;
      const store = useAppStore.getState();
      if (resolvedBackendId !== backend.backendId || nextSessionId !== sessionId) {
        cleanupEmptyLocalDraft(backend.backendId, sessionId);
      }
      store.setActiveBackend(resolvedBackendId, nextSessionId);
      const updated = useAppStore.getState().backends[resolvedBackendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
      if (isLocalDraftSessionId(nextSessionId)) {
        const rootRoute: AppRoute = { kind: "root" };
        navigateAppRoute(rootRoute, "replace");
        useAppStore.getState().setRoute(rootRoute);
        return;
      }
      const nextRoute: AppRoute =
        updated && !updated.isHome
          ? { kind: "session", backendId: resolvedBackendId, sessionId: nextSessionId }
          : { kind: "session", sessionId: nextSessionId };
      navigateAppRoute(nextRoute, "push");
      useAppStore.getState().setRoute(nextRoute);
    },
    [backend.backendId, cleanupEmptyLocalDraft, sessionId],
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

  const activeLocalDraft = backend.localDraftSessions[sessionId];
  const isLocalDraftActive = Boolean(activeLocalDraft);
  const activeSession =
    backend.sessions[sessionId] ??
    (activeLocalDraft ? localDraftToSessionSummary(activeLocalDraft) : undefined);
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
  const creatableBackends = useMemo(
    () =>
      allBackendsList.flatMap((candidate) => {
        if (!candidate.scopes.includes("send")) return [];
        const resolved = resolveCreateSessionSpec(candidate.capabilities.create_session);
        return resolved.supported
          ? [
              {
                backendId: candidate.backendId,
                displayName: candidate.displayName,
                spec: resolved.spec ?? {},
                disabled: candidate.connectionState === "unreachable",
                hasFormFields: resolved.hasFormFields,
              },
            ]
          : [];
      }),
    [allBackendsList],
  );
  const canCreateSession = creatableBackends.length > 0;
  const createSessionDisabled = creatingSession || creatableBackends.every((b) => b.disabled);
  const defaultCreateBackendId = useMemo(
    () =>
      (
        creatableBackends.find((b) => b.backendId === backend.backendId && !b.disabled) ??
        creatableBackends.find((b) => b.backendId === backendFilter && !b.disabled) ??
        creatableBackends.find((b) => !b.disabled) ??
        creatableBackends[0]
      )?.backendId,
    [backend.backendId, backendFilter, creatableBackends],
  );
  const canRenameSessionFor = useCallback(
    (target: SessionSummary, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(target.id)) {
        return owner.scopes.includes("send");
      }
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
  const canDeleteSessionFor = useCallback(
    (target: SessionSummary, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(target.id)) {
        return true;
      }
      return (
        owner.scopes.includes("read") &&
        owner.scopes.includes("send") &&
        resolveSessionCapabilities(owner.capabilities, owner.defaultBusyMode, target).deleteSession
      );
    },
    [backend],
  );

  const canApprove = backend.scopes.includes("approve") && activeSessionCaps.approvals;
  const canStop = canSend && activeSessionCaps.stop;
  const canRetryWait = canSend && backend.capabilities.wait_status === true;
  const canDeleteMessage = activeSessionCaps.deleteMessage && canRead && canSend;
  const canDismissQuestion = activeSessionCaps.dismissQuestion && canRead && canSend;
  const canFeedbackMessage = activeSessionCaps.messageFeedback && canRead && canSend;
  const canResolveMessage = activeSessionCaps.messageResolution && canRead && canSend;
  const voiceTtsCap = activeSessionCaps.voiceTts;
  const canReadAloud = voiceTtsCap !== null && canRead;
  const canSearchBackend = backend.capabilities.search === true && canRead;
  const searchBackends = useMemo<readonly PaletteSearchBackend[]>(
    () =>
      allBackendsList
        .filter(
          (candidate) =>
            candidate.capabilities.search === true && candidate.scopes.includes("read"),
        )
        .map((candidate) => ({
          backendId: candidate.backendId,
          displayName: candidate.displayName,
          origin: candidate.origin,
        })),
    [allBackendsList],
  );
  const canSearchSession =
    (activeSession?.capabilities?.search ?? backend.capabilities.search) === true && canRead;
  const liveVoiceCap = activeSessionCaps.liveVoice;
  const canLiveVoice = liveVoiceCap !== null && canRead && canSend && !activeSession?.archived;
  const activeLiveCall = activeThread?.liveCall ?? null;
  const [localLiveCallId, setLocalLiveCallId] = useState<string | null>(null);
  const [liveVoiceMounted, setLiveVoiceMounted] = useState<boolean>(activeLiveCall !== null);
  const [liveVoiceStartSeq, setLiveVoiceStartSeq] = useState(0);
  const liveVoiceControllerRef = useRef<LiveVoiceControllerHandle | null>(null);
  const composerLiveRef = useRef<ComposerLiveHandle | null>(null);

  useEffect(() => {
    if (activeLiveCall !== null) {
      setLiveVoiceMounted(true);
    }
  }, [activeLiveCall]);

  const liveVoiceActive = localLiveCallId !== null;
  const remoteLiveCall = activeLiveCall !== null && activeLiveCall.callId !== localLiveCallId;

  const [speechState, setSpeechState] = useState<{
    messageId: string | null;
    phase: MessageSpeechPhase;
  }>({ messageId: null, phase: "idle" });
  const speechPlayerRef = useRef<MessageSpeechPlayer | null>(null);
  const speechAudioRef = useRef<HTMLAudioElement | null>(null);

  const stopMessageSpeech = useCallback(() => {
    speechPlayerRef.current?.stop();
  }, []);

  useEffect(() => {
    const reset = () => speechPlayerRef.current?.resetSession();
    reset();
    return reset;
  }, [backend.backendId, sessionId]);

  const handleToggleSpeechMessage = useCallback(
    (messageId: string) => {
      if (!canReadAloud || !voiceTtsCap) return;
      if (typeof Audio !== "undefined" && !speechAudioRef.current) {
        speechAudioRef.current = new Audio();
      }
      const audio = speechAudioRef.current ?? undefined;
      if (speechPlayerRef.current) {
        speechPlayerRef.current.toggle({
          backendId: backend.backendId,
          origin: backend.origin,
          sessionId,
          messageId,
          capability: voiceTtsCap,
          audio,
        });
        return;
      }
      void import("../lib/voice-tts").then(({ MessageSpeechPlayer }) => {
        if (!speechPlayerRef.current) {
          speechPlayerRef.current = new MessageSpeechPlayer({
            onStateChange: setSpeechState,
            onError: (message) => {
              noticeManager.push({ id: "message-speech-error", message });
            },
          });
        }
        speechPlayerRef.current.toggle({
          backendId: backend.backendId,
          origin: backend.origin,
          sessionId,
          messageId,
          capability: voiceTtsCap,
          audio,
        });
      });
    },
    [backend.backendId, backend.origin, canReadAloud, noticeManager, sessionId, voiceTtsCap],
  );

  const handleStartLiveVoice = useCallback(() => {
    if (!canLiveVoice) return;
    stopMessageSpeech();
    if (liveVoiceControllerRef.current) {
      liveVoiceControllerRef.current.startOrFocus();
      return;
    }
    setLiveVoiceMounted(true);
    setLiveVoiceStartSeq((seq) => seq + 1);
  }, [canLiveVoice, stopMessageSpeech]);

  const handleStageLiveContext = useCallback(
    async (input: { text?: string; attachments?: Attachment[] }) => {
      if (!liveVoiceControllerRef.current) return false;
      return await liveVoiceControllerRef.current.stageContext(input);
    },
    [],
  );

  const handleLiveComposerPresenceChange = useCallback((presence: LiveComposerPresence) => {
    liveVoiceControllerRef.current?.updateComposerPresence(presence);
  }, []);

  const handlePullComposerDraft = useCallback(() => {
    return composerLiveRef.current?.consumeDraftForLiveVoice() ?? null;
  }, []);

  const handleLiveVoiceNotice = useCallback(
    (message: string, action?: { label: string; onAction: () => void }) => {
      noticeManager.push({
        message,
        ...(action ? { action } : {}),
      });
    },
    [noticeManager],
  );

  const handleFocusNeedsYou = useCallback(() => {
    focusNeedsYouDock();
  }, []);

  const [approvalsInView, setApprovalsInView] = useState<ReadonlySet<string>>(() => new Set());
  const handleApprovalInViewChange = useCallback((approvalId: string, inView: boolean) => {
    setApprovalsInView((prev) => {
      if (prev.has(approvalId) === inView) return prev;
      const next = new Set(prev);
      if (inView) next.add(approvalId);
      else next.delete(approvalId);
      return next;
    });
  }, []);

  const [questionsInView, setQuestionsInView] = useState<ReadonlySet<string>>(() => new Set());
  const handleQuestionInViewChange = useCallback((questionId: string, inView: boolean) => {
    setQuestionsInView((prev) => {
      if (prev.has(questionId) === inView) return prev;
      const next = new Set(prev);
      if (inView) next.add(questionId);
      else next.delete(questionId);
      return next;
    });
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
    hydrated:
      !!backend.sessionsLoaded &&
      allBackendsList.every((b) => b.sessionsLoaded || b.connectionState === "unreachable"),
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

  const [pendingCrossSessionMatch, setPendingCrossSessionMatch] = useState<{
    backendId: string;
    match: SearchMatch;
  } | null>(null);

  const handleSelectPaletteSearchMatch = useCallback(
    (match: SearchMatch, targetBackendId?: string) => {
      const resolvedBackendId = targetBackendId ?? backend.backendId;
      if (resolvedBackendId !== backend.backendId || match.session_id !== sessionId) {
        setPendingCrossSessionMatch({ backendId: resolvedBackendId, match });
        handleSelectSession(match.session_id, resolvedBackendId);
      } else {
        void search.jumpToMatch(match);
      }
    },
    [backend.backendId, handleSelectSession, search.jumpToMatch, sessionId],
  );

  useEffect(() => {
    if (
      pendingCrossSessionMatch !== null &&
      pendingCrossSessionMatch.backendId === backend.backendId &&
      pendingCrossSessionMatch.match.session_id === sessionId
    ) {
      const { match } = pendingCrossSessionMatch;
      setPendingCrossSessionMatch(null);
      void search.jumpToMatch(match);
    }
  }, [backend.backendId, pendingCrossSessionMatch, search.jumpToMatch, sessionId]);

  const handleJumpToMessage = useCallback(
    (target: MessageJumpTarget) => {
      void search.jumpToMatch({
        session_id: sessionId,
        seq: target.seq,
        ts: new Date().toISOString(),
        kind: "message",
        message_id: target.messageId,
        snippet: "",
      });
    },
    [search.jumpToMatch, sessionId],
  );

  const effectiveThreadJumpTarget = search.activeTarget ?? artifacts.jumpTarget;
  const anyOverlayOpen =
    settingsOpen ||
    usageOpen ||
    drawerOpen ||
    paletteOpen ||
    newSessionOpen ||
    artifacts.open !== null ||
    artifacts.indexOpen;

  const handleTogglePalette = useCallback(() => {
    setPaletteOpen((prev) => {
      if (!prev) {
        setDrawerOpen(false);
      }
      return !prev;
    });
  }, []);

  const handleToggleArtifactIndex = useCallback(() => {
    artifacts.setIndexOpen((prev) => !prev);
  }, [artifacts.setIndexOpen]);

  const handleComposerFocus = useCallback(() => {
    if (search.open) {
      search.close();
    }
  }, [search.close, search.open]);

  const handleOpenSettings = useCallback(() => {
    settingsPushedInAppRef.current = true;
    const nextRoute: AppRoute = { kind: "settings" };
    navigateAppRoute(nextRoute, "push");
    useAppStore.getState().setRoute(nextRoute);
  }, []);

  useShellKeyboardShortcuts({
    backendId: backend.backendId,
    sessionId,
    overlayOpen: anyOverlayOpen,
    searchOpen: search.open,
    canLiveVoice,
    onTogglePalette: handleTogglePalette,
    onOpenSearch: search.openSearch,
    onOpenSettings: handleOpenSettings,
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
        question.options.length === 0 &&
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
        input.focus({ preventScroll: true });
      }
      if (search.open) {
        requestAnimationFrame(() => {
          const currentInput = document.getElementById("composer-input");
          if (currentInput instanceof HTMLTextAreaElement) {
            currentInput.focus({ preventScroll: true });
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

  const handleResolveMessage = useCallback(
    async (messageId: string, body: MessageResolutionRequest) => {
      try {
        const { setMessageResolution } = await import("../lib/session-actions");
        await setMessageResolution(backend.origin, sessionId, messageId, body);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
          throw err;
        }
        noticeManager.push({
          id: `resolution-error:${messageId}`,
          message: err instanceof Error ? err.message : "Could not update card status",
        });
        throw err;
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
  const newSessionPresence = useAnimatedPresence(newSessionOpen && canCreateSession);

  const { handleReviseDraft: handleReviseDraftFromViewer, cardActions: viewerCardActions } =
    useArtifactCardActions({
      backendId: backend.backendId,
      sessionId,
      artifacts: settledResult.artifacts,
      canSend,
      onOpenArtifact: artifacts.openArtifact,
      deferFocus: true,
    });

  const handleCloseSettings = useCallback(() => {
    const nextRoute: AppRoute = isLocalDraftSessionId(sessionId)
      ? { kind: "root" }
      : backend.isHome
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

  const openLocalDraftSession = useCallback(
    (
      request?: Omit<CreateSessionRequest, "idempotency_key" | "initial_message">,
      targetBackendId: string = defaultCreateBackendId ?? backend.backendId,
    ) => {
      const entry = creatableBackends.find((c) => c.backendId === targetBackendId);
      const spec = entry?.spec;
      const agent =
        request?.agent_id && spec?.agents
          ? spec.agents.find((a) => a.id === request.agent_id)
          : undefined;
      const contextOption =
        request?.context_id && spec?.contexts
          ? spec.contexts.find((c) => c.id === request.context_id)
          : undefined;
      const title =
        typeof request?.title === "string" && request.title.trim().length > 0
          ? request.title.trim()
          : DEFAULT_LOCAL_DRAFT_TITLE;
      const draft: LocalDraftSession = {
        id: `draft:${generateUuidV7()}`,
        title,
        createdAt: new Date().toISOString(),
        createRequest: { ...(request ?? {}) },
        ...(agent ? { agent } : {}),
        ...(contextOption?.entries ? { context: contextOption.entries } : {}),
      };
      useAppStore.getState().addLocalDraftSession(targetBackendId, draft);
      if (spec?.options && spec.options.length > 0) {
        const overrides = request?.options as Record<string, SessionOptionValue> | undefined;
        const initialOptions = overrides
          ? spec.options.map((opt) =>
              Object.hasOwn(overrides, opt.id)
                ? ({ ...opt, value: overrides[opt.id] } as SessionOption)
                : opt,
            )
          : spec.options;
        useAppStore.getState().setSessionOptions(targetBackendId, draft.id, initialOptions, false);
      }
      setNewSessionOpen(false);
      handleSelectSession(draft.id, targetBackendId);
      useAppStore.getState().announce(`Started new session ${draft.title}`);
      requestAnimationFrame(() => focusComposerAtEnd());
    },
    [backend.backendId, creatableBackends, defaultCreateBackendId, handleSelectSession],
  );

  const handleSubmitNewSession = useCallback(
    async (
      request: CreateSessionRequest,
      targetBackendId: string = defaultCreateBackendId ?? backend.backendId,
    ) => {
      const targetBackend = useAppStore.getState().backends[targetBackendId] ?? backend;
      if (creatingSession || targetBackend.connectionState === "unreachable") return;
      // When there is no initial message, keep the session client-local until the first send
      // so closing or navigating away without a composer draft leaves no empty server session.
      if (!request.initial_message || request.initial_message.trim().length === 0) {
        const { idempotency_key: _key, initial_message: _msg, ...rest } = request;
        openLocalDraftSession(rest, targetBackend.backendId);
        return;
      }
      setCreatingSession(true);
      setCreateSessionError(null);
      try {
        const { createSession } = await import("../lib/session-actions");
        const res = await createSession(targetBackend.origin, request);
        applySessionSummary(res.session, targetBackend.backendId);
        setNewSessionOpen(false);
        handleSelectSession(res.session.id, targetBackend.backendId);
        useAppStore.getState().announce(`Created session ${res.session.title}`);
        requestAnimationFrame(() => focusComposerAtEnd());
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.(targetBackend.backendId);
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
      backend,
      creatingSession,
      defaultCreateBackendId,
      handleSelectSession,
      newSessionOpen,
      noticeManager,
      onUnauthorized,
      openLocalDraftSession,
    ],
  );

  const handleEnsureSession = useCallback(async (): Promise<string | null> => {
    const store = useAppStore.getState();
    const currentBackend = store.backends[backend.backendId];
    const draft = currentBackend?.localDraftSessions[sessionId];
    if (!currentBackend || !draft) return null;
    if (currentBackend.connectionState === "unreachable") {
      store.setComposerError(backend.backendId, sessionId, "Offline — reconnect to start session");
      return null;
    }
    try {
      const { createSession } = await import("../lib/session-actions");
      const res = await createSession(currentBackend.origin, {
        idempotency_key: generateUuidV7(),
        ...draft.createRequest,
      });
      applySessionSummary(res.session, backend.backendId);
      useAppStore.getState().removeLocalDraftSession(backend.backendId, draft.id);
      handleSelectSession(res.session.id, backend.backendId);
      return res.session.id;
    } catch (err) {
      if (err instanceof UspApiError && err.status === 401) {
        onUnauthorized?.(backend.backendId);
        return null;
      }
      const message = err instanceof Error ? err.message : "Could not create session";
      useAppStore.getState().setComposerError(backend.backendId, sessionId, message);
      return null;
    }
  }, [applySessionSummary, backend.backendId, handleSelectSession, onUnauthorized, sessionId]);

  const handleStartNewSession = useCallback(() => {
    if (!canCreateSession || createSessionDisabled) return;
    const singleTarget = creatableBackends.length === 1 ? creatableBackends[0] : undefined;
    if (singleTarget && !singleTarget.hasFormFields) {
      const onlyTargetId = singleTarget.backendId;
      // Reuse the current empty local draft on that backend instead of stacking multiple empty drafts.
      if (
        onlyTargetId === backend.backendId &&
        isLocalDraftSessionId(sessionId) &&
        sessionId in backend.localDraftSessions
      ) {
        const hasText = (backend.composerDrafts[sessionId]?.trim().length ?? 0) > 0;
        const hasAttachments = (backend.composerAttachments[sessionId]?.length ?? 0) > 0;
        if (!hasText && !hasAttachments) {
          requestAnimationFrame(() => focusComposerAtEnd());
          return;
        }
      }
      openLocalDraftSession(undefined, onlyTargetId);
      return;
    }
    setCreateSessionError(null);
    setNewSessionOpen(true);
  }, [
    backend.backendId,
    backend.composerAttachments,
    backend.composerDrafts,
    backend.localDraftSessions,
    canCreateSession,
    creatableBackends,
    createSessionDisabled,
    openLocalDraftSession,
    sessionId,
  ]);

  const handleRenameSession = useCallback(
    async (targetSessionId: string, nextTitle: string | null, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(targetSessionId)) {
        const resolvedTitle = nextTitle ?? DEFAULT_LOCAL_DRAFT_TITLE;
        useAppStore
          .getState()
          .renameLocalDraftSession(owner.backendId, targetSessionId, resolvedTitle);
        useAppStore.getState().announce(`Renamed session to ${resolvedTitle}`);
        return;
      }
      try {
        const { renameSession } = await import("../lib/session-actions");
        const res = await renameSession(owner.origin, targetSessionId, nextTitle);
        applySessionSummary(res.session, owner.backendId);
        useAppStore
          .getState()
          .announce(
            nextTitle === null
              ? `Reset session title to ${res.session.title}`
              : `Renamed session to ${res.session.title}`,
          );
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

  const selectFallbackSessionAfterRemoval = useCallback(
    (ownerBackendId: string, removedSessionId: string) => {
      if (ownerBackendId !== backend.backendId || removedSessionId !== sessionId) return;
      const latest = useAppStore.getState().backends[ownerBackendId];
      const allSessions = Object.values(latest?.sessions ?? {});
      const next =
        allSessions.find((s) => s.default && !s.archived && s.id !== removedSessionId) ??
        allSessions.find((s) => !s.archived && s.id !== removedSessionId) ??
        allSessions.find((s) => s.id !== removedSessionId);
      if (next) {
        handleSelectSession(next.id, ownerBackendId);
      }
    },
    [backend.backendId, handleSelectSession, sessionId],
  );

  const performDeleteSession = useCallback(
    async (targetSessionId: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(targetSessionId)) {
        useAppStore.getState().removeLocalDraftSession(owner.backendId, targetSessionId);
        useAppStore.getState().announce("Discarded draft session");
        selectFallbackSessionAfterRemoval(owner.backendId, targetSessionId);
        return;
      }
      const title = owner.sessions[targetSessionId]?.title || targetSessionId;
      try {
        const { deleteSession } = await import("../lib/session-actions");
        await deleteSession(owner.origin, targetSessionId);
        useAppStore.getState().applyStreamEvent(owner.backendId, {
          stream: "backend",
          event: {
            known: true,
            event: "session.deleted",
            data: { session_id: targetSessionId },
          },
        });
        const updated = useAppStore.getState().backends[owner.backendId];
        if (updated) {
          void savePersistedBackend(toPersistedBackendRecord(updated));
        }
        useAppStore.getState().announce(`Deleted session ${title}`);
        selectFallbackSessionAfterRemoval(owner.backendId, targetSessionId);
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.(owner.backendId);
          return;
        }
        noticeManager.push({
          id: `delete-error:${targetSessionId}`,
          message: err instanceof Error ? err.message : "Could not delete session",
        });
      }
    },
    [backend, noticeManager, onUnauthorized, selectFallbackSessionAfterRemoval],
  );

  const handleDeleteSession = useCallback(
    async (targetSessionId: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(targetSessionId)) {
        await performDeleteSession(targetSessionId, owner.backendId);
        return;
      }
      const target = owner.sessions[targetSessionId];
      // Empty sessions (0 durable events) delete immediately with no confirmation friction.
      if (!target || target.last_seq === 0) {
        await performDeleteSession(targetSessionId, owner.backendId);
        return;
      }
      setPendingDeleteSession({
        backendId: owner.backendId,
        sessionId: targetSessionId,
        title: target.title || targetSessionId,
      });
    },
    [backend, performDeleteSession],
  );

  const handleConfirmDeleteSession = useCallback(async () => {
    if (!pendingDeleteSession || deletingSession) return;
    setDeletingSession(true);
    try {
      await performDeleteSession(pendingDeleteSession.sessionId, pendingDeleteSession.backendId);
      setPendingDeleteSession(null);
    } finally {
      setDeletingSession(false);
    }
  }, [deletingSession, pendingDeleteSession, performDeleteSession]);

  const handleArchiveSession = useCallback(
    async (targetSessionId: string, targetBackendId?: string) => {
      const owner =
        (targetBackendId ? useAppStore.getState().backends[targetBackendId] : undefined) ?? backend;
      if (isLocalDraftSessionId(targetSessionId)) {
        await performDeleteSession(targetSessionId, owner.backendId);
        return;
      }
      // An empty session with no composer draft isn't worth archiving — delete it if supported.
      const target = owner.sessions[targetSessionId];
      const hasDraft =
        (owner.composerDrafts[targetSessionId]?.trim().length ?? 0) > 0 ||
        (owner.composerAttachments[targetSessionId]?.length ?? 0) > 0;
      if (
        target &&
        target.last_seq === 0 &&
        !target.durable &&
        !hasDraft &&
        canDeleteSessionFor(target, owner.backendId)
      ) {
        await performDeleteSession(targetSessionId, owner.backendId);
        return;
      }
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
        selectFallbackSessionAfterRemoval(owner.backendId, targetSessionId);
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
      canDeleteSessionFor,
      handleRestoreSession,
      noticeManager,
      onUnauthorized,
      performDeleteSession,
      selectFallbackSessionAfterRemoval,
    ],
  );

  const activeSessionOptions: readonly SessionOption[] = activeSessionCaps.sessionOptions
    ? (activeThread?.options ?? [])
    : [];

  // Populate session options on demand when supported and not yet received via snapshot.
  useEffect(() => {
    if (
      !activeSessionCaps.sessionOptions ||
      isLocalDraftSessionId(sessionId) ||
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
    (nextTitle: string | null) => handleRenameSession(sessionId, nextTitle, backend.backendId),
    [backend.backendId, handleRenameSession, sessionId],
  );

  const navProps = {
    hasMultipleSessions,
    status: backend.connectionState,
    backendFilterOptions: hasMultipleBackends ? backendFilterOptions : undefined,
    selectedBackendFilter: backendFilter,
    onSelectBackendFilter: hasMultipleBackends ? setBackendFilter : undefined,
    canCreateSession,
    createDisabled: createSessionDisabled,
    creatingSession,
    onCreateSession: handleStartNewSession,
    artifactCount: artifacts.entries.length,
    linkCount: artifacts.links.length,
    onOpenArtifactIndex: () => artifacts.setIndexOpen(true),
    backends: backendsForOrdering,
    activeSessionId: sessionId,
    activeBackendId: backend.backendId,
    showBackendLabel: hasMultipleBackends,
    onSelect: handleSelectSession,
    onTogglePin: handleTogglePin,
    canRenameSession: canRenameSessionFor,
    canArchiveSession: canArchiveSessionFor,
    canDeleteSession: canDeleteSessionFor,
    onRenameSession: handleRenameSession,
    onArchiveSession: handleArchiveSession,
    onRestoreSession: handleRestoreSession,
    onDeleteSession: handleDeleteSession,
    onOpenPalette: () => {
      setDrawerOpen(false);
      setPaletteOpen(true);
    },
    onOpenSettings: handleOpenSettings,
  };

  return (
    <div
      data-region="app-shell"
      data-drop-active={dropActive ? "true" : undefined}
      className="app-shell relative flex overflow-clip bg-[var(--surface-canvas)] text-[var(--text-primary)]"
    >
      {/* biome-ignore lint/a11y/useValidAnchor: in-page skip link moves focus to #composer-input without mutating URL hash */}
      <a
        href="#composer-input"
        data-testid="skip-to-composer"
        onClick={(event) => {
          event.preventDefault();
          const input = document.getElementById("composer-input");
          if (input instanceof HTMLElement) {
            input.focus({ preventScroll: true });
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
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-clip"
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
          hasCustomTitle={activeSession?.custom_title === true}
          onRename={canRenameActiveSession ? handleRenameActiveSession : undefined}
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
          {/* Floating connection pill anchored beneath header (`docs/design.md` §7) */}
          {backend.connectionState === "unreachable" ? (
            <ConnectionBanner
              key={backend.backendId}
              open
              displayName={backend.displayName}
              retrying={backend.connectionRetrying === true}
              onRetry={() => onRetryConnection(backend.backendId)}
            />
          ) : null}
          {notices.length > 0 ? (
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
          ) : null}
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
                canDismissQuestion={canDismissQuestion}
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
                onResolveMessage={canResolveMessage ? handleResolveMessage : undefined}
                speechMessageId={speechState.messageId}
                speechPhase={speechState.phase}
                onToggleSpeechMessage={canReadAloud ? handleToggleSpeechMessage : undefined}
                onInspectRun={setInspectedRun}
                onRetryWait={canRetryWait ? handleRetryWait : undefined}
                onStopWait={canStop ? handleStopWait : undefined}
                onBindQuestionToComposer={handleBindQuestionToComposer}
                onApprovalInViewChange={handleApprovalInViewChange}
                onQuestionInViewChange={handleQuestionInViewChange}
                onJumpToLatestChange={handleJumpToLatestChange}
                onJumpToMessage={handleJumpToMessage}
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

        {/* Region 2: Dock (directly above composer; disappears when empty, max 1/3 viewport) */}
        {dockMounted ? (
          <Suspense fallback={null}>
            <Dock
              backend={backend}
              allBackends={allBackendsList}
              sessionId={sessionId}
              approvalsInView={approvalsInView}
              questionsInView={questionsInView}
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
              onPullComposerDraft={handlePullComposerDraft}
              onFocusNeedsYou={handleFocusNeedsYou}
              onUnauthorized={handleActiveBackendUnauthorized}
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
              <div className="flex shrink-0 items-center gap-2">
                {canDeleteSessionFor(activeSession) && !activeSession.durable ? (
                  <button
                    type="button"
                    data-testid="archived-session-delete-button"
                    onClick={() => void handleDeleteSession(activeSession.id)}
                    className="touch-target state-transition shrink-0 rounded-xl border border-[var(--border-subtle)] px-3.5 text-sm font-medium text-[var(--danger)] hover:bg-[var(--surface-subtle)]"
                  >
                    Delete
                  </button>
                ) : null}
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
            composerLiveRef={composerLiveRef}
            onStartLiveVoice={handleStartLiveVoice}
            onStageLiveContext={handleStageLiveContext}
            onLiveComposerPresenceChange={handleLiveComposerPresenceChange}
            onFocus={handleComposerFocus}
            onClearScreen={handleClearScreen}
            onDismissReplyTarget={handleDismissReplyTarget}
            onMessageSent={handleMessageSent}
            onReplySent={handleReplySent}
            onEnsureSession={isLocalDraftActive ? handleEnsureSession : undefined}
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

      {runInspectorPresence.mounted && lastInspectedRunRef.current ? (
        <Suspense fallback={null}>
          <RunInspectorSheet
            open={inspectedRun !== null}
            visualState={inspectedRun !== null && runInspectorPresence.visible ? "open" : "closed"}
            backendId={backend.backendId}
            origin={backend.origin}
            sessionId={sessionId}
            run={lastInspectedRunRef.current}
            runTracesSupported={activeSessionCaps.runTraces}
            onUnauthorized={handleActiveBackendUnauthorized}
            onOpenUsage={canOpenActiveBackendUsage ? handleOpenUsageFromRun : undefined}
            onClose={handleCloseRunInspector}
          />
        </Suspense>
      ) : null}

      {usagePresence.mounted && usageBackends.length > 0 ? (
        <Suspense fallback={null}>
          <UsageSheet
            open={usageOpen}
            visualState={usageOpen && usagePresence.visible ? "open" : "closed"}
            backends={usageBackends}
            initialBackendId={lastUsageViewRef.current.backendId}
            onSelectSession={(targetSessionId, targetBackendId) => {
              setUsageView(null);
              handleSelectSession(targetSessionId, targetBackendId);
            }}
            onUnauthorized={onUnauthorized}
            onClose={handleCloseUsage}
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
            onOpenUsage={usageBackends.length > 0 ? handleOpenUsage : undefined}
            covered={usageOpen}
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
            backends={backendsForOrdering}
            activeSessionId={sessionId}
            activeBackendId={backend.backendId}
            showBackendLabel={hasMultipleBackends}
            canCreateSession={canCreateSession}
            createDisabled={createSessionDisabled}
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
            searchBackends={searchBackends}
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
      {newSessionPresence.mounted && canCreateSession ? (
        <Suspense fallback={null}>
          <NewSessionSheet
            open={newSessionOpen}
            visualState={newSessionOpen && newSessionPresence.visible ? "open" : "closed"}
            backends={creatableBackends}
            initialBackendId={defaultCreateBackendId}
            disabled={createSessionDisabled}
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

      {pendingDeleteSession ? (
        <Suspense fallback={null}>
          <DeleteSessionDialog
            open
            title={pendingDeleteSession.title}
            busy={deletingSession}
            onConfirm={() => void handleConfirmDeleteSession()}
            onCancel={() => setPendingDeleteSession(null)}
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
