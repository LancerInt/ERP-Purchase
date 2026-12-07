import { describe, it, expect, beforeEach, vi } from 'vitest';
import apiClient, { setStore } from '../utils/api.js';
import { prefetchForOffline, _resetPrefetchForTests } from './prefetch.js';
import { cacheKey, getCached } from './readCache.js';
import { freshIndexedDb, setOnLine, fakeStore, okResponse, signInAs } from '../test/offlineUtils.js';

const USER = 'arul@lancers.in';

beforeEach(() => {
  freshIndexedDb();
  localStorage.clear();
  signInAs(USER);
  setOnLine(true);
  setStore(fakeStore());
  _resetPrefetchForTests();
  apiClient.defaults.adapter = vi.fn(async (config) => {
    const url = config.url;
    const list = (results) => okResponse(config, { count: results.length, next: null, results });
    if (url === '/api/companies/') return list([{ id: 'C1' }]);
    if (url === '/api/warehouses/?company=C1') return list([{ id: 'W1' }, { id: 'W2' }]);
    if (url === '/api/godowns/?warehouse=W1') return list([{ id: 'G1' }, { id: 'G2' }]);
    if (url === '/api/godowns/?warehouse=W2') return list([]);
    return list([]);
  });
});

describe('prefetchForOffline', () => {
  it('requests every lookup exactly as the forms do and fills the read cache', async () => {
    const { skipped, requested } = await prefetchForOffline({ force: true });
    expect(skipped).toBeNull();
    expect(requested).toEqual(expect.arrayContaining([
      '/api/rbac/my-permissions/',
      '/api/notifications/',
      '/api/companies/?page_size=1000&page=1',
      '/api/warehouses/?company=C1&page_size=1000&page=1',
      '/api/godowns/?warehouse=W1&page_size=1000&page=1',
      '/api/godowns/?warehouse=W2&page_size=1000&page=1',
      '/api/purchase/items/?page_size=1000&page=1',
      '/api/purchase/items/?warehouse=W1&page_size=1000&page=1',
      '/api/purchase/items/?warehouse=W2&page_size=1000&page=1',
      '/api/purchase/items/?warehouse=W1&godown=G1&page_size=1000&page=1',
      '/api/purchase/items/?warehouse=W1&godown=G2&page_size=1000&page=1',
      '/api/vendors/?page_size=1000&page=1',
      '/api/transporters/?page_size=1000&page=1',
    ]));
    await new Promise((r) => setTimeout(r, 20));
    // Same key the Movement Request form's useLookup will ask for while offline.
    const entry = await getCached(cacheKey(USER, '/api/purchase/items/?warehouse=W1&godown=G1&page_size=1000&page=1'));
    expect(entry).toBeDefined();
    expect(entry.data.results).toEqual([]);
  });

  it('skips while offline and throttles repeat runs', async () => {
    setOnLine(false);
    expect((await prefetchForOffline({ force: true })).skipped).toBe('offline');
    setOnLine(true);
    expect((await prefetchForOffline({ force: true, now: 1000 })).skipped).toBeNull();
    expect((await prefetchForOffline({ now: 2000 })).skipped).toBe('recent');
    expect((await prefetchForOffline({ now: 1000 + 31 * 60 * 1000 })).skipped).toBeNull();
  });
});
