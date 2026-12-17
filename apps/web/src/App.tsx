import { lazy, Suspense, useCallback, useEffect, useRef } from "react";
import { Shell } from "./components/Shell";
import { UspApiError } from "./lib/api-error";
import { hydrateDraftEdits } from "./lib/artifact-helpers";
import { consumeOpenTargetFragment, type OpenTarget } from "./lib/open-target";
import { checkHomeOriginTransport, consumePairingFragment } from "./lib/pairing-boot";
import { type AppRoute, getRouteSessionId, navigateAppRoute, parseAppRoute } from "./lib/router";
import { consumeColdStartSnapshot, purgeBackendStorage, savePersistedBackend } from "./lib/storage";
import type { BackendStreamManager } from "./lib/stream-manager";
import { toPersistedBackendRecord, useAppStore } from "./state/store";

const ReplaceCredentialDialog = lazy(() =>
  import("./components/Dialogs").then((m) => ({ default: m.ReplaceCredentialDialog })),
);

const PairingScreen = lazy(() =>
  import("./components/PairingScreen").then((m) => ({ default: m.PairingScreen })),
);

const InsecureTransportScreen = lazy(() =>
  import("./components/PairingScreen").then((m) => ({ default: m.InsecureTransportScreen })),
);

export function App() {
  const phase = useAppStore((s) => s.phase);
  const transportError = useAppStore((s) => s.transportError);
  const homeBackendId = useAppStore((s) => s.homeBackendId);
  const homeBackend = useAppStore((s) =>
    s.homeBackendId ? (s.backends[s.homeBackendId] ?? null) : null,
  );
  const pendingPairCode = useAppStore((s) => s.pendingPairCode);
  const pairConfirmationOpen = useAppStore((s) => s.pairConfirmationOpen);
  const pairBusy = useAppStore((s) => s.pairBusy);
  const pairError = useAppStore((s) => s.pairError);
  const pairRetryAfterUntil = useAppStore((s) => s.pairRetryAfterUntil);
  const unpairBusy = useAppStore((s) => s.unpairBusy);
  const unpairError = useAppStore((s) => s.unpairError);

  const streamManagerRef = useRef<BackendStreamManager | null>(null);
  const homeBackendOrigin = homeBackend?.origin ?? null;

  const exchangePairingCode = useCallback(async (code: string) => {
    const origin = window.location.origin;
    const store = useAppStore.getState();
    if (store.pairBusy) return;
    store.setPairBusy(true);
    store.setPairError(null);
    store.setPairRetryAfterUntil(null);

    try {
      const [{ detectDeviceName, pairHomeBackend }, { fetchHomeInfo }] = await Promise.all([
        import("./lib/pairing"),
        import("./lib/api"),
      ]);
      const pairRes = await pairHomeBackend(origin, {
        code,
        deviceName: detectDeviceName(),
      });
      const infoRes = await fetchHomeInfo(origin);
      if (infoRes.status !== "ok") {
        throw new Error(
          infoRes.status === "unreachable"
            ? infoRes.message
            : "Paired, but backend rejected the session cookie",
        );
      }

      const previousId = useAppStore.getState().homeBackendId;
      if (previousId && previousId !== infoRes.info.backend_id) {
        streamManagerRef.current?.close();
        streamManagerRef.current = null;
        await purgeBackendStorage(previousId);
        useAppStore.getState().purgeBackend(previousId);
      }

      const updated = useAppStore.getState().upsertHomeBackendFromInfo(origin, infoRes.info, {
        deviceId: pairRes.device_id,
        connectionState: "reconnecting",
      });
      useAppStore.getState().setPendingPair(null, false);
      await savePersistedBackend(toPersistedBackendRecord(updated));
    } catch (err) {
      const message =
        err instanceof UspApiError || err instanceof Error ? err.message : "Pairing failed";
      const nextStore = useAppStore.getState();
      nextStore.setPairError(message);
      if (err instanceof UspApiError && (err.status === 429 || err.code === "rate_limited")) {
        const waitSeconds = err.retryAfterSeconds ?? 15;
        nextStore.setPairRetryAfterUntil(Date.now() + waitSeconds * 1000);
      }
      if (nextStore.homeBackendId === null) {
        nextStore.setPhase("unpaired");
      }
    } finally {
      useAppStore.getState().setPairBusy(false);
    }
  }, []);

  const refreshHomeBackend = useCallback(
    async (incomingPairCode: string | null = null) => {
      const origin = window.location.origin;
      const store = useAppStore.getState();
      if (store.homeBackendId) {
        const current = store.backends[store.homeBackendId];
        if (current && current.connectionState === "unreachable") {
          store.setConnectionState(store.homeBackendId, "reconnecting");
        }
      }

      const { fetchHomeInfo } = await import("./lib/api");
      const infoRes = await fetchHomeInfo(origin);

      if (infoRes.status === "ok") {
        const existing = useAppStore.getState().backends[infoRes.info.backend_id];
        const nextConnectionState = existing?.connectionState === "live" ? "live" : "reconnecting";
        const updated = useAppStore.getState().upsertHomeBackendFromInfo(origin, infoRes.info, {
          connectionState: nextConnectionState,
        });
        await savePersistedBackend(toPersistedBackendRecord(updated));

        if (existing?.connectionState === "unreachable") {
          streamManagerRef.current?.reconnectNow();
        }
        void import("./lib/outbox").then(({ flushOutboxForBackend }) =>
          flushOutboxForBackend(infoRes.info.backend_id, origin),
        );

        if (incomingPairCode !== null) {
          // Active credential already exists: ask for confirmation before replacing it.
          useAppStore.getState().setPairError(null);
          useAppStore.getState().setPendingPair(incomingPairCode, true);
        }
        return;
      }

      if (infoRes.status === "unauthorized") {
        if (incomingPairCode !== null) {
          await exchangePairingCode(incomingPairCode);
          return;
        }
        const staleId = useAppStore.getState().homeBackendId;
        if (staleId) {
          streamManagerRef.current?.close();
          streamManagerRef.current = null;
          await purgeBackendStorage(staleId);
          useAppStore.getState().purgeBackend(staleId);
        } else {
          useAppStore.getState().setPhase("unpaired");
        }
        return;
      }

      // Unreachable / offline: keep cached thread readable and composer unlocked.
      const currentHomeId = useAppStore.getState().homeBackendId;
      if (currentHomeId) {
        useAppStore.getState().setConnectionState(currentHomeId, "unreachable");
        useAppStore.getState().setPhase("ready");
      } else {
        useAppStore.getState().setPhase("unpaired");
        useAppStore.getState().setPairError(infoRes.message);
      }
    },
    [exchangePairingCode],
  );

  // Initial bootstrap: transport check, immediate #pair= strip, IndexedDB cold-start hydration, /info probe.
  useEffect(() => {
    let cancelled = false;

    const transport = checkHomeOriginTransport(window.location.origin);
    if (!transport.ok) {
      useAppStore.getState().setTransportError(transport.message);
      return;
    }

    const applyRoute = (nextRoute: AppRoute) => {
      const store = useAppStore.getState();
      store.setRoute(nextRoute);
      if (nextRoute.kind === "target") {
        store.setPendingOpenTarget({
          sessionId: nextRoute.sessionId,
          targetId: nextRoute.targetId,
        });
        store.setPendingArtifactTarget(null);
      } else if (nextRoute.kind === "artifact") {
        store.setPendingArtifactTarget({
          sessionId: nextRoute.sessionId,
          artifactId: nextRoute.artifactId,
        });
        store.setPendingOpenTarget(null);
      } else {
        store.setPendingOpenTarget(null);
        store.setPendingArtifactTarget(null);
      }

      const routeSessionId = getRouteSessionId(nextRoute);
      if (routeSessionId && store.homeBackendId) {
        const backend = store.backends[store.homeBackendId];
        if (backend && routeSessionId in backend.sessions) {
          store.setActiveSession(store.homeBackendId, routeSessionId);
        }
      }
    };

    const applyOpenTarget = (target: OpenTarget | null) => {
      if (!target) return;
      const nextRoute: AppRoute = {
        kind: "target",
        sessionId: target.sessionId,
        targetId: target.targetId,
      };
      navigateAppRoute(nextRoute, "replace");
      applyRoute(nextRoute);
    };

    const consumeShareIfPresent = () => {
      if (
        window.location.pathname !== "/share-target" &&
        !window.location.hash.includes("share=")
      ) {
        return;
      }
      void import("./lib/share-target").then(({ consumeShareTargetFromLocation }) =>
        consumeShareTargetFromLocation(window.location, window.history).then((payload) => {
          if (!cancelled && payload) {
            useAppStore.getState().setPendingSharePayload(payload);
          }
        }),
      );
    };

    const fragmentCode = consumePairingFragment(window.location, window.history);
    applyRoute(parseAppRoute(window.location.pathname));
    applyOpenTarget(consumeOpenTargetFragment(window.location, window.history));
    consumeShareIfPresent();

    void (async () => {
      const snapshot = await consumeColdStartSnapshot(window.location.origin);
      if (!cancelled && snapshot) {
        hydrateDraftEdits(snapshot.backend.backendId, snapshot.draftEdits);
        useAppStore.getState().hydrateBackend(snapshot.backend, snapshot.drafts, {
          cache: snapshot.cache,
          threads: snapshot.activeThread ? [snapshot.activeThread] : [],
          outbox: snapshot.outbox,
          connectionState: "reconnecting",
        });
        useAppStore.getState().setPhase("ready");
      }
      if (!cancelled) {
        await refreshHomeBackend(fragmentCode);
      }
    })();

    const onPopState = () => {
      applyRoute(parseAppRoute(window.location.pathname));
    };

    const onHashChange = () => {
      const nextOpen = consumeOpenTargetFragment(window.location, window.history);
      if (nextOpen) {
        applyOpenTarget(nextOpen);
      }
      consumeShareIfPresent();
      const nextCode = consumePairingFragment(window.location, window.history);
      if (nextCode === null) return;
      void refreshHomeBackend(nextCode);
    };

    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; sessionId?: string; targetId?: string } | null;
      if (data?.type === "unharness:open" && data.sessionId && data.targetId) {
        applyOpenTarget({ sessionId: data.sessionId, targetId: data.targetId });
      }
    };

    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onHashChange);
    navigator.serviceWorker?.addEventListener("message", onSwMessage);
    return () => {
      cancelled = true;
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
      navigator.serviceWorker?.removeEventListener("message", onSwMessage);
    };
  }, [refreshHomeBackend]);

  // Live SSE backend + session stream manager with Last-Event-ID resume and IDB persistence.
  useEffect(() => {
    if (phase !== "ready" || !homeBackendId || !homeBackendOrigin) {
      return;
    }

    let disposed = false;
    let manager: BackendStreamManager | null = null;

    void import("./lib/stream-manager").then(({ BackendStreamManager: StreamManager }) => {
      if (disposed) return;
      manager = new StreamManager({
        backendId: homeBackendId,
        origin: homeBackendOrigin,
        auth: { mode: "cookie" },
        onUnauthorized: () => {
          void (async () => {
            await purgeBackendStorage(homeBackendId);
            useAppStore.getState().purgeBackend(homeBackendId);
          })();
        },
      });
      streamManagerRef.current = manager;
      manager.start();
    });

    return () => {
      disposed = true;
      manager?.close();
      if (manager && streamManagerRef.current === manager) {
        streamManagerRef.current = null;
      }
    };
  }, [phase, homeBackendId, homeBackendOrigin]);

  const handleManualPair = useCallback(
    async (rawInput: string) => {
      const { parsePairingInput } = await import("./lib/pairing");
      const parsed = parsePairingInput(rawInput, window.location.origin);
      if (!parsed.ok) {
        useAppStore.getState().setPairError(parsed.message);
        return;
      }
      await exchangePairingCode(parsed.code);
    },
    [exchangePairingCode],
  );

  const handleConfirmReplaceCredential = useCallback(() => {
    if (!pendingPairCode) return;
    void exchangePairingCode(pendingPairCode);
  }, [exchangePairingCode, pendingPairCode]);

  const handleCancelReplaceCredential = useCallback(() => {
    useAppStore.getState().setPendingPair(null, false);
    useAppStore.getState().setPairError(null);
  }, []);

  const handleRetryConnection = useCallback(() => {
    streamManagerRef.current?.reconnectNow();
    void refreshHomeBackend(null);
  }, [refreshHomeBackend]);

  const handleUnpair = useCallback(async () => {
    if (!homeBackendId) return;
    const store = useAppStore.getState();
    store.setUnpairBusy(true);
    store.setUnpairError(null);

    try {
      streamManagerRef.current?.close();
      streamManagerRef.current = null;
      const { unpairHomeBackend } = await import("./lib/pairing");
      await unpairHomeBackend(window.location.origin);
      await purgeBackendStorage(homeBackendId);
      useAppStore.getState().purgeBackend(homeBackendId);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to revoke device credential";
      useAppStore.getState().setUnpairError(message);
    } finally {
      useAppStore.getState().setUnpairBusy(false);
    }
  }, [homeBackendId]);

  const handleUnauthorized = useCallback(() => {
    const id = useAppStore.getState().homeBackendId;
    if (!id) return;
    streamManagerRef.current?.close();
    streamManagerRef.current = null;
    void (async () => {
      await purgeBackendStorage(id);
      useAppStore.getState().purgeBackend(id);
    })();
  }, []);

  if (phase === "insecure_transport") {
    return (
      <Suspense fallback={null}>
        <InsecureTransportScreen message={transportError ?? "Use HTTPS for non-loopback hosts"} />
      </Suspense>
    );
  }

  if (phase === "ready" && homeBackend) {
    return (
      <>
        <Shell
          backend={homeBackend}
          unpairBusy={unpairBusy}
          unpairError={unpairError}
          onRetryConnection={handleRetryConnection}
          onUnauthorized={handleUnauthorized}
          onUnpair={() => {
            void handleUnpair();
          }}
        />
        <Suspense fallback={null}>
          <ReplaceCredentialDialog
            open={pairConfirmationOpen}
            displayName={homeBackend.displayName}
            busy={pairBusy}
            error={pairError}
            onConfirm={handleConfirmReplaceCredential}
            onCancel={handleCancelReplaceCredential}
          />
        </Suspense>
      </>
    );
  }

  if (phase === "unpaired") {
    return (
      <Suspense fallback={null}>
        <PairingScreen
          busy={pairBusy}
          error={pairError}
          retryAfterUntil={pairRetryAfterUntil}
          onSubmitPairing={handleManualPair}
        />
      </Suspense>
    );
  }

  // Calm empty boot frame: no skeletons or full-screen spinners (`docs/design.md` §2).
  return <div className="app-shell bg-[var(--surface-canvas)]" />;
}
