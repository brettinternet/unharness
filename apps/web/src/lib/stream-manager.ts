import {
  createBackendStream,
  createSessionStream,
  type FetchLike,
  SseHttpError,
  USP_BASE_PATH,
  type UspAuth,
  type UspBackendStream,
  type UspSessionStream,
} from "@unharness/protocol";
import {
  DEFAULT_SESSION_ID,
  type LiveDeltaItem,
  toPersistedBackendCacheRecord,
  toPersistedBackendRecord,
  toPersistedThreadRecord,
  useAppStore,
} from "../state/store";
import { isLocalDraftSessionId } from "./draft-sessions";
import {
  deletePersistedOutboxItem,
  loadPersistedThread,
  savePersistedBackend,
  savePersistedBackendCache,
  savePersistedThread,
} from "./storage";
import { checkForAppUpdate } from "./sw";

export interface StreamManagerOptions {
  backendId: string;
  origin: string;
  auth?: UspAuth;
  fetch?: FetchLike;
  keepaliveTimeoutMs?: number;
  reconnectBaseDelayMs?: number;
  reconnectMaxDelayMs?: number;
  persistDelayMs?: number;
  /** Number of consecutive errors on a single stream before transitioning from `reconnecting` to `unreachable`. */
  unreachableThreshold?: number;
  /** Minimum disconnect duration in ms before promoting `reconnecting` to `unreachable` (default: 2000). */
  unreachableGraceMs?: number;
  /** Attach `visibilitychange`, `online`, `offline`, and `pagehide` listeners (default: true). */
  attachBrowserEvents?: boolean;
  /** Invoked if either stream receives HTTP 401 (credential revoked). */
  onUnauthorized?: () => void;
}

const DEFAULT_UNREACHABLE_GRACE_MS = 2_000;
const OFFLINE_GRACE_CAP_MS = 600;

export class BackendStreamManager {
  private readonly backendId: string;
  private readonly origin: string;
  private readonly auth: UspAuth;
  private readonly fetchImpl?: FetchLike;
  private readonly keepaliveTimeoutMs?: number;
  private readonly reconnectBaseDelayMs?: number;
  private readonly reconnectMaxDelayMs?: number;
  private readonly persistDelayMs: number;
  private readonly unreachableThreshold: number;
  private readonly unreachableGraceMs: number;
  private readonly attachBrowserEvents: boolean;
  private readonly onUnauthorized?: () => void;

  private backendStream: UspBackendStream | null = null;
  private sessionStream: UspSessionStream | null = null;
  private activeSessionId: string | null = null;
  private closed = false;
  private started = false;
  private streamErrors: { backend: number; session: number } = { backend: 0, session: 0 };
  private disconnectedSinceMs: number | null = null;
  private unreachableTimer: ReturnType<typeof setTimeout> | null = null;

  private unsubscribeStore: (() => void) | null = null;
  private detachListeners: (() => void) | null = null;

  private dirtyThreadIds = new Set<string>();
  private dirtyBackendCache = false;
  private dirtyBackendRecord = false;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * Pending coalescable live deltas accumulated outside React/Zustand state and flushed
   * once per animation frame (`docs/architecture.md` §4).
   */
  private pendingDeltas = new Map<string, LiveDeltaItem[]>();
  private deltaFlushHandle: number | ReturnType<typeof setTimeout> | null = null;
  private deltaFlushIsRaf = false;

  constructor(options: StreamManagerOptions) {
    this.backendId = options.backendId;
    this.origin = options.origin;
    this.auth = options.auth ?? { mode: "cookie" };
    this.fetchImpl = options.fetch;
    this.keepaliveTimeoutMs = options.keepaliveTimeoutMs;
    this.reconnectBaseDelayMs = options.reconnectBaseDelayMs;
    this.reconnectMaxDelayMs = options.reconnectMaxDelayMs;
    this.persistDelayMs = options.persistDelayMs ?? 50;
    this.unreachableThreshold = options.unreachableThreshold ?? 2;
    this.unreachableGraceMs = Math.max(
      0,
      options.unreachableGraceMs ?? DEFAULT_UNREACHABLE_GRACE_MS,
    );
    this.attachBrowserEvents = options.attachBrowserEvents ?? true;
    this.onUnauthorized = options.onUnauthorized;
  }

