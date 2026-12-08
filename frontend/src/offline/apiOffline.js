/**
 * Offline behaviour of the API client (utils/api.js plugs these in).
 *
 *   GET  while offline → answered from the read cache (flagged fromCache),
 *                        or an ERR_OFFLINE error when nothing is saved yet.
 *   write while offline, marked `offline: { queue: true, label }`
 *                      → stored in the outbox, answered 202 with the client id,
 *                        replayed by sync.js when the network is back.
 *   any other write while offline
 *                      → ERR_OFFLINE straight away ("needs internet"), no
 *                        30-second hang. Approvals stay online-only this way.
 *
 * Two entry points: the request hook swaps the axios adapter when the browser
 * already knows it is offline (no network attempt at all), and the failure
 * handler does the same work when a request was tried and the network failed.
 */
import {
  browserOffline, currentUserKey, isApiUrl, requestUrl, makeOfflineError, isTimeoutError,
  OFFLINE_CODE, OFFLINE_READ_MESSAGE, SLOW_READ_MESSAGE, OFFLINE_WRITE_MESSAGE,
} from './netState.js';
import { cacheKey, getCached, putCached } from './readCache.js';
import { enqueue, isWriteMethod, newClientId } from './outbox.js';

// ── store helpers (plain action objects: no import of the slice needed) ──
function dispatch(store, action) {
  try { store?.dispatch?.(action); } catch { /* never let UI state break a request */ }
}
export function noteOnline(store) {
  if (store?.getState?.().offline?.online === false) {
    dispatch(store, { type: 'offline/setOnline', payload: { online: true, at: Date.now() } });
  }
}
export function noteOffline(store, reason) {
  if (store?.getState?.().offline?.online !== false) {
    dispatch(store, { type: 'offline/setOnline', payload: { online: false, reason, at: Date.now() } });
  }
}
function noteCacheServed(store, savedAt) {
  dispatch(store, { type: 'offline/cacheServed', payload: savedAt });
}

// ── what qualifies ───────────────────────────────────────────────────────
export function isCacheableGet(config) {
  if (!config || config.offline === false || config._outboxReplay) return false;
  if (String(config.method || 'get').toUpperCase() !== 'GET') return false;
  if (!isApiUrl(config.url)) return false;
  const rt = config.responseType;
  if (rt && rt !== 'json' && rt !== 'text') return false;   // blobs/arraybuffers are downloads
  return true;
}

export function isQueueableWrite(config) {
  if (!config || config.offline === false || config._outboxReplay) return false;
  if (!config.offline || !config.offline.queue) return false;
  return isWriteMethod(config.method) && isApiUrl(config.url);
}

// ── synthetic responses ──────────────────────────────────────────────────
function cachedResponse(entry, config) {
  return {
    data: entry.data,
    status: entry.status || 200,
    statusText: 'OK (offline copy)',
    headers: { 'x-offline-cache': String(entry.savedAt) },
    config,
    request: null,
    fromCache: true,
    cachedAt: entry.savedAt,
  };
}

function queuedResponse(item, body, config) {
  const data = body && typeof body === 'object' && !Array.isArray(body) ? { ...body } : {};
  if (item.clientId && !data.id) data.id = item.clientId;
  data._offline = true;
  data._outboxId = item.id;
  data._label = item.label;
  return {
    data,
    status: 202,
    statusText: 'Accepted (saved on this device)',
    headers: { 'x-offline-queued': item.id },
    config,
    request: null,
    offlineQueued: true,
    outboxItem: item,
  };
}

/** The JSON body as an object (axios may already have serialised it to a string). */
function bodyObject(data) {
  if (data === undefined || data === null) return null;
  if (typeof FormData !== 'undefined' && data instanceof FormData) return null;
  if (typeof data === 'string') { try { return JSON.parse(data); } catch { return null; } }
  return typeof data === 'object' ? data : null;
}

// ── queue-able writes get their identity BEFORE the live attempt ─────────
// The outbox row id doubles as the Idempotency-Key, and a create carries its
// client-made `id`, on the very first (live) attempt — not only on replays.
// So when a slow attempt times out after reaching the server, the queued
// replay sends the same key and the same body, and the server answers with
// what it already did instead of creating the record twice.
function setHeader(config, name, value) {
  if (config.headers && typeof config.headers.set === 'function') config.headers.set(name, value);
  else config.headers = { ...(config.headers || {}), [name]: value };
}

