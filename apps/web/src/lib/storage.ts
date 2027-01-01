import type {
  ActiveRun,
  ApprovalRequest,
  Attachment,
  BusyMode,
  Capabilities,
  ClientContext,
  CommandInfo,
  DurableEventEnvelope,
  MessageQueueStatus,
  QuestionItemAnswer,
  QuestionRequest,
  Scope,
  SessionSummary,
} from "@unharness/protocol";

const DB_NAME = "unharness-client";
const DB_VERSION = 6;
const BACKENDS_STORE = "backends";
const BACKEND_CACHE_STORE = "backendCache";
const THREADS_STORE = "threads";
const DRAFTS_STORE = "drafts";
const DRAFT_EDITS_STORE = "draftEdits";
const OUTBOX_STORE = "outbox";
const PUSH_STATE_STORE = "pushState";
const FAILED_VOICE_STORE = "failedVoice";

export interface PersistedPushRecord {
  backendId: string;
  subscriptionId: string | null;
  endpoint: string | null;
  previewsEnabled: boolean;
  /**
   * 32-byte AES-256-GCM key imported on demand by `sw.js` to decrypt sealed previews offline.
   * Stored as raw bytes rather than a structured-cloned `CryptoKey` so iOS WebKit can read it
   * during locked-screen push wakes (WebKit wraps IndexedDB `CryptoKey`s with a
   * `kSecAttrAccessibleWhenUnlocked` Keychain master key).
   */
  previewKeyBytes?: Uint8Array | null;
  /** Legacy structured-cloned CryptoKey field; cleared on write and migrated automatically. */
  previewKey: CryptoKey | null;
  displayName: string;
  updatedAt: string;
}

export interface PersistedBackendRecord {
  backendId: string;
  origin: string;
  isHome: boolean;
  /** Bearer token for secondary cross-origin backends; stored exclusively in IndexedDB, never for home. */
  bearerToken?: string | null;
  displayName: string;
  version?: string | null;
  deviceId: string | null;
  scopes: Scope[];
  capabilities: Capabilities;
  commands: CommandInfo[];
  defaultBusyMode: BusyMode;
  maxAttachmentBytes?: number | null;
  acceptedAttachmentTypes?: string[] | null;
  activeSessionId: string | null;
  pinnedSessionIds?: string[];
  updatedAt: string;
}

export interface PersistedBackendCacheRecord {
  backendId: string;
  sessions: SessionSummary[];
  pendingApprovals: ApprovalRequest[];
  openQuestions: QuestionRequest[];
  updatedAt: string;
}

export interface PersistedThreadRecord {
  backendId: string;
  sessionId: string;
  epoch: string | null;
  lastSeq: number;
  lastEventId: string | null;
  events: DurableEventEnvelope[];
  activeRuns: ActiveRun[];
  messageStatuses: Record<string, MessageQueueStatus>;
  updatedAt: string;
}

export interface PersistedDraftRecord {
  backendId: string;
  sessionId: string;
  text: string;
}

export interface PersistedDraftEditRecord {
  backendId: string;
  artifactId: string;
  text: string;
  updatedAt: string;
}

export interface PersistedFailedVoiceRecord {
  backendId: string;
  sessionId: string;
  blob: Blob;
  mimeType: string;
  durationMs: number;
  errorMessage: string;
  recordedAt: string;
}

interface StoredFailedVoiceRow {
  backendId: string;
  sessionId: string;
  audioBytes: ArrayBuffer;
  mimeType: string;
  durationMs: number;
  errorMessage: string;
  recordedAt: string;
}

export interface PersistedOutboxRecord {
  backendId: string;
  sessionId: string;
  idempotencyKey: string;
  text: string;
  attachments?: Attachment[];
  mode?: BusyMode;
  replyTo?: string;
  optionIds?: string[];
  answers?: QuestionItemAnswer[];
  answerNote?: string;
  createdAt: string;
  clientContext?: ClientContext;
  /** Online and not yet failed: while its sender holds the lock, other tabs do not show it. */
  firstSend?: boolean;
  /** Why the backend rejected it. Such a record is kept, never resent, until the user acts. */
  error?: string;
}

