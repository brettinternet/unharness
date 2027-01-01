import {
  type Attachment,
  type BusyMode,
  type ClientContext,
  generateUuidV7,
  type QuestionItemAnswer,
  type SendMessageRequest,
} from "@unharness/protocol";
import { hasDurableMessageByKey } from "../state/reducer";
import { useAppStore } from "../state/store";
import { type FetchLike, getBackendAuth, sendSessionMessage, UspApiError } from "./api";
import { restoreComposerAttachments } from "./attachment-helpers";
import { edgeNotices } from "./notices";
import { type AppRoute, navigateAppRoute } from "./router";
import {
  deletePersistedOutboxItem,
  loadPersistedOutbox,
  type PersistedOutboxRecord,
  savePersistedDraft,
  savePersistedOutboxItem,
} from "./storage";

export interface OutboxDeliveryOptions {
  fetchFn?: FetchLike;
  onUnauthorized?: () => void;
}

export interface SendMessageParams extends OutboxDeliveryOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  text: string;
  attachments?: Attachment[];
  mode?: BusyMode;
  input?: ClientContext["input"];
  replyTo?: string;
  /** Quick-reply options picked for `replyTo`; `text` is then the optional free-form note. */
  selection?: ReadonlyArray<{ id: string; label: string }>;
  /** A grouped question's answers; `text` is then only what the thread shows. */
  answers?: QuestionItemAnswer[];
}

type DeliveryOutcome = "delivered" | "retry" | "failed" | "unauthorized";

const inFlightFlushes = new Map<string, Promise<void>>();
const pendingReflush = new Set<string>();
const inFlightKeys = new Set<string>();
const inMemoryOutbox = new Map<string, PersistedOutboxRecord>();

function outboxRecordKey(backendId: string, idempotencyKey: string): string {
  return `${backendId}:${idempotencyKey}`;
}

/** Rejected replies already announced, so reconnect flushes do not repeat a dismissed notice. */
const announced = new Set<string>();

const rejectedNoticeId = (idempotencyKey: string) => `rejected:${idempotencyKey}`;

/** Tell the user about a rejected answer whose thread is not on screen, and take them to it. */
function announceRejectedReply(record: PersistedOutboxRecord, reason: string): void {
  const { activeBackendId, backends } = useAppStore.getState();
  const { backendId, sessionId, idempotencyKey } = record;
  const backend = backends[backendId];
  // A session deleted since has nowhere left to take them.
  const session = backend?.sessions[sessionId];
  if (!record.replyTo || !session || announced.has(idempotencyKey)) return;
  if (activeBackendId === backendId && backend.activeSessionId === sessionId) return;
  announced.add(idempotencyKey);
  edgeNotices.push({
    id: rejectedNoticeId(idempotencyKey),
    message: `${session.title || sessionId}: ${reason}`,
    // The only sign of it on this screen, so it stays until acted on.
    durationMs: 2 ** 31 - 1,
    action: {
      label: "View",
      onAction: () => {
        const route: AppRoute = backend.isHome
          ? { kind: "session", sessionId }
          : { kind: "session", backendId, sessionId };
        navigateAppRoute(route, "push");
        const store = useAppStore.getState();
        store.setRoute(route);
        const messages = store.backends[backendId]?.threads[sessionId]?.optimisticMessages;
        if (messages?.some((message) => message.idempotencyKey === idempotencyKey)) {
          store.setPendingOpenTarget({ backendId, sessionId, targetId: idempotencyKey });
        }
      },
    },
  });
}

/** Put a stored rejection on its thread, including one that another tab recorded. */
function showRejectedRecord(record: PersistedOutboxRecord, error: string): void {
  const { backendId, sessionId, idempotencyKey } = record;
  const store = useAppStore.getState();
  store.addOptimisticMessage(backendId, sessionId, {
    ...toOptimisticFields(record),
    status: "failed",
    error,
  });
  store.updateOptimisticMessage(backendId, sessionId, idempotencyKey, { status: "failed", error });
  announceRejectedReply(record, error);
}

function toOptimisticFields(record: PersistedOutboxRecord) {
  const { backendId: _, error: __, ...fields } = record;
  return { ...fields, attachmentNames: record.attachments?.map((a) => a.name) };
}

/** Forget a failed message once the user has retried, edited, or discarded it. */
function forgetFailedMessage(idempotencyKey: string): void {
  announced.delete(idempotencyKey);
  edgeNotices.dismiss(rejectedNoticeId(idempotencyKey));
}

export function clearInMemoryOutbox(): void {
  inMemoryOutbox.clear();
}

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

function isRestorableAttachmentError(err: UspApiError): boolean {
  return (
    err.status === 413 ||
    err.code === "payload_too_large" ||
    err.status === 415 ||
    err.code === "unsupported_media_type"
  );
}

function isPermanentClientError(err: UspApiError): boolean {
  return err.status >= 400 && err.status < 500 && err.status !== 408 && err.status !== 429;
}