  start(): void {
    if (this.started || this.closed) {
      return;
    }
    this.started = true;

    const backendEventsUrl = new URL(`${USP_BASE_PATH}/events`, this.origin).toString();
    this.backendStream = createBackendStream({
      url: backendEventsUrl,
      auth: this.auth,
      fetch: this.fetchImpl,
      keepaliveTimeoutMs: this.keepaliveTimeoutMs,
      reconnectBaseDelayMs: this.reconnectBaseDelayMs,
      reconnectMaxDelayMs: this.reconnectMaxDelayMs,
      onOpen: () => this.handleStreamOpen(),
      onError: (err) => this.handleStreamError("backend", err),
      onKeepaliveTimeout: () => this.handleKeepaliveTimeout(),
      onEvent: (event) => {
        if (this.closed) return;
        const prevActive = useAppStore.getState().backends[this.backendId]?.activeSessionId;
        useAppStore.getState().applyStreamEvent(this.backendId, { stream: "backend", event });
        const nextActive = useAppStore.getState().backends[this.backendId]?.activeSessionId;

        this.dirtyBackendCache = true;
        if (prevActive !== nextActive) {
          this.dirtyBackendRecord = true;
        }
        this.schedulePersistence();
        this.syncSessionStream();
      },
    });
    this.backendStream.start();

    this.syncSessionStream();

    this.unsubscribeStore = useAppStore.subscribe((state) => {
      if (this.closed) return;
      const backend = state.backends[this.backendId];
      if (!backend) {
        this.close();
        return;
      }
      const isFocusedBackend =
        state.activeBackendId === null || state.activeBackendId === this.backendId;
      if (!isFocusedBackend) {
        if (this.sessionStream !== null) {
          this.sessionStream.close();
          this.sessionStream = null;
          this.activeSessionId = null;
        }
        return;
      }
      if (backend.activeSessionId !== this.activeSessionId) {
        this.dirtyBackendRecord = true;
        this.schedulePersistence();
        this.syncSessionStream();
      }
    });

    if (this.attachBrowserEvents) {
      this.installBrowserListeners();
    }
  }

  /** Force immediate reconnect on both streams (sending `Last-Event-ID` on the session stream). */
  reconnectNow(): void {
    if (this.closed) return;
    if (!this.started) {
      this.start();
      return;
    }
    this.clearUnreachableTimer();
    const store = useAppStore.getState();
    const currentState = store.backends[this.backendId]?.connectionState;
    if (currentState === "unreachable") {
      // Keep the unreachable pill stably mounted in place while retrying so failed manual retries
      // never unmount and snap back into view.
      const prior = Math.max(0, this.unreachableThreshold - 1);
      this.streamErrors = { backend: prior, session: prior };
      store.setConnectionRetrying(this.backendId, true);
    } else {
      this.streamErrors = { backend: 0, session: 0 };
      this.disconnectedSinceMs ??= Date.now();
      store.setConnectionState(this.backendId, "reconnecting");
    }
    this.backendStream?.reconnectNow();
    this.sessionStream?.reconnectNow();
  }

  markOffline(): void {
    if (this.closed) return;
    this.disconnectedSinceMs ??= Date.now();
    const graceMs = Math.min(this.unreachableGraceMs, OFFLINE_GRACE_CAP_MS);
    const remainingMs = Math.max(0, graceMs - (Date.now() - this.disconnectedSinceMs));
    if (remainingMs <= 0) {
      this.clearUnreachableTimer();
      useAppStore.getState().setConnectionState(this.backendId, "unreachable");
      return;
    }
    this.scheduleUnreachablePromotion(remainingMs);
  }

  flushPersistence(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    const backend = useAppStore.getState().backends[this.backendId];
    if (!backend) {
      this.dirtyThreadIds.clear();
      this.dirtyBackendCache = false;
      this.dirtyBackendRecord = false;
      return;
    }

    if (this.dirtyBackendRecord) {
      this.dirtyBackendRecord = false;
      void savePersistedBackend(toPersistedBackendRecord(backend));
    }

    if (this.dirtyBackendCache) {
      this.dirtyBackendCache = false;
      void savePersistedBackendCache(toPersistedBackendCacheRecord(backend));
    }

    if (this.dirtyThreadIds.size > 0) {
      const ids = Array.from(this.dirtyThreadIds);
      this.dirtyThreadIds.clear();
      for (const sessionId of ids) {
        const thread = backend.threads[sessionId];
        if (thread) {
          void savePersistedThread(toPersistedThreadRecord(this.backendId, thread));
        }
      }
    }
  }

