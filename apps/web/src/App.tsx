import { lazy, Suspense, useCallback, useEffect, useMemo, useRef } from "react";
import { Shell } from "./components/Shell";
import { UspApiError } from "./lib/api-error";
import { hydrateDraftEdits } from "./lib/artifact-helpers";
import { consumeOpenTargetFragment, type OpenTarget } from "./lib/open-target";
import { checkHomeOriginTransport, consumePairingFragment } from "./lib/pairing-boot";
import { isChunkLoadError, recoverFromChunkError } from "./lib/recovery";
import {
  type AppRoute,
  getRouteBackendId,
  getRouteSessionId,
  navigateAppRoute,
  parseAppRoute,
} from "./lib/router";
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
  const activeBackendId = useAppStore((s) => s.activeBackendId);
  const backendsMap = useAppStore((s) => s.backends);
  const homeBackend = homeBackendId ? (backendsMap[homeBackendId] ?? null) : null;
  const activeBackend = (activeBackendId ? backendsMap[activeBackendId] : null) ?? homeBackend;
  const allBackends = useMemo(() => {
    const list = Object.values(backendsMap);
    list.sort((a, b) => {
      if (a.isHome !== b.isHome) return a.isHome ? -1 : 1;
      return a.displayName.localeCompare(b.displayName);
    });
    return list;
  }, [backendsMap]);
  const pendingPairCode = useAppStore((s) => s.pendingPairCode);
  const pairConfirmationOpen = useAppStore((s) => s.pairConfirmationOpen);
  const pairBusy = useAppStore((s) => s.pairBusy);
  const pairError = useAppStore((s) => s.pairError);
  const pairRetryAfterUntil = useAppStore((s) => s.pairRetryAfterUntil);
  const unpairBusy = useAppStore((s) => s.unpairBusy);
  const unpairError = useAppStore((s) => s.unpairError);

  const streamManagersRef = useRef<Map<string, BackendStreamManager>>(new Map());
  const backendStreamKey = allBackends
    .map((b) => `${b.backendId}|${b.origin}|${b.isHome ? "home" : "sec"}|${b.bearerToken ?? ""}`)
    .join(";");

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
        streamManagersRef.current.get(previousId)?.close();
        streamManagersRef.current.delete(previousId);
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
          store.setConnectionRetrying(store.homeBackendId, true);
        }
      }

      let infoRes: Awaited<ReturnType<typeof import("./lib/api").fetchHomeInfo>>;
      try {
        const { fetchHomeInfo } = await import("./lib/api");
        infoRes = await fetchHomeInfo(origin);
      } catch (err) {
        if (isChunkLoadError(err)) {
          recoverFromChunkError();
        }
        infoRes = {
          status: "unreachable",
          message: err instanceof Error ? err.message : "Unable to reach backend",
        };
      }

      if (infoRes.status === "ok") {
        const existing = useAppStore.getState().backends[infoRes.info.backend_id];
        const nextConnectionState = existing?.connectionState === "live" ? "live" : "reconnecting";
        const updated = useAppStore.getState().upsertHomeBackendFromInfo(origin, infoRes.info, {
          connectionState: nextConnectionState,
        });
        await savePersistedBackend(toPersistedBackendRecord(updated));

        if (existing?.connectionState === "unreachable") {
          streamManagersRef.current.get(infoRes.info.backend_id)?.reconnectNow();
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
          streamManagersRef.current.get(staleId)?.close();
          streamManagersRef.current.delete(staleId);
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
        const nextStore = useAppStore.getState();
        nextStore.setConnectionRetrying(currentHomeId, false);
        nextStore.setConnectionState(currentHomeId, "unreachable");
        nextStore.setPhase("ready");
      } else {
        useAppStore.getState().setPhase("unpaired");
        useAppStore.getState().setPairError(infoRes.message);
      }
    },
    [exchangePairingCode],
  );

  const refreshSecondaryBackend = useCallback(async (backendId: string) => {
    const target = useAppStore.getState().backends[backendId];
    if (!target || target.isHome || !target.bearerToken) return;
    if (target.connectionState === "unreachable") {
      useAppStore.getState().setConnectionRetrying(backendId, true);
    }
    let infoRes: Awaited<ReturnType<typeof import("./lib/api").fetchBackendInfo>>;
    try {
      const { fetchBackendInfo } = await import("./lib/api");
      infoRes = await fetchBackendInfo(target.origin, fetch, {
        mode: "bearer",
        token: target.bearerToken,
      });
    } catch (err) {
      if (isChunkLoadError(err)) {
        recoverFromChunkError();
      }
      infoRes = {
        status: "unreachable",
        message: err instanceof Error ? err.message : "Unable to reach backend",
      };
    }
    if (infoRes.status === "ok") {
      const existing = useAppStore.getState().backends[backendId];
      const nextState = existing?.connectionState === "live" ? "live" : "reconnecting";
      const updated = useAppStore
        .getState()
        .upsertSecondaryBackendFromInfo(target.origin, infoRes.info, {
          bearerToken: target.bearerToken,
          deviceId: target.deviceId,
          connectionState: nextState,
        });
      await savePersistedBackend(toPersistedBackendRecord(updated));
      if (existing?.connectionState === "unreachable") {
        streamManagersRef.current.get(backendId)?.reconnectNow();
      }
      void import("./lib/outbox").then(({ flushOutboxForBackend }) =>
        flushOutboxForBackend(backendId, target.origin),
      );
      return;
    }
    if (infoRes.status === "unauthorized") {
      streamManagersRef.current.get(backendId)?.close();
      streamManagersRef.current.delete(backendId);
      await purgeBackendStorage(backendId);
      useAppStore.getState().purgeBackend(backendId);
      return;
    }
    // Unreachable secondary backend: mark only this backend unreachable; never degrade home backend.
    const nextStore = useAppStore.getState();
    nextStore.setConnectionRetrying(backendId, false);
    nextStore.setConnectionState(backendId, "unreachable");
  }, []);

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
          backendId: nextRoute.backendId,
          sessionId: nextRoute.sessionId,
          targetId: nextRoute.targetId,
        });
        store.setPendingArtifactTarget(null);
      } else if (nextRoute.kind === "artifact") {
        store.setPendingArtifactTarget({
          backendId: nextRoute.backendId,
          sessionId: nextRoute.sessionId,
          artifactId: nextRoute.artifactId,
        });
        store.setPendingOpenTarget(null);
      } else {
        store.setPendingOpenTarget(null);
        store.setPendingArtifactTarget(null);
      }

      const routeSessionId = getRouteSessionId(nextRoute);
      const routeBackendId = getRouteBackendId(nextRoute) ?? store.homeBackendId;
      if (routeSessionId && routeBackendId) {
        const backend = store.backends[routeBackendId];
        if (backend && routeSessionId in backend.sessions) {
          store.setActiveBackend(routeBackendId, routeSessionId);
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
        for (const sec of snapshot.secondaryBackends) {
          hydrateDraftEdits(sec.backend.backendId, sec.draftEdits);
          useAppStore.getState().hydrateBackend(sec.backend, sec.drafts, {
            cache: sec.cache,
            threads: sec.activeThread ? [sec.activeThread] : [],
            outbox: sec.outbox,
            connectionState: "reconnecting",
          });
        }
        useAppStore.getState().setPhase("ready");
      }
      if (!cancelled) {
        await refreshHomeBackend(fragmentCode);
        if (snapshot) {
          for (const sec of snapshot.secondaryBackends) {
            void refreshSecondaryBackend(sec.backend.backendId);
          }
        }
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
  }, [refreshHomeBackend, refreshSecondaryBackend]);

  // Live SSE backend + session stream managers (one per connected backend) with Last-Event-ID resume and IDB persistence.
  useEffect(() => {
    if (phase !== "ready") {
      for (const manager of streamManagersRef.current.values()) {
        manager.close();
      }
      streamManagersRef.current.clear();
      return;
    }

    let disposed = false;
    const currentBackends = Object.values(useAppStore.getState().backends);
    const activeIds = new Set(currentBackends.map((b) => b.backendId));

    // Close managers for removed backends.
    for (const [id, manager] of streamManagersRef.current.entries()) {
      if (!activeIds.has(id)) {
        manager.close();
        streamManagersRef.current.delete(id);
      }
    }

    const toStart = currentBackends.filter((b) => !streamManagersRef.current.has(b.backendId));
    if (toStart.length > 0) {
      void import("./lib/stream-manager")
        .then(({ BackendStreamManager: StreamManager }) => {
          if (disposed) return;
          for (const b of toStart) {
            if (streamManagersRef.current.has(b.backendId)) continue;
            if (!b.isHome && !b.bearerToken) continue;
            const manager = new StreamManager({
              backendId: b.backendId,
              origin: b.origin,
              auth: b.isHome ? { mode: "cookie" } : { mode: "bearer", token: b.bearerToken ?? "" },
              onUnauthorized: () => {
                streamManagersRef.current.get(b.backendId)?.close();
                streamManagersRef.current.delete(b.backendId);
                void (async () => {
                  await purgeBackendStorage(b.backendId);
                  useAppStore.getState().purgeBackend(b.backendId);
                })();
              },
            });
            streamManagersRef.current.set(b.backendId, manager);
            manager.start();
          }
        })
        .catch((err) => {
          if (isChunkLoadError(err)) {
            recoverFromChunkError();
          }
        });
    }

    return () => {
      disposed = true;
    };
  }, [phase, backendStreamKey]);

  // Close all stream managers on unmount.
  useEffect(() => {
    return () => {
      for (const manager of streamManagersRef.current.values()) {
        manager.close();
      }
      streamManagersRef.current.clear();
    };
  }, []);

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

  const handleRetryConnection = useCallback(
    (targetBackendId?: string) => {
      const id = targetBackendId ?? useAppStore.getState().activeBackendId ?? homeBackendId;
      if (!id) return;
      streamManagersRef.current.get(id)?.reconnectNow();
      if (id === homeBackendId) {
        void refreshHomeBackend(null);
      } else {
        void refreshSecondaryBackend(id);
      }
    },
    [homeBackendId, refreshHomeBackend, refreshSecondaryBackend],
  );

  const handleAddSecondaryBackend = useCallback(
    async (rawInput: string): Promise<{ ok: true } | { ok: false; error: string }> => {
      try {
        const [
          { detectDeviceName, pairSecondaryBackend, parseSecondaryPairingInput },
          { fetchBackendInfo },
        ] = await Promise.all([import("./lib/pairing"), import("./lib/api")]);
        const parsed = parseSecondaryPairingInput(rawInput, window.location.origin);
        if (!parsed.ok) {
          return { ok: false, error: parsed.message };
        }
        const pairRes = await pairSecondaryBackend(parsed.origin, {
          code: parsed.code,
          deviceName: detectDeviceName(),
        });
        const infoRes = await fetchBackendInfo(parsed.origin, fetch, {
          mode: "bearer",
          token: pairRes.token,
        });
        if (infoRes.status !== "ok") {
          return {
            ok: false,
            error:
              infoRes.status === "unreachable"
                ? infoRes.message
                : "Paired, but secondary backend rejected the bearer token",
          };
        }
        if (infoRes.info.backend_id === useAppStore.getState().homeBackendId) {
          return {
            ok: false,
            error: "Secondary backend ID collides with your home backend",
          };
        }
        // If re-pairing an existing secondary backend ID, close its prior stream manager first.
        const existingManager = streamManagersRef.current.get(infoRes.info.backend_id);
        if (existingManager) {
          existingManager.close();
          streamManagersRef.current.delete(infoRes.info.backend_id);
        }
        const updated = useAppStore
          .getState()
          .upsertSecondaryBackendFromInfo(parsed.origin, infoRes.info, {
            bearerToken: pairRes.token,
            deviceId: pairRes.device_id,
            connectionState: "reconnecting",
          });
        await savePersistedBackend(toPersistedBackendRecord(updated));
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to add secondary backend",
        };
      }
    },
    [],
  );

  const handleRemoveSecondaryBackend = useCallback(
    async (backendId: string): Promise<{ ok: true } | { ok: false; error: string }> => {
      const target = useAppStore.getState().backends[backendId];
      if (!target || target.isHome) {
        return { ok: false, error: "Backend not found" };
      }
      try {
        streamManagersRef.current.get(backendId)?.close();
        streamManagersRef.current.delete(backendId);
        if (target.bearerToken) {
          const { unpairSecondaryBackend } = await import("./lib/pairing");
          await unpairSecondaryBackend(target.origin, target.bearerToken);
        }
        await purgeBackendStorage(backendId);
        useAppStore.getState().purgeBackend(backendId);
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Failed to remove secondary backend",
        };
      }
    },
    [],
  );

  const handleUnpair = useCallback(async () => {
    if (!homeBackendId) return;
    const store = useAppStore.getState();
    store.setUnpairBusy(true);
    store.setUnpairError(null);

    try {
      streamManagersRef.current.get(homeBackendId)?.close();
      streamManagersRef.current.delete(homeBackendId);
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

  const handleUnauthorized = useCallback((targetBackendId?: string) => {
    const id =
      targetBackendId ??
      useAppStore.getState().activeBackendId ??
      useAppStore.getState().homeBackendId;
    if (!id) return;
    streamManagersRef.current.get(id)?.close();
    streamManagersRef.current.delete(id);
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

  if (phase === "ready" && homeBackend && activeBackend) {
    return (
      <>
        <Shell
          backend={activeBackend}
          homeBackend={homeBackend}
          allBackends={allBackends}
          unpairBusy={unpairBusy}
          unpairError={unpairError}
          onRetryConnection={handleRetryConnection}
          onAddSecondaryBackend={handleAddSecondaryBackend}
          onRemoveSecondaryBackend={handleRemoveSecondaryBackend}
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
