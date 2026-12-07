/**
 * Read cache — the last successful answer to every GET, per user.
 *
 * The API client stores each 200 GET here and, when the network is gone,
 * answers the same GET from here instead (flagged `fromCache`, with the time
 * it was saved). Pages render the data they last saw rather than an error.
 *
 * Keys are `${userKey}|GET|${url-with-query}` so two users on one device
 * never see each other's rows, and the exact query string is part of the key
 * so a filtered list never stands in for a different filter.
 */
import { STORES, dbGet, dbPut, dbDelete, dbGetAll, dbDeleteWhere } from './db.js';

export const DEFAULT_MAX_ENTRIES = 3000;
export const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;   // 14 days

export function cacheKey(userKey, url) {
  return `${userKey || 'anon'}|GET|${url}`;
}

export function getCached(key) {
  return dbGet(STORES.responses, key);
}

export function putCached({ key, userKey, url, data, status = 200, savedAt = Date.now() }) {
  return dbPut(STORES.responses, { key, userKey: userKey || 'anon', url, data, status, savedAt });
}

export function deleteCached(key) {
  return dbDelete(STORES.responses, key);
}

/**
 * Drop every cached GET whose url starts with `urlPrefix` for this user —
 * called after a queued write lands, so the list it belongs to is refetched
 * rather than shown stale.
 */
export function invalidateCached(urlPrefix, userKey) {
  return dbDeleteWhere(STORES.responses, (row) =>
    (!userKey || row.userKey === userKey) && typeof row.url === 'string' && row.url.startsWith(urlPrefix));
}

/** Keep the store bounded: drop entries older than maxAge, then the oldest beyond maxEntries. */
export async function pruneCache({ maxEntries = DEFAULT_MAX_ENTRIES, maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now() } = {}) {
  const rows = await dbGetAll(STORES.responses);
  let removed = 0;
  const keep = [];
  for (const row of rows) {
    if (now - (row.savedAt || 0) > maxAgeMs) {
      if (await dbDelete(STORES.responses, row.key)) removed += 1;
    } else {
      keep.push(row);
    }
  }
  if (keep.length > maxEntries) {
    keep.sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0));
    const extra = keep.slice(0, keep.length - maxEntries);
    for (const row of extra) {
      if (await dbDelete(STORES.responses, row.key)) removed += 1;
    }
  }
  return removed;
}
