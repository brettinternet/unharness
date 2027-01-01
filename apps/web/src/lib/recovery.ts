import { activateWaitingServiceWorker, checkForAppUpdate } from "./sw";

export const CHUNK_RELOAD_STORAGE_KEY = "unharness:chunk-reload-ts";
export const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

const RECOVERY_BACKOFF_STEPS_MS = [1_000, 2_000, 4_000, 5_000] as const;
const SW_UPDATE_RACE_MS = 400;

const CHUNK_ERROR_PATTERNS = [
  /importing a module script failed/i,
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /unable to preload css for/i,
  /failed to load module script/i,
  /chunkloaderror/i,
  /^load failed$/i,
];

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") {
    return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(error.trim()));
  }
  if (typeof error === "object") {
    const name = "name" in error && typeof error.name === "string" ? error.name : "";
    const message =
      "message" in error && typeof error.message === "string" ? error.message.trim() : "";
    if (name === "ChunkLoadError") return true;
    return CHUNK_ERROR_PATTERNS.some((pattern) => pattern.test(message));
  }
  return false;
}

function getDefaultStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function canAutoReload(
  nowMs: number = Date.now(),
  storage: Pick<Storage, "getItem"> | null = getDefaultStorage(),
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (!raw) return true;
    const prev = Number(raw);
    if (!Number.isFinite(prev)) return true;
    return nowMs - prev >= CHUNK_RELOAD_COOLDOWN_MS;
  } catch {
    return true;
  }
}

export function markAutoReload(
  nowMs: number = Date.now(),
  storage: Pick<Storage, "setItem"> | null = getDefaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    // Ignore restricted storage modes (e.g. private browsing quotas).
  }
}

export type RecoveryFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/**
 * Probe the same-origin backend directly (`/usp/v1/info` bypasses `sw.js` caching).
 * Any non-5xx HTTP response (200 or 401) indicates the server container is up and serving.
 */
export async function probeOriginReachable(
  fetchFn: RecoveryFetch = fetch,
  origin: string = typeof window !== "undefined" ? window.location.origin : "",
): Promise<boolean> {
  if (!origin) return false;
  try {
    const url = new URL("/usp/v1/info", origin).toString();
    const res = await fetchFn(url, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    return res.status < 500;
  } catch {
    return false;
  }
}

export interface PerformReloadOptions {
  force?: boolean;
  nowMs?: number;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
  activateWaiting?: () => boolean;
}

export function performAppReload(options: PerformReloadOptions = {}): boolean {
  const nowMs = options.nowMs ?? Date.now();
  const storage = options.storage === undefined ? getDefaultStorage() : options.storage;
  if (!options.force && !canAutoReload(nowMs, storage)) {
    return false;
  }
  markAutoReload(nowMs, storage);

  const activate = options.activateWaiting ?? activateWaitingServiceWorker;
  if (activate()) {
    return true;
  }

  if (options.reload) {
    options.reload();
  } else if (typeof window !== "undefined") {
    window.location.reload();
  }
  return true;
}

export interface ChunkRecoveryOptions {
  onWaiting?: () => void;
  onExhausted?: () => void;
  fetchFn?: RecoveryFetch;
  origin?: string;
  storage?: Pick<Storage, "getItem" | "setItem"> | null;
  reload?: () => void;
  activateWaiting?: () => boolean;
  checkUpdate?: () => Promise<void>;
  backoffStepsMs?: readonly number[];
}

interface ActiveRecoveryController {
  listeners: Set<{ onWaiting?: () => void; onExhausted?: () => void }>;
  state: "probing" | "waiting" | "exhausted" | "reloading";
  stop: () => void;
}

let activeRecovery: ActiveRecoveryController | null = null;
let preloadListenerInstalled = false;

async function boundedCheckUpdate(checkUpdate: () => Promise<void>): Promise<void> {
  try {
    await Promise.race([
      checkUpdate(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, SW_UPDATE_RACE_MS);
      }),
    ]);
  } catch {
    // Best-effort SW update before reload.
  }
}

/**
 * Recover from a dynamic-import / chunk-load failure during or after a redeploy:
 * - If the origin server is already reachable (stale chunk hash after deploy), trigger one
 *   cooldown-guarded reload into the new build.
 * - If the origin server is still restarting (network error / 502 / 503), poll with backoff
 *   (and wake immediately on `online` / `visibilitychange`) and reload automatically once it is back.
 */
