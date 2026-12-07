/**
 * The API client in offline mode:
 *   - every live 200 GET is remembered per user;
 *   - a GET whose network fails (or while the browser is offline) is answered
 *     from that memory, flagged fromCache, or fails as ERR_OFFLINE;
 *   - a write marked offline:{queue} is stored in the outbox and answered 202
 *     with a client id; any other write fails fast with "needs internet";
 *   - a token refresh that cannot reach the server does NOT log the user out.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import axios from 'axios';
import apiClient, { setStore, getErrorMessage } from './api.js';
import { getApiErrorMessage } from './formHelpers.js';
import { cacheKey, getCached, putCached } from '../offline/readCache.js';
import { listOutbox } from '../offline/outbox.js';
import { OFFLINE_READ_MESSAGE, SLOW_READ_MESSAGE } from '../offline/netState.js';
import {
  freshIndexedDb, setOnLine, fakeStore, networkError, timeoutError, httpError, okResponse, signInAs,
} from '../test/offlineUtils.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

let adapter;
let store;

beforeEach(() => {
  freshIndexedDb();
  localStorage.clear();
  sessionStorage.clear();
  setOnLine(true);
  signInAs('Arul@Lancers.in');
  store = fakeStore();
  setStore(store);
  adapter = vi.fn();
  apiClient.defaults.adapter = adapter;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('read cache', () => {
  it('remembers a live 200 GET under the user + url-with-query key', async () => {
    adapter.mockImplementation(async (config) => okResponse(config, { results: [{ id: 1 }] }));
    const res = await apiClient.get('/api/inventory/movement-requests/', { params: { page: 1, page_size: 50 } });
    expect(res.status).toBe(200);
    expect(res.fromCache).toBeUndefined();
    await new Promise((r) => setTimeout(r, 10));   // cache write is fire-and-forget
    const entry = await getCached(cacheKey('arul@lancers.in', '/api/inventory/movement-requests/?page=1&page_size=50'));
    expect(entry.data).toEqual({ results: [{ id: 1 }] });
  });

  it('answers a GET from the cache when the network fails, and marks the app offline', async () => {
    const url = '/api/purchase/items/?warehouse=W1';
    await putCached({ key: cacheKey('arul@lancers.in', url), userKey: 'arul@lancers.in', url, data: [{ item_id: 'p1', current_stock: '850' }], savedAt: 123456 });
    adapter.mockImplementation(async (config) => { throw networkError(config); });

    const res = await apiClient.get(url);
    expect(res.fromCache).toBe(true);
    expect(res.cachedAt).toBe(123456);
    expect(res.data[0].current_stock).toBe('850');
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/setOnline', payload: expect.objectContaining({ online: false, reason: 'server' }) });
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/cacheServed', payload: 123456 });
  });

  it('rejects as ERR_OFFLINE when nothing is cached, with a plain-language message', async () => {
    adapter.mockImplementation(async (config) => { throw networkError(config); });
    const err = await apiClient.get('/api/purchase/requests/').catch((e) => e);
    expect(err.isOffline).toBe(true);
    expect(err.code).toBe('ERR_OFFLINE');
    expect(getErrorMessage(err)).toBe(OFFLINE_READ_MESSAGE);
    expect(getApiErrorMessage(err)).toBe(OFFLINE_READ_MESSAGE);
  });

  it('never serves another user\'s cache', async () => {
    const url = '/api/notifications/';
    await putCached({ key: cacheKey('someone.else', url), userKey: 'someone.else', url, data: { results: ['secret'] } });
    adapter.mockImplementation(async (config) => { throw networkError(config); });
    const err = await apiClient.get(url).catch((e) => e);
    expect(err.isOffline).toBe(true);
  });

  it('skips the network entirely while the browser reports offline', async () => {
    setOnLine(false);
    const url = '/api/rbac/my-permissions/';
    await putCached({ key: cacheKey('arul@lancers.in', url), userKey: 'arul@lancers.in', url, data: { permissions: [], role: 'Warehouse Manager' } });
    const res = await apiClient.get(url);
    expect(res.fromCache).toBe(true);
    expect(res.data.role).toBe('Warehouse Manager');
    expect(adapter).not.toHaveBeenCalled();
  });

  it('marks the app online again on the next live response', async () => {
    store.getState().offline.online = false;
    adapter.mockImplementation(async (config) => okResponse(config, {}));
    await apiClient.get('/api/companies/');
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/setOnline', payload: expect.objectContaining({ online: true }) });
  });
});

describe('writes while offline', () => {
  it('fails fast with "needs internet" for an unmarked write (approvals etc.)', async () => {
    setOnLine(false);
    const err = await apiClient.post('/api/purchase/requests/abc/approve/', {}).catch((e) => e);
    expect(adapter).not.toHaveBeenCalled();
    expect(err.isOffline).toBe(true);
    expect(err.needsInternet).toBe(true);
    expect(getApiErrorMessage(err)).toMatch(/needs an internet connection/);
    expect(await listOutbox()).toEqual([]);
  });

  it('queues a marked create with a client id and answers 202', async () => {
    setOnLine(false);
    const res = await apiClient.post('/api/inventory/movement-requests/', { movement_type: 'SHIFTING', products: [] },
      { offline: { queue: true, label: 'Stock Movement Request', kind: 'movement-request' } });
    expect(adapter).not.toHaveBeenCalled();
    expect(res.status).toBe(202);
    expect(res.offlineQueued).toBe(true);
    expect(res.data.id).toMatch(UUID_RE);
    expect(res.data._offline).toBe(true);

    const rows = await listOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(res.data._outboxId);
    expect(rows[0].status).toBe('waiting');
    expect(rows[0].method).toBe('POST');
    expect(rows[0].label).toBe('Stock Movement Request');
    expect(rows[0].clientId).toBe(res.data.id);
    expect(rows[0].body).toEqual({ kind: 'json', value: { movement_type: 'SHIFTING', products: [], id: res.data.id } });
    expect(rows[0].headers.Authorization).toBeUndefined();
  });

  it('queues a marked write when the network fails mid-flight too', async () => {
    adapter.mockImplementation(async (config) => { throw networkError(config); });
    const res = await apiClient.patch('/api/purchase/requests/abc/', { notes: 'x' },
      { offline: { queue: true, label: 'PR edit' } });
    expect(res.status).toBe(202);
    const rows = await listOutbox();
    expect(rows).toHaveLength(1);
    expect(rows[0].method).toBe('PATCH');
    expect(rows[0].clientId).toBeNull();
    expect(rows[0].body.value).toEqual({ notes: 'x' });
  });

  it('keeps file uploads: FormData parts are stored with their bytes', async () => {
    setOnLine(false);
    const fd = new FormData();
    fd.append('company', 'C1');
    fd.append('files', new File(['%PDF-1.4 hello'], 'bill.pdf', { type: 'application/pdf' }));
    const res = await apiClient.post('/api/purchase/scan/upload/', fd,
      { headers: { 'Content-Type': 'multipart/form-data' }, offline: { queue: true, label: 'Scan upload', clientId: false } });
    expect(res.status).toBe(202);
    const [row] = await listOutbox();
    expect(row.body.kind).toBe('form');
    expect(row.body.parts[0]).toEqual({ name: 'company', value: 'C1' });
    expect(row.body.parts[1].filename).toBe('bill.pdf');
    expect(new TextDecoder().decode(row.body.parts[1].bytes)).toBe('%PDF-1.4 hello');
    expect(row.headers['Content-Type']).toBeUndefined();
  });
});

describe('a link too slow to answer (timeouts)', () => {
  it('serves a GET from the cache and reports the connection as slow', async () => {
    const url = '/api/purchase/stock/?as_of=2026-10-31&company=C1';
    await putCached({ key: cacheKey('arul@lancers.in', url), userKey: 'arul@lancers.in', url, data: { items: [{ warehouse_id: 'W1', warehouse: 'TVP' }] }, savedAt: 777 });
    adapter.mockImplementation(async (config) => { throw timeoutError(config); });
    const res = await apiClient.get(url);
    expect(res.fromCache).toBe(true);
    expect(res.data.items[0].warehouse).toBe('TVP');
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/setOnline', payload: expect.objectContaining({ online: false, reason: 'slow' }) });
  });

  it('says so plainly when a GET times out and nothing is saved yet', async () => {
    adapter.mockImplementation(async (config) => { throw timeoutError(config); });
    const err = await apiClient.get('/api/purchase/orders/').catch((e) => e);
    expect(err.isOffline).toBe(true);
    expect(getApiErrorMessage(err)).toBe(SLOW_READ_MESSAGE);
  });

  it('sends the Idempotency-Key and client id on the LIVE attempt, and a timeout queues the same request', async () => {
    let seenKey; let seenBody;
    adapter.mockImplementation(async (config) => {
      seenKey = config.headers.get('Idempotency-Key');
      seenBody = JSON.parse(config.data);
      throw timeoutError(config);
    });
    const res = await apiClient.post('/api/inventory/movement-requests/', { movement_type: 'SHIFTING' },
      { offline: { queue: true, label: 'Stock Movement Request' } });
    expect(seenKey).toMatch(UUID_RE);
    expect(seenBody.id).toMatch(UUID_RE);
    expect(res.status).toBe(202);
    const [row] = await listOutbox();
    expect(row.id).toBe(seenKey);                 // replay will reuse the very same key…
    expect(row.body.value).toEqual(seenBody);     // …and the very same body (server fingerprint matches)
    expect(row.clientId).toBe(seenBody.id);
    expect(res.data.id).toBe(seenBody.id);
  });

  it('does not queue or mark offline an unmarked write that times out (approvals)', async () => {
    adapter.mockImplementation(async (config) => { throw timeoutError(config); });
    const err = await apiClient.post('/api/purchase/requests/abc/approve/', {}).catch((e) => e);
    expect(err.code).toBe('ECONNABORTED');
    expect(err.isOffline).toBeUndefined();
    expect(await listOutbox()).toEqual([]);
    expect(store.dispatch).not.toHaveBeenCalledWith({ type: 'offline/setOnline', payload: expect.objectContaining({ online: false }) });
  });

  it('a live queueable create that succeeds is not queued and still carried the key', async () => {
    let seenKey;
    adapter.mockImplementation(async (config) => { seenKey = config.headers.get('Idempotency-Key'); return okResponse(config, { id: 'srv', request_no: 'SMR-2026-00001' }, 201); });
    const res = await apiClient.post('/api/inventory/movement-requests/', { movement_type: 'SHIFTING' },
      { offline: { queue: true, label: 'Stock Movement Request' } });
    expect(res.status).toBe(201);
    expect(seenKey).toMatch(UUID_RE);
    expect(await listOutbox()).toEqual([]);
  });
});

describe('session survives a refresh that cannot reach the server', () => {
  it('does not log out on a network failure during refresh', async () => {
    adapter.mockImplementation(async (config) => { throw httpError(config, 401, { detail: 'expired' }); });
    const postSpy = vi.spyOn(axios, 'post').mockRejectedValue(networkError({}));

    const err = await apiClient.get('/api/companies/').catch((e) => e);
    expect(postSpy).toHaveBeenCalledWith(expect.stringMatching(/\/api\/token\/refresh\/$/), { refresh: 'refresh-1' }, expect.any(Object));
    expect(err.isOffline).toBe(true);
    expect(store.dispatch).not.toHaveBeenCalledWith({ type: 'auth/logout' });
    expect(localStorage.getItem('refreshToken')).toBe('refresh-1');
  });

  it('still logs out when the server itself rejects the refresh', async () => {
    adapter.mockImplementation(async (config) => { throw httpError(config, 401, { detail: 'expired' }); });
    vi.spyOn(axios, 'post').mockRejectedValue(httpError({}, 401, { detail: 'blacklisted' }));

    await apiClient.get('/api/companies/').catch(() => {});
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'auth/logout' });
    expect(localStorage.getItem('refreshToken')).toBeNull();
  });
});