  close(): void {
    if (this.closed) return;
    this.clearUnreachableTimer();
    this.flushPendingDeltas();
    this.flushPersistence();
    this.closed = true;

    this.detachListeners?.();
    this.detachListeners = null;

    this.unsubscribeStore?.();
    this.unsubscribeStore = null;

    this.sessionStream?.close();
    this.sessionStream = null;
    this.activeSessionId = null;

    this.backendStream?.close();
    this.backendStream = null;
  }

  async waitUntilClosed(): Promise<void> {
    await Promise.all([
      this.backendStream?.waitUntilClosed(),
      this.sessionStream?.waitUntilClosed(),
    ]);
  }

  private resolveTargetSessionId(): string | null {
    const state = useAppStore.getState();
    if (state.activeBackendId !== null && state.activeBackendId !== this.backendId) {
      return null;
    }
    const backend = state.backends[this.backendId];
    if (!backend) return null;

    const candidate = backend.activeSessionId;
    if (
      candidate in backend.sessions ||
      candidate in backend.threads ||
      candidate !== DEFAULT_SESSION_ID
    ) {
      return candidate;
    }
    return null;
  }

  private syncSessionStream(): void {
    if (this.closed) return;
    const targetSessionId = this.resolveTargetSessionId();
    if (targetSessionId === null || targetSessionId === this.activeSessionId) {
      return;
    }

    this.sessionStream?.close();
    this.sessionStream = null;
    this.streamErrors.session = 0;
    this.activeSessionId = targetSessionId;

    if (isLocalDraftSessionId(targetSessionId)) {
      return;
    }

    const backend = useAppStore.getState().backends[this.backendId];
    const cachedThread = backend?.threads[targetSessionId];

    if (cachedThread) {
      this.openSessionStream(targetSessionId, cachedThread.lastEventId);
      return;
    }

    // Check IndexedDB for a persisted thread for this session before opening the stream.
    void loadPersistedThread(this.backendId, targetSessionId).then((record) => {
      if (this.closed || this.activeSessionId !== targetSessionId) return;
      if (record) {
        useAppStore.getState().hydrateThread(this.backendId, record);
      }
      const latestThread =
        useAppStore.getState().backends[this.backendId]?.threads[targetSessionId];
      this.openSessionStream(targetSessionId, latestThread?.lastEventId ?? null);
    });
  }