export interface BackendColdStartEntry {
  backend: PersistedBackendRecord;
  cache: PersistedBackendCacheRecord | null;
  activeThread: PersistedThreadRecord | null;
  drafts: Record<string, string>;
  draftEdits: Record<string, string>;
  outbox: PersistedOutboxRecord[];
}

export interface ColdStartSnapshot extends BackendColdStartEntry {
  secondaryBackends: BackendColdStartEntry[];
}

function draftLocalStoragePrefix(backendId: string): string {
  return `unharness:${backendId}:draft:`;
}

function draftLocalStorageKey(backendId: string, sessionId: string): string {
  return `${draftLocalStoragePrefix(backendId)}${sessionId}`;
}

function readLocalStorageDrafts(backendId: string): Record<string, string> {
  const result: Record<string, string> = {};
  try {
    if (typeof localStorage === "undefined") return result;
    const prefix = draftLocalStoragePrefix(backendId);
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(prefix)) {
        const value = localStorage.getItem(key);
        if (value !== null && value.length > 0) {
          result[key.slice(prefix.length)] = value;
        }
      }
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return result;
}

function writeLocalStorageDraft(backendId: string, sessionId: string, text: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    const key = draftLocalStorageKey(backendId, sessionId);
    if (text.length === 0) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, text);
    }
  } catch {
    // Ignore quota or private-mode errors.
  }
}

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;
let preloadedColdStart: { origin: string; promise: Promise<ColdStartSnapshot | null> } | null =
  null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) {
    return Promise.resolve(null);
  }
  if (cachedDbPromise !== null) {
    return cachedDbPromise;
  }

  cachedDbPromise = new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BACKENDS_STORE)) {
        db.createObjectStore(BACKENDS_STORE, { keyPath: "backendId" });
      }
      if (!db.objectStoreNames.contains(BACKEND_CACHE_STORE)) {
        db.createObjectStore(BACKEND_CACHE_STORE, { keyPath: "backendId" });
      }
      if (!db.objectStoreNames.contains(THREADS_STORE)) {
        const store = db.createObjectStore(THREADS_STORE, {
          keyPath: ["backendId", "sessionId"],
        });
        store.createIndex("by_backend", "backendId", { unique: false });
      }
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const store = db.createObjectStore(DRAFTS_STORE, {
          keyPath: ["backendId", "sessionId"],
        });
        store.createIndex("by_backend", "backendId", { unique: false });
      }
      if (!db.objectStoreNames.contains(DRAFT_EDITS_STORE)) {
        const store = db.createObjectStore(DRAFT_EDITS_STORE, {
          keyPath: ["backendId", "artifactId"],
        });
        store.createIndex("by_backend", "backendId", { unique: false });
      }
      if (!db.objectStoreNames.contains(OUTBOX_STORE)) {
        const store = db.createObjectStore(OUTBOX_STORE, {
          keyPath: ["backendId", "idempotencyKey"],
        });
        store.createIndex("by_backend", "backendId", { unique: false });
        store.createIndex("by_session", ["backendId", "sessionId"], { unique: false });
      }
      if (!db.objectStoreNames.contains(PUSH_STATE_STORE)) {
        db.createObjectStore(PUSH_STATE_STORE, { keyPath: "backendId" });
      }
      if (!db.objectStoreNames.contains(FAILED_VOICE_STORE)) {
        const store = db.createObjectStore(FAILED_VOICE_STORE, {
          keyPath: ["backendId", "sessionId"],
        });
        store.createIndex("by_backend", "backendId", { unique: false });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      db.onclose = () => {
        cachedDbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      cachedDbPromise = null;
      resolve(null);
    };
    request.onblocked = () => {
      cachedDbPromise = null;
      resolve(null);
    };
  });

  return cachedDbPromise;
}

