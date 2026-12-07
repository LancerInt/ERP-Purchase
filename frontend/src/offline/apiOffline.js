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
  browserOffline, currentUserKey, isApiUrl, requestUrl, makeOfflineError,
  OFFLINE_CODE, OFFLINE_READ_MESSAGE, OFFLINE_WRITE_MESSAGE,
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

// ── the three offline outcomes ───────────────────────────────────────────
export async function answerFromCache(config, store) {
  const key = cacheKey(currentUserKey(), requestUrl(config));
  const entry = await getCached(key);
  if (entry) {
    noteCacheServed(store, entry.savedAt);
    return cachedResponse(entry, config);
  }
  throw makeOfflineError(config, OFFLINE_READ_MESSAGE);
}

export async function queueRequest(config, store) {
  const opts = config.offline || {};
  const method = String(config.method || 'POST').toUpperCase();
  let data = config.data;
  let clientId = opts.clientId || null;
  const obj = bodyObject(data);
  if (method === 'POST' && obj && opts.clientId !== false) {
    // A client-made id lets later queued requests (add a line, upload a file)
    // point at this record before the server has ever seen it.
    clientId = obj.id || clientId || newClientId();
    data = { ...obj, id: clientId };
  } else if (obj) {
    data = obj;
  }
  const item = await enqueue({
    method, url: config.url, data, headers: config.headers,
    label: opts.label, kind: opts.kind, clientId,
    meta: { invalidate: opts.invalidate || null },
  });
  noteOffline(store, browserOffline() ? 'browser' : 'server');
  return queuedResponse(item, bodyObject(data), config);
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
  if (!browserOffline()) return config;
  if (isCacheableGet(config)) {
    noteOffline(store, 'browser');
    config.adapter = (cfg) => answerFromCache(cfg, store);
  } else if (isQueueableWrite(config)) {
    config.adapter = (cfg) => queueRequest(cfg, store);
  } else if (isWriteMethod(config.method) && isApiUrl(config.url)) {
    noteOffline(store, 'browser');
    config.adapter = (cfg) => rejectOffline(cfg);
  }
  return config;
}

/** Response interceptor step for a real network failure (no HTTP answer). */
export async function handleNetworkFailure(error, store) {
  const config = error?.config || {};
  // Already decided by one of the offline adapters above — nothing to add.
  if (error?.code === OFFLINE_CODE) throw error;
  if (config._outboxReplay || config.offline === false) {
    error.isOffline = true;
    throw error;
  }
  if (isCacheableGet(config)) {
    noteOffline(store, browserOffline() ? 'browser' : 'server');
    return answerFromCache(config, store);
  }
  if (isQueueableWrite(config)) {
    return queueRequest(config, store);
  }
  if (isApiUrl(config.url)) noteOffline(store, browserOffline() ? 'browser' : 'server');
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
