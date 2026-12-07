/**
 * Outbox — writes made while offline, kept on this device until they can be
 * replayed to the live server in the order they were made.
 *
 * A row is one HTTP request: method, url, body (JSON, or multipart parts with
 * the file bytes), a human label for the Outbox page, and a status:
 *   waiting  → will be sent on the next flush
 *   sending  → in flight right now
 *   failed   → the server rejected it (4xx); needs the user to fix or discard
 *   conflict → the record changed on the server meanwhile (409); review
 *
 * The row id doubles as the Idempotency-Key the server sees, so a replay
 * that already landed (but whose answer never reached us) is answered from
 * the server's stored response instead of creating a second record.
 */
import { STORES, dbGetAll, dbPut, dbDelete, dbGet } from './db.js';
import { currentUserKey } from './netState.js';

export const OUTBOX_STATUS = Object.freeze({
  waiting: 'waiting',
  sending: 'sending',
  failed: 'failed',
  conflict: 'conflict',
});

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
export function isWriteMethod(method) {
  return WRITE_METHODS.has(String(method || '').toUpperCase());
}

export function newClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  // RFC 4122 v4 fallback for old WebViews.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    return (c === 'x' ? r : ((r & 0x3) | 0x8)).toString(16);
  });
}

// ── body (de)serialisation ────────────────────────────────────────────────
// Files are stored as ArrayBuffers (cloneable everywhere, including the test
// IndexedDB) and rebuilt into File objects on replay.

/** Blob → ArrayBuffer, with a FileReader fallback for WebViews/jsdom lacking blob.arrayBuffer(). */
export function blobToArrayBuffer(blob) {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

export async function serializeBody(data) {
  if (data === undefined || data === null) return { kind: 'none' };
  if (typeof FormData !== 'undefined' && data instanceof FormData) {
    const parts = [];
    for (const [name, value] of data.entries()) {
      if (typeof value === 'string') {
        parts.push({ name, value });
      } else {
        parts.push({
          name,
          bytes: await blobToArrayBuffer(value),
          filename: value.name || 'file',
          type: value.type || 'application/octet-stream',
        });
      }
    }
    return { kind: 'form', parts };
  }
  if (typeof data === 'string') {
    try { return { kind: 'json', value: JSON.parse(data) }; } catch { return { kind: 'text', value: data }; }
  }
  return { kind: 'json', value: data };
}

export function deserializeBody(body) {
  if (!body || body.kind === 'none') return undefined;
  if (body.kind === 'form') {
    const fd = new FormData();
    for (const p of body.parts) {
      if (p.bytes) fd.append(p.name, new File([p.bytes], p.filename, { type: p.type }));
      else fd.append(p.name, p.value);
    }
    return fd;
  }
  return body.value;
}

/** Headers worth replaying — never the auth header (re-added live) or the content type (axios sets it). */
export function pickReplayHeaders(headers) {
  const out = {};
  if (!headers) return out;
  const raw = typeof headers.toJSON === 'function' ? headers.toJSON() : headers;
  Object.keys(raw || {}).forEach((k) => {
    const lk = k.toLowerCase();
    if (lk === 'authorization' || lk === 'content-type' || lk === 'accept' || lk === 'content-length') return;
    if (raw[k] === undefined || raw[k] === null) return;
    out[k] = String(raw[k]);
  });
  return out;
}

// ── change notifications (badge counts, Outbox page) ─────────────────────
// Listeners get the kind of change: 'enqueue' | 'update' | 'remove'. Only
// 'enqueue' may trigger work (Background Sync registration) — reacting to
// 'update' would loop, since every sync pass itself updates rows.
const listeners = new Set();
export function onOutboxChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function notify(type) {
  listeners.forEach((fn) => { try { fn(type); } catch { /* listener error must not break the queue */ } });
}

// ── CRUD ─────────────────────────────────────────────────────────────────

// Replay order = creation order. Two rows created in the same millisecond
// (a create followed at once by its file upload) must still sort the way they
// were made, so createdAt is strictly increasing within a session.
let lastCreatedAt = 0;
function nextCreatedAt() {
  const now = Date.now();
  lastCreatedAt = now > lastCreatedAt ? now : lastCreatedAt + 1;
  return lastCreatedAt;
}

export async function enqueue({ id = null, method, url, data, headers, label, kind, clientId = null, meta = {} }) {
  const item = {
    // The row id is also the Idempotency-Key — the live attempt (if any)
    // already sent this same key, so the replay can never double the record.
    id: id || newClientId(),
    userKey: currentUserKey(),
    method: String(method || 'POST').toUpperCase(),
    url,
    body: await serializeBody(data),
    headers: pickReplayHeaders(headers),
    label: label || url,
    kind: kind || 'request',
    clientId,
    createdAt: nextCreatedAt(),
    status: OUTBOX_STATUS.waiting,
    attempts: 0,
    lastError: null,
    lastStatus: null,
    meta,
  };
  await dbPut(STORES.outbox, item);
  notify('enqueue');
  return item;
}

export async function listOutbox(userKey = currentUserKey()) {
  const rows = await dbGetAll(STORES.outbox);
  return rows
    .filter((r) => r.userKey === userKey)
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function getOutboxItem(id) {
  return dbGet(STORES.outbox, id);
}

export async function outboxCounts(userKey = currentUserKey()) {
  const rows = await listOutbox(userKey);
  const counts = { pending: 0, failed: 0, conflicts: 0, total: rows.length };
  rows.forEach((r) => {
    if (r.status === OUTBOX_STATUS.waiting || r.status === OUTBOX_STATUS.sending) counts.pending += 1;
    else if (r.status === OUTBOX_STATUS.failed) counts.failed += 1;
    else if (r.status === OUTBOX_STATUS.conflict) counts.conflicts += 1;
  });
  return counts;
}

export async function updateOutboxItem(item) {
  await dbPut(STORES.outbox, item);
  notify('update');
  return item;
}

export async function removeOutboxItem(id) {
  const ok = await dbDelete(STORES.outbox, id);
  notify('remove');
  return ok;
}

/** Put a failed/conflicted row back in the queue. */
export async function retryOutboxItem(id) {
  const item = await getOutboxItem(id);
  if (!item) return null;
  item.status = OUTBOX_STATUS.waiting;
  item.lastError = null;
  item.lastStatus = null;
  return updateOutboxItem(item);
}

export const discardOutboxItem = removeOutboxItem;

/** Rows stuck in `sending` after a crash/reload are nobody's — requeue them. */
export async function recoverStuckSending(userKey = currentUserKey()) {
  const rows = await listOutbox(userKey);
  let n = 0;
  for (const r of rows) {
    if (r.status === OUTBOX_STATUS.sending) {
      r.status = OUTBOX_STATUS.waiting;
      await dbPut(STORES.outbox, r);
      n += 1;
    }
  }
  if (n) notify('update');
  return n;
}
