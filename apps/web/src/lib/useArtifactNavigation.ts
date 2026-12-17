import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ThreadSearchTarget } from "../components/ThreadView";
import { type ArtifactTarget, useAppStore } from "../state/store";
import type { SessionArtifactEntry, SessionLinkEntry } from "./artifact-index";
import { useAnimatedPresence } from "./motion";
import { type AppRoute, navigateAppRoute } from "./router";
import { type ArtifactRef, buildSettledTimeline, type SettledTimelineResult } from "./timeline";

type ArtifactIndexModule = typeof import("./artifact-index");

const EMPTY_SESSION_ARTIFACTS: readonly SessionArtifactEntry[] = [];
const EMPTY_SESSION_LINKS: readonly SessionLinkEntry[] = [];
const ARTIFACT_HISTORY_PAGE_LIMIT = 100;
const MAX_ARTIFACT_HISTORY_PAGES = 25;

export interface OpenArtifactState {
  artifact: ArtifactRef;
  fullscreen?: boolean;
  gallery?: readonly ArtifactRef[];
}

export interface UseArtifactNavigationOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  route: AppRoute;
  pendingArtifactTarget: ArtifactTarget | null;
  settledResult: SettledTimelineResult;
  hasMoreHistory: boolean;
}

export interface UseArtifactNavigationResult {
  open: OpenArtifactState | null;
  rendered: OpenArtifactState | null;
  presence: ReturnType<typeof useAnimatedPresence>;
  indexOpen: boolean;
  indexPresence: ReturnType<typeof useAnimatedPresence>;
  setIndexOpen: React.Dispatch<React.SetStateAction<boolean>>;
  entries: readonly SessionArtifactEntry[];
  links: readonly SessionLinkEntry[];
  indexCount: number;
  indexLabel: string;
  jumpTarget: ThreadSearchTarget | null;
  openArtifact: (
    artifact: ArtifactRef,
    options?: { fullscreen?: boolean; gallery?: readonly ArtifactRef[] },
  ) => void;
  selectFromGallery: (nextArtifact: ArtifactRef) => void;
  close: () => void;
  jumpToRow: (rowKey: string) => void;
}

export function useArtifactNavigation({
  backendId,
  origin,
  sessionId,
  route,
  pendingArtifactTarget,
  settledResult,
  hasMoreHistory,
}: UseArtifactNavigationOptions): UseArtifactNavigationResult {
  const [openArtifact, setOpenArtifact] = useState<OpenArtifactState | null>(null);
  const [artifactIndexOpen, setArtifactIndexOpen] = useState(false);
  const [artifactIndexMod, setArtifactIndexMod] = useState<ArtifactIndexModule | null>(null);
  const [artifactJumpTarget, setArtifactJumpTarget] = useState<ThreadSearchTarget | null>(null);
  const artifactLoadTargetKeyRef = useRef<string | null>(null);
  const prevRouteKindRef = useRef(route.kind);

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
    void import("./artifact-index").then((mod) => {
      if (!cancelled) {
        setArtifactIndexMod(mod);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [artifactIndexMod, artifactIndexOpen, hasPotentialSessionIndex]);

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

  const artifactPresence = useAnimatedPresence(openArtifact !== null);
  const indexPresence = useAnimatedPresence(artifactIndexOpen);
  const lastArtifactRef = useRef(openArtifact);
  if (openArtifact !== null) {
    lastArtifactRef.current = openArtifact;
  }
  const renderedArtifact =
    openArtifact ?? (artifactPresence.mounted ? lastArtifactRef.current : null);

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

  const handleJumpToArtifactRow = useCallback((rowKey: string) => {
    setArtifactJumpTarget((prev) => ({ rowKey, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  // Close deep-linked artifact viewer when browser Back/Forward leaves an artifact route.
  useEffect(() => {
    if (prevRouteKindRef.current === "artifact" && route.kind !== "artifact") {
      setOpenArtifact(null);
    }
    prevRouteKindRef.current = route.kind;
  }, [route.kind]);

  // Close open artifact drawer/sheet and artifact index when switching backend or session.
  useEffect(() => {
    setOpenArtifact(null);
    setArtifactIndexOpen(false);
    setArtifactJumpTarget(null);
    artifactLoadTargetKeyRef.current = null;
  }, [backendId, sessionId]);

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

    if (!hasMoreHistory) {
      return;
    }

    const targetKey = `${backendId}:${sessionId}:${artifactId}`;
    if (artifactLoadTargetKeyRef.current === targetKey) {
      return;
    }
    artifactLoadTargetKeyRef.current = targetKey;

    let cancelled = false;
    void (async () => {
      try {
        for (let page = 0; page < MAX_ARTIFACT_HISTORY_PAGES; page += 1) {
          if (cancelled) return;
          const currentThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
          if (!currentThread?.hasMoreHistory) return;
          const oldestSeq = currentThread.events[0]?.data.seq;
          if (!oldestSeq || oldestSeq <= 1) return;

          const { fetchSessionHistory } = await import("./session-actions");
          const response = await fetchSessionHistory(origin, sessionId, {
            beforeSeq: oldestSeq,
            limit: ARTIFACT_HISTORY_PAGE_LIMIT,
          });
          if (cancelled) return;

          useAppStore
            .getState()
            .prependThreadHistory(backendId, sessionId, response.events, response.has_more);

          const updatedThread = useAppStore.getState().backends[backendId]?.threads[sessionId];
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
    backendId,
    hasMoreHistory,
    origin,
    pendingArtifactTarget,
    sessionId,
    settledResult.artifacts,
  ]);

  return {
    open: openArtifact,
    rendered: renderedArtifact,
    presence: artifactPresence,
    indexOpen: artifactIndexOpen,
    indexPresence,
    setIndexOpen: setArtifactIndexOpen,
    entries: sessionArtifacts,
    links: sessionLinks,
    indexCount: sessionIndexCount,
    indexLabel: sessionIndexLabel,
    jumpTarget: artifactJumpTarget,
    openArtifact: handleOpenArtifact,
    selectFromGallery: handleSelectArtifactFromGallery,
    close: handleCloseArtifact,
    jumpToRow: handleJumpToArtifactRow,
  };
}