export function recoverFromChunkError(options: ChunkRecoveryOptions = {}): () => void {
  const listener = {
    onWaiting: options.onWaiting,
    onExhausted: options.onExhausted,
  };

  // Use an isolated run when tests supply custom dependencies; deduplicate in production runtime.
  const hasCustomDeps = Boolean(
    options.fetchFn ||
      options.origin ||
      options.storage !== undefined ||
      options.reload ||
      options.activateWaiting ||
      options.checkUpdate ||
      options.backoffStepsMs,
  );

  if (!hasCustomDeps && activeRecovery) {
    activeRecovery.listeners.add(listener);
    if (activeRecovery.state === "waiting") {
      listener.onWaiting?.();
    } else if (activeRecovery.state === "exhausted") {
      listener.onExhausted?.();
    }
    return () => {
      activeRecovery?.listeners.delete(listener);
    };
  }

  const fetchFn = options.fetchFn ?? fetch;
  const origin = options.origin ?? (typeof window !== "undefined" ? window.location.origin : "");
  const backoffSteps = options.backoffStepsMs ?? RECOVERY_BACKOFF_STEPS_MS;
  const checkUpdate = options.checkUpdate ?? (() => checkForAppUpdate({ force: true }));

  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;

  const controller: ActiveRecoveryController = {
    listeners: new Set([listener]),
    state: "probing",
    stop: () => {
      if (disposed) return;
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      detachWakeListeners();
      if (!hasCustomDeps && activeRecovery === controller) {
        activeRecovery = null;
      }
    },
  };

  if (!hasCustomDeps) {
    activeRecovery = controller;
  }

  const notifyWaiting = () => {
    if (controller.state === "waiting") return;
    controller.state = "waiting";
    for (const l of controller.listeners) {
      l.onWaiting?.();
    }
  };

  const notifyExhausted = () => {
    controller.state = "exhausted";
    controller.stop();
    for (const l of controller.listeners) {
      l.onExhausted?.();
    }
  };

  const onWake = () => {
    if (disposed) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    void runProbe();
  };

  const detachWakeListeners = () => {
    if (typeof window !== "undefined") {
      window.removeEventListener("online", onWake);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onWake);
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("online", onWake);
  }
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onWake);
  }

  const runProbe = async () => {
    if (disposed) return;

    const reachable = await probeOriginReachable(fetchFn, origin);
    if (disposed) return;

    if (reachable) {
      if (!canAutoReload(Date.now(), options.storage)) {
        notifyExhausted();
        return;
      }
      controller.state = "reloading";
      await boundedCheckUpdate(checkUpdate);
      if (disposed) return;
      const reloaded = performAppReload({
        storage: options.storage,
        reload: options.reload,
        activateWaiting: options.activateWaiting,
      });
      if (!reloaded) {
        notifyExhausted();
        return;
      }
      controller.stop();
      return;
    }

    notifyWaiting();
    const delayMs = backoffSteps[Math.min(attempt, backoffSteps.length - 1)] ?? 5_000;
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      void runProbe();
    }, delayMs);
  };

  void runProbe();

  return () => {
    controller.listeners.delete(listener);
    if (hasCustomDeps || controller.listeners.size === 0) {
      controller.stop();
    }
  };
}

let onDemandLoads = 0;

/** Run a load whose failure the caller handles, so a lost connection does not arm a reload. */
export async function loadOnDemand<T>(load: () => Promise<T>): Promise<T> {
  onDemandLoads += 1;
  try {
    return await load();
  } finally {
    onDemandLoads -= 1;
  }
}

/**
 * Listen for Vite's `vite:preloadError` event so dynamic-import failures outside React render
 * trees also trigger redeploy recovery. Intentionally does NOT call `event.preventDefault()` so
 * `React.lazy()` boundaries still receive the original chunk error instead of `undefined`.
 */
export function installChunkErrorRecovery(): void {
  if (preloadListenerInstalled || typeof window === "undefined") {
    return;
  }
  preloadListenerInstalled = true;
  window.addEventListener("vite:preloadError", () => {
    if (onDemandLoads === 0) recoverFromChunkError();
  });
}
