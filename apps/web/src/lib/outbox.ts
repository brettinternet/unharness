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

type DeliveryOutcome = "delivered" | "retry" | "failed" | "unauthorized" | "busy";

// IndexedDB is the one record of what is queued. Tabs announce each change and re-read it.

const inFlightFlushes = new Map<string, Promise<void>>();
const pendingReflush = new Set<string>();
const inFlightKeys = new Set<string>();
/** Records IndexedDB has not (or could not) take. */
const inMemoryOutbox = new Map<string, PersistedOutboxRecord>();
const retries = new Map<string, { delay: number; timer?: ReturnType<typeof setTimeout> }>();
const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;

interface OutboxChange {
  backendId: string;
  sessionId: string;
  idempotencyKey: string;
  delivered?: boolean;
}

const changes =
  typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("unharness-outbox");

function outboxRecordKey(backendId: string, idempotencyKey: string): string {
  return `${backendId}:${idempotencyKey}`;
}

// Web Locks need a secure context; without them only this tab's own sends are excluded.
const locks = typeof navigator === "undefined" ? undefined : navigator.locks;
const lockName = (key: string) => `unharness-outbox:${key}`;

/** Run `send` unless the record is already being sent: `busy` when another tab is doing it. */
async function withRecordLock(
  key: string,
  send: () => Promise<DeliveryOutcome>,
): Promise<DeliveryOutcome> {
  if (inFlightKeys.has(key)) return "delivered";
  inFlightKeys.add(key);
  try {
    if (!locks) return await send();
    return await locks.request(lockName(key), { ifAvailable: true }, (lock) =>
      lock ? send() : "busy",
    );
  } finally {
    inFlightKeys.delete(key);
  }
}

/** Only asks: taking the lock, even briefly, could turn away the tab about to send. */
async function isLocked(key: string): Promise<boolean> {
  const state = await locks?.query();
  return state?.held?.some((lock) => lock.name === lockName(key)) ?? false;
}

async function readRecords(backendId: string): Promise<PersistedOutboxRecord[]> {
  const byKey = new Map<string, PersistedOutboxRecord>();
  for (const record of await loadPersistedOutbox(backendId)) {
    byKey.set(record.idempotencyKey, record);
  }
  for (const record of inMemoryOutbox.values()) {
    if (record.backendId === backendId) byKey.set(record.idempotencyKey, record);
  }
  return [...byKey.values()].sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));
}

async function readRecord(backendId: string, idempotencyKey: string) {
  const records = await readRecords(backendId);
  return records.find((record) => record.idempotencyKey === idempotencyKey);
}

function tellOtherTabs(record: PersistedOutboxRecord, delivered?: boolean): void {
  const { backendId, sessionId, idempotencyKey } = record;
  changes?.postMessage({ backendId, sessionId, idempotencyKey, delivered });
}

async function putRecord(record: PersistedOutboxRecord): Promise<void> {
  const key = outboxRecordKey(record.backendId, record.idempotencyKey);
  inMemoryOutbox.set(key, record);
  if ((await savePersistedOutboxItem(record)) && inMemoryOutbox.get(key) === record) {
    inMemoryOutbox.delete(key);
  }
  tellOtherTabs(record);
}

async function removeRecord(record: PersistedOutboxRecord, delivered?: boolean): Promise<void> {
  inMemoryOutbox.delete(outboxRecordKey(record.backendId, record.idempotencyKey));
  await deletePersistedOutboxItem(record.backendId, record.idempotencyKey);
  tellOtherTabs(record, delivered);
}

/** Rejected replies already announced, so reconnect flushes do not repeat a dismissed notice. */
const announced = new Map<string, { backendId: string; sessionId: string }>();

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
  announced.set(idempotencyKey, { backendId, sessionId });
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

function toOptimisticFields(record: PersistedOutboxRecord) {
  const { backendId: _, error: __, firstSend: ___, ...fields } = record;
  return { ...fields, attachmentNames: record.attachments?.map((a) => a.name) };
}

