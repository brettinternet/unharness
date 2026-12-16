import type { QuestionRequest } from "@unharness/protocol";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UspApiError } from "../lib/api";
import { buildDraftRevisePrompt } from "../lib/artifact-helpers";
import type { SessionArtifactEntry, SessionLinkEntry } from "../lib/artifact-index";
import { extractFilesFromDataTransfer, hasFilesInDataTransfer } from "../lib/attachment-helpers";
import type { DesktopAttentionBadgeManager } from "../lib/attention";
import { clearClearedThroughSeq, getClearedThroughSeq, setClearedThroughSeq } from "../lib/clear";
import {
  attachStandaloneEdgeSwipeGuard,
  createInteractiveDragHandlers,
  createSwipeHandlers,
  getEdgeSwipeGuardPx,
  isStandalonePwa,
} from "../lib/gestures";
import { useAnimatedPresence } from "../lib/motion";
import type { DevicePresenceReporter } from "../lib/presence";
import { type AppRoute, getRouteSessionId, navigateAppRoute } from "../lib/router";
import type { ThreadSearchMatch } from "../lib/search";
import { countNeedsYouBySession, orderSessions } from "../lib/sessions";
import { savePersistedBackend, savePersistedDraft } from "../lib/storage";
import { insertQuoteIntoDraft } from "../lib/thread-ergonomics";
import { type ArtifactRef, buildSettledTimeline } from "../lib/timeline";
import { type BackendState, toPersistedBackendRecord, useAppStore } from "../state/store";
import { Composer } from "./Composer";
import { ArrowDownIcon, LayersIcon, MenuIcon, SearchIcon, SidebarIcon } from "./Icons";
import type { DrawerDragHandle } from "./SessionDrawer";
import { SessionSidebar } from "./SessionSwitcher";
import { type ThreadSearchTarget, ThreadView } from "./ThreadView";

const SessionDrawer = lazy(() =>
  import("./SessionDrawer").then((m) => ({ default: m.SessionDrawer })),
);

const SessionPalette = lazy(() =>
  import("./SessionPalette").then((m) => ({ default: m.SessionPalette })),
);

const ThreadSearchBar = lazy(() =>
  import("./ThreadSearchBar").then((m) => ({ default: m.ThreadSearchBar })),
);

const EMPTY_SEARCH_MATCHES: ThreadSearchMatch[] = [];
const EMPTY_SESSION_ARTIFACTS: readonly SessionArtifactEntry[] = [];
const EMPTY_SESSION_LINKS: readonly SessionLinkEntry[] = [];
const SEARCH_HISTORY_PAGE_LIMIT = 100;
const MAX_SEARCH_HISTORY_PAGES = 25;

type ArtifactIndexModule = typeof import("../lib/artifact-index");
type SearchModule = typeof import("../lib/search");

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

const SIDEBAR_STORAGE_KEY = "unharness:sidebar-open";

function isDesktopAttentionViewport(): boolean {
  if (typeof window === "undefined") return false;
  const coarse =
    typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return !coarse && window.innerWidth > 768;
}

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
  unpairBusy: boolean;
  unpairError: string | null;
  onRetryConnection: () => void;
  onUnauthorized?: () => void;
  onUnpair: () => void;
}

