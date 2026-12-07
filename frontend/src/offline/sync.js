/**
 * Replays the outbox to the live server, oldest first, one at a time.
 *
 * Runs when the browser comes back online, when the app starts online, every
 * minute while something is waiting, and on demand ("Sync now"). Each request
 * goes out with `Idempotency-Key: <row id>` so a retry can never create a
 * duplicate on the server.
 *
 * Outcome per row:
 *   2xx           → removed; the list it belongs to is dropped from the read
 *                   cache so it refetches with the real record (and number).
 *   409           → marked conflict (changed by someone else) — review.
 *   other 4xx     → marked failed with the server's reason — fix or discard.
 *   401           → stop; the session must be renewed first (interceptor /
 *                   login), rows stay waiting.
 *   5xx / network → stop; rows stay waiting for the next pass.
 */
import apiClient, { getApiStore, getErrorMessage } from '../utils/api.js';
import { browserOffline, isNetworkError } from './netState.js';
import {
  OUTBOX_STATUS, listOutbox, outboxCounts, updateOutboxItem, removeOutboxItem,
  deserializeBody, recoverStuckSending, onOutboxChange,
} from './outbox.js';
import { invalidateCached } from './readCache.js';

const RETRY_INTERVAL_MS = 60 * 1000;
// After a failed pass (server error / timeout / network gone) the automatic
// retries back off: 1, 2, 4, 8 … minutes, capped. "Sync now" and the browser's
// `online` event ignore the back-off. Without this a dead-slow link kept the
// bar flipping between "Syncing…" and "waiting" for ever.
export const BACKOFF_BASE_MS = 60 * 1000;
export const BACKOFF_MAX_MS = 15 * 60 * 1000;

// Automatic passes never run back-to-back: whatever wakes them (the minute
// timer, a Background Sync message, a page), a new pass starts at least this
// long after the previous one ended.
export const MIN_AUTO_GAP_MS = 5000;

let flushing = false;
let loopTimer = null;
let consecutiveFailures = 0;
let nextRetryAt = 0;
let lastPassEndedAt = 0;
const syncListeners = new Set();

export function getRetryState() {
  return { consecutiveFailures, nextRetryAt, lastPassEndedAt };
}

function noteOutcome(result) {
  if (result.stoppedBy === 'server' || result.stoppedBy === 'offline') {
    consecutiveFailures += 1;
    nextRetryAt = Date.now() + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * (2 ** (consecutiveFailures - 1)));
  } else {
    consecutiveFailures = 0;
    nextRetryAt = 0;
  }
}

export function _resetSyncForTests() {
  flushing = false;
  consecutiveFailures = 0;
  nextRetryAt = 0;
  lastPassEndedAt = 0;
}