  private openSessionStream(sessionId: string, initialLastEventId: string | null): void {
    if (this.closed || this.activeSessionId !== sessionId) return;

    const url = new URL(
      `${USP_BASE_PATH}/sessions/${encodeURIComponent(sessionId)}/events`,
      this.origin,
    ).toString();

    const stream = createSessionStream({
      url,
      auth: this.auth,
      fetch: this.fetchImpl,
      keepaliveTimeoutMs: this.keepaliveTimeoutMs,
      reconnectBaseDelayMs: this.reconnectBaseDelayMs,
      reconnectMaxDelayMs: this.reconnectMaxDelayMs,
      initialLastEventId,
      onOpen: () => this.handleStreamOpen(),
      onError: (err) => this.handleStreamError("session", err),
      onKeepaliveTimeout: () => this.handleKeepaliveTimeout(),
      onEvent: (event) => {
        if (this.closed) return;

        if (event.known && !event.durable) {
          if (event.event === "text.delta") {
            this.enqueueLiveDelta(sessionId, {
              kind: "text",
              run_id: event.data.run_id,
              message_id: event.data.message_id,
              delta: event.data.delta,
            });
            return;
          }
          if (event.event === "thinking.delta") {
            this.enqueueLiveDelta(sessionId, {
              kind: "thinking",
              run_id: event.data.run_id,
              message_id: event.data.message_id,
              delta: event.data.delta,
            });
            return;
          }
          if (event.event === "tool.progress") {
            this.enqueueLiveDelta(sessionId, {
              kind: "tool_progress",
              tool_call_id: event.data.tool_call_id,
              run_id: event.data.run_id,
              text: event.data.text,
            });
            return;
          }
        }

        // Flush any queued live deltas before applying durable/control/partial events so
        // ordering remains deterministic and message.created cleanly replaces the draft.
        this.flushPendingDeltas(sessionId);

        const epoch = stream.getState().epoch;
        useAppStore.getState().applyStreamEvent(this.backendId, {
          stream: "session",
          sessionId,
          event,
          epoch,
        });

        if (!event.known) {
          return;
        }

        if (event.event === "session.snapshot") {
          for (const env of event.data.events) {
            if (
              env.event === "message.created" &&
              "idempotency_key" in env.data &&
              typeof env.data.idempotency_key === "string"
            ) {
              void deletePersistedOutboxItem(this.backendId, env.data.idempotency_key);
            }
          }
          this.dirtyThreadIds.add(sessionId);
          this.dirtyBackendCache = true;
          this.flushPersistence();
        } else if (event.event === "replay.complete") {
          this.dirtyThreadIds.add(sessionId);
          this.flushPersistence();
          this.flushOutbox();
        } else if (event.durable) {
          if (event.event === "message.created" && typeof event.data.idempotency_key === "string") {
            void deletePersistedOutboxItem(this.backendId, event.data.idempotency_key);
          }
          this.dirtyThreadIds.add(sessionId);
          if (
            event.event === "approval.requested" ||
            event.event === "approval.resolved" ||
            event.event === "question.requested" ||
            event.event === "question.resolved"
          ) {
            this.dirtyBackendCache = true;
          }
          if (event.event === "message.deleted") {
            this.flushPersistence();
          } else {
            this.schedulePersistence();
          }
        } else if (event.event === "session.updated") {
          this.dirtyBackendCache = true;
          this.schedulePersistence();
        }
        // Live drafts (`message.partial`, `text.delta`, `thinking.delta`, `tool.progress`)
        // intentionally never trigger IndexedDB persistence.
      },
    });

    this.sessionStream = stream;
    stream.start();
  }

  private flushOutbox(): void {
    void import("./outbox").then(({ flushOutboxForBackend }) =>
      flushOutboxForBackend(this.backendId, this.origin, {
        fetchFn: this.fetchImpl,
        onUnauthorized: this.onUnauthorized,
      }),
    );
  }

  private clearUnreachableTimer(): void {
    if (this.unreachableTimer !== null) {
      clearTimeout(this.unreachableTimer);
      this.unreachableTimer = null;
    }
  }

  private scheduleUnreachablePromotion(delayMs: number): void {
    if (this.unreachableTimer !== null || this.closed) return;
    this.unreachableTimer = setTimeout(() => {
      this.unreachableTimer = null;
      if (this.closed) return;
      const store = useAppStore.getState();
      if (store.backends[this.backendId]?.connectionState !== "live") {
        store.setConnectionState(this.backendId, "unreachable");
      }
    }, delayMs);
  }

  private handleStreamOpen(): void {
    if (this.closed) return;
    const store = useAppStore.getState();
    const backend = store.backends[this.backendId];
    const prevState = backend?.connectionState;
    this.clearUnreachableTimer();
    this.streamErrors = { backend: 0, session: 0 };
    this.disconnectedSinceMs = null;
    store.setConnectionState(this.backendId, "live");
    this.flushOutbox();
    if (backend?.isHome && (prevState === "unreachable" || prevState === "reconnecting")) {
      void checkForAppUpdate();
    }
  }

  private handleKeepaliveTimeout(): void {
    if (this.closed) return;
    this.disconnectedSinceMs ??= Date.now();
    const store = useAppStore.getState();
    if (store.backends[this.backendId]?.connectionState !== "unreachable") {
      store.setConnectionState(this.backendId, "reconnecting");
    }
  }