export function Shell({
  backend,
  unpairBusy,
  unpairError,
  onRetryConnection,
  onUnauthorized,
  onUnpair,
}: ShellProps) {
  const route = useAppStore((state) => state.route);
  const pendingArtifactTarget = useAppStore((state) => state.pendingArtifactTarget);
  const settingsOpen = route.kind === "settings";
  const settingsPushedInAppRef = useRef(false);
  const prevRouteKindRef = useRef(route.kind);
  const artifactLoadTargetKeyRef = useRef<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [activeMatchRowKey, setActiveMatchRowKey] = useState<string | null>(null);
  const [searchJumpSeq, setSearchJumpSeq] = useState(0);
  const [loadingOlderForSearch, setLoadingOlderForSearch] = useState(false);
  const searchLoadGenerationRef = useRef(0);
  const [openArtifact, setOpenArtifact] = useState<{
    artifact: ArtifactRef;
    fullscreen?: boolean;
    gallery?: readonly ArtifactRef[];
  } | null>(null);
  const [artifactIndexOpen, setArtifactIndexOpen] = useState(false);
  const [artifactIndexMod, setArtifactIndexMod] = useState<ArtifactIndexModule | null>(null);
  const [searchMod, setSearchMod] = useState<SearchModule | null>(null);
  const [artifactJumpTarget, setArtifactJumpTarget] = useState<ThreadSearchTarget | null>(null);
  const [explicitReplyQuestionId, setExplicitReplyQuestionId] = useState<string | null>(null);
  const [dismissedQuestionIds, setDismissedQuestionIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [jumpToLatest, setJumpToLatest] = useState<(() => void) | null>(null);
  const [sendScrollSeq, setSendScrollSeq] = useState(0);
  const [dropActive, setDropActive] = useState(false);
  const dragDepthRef = useRef(0);
  const [documentHidden, setDocumentHidden] = useState<boolean>(
    () => typeof document !== "undefined" && document.visibilityState === "hidden",
  );
  const [desktopViewport, setDesktopViewport] = useState<boolean>(() =>
    isDesktopAttentionViewport(),
  );
  const attentionManagerRef = useRef<DesktopAttentionBadgeManager | null>(null);
  const handleJumpToLatestChange = useCallback((jump: (() => void) | null) => {
    setJumpToLatest(() => jump);
  }, []);
  const handleMessageSent = useCallback(() => {
    setSendScrollSeq((seq) => seq + 1);
  }, []);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const liveAnnouncement = useAppStore((state) => state.liveAnnouncement);
  const pendingOpenTarget = useAppStore((state) => state.pendingOpenTarget);
  const pendingSharePayload = useAppStore((state) => state.pendingSharePayload);

  const sessionId = backend.activeSessionId;
  const sessionCount = Object.keys(backend.sessions).length;
  const hasMultipleSessions = sessionCount > 1;
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => readStoredSidebarOpen() ?? hasMultipleSessions,
  );
  const [clearedThroughSeq, setClearedThroughSeqState] = useState<number>(() =>
    getClearedThroughSeq(backend.backendId, sessionId),
  );

  // Sync local `/clear` fold watermark when switching backend or session.
  useEffect(() => {
    setClearedThroughSeqState(getClearedThroughSeq(backend.backendId, sessionId));
  }, [backend.backendId, sessionId]);

  // Sidebar opens itself the moment a second session appears unless the user saved an explicit choice.
  useEffect(() => {
    if (hasMultipleSessions && readStoredSidebarOpen() === null) {
      setSidebarOpen(true);
    }
  }, [hasMultipleSessions]);

  const needsYouBySession = useMemo(
    () => countNeedsYouBySession(backend.pendingApprovals, backend.openQuestions),
    [backend.pendingApprovals, backend.openQuestions],
  );

  const orderedSessions = useMemo(
    () =>
      orderSessions(
        backend.sessions,
        backend.pinnedSessionIds,
        backend.sessionRecency,
        needsYouBySession,
      ),
    [backend.sessions, backend.pinnedSessionIds, backend.sessionRecency, needsYouBySession],
  );

  const otherSessionAttention = useMemo(() => {
    let attention = 0;
    let unread = 0;
    for (const s of Object.values(backend.sessions)) {
      if (s.id === sessionId) continue;
      attention += needsYouBySession[s.id] ?? 0;
      unread += s.unread_count;
    }
    return { attention, unread };
  }, [backend.sessions, needsYouBySession, sessionId]);

  const handleSelectSession = useCallback(
    (nextSessionId: string) => {
      useAppStore.getState().setActiveSession(backend.backendId, nextSessionId);
      const updated = useAppStore.getState().backends[backend.backendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
      const nextRoute: AppRoute = { kind: "session", sessionId: nextSessionId };
      navigateAppRoute(nextRoute, "push");
      useAppStore.getState().setRoute(nextRoute);
    },
    [backend.backendId],
  );

  const handleTogglePin = useCallback(
    (targetSessionId: string) => {
      useAppStore.getState().togglePinnedSession(backend.backendId, targetSessionId);
      const updated = useAppStore.getState().backends[backend.backendId];
      if (updated) {
        void savePersistedBackend(toPersistedBackendRecord(updated));
      }
    },
    [backend.backendId],
  );

  // `Cmd+K` / `Ctrl+K` opens the command palette (sessions when multi-session, plus quick actions).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Sync route session ID with active session and fall back gracefully on unknown sessions.
  useEffect(() => {
    const targetSessionId =
      getRouteSessionId(route) ??
      pendingOpenTarget?.sessionId ??
      pendingArtifactTarget?.sessionId ??
      null;
    if (!targetSessionId) return;

    if (targetSessionId in backend.sessions) {
      if (targetSessionId !== sessionId) {
        useAppStore.getState().setActiveSession(backend.backendId, targetSessionId);
      }
      return;
    }

    if (backend.sessionsLoaded) {
      const fallbackSession =
        Object.values(backend.sessions).find((s) => s.default) ??
        Object.values(backend.sessions)[0];
      const store = useAppStore.getState();
      if (fallbackSession && fallbackSession.id !== sessionId) {
        store.setActiveSession(backend.backendId, fallbackSession.id);
      }
      store.setPendingOpenTarget(null);
      store.setPendingArtifactTarget(null);
      const rootRoute: AppRoute = { kind: "root" };
      navigateAppRoute(rootRoute, "replace");
      store.setRoute(rootRoute);
    }
  }, [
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
  const unreadCount = activeSession?.unread_count ?? 0;
  const hasActiveRuns = activeThread ? Object.keys(activeThread.activeRuns).length > 0 : false;
  const isRunActive = hasActiveRuns || activeSession?.status === "working";
  const canSend = backend.scopes.includes("send");
  const canApprove = backend.scopes.includes("approve") && backend.capabilities.approvals !== false;
  const canDeleteMessage =
    backend.capabilities.delete_message === true &&
    backend.scopes.includes("read") &&
    backend.scopes.includes("send");

  const totalNeedsYouCount =
    Object.keys(backend.pendingApprovals).length + Object.keys(backend.openQuestions).length;
  const hasDockItems =
    totalNeedsYouCount > 0 ||
    backend.dockItems.some((item) => item.group === "background" || item.group === "queued");
  const [dockMounted, setDockMounted] = useState(hasDockItems);

  useEffect(() => {
    if (hasDockItems) {
      setDockMounted(true);
    }
  }, [hasDockItems]);

  // Sync app badge with Needs You count (`docs/design.md` §4).
  useEffect(() => {
    try {
      const nav = navigator as Navigator & {
        setAppBadge?: (count?: number) => Promise<void>;
        clearAppBadge?: () => Promise<void>;
      };
      if (totalNeedsYouCount > 0) {
        void nav.setAppBadge?.(totalNeedsYouCount)?.catch(() => {});
      } else {
        void nav.clearAppBadge?.()?.catch(() => {});
      }
    } catch {
      // App Badging API unsupported.
    }
  }, [totalNeedsYouCount]);
  const totalUnreadCount = useMemo(
    () => Object.values(backend.sessions).reduce((sum, s) => sum + Math.max(0, s.unread_count), 0),
    [backend.sessions],
  );

  const presenceReporterRef = useRef<DevicePresenceReporter | null>(null);
  const canRead = backend.scopes.includes("read");

  const presenceSessionIdRef = useRef<string | null>(sessionId || null);
  presenceSessionIdRef.current = sessionId || null;

  // Report ephemeral device focus/visibility to backend for server-side cross-device push suppression.
  useEffect(() => {
    if (!canRead) return;
    let cancelled = false;
    let reporter: DevicePresenceReporter | null = null;
    void import("../lib/presence").then(({ DevicePresenceReporter: Reporter }) => {
      if (cancelled) return;
      reporter = new Reporter({
        origin: backend.origin,
        sessionId: presenceSessionIdRef.current,
      });
      presenceReporterRef.current = reporter;
      reporter.start();
    });
    return () => {
      cancelled = true;
      reporter?.stop(true);
      if (reporter && presenceReporterRef.current === reporter) {
        presenceReporterRef.current = null;
      }
    };
  }, [backend.origin, canRead]);

  useEffect(() => {
    presenceReporterRef.current?.setSessionId(sessionId || null);
  }, [sessionId]);

  // Track document visibility and desktop viewport for background tab attention badges.
  useEffect(() => {
    const syncVisibility = () => {
      setDocumentHidden(document.visibilityState === "hidden");
    };
    const syncViewport = () => {
      setDesktopViewport(isDesktopAttentionViewport());
    };
    syncVisibility();
    syncViewport();
    document.addEventListener("visibilitychange", syncVisibility);
    window.addEventListener("resize", syncViewport);
    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("resize", syncViewport);
    };
  }, []);

  useEffect(() => {
    const input = {
      needsYou: totalNeedsYouCount,
      unread: totalUnreadCount,
      hidden: documentHidden,
      desktop: desktopViewport,
    };
    if (attentionManagerRef.current) {
      attentionManagerRef.current.update(input);
      return;
    }
    if (
      !desktopViewport ||
      !documentHidden ||
      (totalNeedsYouCount === 0 && totalUnreadCount === 0)
    ) {
      return;
    }
    let cancelled = false;
    void import("../lib/attention").then(({ DesktopAttentionBadgeManager: Manager }) => {
      if (cancelled) return;
      if (!attentionManagerRef.current) {
        attentionManagerRef.current = new Manager();
      }
      attentionManagerRef.current.update(input);
    });
    return () => {
      cancelled = true;
    };
  }, [desktopViewport, documentHidden, totalNeedsYouCount, totalUnreadCount]);

  useEffect(
    () => () => {
      attentionManagerRef.current?.reset();
      attentionManagerRef.current = null;
    },
    [],
  );

  const handleAttachDroppedFiles = useCallback(
    async (files: File[]) => {
      if (!canSend || files.length === 0) return;
      const store = useAppStore.getState();
      const { processAttachmentFiles } = await import("../lib/attachments");
      const result = await processAttachmentFiles(files, backend.maxAttachmentBytes);
      if (result.accepted.length > 0) {
        store.addComposerAttachments(backend.backendId, sessionId, result.accepted);
      }
      if (result.rejected.length > 0) {
        store.setComposerError(
          backend.backendId,
          sessionId,
          result.rejected.map((r) => r.reason).join("; "),
        );
      } else if (result.accepted.length > 0) {
        store.setComposerError(backend.backendId, sessionId, null);
      }
    },
    [backend.backendId, backend.maxAttachmentBytes, canSend, sessionId],
  );

  // Full-window file drag-and-drop attaches files to the active session composer.
  useEffect(() => {
    if (!canSend || settingsOpen) {
      dragDepthRef.current = 0;
      setDropActive(false);
      return;
    }

    const onDragEnter = (event: DragEvent) => {
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      dragDepthRef.current += 1;
      setDropActive(true);
    };

    const onDragOver = (event: DragEvent) => {
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "copy";
      }
    };

    const onDragLeave = (event: DragEvent) => {
      if (event.relatedTarget === null) {
        dragDepthRef.current = 0;
        setDropActive(false);
        return;
      }
      if (!hasFilesInDataTransfer(event.dataTransfer)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setDropActive(false);
      }
    };

    const onDrop = (event: DragEvent) => {
      dragDepthRef.current = 0;
      setDropActive(false);
      const files = extractFilesFromDataTransfer(event.dataTransfer);
      if (files.length === 0) return;
      event.preventDefault();
      void handleAttachDroppedFiles(files);
    };

    const resetDrop = () => {
      dragDepthRef.current = 0;
      setDropActive(false);
    };

    window.addEventListener("dragenter", onDragEnter);
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    window.addEventListener("dragend", resetDrop);
    window.addEventListener("blur", resetDrop);
    return () => {
      window.removeEventListener("dragenter", onDragEnter);
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
      window.removeEventListener("dragend", resetDrop);
      window.removeEventListener("blur", resetDrop);
    };
  }, [canSend, handleAttachDroppedFiles, settingsOpen]);

  // Route PWA Web Share Target payloads (text, URL, files) into the active session composer.
  useEffect(() => {
    if (!pendingSharePayload || !canSend) return;
    const payload = pendingSharePayload;
    useAppStore.getState().setPendingSharePayload(null);

    void import("../lib/share-target").then(({ formatSharedText, mergeSharedTextIntoDraft }) => {
      const sharedText = formatSharedText(payload);
      if (sharedText.length > 0) {
        const store = useAppStore.getState();
        const existing = store.backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
        const nextDraft = mergeSharedTextIntoDraft(existing, sharedText);
        store.setComposerDraft(backend.backendId, sessionId, nextDraft);
        void savePersistedDraft(backend.backendId, sessionId, nextDraft);
      }

      if (payload.files.length > 0) {
        void handleAttachDroppedFiles(payload.files);
      }

      requestAnimationFrame(() => {
        const input = document.getElementById("composer-input");
        if (input instanceof HTMLTextAreaElement) {
          input.focus();
        }
      });
    });
  }, [backend.backendId, canSend, handleAttachDroppedFiles, pendingSharePayload, sessionId]);

  const settledResult = useMemo(
    () => buildSettledTimeline(activeThread?.events ?? [], activeThread?.messageStatuses),
    [activeThread?.events, activeThread?.messageStatuses],
  );

  const hasPotentialSessionIndex = useMemo(() => {
    if (Object.keys(settledResult.artifacts).length > 0) return true;
    for (const row of settledResult.rows) {
      if (row.kind !== "message") continue;
      if (row.artifactRefs.length > 0) return true;
      if (!row.live && row.text.length > 0 && /https?:/i.test(row.text)) return true;
    }
    return false;
  }, [settledResult.artifacts, settledResult.rows]);

  useEffect(() => {
    if (artifactIndexMod || (!hasPotentialSessionIndex && !artifactIndexOpen)) return;
    let cancelled = false;
    void import("../lib/artifact-index").then((mod) => {
      if (!cancelled) {
        setArtifactIndexMod(mod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [artifactIndexMod, artifactIndexOpen, hasPotentialSessionIndex]);

  useEffect(() => {
    if (!searchOpen || searchMod) return;
    let cancelled = false;
    void import("../lib/search").then((mod) => {
      if (!cancelled) {
        setSearchMod(mod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [searchMod, searchOpen]);

  const sessionArtifacts = useMemo(
    () =>
      artifactIndexMod
        ? artifactIndexMod.buildSessionArtifactIndex(settledResult.rows, settledResult.artifacts)
        : EMPTY_SESSION_ARTIFACTS,
    [artifactIndexMod, settledResult.artifacts, settledResult.rows],
  );

  const sessionLinks = useMemo(
    () =>
      artifactIndexMod
        ? artifactIndexMod.buildSessionLinkIndex(settledResult.rows)
        : EMPTY_SESSION_LINKS,
    [artifactIndexMod, settledResult.rows],
  );

  const sessionIndexCount = sessionArtifacts.length + sessionLinks.length;
  const sessionIndexLabel =
    sessionArtifacts.length > 0 && sessionLinks.length > 0
      ? "Session artifacts and links"
      : sessionLinks.length > 0
        ? "Session links"
        : "Session artifacts";

  const searchMatches = useMemo(
    () =>
      searchOpen && searchMod
        ? searchMod.searchTimelineRows(settledResult.rows, searchQuery, settledResult.artifacts)
        : EMPTY_SEARCH_MATCHES,
    [searchMod, searchOpen, searchQuery, settledResult.artifacts, settledResult.rows],
  );

  const activeSearchIndex = useMemo(() => {
    if (searchMatches.length === 0) return -1;
    if (activeMatchRowKey !== null) {
      const idx = searchMatches.findIndex((m) => m.rowKey === activeMatchRowKey);
      if (idx !== -1) return idx;
    }
    return searchMatches.length - 1;
  }, [activeMatchRowKey, searchMatches]);

  const activeSearchTarget = useMemo<ThreadSearchTarget | null>(() => {
    if (!searchOpen || activeSearchIndex < 0) return null;
    const match = searchMatches[activeSearchIndex];
    if (!match) return null;
    return { rowKey: match.rowKey, seq: searchJumpSeq };
  }, [activeSearchIndex, searchJumpSeq, searchMatches, searchOpen]);

  const effectiveThreadJumpTarget = activeSearchTarget ?? artifactJumpTarget;

  const handleJumpToArtifactRow = useCallback((rowKey: string) => {
    setArtifactJumpTarget((prev) => ({ rowKey, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleOpenSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchFocusSeq((seq) => seq + 1);
  }, []);

  const handleCloseSearch = useCallback(() => {
    searchLoadGenerationRef.current += 1;
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchRowKey(null);
    setLoadingOlderForSearch(false);
  }, []);

  const handleToggleSearch = useCallback(() => {
    if (searchOpen) {
      handleCloseSearch();
    } else {
      handleOpenSearch();
    }
  }, [handleCloseSearch, handleOpenSearch, searchOpen]);

  const handleComposerFocus = useCallback(() => {
    if (searchOpen) {
      handleCloseSearch();
    }
  }, [handleCloseSearch, searchOpen]);

  const handleSearchQueryChange = useCallback((nextQuery: string) => {
    searchLoadGenerationRef.current += 1;
    setLoadingOlderForSearch(false);
    setSearchQuery(nextQuery);
    setActiveMatchRowKey(null);
    setSearchJumpSeq((seq) => seq + 1);
  }, []);

  const handleLoadOlderForSearch = useCallback(async () => {
    const query = searchQuery.trim();
    if (query.length === 0 || loadingOlderForSearch) return;

    const generation = ++searchLoadGenerationRef.current;
    setLoadingOlderForSearch(true);

    try {
      const mod = searchMod ?? (await import("../lib/search"));
      if (!searchMod) {
        setSearchMod(mod);
      }
      if (searchLoadGenerationRef.current !== generation) return;

      const initialThread = useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
      const initialTimeline = buildSettledTimeline(
        initialThread?.events ?? [],
        initialThread?.messageStatuses,
      );
      const seenKeys = new Set(
        mod
          .searchTimelineRows(initialTimeline.rows, query, initialTimeline.artifacts)
          .map((m) => m.rowKey),
      );

      for (let page = 0; page < MAX_SEARCH_HISTORY_PAGES; page += 1) {
        if (searchLoadGenerationRef.current !== generation) return;
        const currentThread =
          useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
        if (!currentThread?.hasMoreHistory) return;
        const oldestSeq = currentThread.events[0]?.data.seq;
        if (!oldestSeq || oldestSeq <= 1) return;

        const { fetchSessionHistory } = await import("../lib/session-actions");
        const response = await fetchSessionHistory(backend.origin, sessionId, {
          beforeSeq: oldestSeq,
          limit: SEARCH_HISTORY_PAGE_LIMIT,
        });
        if (searchLoadGenerationRef.current !== generation) return;

        useAppStore
          .getState()
          .prependThreadHistory(backend.backendId, sessionId, response.events, response.has_more);

        const updatedThread =
          useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
        const updatedTimeline = buildSettledTimeline(
          updatedThread?.events ?? [],
          updatedThread?.messageStatuses,
        );
        const allMatches = mod.searchTimelineRows(
          updatedTimeline.rows,
          query,
          updatedTimeline.artifacts,
        );
        const newMatches = allMatches.filter((m) => !seenKeys.has(m.rowKey));
        const newestNewMatch = newMatches.at(-1);
        if (newestNewMatch) {
          setActiveMatchRowKey(newestNewMatch.rowKey);
          setSearchJumpSeq((seq) => seq + 1);
          return;
        }
        if (!response.has_more || response.events.length === 0) {
          return;
        }
      }
    } catch {
      // Network/offline failure: keep loaded matches intact.
    } finally {
      if (searchLoadGenerationRef.current === generation) {
        setLoadingOlderForSearch(false);
      }
    }
  }, [backend.backendId, backend.origin, loadingOlderForSearch, searchMod, searchQuery, sessionId]);

  const handleSearchPrev = useCallback(() => {
    if (searchMatches.length === 0) {
      if (activeThread?.hasMoreHistory && !loadingOlderForSearch) {
        void handleLoadOlderForSearch();
      }
      return;
    }
    if (activeSearchIndex === 0 && activeThread?.hasMoreHistory && !loadingOlderForSearch) {
      void handleLoadOlderForSearch();
      return;
    }
    if (!searchMod) return;
    const nextIdx = searchMod.stepSearchIndex(activeSearchIndex, searchMatches.length, "prev");
    const target = searchMatches[nextIdx];
    if (!target) return;
    setActiveMatchRowKey(target.rowKey);
    setSearchJumpSeq((seq) => seq + 1);
  }, [
    activeSearchIndex,
    activeThread?.hasMoreHistory,
    handleLoadOlderForSearch,
    loadingOlderForSearch,
    searchMatches,
    searchMod,
  ]);

  const handleSearchNext = useCallback(() => {
    if (searchMatches.length === 0 || !searchMod) return;
    const nextIdx = searchMod.stepSearchIndex(activeSearchIndex, searchMatches.length, "next");
    const target = searchMatches[nextIdx];
    if (!target) return;
    setActiveMatchRowKey(target.rowKey);
    setSearchJumpSeq((seq) => seq + 1);
  }, [activeSearchIndex, searchMatches, searchMod]);

  // `Cmd+F` / `Ctrl+F` opens (or focuses) in-thread search on desktop (`docs/design.md` §11).
  // `Cmd+Shift+Y` / `Ctrl+Shift+Y` focuses the Needs You dock for `↑`/`↓` traversal.
  // `/` outside an editable field focuses the composer and inserts `/` when empty to open commands.
  useEffect(() => {
    const isEditableElement = (el: EventTarget | null): boolean => {
      if (!(el instanceof HTMLElement)) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (settingsOpen || drawerOpen || paletteOpen || openArtifact !== null || artifactIndexOpen)
        return;
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        handleOpenSearch();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "y"
      ) {
        const target = document.querySelector<HTMLElement>(
          '[data-region="dock"] [data-dock-nav-item="true"]',
        );
        if (target) {
          target.focus();
          target.scrollIntoView?.({ block: "nearest" });
          event.preventDefault();
        }
        return;
      }
      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !searchOpen &&
        !isEditableElement(event.target) &&
        !isEditableElement(document.activeElement)
      ) {
        const input = document.getElementById("composer-input");
        if (!(input instanceof HTMLTextAreaElement) || input.disabled) return;
        event.preventDefault();
        const existing =
          useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
        if (existing.length === 0) {
          useAppStore.getState().setComposerDraft(backend.backendId, sessionId, "/");
          void savePersistedDraft(backend.backendId, sessionId, "/");
        }
        input.focus();
        requestAnimationFrame(() => {
          const currentInput = document.getElementById("composer-input");
          if (currentInput instanceof HTMLTextAreaElement) {
            currentInput.focus();
            const len = currentInput.value.length;
            currentInput.setSelectionRange(len, len);
          }
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    artifactIndexOpen,
    backend.backendId,
    drawerOpen,
    handleOpenSearch,
    openArtifact,
    paletteOpen,
    searchOpen,
    sessionId,
    settingsOpen,
  ]);

  // Keep layout pinned cleanly above the virtual keyboard on iOS Safari & standalone PWAs (`docs/architecture.md` §5.3).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let lastWidth = vv.width;
    let maxHeight = Math.max(window.innerHeight, vv.height);
    const syncViewport = () => {
      if (Math.abs(vv.width - lastWidth) > 20) {
        lastWidth = vv.width;
        maxHeight = Math.max(window.innerHeight, vv.height);
      } else {
        maxHeight = Math.max(maxHeight, window.innerHeight, vv.height);
      }
      document.documentElement.style.setProperty("--app-viewport-height", `${vv.height}px`);
      document.documentElement.style.setProperty(
        "--app-viewport-offset-top",
        `${Math.max(0, vv.offsetTop)}px`,
      );
      const activeTag = document.activeElement?.tagName;
      const inputFocused = activeTag === "TEXTAREA" || activeTag === "INPUT";
      const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
      const viewportShrank = window.innerHeight - vv.height > 120 || maxHeight - vv.height > 120;
      const isKeyboardOpen = viewportShrank || (coarsePointer && inputFocused);
      document.documentElement.dataset.keyboardOpen = isKeyboardOpen ? "true" : "false";
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    document.addEventListener("focusin", syncViewport);
    document.addEventListener("focusout", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
      document.removeEventListener("focusin", syncViewport);
      document.removeEventListener("focusout", syncViewport);
      document.documentElement.style.removeProperty("--app-viewport-height");
      document.documentElement.style.removeProperty("--app-viewport-offset-top");
      delete document.documentElement.dataset.keyboardOpen;
    };
  }, []);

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
      if (searchOpen) {
        handleCloseSearch();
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
      if (searchOpen) {
        requestAnimationFrame(() => {
          const currentInput = document.getElementById("composer-input");
          if (currentInput instanceof HTMLTextAreaElement) {
            currentInput.focus();
          }
        });
      }
    },
    [handleCloseSearch, searchOpen],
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
    setClearedThroughSeq(backend.backendId, sessionId, latestSeq);
    setClearedThroughSeqState(latestSeq);
  }, [
    activeSession?.last_seq,
    activeThread?.events,
    activeThread?.lastSeq,
    backend.backendId,
    sessionId,
  ]);

  const handleRevealCleared = useCallback(() => {
    clearClearedThroughSeq(backend.backendId, sessionId);
    setClearedThroughSeqState(0);
  }, [backend.backendId, sessionId]);

  const handleQuoteText = useCallback(
    (rawText: string) => {
      const latestDraft =
        useAppStore.getState().backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
      const nextDraft = insertQuoteIntoDraft(latestDraft, rawText);
      if (nextDraft === latestDraft) return;
      if (searchOpen) {
        handleCloseSearch();
      }
      useAppStore.getState().setComposerDraft(backend.backendId, sessionId, nextDraft);
      void savePersistedDraft(backend.backendId, sessionId, nextDraft);
      const input = document.getElementById("composer-input");
      if (input instanceof HTMLTextAreaElement) {
        input.focus();
      }
      requestAnimationFrame(() => {
        const currentInput = document.getElementById("composer-input");
        if (currentInput instanceof HTMLTextAreaElement) {
          currentInput.focus();
          const len = currentInput.value.length;
          currentInput.setSelectionRange(len, len);
        }
      });
    },
    [backend.backendId, handleCloseSearch, searchOpen, sessionId],
  );

  const handleDeleteMessage = useCallback(
    async (messageId: string) => {
      try {
        const { deleteSessionMessage } = await import("../lib/session-actions");
        await deleteSessionMessage(backend.origin, sessionId, messageId);
        useAppStore.getState().announce("Message removed from thread");
      } catch (err) {
        if (err instanceof UspApiError && err.status === 401) {
          onUnauthorized?.();
        }
      }
    },
    [backend.origin, onUnauthorized, sessionId],
  );

  const mainColumnRef = useRef<HTMLDivElement | null>(null);
  const drawerDragHandleRef = useRef<DrawerDragHandle | null>(null);
  const drawerOverlayBlockedRef = useRef(false);
  drawerOverlayBlockedRef.current =
    drawerOpen || settingsOpen || paletteOpen || openArtifact !== null || artifactIndexOpen;

  // In iOS standalone PWAs, tapping a Declarative Web Push notification navigates the WKWebView
  // and pushes a history entry; intercept left-edge touchstart so WKWebView does not hijack the
  // sidebar swipe gesture as a native back-navigation swipe.
  useEffect(() => {
    const node = mainColumnRef.current;
    if (!node) return;
    return attachStandaloneEdgeSwipeGuard(node, {
      isEnabled: () =>
        isStandalonePwa() &&
        !drawerOverlayBlockedRef.current &&
        !window.matchMedia("(min-width: 768px)").matches,
    });
  }, []);

  const drawerOpenDragHandlers = useMemo(
    () =>
      createInteractiveDragHandlers({
        axis: "x",
        direction: "positive",
        minStartX: getEdgeSwipeGuardPx,
        minFlickDistance: 56,
        ignoreHorizontalTargets: true,
        canStart: () =>
          !drawerOverlayBlockedRef.current && !window.matchMedia("(min-width: 768px)").matches,
        getMaxDistance: () => drawerDragHandleRef.current?.getDrawerWidth() ?? 288,
        onDragStart: () => {
          drawerDragHandleRef.current?.beginOpenDrag();
        },
        onDragMove: (offsetPx, progress) => {
          drawerDragHandleRef.current?.updateOpenDrag(offsetPx, progress);
        },
        onDragEnd: (committed) => {
          drawerDragHandleRef.current?.endOpenDrag(committed);
          if (committed) {
            setDrawerOpen(true);
          }
        },
      }),
    [],
  );

  const threadSwipeHandlers = useMemo(
    () =>
      createSwipeHandlers({
        minDistance: 64,
        onSwipeDown: () => {
          const input = document.getElementById("composer-input");
          if (input instanceof HTMLTextAreaElement && document.activeElement === input) {
            input.blur();
          }
        },
      }),
    [],
  );

  const settingsPresence = useAnimatedPresence(settingsOpen);
  const artifactPresence = useAnimatedPresence(openArtifact !== null);
  const lastArtifactRef = useRef(openArtifact);
  if (openArtifact !== null) {
    lastArtifactRef.current = openArtifact;
  }
  const renderedArtifact =
    openArtifact ?? (artifactPresence.mounted ? lastArtifactRef.current : null);

  const handleReviseDraftFromViewer = useCallback(
    (artifact: ArtifactRef) => {
      const prompt = buildDraftRevisePrompt(artifact);
      const store = useAppStore.getState();
      const existing = store.backends[backend.backendId]?.composerDrafts[sessionId] ?? "";
      const nextDraft =
        existing.trim().length > 0 && !existing.startsWith(prompt)
          ? `${prompt}${existing}`
          : existing.startsWith(prompt)
            ? existing
            : prompt;
      store.setComposerDraft(backend.backendId, sessionId, nextDraft);
      void savePersistedDraft(backend.backendId, sessionId, nextDraft);
      requestAnimationFrame(() => {
        const input = document.getElementById("composer-input");
        if (input instanceof HTMLTextAreaElement) {
          input.focus();
          const len = input.value.length;
          input.setSelectionRange(len, len);
        }
      });
    },
    [backend.backendId, sessionId],
  );

  const handleCardSendMessageFromViewer = useCallback(
    (text: string) => {
      const store = useAppStore.getState();
      store.setComposerDraft(backend.backendId, sessionId, text);
      void savePersistedDraft(backend.backendId, sessionId, text);
      requestAnimationFrame(() => {
        const input = document.getElementById("composer-input");
        if (input instanceof HTMLTextAreaElement) {
          input.focus();
          const len = input.value.length;
          input.setSelectionRange(len, len);
        }
      });
    },
    [backend.backendId, sessionId],
  );

  const availableArtifactIds = useMemo(
    () => new Set(Object.keys(settledResult.artifacts)),
    [settledResult.artifacts],
  );

  const handleCardOpenArtifactByIdFromViewer = useCallback(
    (artifactId: string) => {
      const target = settledResult.artifacts[artifactId];
      if (!target) return;
      setOpenArtifact({ artifact: target });
    },
    [settledResult.artifacts],
  );

  const viewerCardActions = useMemo(
    () => ({
      onSendMessage: backend.scopes.includes("send") ? handleCardSendMessageFromViewer : undefined,
      onOpenArtifactById: handleCardOpenArtifactByIdFromViewer,
      availableArtifactIds,
    }),
    [
      availableArtifactIds,
      backend.scopes,
      handleCardOpenArtifactByIdFromViewer,
      handleCardSendMessageFromViewer,
    ],
  );

  const handleOpenSettings = useCallback(() => {
    settingsPushedInAppRef.current = true;
    const nextRoute: AppRoute = { kind: "settings" };
    navigateAppRoute(nextRoute, "push");
    useAppStore.getState().setRoute(nextRoute);
  }, []);

  const handleCloseSettings = useCallback(() => {
    const nextRoute: AppRoute = { kind: "session", sessionId };
    navigateAppRoute(nextRoute, settingsPushedInAppRef.current ? "push" : "replace");
    settingsPushedInAppRef.current = false;
    useAppStore.getState().setRoute(nextRoute);
  }, [sessionId]);

  const navProps = {
    hasMultipleSessions,
    status: backend.connectionState,
    artifactCount: sessionArtifacts.length,
    linkCount: sessionLinks.length,
    onOpenArtifactIndex: () => setArtifactIndexOpen(true),
    ordered: orderedSessions,
    activeSessionId: sessionId,
    onSelect: handleSelectSession,
    onTogglePin: handleTogglePin,
    onOpenPalette: () => setPaletteOpen(true),
    onOpenSettings: handleOpenSettings,
  };

  const handleOpenArtifact = useCallback(
    (artifact: ArtifactRef, options?: { fullscreen?: boolean; gallery?: readonly ArtifactRef[] }) =>
      setOpenArtifact({
        artifact,
        fullscreen: options?.fullscreen,
        gallery: options?.gallery,
      }),
    [],
  );

  const handleSelectArtifactFromGallery = useCallback((nextArtifact: ArtifactRef) => {
    setOpenArtifact((prev) => (prev ? { ...prev, artifact: nextArtifact } : null));
  }, []);

  const handleCloseArtifact = useCallback(() => {
    setOpenArtifact(null);
    if (useAppStore.getState().route.kind === "artifact") {
      const nextRoute: AppRoute = { kind: "session", sessionId };
      navigateAppRoute(nextRoute, "replace");
      useAppStore.getState().setRoute(nextRoute);
    }
  }, [sessionId]);

  // Close deep-linked artifact viewer when browser Back/Forward leaves an artifact route.
  useEffect(() => {
    if (prevRouteKindRef.current === "artifact" && route.kind !== "artifact") {
      setOpenArtifact(null);
    }
    prevRouteKindRef.current = route.kind;
  }, [route.kind]);

  // Close open artifact drawer/sheet, artifact index, and thread search when switching backend or session.
  useEffect(() => {
    setOpenArtifact(null);
    setArtifactIndexOpen(false);
    setArtifactJumpTarget(null);
    artifactLoadTargetKeyRef.current = null;
    searchLoadGenerationRef.current += 1;
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchRowKey(null);
    setLoadingOlderForSearch(false);
  }, [backend.backendId, sessionId]);

  // Open target artifact on explicit `/s/<session_id>/artifacts/<artifact_id>` deep link,
  // paging older history on demand if the artifact predates the initial snapshot.
  useEffect(() => {
    if (!pendingArtifactTarget || pendingArtifactTarget.sessionId !== sessionId) return;
    const { artifactId } = pendingArtifactTarget;
    const found = settledResult.artifacts[artifactId];
    if (found) {
      setOpenArtifact({ artifact: found });
      useAppStore.getState().setPendingArtifactTarget(null);
      artifactLoadTargetKeyRef.current = null;
      return;
    }

    if (!activeThread?.hasMoreHistory) {
      return;
    }

    const targetKey = `${backend.backendId}:${sessionId}:${artifactId}`;
    if (artifactLoadTargetKeyRef.current === targetKey) {
      return;
    }
    artifactLoadTargetKeyRef.current = targetKey;

    let cancelled = false;
    void (async () => {
      try {
        for (let page = 0; page < MAX_SEARCH_HISTORY_PAGES; page += 1) {
          if (cancelled) return;
          const currentThread =
            useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
          if (!currentThread?.hasMoreHistory) return;
          const oldestSeq = currentThread.events[0]?.data.seq;
          if (!oldestSeq || oldestSeq <= 1) return;

          const { fetchSessionHistory } = await import("../lib/session-actions");
          const response = await fetchSessionHistory(backend.origin, sessionId, {
            beforeSeq: oldestSeq,
            limit: SEARCH_HISTORY_PAGE_LIMIT,
          });
          if (cancelled) return;

          useAppStore
            .getState()
            .prependThreadHistory(backend.backendId, sessionId, response.events, response.has_more);

          const updatedThread =
            useAppStore.getState().backends[backend.backendId]?.threads[sessionId];
          const updatedTimeline = buildSettledTimeline(
            updatedThread?.events ?? [],
            updatedThread?.messageStatuses,
          );
          if (artifactId in updatedTimeline.artifacts) {
            return;
          }
          if (!response.has_more || response.events.length === 0) {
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
    activeThread?.hasMoreHistory,
    backend.backendId,
    backend.origin,
    pendingArtifactTarget,
    sessionId,
    settledResult.artifacts,
  ]);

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
      {sidebarOpen ? (
        <SessionSidebar {...navProps} onCollapseSidebar={handleToggleDesktopSidebar} />
      ) : null}

      <div
        ref={mainColumnRef}
        {...drawerOpenDragHandlers}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <header className="sticky top-0 z-10 h-12 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
          <div className="mx-auto flex h-full w-full max-w-[var(--column-max-width)] items-center gap-2 px-3 sm:px-4">
            <button
              type="button"
              data-testid="nav-drawer-button"
              aria-label="Open menu"
              onClick={handleNavButton}
              className={`touch-target state-transition relative -ml-2 flex shrink-0 items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] ${
                sidebarOpen ? "md:hidden" : ""
              }`}
            >
              <MenuIcon size={20} className="md:hidden" />
              <SidebarIcon size={20} className="hidden md:block" />
              {otherSessionAttention.attention > 0 ? (
                <span className="absolute right-1.5 top-2 h-2 w-2 rounded-full bg-[var(--attention)] md:hidden" />
              ) : otherSessionAttention.unread > 0 ? (
                <span className="absolute right-1.5 top-2 h-2 w-2 rounded-full bg-[var(--accent)] md:hidden" />
              ) : null}
            </button>
            <div className="flex min-w-0 items-center gap-2" data-unread-count={unreadCount}>
              <h1 className="truncate text-base font-semibold leading-[var(--leading-ui)]">
                {headerTitle}
              </h1>
              {unreadCount > 0 ? (
                <span
                  role="status"
                  data-testid="unread-badge"
                  aria-label={`${unreadCount} unread`}
                  className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 text-xs font-medium text-[var(--accent)]"
                >
                  {unreadCount}
                </span>
              ) : null}
              {backend.connectionState === "reconnecting" ? (
                <span
                  role="status"
                  aria-label="Reconnecting"
                  className="inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--text-muted)]"
                />
              ) : null}
            </div>
            <div className="-mr-2 ml-auto flex shrink-0 items-center">
              {sessionIndexCount > 0 ? (
                <button
                  type="button"
                  data-testid="artifact-index-button"
                  aria-label={sessionIndexLabel}
                  aria-expanded={artifactIndexOpen}
                  onClick={() => setArtifactIndexOpen((prev) => !prev)}
                  className="touch-target state-transition flex shrink-0 items-center justify-center gap-1 rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
                >
                  <LayersIcon size={18} />
                  <span className="text-xs font-medium">{sessionIndexCount}</span>
                </button>
              ) : null}
              <button
                type="button"
                data-testid="thread-search-button"
                aria-label="Search thread"
                aria-expanded={searchOpen}
                onClick={handleToggleSearch}
                className="touch-target state-transition flex shrink-0 items-center justify-center rounded-xl px-2 text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
              >
                <SearchIcon size={18} />
              </button>
            </div>
          </div>
        </header>

        {searchOpen ? (
          <Suspense fallback={null}>
            <ThreadSearchBar
              query={searchQuery}
              matchCount={searchMatches.length}
              activeIndex={activeSearchIndex}
              hasMoreHistory={activeThread?.hasMoreHistory === true}
              loadingOlder={loadingOlderForSearch}
              focusSeq={searchFocusSeq}
              suspendGlobalEscape={
                settingsOpen ||
                drawerOpen ||
                paletteOpen ||
                openArtifact !== null ||
                artifactIndexOpen
              }
              onQueryChange={handleSearchQueryChange}
              onPrev={handleSearchPrev}
              onNext={handleSearchNext}
              onLoadOlder={() => {
                void handleLoadOlderForSearch();
              }}
              onClose={handleCloseSearch}
            />
          </Suspense>
        ) : null}

        {/* Region 1: Thread (fills viewport above dock & composer; empty thread carries no copy) */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <main
            ref={scrollContainerRef}
            data-region="thread"
            role="log"
            aria-label="Thread"
            aria-live="off"
            {...threadSwipeHandlers}
            className="thread-scroll-container min-h-0 flex-1 overflow-y-auto overscroll-contain"
          >
            <div className="mx-auto flex min-h-full w-full max-w-[var(--column-max-width)] flex-col px-3 py-4 sm:px-4">
              <ThreadView
                backendId={backend.backendId}
                origin={backend.origin}
                sessionId={sessionId}
                session={activeSession}
                thread={activeThread}
                settledResult={settledResult}
                searchQuery={searchOpen ? searchQuery : ""}
                searchTarget={effectiveThreadJumpTarget}
                pendingApprovals={backend.pendingApprovals}
                openQuestions={backend.openQuestions}
                canApprove={canApprove}
                canSend={canSend}
                replyTargetQuestionId={replyTarget?.question_id ?? null}
                clearedThroughSeq={clearedThroughSeq}
                scrollContainerRef={scrollContainerRef}
                scrollToBottomSeq={sendScrollSeq}
                onRevealCleared={handleRevealCleared}
                onOpenArtifact={handleOpenArtifact}
                onQuote={canSend ? handleQuoteText : undefined}
                onDeleteMessage={canDeleteMessage ? handleDeleteMessage : undefined}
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
                onClick={onRetryConnection}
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
              sessionId={sessionId}
              replyTargetQuestionId={replyTarget?.question_id ?? null}
              onBindQuestionToComposer={handleBindQuestionToComposer}
              onUnauthorized={onUnauthorized}
            />
          </Suspense>
        ) : null}

        {/* Region 3: Composer (always unlocked, single thumb-zone action button) */}
        <Composer
          backend={backend}
          sessionId={sessionId}
          isRunActive={isRunActive}
          hiddenOnMobile={searchOpen}
          replyTarget={replyTarget}
          replyTargetSessionTitle={replyTargetSessionTitle}
          onFocus={handleComposerFocus}
          onClearScreen={handleClearScreen}
          onDismissReplyTarget={handleDismissReplyTarget}
          onMessageSent={handleMessageSent}
          onReplySent={handleReplySent}
          onUnauthorized={onUnauthorized}
        />

        {/* Polite live region for future approval/question announcements (`docs/design.md` §10) */}
        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveAnnouncement}
        </div>
      </div>

      {artifactPresence.mounted && renderedArtifact ? (
        <Suspense fallback={null}>
          <ArtifactViewer
            backendId={backend.backendId}
            origin={backend.origin}
            artifact={renderedArtifact.artifact}
            initialFullscreen={renderedArtifact.fullscreen}
            visualState={openArtifact !== null && artifactPresence.visible ? "open" : "closed"}
            gallery={renderedArtifact.gallery}
            onSelectArtifact={handleSelectArtifactFromGallery}
            onReviseDraft={
              backend.scopes.includes("send") ? handleReviseDraftFromViewer : undefined
            }
            cardActions={viewerCardActions}
            onClose={handleCloseArtifact}
          />
        </Suspense>
      ) : null}

      {artifactIndexOpen ? (
        <Suspense fallback={null}>
          <ArtifactIndexSheet
            open={artifactIndexOpen}
            entries={sessionArtifacts}
            links={sessionLinks}
            onOpenArtifact={handleOpenArtifact}
            onJumpToRow={handleJumpToArtifactRow}
            onClose={() => setArtifactIndexOpen(false)}
          />
        </Suspense>
      ) : null}

      {settingsPresence.mounted ? (
        <Suspense fallback={null}>
          <SettingsView
            backend={backend}
            unpairBusy={unpairBusy}
            unpairError={unpairError}
            visualState={settingsOpen && settingsPresence.visible ? "open" : "closed"}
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
      {paletteOpen ? (
        <Suspense fallback={null}>
          <SessionPalette
            open={paletteOpen}
            hasMultipleSessions={hasMultipleSessions}
            ordered={orderedSessions}
            activeSessionId={sessionId}
            artifactCount={sessionArtifacts.length}
            linkCount={sessionLinks.length}
            onOpenArtifactIndex={() => setArtifactIndexOpen(true)}
            onOpenSearch={handleOpenSearch}
            onOpenSettings={handleOpenSettings}
            onSelect={handleSelectSession}
            onClose={() => setPaletteOpen(false)}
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
