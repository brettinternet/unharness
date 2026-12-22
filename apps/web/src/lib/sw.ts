const UPDATE_CHECK_MIN_INTERVAL_MS = 10_000;
const CONTROLLER_CHANGE_FALLBACK_MS = 1_500;

export type AppUpdateReadyListener = (applyUpdate: () => void) => void;

let activeRegistration: ServiceWorkerRegistration | null = null;
let updateReady = false;
let lastUpdateCheckAt = 0;
let reloadRequested = false;
let reloading = false;
let controllerListenerInstalled = false;
let visibilityListenerInstalled = false;

const updateListeners = new Set<AppUpdateReadyListener>();

function triggerReload(): void {
  if (reloading || typeof window === "undefined") {
    return;
  }
  reloading = true;
  window.location.reload();
}

function notifyUpdateReady(): void {
  updateReady = true;
  for (const listener of updateListeners) {
    listener(applyWaitingAppUpdate);
  }
}

function watchInstallingWorker(worker: ServiceWorker | null): void {
  if (!worker) return;
  worker.addEventListener("statechange", () => {
    if (
      worker.state === "installed" &&
      typeof navigator !== "undefined" &&
      navigator.serviceWorker?.controller
    ) {
      notifyUpdateReady();
    }
  });
}

function installGlobalSwListeners(): void {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }

  if (!controllerListenerInstalled) {
    controllerListenerInstalled = true;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadRequested) {
        triggerReload();
      }
    });
  }

  if (!visibilityListenerInstalled && typeof document !== "undefined") {
    visibilityListenerInstalled = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void checkForAppUpdate();
      }
    });
  }
}

export function hasWaitingAppUpdate(): boolean {
  return updateReady || Boolean(activeRegistration?.waiting);
}

/**
 * Subscribe to notifications when a new Service Worker build has finished precaching
 * and is waiting to activate. Immediately invokes `listener` if an update is already waiting.
 */
export function onAppUpdateReady(listener: AppUpdateReadyListener): () => void {
  updateListeners.add(listener);
  if (hasWaitingAppUpdate()) {
    listener(applyWaitingAppUpdate);
  }
  return () => {
    updateListeners.delete(listener);
  };
}

/**
 * Ask a waiting Service Worker to activate and reload the page once it takes control.
 * Returns `true` if a waiting worker was signaled, or `false` if none was waiting.
 */
export function activateWaitingServiceWorker(): boolean {
  const waiting = activeRegistration?.waiting;
  if (!waiting) {
    return false;
  }
  reloadRequested = true;
  waiting.postMessage({ type: "unharness:skip-waiting" });
  // Fallback in case the browser does not emit `controllerchange` promptly.
  setTimeout(triggerReload, CONTROLLER_CHANGE_FALLBACK_MS);
  return true;
}

export function applyWaitingAppUpdate(): void {
  if (!activateWaitingServiceWorker()) {
    triggerReload();
  }
}

export async function checkForAppUpdate(options?: { force?: boolean }): Promise<void> {
  if (!activeRegistration) {
    return;
  }
  const now = Date.now();
  if (!options?.force && now - lastUpdateCheckAt < UPDATE_CHECK_MIN_INTERVAL_MS) {
    return;
  }
  lastUpdateCheckAt = now;
  try {
    await activeRegistration.update();
    if (activeRegistration.waiting) {
      notifyUpdateReady();
    }
  } catch {
    // Ignore transient offline/5xx update checks.
  }
}

export async function registerAppShellServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof window === "undefined" || !("serviceWorker" in navigator)) {
    return null;
  }

  installGlobalSwListeners();

  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    activeRegistration = registration;

    if (registration.waiting && navigator.serviceWorker.controller) {
      notifyUpdateReady();
    }
    if (registration.installing) {
      watchInstallingWorker(registration.installing);
    }
    registration.addEventListener("updatefound", () => {
      watchInstallingWorker(registration.installing);
    });

    return registration;
  } catch {
    return null;
  }
}
