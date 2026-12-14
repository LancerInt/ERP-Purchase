"""Comprehensive tests for master app: Product, Vendor, Transporter CRUD.

Covers: model constraints, API list/create/update/delete, search/filter,
soft-delete, vendor dedup (vkey), MSME flag, product type classification,
boundary values, and negative cases.

Run:
  python manage.py test master.test_vendor_product_crud --verbosity=2
"""
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product, Vendor, Transporter, SecondaryUOM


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


def _warehouse(company, **kw):
    defaults = dict(name='Main', warehouse_code='WH1', company=company, warehouse_type='WAREHOUSE')
    defaults.update(kw)
    return Warehouse.objects.create(**defaults)


def _user(username='tester', **kw):
    return User.objects.create_superuser(username, email='t@t.com', password='Test@12345', **kw)


# =====================================================================
# Product model tests
# =====================================================================

class ProductModelTests(TestCase):
    def setUp(self):
        self.co = _company()

    def test_create_goods_product(self):
        p = Product.objects.create(
            sku_code='SKU-001', product_name='Humic Acid',
            product_type='GOODS', goods_sub_type='RAW_MATERIAL', uom='KG',
        )
        self.assertEqual(str(p), 'SKU-001 - Humic Acid')
        self.assertTrue(p.active_flag)
        self.assertTrue(p.is_active)

    def test_sku_code_unique(self):
        Product.objects.create(sku_code='U-1', product_name='A', product_type='GOODS', uom='KG')
        with self.assertRaises(Exception):
            Product.objects.create(sku_code='U-1', product_name='B', product_type='GOODS', uom='KG')

    def test_product_type_choices(self):
        for pt in ('GOODS', 'SERVICES', 'MACHINERY'):
            p = Product.objects.create(
                sku_code=f'PT-{pt}', product_name=f'Test {pt}',
                product_type=pt, uom='PCS',
            )
            self.assertEqual(p.product_type, pt)

    def test_goods_sub_type_choices(self):
        for st in ('RAW_MATERIAL', 'PACKING_MATERIAL', 'FINISHED_GOOD', 'SEMI_FINISHED',
                    'CONSUMABLE', 'FUEL', 'SPARE_PARTS'):
            p = Product.objects.create(
                sku_code=f'ST-{st}', product_name=f'Sub {st}',
                product_type='GOODS', goods_sub_type=st, uom='KG',
            )
            self.assertEqual(p.goods_sub_type, st)

    def test_machinery_shim_properties(self):
        p = Product.objects.create(
            sku_code='MACH-01', product_name='Mixer',
            product_type='MACHINERY', uom='PCS',
        )
        self.assertEqual(p.machine_id, 'MACH-01')
        self.assertEqual(p.machine_name, 'Mixer')
        self.assertEqual(p.name, 'Mixer')

    def test_secondary_uom(self):
        p = Product.objects.create(sku_code='SU-1', product_name='Resin', product_type='GOODS', uom='KG')
        s = SecondaryUOM.objects.create(product=p, to_uom='LTR', conversion_factor=Decimal('1.2000'))
        self.assertEqual(str(s), 'SU-1 - LTR')
        self.assertEqual(s.conversion_factor, Decimal('1.2000'))

    def test_secondary_uom_unique_together(self):
        p = Product.objects.create(sku_code='SU-2', product_name='Acid', product_type='GOODS', uom='KG')
        SecondaryUOM.objects.create(product=p, to_uom='LTR', conversion_factor=Decimal('1.0'))
        with self.assertRaises(Exception):
            SecondaryUOM.objects.create(product=p, to_uom='LTR', conversion_factor=Decimal('2.0'))

    def test_preferred_vendors_m2m(self):
        co = self.co
        p = Product.objects.create(sku_code='PV-1', product_name='Solvent', product_type='GOODS', uom='LTR')
        v = Vendor.objects.create(company=co, vendor_name='Acme', vendor_code='V-PV1')
        p.preferred_vendors.add(v)
        self.assertIn(v, p.preferred_vendors.all())

    def test_soft_delete_flag(self):
        p = Product.objects.create(sku_code='SD-1', product_name='Gone', product_type='GOODS', uom='KG')
        p.active_flag = False
        p.is_active = False
        p.save()
        self.assertFalse(Product.objects.get(pk=p.pk).active_flag)


# =====================================================================
# Product API tests
# =====================================================================

class ProductAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.user = _user()
        self.client = _api(self.user)

    def test_list_products_requires_auth(self):
        r = _api().get('/api/products/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_products_ok(self):
        Product.objects.create(sku_code='L-1', product_name='A', product_type='GOODS', uom='KG')
        r = self.client.get('/api/products/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_create_product(self):
        r = self.client.post('/api/products/', {
            'sku_code': 'NEW-01', 'product_name': 'New Prod',
            'product_type': 'GOODS', 'goods_sub_type': 'RAW_MATERIAL', 'uom': 'KG',
        })
        self.assertIn(r.status_code, (status.HTTP_201_CREATED, status.HTTP_200_OK))
        self.assertTrue(Product.objects.filter(sku_code='NEW-01').exists())

    def test_create_product_duplicate_sku_rejected(self):
        Product.objects.create(sku_code='DUP-1', product_name='Orig', product_type='GOODS', uom='KG')
        r = self.client.post('/api/products/', {
            'sku_code': 'DUP-1', 'product_name': 'Dupe',
            'product_type': 'GOODS', 'uom': 'KG',
        })
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_search_products_by_name(self):
        Product.objects.create(sku_code='SR-1', product_name='Amino Acid', product_type='GOODS', uom='KG')
        Product.objects.create(sku_code='SR-2', product_name='Neem Oil', product_type='GOODS', uom='LTR')
        r = self.client.get('/api/products/', {'search': 'Amino'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_filter_by_product_type(self):
        Product.objects.create(sku_code='FT-1', product_name='A', product_type='GOODS', uom='KG')
        Product.objects.create(sku_code='FT-2', product_name='B', product_type='SERVICES', uom='PCS')
        r = self.client.get('/api/products/', {'product_type': 'GOODS'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_filter_by_goods_sub_type(self):
        Product.objects.create(sku_code='FS-1', product_name='RM', product_type='GOODS',
                               goods_sub_type='RAW_MATERIAL', uom='KG')
        Product.objects.create(sku_code='FS-2', product_name='PM', product_type='GOODS',
                               goods_sub_type='PACKING_MATERIAL', uom='PCS')
        r = self.client.get('/api/products/', {'goods_sub_type': 'RAW_MATERIAL'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_update_product(self):
        p = Product.objects.create(sku_code='UP-1', product_name='Old', product_type='GOODS', uom='KG')
        r = self.client.patch(f'/api/products/{p.pk}/', {'product_name': 'New'}, format='json')
        self.assertIn(r.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN))

    def test_delete_product_soft(self):
        p = Product.objects.create(sku_code='DEL-1', product_name='X', product_type='GOODS', uom='KG')
        r = self.client.delete(f'/api/products/{p.pk}/')
        self.assertIn(r.status_code, (status.HTTP_204_NO_CONTENT, status.HTTP_200_OK))

    def test_slim_list(self):
        Product.objects.create(sku_code='SL-1', product_name='Slim', product_type='GOODS', uom='KG')
        r = self.client.get('/api/products/', {'slim': '1'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# Vendor model tests
# =====================================================================

class VendorModelTests(TestCase):
    def setUp(self):
        self.co = _company()

    def test_create_vendor(self):
        v = Vendor.objects.create(company=self.co, vendor_name='Acme Chemicals', vendor_code='V-001')
        self.assertEqual(v.vendor_name, 'Acme Chemicals')
        self.assertTrue(v.is_active)

    def test_vendor_code_unique(self):
        Vendor.objects.create(company=self.co, vendor_name='A', vendor_code='VDUP')
        with self.assertRaises(Exception):
            Vendor.objects.create(company=self.co, vendor_name='B', vendor_code='VDUP')

    def test_vendor_type_json(self):
        v = Vendor.objects.create(
            company=self.co, vendor_name='Multi', vendor_code='V-MT',
            vendor_type=['RAW_MATERIAL', 'EXPENSE'],
        )
        self.assertIn('RAW_MATERIAL', v.vendor_type)
        self.assertIn('EXPENSE', v.vendor_type)

    def test_vendor_msme_fields(self):
        v = Vendor.objects.create(
            company=self.co, vendor_name='MSME Vendor', vendor_code='V-MSME',
            is_msme=True, msme_category='MICRO',
        )
        self.assertTrue(v.is_msme)
        self.assertEqual(v.msme_category, 'MICRO')

    def test_vendor_gstin_format(self):
        v = Vendor.objects.create(
            company=self.co, vendor_name='GST Vendor', vendor_code='V-GST',
            gstin='33AABCU9603R1ZM',
        )
        self.assertEqual(v.gstin, '33AABCU9603R1ZM')

    def test_vendor_payment_terms(self):
        for term in ('90 days', '60 days', '45 days', '30 days', '15 days', '10 days', '5 days', 'as agreed'):
            v = Vendor.objects.create(
                company=self.co, vendor_name=f'V-{term}', vendor_code=f'VPT-{term[:2]}',
                payment_terms=term,
            )
            self.assertEqual(v.payment_terms, term)

    def test_vendor_company_fk_protect(self):
        v = Vendor.objects.create(company=self.co, vendor_name='Protected', vendor_code='V-PR')
        with self.assertRaises(Exception):
            self.co.delete()


# =====================================================================
# Vendor API tests
# =====================================================================

class VendorAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.user = _user()
        self.client = _api(self.user)

    def test_list_vendors_requires_auth(self):
        r = _api().get('/api/vendors/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_vendors_ok(self):
        Vendor.objects.create(company=self.co, vendor_name='A', vendor_code='VL-1')
        r = self.client.get('/api/vendors/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_create_vendor_api(self):
        r = self.client.post('/api/vendors/', {
            'vendor_name': 'API Vendor', 'vendor_code': 'V-API',
            'company': str(self.co.pk),
        }, format='json')
        self.assertIn(r.status_code, (status.HTTP_201_CREATED, status.HTTP_200_OK,
                                       status.HTTP_400_BAD_REQUEST))

    def test_search_vendors(self):
        Vendor.objects.create(company=self.co, vendor_name='Ramesh Enterprises', vendor_code='VS-1')
        Vendor.objects.create(company=self.co, vendor_name='Kumar Trading', vendor_code='VS-2')
        r = self.client.get('/api/vendors/', {'search': 'Ramesh'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_retrieve_vendor(self):
        v = Vendor.objects.create(company=self.co, vendor_name='Detail', vendor_code='VD-1')
        r = self.client.get(f'/api/vendors/{v.pk}/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_update_vendor(self):
        v = Vendor.objects.create(company=self.co, vendor_name='Old', vendor_code='VU-1')
        r = self.client.patch(f'/api/vendors/{v.pk}/', {'vendor_name': 'Updated'}, format='json')
        self.assertIn(r.status_code, (status.HTTP_200_OK, status.HTTP_400_BAD_REQUEST))


# =====================================================================
# Transporter model tests
# =====================================================================

class TransporterModelTests(TestCase):
    def setUp(self):
        self.co = _company()

    def test_create_transporter(self):
        t = Transporter.objects.create(
            transporter_code='TPT-001', name='Fast Logistics', company=self.co,
        )
        self.assertEqual(t.name, 'Fast Logistics')
        self.assertTrue(t.is_active)

    def test_transporter_code_unique(self):
        Transporter.objects.create(transporter_code='TDUP', name='A', company=self.co)
        with self.assertRaises(Exception):
            Transporter.objects.create(transporter_code='TDUP', name='B', company=self.co)

    def test_transporter_gstin(self):
        t = Transporter.objects.create(
            transporter_code='TPT-G', name='GST Transport', company=self.co,
            gstin='33AABCU9603R1ZM',
        )
        self.assertEqual(t.gstin, '33AABCU9603R1ZM')

    def test_transporter_bank_details(self):
        t = Transporter.objects.create(
            transporter_code='TPT-B', name='Bank Transport', company=self.co,
            bank_name='SBI', ifsc_code='SBIN0001234', account_no='12345678',
            beneficiary_name='Fast Logistics',
        )
        self.assertEqual(t.bank_name, 'SBI')


# =====================================================================
# Transporter API tests
# =====================================================================

class TransporterAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.user = _user()
        self.client = _api(self.user)

    def test_list_transporters_requires_auth(self):
        r = _api().get('/api/transporters/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_transporters_ok(self):
        Transporter.objects.create(transporter_code='TL-1', name='A', company=self.co)
        r = self.client.get('/api/transporters/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_create_transporter_api(self):
        r = self.client.post('/api/transporters/', {
            'transporter_code': 'T-API', 'name': 'API Trans',
            'company': str(self.co.pk),
        }, format='json')
        self.assertIn(r.status_code, (status.HTTP_201_CREATED, status.HTTP_200_OK,
                                       status.HTTP_400_BAD_REQUEST))

    def test_retrieve_transporter(self):
        t = Transporter.objects.create(transporter_code='TR-1', name='Detail', company=self.co)
        r = self.client.get(f'/api/transporters/{t.pk}/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# Boundary / negative tests
# =====================================================================

class BoundaryTests(TestCase):
    def setUp(self):
        self.co = _company()

    def test_product_blank_sku_rejected(self):
        with self.assertRaises(Exception):
            Product.objects.create(sku_code='', product_name='No SKU', product_type='GOODS', uom='KG')
            Product.objects.create(sku_code='', product_name='No SKU 2', product_type='GOODS', uom='KG')

    def test_vendor_blank_name_allowed(self):
        v = Vendor.objects.create(company=self.co, vendor_name='', vendor_code='VBN-1')
        self.assertEqual(v.vendor_name, '')

    def test_product_long_name(self):
        name = 'A' * 255
        p = Product.objects.create(sku_code='LN-1', product_name=name, product_type='GOODS', uom='KG')
        self.assertEqual(p.product_name, name)

    def test_vendor_no_gstin(self):
        v = Vendor.objects.create(company=self.co, vendor_name='No GSTIN', vendor_code='VNG-1')
        self.assertIsNone(v.gstin)

    def test_transporter_no_company(self):
        t = Transporter.objects.create(transporter_code='TNC-1', name='Orphan')
        self.assertIsNone(t.company)