async function deliverOutboxRecord(
  record: PersistedOutboxRecord,
  origin: string,
  options: OutboxDeliveryOptions = {},
): Promise<DeliveryOutcome> {
  const key = outboxRecordKey(record.backendId, record.idempotencyKey);
  if (inFlightKeys.has(key)) {
    return "delivered";
  }

  const store = useAppStore.getState();
  const thread = store.backends[record.backendId]?.threads[record.sessionId];
  if (thread && hasDurableMessageByKey(thread.events, record.idempotencyKey)) {
    inMemoryOutbox.delete(key);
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
    };
    // A selection reply shows the labels but sends only what the user typed.
    const text = record.answers ? "" : record.optionIds ? (record.answerNote ?? "") : record.text;
    if (text.length > 0) {
      request.text = text;
    }
    if (record.attachments && record.attachments.length > 0) {
      request.attachments = record.attachments;
    }
    if (record.replyTo !== undefined) {
      request.reply_to = record.replyTo;
      if (record.optionIds !== undefined) {
        request.option_ids = record.optionIds;
      }
      request.answers = record.answers;
    } else if (record.mode !== undefined) {
      request.mode = record.mode;
    }
    if (record.clientContext !== undefined) {
      request.client_context = record.clientContext;
    }

    const backendState = useAppStore.getState().backends[record.backendId];
    const auth = backendState ? getBackendAuth(backendState) : { mode: "cookie" as const };
    const res = await sendSessionMessage(origin, record.sessionId, request, options.fetchFn, auth);

    inMemoryOutbox.delete(key);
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
      if (isRestorableAttachmentError(err)) {
        inMemoryOutbox.delete(key);
        await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
        const latest = useAppStore.getState();
        latest.removeOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey);
        const currentDraft =
          latest.backends[record.backendId]?.composerDrafts[record.sessionId] ?? "";
        if (record.text.length > 0 && currentDraft.length === 0) {
          latest.setComposerDraft(record.backendId, record.sessionId, record.text);
          void savePersistedDraft(record.backendId, record.sessionId, record.text);
        }
        if (record.attachments && record.attachments.length > 0) {
          latest.addComposerAttachments(
            record.backendId,
            record.sessionId,
            restoreComposerAttachments(record.attachments),
          );
        }
        const fallbackMessage =
          err.status === 415 || err.code === "unsupported_media_type"
            ? "Attachment type is not accepted by this backend"
            : "Attachments exceed the server payload limit";
        latest.setComposerError(record.backendId, record.sessionId, err.message || fallbackMessage);
        announceRejectedReply(record, err.message || fallbackMessage);
        return "failed";
      }
      if (isPermanentClientError(err)) {
        inMemoryOutbox.delete(key);
        const sessions = useAppStore.getState().backends[record.backendId]?.sessions;
        if (err.status === 404 && !sessions?.[record.sessionId]) {
          await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
        } else {
          await savePersistedOutboxItem({ ...record, error: err.message });
        }
        useAppStore
          .getState()
          .updateOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey, {
            status: "failed",
            error: err.message,
          });
        announceRejectedReply(record, err.message);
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
  const attachments =
    params.attachments && params.attachments.length > 0 ? params.attachments : undefined;
  const attachmentNames = attachments ? attachments.map((a) => a.name) : undefined;

  const picked = params.selection;
  const optionIds = picked?.map((option) => option.id);
  const answerNote = picked && params.text;
  const text = picked
    ? [picked.map((option) => option.label).join(", "), params.text].filter(Boolean).join("\n")
    : params.text;

  const record: PersistedOutboxRecord = {
    backendId: params.backendId,
    sessionId: params.sessionId,
    idempotencyKey,
    text,
    attachments,
    mode: params.replyTo !== undefined ? undefined : params.mode,
    replyTo: params.replyTo,
    optionIds,
    answerNote,
    answers: params.answers,
    createdAt,
    clientContext,
  };

  inMemoryOutbox.set(outboxRecordKey(params.backendId, idempotencyKey), record);

  // Same-frame optimistic bubble before any async I/O.
  useAppStore.getState().addOptimisticMessage(params.backendId, params.sessionId, {
    idempotencyKey,
    sessionId: params.sessionId,
    text,
    attachmentNames,
    attachments,
    mode: record.mode,
    replyTo: params.replyTo,
    optionIds,
    answerNote,
    answers: params.answers,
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

export interface RetryOptimisticMessageParams extends OutboxDeliveryOptions {
  backendId: string;
  origin: string;
  sessionId: string;
  idempotencyKey: string;
}

/**
 * Retry a failed optimistic message, reusing its exact `idempotency_key` and payload
 * (including attachments, mode, and question reply metadata).
 */
export async function retryFailedOptimisticMessage(
  params: RetryOptimisticMessageParams,
): Promise<void> {
  const store = useAppStore.getState();
  const thread = store.backends[params.backendId]?.threads[params.sessionId];
  const item = thread?.optimisticMessages.find(
    (m) => m.idempotencyKey === params.idempotencyKey && m.status === "failed",
  );
  if (!item) return;

  const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
  const record: PersistedOutboxRecord = {
    backendId: params.backendId,
    sessionId: params.sessionId,
    idempotencyKey: item.idempotencyKey,
    text: item.text,
    attachments: item.attachments && item.attachments.length > 0 ? item.attachments : undefined,
    mode: item.replyTo !== undefined ? undefined : item.mode,
    replyTo: item.replyTo,
    optionIds: item.optionIds,
    answerNote: item.answerNote,
    answers: item.answers,
    createdAt: item.createdAt,
    clientContext: item.clientContext,
  };

  inMemoryOutbox.set(outboxRecordKey(params.backendId, item.idempotencyKey), record);
  forgetFailedMessage(item.idempotencyKey);
  store.updateOptimisticMessage(params.backendId, params.sessionId, item.idempotencyKey, {
    status: isOffline ? "waiting" : "sending",
    error: undefined,
  });

  await savePersistedOutboxItem(record);
  if (isOffline) {
    return;
  }
  await deliverOutboxRecord(record, params.origin, {
    fetchFn: params.fetchFn,
    onUnauthorized: params.onUnauthorized,
  });
}

/** Drop a failed optimistic message for good. */
export function discardFailedOptimisticMessage(
  backendId: string,
  sessionId: string,
  idempotencyKey: string,
): void {
  inMemoryOutbox.delete(outboxRecordKey(backendId, idempotencyKey));
  forgetFailedMessage(idempotencyKey);
  void deletePersistedOutboxItem(backendId, idempotencyKey);
  useAppStore.getState().removeOptimisticMessage(backendId, sessionId, idempotencyKey);
}

/**
 * Remove a failed optimistic message from the thread and restore its text and attachments
 * into the session composer without discarding any text already being typed.
 */
export function editFailedOptimisticMessage(
  backendId: string,
  sessionId: string,
  idempotencyKey: string,
): boolean {
  const store = useAppStore.getState();
  const thread = store.backends[backendId]?.threads[sessionId];
  const item = thread?.optimisticMessages.find((m) => m.idempotencyKey === idempotencyKey);
  if (!item) return false;

  discardFailedOptimisticMessage(backendId, sessionId, idempotencyKey);

  const latest = useAppStore.getState();
  if (item.text.length > 0) {
    const currentDraft = latest.backends[backendId]?.composerDrafts[sessionId] ?? "";
    const nextDraft = currentDraft.trim().length > 0 ? `${currentDraft}\n${item.text}` : item.text;
    latest.setComposerDraft(backendId, sessionId, nextDraft);
    void savePersistedDraft(backendId, sessionId, nextDraft);
  }
  if (item.attachments && item.attachments.length > 0) {
    latest.addComposerAttachments(
      backendId,
      sessionId,
      restoreComposerAttachments(item.attachments),
    );
  }
  return true;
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
          if (rec.error === undefined) {
            byKey.set(rec.idempotencyKey, rec);
          } else {
            // Now, before any await: the user may edit or retry it while others are sending.
            showRejectedRecord(rec, rec.error);
          }
        }

        // Also include any in-memory waiting optimistic messages (e.g. when IndexedDB is unavailable).
        const backend = useAppStore.getState().backends[backendId];
        if (backend) {
          for (const thread of Object.values(backend.threads)) {
            for (const opt of thread.optimisticMessages) {
              if (opt.status === "waiting" && !byKey.has(opt.idempotencyKey)) {
                const memRec = inMemoryOutbox.get(outboxRecordKey(backendId, opt.idempotencyKey));
                byKey.set(
                  opt.idempotencyKey,
                  memRec ?? {
                    backendId,
                    sessionId: thread.sessionId,
                    idempotencyKey: opt.idempotencyKey,
                    text: opt.text,
                    attachments: opt.attachments,
                    mode: opt.mode,
                    replyTo: opt.replyTo,
                    optionIds: opt.optionIds,
                    answerNote: opt.answerNote,
                    answers: opt.answers,
                    clientContext: opt.clientContext,
                    createdAt: opt.createdAt,
                  },
                );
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
            inMemoryOutbox.delete(outboxRecordKey(backendId, rec.idempotencyKey));
            await deletePersistedOutboxItem(backendId, rec.idempotencyKey);
            useAppStore
              .getState()
              .removeOptimisticMessage(backendId, rec.sessionId, rec.idempotencyKey);
            continue;
          }

          // Ensure optimistic bubble is visible while flushing (e.g. cold-start recovery).
          useAppStore.getState().addOptimisticMessage(backendId, rec.sessionId, {
            ...toOptimisticFields(rec),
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
