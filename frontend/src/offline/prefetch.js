/**
 * "Prepare for offline" — while online, quietly fetch what the offline forms
 * need so the read cache already holds it when the network goes.
 *
 * Every url here is requested EXACTLY the way the pages request it (useLookup
 * adds `?page_size=1000&page=1`), because the read cache is keyed on the full
 * url with its query string.
 *
 * Covered: companies → their warehouses → their godowns; the item catalogue
 * with stock for every warehouse and for up to MAX_GODOWN_CATALOGUES godowns
 * (the Movement Request / PR forms ask for exactly these); vendors and
 * transporters; permissions and notifications. Runs after sign-in, when the
 * network comes back, and every 30 minutes. Failures are silent.
 */
import apiClient from '../utils/api.js';
import { browserOffline } from './netState.js';
import { STORES, dbPut } from './db.js';

export const LOOKUP_PARAMS = Object.freeze({ page_size: 1000, page: 1 });
export const MAX_GODOWN_CATALOGUES = 25;
export const MAX_PAGES = 20;
export const PREFETCH_INTERVAL_MS = 30 * 60 * 1000;
export const EXTRA_LOOKUPS = ['/api/vendors/', '/api/transporters/'];

let lastRun = 0;
let running = false;

function rowsOf(res) {
  const d = res?.data;
  return d?.results || (Array.isArray(d) ? d : []);
}

export async function prefetchForOffline({ force = false, now = Date.now() } = {}) {
  if (browserOffline()) return { skipped: 'offline', requested: [] };
  if (running) return { skipped: 'running', requested: [] };
  if (!force && now - lastRun < PREFETCH_INTERVAL_MS) return { skipped: 'recent', requested: [] };
  running = true;
  lastRun = now;
  const requested = [];

  const get = async (url, params) => {
    const qs = params ? new URLSearchParams(params).toString() : '';
    requested.push(qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url);
    try {
      return await apiClient.get(url, { params, timeout: 60000 });
    } catch {
      return null;
    }
  };

  // A lookup walks every page the way useLookup does.
  const lookup = async (url) => {
    const first = await get(url, LOOKUP_PARAMS);
    const rows = rowsOf(first);
    const count = first?.data?.count || 0;
    if (first?.data?.next && rows.length > 0) {
      const pages = Math.min(MAX_PAGES, Math.ceil(count / rows.length));
      for (let p = 2; p <= pages; p += 1) {
        rows.push(...rowsOf(await get(url, { ...LOOKUP_PARAMS, page: p })));
      }
    }
    return rows;
  };

  try {
    await get('/api/rbac/my-permissions/');
    await get('/api/notifications/');

    const companies = await lookup('/api/companies/');
    const warehouses = [];
    for (const c of companies) warehouses.push(...(await lookup(`/api/warehouses/?company=${c.id}`)));
    const godowns = [];
    for (const w of warehouses) {
      godowns.push(...(await lookup(`/api/godowns/?warehouse=${w.id}`)).map((g) => ({ ...g, _warehouse: w.id })));
    }

    await lookup('/api/purchase/items/');
    for (const w of warehouses) await lookup(`/api/purchase/items/?warehouse=${w.id}`);
    for (const g of godowns.slice(0, MAX_GODOWN_CATALOGUES)) {
      await lookup(`/api/purchase/items/?warehouse=${g._warehouse}&godown=${g.id}`);
    }
    for (const url of EXTRA_LOOKUPS) await lookup(url);

    await dbPut(STORES.meta, { key: 'prefetch', at: now, requested: requested.length });
  } finally {
    running = false;
  }
  return { skipped: null, requested };
}

/** Wire the triggers: after sign-in, on reconnect, every 30 minutes. Returns a stop fn. */
export function startPrefetch(store) {
  const kick = (delay) => setTimeout(() => {
    const s = store.getState();
    if (s.auth?.isAuthenticated && s.offline?.online !== false) prefetchForOffline().catch(() => {});
  }, delay);

  let wasAuthed = !!store.getState().auth?.isAuthenticated;
  const unsubscribe = store.subscribe(() => {
    const authed = !!store.getState().auth?.isAuthenticated;
    if (authed && !wasAuthed) kick(5000);
    wasAuthed = authed;
  });
  const onOnline = () => kick(3000);
  window.addEventListener('online', onOnline);
  const first = kick(8000);
  const timer = setInterval(() => kick(0), PREFETCH_INTERVAL_MS);
  return () => {
    unsubscribe();
    window.removeEventListener('online', onOnline);
    clearTimeout(first);
    clearInterval(timer);
  };
}

export function _resetPrefetchForTests() {
  lastRun = 0;
  running = false;
}
