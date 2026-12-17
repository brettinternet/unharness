import type { DurableEventEnvelope, SearchMatch } from "@unharness/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadSearchTarget } from "../components/ThreadView";
import { useAppStore } from "../state/store";
import type { ThreadSearchMatch } from "./search";
import { buildSettledTimeline, type SettledTimelineResult } from "./timeline";

type SearchModule = typeof import("./search");

const EMPTY_SEARCH_MATCHES: ThreadSearchMatch[] = [];
const EMPTY_SERVER_MATCHES: SearchMatch[] = [];
const SEARCH_HISTORY_PAGE_LIMIT = 100;
const MAX_SEARCH_HISTORY_PAGES = 25;
const SERVER_SEARCH_DEBOUNCE_MS = 160;
const SERVER_SEARCH_PAGE_LIMIT = 20;
const AROUND_SEQ_WINDOW_LIMIT = 50;
const AROUND_SEQ_LOOKAHEAD = 25;

export interface SearchHistoryWindow {
  readonly events: readonly DurableEventEnvelope[];
  readonly settledResult: SettledTimelineResult;
  readonly targetRowKey: string;
  readonly targetSeq: number;
}

export interface UseThreadSearchOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  settledResult: SettledTimelineResult;
  hasMoreHistory: boolean;
  canServerSearch?: boolean;
}

export interface UseThreadSearchResult {
  open: boolean;
  query: string;
  focusSeq: number;
  matches: readonly ThreadSearchMatch[];
  activeIndex: number;
  activeTarget: ThreadSearchTarget | null;
  loadingOlder: boolean;
  serverMatches: readonly SearchMatch[];
  serverHasMore: boolean;
  serverLoading: boolean;
  serverLoadingMore: boolean;
  serverResultsExpanded: boolean;
  jumpingToMatch: boolean;
  historyWindow: SearchHistoryWindow | null;
  snippetFallback: SearchMatch | null;
  openSearch: () => void;
  close: () => void;
  toggle: () => void;
  setQuery: (nextQuery: string) => void;
  setServerResultsExpanded: (expanded: boolean) => void;
  loadOlder: () => Promise<void>;
  loadMoreServerMatches: () => Promise<void>;
  jumpToMatch: (match: SearchMatch) => Promise<void>;
  exitHistoryWindow: () => void;
  dismissSnippetFallback: () => void;
  prev: () => void;
  next: () => void;
}

