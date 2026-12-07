/**
 * Replaying the outbox: in order, with Idempotency-Key, removing what lands,
 * marking 4xx failed / 409 conflict, stopping on network loss or 401, and
 * dropping the cached list the record belongs to.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import apiClient, { setStore } from '../utils/api.js';
import {
  flushOutbox, flushIfPending, resourcePrefix, refreshOutboxCounts, getRetryState, _resetSyncForTests,
  BACKOFF_BASE_MS,
} from './sync.js';
import { listOutbox } from './outbox.js';
import { cacheKey, getCached, putCached } from './readCache.js';
import {
  freshIndexedDb, setOnLine, fakeStore, networkError, httpError, okResponse, signInAs,
} from '../test/offlineUtils.js';

let adapter;
let store;
const USER = 'arul@lancers.in';

async function queueThree() {
  setOnLine(false);
  const create = await apiClient.post('/api/inventory/movement-requests/', { movement_type: 'SHIFTING' },
    { offline: { queue: true, label: 'Stock Movement Request' } });
  const id = create.data.id;
  const fd = new FormData();
  fd.append('audio', new File(['voice'], 'note.webm', { type: 'audio/webm' }));
  await apiClient.post(`/api/inventory/movement-requests/${id}/upload-audio/`, fd,
    { headers: { 'Content-Type': 'multipart/form-data' }, offline: { queue: true, label: 'Voice note', clientId: false } });
  await apiClient.patch(`/api/inventory/movement-requests/${id}/`, { remarks: 'later' },
    { offline: { queue: true, label: 'Edit' } });
  setOnLine(true);
  return id;
}

beforeEach(() => {
  freshIndexedDb();
  localStorage.clear();
  signInAs(USER);
  store = fakeStore();
  setStore(store);
  adapter = vi.fn();
  apiClient.defaults.adapter = adapter;
  _resetSyncForTests();
});

describe('back-off after a failed pass', () => {
  it('waits longer after each server failure, and "Sync now" ignores the wait', async () => {
    await queueThree();
    adapter.mockImplementation(async (config) => { throw httpError(config, 503, { error: 'cold start' }); });
    expect((await flushOutbox()).stoppedBy).toBe('server');
    const s1 = getRetryState();
    expect(s1.consecutiveFailures).toBe(1);
    expect(s1.nextRetryAt).toBeGreaterThan(Date.now() + BACKOFF_BASE_MS - 2000);
    // The automatic pass respects the wait…
    expect(await flushIfPending()).toBeNull();
    expect(adapter).toHaveBeenCalledTimes(1);
    // …the manual one does not, and the wait doubles after a second failure.
    expect((await flushOutbox()).stoppedBy).toBe('server');
    expect(getRetryState().consecutiveFailures).toBe(2);
    expect(getRetryState().nextRetryAt).toBeGreaterThan(Date.now() + 2 * BACKOFF_BASE_MS - 2000);
    // A success clears it.
    adapter.mockImplementation(async (config) => okResponse(config, {}));
    expect((await flushIfPending({ ignoreBackoff: true })).sent).toBe(3);
    expect(getRetryState()).toMatchObject({ consecutiveFailures: 0, nextRetryAt: 0 });
  });
});

describe('flushOutbox', () => {
  it('replays oldest-first with the row id as Idempotency-Key and clears the queue', async () => {
    const clientId = await queueThree();
    const rowsBefore = await listOutbox();
    const listUrl = '/api/inventory/movement-requests/?page=1';
    await putCached({ key: cacheKey(USER, listUrl), userKey: USER, url: listUrl, data: { results: [] } });

    const seen = [];
    adapter.mockImplementation(async (config) => {
      seen.push({
        method: config.method.toUpperCase(),
        url: config.url,
        key: config.headers.get('Idempotency-Key'),
        replay: config.headers.get('X-Offline-Replay'),
        data: config.data,
      });
      return okResponse(config, { id: clientId, request_no: 'SMR-2026-00012' }, config.method === 'post' ? 201 : 200);
    });

    const result = await flushOutbox();
    expect(result).toEqual({ sent: 3, stoppedBy: null });
    expect(seen.map((s) => s.method)).toEqual(['POST', 'POST', 'PATCH']);
    expect(seen.map((s) => s.key)).toEqual(rowsBefore.map((r) => r.id));
    expect(seen.every((s) => s.replay === '1')).toBe(true);
    expect(JSON.parse(seen[0].data).id).toBe(clientId);
    expect(seen[1].url).toBe(`/api/inventory/movement-requests/${clientId}/upload-audio/`);
    expect(seen[1].data).toBeInstanceOf(FormData);
    expect(seen[1].data.get('audio').name).toBe('note.webm');
    expect(await listOutbox()).toEqual([]);
    // The cached list is dropped so it refetches with the real record.
    expect(await getCached(cacheKey(USER, listUrl))).toBeUndefined();
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/setOutboxCounts', payload: { pending: 0, failed: 0, conflicts: 0, total: 0 } });
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'offline/syncFinished', payload: expect.objectContaining({ error: null }) });
  });

  it('marks a 400 failed with the server reason, a 409 conflict, and carries on', async () => {
    await queueThree();
    adapter.mockImplementation(async (config) => {
      if (config.method === 'post' && !config.url.includes('upload-audio')) throw httpError(config, 400, { from_godown: ['This field is required.'] });
      if (config.method === 'patch') throw httpError(config, 409, { error: 'Changed by someone else since you loaded it.', status_code: 409 });
      return okResponse(config, {});
    });
    const result = await flushOutbox();
    expect(result).toEqual({ sent: 1, stoppedBy: null });
    const rows = await listOutbox();
    expect(rows.map((r) => [r.label, r.status])).toEqual([
      ['Stock Movement Request', 'failed'],
      ['Edit', 'conflict'],
    ]);
    expect(rows[0].lastError).toBe('This field is required.');
    expect(rows[0].lastStatus).toBe(400);
    expect(rows[1].lastError).toBe('Changed by someone else since you loaded it.');
  });

  it('stops on network loss and leaves the rest waiting, in order', async () => {
    await queueThree();
    let calls = 0;
    adapter.mockImplementation(async (config) => {
      calls += 1;
      if (calls === 2) throw networkError(config);
      return okResponse(config, {});
    });
    const result = await flushOutbox();
    expect(result).toEqual({ sent: 1, stoppedBy: 'offline' });
    const rows = await listOutbox();
    expect(rows.map((r) => [r.label, r.status])).toEqual([['Voice note', 'waiting'], ['Edit', 'waiting']]);
    // The row that got no answer says so; the untried one does not.
    expect(rows[0].lastError).toMatch(/No answer from the server/);
    expect(rows[1].lastError).toBeNull();
    // A network stop backs off like a server stop, and an automatic pass
    // never runs back-to-back with the previous one.
    expect(getRetryState().consecutiveFailures).toBe(1);
    expect(await flushIfPending()).toBeNull();
    expect(adapter).toHaveBeenCalledTimes(2);
  });

  it('never runs two automatic passes back-to-back, even after a success', async () => {
    await queueThree();
    adapter.mockImplementation(async (config) => okResponse(config, {}));
    expect((await flushIfPending({ ignoreBackoff: true })).sent).toBe(3);
    await queueThree();
    expect(await flushIfPending()).toBeNull();                       // within MIN_AUTO_GAP_MS of the last pass
    expect((await flushIfPending({ ignoreBackoff: true })).sent).toBe(3);   // manual / online event: immediate
  });

  it('stops on 401 so the session can be renewed first', async () => {
    store = fakeStore({ auth: { token: 'a', refreshToken: null } });   // nothing to refresh with → 401 bubbles
    setStore(store);
    await queueThree();
    adapter.mockImplementation(async (config) => { throw httpError(config, 401, { detail: 'expired' }); });
    const result = await flushOutbox();
    expect(result).toEqual({ sent: 0, stoppedBy: 'auth' });
    expect((await listOutbox()).every((r) => r.status === 'waiting')).toBe(true);
  });

  it('does nothing while the browser is offline', async () => {
    await queueThree();
    setOnLine(false);
    expect(await flushOutbox()).toEqual({ sent: 0, stoppedBy: 'offline' });
    expect(adapter).not.toHaveBeenCalled();
  });

  it('publishes counts', async () => {
    await queueThree();
    expect(await refreshOutboxCounts()).toEqual({ pending: 3, failed: 0, conflicts: 0, total: 3 });
  });
});

describe('resourcePrefix', () => {
  it('reduces any url to its collection', () => {
    expect(resourcePrefix('/api/inventory/movement-requests/abc/upload-audio/')).toBe('/api/inventory/movement-requests/');
    expect(resourcePrefix('/api/purchase/requests/')).toBe('/api/purchase/requests/');
    expect(resourcePrefix('/api/purchase/requests/x/add-line/?q=1')).toBe('/api/purchase/requests/');
    expect(resourcePrefix('/api/purchase/scan/upload/')).toBe('/api/purchase/scan/');
  });
});