  private handleStreamError(stream: "backend" | "session", error: Error): void {
    if (this.closed) return;

    if (error instanceof SseHttpError && error.status === 401) {
      this.close();
      this.onUnauthorized?.();
      return;
    }

    this.streamErrors[stream] += 1;
    this.disconnectedSinceMs ??= Date.now();

    const store = useAppStore.getState();
    store.setConnectionRetrying(this.backendId, false);
    if (store.backends[this.backendId]?.connectionState === "unreachable") {
      return;
    }

    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const maxStreamErrors = Math.max(this.streamErrors.backend, this.streamErrors.session);
    if (!isOffline && maxStreamErrors < this.unreachableThreshold) {
      store.setConnectionState(this.backendId, "reconnecting");
      return;
    }

    const graceMs = isOffline
      ? Math.min(this.unreachableGraceMs, OFFLINE_GRACE_CAP_MS)
      : this.unreachableGraceMs;
    const remainingMs = Math.max(0, graceMs - (Date.now() - this.disconnectedSinceMs));
    if (remainingMs <= 0) {
      this.clearUnreachableTimer();
      store.setConnectionState(this.backendId, "unreachable");
      return;
    }

    store.setConnectionState(this.backendId, "reconnecting");
    this.scheduleUnreachablePromotion(remainingMs);
  }

  private enqueueLiveDelta(sessionId: string, item: LiveDeltaItem): void {
    let queue = this.pendingDeltas.get(sessionId);
    if (!queue) {
      queue = [];
      this.pendingDeltas.set(sessionId, queue);
    }

    const last = queue.at(-1);
    if (
      last &&
      item.kind !== "tool_progress" &&
      last.kind === item.kind &&
      last.message_id === item.message_id
    ) {
      last.delta += item.delta;
    } else if (
      last &&
      item.kind === "tool_progress" &&
      last.kind === "tool_progress" &&
      last.tool_call_id === item.tool_call_id
    ) {
      last.text = item.text;
    } else {
      queue.push({ ...item });
    }

    this.scheduleDeltaFlush();
  }

  private scheduleDeltaFlush(): void {
    if (this.deltaFlushHandle !== null) {
      return;
    }
    const useRaf =
      typeof requestAnimationFrame === "function" &&
      (typeof document === "undefined" || document.visibilityState !== "hidden");
    if (useRaf) {
      this.deltaFlushIsRaf = true;
      this.deltaFlushHandle = requestAnimationFrame(() => {
        this.deltaFlushHandle = null;
        this.flushPendingDeltas();
      });
    } else {
      this.deltaFlushIsRaf = false;
      this.deltaFlushHandle = setTimeout(() => {
        this.deltaFlushHandle = null;
        this.flushPendingDeltas();
      }, 16);
    }
  }

  private flushPendingDeltas(onlySessionId?: string): void {
    if (this.pendingDeltas.size === 0) {
      return;
    }

    if (onlySessionId !== undefined) {
      const queue = this.pendingDeltas.get(onlySessionId);
      if (!queue || queue.length === 0) return;
      this.pendingDeltas.delete(onlySessionId);
      useAppStore.getState().applyLiveDeltaBatch(this.backendId, onlySessionId, queue);
      return;
    }

    if (this.deltaFlushHandle !== null) {
      if (this.deltaFlushIsRaf && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(this.deltaFlushHandle as number);
      } else {
        clearTimeout(this.deltaFlushHandle as ReturnType<typeof setTimeout>);
      }
      this.deltaFlushHandle = null;
    }

    const entries = Array.from(this.pendingDeltas.entries());
    this.pendingDeltas.clear();
    const store = useAppStore.getState();
    for (const [sid, queue] of entries) {
      if (queue.length > 0) {
        store.applyLiveDeltaBatch(this.backendId, sid, queue);
      }
    }
  }

  private schedulePersistence(): void {
    if (this.persistDelayMs <= 0) {
      this.flushPersistence();
      return;
    }
    if (this.persistTimer !== null) {
      return;
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushPersistence();
    }, this.persistDelayMs);
  }

  private installBrowserListeners(): void {
    if (typeof window === "undefined" || typeof document === "undefined") {
      return;
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        this.reconnectNow();
      } else {
        this.flushPendingDeltas();
        this.flushPersistence();
      }
    };

    const onOnline = () => {
      this.reconnectNow();
      this.flushOutbox();
    };

    const onOffline = () => {
      this.markOffline();
    };

    const onPageHide = () => {
      this.flushPersistence();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("pagehide", onPageHide);

    this.detachListeners = () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pagehide", onPageHide);
    };
  }
}
