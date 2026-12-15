import { useCallback, useEffect, useRef, useState } from "react";
import { stopSessionWork } from "../lib/api";
import type { ArtifactRef } from "../lib/timeline";
import { generateUuidV7 } from "../lib/uuidv7";
import { type BackendState, useAppStore } from "../state/store";
import { ArtifactViewer } from "./ArtifactViewer";
import { Composer } from "./Composer";
import { DeviceDialog } from "./Dialogs";
import { ThreadView } from "./ThreadView";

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
  const [deviceDialogOpen, setDeviceDialogOpen] = useState(false);
  const [openArtifact, setOpenArtifact] = useState<ArtifactRef | null>(null);
  const [cancelingIds, setCancelingIds] = useState<Record<string, boolean>>({});
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const liveAnnouncement = useAppStore((state) => state.liveAnnouncement);

  const sessionId = backend.activeSessionId;
  const activeSession = backend.sessions[sessionId];
  const activeThread = backend.threads[sessionId];
  const headerTitle = activeSession?.title || backend.displayName;
  const unreadCount = activeSession?.unread_count ?? 0;
  const hasActiveRuns = activeThread ? Object.keys(activeThread.activeRuns).length > 0 : false;
  const isRunActive = hasActiveRuns || activeSession?.status === "working";
  const canStop = backend.scopes.includes("send") && backend.capabilities.stop === true;

  // Keep layout pinned cleanly above the virtual keyboard on iOS Safari (`docs/architecture.md` §5.3).
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const syncViewport = () => {
      document.documentElement.style.setProperty("--app-viewport-height", `${vv.height}px`);
      document.documentElement.style.setProperty(
        "--app-viewport-offset-top",
        `${Math.max(0, vv.offsetTop)}px`,
      );
    };
    syncViewport();
    vv.addEventListener("resize", syncViewport);
    vv.addEventListener("scroll", syncViewport);
    return () => {
      vv.removeEventListener("resize", syncViewport);
      vv.removeEventListener("scroll", syncViewport);
      document.documentElement.style.removeProperty("--app-viewport-height");
      document.documentElement.style.removeProperty("--app-viewport-offset-top");
    };
  }, []);

  const handleCancelQueued = useCallback(
    (targetId: string) => {
      if (!canStop || cancelingIds[targetId]) return;
      setCancelingIds((prev) => ({ ...prev, [targetId]: true }));
      void stopSessionWork(backend.origin, sessionId, {
        idempotency_key: generateUuidV7(),
        target_id: targetId,
      })
        .catch(() => {
          // Non-fatal; SSE remains authoritative.
        })
        .finally(() => {
          setCancelingIds((prev) => {
            if (!(targetId in prev)) return prev;
            const next = { ...prev };
            delete next[targetId];
            return next;
          });
        });
    },
    [backend.origin, canStop, cancelingIds, sessionId],
  );

  const handleCloseArtifact = useCallback(() => {
    setOpenArtifact(null);
  }, []);

  // Close open artifact drawer/sheet when switching backend or session.
  useEffect(() => {
    setOpenArtifact(null);
  }, [backend.backendId, sessionId]);

  const needsYouItems = backend.dockItems.filter((item) => item.group === "needs_you");
  const backgroundItems = backend.dockItems.filter((item) => item.group === "background");
  const queuedItems = backend.dockItems.filter((item) => item.group === "queued");
  const hasDockItems = backend.dockItems.length > 0;

  return (
    <div className="app-shell flex overflow-hidden bg-[var(--surface-canvas)] text-[var(--text-primary)]">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Minimal header: title + quiet reconnecting dot + device control */}
        <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--surface-canvas)]">
          <div className="mx-auto flex h-12 w-full max-w-[var(--column-max-width)] items-center justify-between gap-2 px-3 sm:px-4">
            <div className="flex min-w-0 items-center gap-2" data-unread-count={unreadCount}>
              <h1 className="truncate text-[var(--text-base)] font-semibold leading-[var(--leading-ui)]">
                {headerTitle}
              </h1>
              {unreadCount > 0 ? (
                <span
                  role="status"
                  data-testid="unread-badge"
                  aria-label={`${unreadCount} unread`}
                  className="inline-flex shrink-0 items-center rounded-full bg-[var(--accent-subtle)] px-2 py-0.5 text-[var(--text-xs)] font-medium text-[var(--accent)]"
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

            <button
              type="button"
              aria-label="Device settings"
              onClick={() => setDeviceDialogOpen(true)}
              className="touch-target state-transition flex items-center justify-center rounded-xl px-3 text-[var(--text-sm)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)]"
            >
              Device
            </button>
          </div>
        </header>

        {/* Region 1: Thread (fills viewport above dock & composer; empty thread carries no copy) */}
        <main
          ref={scrollContainerRef}
          data-region="thread"
          role="log"
          aria-label="Thread"
          aria-live="off"
          className="thread-scroll-container min-h-0 flex-1 overflow-y-auto overscroll-contain"
        >
          <div className="mx-auto flex min-h-full w-full max-w-[var(--column-max-width)] flex-col px-3 py-4 sm:px-4">
            <ThreadView
              backendId={backend.backendId}
              origin={backend.origin}
              sessionId={sessionId}
              session={activeSession}
              thread={activeThread}
              scrollContainerRef={scrollContainerRef}
              onOpenArtifact={setOpenArtifact}
            />
          </div>
        </main>

        {/* Connection unreachable bar: one line above the dock (`docs/design.md` §7) */}
        {backend.connectionState === "unreachable" ? (
          <div
            role="status"
            data-region="connection-banner"
            className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
          >
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] items-center justify-between gap-3 px-3 py-1 sm:px-4">
              <span className="truncate text-[var(--text-sm)] text-[var(--text-secondary)]">
                Can&apos;t reach {backend.displayName}
              </span>
              <button
                type="button"
                onClick={onRetryConnection}
                className="touch-target state-transition shrink-0 rounded-xl px-3 text-[var(--text-sm)] font-medium text-[var(--accent)] hover:bg-[var(--accent-subtle)]"
              >
                Retry
              </button>
            </div>
          </div>
        ) : null}

        {/* Region 2: Dock (directly above composer; exists only when it has items, max 1/3 viewport) */}
        <section
          data-region="dock"
          aria-label="Dock"
          hidden={!hasDockItems}
          className="max-h-[33dvh] shrink-0 overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--surface-elevated)]"
        >
          {hasDockItems ? (
            <div className="mx-auto flex w-full max-w-[var(--column-max-width)] flex-col gap-1.5 px-3 py-2 sm:px-4">
              {needsYouItems.map((item) => (
                <div
                  key={item.id}
                  className="touch-target flex items-center justify-between rounded-xl border border-[var(--attention-border)] bg-[var(--attention-subtle)] px-3 text-[var(--text-sm)] text-[var(--attention-fg)]"
                >
                  <span className="truncate font-medium">{item.title}</span>
                </div>
              ))}
              {backgroundItems.map((item) => (
                <div
                  key={item.id}
                  className="touch-target flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] text-[var(--text-secondary)]"
                >
                  <span className="truncate">{item.title}</span>
                </div>
              ))}
              {queuedItems.map((item) => {
                const targetId = item.targetId;
                return (
                  <div
                    key={item.id}
                    data-dock-group="queued"
                    data-target-id={targetId}
                    className="touch-target flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-canvas)] px-3 text-[var(--text-sm)] text-[var(--text-secondary)]"
                  >
                    <span className="truncate">{item.title}</span>
                    {canStop && targetId ? (
                      <button
                        type="button"
                        aria-label="Cancel queued message"
                        disabled={Boolean(cancelingIds[targetId])}
                        onClick={() => handleCancelQueued(targetId)}
                        className="touch-target state-transition shrink-0 rounded-xl px-2.5 text-[var(--text-xs)] font-medium text-[var(--text-secondary)] hover:bg-[var(--surface-subtle)] hover:text-[var(--text-primary)] disabled:opacity-40"
                      >
                        Cancel
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>

        {/* Region 3: Composer (always unlocked, single thumb-zone action button) */}
        <Composer
          backend={backend}
          sessionId={sessionId}
          isRunActive={isRunActive}
          onUnauthorized={onUnauthorized}
        />

        {/* Polite live region for future approval/question announcements (`docs/design.md` §10) */}
        <div aria-live="polite" aria-atomic="true" className="sr-only">
          {liveAnnouncement}
        </div>
      </div>

      <ArtifactViewer
        backendId={backend.backendId}
        origin={backend.origin}
        artifact={openArtifact}
        onClose={handleCloseArtifact}
      />

      <DeviceDialog
        open={deviceDialogOpen}
        onOpenChange={setDeviceDialogOpen}
        backend={backend}
        unpairBusy={unpairBusy}
        unpairError={unpairError}
        onUnpair={onUnpair}
      />
    </div>
  );
}