function runReadTx<T>(
  db: IDBDatabase,
  stores: string[],
  fn: (tx: IDBTransaction) => IDBRequest<T>,
): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readonly");
    let result: T | undefined;
    const req = fn(tx);
    req.onsuccess = () => {
      result = req.result;
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function runWriteTx(
  db: IDBDatabase,
  stores: string[],
  fn: (tx: IDBTransaction) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, "readwrite");
    fn(tx);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

/**
 * Load the home backend, its session/attention cache, active thread, and composer drafts
 * in a single IndexedDB readonly transaction for minimal cold-start latency.
 */
export async function loadColdStartSnapshot(origin: string): Promise<ColdStartSnapshot | null> {
  const db = await openDb();
  if (!db) return null;

  try {
    return await new Promise<ColdStartSnapshot | null>((resolve, reject) => {
      const tx = db.transaction(
        [
          BACKENDS_STORE,
          BACKEND_CACHE_STORE,
          THREADS_STORE,
          DRAFTS_STORE,
          DRAFT_EDITS_STORE,
          OUTBOX_STORE,
        ],
        "readonly",
      );

      let homeEntry: BackendColdStartEntry | null = null;
      const secondaryEntries: BackendColdStartEntry[] = [];

      const loadEntry = (record: PersistedBackendRecord): BackendColdStartEntry => {
        const entry: BackendColdStartEntry = {
          backend: record,
          cache: null,
          activeThread: null,
          drafts: {},
          draftEdits: {},
          outbox: [],
        };

        const cacheReq = tx.objectStore(BACKEND_CACHE_STORE).get(record.backendId) as IDBRequest<
          PersistedBackendCacheRecord | undefined
        >;
        cacheReq.onsuccess = () => {
          entry.cache = cacheReq.result ?? null;
        };

        if (record.activeSessionId) {
          const threadReq = tx
            .objectStore(THREADS_STORE)
            .get([record.backendId, record.activeSessionId]) as IDBRequest<
            PersistedThreadRecord | undefined
          >;
          threadReq.onsuccess = () => {
            entry.activeThread = threadReq.result ?? null;
          };
        }

        const draftsReq = tx
          .objectStore(DRAFTS_STORE)
          .index("by_backend")
          .getAll(record.backendId) as IDBRequest<PersistedDraftRecord[]>;
        draftsReq.onsuccess = () => {
          for (const row of draftsReq.result ?? []) {
            entry.drafts[row.sessionId] = row.text;
          }
        };

        const draftEditsReq = tx
          .objectStore(DRAFT_EDITS_STORE)
          .index("by_backend")
          .getAll(record.backendId) as IDBRequest<PersistedDraftEditRecord[]>;
        draftEditsReq.onsuccess = () => {
          for (const row of draftEditsReq.result ?? []) {
            entry.draftEdits[row.artifactId] = row.text;
          }
        };

        const outboxReq = tx
          .objectStore(OUTBOX_STORE)
          .index("by_backend")
          .getAll(record.backendId) as IDBRequest<PersistedOutboxRecord[]>;
        outboxReq.onsuccess = () => {
          entry.outbox = (outboxReq.result ?? []).sort((a, b) =>
            a.idempotencyKey.localeCompare(b.idempotencyKey),
          );
        };

        return entry;
      };

      const backendsReq = tx.objectStore(BACKENDS_STORE).getAll() as IDBRequest<
        PersistedBackendRecord[]
      >;

      backendsReq.onsuccess = () => {
        const all = backendsReq.result ?? [];
        const match = all.find((b) => b.isHome && b.origin === origin);
        if (!match) {
          return;
        }
        homeEntry = loadEntry(match);
        for (const secondary of all) {
          if (!secondary.isHome) {
            secondaryEntries.push(loadEntry(secondary));
          }
        }
      };

      tx.oncomplete = () => {
        if (!homeEntry) {
          resolve(null);
          return;
        }
        const finalize = (entry: BackendColdStartEntry): BackendColdStartEntry => ({
          ...entry,
          drafts: { ...entry.drafts, ...readLocalStorageDrafts(entry.backend.backendId) },
        });
        const finalizedHome = finalize(homeEntry);
        resolve({
          ...finalizedHome,
          secondaryBackends: secondaryEntries.map(finalize),
        });
      };
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB cold-start read failed"));
      tx.onabort = () => reject(tx.error ?? new Error("IndexedDB cold-start read aborted"));
    });
  } catch {
    return null;
  }
}

/** Kick off cold-start IndexedDB hydration at module load before React mounts. */
export function preloadColdStartSnapshot(origin: string): void {
  if (!hasIndexedDb()) return;
  preloadedColdStart = {
    origin,
    promise: loadColdStartSnapshot(origin),
  };
}

/** Consume the preloaded cold-start promise if available, otherwise read now. */
export function consumeColdStartSnapshot(origin: string): Promise<ColdStartSnapshot | null> {
  if (preloadedColdStart && preloadedColdStart.origin === origin) {
    const promise = preloadedColdStart.promise;
    preloadedColdStart = null;
    return promise;
  }
  return loadColdStartSnapshot(origin);
}

export async function loadPersistedBackends(): Promise<PersistedBackendRecord[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const rows = await runReadTx<PersistedBackendRecord[]>(db, [BACKENDS_STORE], (tx) =>
      tx.objectStore(BACKENDS_STORE).getAll(),
    );
    return rows ?? [];
  } catch {
    return [];
  }
}

