import type { BusyMode, ClientContext, SendMessageRequest } from "@unharness/protocol";
import { hasDurableMessageByKey } from "../state/reducer";
import { useAppStore } from "../state/store";
import { type FetchLike, sendSessionMessage, UspApiError } from "./api";
import {
  deletePersistedOutboxItem,
  loadPersistedOutbox,
  type PersistedOutboxRecord,
  savePersistedOutboxItem,
} from "./storage";
import { generateUuidV7 } from "./uuidv7";

export interface OutboxDeliveryOptions {
  fetchFn?: FetchLike;
  onUnauthorized?: () => void;
}

export interface SendMessageParams extends OutboxDeliveryOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  text: string;
  mode?: BusyMode;
  input?: ClientContext["input"];
}

type DeliveryOutcome = "delivered" | "retry" | "failed" | "unauthorized";

const inFlightFlushes = new Map<string, Promise<void>>();
const pendingReflush = new Set<string>();
const inFlightKeys = new Set<string>();

export function buildClientContext(input: ClientContext["input"] = "text"): ClientContext {
  const ctx: ClientContext = {
    input,
  };

  if (typeof window !== "undefined") {
    const coarse =
      typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
    ctx.device = coarse || window.innerWidth <= 768 ? "mobile" : "desktop";
  }

  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz && tz.length > 0) {
      ctx.timezone = tz;
    }
  } catch {
    // Ignore Intl errors in restricted runtimes.
  }

  return ctx;
}

function isPermanentClientError(err: UspApiError): boolean {
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

async function deliverOutboxRecord(
  record: PersistedOutboxRecord,
  origin: string,
  options: OutboxDeliveryOptions = {},
): Promise<DeliveryOutcome> {
  const key = `${record.backendId}:${record.idempotencyKey}`;
  if (inFlightKeys.has(key)) {
    return "delivered";
  }

  const store = useAppStore.getState();
  const thread = store.backends[record.backendId]?.threads[record.sessionId];
  if (thread && hasDurableMessageByKey(thread.events, record.idempotencyKey)) {
    await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
    useAppStore
      .getState()
      .removeOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey);
    return "delivered";
  }

  inFlightKeys.add(key);
  try {
    const request: SendMessageRequest = {
      idempotency_key: record.idempotencyKey,
      text: record.text,
    };
    if (record.mode !== undefined) {
      request.mode = record.mode;
    }
    if (record.clientContext !== undefined) {
      request.client_context = record.clientContext;
    }

    const res = await sendSessionMessage(origin, record.sessionId, request, options.fetchFn);

    await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
    useAppStore
      .getState()
      .updateOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey, {
        status: "sent",
        messageId: res.message_id,
        disposition: res.disposition,
        error: undefined,
      });
    return "delivered";
  } catch (err) {
    if (err instanceof UspApiError) {
      if (err.status === 401) {
        options.onUnauthorized?.();
        return "unauthorized";
      }
      if (isPermanentClientError(err)) {
        await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
        useAppStore
          .getState()
          .updateOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey, {
            status: "failed",
            error: err.message,
          });
        return "failed";
      }
    }

    useAppStore
      .getState()
      .updateOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey, {
        status: "waiting",
      });
    return "retry";
  } finally {
    inFlightKeys.delete(key);
  }
}

/**
 * Render a same-frame optimistic message, persist it to the IndexedDB outbox with a UUIDv7
 * `idempotency_key`, and deliver immediately if online (or leave marked `waiting` if offline).
 */
export function sendOrQueueMessage(params: SendMessageParams): {
  idempotencyKey: string;
  promise: Promise<void>;
} {
  const idempotencyKey = generateUuidV7();
  const createdAt = new Date().toISOString();
  const clientContext = buildClientContext(params.input ?? "text");
  const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;

  const record: PersistedOutboxRecord = {
    backendId: params.backendId,
    sessionId: params.sessionId,
    idempotencyKey,
    text: params.text,
    mode: params.mode,
    createdAt,
    clientContext,
  };

  // Same-frame optimistic bubble before any async I/O.
  useAppStore.getState().addOptimisticMessage(params.backendId, params.sessionId, {
    idempotencyKey,
    sessionId: params.sessionId,
    text: params.text,
    mode: params.mode,
    clientContext,
    createdAt,
    status: isOffline ? "waiting" : "sending",
  });

  const promise = (async () => {
    await savePersistedOutboxItem(record);
    if (isOffline) {
      return;
    }
    await deliverOutboxRecord(record, params.origin, {
      fetchFn: params.fetchFn,
      onUnauthorized: params.onUnauthorized,
    });
  })();

  return { idempotencyKey, promise };
}

/**
 * Flush all queued outbox messages for a backend in chronological `idempotency_key` order,
 * skipping any already reconciled into durable thread events.
 */
export function flushOutboxForBackend(
  backendId: string,
  origin: string,
  options: OutboxDeliveryOptions = {},
): Promise<void> {
  const existing = inFlightFlushes.get(backendId);
  if (existing) {
    pendingReflush.add(backendId);
    return existing;
  }

  const run = (async () => {
    try {
      do {
        pendingReflush.delete(backendId);

        const persisted = await loadPersistedOutbox(backendId);
        const byKey = new Map<string, PersistedOutboxRecord>();
        for (const rec of persisted) {
          byKey.set(rec.idempotencyKey, rec);
        }

        // Also include any in-memory waiting optimistic messages (e.g. when IndexedDB is unavailable).
        const backend = useAppStore.getState().backends[backendId];
        if (backend) {
          for (const thread of Object.values(backend.threads)) {
            for (const opt of thread.optimisticMessages) {
              if (opt.status === "waiting" && !byKey.has(opt.idempotencyKey)) {
                byKey.set(opt.idempotencyKey, {
                  backendId,
                  sessionId: thread.sessionId,
                  idempotencyKey: opt.idempotencyKey,
                  text: opt.text,
                  mode: opt.mode,
                  clientContext: opt.clientContext,
                  createdAt: opt.createdAt,
                });
              }
            }
          }
        }

        const ordered = Array.from(byKey.values()).sort((a, b) =>
          a.idempotencyKey.localeCompare(b.idempotencyKey),
        );

        for (const rec of ordered) {
          const latestBackend = useAppStore.getState().backends[backendId];
          if (!latestBackend) return;

          const thread = latestBackend.threads[rec.sessionId];
          if (thread && hasDurableMessageByKey(thread.events, rec.idempotencyKey)) {
            await deletePersistedOutboxItem(backendId, rec.idempotencyKey);
            useAppStore
              .getState()
              .removeOptimisticMessage(backendId, rec.sessionId, rec.idempotencyKey);
            continue;
          }

          // Ensure optimistic bubble is visible while flushing (e.g. cold-start recovery).
          useAppStore.getState().addOptimisticMessage(backendId, rec.sessionId, {
            idempotencyKey: rec.idempotencyKey,
            sessionId: rec.sessionId,
            text: rec.text,
            mode: rec.mode,
            createdAt: rec.createdAt,
            status: "sending",
          });
          useAppStore
            .getState()
            .updateOptimisticMessage(backendId, rec.sessionId, rec.idempotencyKey, {
              status: "sending",
            });

          const outcome = await deliverOutboxRecord(rec, origin, options);
          if (outcome === "retry" || outcome === "unauthorized") {
            return;
          }
        }
      } while (pendingReflush.has(backendId));
    } finally {
      inFlightFlushes.delete(backendId);
      pendingReflush.delete(backendId);
    }
  })();

  inFlightFlushes.set(backendId, run);
  return run;
}
