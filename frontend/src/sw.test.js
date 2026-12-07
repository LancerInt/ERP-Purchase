// @vitest-environment node
/**
 * The service worker's own logic, run against a fake worker scope:
 *   - the FIRST offline-capable worker on a device takes over at once
 *     (the previous push-only worker had no offline shell to lose); later
 *     builds wait for the "Reload" prompt;
 *   - a navigation whose shell cannot be served gets a clear "offline copy
 *     not ready" page instead of the browser's generic error;
 *   - SKIP_WAITING, Background Sync relay and Web Push handlers still work.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const captured = { navRoute: null };
vi.mock('workbox-precaching', () => ({
  precacheAndRoute: vi.fn(),
  cleanupOutdatedCaches: vi.fn(),
  createHandlerBoundToURL: vi.fn(() => async () => new Response('<html>shell</html>', { headers: { 'Content-Type': 'text/html' } })),
}));
vi.mock('workbox-routing', () => ({
  registerRoute: vi.fn(),
  NavigationRoute: class { constructor(handler, opts) { this.handler = handler; this.opts = opts; captured.navRoute = this; } },
}));
vi.mock('workbox-strategies', () => ({ CacheFirst: class {} }));
vi.mock('workbox-expiration', () => ({ ExpirationPlugin: class {} }));
vi.mock('workbox-core', () => ({ clientsClaim: vi.fn() }));

const handlers = {};
let metaStore;
function fakeScope() {
  metaStore = new Map();
  const cache = {
    match: async (k) => metaStore.get(k),
    put: async (k, v) => { metaStore.set(k, v); },
  };
  globalThis.caches = { open: async () => cache };
  globalThis.self = {
    addEventListener: (type, fn) => { handlers[type] = fn; },
    skipWaiting: vi.fn(async () => {}),
    registration: { showNotification: vi.fn(async () => {}) },
    clients: { matchAll: vi.fn(async () => []), openWindow: vi.fn(async () => {}), claim: vi.fn() },
    location: { origin: 'https://erp.example' },
  };
}
async function fire(type, extra = {}) {
  const waits = [];
  const event = { waitUntil: (p) => waits.push(p), ...extra };
  handlers[type](event);
  await Promise.all(waits);
  return event;
}

beforeEach(async () => {
  Object.keys(handlers).forEach((k) => delete handlers[k]);
  fakeScope();
  vi.resetModules();
  await import('./sw.js');
});

describe('first install vs later updates', () => {
  it('takes over immediately when no offline-capable worker ran on this device before', async () => {
    await fire('install');
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
    await fire('activate');
    expect(metaStore.size).toBe(1);   // flag written on activation
  });

  it('waits for the Reload prompt once an offline worker has been active here', async () => {
    await fire('activate');           // a previous offline worker left its flag
    self.skipWaiting.mockClear();
    await fire('install');
    expect(self.skipWaiting).not.toHaveBeenCalled();
    // …until the app says so.
    await fire('message', { data: { type: 'SKIP_WAITING' } });
    expect(self.skipWaiting).toHaveBeenCalledTimes(1);
  });
});

describe('precache', () => {
  it('serves icon links that carry a cache-busting ?v= from the precache', async () => {
    const { precacheAndRoute } = await import('workbox-precaching');
    const [, options] = precacheAndRoute.mock.calls.at(-1);
    expect(options.ignoreURLParametersMatching.some((re) => re.test('v'))).toBe(true);
    expect(options.ignoreURLParametersMatching.some((re) => re.test('page'))).toBe(false);   // real query strings still matter
  });
});

describe('navigations', () => {
  it('serves the precached shell and never touches API / media / admin paths', async () => {
    const res = await captured.navRoute.handler({});
    expect(await res.text()).toContain('shell');
    const blocked = ['/api/notifications/', '/media/x.png', '/admin/', '/django-admin/'];
    const allowed = ['/', '/outbox', '/inventory/stock-movement/new'];
    const denied = (p) => captured.navRoute.opts.denylist.some((re) => re.test(p));
    expect(blocked.map(denied)).toEqual([true, true, true, true]);
    expect(allowed.map(denied)).toEqual([false, false, false]);
  });

  it('answers with a clear "offline copy not ready" page when the shell cannot be served', async () => {
    const { createHandlerBoundToURL } = await import('workbox-precaching');
    createHandlerBoundToURL.mockReturnValueOnce(async () => { throw new Error('no-response'); });
    vi.resetModules();
    fakeScope();
    await import('./sw.js');
    const res = await captured.navRoute.handler({});
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toMatch(/text\/html/);
    expect(await res.text()).toContain('Offline copy not ready yet');
  });
});

describe('background sync and push', () => {
  it('asks open windows to flush the outbox on the lancer-outbox sync tag', async () => {
    const client = { postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValueOnce([client]);
    await fire('sync', { tag: 'lancer-outbox' });
    expect(client.postMessage).toHaveBeenCalledWith({ type: 'FLUSH_OUTBOX' });
    await fire('sync', { tag: 'something-else' });
    expect(client.postMessage).toHaveBeenCalledTimes(1);
  });

  it('shows a push notification and routes a tap into an open window', async () => {
    await fire('push', { data: { json: () => ({ title: 'PR approved', body: 'PR-0001', url: '/purchase/requests/x' }) } });
    expect(self.registration.showNotification).toHaveBeenCalledWith('PR approved', expect.objectContaining({ body: 'PR-0001', data: { url: '/purchase/requests/x' } }));
    const win = { focused: true, focus: vi.fn(async () => {}), postMessage: vi.fn() };
    self.clients.matchAll.mockResolvedValueOnce([win]);
    await fire('notificationclick', { notification: { close: vi.fn(), data: { url: '/purchase/requests/x' } } });
    expect(win.postMessage).toHaveBeenCalledWith({ type: 'NOTIFICATION_CLICK', url: '/purchase/requests/x' });
  });
});
