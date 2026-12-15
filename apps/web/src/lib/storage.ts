import type { BusyMode, Capabilities, CommandInfo, Scope } from "@unharness/protocol";

const DB_NAME = "unharness-client";
const DB_VERSION = 1;
const BACKENDS_STORE = "backends";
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

export interface PersistedDraftRecord {
  backendId: string;
  sessionId: string;
  text: string;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(BACKENDS_STORE)) {
        db.createObjectStore(BACKENDS_STORE, { keyPath: "backendId" });
      }
      if (!db.objectStoreNames.contains(DRAFTS_STORE)) {
        const store = db.createObjectStore(DRAFTS_STORE, { keyPath: ["backendId", "sessionId"] });
        store.createIndex("by_backend", "backendId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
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
  } finally {
    db.close();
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
  } finally {
    db.close();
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
  } finally {
    db.close();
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
  } finally {
    db.close();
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
      await runWriteTx(db, [BACKENDS_STORE, DRAFTS_STORE], (tx) => {
        tx.objectStore(BACKENDS_STORE).delete(backendId);
        const draftsStore = tx.objectStore(DRAFTS_STORE);
        const index = draftsStore.index("by_backend");
        const cursorReq = index.openKeyCursor(backendId);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            draftsStore.delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      });
    } catch {
      // Continue cleanup even if one store fails.
    } finally {
      db.close();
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