export async function loadPersistedDrafts(backendId: string): Promise<Record<string, string>> {
  const localDrafts = readLocalStorageDrafts(backendId);
  const db = await openDb();
  if (!db) return localDrafts;
  try {
    const rows = await runReadTx<PersistedDraftRecord[]>(db, [DRAFTS_STORE], (tx) =>
      tx.objectStore(DRAFTS_STORE).index("by_backend").getAll(backendId),
    );
    const drafts: Record<string, string> = {};
    for (const row of rows ?? []) {
      drafts[row.sessionId] = row.text;
    }
    return { ...drafts, ...localDrafts };
  } catch {
    return localDrafts;
  }
}

export async function loadPersistedOutbox(backendId: string): Promise<PersistedOutboxRecord[]> {
  const db = await openDb();
  if (!db) return [];
  try {
    const rows = await runReadTx<PersistedOutboxRecord[]>(db, [OUTBOX_STORE], (tx) =>
      tx.objectStore(OUTBOX_STORE).index("by_backend").getAll(backendId),
    );
    return (rows ?? []).sort((a, b) => a.idempotencyKey.localeCompare(b.idempotencyKey));
  } catch {
    return [];
  }
}

/** False when the record could not be stored. */
export async function savePersistedOutboxItem(record: PersistedOutboxRecord): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;
  try {
    await runWriteTx(db, [OUTBOX_STORE], (tx) => {
      tx.objectStore(OUTBOX_STORE).put(record);
    });
    return true;
  } catch {
    return false;
  }
}

export async function deletePersistedOutboxItem(
  backendId: string,
  idempotencyKey: string,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [OUTBOX_STORE], (tx) => {
      tx.objectStore(OUTBOX_STORE).delete([backendId, idempotencyKey]);
    });
  } catch {
    // Non-fatal.
  }
}

export async function loadPersistedThread(
  backendId: string,
  sessionId: string,
): Promise<PersistedThreadRecord | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const row = await runReadTx<PersistedThreadRecord | undefined>(db, [THREADS_STORE], (tx) =>
      tx.objectStore(THREADS_STORE).get([backendId, sessionId]),
    );
    return row ?? null;
  } catch {
    return null;
  }
}

export async function savePersistedBackend(record: PersistedBackendRecord): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [BACKENDS_STORE], (tx) => {
      tx.objectStore(BACKENDS_STORE).put(record);
    });
  } catch {
    // Non-fatal in private browsing or restricted storage contexts.
  }
}

export async function savePersistedBackendCache(
  record: PersistedBackendCacheRecord,
): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [BACKEND_CACHE_STORE], (tx) => {
      tx.objectStore(BACKEND_CACHE_STORE).put(record);
    });
  } catch {
    // Non-fatal.
  }
}

export async function savePersistedThread(record: PersistedThreadRecord): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [THREADS_STORE], (tx) => {
      tx.objectStore(THREADS_STORE).put(record);
    });
  } catch {
    // Non-fatal.
  }
}