function rowStatus(backendId: string, sessionId: string, idempotencyKey: string) {
  return useAppStore
    .getState()
    .backends[backendId]?.threads[sessionId]?.optimisticMessages.find(
      (message) => message.idempotencyKey === idempotencyKey,
    )?.status;
}

/** Make the thread agree with a stored record, which this or another tab may have written. */
async function showRecord(seen: PersistedOutboxRecord): Promise<void> {
  const { backendId, sessionId, idempotencyKey } = seen;
  const key = outboxRecordKey(backendId, idempotencyKey);
  let record: PersistedOutboxRecord | undefined = seen;
  let elsewhere = false;
  if (seen.firstSend && seen.error === undefined) {
    elsewhere = await isLocked(key);
    // Released: the sender has finished, so what was read before may be stale.
    if (!elsewhere) record = await readRecord(backendId, idempotencyKey);
  }
  // This tab's own send paints itself.
  if (!record || inFlightKeys.has(key)) return;
  const { error } = record;
  const status = error !== undefined ? "failed" : elsewhere ? "elsewhere" : "waiting";
  const store = useAppStore.getState();
  store.addOptimisticMessage(backendId, sessionId, {
    ...toOptimisticFields(record),
    status,
    error,
  });
  store.updateOptimisticMessage(backendId, sessionId, idempotencyKey, { status, error });
  if (error === undefined) {
    forgetNotice(idempotencyKey);
  } else {
    announceRejectedReply(record, error);
  }
}

function dropMessage(backendId: string, sessionId: string, idempotencyKey: string): void {
  forgetNotice(idempotencyKey);
  useAppStore.getState().removeOptimisticMessage(backendId, sessionId, idempotencyKey);
}

function forgetNotice(idempotencyKey: string): void {
  announced.delete(idempotencyKey);
  edgeNotices.dismiss(rejectedNoticeId(idempotencyKey));
}

async function applyChange(change: OutboxChange): Promise<void> {
  const { backendId, sessionId, idempotencyKey, delivered } = change;
  const record = await readRecord(backendId, idempotencyKey);
  if (record) {
    await showRecord(record);
    const origin = useAppStore.getState().backends[backendId]?.origin;
    // The tab that queued it may be closed before it gets through.
    if (record.error === undefined && origin) scheduleRetry(backendId, origin);
  } else if (delivered) {
    forgetNotice(idempotencyKey);
    // A hidden row stays hidden until the thread has the message itself.
    if (rowStatus(backendId, sessionId, idempotencyKey) !== "elsewhere") {
      useAppStore.getState().updateOptimisticMessage(backendId, sessionId, idempotencyKey, {
        status: "sent",
        error: undefined,
      });
    }
  } else {
    dropMessage(backendId, sessionId, idempotencyKey);
  }
}

if (changes) {
  // In order, so a slow read cannot paint over a later change.
  let applying = Promise.resolve();
  changes.onmessage = ({ data }: MessageEvent<OutboxChange>) => {
    applying = applying.then(() => applyChange(data)).catch(reportError);
  };
}

/** One pending retry per backend, backing off; nothing runs while nothing is waiting. */
function scheduleRetry(backendId: string, origin: string, options?: OutboxDeliveryOptions): void {
  // Offline, the `online` event flushes.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  const previous = retries.get(backendId);
  if (previous?.timer !== undefined) return;
  const delay = previous ? Math.min(previous.delay * 2, RETRY_MAX_MS) : RETRY_FIRST_MS;
  const timer = setTimeout(() => {
    retries.set(backendId, { delay });
    void flushOutboxForBackend(backendId, origin, options);
  }, delay);
  retries.set(backendId, { delay, timer });
}

function clearRetry(backendId: string): void {
  clearTimeout(retries.get(backendId)?.timer);
  retries.delete(backendId);
}

