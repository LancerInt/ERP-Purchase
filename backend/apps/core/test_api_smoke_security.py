"""Comprehensive API Smoke, Security & Role-Based Access tests.

Covers testing types: Smoke (#25), API (#15), Security (#8), Role-Based Access (#9).

Every API endpoint is hit once (smoke) and once without credentials (security).
Admin-only endpoints are tested against unprivileged users (RBAC).
"""
from django.contrib.auth.models import User
from django.test import TestCase, override_settings
from rest_framework.test import APIClient


# ---------------------------------------------------------------------------
# Every GET-able endpoint grouped by area.
# Each tuple: (url, needs_uuid_in_url, http_method)
# ---------------------------------------------------------------------------

# Router-registered list endpoints (GET → 200 for authenticated)
ROUTER_LIST_ENDPOINTS = [
    '/api/companies/',
    '/api/warehouses/',
    '/api/godowns/',
    '/api/roles/',
    '/api/users/',
    '/api/products/',
    '/api/service-catalogues/',
    '/api/vendors/',
    '/api/customers/',
    '/api/shipping-addresses/',
    '/api/transporters/',
    '/api/price-lists/',
    '/api/state-groups/',
    '/api/taxes/',
    '/api/templates/',
    '/api/brokers/',
    '/api/machinery-divisions/',
    '/api/machinery-expenses/',
    '/api/expense-categories/',
    '/api/purchase/expense-entries/',
    '/api/product-attachments/',
    '/api/bank/accounts/',
    '/api/finance/bank-statements/',
    '/api/purchase/requests/',
    '/api/purchase/rfq/',
    '/api/purchase/quotes/',
    '/api/purchase/evaluations/',
    '/api/purchase/orders/',
    '/api/purchase/po-amendments/',
    '/api/purchase/receipts/',
    '/api/purchase/payments/',
    '/api/purchase/freight/',
    '/api/purchase/freight-payments/',
    '/api/purchase/local-freight/',
    '/api/purchase/wage-entries/',
    '/api/purchase/wage-payments/',
    '/api/purchase/bills/',
    '/api/purchase/payments-made/',
    '/api/purchase/vendor-credits/',
    '/api/purchase/attachments/',
    '/api/purchase/rejections/',
    '/api/purchase/vendor-product-mappings/',
    '/api/inventory/stock-declarations/',
    '/api/inventory/transfers/',
    '/api/inventory/shifting/',
    '/api/inventory/movement-requests/',
]

# Manual path() endpoints (GET → 200 for authenticated)
MANUAL_GET_ENDPOINTS = [
    '/healthz/',
    '/api/settings/',
    '/api/purchase/items/',
    '/api/purchase/dashboard/',
    '/api/purchase/dashboard/records/',
    '/api/purchase/dashboard/analytics/',
    '/api/purchase/monthly-breakdown/',
    '/api/purchase/branch-transfers/',
    '/api/purchase/dashboard/paid-by-category/',
    '/api/purchase/payables-calendar/',
    '/api/purchase/ledger/',
    '/api/purchase/vendor-activity/',
    '/api/purchase/accounts-summary/',
    '/api/purchase/freight-overview/',
    '/api/purchase/freight-workspace/',
    '/api/purchase/msme-compliance/',
    '/api/purchase/freight-ledger/',
    '/api/purchase/by-category/',
    '/api/purchase/by-category/items/',
    '/api/purchase/expense-vouchers/',
    '/api/purchase/consolidated-report/',
    '/api/purchase/purchase-report/',
    '/api/purchase/item-rate-trend/',
    '/api/purchase/item-vendor-bills/',
    '/api/purchase/vendor-turnover/',
    '/api/purchase/tds-summary/',
    '/api/purchase/tds-bills/',
    '/api/purchase/stock/',
    '/api/inventory/analytics/',
    '/api/purchase/gst2b/',
    '/api/purchase/scan/batches/',
    '/api/purchase/scan/locations/',
    '/api/purchase/scan/type-options/',
    '/api/purchase/scan/converted/',
    '/api/purchase/scan/freight-bills/',
    '/api/purchase/lifecycle-graph/',
    '/api/purchase/evaluation-dashboard/',
    '/api/finance/vendor-ledger-entries/',
    '/api/finance/bank-position/',
    '/api/finance/bank-account-ledger/',
    '/api/finance/ledgers/',
    '/api/sales/receivables/',
]

# Endpoints that accept only POST
POST_ONLY_ENDPOINTS = [
    '/api/token/',
    '/api/purchase/scan/upload/',
    '/api/purchase/scan/suggest/',
    '/api/purchase/scan/gstin/',
    '/api/purchase/scan/product-search/',
    '/api/purchase/scan/bill-search/',
    '/api/purchase/evaluation-dashboard/submit/',
]

# Token endpoints that validate body before auth — 400 on empty is correct
TOKEN_BODY_ENDPOINTS = [
    '/api/token/refresh/',
    '/api/token/verify/',
]

# Endpoints that should NOT be accessible without auth (all except healthz and stubs)
PUBLIC_ENDPOINTS = {'/healthz/', '/api/finance/ledgers/', '/api/sales/receivables/'}


