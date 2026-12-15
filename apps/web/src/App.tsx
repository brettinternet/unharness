import { useCallback, useEffect } from "react";
import { ReplaceCredentialDialog } from "./components/Dialogs";
import { InsecureTransportScreen, PairingScreen } from "./components/PairingScreen";
import { Shell } from "./components/Shell";
import { fetchHomeInfo, pairHomeBackend, UspApiError, unpairHomeBackend } from "./lib/api";
import {
  checkHomeOriginTransport,
  consumePairingFragment,
  detectDeviceName,
  parsePairingInput,
} from "./lib/pairing";
import {
  loadPersistedBackends,
  loadPersistedDrafts,
  purgeBackendStorage,
  savePersistedBackend,
} from "./lib/storage";
import { toPersistedBackendRecord, useAppStore } from "./state/store";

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
  const unpairBusy = useAppStore((s) => s.unpairBusy);
  const unpairError = useAppStore((s) => s.unpairError);

  const exchangePairingCode = useCallback(async (code: string) => {
    const origin = window.location.origin;
    const store = useAppStore.getState();
    store.setPairBusy(true);
    store.setPairError(null);

    try {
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
        await purgeBackendStorage(previousId);
        useAppStore.getState().purgeBackend(previousId);
      }

      const updated = useAppStore.getState().upsertHomeBackendFromInfo(origin, infoRes.info, {
        deviceId: pairRes.device_id,
        connectionState: "live",
      });
      useAppStore.getState().setPendingPair(null, false);
      await savePersistedBackend(toPersistedBackendRecord(updated));
    } catch (err) {
      const message =
        err instanceof UspApiError || err instanceof Error ? err.message : "Pairing failed";
      useAppStore.getState().setPairError(message);
      if (useAppStore.getState().homeBackendId === null) {
        useAppStore.getState().setPhase("unpaired");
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
        store.setConnectionState(store.homeBackendId, "reconnecting");
      }

      const infoRes = await fetchHomeInfo(origin);

      if (infoRes.status === "ok") {
        const updated = useAppStore.getState().upsertHomeBackendFromInfo(origin, infoRes.info, {
          connectionState: "live",
        });
        await savePersistedBackend(toPersistedBackendRecord(updated));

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
          await purgeBackendStorage(staleId);
          useAppStore.getState().purgeBackend(staleId);
        } else {
          useAppStore.getState().setPhase("unpaired");
        }
        return;
      }

      // Unreachable / offline: keep cached shell readable and composer unlocked.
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

  // Initial bootstrap: transport check, immediate #pair= strip, IndexedDB hydration, /info probe.
  useEffect(() => {
    let cancelled = false;

    const transport = checkHomeOriginTransport(window.location.origin);
    if (!transport.ok) {
      useAppStore.getState().setTransportError(transport.message);
      return;
    }

    const fragmentCode = consumePairingFragment(window.location, window.history);

    void (async () => {
      const persisted = await loadPersistedBackends();
      const homeCached = persisted.find((b) => b.isHome && b.origin === window.location.origin);
      if (!cancelled && homeCached) {
        const drafts = await loadPersistedDrafts(homeCached.backendId);
        useAppStore.getState().hydrateBackend(homeCached, drafts, "reconnecting");
        useAppStore.getState().setPhase("ready");
      }
      if (!cancelled) {
        await refreshHomeBackend(fragmentCode);
      }
    })();

    const onHashChange = () => {
      const nextCode = consumePairingFragment(window.location, window.history);
      if (nextCode === null) return;
      void refreshHomeBackend(nextCode);
    };

    const onOnline = () => {
      void refreshHomeBackend(null);
    };

    const onOffline = () => {
      const id = useAppStore.getState().homeBackendId;
      if (id) {
        useAppStore.getState().setConnectionState(id, "unreachable");
      }
    };

    window.addEventListener("hashchange", onHashChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      cancelled = true;
      window.removeEventListener("hashchange", onHashChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [refreshHomeBackend]);

  const handleManualPair = useCallback(
    (rawInput: string) => {
      const parsed = parsePairingInput(rawInput, window.location.origin);
      if (!parsed.ok) {
        useAppStore.getState().setPairError(parsed.message);
        return;
      }
      void exchangePairingCode(parsed.code);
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

  const handleUnpair = useCallback(async () => {
    if (!homeBackendId) return;
    const store = useAppStore.getState();
    store.setUnpairBusy(true);
    store.setUnpairError(null);

    try {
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

  if (phase === "insecure_transport") {
    return (
      <InsecureTransportScreen message={transportError ?? "Use HTTPS for non-loopback hosts"} />
    );
  }

  if (phase === "ready" && homeBackend) {
    return (
      <>
        <Shell
          backend={homeBackend}
          unpairBusy={unpairBusy}
          unpairError={unpairError}
          onRetryConnection={() => {
            void refreshHomeBackend(null);
          }}
          onUnpair={() => {
            void handleUnpair();
          }}
        />
        <ReplaceCredentialDialog
          open={pairConfirmationOpen}
          displayName={homeBackend.displayName}
          busy={pairBusy}
          error={pairError}
          onConfirm={handleConfirmReplaceCredential}
          onCancel={handleCancelReplaceCredential}
        />
      </>
    );
  }

  if (phase === "unpaired") {
    return <PairingScreen busy={pairBusy} error={pairError} onSubmitPairing={handleManualPair} />;
  }

  // Calm empty boot frame: no skeletons or full-screen spinners (`docs/design.md` §2).
  return <div className="app-shell bg-[var(--surface-canvas)]" />;
}