/** Records of a session the backend no longer has can never be sent or looked at. */
async function dropDeletedSessions(backendId: string, fetchFn?: FetchLike): Promise<void> {
  const backend = useAppStore.getState().backends[backendId];
  if (!backend?.sessionsLoaded) return;
  const orphans = (await readRecords(backendId)).filter(
    (record) => !backend.sessions[record.sessionId],
  );
  for (const sessionId of new Set(orphans.map((record) => record.sessionId))) {
    try {
      // The list may just not have caught up, so ask before deleting anything.
      const { fetchSessionHistory } = await import("./session-actions");
      const auth = getBackendAuth(backend);
      await fetchSessionHistory(backend.origin, sessionId, { limit: 1 }, fetchFn, auth);
    } catch (err) {
      // Only the backend's own answer: a proxy's 404 page must not delete what was typed.
      if (!(err instanceof UspApiError && err.status === 404 && err.code === "not_found")) continue;
      for (const record of orphans.filter((orphan) => orphan.sessionId === sessionId)) {
        await removeRecord(record);
        dropMessage(backendId, sessionId, record.idempotencyKey);
      }
    }
  }
}

/** Catch up after a backend or some of its sessions went away. */
async function syncBackend(backendId: string): Promise<void> {
  const backend = useAppStore.getState().backends[backendId];
  for (const [key, owner] of announced) {
    if (owner.backendId === backendId && !backend?.sessions[owner.sessionId]) forgetNotice(key);
  }
  if (!backend) {
    clearRetry(backendId);
    return;
  }
  await dropDeletedSessions(backendId);
  for (const record of await readRecords(backendId)) {
    await showRecord(record);
  }
}

useAppStore.subscribe(({ backends }, { backends: previous }) => {
  if (backends === previous) return;
  for (const [backendId, before] of Object.entries(previous)) {
    const next = backends[backendId];
    if (next?.sessions === before.sessions && next.sessionsLoaded === before.sessionsLoaded) {
      continue;
    }
    if (
      !next ||
      (next.sessionsLoaded &&
        (!before.sessionsLoaded || Object.keys(before.sessions).some((id) => !next.sessions[id])))
    ) {
      void syncBackend(backendId);
    }
  }
});

// Another tab may have changed the outbox before this module loaded.
for (const backendId of Object.keys(useAppStore.getState().backends)) {
  void syncBackend(backendId);
}

