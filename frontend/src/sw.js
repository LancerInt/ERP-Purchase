/* Lancer ERP service worker — offline shell + Web Push.
 *
 * Built by vite-plugin-pwa (injectManifest): `self.__WB_MANIFEST` is replaced
 * at build time with every hashed asset the app ships, so the shell AND all
 * lazy page chunks are precached and the app opens with no network at all.
 *
 *   - navigations  → the precached index.html (React Router takes it from there)
 *   - /assets/*    → precached, served cache-first (hashed, immutable)
 *   - /media/*     → cache-first with expiry (uploaded photos / scans)
 *   - /api/*       → NEVER touched here. Data is cached per user by the app's
 *                    own IndexedDB read cache (src/offline), which also owns
 *                    the outbox of writes to replay.
 *
 * A new build is installed but WAITS (registerType: 'prompt'): the app shows
 * "Update ready — reload" and only then sends SKIP_WAITING, so a working user
 * is never switched to new code mid-form.
 */
import { precacheAndRoute, cleanupOutdatedCaches, createHandlerBoundToURL } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { clientsClaim } from 'workbox-core';

clientsClaim();
cleanupOutdatedCaches();
// `?v=…` on icon links only busts the browser's favicon cache — serve the
// precached file for it (online and offline) instead of falling through.
precacheAndRoute(self.__WB_MANIFEST || [], {
  ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^v$/],
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// ── First offline-capable worker takes over at once ─────────────────────
// A device that enabled push earlier still has the OLD push-only worker
// (no fetch handler) in control. In 'prompt' mode the new worker would sit
// in "waiting" until every tab of the old one closes — on Android that can
// be never, so the phone keeps showing the browser's offline page. There is
// nothing to protect in that old worker, so the first offline-capable build
// activates immediately; from then on a flag in a tiny cache makes every
// later build wait for the "Reload" prompt as designed.
const META_CACHE = 'lancer-offline-meta';
const SHELL_FLAG = '/__lancer_offline_shell__';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(META_CACHE);
      if (!(await cache.match(SHELL_FLAG))) await self.skipWaiting();
    } catch (_e) { /* no Cache API → behave like an ordinary update */ }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(META_CACHE);
      await cache.put(SHELL_FLAG, new Response('1'));
    } catch (_e) { /* ignore */ }
  })());
});

// ── SPA navigations → the precached shell. API, media and Django admin never.
// If the shell cannot be served (the first download never finished and the
// network is gone too) answer with a plain page that says what to do, rather
// than the browser's generic "You're offline".
const OFFLINE_NOT_READY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Lancer ERP</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;
font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;text-align:center}
h1{font-size:20px;margin:0 0 8px}p{color:#475569;max-width:28rem;line-height:1.5;margin:0 auto}
button{margin-top:18px;padding:10px 18px;border:0;border-radius:8px;background:#0f766e;color:#fff;font-weight:600;font-size:14px}</style>
</head><body><div><h1>Offline copy not ready yet</h1>
<p>Open the ERP once while you have internet and wait for the message “Offline copy saved”. After that it opens without internet.</p>
<button onclick="location.reload()">Try again</button></div></body></html>`;

const shellHandler = createHandlerBoundToURL('index.html');
registerRoute(new NavigationRoute(async (params) => {
  try {
    return await shellHandler(params);
  } catch (_e) {
    return new Response(OFFLINE_NOT_READY_HTML, {
      status: 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}, {
  denylist: [/^\/api\//, /^\/media\//, /^\/admin\//, /^\/django-admin\//, /^\/static\//],
}));

// Same-origin uploaded media: cache-first, bounded.
registerRoute(
  ({ url, request }) => url.origin === self.location.origin
    && url.pathname.startsWith('/media/') && request.method === 'GET',
  new CacheFirst({
    cacheName: 'lancer-media',
    plugins: [new ExpirationPlugin({ maxEntries: 300, maxAgeSeconds: 30 * 24 * 60 * 60 })],
  }),
);

// Background Sync (Chrome / Android): when the network returns while the app
// is closed, ask any open window to flush the outbox. The tokens live in the
// page, not here, so the page does the sending.
self.addEventListener('sync', (event) => {
  if (event.tag !== 'lancer-outbox') return;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((all) => all.forEach((c) => c.postMessage({ type: 'FLUSH_OUTBOX' }))),
  );
});

// ── Web Push (unchanged behaviour from the previous push-only worker) ─────
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const title = data.title || 'Lancer ERP';
  const options = {
    body: data.body || '',
    icon: '/pwa-192.png',
    badge: '/pwa-192.png',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    data: { url: data.url || '/' },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || '/';
  // Absolute form for openWindow; the in-app listener routes the relative path.
  const absolute = new URL(raw, self.location.origin).href;
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Prefer an already-open window: focus it and ask the SPA to route there.
    // (client.navigate() is unreliable on mobile — it throws when the window
    // isn't controlled, leaving the app on its current page; postMessage +
    // react-router navigation works everywhere with no reload.)
    const chosen = all.find((c) => c.focused) || all.find((c) => c.visibilityState === 'visible') || all[0];
    if (chosen && 'focus' in chosen) {
      try { await chosen.focus(); } catch (_e) { /* focus may be disallowed */ }
      chosen.postMessage({ type: 'NOTIFICATION_CLICK', url: raw });
      return;
    }
    if (self.clients.openWindow) return self.clients.openWindow(absolute);
    return undefined;
  })());
});
