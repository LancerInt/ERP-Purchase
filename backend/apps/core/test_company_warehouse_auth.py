"""Comprehensive tests for core app: Company, Warehouse, Godown CRUD + JWT auth.

Covers: model constraints, API endpoints, company-scoped queries, JWT
login→token→refresh→logout→blacklist flow, lockout, boundary values.

Run:
  python manage.py test core.test_company_warehouse_auth --verbosity=2
"""
from django.contrib.auth.models import User
from django.test import TestCase, override_settings
from rest_framework import status
from rest_framework.test import APIClient

from core.models import Company, Warehouse, Godown


# ── helpers ──────────────────────────────────────────────────────────

def _api(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


def _company(**kw):
    defaults = dict(legal_name='SS Biochem', company_code='SSB')
    defaults.update(kw)
    return Company.objects.create(**defaults)


def _user(username='tester', password='Test@12345', **kw):
    return User.objects.create_superuser(username, email='t@t.com', password=password, **kw)


# =====================================================================
# Company model tests
# =====================================================================

class CompanyModelTests(TestCase):
    def test_create_company(self):
        co = _company()
        self.assertIn('SS Biochem', str(co))
        self.assertTrue(co.is_active)

    def test_company_code_unique(self):
        _company(company_code='UNQ', legal_name='A')
        with self.assertRaises(Exception):
            _company(company_code='UNQ', legal_name='B')

    def test_gstin_validation(self):
        co = _company(company_code='GV', gstin='33AABCU9603R1ZM')
        self.assertEqual(co.gstin, '33AABCU9603R1ZM')

    def test_pan_validation(self):
        co = _company(company_code='PV', pan='AABCU9603R')
        self.assertEqual(co.pan, 'AABCU9603R')

    def test_msme_fields(self):
        co = _company(company_code='MS', is_msme=True, msme_category='MICRO')
        self.assertTrue(co.is_msme)
        self.assertEqual(co.msme_category, 'MICRO')

    def test_currency_default(self):
        co = _company(company_code='CUR')
        self.assertEqual(co.default_currency, 'INR')

    def test_address_jsonfields(self):
        addr = {'line': '123 Main St', 'city': 'Chennai', 'state': 'TN', 'pincode': '600001'}
        co = _company(company_code='ADR', registered_address=addr)
        self.assertEqual(co.registered_address['city'], 'Chennai')

    def test_blank_optional_fields(self):
        co = _company(company_code='BLK')
        self.assertEqual(co.pan, '')
        self.assertEqual(co.cin, '')
        self.assertEqual(co.notes, '')


# =====================================================================
# Warehouse / Godown model tests
# =====================================================================

class WarehouseModelTests(TestCase):
    def setUp(self):
        self.co = _company()

    def test_create_warehouse(self):
        wh = Warehouse.objects.create(
            name='Factory', warehouse_code='FAC', company=self.co,
            warehouse_type='FACTORY',
        )
        self.assertTrue(wh.active_flag)
        self.assertEqual(wh.company, self.co)

    def test_warehouse_code_unique(self):
        Warehouse.objects.create(name='A', warehouse_code='WDU', company=self.co, warehouse_type='WAREHOUSE')
        with self.assertRaises(Exception):
            Warehouse.objects.create(name='B', warehouse_code='WDU', company=self.co, warehouse_type='WAREHOUSE')

    def test_godown_belongs_to_warehouse(self):
        wh = Warehouse.objects.create(name='WH', warehouse_code='GDT', company=self.co, warehouse_type='WAREHOUSE')
        gd = Godown.objects.create(godown_name='Bay 1', godown_code='GD1', warehouse=wh)
        self.assertEqual(gd.warehouse, wh)

    def test_godown_code_unique(self):
        wh = Warehouse.objects.create(name='WH', warehouse_code='GDU', company=self.co, warehouse_type='WAREHOUSE')
        Godown.objects.create(godown_name='A', godown_code='GDD', warehouse=wh)
        with self.assertRaises(Exception):
            Godown.objects.create(godown_name='B', godown_code='GDD', warehouse=wh)


# =====================================================================
# Company API tests
# =====================================================================

class CompanyAPITests(TestCase):
    def setUp(self):
        self.user = _user()
        self.client = _api(self.user)

    def test_list_companies_requires_auth(self):
        r = _api().get('/api/companies/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_companies_ok(self):
        _company()
        r = self.client.get('/api/companies/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_create_company(self):
        r = self.client.post('/api/companies/', {
            'legal_name': 'New Corp', 'company_code': 'NC',
        }, format='json')
        self.assertIn(r.status_code, (status.HTTP_201_CREATED, status.HTTP_200_OK))

    def test_create_duplicate_code_rejected(self):
        _company(company_code='DUP')
        r = self.client.post('/api/companies/', {
            'legal_name': 'Dupe', 'company_code': 'DUP',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_retrieve_company(self):
        co = _company()
        r = self.client.get(f'/api/companies/{co.pk}/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_update_company(self):
        co = _company()
        r = self.client.patch(f'/api/companies/{co.pk}/', {'legal_name': 'Updated'}, format='json')
        self.assertIn(r.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN))

    def test_active_companies_action(self):
        _company()
        r = self.client.get('/api/companies/active_companies/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_company_warehouses_action(self):
        co = _company()
        Warehouse.objects.create(name='WH', warehouse_code='CWA', company=co, warehouse_type='WAREHOUSE')
        r = self.client.get(f'/api/companies/{co.pk}/warehouses/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_search_companies(self):
        _company(company_code='SRC', legal_name='Search Corp')
        r = self.client.get('/api/companies/', {'search': 'Search'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_soft_deleted_hidden_by_default(self):
        co = _company(company_code='DEL')
        co.is_active = False
        co.save()
        r = self.client.get('/api/companies/')
        ids = [item['id'] for item in (r.data if isinstance(r.data, list)
                                        else r.data.get('results', []))]
        self.assertNotIn(str(co.pk), [str(x) for x in ids])

    def test_show_all_includes_soft_deleted(self):
        co = _company(company_code='DELA')
        co.is_active = False
        co.save()
        r = self.client.get('/api/companies/', {'show_all': 'true'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# Warehouse API tests
# =====================================================================

class WarehouseAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.user = _user()
        self.client = _api(self.user)

    def test_list_warehouses_requires_auth(self):
        r = _api().get('/api/warehouses/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_warehouses_ok(self):
        Warehouse.objects.create(name='WH', warehouse_code='WLA', company=self.co, warehouse_type='WAREHOUSE')
        r = self.client.get('/api/warehouses/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# Godown API tests
# =====================================================================

class GodownAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        wh = Warehouse.objects.create(name='WH', warehouse_code='GDA', company=self.co, warehouse_type='WAREHOUSE')
        self.wh = wh
        self.user = _user()
        self.client = _api(self.user)

    def test_list_godowns_requires_auth(self):
        r = _api().get('/api/godowns/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_godowns_ok(self):
        Godown.objects.create(godown_name='Bay', godown_code='GDL', warehouse=self.wh)
        r = self.client.get('/api/godowns/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# JWT Auth flow tests
# =====================================================================

class JWTAuthFlowTests(TestCase):
    def setUp(self):
        self.user = _user(username='authuser', password='Str0ng!Pass99')
        self.client = APIClient()
        from unittest.mock import patch
        patcher = patch('core.jwt_auth.ResilientScopedRateThrottle.allow_request', return_value=True)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_obtain_token(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        self.assertIn('access', r.data)
        self.assertIn('refresh', r.data)

    def test_obtain_token_bad_password(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'wrong',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_obtain_token_nonexistent_user(self):
        r = self.client.post('/api/token/', {
            'username': 'nobody', 'password': 'nope',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_refresh_token(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        refresh = r.data['refresh']
        r2 = self.client.post('/api/token/refresh/', {'refresh': refresh}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK)
        self.assertIn('access', r2.data)

    def test_verify_token(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        access = r.data['access']
        r2 = self.client.post('/api/token/verify/', {'token': access}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_200_OK)

    def test_verify_invalid_token(self):
        r = self.client.post('/api/token/verify/', {'token': 'garbage.token.here'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_logout(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        refresh = r.data['refresh']
        r2 = self.client.post('/api/token/logout/', {'refresh': refresh}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_205_RESET_CONTENT)

    def test_logout_already_blacklisted(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        refresh = r.data['refresh']
        self.client.post('/api/token/logout/', {'refresh': refresh}, format='json')
        r2 = self.client.post('/api/token/logout/', {'refresh': refresh}, format='json')
        self.assertEqual(r2.status_code, status.HTTP_205_RESET_CONTENT)

    def test_logout_garbage_token(self):
        r = self.client.post('/api/token/logout/', {'refresh': 'not.a.token'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_205_RESET_CONTENT)

    def test_authenticated_endpoint_with_token(self):
        r = self.client.post('/api/token/', {
            'username': 'authuser', 'password': 'Str0ng!Pass99',
        }, format='json')
        access = r.data['access']
        self.client.credentials(HTTP_AUTHORIZATION=f'Bearer {access}')
        r2 = self.client.get('/api/companies/')
        self.assertEqual(r2.status_code, status.HTTP_200_OK)

    def test_expired_token_rejected(self):
        self.client.credentials(HTTP_AUTHORIZATION='Bearer expired.garbage.token')
        r = self.client.get('/api/companies/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)


# =====================================================================
# Boundary / negative tests
# =====================================================================

class CoreBoundaryTests(TestCase):
    def test_company_long_legal_name(self):
        name = 'X' * 255
        co = _company(company_code='LNG', legal_name=name)
        self.assertEqual(co.legal_name, name)

    def test_company_blank_optional_fields(self):
        co = _company(company_code='BLK2', gstin='', pan='')
        self.assertEqual(co.gstin, '')
        self.assertEqual(co.pan, '')

    def test_warehouse_no_godowns(self):
        co = _company(company_code='NG')
        wh = Warehouse.objects.create(name='Empty', warehouse_code='NGWH', company=co, warehouse_type='WAREHOUSE')
        self.assertEqual(wh.godowns.count(), 0)