/** Subscribe to `{ item, response }` for every row that lands (toasts). */
export function onSynced(fn) {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

function dispatch(action) {
  try { getApiStore()?.dispatch?.(action); } catch { /* ignore */ }
}

export async function refreshOutboxCounts() {
  const counts = await outboxCounts();
  dispatch({ type: 'offline/setOutboxCounts', payload: counts });
  return counts;
}

/** `/api/inventory/movement-requests/<id>/upload-audio/` → `/api/inventory/movement-requests/` */
export function resourcePrefix(url) {
  const path = String(url || '').split('?')[0];
  const parts = path.split('/').filter(Boolean);           // ['api','inventory','movement-requests', id, 'upload-audio']
  if (parts.length <= 3) return `/${parts.join('/')}/`;
  return `/${parts.slice(0, 3).join('/')}/`;
}

export async function flushOutbox() {
  if (flushing) return { sent: 0, stoppedBy: 'busy' };
  if (browserOffline()) return { sent: 0, stoppedBy: 'offline' };
  flushing = true;
  dispatch({ type: 'offline/setSyncing', payload: true });
  let sent = 0;
  let stoppedBy = null;
  try {
    const rows = (await listOutbox()).filter((r) => r.status === OUTBOX_STATUS.waiting);
    for (const item of rows) {
      item.status = OUTBOX_STATUS.sending;
      item.attempts = (item.attempts || 0) + 1;
      await updateOutboxItem(item);
      try {
        const isForm = item.body && item.body.kind === 'form';
        const response = await apiClient.request({
          method: item.method,
          url: item.url,
          data: deserializeBody(item.body),
          headers: {
            ...(item.headers || {}),
            // The client's default is JSON; a multipart body must say so or
            // axios serialises the FormData as JSON (the browser then sets
            // the real boundary header itself).
            ...(isForm ? { 'Content-Type': 'multipart/form-data' } : {}),
            'Idempotency-Key': item.id,
            'X-Offline-Replay': '1',
          },
          offline: false,
          _outboxReplay: true,
          timeout: 120000,
        });
        await removeOutboxItem(item.id);
        sent += 1;
        const prefixes = new Set([resourcePrefix(item.url), ...((item.meta && item.meta.invalidate) || [])]);
        for (const p of prefixes) await invalidateCached(p, item.userKey);
        syncListeners.forEach((fn) => { try { fn({ item, response }); } catch { /* ignore */ } });
      } catch (err) {
        const status = err?.response?.status;
        if (isNetworkError(err)) {
          item.status = OUTBOX_STATUS.waiting;
          item.lastStatus = null;
          item.lastError = 'No answer from the server on the last attempt (network). Will retry.';
          await updateOutboxItem(item);
          stoppedBy = 'offline';
          break;
        }
        if (status === 401) {
          item.status = OUTBOX_STATUS.waiting;
          await updateOutboxItem(item);
          stoppedBy = 'auth';
          break;
        }
        if (status === 409) {
          item.status = OUTBOX_STATUS.conflict;
          item.lastStatus = 409;
          item.lastError = getErrorMessage(err);
          await updateOutboxItem(item);
          continue;
        }
        if (status === undefined || status >= 500) {
          item.status = OUTBOX_STATUS.waiting;
          item.lastStatus = status || null;
          item.lastError = getErrorMessage(err);
          await updateOutboxItem(item);
          stoppedBy = 'server';
          break;
        }
        item.status = OUTBOX_STATUS.failed;
        item.lastStatus = status;
        item.lastError = getErrorMessage(err);
        await updateOutboxItem(item);
      }
    }
  } finally {
    flushing = false;
    lastPassEndedAt = Date.now();
    noteOutcome({ sent, stoppedBy });
    await refreshOutboxCounts();
    dispatch({
      type: 'offline/syncFinished',
      payload: { at: Date.now(), error: stoppedBy === 'server' ? 'The server returned an error. Will retry.' : null },
    });
  }
  return { sent, stoppedBy };
}

/**
 * Flush if anything is waiting, we are online and no back-off is pending.
 * Safe to call often. `ignoreBackoff` is for the browser's `online` event.
 */
export async function flushIfPending({ ignoreBackoff = false } = {}) {
  if (browserOffline()) return null;
  if (!ignoreBackoff && (Date.now() < nextRetryAt || Date.now() - lastPassEndedAt < MIN_AUTO_GAP_MS)) return null;
  const counts = await outboxCounts();
  if (counts.pending === 0) return null;
  return flushOutbox();
}

/**
 * Start the background behaviour: requeue rows left `sending` by a reload,
 * publish counts, flush on `online`, and retry every minute while waiting.
 * Returns a stop function.
 */
export function startSyncLoop() {
  if (loopTimer) return () => {};
  recoverStuckSending().then(refreshOutboxCounts).then(() => flushIfPending()).catch(() => {});
  const unsubscribe = onOutboxChange(() => { refreshOutboxCounts().catch(() => {}); });
  const onOnline = () => {
    consecutiveFailures = 0;
    nextRetryAt = 0;
    flushIfPending({ ignoreBackoff: true }).catch(() => {});
  };
  window.addEventListener('online', onOnline);
  loopTimer = setInterval(() => { flushIfPending().catch(() => {}); }, RETRY_INTERVAL_MS);
  return () => {
    unsubscribe();
    window.removeEventListener('online', onOnline);
    clearInterval(loopTimer);
    loopTimer = null;
  };
}
