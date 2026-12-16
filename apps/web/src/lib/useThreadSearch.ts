import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadSearchTarget } from "../components/ThreadView";
import { useAppStore } from "../state/store";
import type { ThreadSearchMatch } from "./search";
import { buildSettledTimeline, type SettledTimelineResult } from "./timeline";

type SearchModule = typeof import("./search");

const EMPTY_SEARCH_MATCHES: ThreadSearchMatch[] = [];
const SEARCH_HISTORY_PAGE_LIMIT = 100;
const MAX_SEARCH_HISTORY_PAGES = 25;

export interface UseThreadSearchOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  settledResult: SettledTimelineResult;
  hasMoreHistory: boolean;
}

export interface UseThreadSearchResult {
  open: boolean;
  query: string;
  focusSeq: number;
  matches: readonly ThreadSearchMatch[];
  activeIndex: number;
  activeTarget: ThreadSearchTarget | null;
  loadingOlder: boolean;
  openSearch: () => void;
  close: () => void;
  toggle: () => void;
  setQuery: (nextQuery: string) => void;
  loadOlder: () => Promise<void>;
  prev: () => void;
  next: () => void;
}

export function useThreadSearch({
  backendId,
  origin,
  sessionId,
  settledResult,
  hasMoreHistory,
}: UseThreadSearchOptions): UseThreadSearchResult {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [activeMatchRowKey, setActiveMatchRowKey] = useState<string | null>(null);
  const [searchJumpSeq, setSearchJumpSeq] = useState(0);
  const [loadingOlderForSearch, setLoadingOlderForSearch] = useState(false);
  const [searchMod, setSearchMod] = useState<SearchModule | null>(null);
  const searchLoadGenerationRef = useRef(0);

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
    setSearchOpen(false);
    setSearchQuery("");
    setActiveMatchRowKey(null);
    setLoadingOlderForSearch(false);
  }, [backendId, sessionId]);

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
    openSearch: handleOpenSearch,
    close: handleCloseSearch,
    toggle: handleToggleSearch,
    setQuery: handleSearchQueryChange,
    loadOlder: handleLoadOlderForSearch,
    prev: handleSearchPrev,
    next: handleSearchNext,
  };
}