export async function savePersistedDraft(
  backendId: string,
  sessionId: string,
  text: string,
): Promise<void> {
  // Mirror synchronously to localStorage so unsent text survives instant reloads or OS termination.
  writeLocalStorageDraft(backendId, sessionId, text);
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [DRAFTS_STORE], (tx) => {
      const store = tx.objectStore(DRAFTS_STORE);
      if (text.length === 0) {
        store.delete([backendId, sessionId]);
      } else {
        store.put({ backendId, sessionId, text } satisfies PersistedDraftRecord);
      }
    });
  } catch {
    // Non-fatal.
  }
}

function deleteByBackendIndex(store: IDBObjectStore, backendId: string): void {
  const index = store.index("by_backend");
  const cursorReq = index.openKeyCursor(backendId);
  cursorReq.onsuccess = () => {
    const cursor = cursorReq.result;
    if (cursor) {
      store.delete(cursor.primaryKey);
      cursor.continue();
    }
  };
}

export async function loadPersistedPushState(
  backendId: string,
): Promise<PersistedPushRecord | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const row = await runReadTx<PersistedPushRecord | undefined>(db, [PUSH_STATE_STORE], (tx) =>
      tx.objectStore(PUSH_STATE_STORE).get(backendId),
    );
    return row ?? null;
  } catch {
    return null;
  }
}

export async function savePersistedPushState(record: PersistedPushRecord): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [PUSH_STATE_STORE], (tx) => {
      tx.objectStore(PUSH_STATE_STORE).put(record);
    });
  } catch {
    // Non-fatal.
  }
}

export async function deletePersistedPushState(backendId: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [PUSH_STATE_STORE], (tx) => {
      tx.objectStore(PUSH_STATE_STORE).delete(backendId);
    });
  } catch {
    // Non-fatal.
  }
}

const failedVoiceWriteGenerations = new Map<string, number>();

function failedVoiceKey(backendId: string, sessionId: string): string {
  return `${backendId}\0${sessionId}`;
}

function nextFailedVoiceGeneration(backendId: string, sessionId: string): number {
  const key = failedVoiceKey(backendId, sessionId);
  const next = (failedVoiceWriteGenerations.get(key) ?? 0) + 1;
  failedVoiceWriteGenerations.set(key, next);
  return next;
}

export async function loadPersistedFailedVoice(
  backendId: string,
  sessionId: string,
): Promise<PersistedFailedVoiceRecord | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const row = await runReadTx<StoredFailedVoiceRow | undefined>(db, [FAILED_VOICE_STORE], (tx) =>
      tx.objectStore(FAILED_VOICE_STORE).get([backendId, sessionId]),
    );
    if (!row || !(row.audioBytes instanceof ArrayBuffer) || row.audioBytes.byteLength === 0) {
      return null;
    }
    return {
      backendId: row.backendId,
      sessionId: row.sessionId,
      blob: new Blob([row.audioBytes], { type: row.mimeType }),
      mimeType: row.mimeType,
      durationMs: row.durationMs,
      errorMessage: row.errorMessage,
      recordedAt: row.recordedAt,
    };
  } catch {
    return null;
  }
}

export async function savePersistedFailedVoice(record: PersistedFailedVoiceRecord): Promise<void> {
  const key = failedVoiceKey(record.backendId, record.sessionId);
  const generation = nextFailedVoiceGeneration(record.backendId, record.sessionId);
  try {
    const [db, audioBytes] = await Promise.all([openDb(), record.blob.arrayBuffer()]);
    if (!db || audioBytes.byteLength === 0) return;
    if (failedVoiceWriteGenerations.get(key) !== generation) return;
    const row: StoredFailedVoiceRow = {
      backendId: record.backendId,
      sessionId: record.sessionId,
      audioBytes,
      mimeType: record.mimeType,
      durationMs: record.durationMs,
      errorMessage: record.errorMessage,
      recordedAt: record.recordedAt,
    };
    await runWriteTx(db, [FAILED_VOICE_STORE], (tx) => {
      tx.objectStore(FAILED_VOICE_STORE).put(row);
    });
  } catch {
    // Non-fatal in restricted or quota-exhausted storage contexts.
  }
}

export async function deletePersistedFailedVoice(
  backendId: string,
  sessionId: string,
): Promise<void> {
  nextFailedVoiceGeneration(backendId, sessionId);
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [FAILED_VOICE_STORE], (tx) => {
      tx.objectStore(FAILED_VOICE_STORE).delete([backendId, sessionId]);
    });
  } catch {
    // Non-fatal.
  }
}

