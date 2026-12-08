/**
 * src/core/corpus/idbCache.ts
 *
 * Lightweight IndexedDB structured-clone cache (`sarva-dharani-idb-v1`) for
 * pre-parsed corpus catalogs, entry shards, merits buckets, and canon catalogs.
 *
 * Unlike CacheStorage (which stores compressed `.json.gz` bytes and forces
 * DecompressionStream + main-thread JSON.parse on every reload), IndexedDB
 * persists structured-cloned JS objects off the main thread so repeat loads
 * hydrate in <5ms with zero JSON parsing.
 *
 * Gracefully degrades to no-op (`null` / `false`) in SSR, Node/Vitest, private
 * browsing, quota exhaustion, or stalled-open browsers.
 */

const IDB_NAME = 'sarva-dharani-idb-v1';
const IDB_VERSION = 1;
const STORE_NAME = 'kv';
const OPEN_TIMEOUT_MS = 2000;

let dbPromise: Promise<IDBDatabase | null> | null = null;

function hasIndexedDb(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof indexedDB !== 'undefined' &&
      indexedDB !== null &&
      typeof indexedDB.open === 'function'
    );
  } catch {
    return false;
  }
}

function openDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) {
    return Promise.resolve(null);
  }
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      if (!db) {
        dbPromise = null;
      }
      resolve(db);
    };

    const timer =
      typeof setTimeout === 'function'
        ? setTimeout(() => finish(null), OPEN_TIMEOUT_MS)
        : null;

    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        } catch {
          // ignore upgrade errors
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
          dbPromise = null;
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });

  return dbPromise;
}

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openDb();
  if (!db) return null;

  return new Promise<T | null>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const val = req.result;
        resolve(val === undefined ? null : (val as T));
      };
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbSet<T>(key: string, value: T): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(value, key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbDelete(key: string): Promise<boolean> {
  const db = await openDb();
  if (!db) return false;

  return new Promise<boolean>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(key);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function idbClearPrefix(prefix: string): Promise<void> {
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keys = keysReq.result || [];
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (typeof k === 'string' && k.startsWith(prefix)) {
            try {
              store.delete(k);
            } catch {
              // ignore individual delete error
            }
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Deletes keys matching `namespacePrefix` whose key does NOT start with `keepPrefix`.
 * Prevents stale corpus version entries from accumulating across releases.
 */
export async function idbPurgeStaleNamespace(
  namespacePrefix: string,
  keepPrefix: string
): Promise<void> {
  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const keys = keysReq.result || [];
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (
            typeof k === 'string' &&
            k.startsWith(namespacePrefix) &&
            !k.startsWith(keepPrefix)
          ) {
            try {
              store.delete(k);
            } catch {
              // ignore
            }
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}