export function prepareQueueableWrite(config) {
  if (!isQueueableWrite(config)) return config;
  if (!config._offlineId) config._offlineId = newClientId();
  setHeader(config, 'Idempotency-Key', config._offlineId);
  const opts = config.offline || {};
  if (String(config.method || 'POST').toUpperCase() === 'POST' && opts.clientId !== false) {
    const obj = bodyObject(config.data);
    if (obj) {
      if (obj.id) {
        config._offlineClientId = obj.id;
      } else {
        // A client-made id lets later queued requests (add a line, upload a
        // file) point at this record before the server has ever seen it.
        config._offlineClientId = config._offlineClientId || opts.clientId || newClientId();
        config.data = { ...obj, id: config._offlineClientId };
      }
    }
  }
  return config;
}

// ── the three offline outcomes ───────────────────────────────────────────
export async function answerFromCache(config, store, missMessage = OFFLINE_READ_MESSAGE) {
  const key = cacheKey(currentUserKey(), requestUrl(config));
  const entry = await getCached(key);
  if (entry) {
    noteCacheServed(store, entry.savedAt);
    return cachedResponse(entry, config);
  }
  throw makeOfflineError(config, missMessage);
}

export async function queueRequest(config, store, reason) {
  prepareQueueableWrite(config);
  const opts = config.offline || {};
  const method = String(config.method || 'POST').toUpperCase();
  const obj = bodyObject(config.data);
  const data = obj || config.data;
  const item = await enqueue({
    id: config._offlineId,
    method, url: config.url, data, headers: config.headers,
    label: opts.label, kind: opts.kind, clientId: config._offlineClientId || null,
    meta: { invalidate: opts.invalidate || null },
  });
  noteOffline(store, reason || (browserOffline() ? 'browser' : 'server'));
  return queuedResponse(item, obj, config);
}

export function rejectOffline(config) {
  throw makeOfflineError(config, OFFLINE_WRITE_MESSAGE, { needsInternet: true });
}

// ── hooks used by utils/api.js ───────────────────────────────────────────

/**
 * Request interceptor step. When the browser already reports offline, swap
 * the adapter so no network attempt is made: cache for GETs, outbox for
 * queueable writes, immediate ERR_OFFLINE for everything else.
 */
export function offlineRequestHook(config, store) {
  if (!config || config._outboxReplay || config.offline === false) return config;
  // Online or not, a queue-able write carries its Idempotency-Key + client id
  // from the first attempt (see prepareQueueableWrite).
  prepareQueueableWrite(config);
  if (!browserOffline()) return config;
  if (isCacheableGet(config)) {
    noteOffline(store, 'browser');
    config.adapter = (cfg) => answerFromCache(cfg, store);
  } else if (isQueueableWrite(config)) {
    config.adapter = (cfg) => queueRequest(cfg, store, 'browser');
  } else if (isWriteMethod(config.method) && isApiUrl(config.url)) {
    noteOffline(store, 'browser');
    config.adapter = (cfg) => rejectOffline(cfg);
  }
  return config;
}

/**
 * Response interceptor step when no HTTP answer arrived: the network is gone
 * (ERR_NETWORK) or too slow to answer in time (timeout). Reads fall back to
 * the saved copy, queue-able writes are queued; anything else keeps failing
 * as before — a slow approval must not paint the app offline or get queued.
 */
export async function handleNetworkFailure(error, store) {
  const config = error?.config || {};
  // Already decided by one of the offline adapters above — nothing to add.
  if (error?.code === OFFLINE_CODE) throw error;
  if (config._outboxReplay || config.offline === false) {
    error.isOffline = true;
    throw error;
  }
  const timeout = isTimeoutError(error);
  const reason = browserOffline() ? 'browser' : (timeout ? 'slow' : 'server');
  if (isCacheableGet(config)) {
    noteOffline(store, reason);
    return answerFromCache(config, store, timeout ? SLOW_READ_MESSAGE : OFFLINE_READ_MESSAGE);
  }
  if (isQueueableWrite(config)) {
    return queueRequest(config, store, reason);
  }
  if (timeout) throw error;              // slow, not offline: the caller's own error handling applies
  if (isApiUrl(config.url)) noteOffline(store, reason);
  error.isOffline = true;
  throw error;
}

/** Response interceptor step for a successful live response: remember GETs, mark online. */
export function recordSuccess(response, store) {
  if (!response || response.fromCache || response.offlineQueued) return;
  const config = response.config;
  if (isApiUrl(config?.url)) noteOnline(store);
  if (response.status === 200 && isCacheableGet(config) && response.data !== undefined) {
    const url = requestUrl(config);
    const userKey = currentUserKey();
    // Fire and forget — a failed cache write must never fail the request.
    putCached({ key: cacheKey(userKey, url), userKey, url, data: response.data, status: 200 }).catch(() => {});
  }
}
