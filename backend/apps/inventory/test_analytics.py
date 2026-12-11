"""Inventory Analytics endpoint returns correct KPIs, charts and tables.

Wiring under test:
  * GET /api/inventory/analytics/ returns all expected top-level keys;
  * KPIs reflect product counts, stock status, and issue counts;
  * company filter narrows results to one company only;
  * category filter returns only RM or PM products.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product
from purchase.models import VendorBill, VendorBillLine, ReceiptAdvice, ReceiptLine
from inventory.models import StockIssue, StockDeclaration

TODAY = datetime.date.today()


class InventoryAnalyticsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('t', 't@e.com', 'pw12345')
        cls.co = Company.objects.create(
            company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='WH1', name='Main WH')
        cls.vendor = cls._vendor('V1', 'V One')

        cls.prod_rm = Product.objects.create(
            product_name='Maize', sku_code='SKU-RM', reorder_level=Decimal('100'))
        cls.prod_pm = Product.objects.create(
            product_name='Bags', sku_code='SKU-PM', reorder_level=Decimal('50'))

        # Receipt + bill for RM: 500 KG
        ra = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        ReceiptLine.objects.create(
            receipt=ra, product=cls.prod_rm, line_no=1,
            quantity_received=Decimal('500'), uom='KG')
        b_rm = VendorBill.objects.create(
            vendor=cls.vendor, warehouse=cls.wh, bill_date=TODAY,
            receipt_advice=ra,
            subtotal=Decimal('50000'), total_amount=Decimal('50000'),
            status='OPEN', purchase_category='RM')
        VendorBillLine.objects.create(
            bill=b_rm, product=cls.prod_rm, quantity=Decimal('500'), uom='KG')

        # Bill (no receipt) for PM: 200 PCS
        b = VendorBill.objects.create(
            vendor=cls.vendor, warehouse=cls.wh, bill_date=TODAY,
            subtotal=Decimal('10000'), total_amount=Decimal('10000'),
            status='OPEN', purchase_category='PACKING')
        VendorBillLine.objects.create(
            bill=b, product=cls.prod_pm, quantity=Decimal('200'), uom='PCS')

        # Issue this month: 50 KG of RM
        StockIssue.objects.create(
            product=cls.prod_rm, warehouse=cls.wh,
            issue_date=TODAY, quantity=Decimal('50'), uom='KG')

        # Pending declaration
        StockDeclaration.objects.create(
            product=cls.prod_rm, product_name='Maize',
            warehouse=cls.wh, quantity=Decimal('460'), uom='KG',
            approval_status='PENDING')

    @classmethod
    def _vendor(cls, code, name):
        from master.models import Vendor
        return Vendor.objects.create(
            vendor_code=code, vendor_name=name,
            company=cls.co, vendor_type=['RM'])

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _get(self, **params):
        r = self.client.get('/api/inventory/analytics/', params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.data

    def test_response_has_all_top_level_keys(self):
        d = self._get()
        expected_keys = {
            'kpis', 'stock_by_warehouse', 'rm_pm_split', 'top_products',
            'low_stock', 'issue_trends', 'top_issued', 'recent_issues',
            'declaration_variance', 'slow_movers', 'transfer_summary',
            'movement_types', 'recent_transfers',
        }
        self.assertTrue(expected_keys.issubset(set(d.keys())), f'Missing: {expected_keys - set(d.keys())}')

    def test_kpi_product_counts(self):
        d = self._get()
        kpis = d['kpis']
        self.assertEqual(kpis['products_tracked'], 2)
        self.assertEqual(kpis['rm_count'], 1)
        self.assertEqual(kpis['pm_count'], 1)

    def test_kpi_issues_this_month(self):
        d = self._get()
        self.assertEqual(d['kpis']['issues_this_month'], 1)

    def test_kpi_pending_declarations(self):
        d = self._get()
        self.assertEqual(d['kpis']['declarations_pending'], 1)

    def test_company_filter(self):
        co2 = Company.objects.create(
            company_code='UAI-001', legal_name='United Agro', trade_name='United Agro')
        d = self._get(company=str(co2.id))
        self.assertEqual(d['kpis']['products_tracked'], 0)

    def test_category_filter_rm(self):
        d = self._get(category='RM')
        self.assertEqual(d['kpis']['products_tracked'], 1)
        for row in d['top_products']:
            self.assertEqual(row['category'], 'RM')

    def test_issue_trends_has_six_months(self):
        d = self._get()
        self.assertEqual(len(d['issue_trends']), 6)

    def test_low_stock_excludes_ok(self):
        d = self._get()
        for row in d['low_stock']:
            self.assertIn(row['stock_status'], ('low', 'negative'))
