import type {
  ActiveRun,
  ApprovalRequest,
  BusyMode,
  Capabilities,
  CommandInfo,
  DurableEventEnvelope,
  MessageQueueStatus,
  QuestionRequest,
  Scope,
  SessionSummary,
} from "@unharness/protocol";

const DB_NAME = "unharness-client";
const DB_VERSION = 2;
const BACKENDS_STORE = "backends";
const BACKEND_CACHE_STORE = "backendCache";
const THREADS_STORE = "threads";
const DRAFTS_STORE = "drafts";

export interface PersistedBackendRecord {
  backendId: string;
  origin: string;
  isHome: true;
  displayName: string;
  deviceId: string | null;
  scopes: Scope[];
  capabilities: Capabilities;
  commands: CommandInfo[];
  defaultBusyMode: BusyMode;
  activeSessionId: string | null;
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

export interface ColdStartSnapshot {
  backend: PersistedBackendRecord;
  cache: PersistedBackendCacheRecord | null;
  activeThread: PersistedThreadRecord | null;
  drafts: Record<string, string>;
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
        [BACKENDS_STORE, BACKEND_CACHE_STORE, THREADS_STORE, DRAFTS_STORE],
        "readonly",
      );

      let homeBackend: PersistedBackendRecord | null = null;
      let cache: PersistedBackendCacheRecord | null = null;
      let activeThread: PersistedThreadRecord | null = null;
      const drafts: Record<string, string> = {};

      const backendsReq = tx.objectStore(BACKENDS_STORE).getAll() as IDBRequest<
        PersistedBackendRecord[]
      >;

      backendsReq.onsuccess = () => {
        const match = (backendsReq.result ?? []).find((b) => b.isHome && b.origin === origin);
        if (!match) {
          return;
        }
        homeBackend = match;

        const cacheReq = tx.objectStore(BACKEND_CACHE_STORE).get(match.backendId) as IDBRequest<
          PersistedBackendCacheRecord | undefined
        >;
        cacheReq.onsuccess = () => {
          cache = cacheReq.result ?? null;
        };

        if (match.activeSessionId) {
          const threadReq = tx
            .objectStore(THREADS_STORE)
            .get([match.backendId, match.activeSessionId]) as IDBRequest<
            PersistedThreadRecord | undefined
          >;
          threadReq.onsuccess = () => {
            activeThread = threadReq.result ?? null;
          };
        }

        const draftsReq = tx
          .objectStore(DRAFTS_STORE)
          .index("by_backend")
          .getAll(match.backendId) as IDBRequest<PersistedDraftRecord[]>;
        draftsReq.onsuccess = () => {
          for (const row of draftsReq.result ?? []) {
            drafts[row.sessionId] = row.text;
          }
        };
      };

      tx.oncomplete = () => {
        if (!homeBackend) {
          resolve(null);
          return;
        }
        resolve({
          backend: homeBackend,
          cache,
          activeThread,
          drafts,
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
  const db = await openDb();
  if (!db) return {};
  try {
    const rows = await runReadTx<PersistedDraftRecord[]>(db, [DRAFTS_STORE], (tx) =>
      tx.objectStore(DRAFTS_STORE).index("by_backend").getAll(backendId),
    );
    const drafts: Record<string, string> = {};
    for (const row of rows ?? []) {
      drafts[row.sessionId] = row.text;
    }
    return drafts;
  } catch {
    return {};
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
        [BACKENDS_STORE, BACKEND_CACHE_STORE, THREADS_STORE, DRAFTS_STORE],
        (tx) => {
          tx.objectStore(BACKENDS_STORE).delete(backendId);
          tx.objectStore(BACKEND_CACHE_STORE).delete(backendId);
          deleteByBackendIndex(tx.objectStore(THREADS_STORE), backendId);
          deleteByBackendIndex(tx.objectStore(DRAFTS_STORE), backendId);
        },
      );
    } catch {
      // Continue cleanup even if one store fails.
    }
  }

  try {
    if (typeof localStorage !== "undefined") {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(`unharness:${backendId}:`) || key === `unharness:${backendId}`) {
          localStorage.removeItem(key);
        }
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
