import { toPersistedBackendRecord, useAppStore } from "../state/store";
import { fetchBackendInfo, fetchHomeInfo } from "./api";
import { UspApiError } from "./api-error";
import {
  detectDeviceName,
  pairHomeBackend,
  pairSecondaryBackend,
  parsePairingInput,
  parseSecondaryPairingInput,
  unpairHomeBackend,
  unpairSecondaryBackend,
} from "./pairing";
import { keepPairingInput, SECONDARY_SLOT } from "./pairing-boot";
import { purgeBackendStorage, savePersistedBackend } from "./storage";

/** Credential changes the user asks for; loaded on demand, so none of it is in the first paint. */

type CloseStream = (backendId: string) => void;
type BackendChange = { ok: true } | { ok: false; error: string };

/** The backend read the code and said no. A busy or unreachable one has not, so the code is kept. */
function isRejection(err: unknown): boolean {
  // Status 0 is a request that never got an answer.
  return err instanceof UspApiError && err.status >= 400 && err.status < 500 && err.status !== 429;
}

export async function exchangePairingCode(code: string, closeStream: CloseStream): Promise<void> {
  const origin = window.location.origin;
  const store = useAppStore.getState();
  if (store.pairBusy) return;
  keepPairingInput(code);
  store.setPairBusy(true);
  store.setPairError(null);
  store.setPairRetryAfterUntil(null);

  try {
    const pairRes = await pairHomeBackend(origin, {
      code,
      deviceName: detectDeviceName(),
    });
    keepPairingInput(null);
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
      closeStream(previousId);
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
    if (isRejection(err)) keepPairingInput(null);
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
}

/** Pair the home backend from a typed pairing link or code. */
export async function pairFromInput(rawInput: string, closeStream: CloseStream): Promise<void> {
  keepPairingInput(null);
  const parsed = parsePairingInput(rawInput, window.location.origin);
  if (!parsed.ok) {
    useAppStore.getState().setPairError(parsed.message);
    return;
  }
  await exchangePairingCode(parsed.code, closeStream);
}

export async function addSecondaryBackend(
  rawInput: string,
  closeStream: CloseStream,
): Promise<BackendChange> {
  try {
    const parsed = parseSecondaryPairingInput(rawInput, window.location.origin);
    if (!parsed.ok) {
      return { ok: false, error: parsed.message };
    }
    keepPairingInput(rawInput, SECONDARY_SLOT);
    const pairRes = await pairSecondaryBackend(parsed.origin, {
      code: parsed.code,
      deviceName: detectDeviceName(),
    });
    keepPairingInput(null, SECONDARY_SLOT);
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
    closeStream(infoRes.info.backend_id);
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
    if (isRejection(err)) keepPairingInput(null, SECONDARY_SLOT);
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to add secondary backend",
    };
  }
}

export async function removeSecondaryBackend(
  backendId: string,
  closeStream: CloseStream,
): Promise<BackendChange> {
  const target = useAppStore.getState().backends[backendId];
  if (!target || target.isHome) {
    return { ok: false, error: "Backend not found" };
  }
  try {
    closeStream(backendId);
    if (target.bearerToken) {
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
}

export async function unpairHome(backendId: string, closeStream: CloseStream): Promise<void> {
  const store = useAppStore.getState();
  store.setUnpairBusy(true);
  store.setUnpairError(null);

  try {
    closeStream(backendId);
    await unpairHomeBackend(window.location.origin);
    await purgeBackendStorage(backendId);
    useAppStore.getState().purgeBackend(backendId);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to revoke device credential";
    useAppStore.getState().setUnpairError(message);
  } finally {
    useAppStore.getState().setUnpairBusy(false);
  }
}