export function clearInMemoryOutbox(): void {
  inMemoryOutbox.clear();
  for (const backendId of [...retries.keys()]) clearRetry(backendId);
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

/** A send that did not get through is waiting, which every tab shows. */
async function endFirstSend({ backendId, idempotencyKey }: PersistedOutboxRecord): Promise<void> {
  const current = await readRecord(backendId, idempotencyKey);
  if (current?.firstSend) await putRecord({ ...current, firstSend: false });
}

/** Send one record. The caller holds its lock. */
async function sendRecord(
  record: PersistedOutboxRecord,
  origin: string,
  options: OutboxDeliveryOptions = {},
): Promise<DeliveryOutcome> {
  const { backendId, sessionId, idempotencyKey } = record;
  const thread = useAppStore.getState().backends[backendId]?.threads[sessionId];
  if (thread && hasDurableMessageByKey(thread.events, idempotencyKey)) {
    await removeRecord(record, true);
    useAppStore.getState().removeOptimisticMessage(backendId, sessionId, idempotencyKey);
    return "delivered";
  }

  try {
    const stored = await readRecord(backendId, idempotencyKey);
    if (!stored) {
      // A hidden row may be a delivered answer still holding its question.
      if (rowStatus(backendId, sessionId, idempotencyKey) !== "elsewhere") {
        dropMessage(backendId, sessionId, idempotencyKey);
      }
      return "delivered";
    }
    if (stored.error !== undefined) {
      useAppStore.getState().updateOptimisticMessage(backendId, sessionId, idempotencyKey, {
        status: "failed",
        error: stored.error,
      });
      announceRejectedReply(stored, stored.error);
      return "failed";
    }
    const store = useAppStore.getState();
    store.addOptimisticMessage(backendId, sessionId, {
      ...toOptimisticFields(stored),
      status: "sending",
    });
    store.updateOptimisticMessage(backendId, sessionId, idempotencyKey, {
      status: "sending",
      error: undefined,
    });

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

    await removeRecord(record, true);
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
        await endFirstSend(record);
        options.onUnauthorized?.();
        return "unauthorized";
      }
      // Another tab may have dealt with it while this send was in flight.
      if (
        isPermanentClientError(err) &&
        !(await readRecord(record.backendId, record.idempotencyKey))
      ) {
        dropMessage(record.backendId, record.sessionId, record.idempotencyKey);
        return "failed";
      }
      if (isRestorableAttachmentError(err)) {
        await removeRecord(record);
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
        await putRecord({ ...record, error: err.message });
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

    await endFirstSend(record);
    useAppStore
      .getState()
      .updateOptimisticMessage(record.backendId, record.sessionId, record.idempotencyKey, {
        status: "waiting",
      });
    scheduleRetry(record.backendId, origin, options);
    return "retry";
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
    firstSend: !isOffline,
  };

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

  const promise = withRecordLock(outboxRecordKey(params.backendId, idempotencyKey), async () => {
    await putRecord(record);
    if (isOffline) return "retry";
    return sendRecord(record, params.origin, {
      fetchFn: params.fetchFn,
      onUnauthorized: params.onUnauthorized,
    });
  }).then(() => {});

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
  const { backendId, sessionId, idempotencyKey } = params;
  await withRecordLock(outboxRecordKey(backendId, idempotencyKey), async () => {
    const failed = await readRecord(backendId, idempotencyKey);
    if (!failed) {
      dropMessage(backendId, sessionId, idempotencyKey);
      return "delivered";
    }
    if (failed.error === undefined) return "delivered";

    const isOffline = typeof navigator !== "undefined" && navigator.onLine === false;
    const { error: _, ...rest } = failed;
    const record = { ...rest, firstSend: !isOffline };
    forgetNotice(idempotencyKey);
    useAppStore.getState().updateOptimisticMessage(backendId, sessionId, idempotencyKey, {
      status: isOffline ? "waiting" : "sending",
      error: undefined,
    });

    await putRecord(record);
    if (isOffline) return "retry";
    return sendRecord(record, params.origin, {
      fetchFn: params.fetchFn,
      onUnauthorized: params.onUnauthorized,
    });
  });
}

/** Drop a failed optimistic message for good. */
export function discardFailedOptimisticMessage(
  backendId: string,
  sessionId: string,
  idempotencyKey: string,
): void {
  dropMessage(backendId, sessionId, idempotencyKey);
  void removeRecord({ backendId, sessionId, idempotencyKey, text: "", createdAt: "" });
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

        await dropDeletedSessions(backendId, options.fetchFn);
        const records = await readRecords(backendId);
        // Rejections first, before any send: the user may act on one while others are sending.
        for (const rec of records) {
          if (rec.error !== undefined) await showRecord(rec);
        }

        for (const rec of records) {
          if (rec.error !== undefined) continue;
          const latestBackend = useAppStore.getState().backends[backendId];
          if (!latestBackend) return;

          const thread = latestBackend.threads[rec.sessionId];
          if (thread && hasDurableMessageByKey(thread.events, rec.idempotencyKey)) {
            await removeRecord(rec, true);
            useAppStore
              .getState()
              .removeOptimisticMessage(backendId, rec.sessionId, rec.idempotencyKey);
            continue;
          }

          // Ensure it is visible while flushing (e.g. cold-start recovery).
          await showRecord(rec);
          const outcome = await withRecordLock(outboxRecordKey(backendId, rec.idempotencyKey), () =>
            sendRecord(rec, origin, options),
          );
          if (outcome === "busy") {
            // Look again soon: that tab may close before its send gets through.
            clearRetry(backendId);
            scheduleRetry(backendId, origin, options);
            return;
          }
          if (outcome === "retry" || outcome === "unauthorized") {
            return;
          }
        }
      } while (pendingReflush.has(backendId));
      clearRetry(backendId);
    } finally {
      inFlightFlushes.delete(backendId);
      pendingReflush.delete(backendId);
    }
  })();

  inFlightFlushes.set(backendId, run);
  return run;
}
