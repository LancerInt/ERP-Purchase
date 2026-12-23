"""Test that the receipt list API returns uom_list from receipt lines.

Run:
  python manage.py test purchase.test_receipt_uom_list --verbosity=2
"""
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from purchase.models import ReceiptAdvice, ReceiptLine, PackingMaterialLine
from master.models import Vendor, Product


class ReceiptUomListTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('uom_tester', 'u@t.com', 'Test@12345')
        cls.co = Company.objects.create(legal_name='UOM Co', company_code='UOM')
        cls.wh = Warehouse.objects.create(
            name='WH1', warehouse_code='UWH1', company=cls.co, warehouse_type='FACTORY',
        )
        cls.vendor = Vendor.objects.create(
            vendor_name='V1', vendor_code='V001', company=cls.co,
        )
        cls.product = Product.objects.create(
            product_name='P1', sku_code='P001', product_type='GOODS',
        )

        cls.ra = ReceiptAdvice.objects.create(
            vendor=cls.vendor, warehouse=cls.wh,
            created_by=cls.user,
        )
        ReceiptLine.objects.create(
            receipt=cls.ra, line_no=1, product=cls.product,
            quantity_received=Decimal('100'), uom='KG',
        )
        ReceiptLine.objects.create(
            receipt=cls.ra, line_no=2, product=cls.product,
            quantity_received=Decimal('50'), uom='KG',
        )
        ReceiptLine.objects.create(
            receipt=cls.ra, line_no=3, product=cls.product,
            quantity_received=Decimal('10'), uom='NOS',
        )

    def _api(self):
        c = APIClient()
        c.force_authenticate(self.user)
        return c

    def test_uom_list_deduped(self):
        """uom_list returns de-duplicated UOMs from receipt lines."""
        resp = self._api().get('/api/purchase/receipts/', {'slim': '1'})
        self.assertEqual(resp.status_code, 200)
        results = resp.data.get('results', resp.data)
        ra_data = next(r for r in results if str(r['id']) == str(self.ra.id))
        self.assertEqual(ra_data['uom_list'], ['KG', 'NOS'])

    def test_uom_list_empty_when_no_lines(self):
        """uom_list is empty list for a receipt with no lines."""
        empty_ra = ReceiptAdvice.objects.create(
            vendor=self.vendor, warehouse=self.wh, created_by=self.user,
        )
        resp = self._api().get('/api/purchase/receipts/', {'slim': '1'})
        self.assertEqual(resp.status_code, 200)
        results = resp.data.get('results', resp.data)
        ra_data = next(r for r in results if str(r['id']) == str(empty_ra.id))
        self.assertEqual(ra_data['uom_list'], [])

    def test_uom_list_in_full_serializer(self):
        """uom_list also appears in the full (non-slim) response."""
        resp = self._api().get(f'/api/purchase/receipts/{self.ra.id}/')
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.data['uom_list'], ['KG', 'NOS'])

    def test_uom_list_includes_packing_materials(self):
        """uom_list includes UOMs from packing_materials, not just receipt_lines."""
        ra2 = ReceiptAdvice.objects.create(
            vendor=self.vendor, warehouse=self.wh, created_by=self.user,
        )
        PackingMaterialLine.objects.create(
            receipt=ra2, packaging_sku=self.product,
            quantity=Decimal('100'), uom='NOS',
        )
        resp = self._api().get('/api/purchase/receipts/', {'slim': '1'})
        self.assertEqual(resp.status_code, 200)
        results = resp.data.get('results', resp.data)
        ra2_data = next(r for r in results if str(r['id']) == str(ra2.id))
        self.assertIn('NOS', ra2_data['uom_list'])
