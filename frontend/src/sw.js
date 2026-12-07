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
precacheAndRoute(self.__WB_MANIFEST || []);

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// SPA navigations → the precached shell. API, media and Django admin never.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), {
  denylist: [/^\/api\//, /^\/media\//, /^\/admin\//, /^\/static\//],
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
