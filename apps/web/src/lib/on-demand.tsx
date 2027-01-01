import { type ComponentType, useEffect, useRef, useState } from "react";
import { useAppStore } from "../state/store";
import { edgeNotices } from "./notices";
import {
  isChunkLoadError,
  loadOnDemand,
  performAppReload,
  probeOriginReachable,
  recoverFromChunkError,
} from "./recovery";

/** Reloading did not bring a chunk back: one recovery per page, so a broken build cannot loop. */
let recoveryExhausted = false;

export type LoadFailure = "offline" | "missing" | "error";

/**
 * Load something that may not be cached yet. Out of reach of the backend it is "offline", and tried
 * again until it loads. A reachable backend means a stale build, which reloads the page once; if that
 * is not allowed it is "missing". Anything else is "error". Returns the cancel.
 */
export function loadWhenConnected<T>(
  load: () => Promise<T>,
  loaded: (value: T) => void,
  failed?: (reason: LoadFailure) => void,
): () => void {
  let cancelled = false;
  let running = false;
  const attempt = async () => {
    if (running) return;
    running = true;
    try {
      const value = await loadOnDemand(load);
      stopWaiting(attempt);
      if (!cancelled) loaded(value);
    } catch (error) {
      const missing = isChunkLoadError(error);
      const offline = missing && !(await backendReachable());
      if (cancelled) return;
      if (offline) {
        waitForBackend(attempt);
        failed?.("offline");
        return;
      }
      stopWaiting(attempt);
      if (!missing) {
        failed?.("error");
      } else if (recoveryExhausted) {
        failed?.("missing");
      } else {
        recoverFromChunkError({
          onExhausted: () => {
            recoveryExhausted = true;
            if (!cancelled) failed?.("missing");
          },
        });
      }
    } finally {
      running = false;
    }
  };
  void attempt();
  return () => {
    cancelled = true;
    stopWaiting(attempt);
  };
}

let probing: Promise<boolean> | null = null;

/** One probe answers everything asking at the same time. */
function backendReachable(): Promise<boolean> {
  probing ??= probeOriginReachable().finally(() => {
    probing = null;
  });
  return probing;
}

const RETRY_MIN_MS = 2_000;
const RETRY_MAX_MS = 30_000;

/** Loads waiting for the backend. They share the listeners, the timer and its probe. */
const waiting = new Set<() => void>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryDelay = RETRY_MIN_MS;
let unwatch: (() => void) | null = null;

function retryWaiting() {
  for (const retry of [...waiting]) retry();
}

/** Requests can fail and recover with no event at all, so also ask on a timer while visible. */
function scheduleRetry() {
  if (retryTimer !== undefined || waiting.size === 0 || document.visibilityState === "hidden")
    return;
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
    void backendReachable().then((reachable) => {
      if (reachable) retryWaiting();
      scheduleRetry();
    });
  }, retryDelay);
}

function pauseRetry() {
  clearTimeout(retryTimer);
  retryTimer = undefined;
  retryDelay = RETRY_MIN_MS;
}

/** The network coming back, or the home stream: a VPN switching on raises no `online` event. */
function watchReconnect(): () => void {
  const onVisibility = () => {
    pauseRetry();
    scheduleRetry();
  };
  window.addEventListener("online", retryWaiting);
  document.addEventListener("visibilitychange", onVisibility);
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    const id = state.homeBackendId ?? "";
    const isLive = state.backends[id]?.connectionState === "live";
    if (isLive && previous.backends[id]?.connectionState !== "live") retryWaiting();
  });
  return () => {
    window.removeEventListener("online", retryWaiting);
    document.removeEventListener("visibilitychange", onVisibility);
    unsubscribe();
  };
}

function waitForBackend(retry: () => void) {
  waiting.add(retry);
  unwatch ??= watchReconnect();
  scheduleRetry();
}

function stopWaiting(retry: () => void) {
  if (!waiting.delete(retry) || waiting.size > 0) return;
  pauseRetry();
  unwatch?.();
  unwatch = null;
}

/**
 * A screen fetched when first opened. Unlike `lazy`, failing says so and closes it, leaving the
 * thread up, and the next opening tries again.
 */
export function onDemandScreen<P extends { onClose: () => void }>(
  name: string,
  load: () => Promise<ComponentType<P>>,
) {
  let Screen: ComponentType<P> | null = null;
  return function OnDemandScreen(props: P) {
    const [, setLoaded] = useState(Screen !== null);
    const close = useRef(props.onClose);
    close.current = props.onClose;
    useEffect(() => {
      if (Screen) return;
      return loadWhenConnected(
        load,
        (component) => {
          Screen = component;
          setLoaded(true);
        },
        (reason) => {
          edgeNotices.push(
            reason === "offline"
              ? { id: "screen-load-error", message: `${name} needs a connection` }
              : {
                  id: "screen-load-error",
                  message: `${name} didn't load`,
                  action: { label: "Reload", onAction: () => performAppReload({ force: true }) },
                },
          );
          close.current();
        },
      );
    }, []);
    return Screen ? <Screen {...props} /> : null;
  };
}
