import { type ComponentType, useEffect, useRef, useState } from "react";
import { useAppStore } from "../state/store";
import { edgeNotices } from "./notices";
import {
  isChunkLoadError,
  loadOnDemand,
  probeOriginReachable,
  recoverFromChunkError,
} from "./recovery";

/**
 * Load something that may not be cached yet. Out of reach of the backend, `failed(true)` is called
 * and the load is tried again on reconnect; a reachable backend means a stale build, which reloads.
 * Any other error is `failed(false)`. Returns the cancel.
 */
export function loadWhenConnected<T>(
  load: () => Promise<T>,
  loaded: (value: T) => void,
  failed?: (offline: boolean) => void,
): () => void {
  let cancelled = false;
  let stopWaiting: (() => void) | null = null;
  const stop = () => {
    stopWaiting?.();
    stopWaiting = null;
  };
  const attempt = () => {
    void loadOnDemand(load).then(
      (value) => {
        stop();
        if (!cancelled) loaded(value);
      },
      async (error: unknown) => {
        const missing = isChunkLoadError(error);
        const offline = missing && !(await probeOriginReachable());
        if (cancelled) return;
        if (offline) stopWaiting ??= onReconnect(attempt);
        if (missing && !offline) recoverFromChunkError();
        else failed?.(offline);
      },
    );
  };
  attempt();
  return () => {
    cancelled = true;
    stop();
  };
}

/** The network coming back, or the home stream: a VPN switching on raises no `online` event. */
function onReconnect(retry: () => void): () => void {
  window.addEventListener("online", retry);
  const unsubscribe = useAppStore.subscribe((state, previous) => {
    const id = state.homeBackendId ?? "";
    const isLive = state.backends[id]?.connectionState === "live";
    if (isLive && previous.backends[id]?.connectionState !== "live") retry();
  });
  return () => {
    window.removeEventListener("online", retry);
    unsubscribe();
  };
}

/**
 * A screen fetched when first opened. Unlike `lazy`, failing offline says so and closes it, leaving
 * the thread up, and the next opening tries again.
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
        (offline) => {
          if (!offline) return;
          edgeNotices.push({ id: "offline-screen", message: `${name} needs a connection` });
          close.current();
        },
      );
    }, []);
    return Screen ? <Screen {...props} /> : null;
  };
}
