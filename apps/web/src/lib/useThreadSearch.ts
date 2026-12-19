import type { SearchMatch } from "@unharness/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadSearchTarget } from "../components/ThreadView";
import { useAppStore } from "../state/store";
import type { SearchHistoryWindowResult, ThreadSearchMatch } from "./search";
import type { SettledTimelineResult } from "./timeline";

type SearchModule = typeof import("./search");

const EMPTY_SEARCH_MATCHES: ThreadSearchMatch[] = [];
const EMPTY_SERVER_MATCHES: SearchMatch[] = [];
const SERVER_SEARCH_DEBOUNCE_MS = 160;
const SERVER_SEARCH_PAGE_LIMIT = 20;

export type SearchHistoryWindow = SearchHistoryWindowResult;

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
      setJumpingToMatch(true);
      try {
        const mod = searchMod ?? (await import("./search"));
        if (!searchMod) {
          setSearchMod(mod);
        }
        if (jumpGenerationRef.current !== generation) return;

        const outcome = await mod.resolveSearchMatchJump({
          origin,
          sessionId,
          match,
          getThread: () => useAppStore.getState().backends[backendId]?.threads[sessionId],
          isStale: () => jumpGenerationRef.current !== generation,
        });
        if (!outcome || jumpGenerationRef.current !== generation) return;

        if (outcome.kind === "loaded") {
          setHistoryWindow(null);
          setSnippetFallback(null);
          setActiveMatchRowKey(outcome.rowKey);
          setSearchJumpSeq((seq) => {
            const next = seq + 1;
            setExternalJumpTarget({ rowKey: outcome.rowKey, seq: next });
            return next;
          });
        } else if (outcome.kind === "prepend") {
          useAppStore
            .getState()
            .prependThreadHistory(backendId, sessionId, outcome.events, outcome.hasMore);
          setHistoryWindow(null);
          setSnippetFallback(null);
          setActiveMatchRowKey(outcome.rowKey);
          setSearchJumpSeq((seq) => {
            const next = seq + 1;
            setExternalJumpTarget({ rowKey: outcome.rowKey, seq: next });
            return next;
          });
        } else if (outcome.kind === "window") {
          setSnippetFallback(null);
          setHistoryWindow(outcome.window);
          setSearchJumpSeq((seq) => seq + 1);
        } else {
          setHistoryWindow(null);
          setSnippetFallback(outcome.match);
        }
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

      const foundRowKey = await mod.loadOlderSearchHistory({
        origin,
        sessionId,
        query,
        getThread: () => useAppStore.getState().backends[backendId]?.threads[sessionId],
        prependHistory: (events, hasMore) =>
          useAppStore.getState().prependThreadHistory(backendId, sessionId, events, hasMore),
        isStale: () => searchLoadGenerationRef.current !== generation,
      });
      if (foundRowKey && searchLoadGenerationRef.current === generation) {
        setActiveMatchRowKey(foundRowKey);
        setSearchJumpSeq((seq) => seq + 1);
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
