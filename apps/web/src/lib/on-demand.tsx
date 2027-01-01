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
 * again on reconnect. A reachable backend means a stale build, which reloads the page once; if that
 * is not allowed it is "missing". Anything else is "error". Returns the cancel.
 */
export function loadWhenConnected<T>(
  load: () => Promise<T>,
  loaded: (value: T) => void,
  failed?: (reason: LoadFailure) => void,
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
        if (offline) {
          stopWaiting ??= onReconnect(attempt);
          failed?.("offline");
        } else if (!missing) {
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
