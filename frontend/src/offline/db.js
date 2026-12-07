/**
 * IndexedDB store for offline mode — one small promise wrapper, no library.
 *
 * Three object stores:
 *   responses — last-seen GET responses, keyed `${user}|GET|${url}` (readCache.js)
 *   outbox    — writes made offline, waiting to replay (outbox.js)
 *   meta      — small key/value bookkeeping (last sync time, prune stamp…)
 *
 * Every function is fail-safe: where IndexedDB is missing (private mode,
 * old WebView, SSR) or a transaction errors, reads resolve to `undefined` and
 * writes resolve to `false`, so the app renders exactly as it did before
 * offline mode existed.
 */
const DB_NAME = 'lancer-erp-offline';
const DB_VERSION = 1;

export const STORES = Object.freeze({
  responses: 'responses',
  outbox: 'outbox',
  meta: 'meta',
});

let _dbPromise = null;

export function hasIndexedDb() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

export function openDb() {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (_dbPromise) return _dbPromise;
  _dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORES.responses)) {
          const s = db.createObjectStore(STORES.responses, { keyPath: 'key' });
          s.createIndex('savedAt', 'savedAt');
          s.createIndex('userKey', 'userKey');
        }
        if (!db.objectStoreNames.contains(STORES.outbox)) {
          const s = db.createObjectStore(STORES.outbox, { keyPath: 'id' });
          s.createIndex('createdAt', 'createdAt');
          s.createIndex('userKey', 'userKey');
        }
        if (!db.objectStoreNames.contains(STORES.meta)) {
          db.createObjectStore(STORES.meta, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // Another tab upgraded the schema: close so it can proceed; the next
        // call re-opens at the new version.
        db.onversionchange = () => { try { db.close(); } catch { /* ignore */ } _dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { _dbPromise = null; resolve(null); };
      req.onblocked = () => { _dbPromise = null; resolve(null); };
    } catch {
      _dbPromise = null;
      resolve(null);
    }
  });
  return _dbPromise;
}

function promisify(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore(store, mode, fn, fallback) {
  const db = await openDb();
  if (!db) return fallback;
  try {
    const t = db.transaction(store, mode);
    return await fn(t.objectStore(store));
  } catch {
    return fallback;
  }
}

export function dbGet(store, key) {
  return withStore(store, 'readonly', (s) => promisify(s.get(key)), undefined);
}

export function dbPut(store, value) {
  return withStore(store, 'readwrite', async (s) => { await promisify(s.put(value)); return true; }, false);
}

export function dbDelete(store, key) {
  return withStore(store, 'readwrite', async (s) => { await promisify(s.delete(key)); return true; }, false);
}

export function dbGetAll(store) {
  return withStore(store, 'readonly', (s) => promisify(s.getAll()), []);
}

export function dbCount(store) {
  return withStore(store, 'readonly', (s) => promisify(s.count()), 0);
}

export function dbClear(store) {
  return withStore(store, 'readwrite', async (s) => { await promisify(s.clear()); return true; }, false);
}

/** Delete every row for which `predicate(row)` is true. Returns the count removed. */
export async function dbDeleteWhere(store, predicate) {
  const rows = await dbGetAll(store);
  let n = 0;
  for (const row of rows) {
    if (predicate(row)) {
      const key = store === STORES.outbox ? row.id : row.key;
      if (await dbDelete(store, key)) n += 1;
    }
  }
  return n;
}

/** Tests swap in a fresh fake IndexedDB between cases. */
export function _resetDbForTests() {
  _dbPromise = null;
}
