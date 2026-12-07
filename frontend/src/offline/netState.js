/**
 * Small, dependency-free helpers shared by the API client and the offline
 * modules: is the browser offline, is this axios error a "no network" error,
 * who is the current user (for per-user cache keys), and how to build the
 * canonical request url (path + query) a cache entry is keyed on.
 */
import { AxiosError } from 'axios';
import { authGet } from '../utils/authStorage.js';

export const OFFLINE_CODE = 'ERR_OFFLINE';

export function browserOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

/** The current user's key for cache/outbox rows — never another user's data. */
export function currentUserKey() {
  try {
    const raw = authGet('user');
    if (!raw) return 'anon';
    const u = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return String(u?.email || u?.username || u?.id || 'anon').toLowerCase();
  } catch {
    return 'anon';
  }
}

/** True when axios never got an HTTP answer because the network was unavailable. */
export function isNetworkError(error) {
  if (!error || error.response) return false;
  if (error.code === OFFLINE_CODE) return true;
  if (error.code === 'ERR_NETWORK') return true;
  // Timeouts while the browser itself reports offline are the same thing.
  if (error.code === 'ECONNABORTED' && browserOffline()) return true;
  return false;
}

/**
 * True when the request was sent but no answer arrived in time. On a very
 * slow link (a few KB/s) this is what "offline" looks like to the user, so
 * reads fall back to the saved copy and queue-able writes are queued — their
 * Idempotency-Key makes that safe even if the slow attempt did land.
 */
export function isTimeoutError(error) {
  if (!error || error.response) return false;
  return error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT';
}

export function isApiUrl(url) {
  return typeof url === 'string' && (url.startsWith('/api/') || /^https?:\/\/[^/]+\/api\//.test(url));
}

/** `/api/x/?a=1` + params {b: 2} → `/api/x/?a=1&b=2` (stable, insertion-ordered). */
export function requestUrl(config) {
  const url = config?.url || '';
  const params = config?.params;
  if (!params || typeof params !== 'object') return url;
  const sp = new URLSearchParams();
  Object.keys(params).forEach((k) => {
    const v = params[k];
    if (v === undefined || v === null) return;
    if (Array.isArray(v)) v.forEach((x) => sp.append(k, String(x)));
    else sp.append(k, String(v));
  });
  const qs = sp.toString();
  if (!qs) return url;
  return url + (url.includes('?') ? '&' : '?') + qs;
}

/** An axios-shaped error the UI can tell apart: `error.isOffline === true`. */
export function makeOfflineError(config, message, extra = {}) {
  const err = new AxiosError(message, OFFLINE_CODE, config, null, undefined);
  err.isOffline = true;
  Object.assign(err, extra);
  return err;
}

export const OFFLINE_READ_MESSAGE = "You're offline and this data isn't saved on this device yet.";
export const SLOW_READ_MESSAGE = "The connection is too slow and this data isn't saved on this device yet.";
export const OFFLINE_WRITE_MESSAGE = "You're offline. This action needs an internet connection.";