export function useThreadSearch({
  backendId,
  origin,
  sessionId,
  settledResult,
  hasMoreHistory,
  canServerSearch = false,
}: UseThreadSearchOptions): UseThreadSearchResult {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [activeMatchRowKey, setActiveMatchRowKey] = useState<string | null>(null);
  const [externalJumpTarget, setExternalJumpTarget] = useState<ThreadSearchTarget | null>(null);
  const [searchJumpSeq, setSearchJumpSeq] = useState(0);
  const [loadingOlderForSearch, setLoadingOlderForSearch] = useState(false);
  const [searchMod, setSearchMod] = useState<SearchModule | null>(null);

  const [serverMatches, setServerMatches] = useState<readonly SearchMatch[]>(EMPTY_SERVER_MATCHES);
  const [serverHasMore, setServerHasMore] = useState(false);
  const [serverNextCursor, setServerNextCursor] = useState<string | undefined>(undefined);
  const [serverLoading, setServerLoading] = useState(false);
  const [serverLoadingMore, setServerLoadingMore] = useState(false);
  const [serverResultsExpanded, setServerResultsExpanded] = useState(false);
  const [jumpingToMatch, setJumpingToMatch] = useState(false);
  const [historyWindow, setHistoryWindow] = useState<SearchHistoryWindow | null>(null);
  const [snippetFallback, setSnippetFallback] = useState<SearchMatch | null>(null);

  const searchLoadGenerationRef = useRef(0);
  const jumpGenerationRef = useRef(0);
  const serverSearchAbortRef = useRef<AbortController | null>(null);

  // Lazily load search helpers only when search is opened.
  useEffect(() => {
    if (!searchOpen || searchMod) return;
    let cancelled = false;
    void import("./search").then((mod) => {
      if (!cancelled) {
        setSearchMod(mod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [searchMod, searchOpen]);

  // Reset search state when switching backend or session.
  useEffect(() => {
    searchLoadGenerationRef.current += 1;
    jumpGenerationRef.current += 1;
    serverSearchAbortRef.current?.abort();
    serverSearchAbortRef.current = null;
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchRowKey(null);
    setExternalJumpTarget(null);
    setLoadingOlderForSearch(false);
    setServerMatches(EMPTY_SERVER_MATCHES);
    setServerHasMore(false);
    setServerNextCursor(undefined);
    setServerLoading(false);
    setServerLoadingMore(false);
    setServerResultsExpanded(false);
    setJumpingToMatch(false);
    setHistoryWindow(null);
    setSnippetFallback(null);
  }, [backendId, sessionId]);

  // Debounced server-side session search when `capabilities.search` is enabled.
  useEffect(() => {
    serverSearchAbortRef.current?.abort();
    serverSearchAbortRef.current = null;

    const trimmed = searchQuery.trim();
    if (!canServerSearch || !searchOpen || trimmed.length === 0) {
      setServerMatches(EMPTY_SERVER_MATCHES);
      setServerHasMore(false);
      setServerNextCursor(undefined);
      setServerLoading(false);
      setServerLoadingMore(false);
      setServerResultsExpanded(false);
      return;
    }

    const controller = new AbortController();
    serverSearchAbortRef.current = controller;
    setServerLoading(true);
    setServerResultsExpanded(true);

    const timer = setTimeout(() => {
      void import("./session-actions")
        .then(({ searchSession }) =>
          searchSession(
            origin,
            sessionId,
            { query: trimmed, limit: SERVER_SEARCH_PAGE_LIMIT },
            { signal: controller.signal },
          ),
        )
        .then((response) => {
          if (controller.signal.aborted) return;
          setServerMatches(response.matches);
          setServerHasMore(response.has_more);
          setServerNextCursor(response.next_cursor);
          setServerLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setServerMatches(EMPTY_SERVER_MATCHES);
          setServerHasMore(false);
          setServerNextCursor(undefined);
          setServerLoading(false);
        });
    }, SERVER_SEARCH_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canServerSearch, origin, searchOpen, searchQuery, sessionId]);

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
    if (historyWindow !== null) {
      return { rowKey: historyWindow.targetRowKey, seq: searchJumpSeq };
    }
    if (searchOpen && activeSearchIndex >= 0) {
      const match = searchMatches[activeSearchIndex];
      if (match) {
        return { rowKey: match.rowKey, seq: searchJumpSeq };
      }
    }
    return externalJumpTarget;
  }, [
    activeSearchIndex,
    externalJumpTarget,
    historyWindow,
    searchJumpSeq,
    searchMatches,
    searchOpen,
  ]);

  const handleOpenSearch = useCallback(() => {
    setSearchOpen(true);
    setSearchFocusSeq((seq) => seq + 1);
  }, []);

  const handleCloseSearch = useCallback(() => {
    searchLoadGenerationRef.current += 1;
    serverSearchAbortRef.current?.abort();
    serverSearchAbortRef.current = null;
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchRowKey(null);
    setLoadingOlderForSearch(false);
    setServerMatches(EMPTY_SERVER_MATCHES);
    setServerHasMore(false);
    setServerNextCursor(undefined);
    setServerLoading(false);
    setServerLoadingMore(false);
    setServerResultsExpanded(false);
  }, []);

  const handleToggleSearch = useCallback(() => {
    if (searchOpen) {
      handleCloseSearch();
    } else {
      handleOpenSearch();
    }
  }, [handleCloseSearch, handleOpenSearch, searchOpen]);

  const handleSearchQueryChange = useCallback((nextQuery: string) => {
    searchLoadGenerationRef.current += 1;
    setLoadingOlderForSearch(false);
    setSearchQuery(nextQuery);
    setActiveMatchRowKey(null);
    setExternalJumpTarget(null);
    setSearchJumpSeq((seq) => seq + 1);
  }, []);

  const handleExitHistoryWindow = useCallback(() => {
    jumpGenerationRef.current += 1;
    setJumpingToMatch(false);
    setHistoryWindow(null);
    setSnippetFallback(null);
    setExternalJumpTarget(null);
  }, []);

  const handleDismissSnippetFallback = useCallback(() => {
    setSnippetFallback(null);
  }, []);

  const handleLoadMoreServerMatches = useCallback(async () => {
    const trimmed = searchQuery.trim();
    if (!canServerSearch || !serverHasMore || !serverNextCursor || serverLoadingMore || !trimmed) {
      return;
    }
    setServerLoadingMore(true);
    try {
      const [{ searchSession }, mod] = await Promise.all([
        import("./session-actions"),
        searchMod ? Promise.resolve(searchMod) : import("./search"),
      ]);
      if (!searchMod) {
        setSearchMod(mod);
      }
      const response = await searchSession(origin, sessionId, {
        query: trimmed,
        limit: SERVER_SEARCH_PAGE_LIMIT,
        cursor: serverNextCursor,
      });
      setServerMatches((prev) => mod.mergeSearchMatches(prev, response.matches));
      setServerHasMore(response.has_more);
      setServerNextCursor(response.next_cursor);
    } catch {
      // Keep existing server matches intact on transient failure.
    } finally {
      setServerLoadingMore(false);
    }
  }, [
    canServerSearch,
    origin,
    searchMod,
    searchQuery,
    serverHasMore,
    serverLoadingMore,
    serverNextCursor,
    sessionId,
  ]);

  const handleJumpToMatch = useCallback(
    async (match: SearchMatch) => {
      const generation = ++jumpGenerationRef.current;
      setServerResultsExpanded(false);

      const mod = searchMod ?? (await import("./search"));
      if (!searchMod) {
        setSearchMod(mod);
      }
      if (jumpGenerationRef.current !== generation) return;

      // 1. Check if the match is already in the loaded timeline.
      const currentThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
      const currentTimeline = buildSettledTimeline(
        currentThread?.events ?? [],
        currentThread?.messageStatuses,
      );
      const loadedRowKey = mod.findRowKeyForSearchMatch(currentTimeline.rows, match);
      if (loadedRowKey !== null) {
        setHistoryWindow(null);
        setSnippetFallback(null);
        setActiveMatchRowKey(loadedRowKey);
        setSearchJumpSeq((seq) => {
          const next = seq + 1;
          setExternalJumpTarget({ rowKey: loadedRowKey, seq: next });
          return next;
        });
        return;
      }

      // 2. Match is older than loaded history: perform one bounded around-seq window fetch.
      setJumpingToMatch(true);
      try {
        const { fetchSessionHistory } = await import("./session-actions");
        const response = await fetchSessionHistory(origin, sessionId, {
          beforeSeq: match.seq + AROUND_SEQ_LOOKAHEAD,
          limit: AROUND_SEQ_WINDOW_LIMIT,
        });
        if (jumpGenerationRef.current !== generation) return;

        const windowTimeline = buildSettledTimeline(
          response.events,
          currentThread?.messageStatuses,
        );
        const windowRowKey = mod.findRowKeyForSearchMatch(windowTimeline.rows, match);

        if (windowRowKey === null) {
          // Match is outside USP log retention (or deleted): show plain-text snippet fallback.
          setHistoryWindow(null);
          setSnippetFallback(match);
          return;
        }

        const latestThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
        const oldestLoadedSeq = latestThread?.events[0]?.data.seq;
        const newestFetchedSeq = response.events.at(-1)?.data.seq;

        if (
          oldestLoadedSeq !== undefined &&
          newestFetchedSeq !== undefined &&
          newestFetchedSeq >= oldestLoadedSeq - 1
        ) {
          // Contiguous with loaded tail: prepend directly into the thread with zero gap.
          useAppStore
            .getState()
            .prependThreadHistory(backendId, sessionId, response.events, response.has_more);
          setHistoryWindow(null);
          setSnippetFallback(null);
          setActiveMatchRowKey(windowRowKey);
          setSearchJumpSeq((seq) => {
            const next = seq + 1;
            setExternalJumpTarget({ rowKey: windowRowKey, seq: next });
            return next;
          });
          return;
        }

        // Detached historical window (no unbounded paging, no gap corruption of thread.events).
        setSnippetFallback(null);
        setHistoryWindow({
          events: response.events,
          settledResult: windowTimeline,
          targetRowKey: windowRowKey,
          targetSeq: match.seq,
        });
        setSearchJumpSeq((seq) => seq + 1);
      } catch {
        if (jumpGenerationRef.current !== generation) return;
        // Network failure: fall back to the server-provided plain-text snippet.
        setHistoryWindow(null);
        setSnippetFallback(match);
      } finally {
        if (jumpGenerationRef.current === generation) {
          setJumpingToMatch(false);
        }
      }
    },
    [backendId, origin, searchMod, sessionId],
  );

  const handleLoadOlderForSearch = useCallback(async () => {
    const query = searchQuery.trim();
    if (query.length === 0 || loadingOlderForSearch) return;

    const generation = ++searchLoadGenerationRef.current;
    setLoadingOlderForSearch(true);

    try {
      const mod = searchMod ?? (await import("./search"));
      if (!searchMod) {
        setSearchMod(mod);
      }
      if (searchLoadGenerationRef.current !== generation) return;

      const initialThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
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
        const currentThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
        if (!currentThread?.hasMoreHistory) return;
        const oldestSeq = currentThread.events[0]?.data.seq;
        if (!oldestSeq || oldestSeq <= 1) return;

        const { fetchSessionHistory } = await import("./session-actions");
        const response = await fetchSessionHistory(origin, sessionId, {
          beforeSeq: oldestSeq,
          limit: SEARCH_HISTORY_PAGE_LIMIT,
        });
        if (searchLoadGenerationRef.current !== generation) return;

        useAppStore
          .getState()
          .prependThreadHistory(backendId, sessionId, response.events, response.has_more);

        const updatedThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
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
  }, [backendId, loadingOlderForSearch, origin, searchMod, searchQuery, sessionId]);

  const handleSearchPrev = useCallback(() => {
    if (searchMatches.length === 0) {
      if (hasMoreHistory && !loadingOlderForSearch) {
        void handleLoadOlderForSearch();
      }
      return;
    }
    if (activeSearchIndex === 0 && hasMoreHistory && !loadingOlderForSearch) {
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
    handleLoadOlderForSearch,
    hasMoreHistory,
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

  return {
    open: searchOpen,
    query: searchQuery,
    focusSeq: searchFocusSeq,
    matches: searchMatches,
    activeIndex: activeSearchIndex,
    activeTarget: activeSearchTarget,
    loadingOlder: loadingOlderForSearch,
    serverMatches,
    serverHasMore,
    serverLoading,
    serverLoadingMore,
    serverResultsExpanded,
    jumpingToMatch,
    historyWindow,
    snippetFallback,
    openSearch: handleOpenSearch,
    close: handleCloseSearch,
    toggle: handleToggleSearch,
    setQuery: handleSearchQueryChange,
    setServerResultsExpanded,
    loadOlder: handleLoadOlderForSearch,
    loadMoreServerMatches: handleLoadMoreServerMatches,
    jumpToMatch: handleJumpToMatch,
    exitHistoryWindow: handleExitHistoryWindow,
    dismissSnippetFallback: handleDismissSnippetFallback,
    prev: handleSearchPrev,
    next: handleSearchNext,
  };
}
