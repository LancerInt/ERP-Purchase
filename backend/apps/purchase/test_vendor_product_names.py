"""Vendor product names are learned from confirmations and used first.

Arun Canns prints "MEASURING CUP - 75ML"; the factory's product is
"BMS MEASURING CAP" — only a ~62% name match, so it used to need the popup
every time. Once confirmed, the next bill must match it exactly.

Run:
  python manage.py test purchase.test_vendor_product_names --verbosity=2
"""
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product, Vendor
from purchase.models import PackingMaterialLine, ReceiptAdvice, VendorProductMapping
from purchase.product_alias import remember, remembered_product_id
from purchase.receipt_repair import apply_plan, build_plan


class VendorProductNameTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('vpn', 'v@x.com', 'pw')
        co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=co, warehouse_type='FACTORY')
        cls.arun = Vendor.objects.create(vendor_name='Arun Canns', vendor_code='AC', company=co)
        cls.other = Vendor.objects.create(vendor_name='Other', vendor_code='OT', company=co)
        cls.cap = Product.objects.create(product_name='BMS MEASURING CAP', sku_code='PK-56', product_type='GOODS',
                                         goods_sub_type='PACKING_MATERIAL')
        cls.bottle = Product.objects.create(product_name='Measuring Bottle 75', sku_code='PK-99',
                                            product_type='GOODS', goods_sub_type='PACKING_MATERIAL')

    def test_remember_and_lookup_per_vendor(self):
        remember(self.arun.id, 'MEASURING CUP - 75ML', self.cap.id, self.user)
        self.assertEqual(remembered_product_id(self.arun.id, 'measuring cup - 75ml'), self.cap.id)
        self.assertEqual(remembered_product_id(self.arun.id, '  MEASURING   CUP - 75ML '), self.cap.id)
        self.assertIsNone(remembered_product_id(self.other.id, 'MEASURING CUP - 75ML'))

    def test_lookup_ignores_spec_text_in_brackets(self):
        remember(self.arun.id, 'MEASURING CUP - 75ML', self.cap.id)
        self.assertEqual(remembered_product_id(self.arun.id, 'MEASURING CUP - 75ML (white, ribbed)'), self.cap.id)

    def test_remember_again_updates_not_duplicates(self):
        remember(self.arun.id, 'MEASURING CUP - 75ML', self.bottle.id)
        remember(self.arun.id, 'MEASURING CUP - 75ML', self.cap.id)
        self.assertEqual(VendorProductMapping.objects.filter(vendor=self.arun).count(), 1)
        self.assertEqual(remembered_product_id(self.arun.id, 'MEASURING CUP - 75ML'), self.cap.id)

    def _receipt_with_cap_line(self):
        ra = ReceiptAdvice.objects.create(vendor=self.arun, warehouse=self.wh, created_by=self.user)
        PackingMaterialLine.objects.create(receipt=ra, packaging_sku=self.cap, quantity=Decimal('8250'), uom='NOS')
        PackingMaterialLine.objects.create(receipt=ra, packaging_sku=self.bottle, quantity=Decimal('8250'), uom='NOS')
        return ra

    def _data(self):
        return {'invoice_no': 'AC/26-27/3814', 'invoice_amount': 28523.55,
                'items': [{'product_name': 'MEASURING CUP - 75ML', 'quantity': 8250, 'uom': 'pcs',
                           'rate': 2.93, 'amount': 24172.5, 'cgst': 9, 'sgst': 9}]}

    def test_auto_fill_uses_the_remembered_name_over_fuzzy_match(self):
        # Fuzzy alone would prefer "Measuring Bottle 75" (closer wording, same qty).
        remember(self.arun.id, 'MEASURING CUP - 75ML', self.cap.id)
        plan = build_plan(self._receipt_with_cap_line(), self._data())
        self.assertEqual([l['name'] for l in plan['lines']], ['BMS MEASURING CAP'])

    def test_confirming_auto_fill_teaches_the_name(self):
        ra = self._receipt_with_cap_line()
        PackingMaterialLine.objects.filter(receipt=ra, packaging_sku=self.bottle).delete()
        apply_plan(ra, self._data(), self.user, add_keys=[])
        self.assertEqual(remembered_product_id(self.arun.id, 'MEASURING CUP - 75ML'), self.cap.id)

    def test_receipt_users_can_save_a_name_through_the_api(self):
        c = APIClient()
        c.force_authenticate(self.user)
        r = c.post('/api/purchase/vendor-product-mappings/?context=receipt',
                   {'vendor': str(self.arun.id), 'extracted_text': 'MEASURING CUP - 75ML',
                    'product': str(self.cap.id)}, format='json')
        self.assertIn(r.status_code, (200, 201), r.content[:300])
        r = c.get('/api/purchase/vendor-product-mappings/', {'search': 'measuring', 'context': 'receipt'})
        self.assertEqual(r.status_code, 200)
        rows = r.data.get('results', r.data) if isinstance(r.data, dict) else r.data
        self.assertEqual(rows[0]['product_name'], 'BMS MEASURING CAP')