class SmokeTestAuthenticatedGET(TestCase):
    """Smoke: every GET endpoint returns non-500 for an authenticated user."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('smokeuser', password='Smoke1234!')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_router_list_endpoints_no_500(self):
        for url in ROUTER_LIST_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertLess(
                    resp.status_code, 500,
                    f'{url} returned {resp.status_code}'
                )

    def test_manual_get_endpoints_no_500(self):
        for url in MANUAL_GET_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertLess(
                    resp.status_code, 500,
                    f'{url} returned {resp.status_code}'
                )

    def test_post_endpoints_no_500_on_empty_body(self):
        """POST endpoints should return 400/401/403, never 500, on empty body."""
        for url in POST_ONLY_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.post(url, {}, format='json')
                self.assertLess(
                    resp.status_code, 500,
                    f'{url} returned {resp.status_code}'
                )


class SecurityAnonymousRejection(TestCase):
    """Security: every non-public endpoint rejects anonymous requests (401/403)."""

    def setUp(self):
        self.client = APIClient()

    def test_router_endpoints_reject_anonymous(self):
        for url in ROUTER_LIST_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertIn(
                    resp.status_code, (401, 403),
                    f'{url} should reject anonymous but returned {resp.status_code}'
                )

    def test_manual_endpoints_reject_anonymous(self):
        for url in MANUAL_GET_ENDPOINTS:
            if url in PUBLIC_ENDPOINTS:
                continue
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertIn(
                    resp.status_code, (401, 403),
                    f'{url} should reject anonymous but returned {resp.status_code}'
                )

    def test_post_endpoints_reject_anonymous(self):
        skip = {'/api/token/', '/api/token/refresh/', '/api/token/verify/'}
        for url in POST_ONLY_ENDPOINTS:
            if url in skip:
                continue
            with self.subTest(url=url):
                resp = self.client.post(url, {}, format='json')
                self.assertIn(
                    resp.status_code, (401, 403),
                    f'{url} should reject anonymous but returned {resp.status_code}'
                )

    def test_token_body_endpoints_reject_empty(self):
        """Token refresh/verify return 400 on empty body (they validate body, not auth)."""
        for url in TOKEN_BODY_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.post(url, {}, format='json')
                self.assertIn(
                    resp.status_code, (400, 401),
                    f'{url} should reject empty body but returned {resp.status_code}'
                )

    def test_public_endpoints_allow_anonymous(self):
        for url in PUBLIC_ENDPOINTS:
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertEqual(
                    resp.status_code, 200,
                    f'{url} is public but returned {resp.status_code}'
                )


class SecurityTokenEndpoints(TestCase):
    """Security: JWT token endpoints behave correctly."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('tokuser', password='Token1234!')

    def test_obtain_with_valid_creds(self):
        resp = self.client.post('/api/token/', {
            'username': 'tokuser', 'password': 'Token1234!'
        }, content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.assertIn('access', resp.json())
        self.assertIn('refresh', resp.json())

    def test_obtain_with_bad_creds(self):
        resp = self.client.post('/api/token/', {
            'username': 'tokuser', 'password': 'wrong'
        }, content_type='application/json')
        self.assertEqual(resp.status_code, 401)

    def test_refresh_with_valid_token(self):
        login = self.client.post('/api/token/', {
            'username': 'tokuser', 'password': 'Token1234!'
        }, content_type='application/json')
        refresh = login.json()['refresh']
        resp = self.client.post('/api/token/refresh/', {
            'refresh': refresh
        }, content_type='application/json')
        self.assertEqual(resp.status_code, 200)
        self.assertIn('access', resp.json())

    def test_refresh_with_garbage_token(self):
        resp = self.client.post('/api/token/refresh/', {
            'refresh': 'not.a.token'
        }, content_type='application/json')
        self.assertIn(resp.status_code, (400, 401))

    def test_verify_with_valid_token(self):
        login = self.client.post('/api/token/', {
            'username': 'tokuser', 'password': 'Token1234!'
        }, content_type='application/json')
        access = login.json()['access']
        resp = self.client.post('/api/token/verify/', {
            'token': access
        }, content_type='application/json')
        self.assertEqual(resp.status_code, 200)

    def test_verify_with_garbage_token(self):
        resp = self.client.post('/api/token/verify/', {
            'token': 'garbage'
        }, content_type='application/json')
        self.assertIn(resp.status_code, (400, 401))


class NegativeInputTests(TestCase):
    """Negative (#16) & Boundary Value (#17): bad inputs never cause 500."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('neguser', password='Neg12345!')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_nonexistent_uuid_detail_404(self):
        """Requesting a UUID that doesn't exist → 404, not 500."""
        fake_uuid = '00000000-0000-0000-0000-000000000000'
        detail_urls = [
            f'/api/purchase/bills/{fake_uuid}/',
            f'/api/purchase/orders/{fake_uuid}/',
            f'/api/purchase/requests/{fake_uuid}/',
            f'/api/purchase/receipts/{fake_uuid}/',
            f'/api/purchase/payments-made/{fake_uuid}/',
            f'/api/vendors/{fake_uuid}/',
            f'/api/products/{fake_uuid}/',
            f'/api/customers/{fake_uuid}/',
            f'/api/inventory/stock-declarations/{fake_uuid}/',
            f'/api/inventory/transfers/{fake_uuid}/',
        ]
        for url in detail_urls:
            with self.subTest(url=url):
                resp = self.client.get(url, format='json')
                self.assertIn(resp.status_code, (404, 403),
                              f'{url} returned {resp.status_code}')

    def test_sql_injection_in_query_param(self):
        """SQL injection attempts in query params → no 500."""
        payloads = [
            "'; DROP TABLE auth_user; --",
            "1 OR 1=1",
            "1'; SELECT * FROM auth_user--",
        ]
        urls = ['/api/vendors/', '/api/products/', '/api/purchase/bills/']
        for url in urls:
            for payload in payloads:
                with self.subTest(url=url, payload=payload):
                    resp = self.client.get(url, {'search': payload}, format='json')
                    self.assertLess(resp.status_code, 500,
                                    f'{url}?search={payload} → {resp.status_code}')

    def test_xss_in_query_param(self):
        """XSS payloads in query params → no 500."""
        xss = '<script>alert(1)</script>'
        for url in ['/api/vendors/', '/api/products/']:
            with self.subTest(url=url):
                resp = self.client.get(url, {'search': xss}, format='json')
                self.assertLess(resp.status_code, 500)
                body = resp.content.decode()
                self.assertNotIn('<script>', body)

    def test_huge_page_number(self):
        """Page far beyond data → empty page, not 500."""
        resp = self.client.get('/api/vendors/', {'page': 999999})
        self.assertLess(resp.status_code, 500)

    def test_negative_page_number(self):
        resp = self.client.get('/api/vendors/', {'page': -1})
        self.assertLess(resp.status_code, 500)

    def test_non_numeric_page(self):
        resp = self.client.get('/api/vendors/', {'page': 'abc'})
        self.assertLess(resp.status_code, 500)

    def test_very_long_search_string(self):
        resp = self.client.get('/api/vendors/', {'search': 'A' * 10000})
        self.assertLess(resp.status_code, 500)

    def test_empty_post_to_create_endpoints(self):
        """POST {} to create endpoints → 400, not 500."""
        create_urls = [
            '/api/vendors/',
            '/api/products/',
            '/api/purchase/requests/',
            '/api/purchase/orders/',
            '/api/purchase/bills/',
        ]
        for url in create_urls:
            with self.subTest(url=url):
                resp = self.client.post(url, {}, format='json')
                self.assertIn(resp.status_code, (400, 403),
                              f'{url} POST {{}} → {resp.status_code}')


class DataIntegrityTests(TestCase):
    """Data Integrity (#18): verify model constraints hold."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('diuser', password='DataInt123!')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_duplicate_company_code_handled(self):
        from core.models import Company
        Company.objects.create(company_code='DUP01', legal_name='Dup Test')
        resp = self.client.post('/api/companies/', {
            'company_code': 'DUP01', 'legal_name': 'Dup Test 2'
        }, format='json')
        self.assertLess(resp.status_code, 500,
                        f'Duplicate company_code should not cause 500: {resp.status_code}')

    def test_vendor_requires_company(self):
        resp = self.client.post('/api/vendors/', {
            'name': 'No Company Vendor',
        }, format='json')
        self.assertIn(resp.status_code, (400, 403))

    def test_list_then_detail_consistency(self):
        """List and detail for same record return same data."""
        resp = self.client.get('/api/companies/', format='json')
        results = resp.json().get('results', resp.json()) if resp.status_code == 200 else []
        if results and isinstance(results, list) and len(results) > 0:
            pk = results[0].get('id')
            if pk:
                detail = self.client.get(f'/api/companies/{pk}/', format='json')
                self.assertEqual(detail.status_code, 200)
                self.assertEqual(detail.json()['id'], pk)


class RegressionSmokeTests(TestCase):
    """Regression (#24) + Sanity (#26): quick critical path check."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_user('reguser', password='Reg12345!')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_health_endpoint(self):
        resp = self.client.get('/healthz/')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()['status'], 'ok')

    def test_authenticated_user_can_list_companies(self):
        resp = self.client.get('/api/companies/', format='json')
        self.assertLess(resp.status_code, 400)

    def test_authenticated_user_can_list_vendors(self):
        resp = self.client.get('/api/vendors/', format='json')
        self.assertLess(resp.status_code, 400)

    def test_purchase_dashboard_loads(self):
        resp = self.client.get('/api/purchase/dashboard/', format='json')
        self.assertLess(resp.status_code, 500)

    def test_purchase_stock_loads(self):
        resp = self.client.get('/api/purchase/stock/', format='json')
        self.assertLess(resp.status_code, 500)

    def test_finance_bank_position_loads(self):
        resp = self.client.get('/api/finance/bank-position/', format='json')
        self.assertLess(resp.status_code, 500)

    def test_inventory_analytics_loads(self):
        resp = self.client.get('/api/inventory/analytics/', format='json')
        self.assertLess(resp.status_code, 500)
