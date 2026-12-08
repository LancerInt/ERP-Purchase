import { describe, it, expect, beforeEach } from 'vitest';
import { freshIndexedDb } from '../test/offlineUtils.js';
import { STORES, dbGet, dbPut, dbDelete, dbGetAll, dbCount, dbClear, dbDeleteWhere } from './db.js';
import { cacheKey, getCached, putCached, invalidateCached, pruneCache } from './readCache.js';

describe('offline IndexedDB store', () => {
  beforeEach(() => freshIndexedDb());

  it('round-trips rows through put / get / getAll / count / delete / clear', async () => {
    expect(await dbPut(STORES.outbox, { id: 'a', createdAt: 1, userKey: 'u' })).toBe(true);
    expect(await dbPut(STORES.outbox, { id: 'b', createdAt: 2, userKey: 'u' })).toBe(true);
    expect((await dbGet(STORES.outbox, 'a')).createdAt).toBe(1);
    expect(await dbCount(STORES.outbox)).toBe(2);
    expect((await dbGetAll(STORES.outbox)).map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(await dbDelete(STORES.outbox, 'a')).toBe(true);
    expect(await dbGet(STORES.outbox, 'a')).toBeUndefined();
    expect(await dbClear(STORES.outbox)).toBe(true);
    expect(await dbCount(STORES.outbox)).toBe(0);
  });

  it('deletes by predicate', async () => {
    await dbPut(STORES.responses, { key: 'k1', url: '/api/a/', savedAt: 1 });
    await dbPut(STORES.responses, { key: 'k2', url: '/api/b/', savedAt: 2 });
    expect(await dbDeleteWhere(STORES.responses, (r) => r.url === '/api/a/')).toBe(1);
    expect((await dbGetAll(STORES.responses)).map((r) => r.key)).toEqual(['k2']);
  });

  it('is fail-safe without IndexedDB', async () => {
    const saved = globalThis.indexedDB;
    globalThis.indexedDB = undefined;
    freshIndexedDb(); globalThis.indexedDB = undefined;
    expect(await dbGet(STORES.meta, 'x')).toBeUndefined();
    expect(await dbPut(STORES.meta, { key: 'x' })).toBe(false);
    expect(await dbGetAll(STORES.meta)).toEqual([]);
    globalThis.indexedDB = saved;
    freshIndexedDb();
  });
});

describe('read cache', () => {
  beforeEach(() => freshIndexedDb());

  it('stores per user and url, and invalidates by url prefix for that user only', async () => {
    await putCached({ key: cacheKey('arul', '/api/x/?page=1'), userKey: 'arul', url: '/api/x/?page=1', data: [1] });
    await putCached({ key: cacheKey('arul', '/api/x/2/'), userKey: 'arul', url: '/api/x/2/', data: { id: 2 } });
    await putCached({ key: cacheKey('arul', '/api/y/'), userKey: 'arul', url: '/api/y/', data: [3] });
    await putCached({ key: cacheKey('mala', '/api/x/'), userKey: 'mala', url: '/api/x/', data: [4] });

    expect((await getCached(cacheKey('arul', '/api/x/?page=1'))).data).toEqual([1]);
    expect(await getCached(cacheKey('mala', '/api/x/?page=1'))).toBeUndefined();

    expect(await invalidateCached('/api/x/', 'arul')).toBe(2);
    expect(await getCached(cacheKey('arul', '/api/x/2/'))).toBeUndefined();
    expect((await getCached(cacheKey('arul', '/api/y/'))).data).toEqual([3]);
    expect((await getCached(cacheKey('mala', '/api/x/'))).data).toEqual([4]);
  });

  it('prunes by age, then by count (oldest first)', async () => {
    const now = 1_000_000;
    for (let i = 0; i < 5; i++) {
      await putCached({ key: `k${i}`, userKey: 'u', url: `/api/${i}/`, data: i, savedAt: now - i * 1000 });
    }
    // k4 is 4s old → dropped by a 3.5s max age; then only the 2 newest survive.
    const removed = await pruneCache({ maxEntries: 2, maxAgeMs: 3500, now });
    expect(removed).toBe(3);
    const left = (await import('./db.js')).dbGetAll;
    expect((await left(STORES.responses)).map((r) => r.key).sort()).toEqual(['k0', 'k1']);
  });
});
