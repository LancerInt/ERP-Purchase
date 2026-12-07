"""The offline PWA's custom headers survive a cross-origin preflight.

The frontend is served from Vercel and calls the API on Render. A browser
sends `Idempotency-Key` / `X-Offline-Replay` / `X-If-Updated-At` only if the
preflight response lists them; without that every queued write died in the
browser as a network error and was retried for ever.
"""
from django.test import TestCase, Client

ORIGIN = 'https://erp-purchase.vercel.app'


class CorsOfflineHeadersTests(TestCase):
    def test_preflight_allows_the_offline_headers(self):
        r = Client().options(
            '/api/inventory/movement-requests/',
            HTTP_ORIGIN=ORIGIN,
            HTTP_ACCESS_CONTROL_REQUEST_METHOD='POST',
            HTTP_ACCESS_CONTROL_REQUEST_HEADERS='idempotency-key,content-type,authorization',
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r['Access-Control-Allow-Origin'], ORIGIN)
        allowed = {h.strip().lower() for h in r['Access-Control-Allow-Headers'].split(',')}
        for header in ('idempotency-key', 'x-offline-replay', 'x-if-updated-at', 'authorization', 'content-type'):
            self.assertIn(header, allowed)

    def test_replayed_marker_is_exposed_to_the_app(self):
        r = Client().get('/healthz/', HTTP_ORIGIN=ORIGIN)
        self.assertIn('idempotent-replayed', r['Access-Control-Expose-Headers'].lower())