const draftEditWriteGenerations = new Map<string, number>();

function draftEditKey(backendId: string, artifactId: string): string {
  return `${backendId}\0${artifactId}`;
}

function nextDraftEditGeneration(backendId: string, artifactId: string): number {
  const key = draftEditKey(backendId, artifactId);
  const next = (draftEditWriteGenerations.get(key) ?? 0) + 1;
  draftEditWriteGenerations.set(key, next);
  return next;
}

export async function loadPersistedDraftEdit(
  backendId: string,
  artifactId: string,
): Promise<string | null> {
  const db = await openDb();
  if (!db) return null;
  try {
    const row = await runReadTx<PersistedDraftEditRecord | undefined>(
      db,
      [DRAFT_EDITS_STORE],
      (tx) => tx.objectStore(DRAFT_EDITS_STORE).get([backendId, artifactId]),
    );
    return typeof row?.text === "string" ? row.text : null;
  } catch {
    return null;
  }
}

export async function savePersistedDraftEdit(
  backendId: string,
  artifactId: string,
  text: string,
): Promise<void> {
  const key = draftEditKey(backendId, artifactId);
  const generation = nextDraftEditGeneration(backendId, artifactId);
  const db = await openDb();
  if (!db) return;
  if (draftEditWriteGenerations.get(key) !== generation) return;
  try {
    const row: PersistedDraftEditRecord = {
      backendId,
      artifactId,
      text,
      updatedAt: new Date().toISOString(),
    };
    await runWriteTx(db, [DRAFT_EDITS_STORE], (tx) => {
      tx.objectStore(DRAFT_EDITS_STORE).put(row);
    });
  } catch {
    // Non-fatal in restricted or quota-exhausted storage contexts.
  }
}

export async function deletePersistedDraftEdit(
  backendId: string,
  artifactId: string,
): Promise<void> {
  nextDraftEditGeneration(backendId, artifactId);
  const db = await openDb();
  if (!db) return;
  try {
    await runWriteTx(db, [DRAFT_EDITS_STORE], (tx) => {
      tx.objectStore(DRAFT_EDITS_STORE).delete([backendId, artifactId]);
    });
  } catch {
    // Non-fatal.
  }
}

/**
 * Purge all persisted local data for a backend (IndexedDB records, storage keys, push subscription).
 * Called when unpairing a backend per `docs/security.md` §6.
 */
export async function purgeBackendStorage(backendId: string): Promise<void> {
  const db = await openDb();
  if (db) {
    try {
      await runWriteTx(
        db,
        [
          BACKENDS_STORE,
          BACKEND_CACHE_STORE,
          THREADS_STORE,
          DRAFTS_STORE,
          DRAFT_EDITS_STORE,
          OUTBOX_STORE,
          PUSH_STATE_STORE,
          FAILED_VOICE_STORE,
        ],
        (tx) => {
          tx.objectStore(BACKENDS_STORE).delete(backendId);
          tx.objectStore(BACKEND_CACHE_STORE).delete(backendId);
          tx.objectStore(PUSH_STATE_STORE).delete(backendId);
          deleteByBackendIndex(tx.objectStore(THREADS_STORE), backendId);
          deleteByBackendIndex(tx.objectStore(DRAFTS_STORE), backendId);
          deleteByBackendIndex(tx.objectStore(DRAFT_EDITS_STORE), backendId);
          deleteByBackendIndex(tx.objectStore(OUTBOX_STORE), backendId);
          deleteByBackendIndex(tx.objectStore(FAILED_VOICE_STORE), backendId);
        },
      );
    } catch {
      // Continue cleanup even if one store fails.
    }
  }

  try {
    if (typeof localStorage !== "undefined") {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (
          key &&
          (key.startsWith(`unharness:${backendId}:`) || key === `unharness:${backendId}`)
        ) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage access errors.
  }

  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = await reg?.pushManager?.getSubscription();
      await sub?.unsubscribe();
    }
  } catch {
    // Push subscription cleanup is best-effort.
  }
}
