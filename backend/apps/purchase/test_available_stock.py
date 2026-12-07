"""Available Stock on the Movement Request / PR forms == the Stock page.

The forms read on-hand through /api/purchase/items/?warehouse=&godown= and
the PRLine serializer's `current_stock`. Both must give the SAME number the
Stock page (/api/purchase/stock/) shows for that product at that location —
built from opening + receipts + receipt-less bills − issues — not 0.00.

Fixture at one warehouse:
  opening 100 · receipt 300 @ godown G1 · receipt 200 @ godown G2
  receipt-less bill 500 · issued 50
  → warehouse on-hand 1,050 ; G1 view 850 ; G2 view 750
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse, Godown
from inventory.models import OpeningStock, StockIssue
from master.models import Vendor, Product
from purchase.models import (
    VendorBill, VendorBillLine, ReceiptAdvice, ReceiptLine,
    PurchaseRequest, PRLine,
)
from purchase.stock_calc import on_hand_by_product

TODAY = datetime.date.today()
D = Decimal


class AvailableStockTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('t', 't@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='WH', name='WH')
        cls.g1 = Godown.objects.create(warehouse=cls.wh, godown_code='G1', godown_name='Shefa')
        cls.g2 = Godown.objects.create(warehouse=cls.wh, godown_code='G2', godown_name='Humic')
        cls.vendor = Vendor.objects.create(vendor_code='V1', vendor_name='V One', company=cls.co, vendor_type=['RM'])
        cls.prod = Product.objects.create(product_name='Azadirachtin 0.03%', sku_code='FG-1',
                                          product_type='GOODS', goods_sub_type='FINISHED_GOOD')
        cls.other = Product.objects.create(product_name='Untouched', sku_code='FG-2',
                                           product_type='GOODS', goods_sub_type='FINISHED_GOOD')

        # Two opening rows — only the LATEST (100) counts, never 100 + 40.
        OpeningStock.objects.create(product=cls.prod, warehouse=cls.wh, as_of_date=TODAY - datetime.timedelta(days=30), quantity=D('40'))
        OpeningStock.objects.create(product=cls.prod, warehouse=cls.wh, as_of_date=TODAY - datetime.timedelta(days=1), quantity=D('100'))

        ra = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        ReceiptLine.objects.create(receipt=ra, product=cls.prod, line_no=1, godown_location=cls.g1,
                                   quantity_received=D('300'), uom='LTR')
        ReceiptLine.objects.create(receipt=ra, product=cls.prod, line_no=2, godown_location=cls.g2,
                                   quantity_received=D('200'), uom='LTR')

        b = VendorBill.objects.create(vendor=cls.vendor, warehouse=cls.wh, bill_date=TODAY,
                                      subtotal=D('50000'), total_amount=D('50000'), status='OPEN', purchase_category='RM')
        VendorBillLine.objects.create(bill=b, product=cls.prod, quantity=D('500'), uom='LTR')

        StockIssue.objects.create(product=cls.prod, warehouse=cls.wh, issue_date=TODAY, quantity=D('50'))

        cls.pr = PurchaseRequest.objects.create(pr_no='PR-T1', company=cls.co, warehouse=cls.wh, godown=cls.g1,
                                                requirement_type='GOODS', approval_status='APPROVED')
        PRLine.objects.create(purchase_request=cls.pr, line_no=1, category='RM',
                              product_service=cls.prod, quantity_requested=D('10'), uom='LTR')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    # ── the helper itself ────────────────────────────────────────────────
    def test_helper_warehouse_and_godown(self):
        self.assertEqual(on_hand_by_product(self.wh.id)[str(self.prod.id)], D('1050'))
        self.assertEqual(on_hand_by_product(self.wh.id, godown_id=self.g1.id)[str(self.prod.id)], D('850'))
        self.assertEqual(on_hand_by_product(self.wh.id, godown_id=self.g2.id)[str(self.prod.id)], D('750'))
        self.assertNotIn(str(self.other.id), on_hand_by_product(self.wh.id))
        self.assertEqual(on_hand_by_product(None), {})

    # ── Stock page is the reference ──────────────────────────────────────
    def _stock_page(self, **params):
        r = self.client.get('/api/purchase/stock/', {'warehouse': str(self.wh.id), **params})
        self.assertEqual(r.status_code, 200, r.content[:300])
        return sum(D(x['on_hand']) for x in r.data['items'] if x['product_id'] == str(self.prod.id))

    def _items(self, **params):
        r = self.client.get('/api/purchase/items/', {'warehouse': str(self.wh.id), 'item_type': 'PRODUCT', **params})
        self.assertEqual(r.status_code, 200, r.content[:300])
        rows = r.data['results'] if isinstance(r.data, dict) and 'results' in r.data else r.data
        return {x['item_id']: x['current_stock'] for x in rows}

    def test_items_endpoint_matches_stock_page_warehouse(self):
        self.assertEqual(self._stock_page(), D('1050'))
        got = self._items()
        self.assertEqual(D(got[str(self.prod.id)]), D('1050'))
        self.assertEqual(D(got[str(self.other.id)]), D('0'))

    def test_items_endpoint_matches_stock_page_godown(self):
        self.assertEqual(self._stock_page(godown=str(self.g1.id)), D('850'))
        self.assertEqual(D(self._items(godown=str(self.g1.id))[str(self.prod.id)]), D('850'))
        self.assertEqual(D(self._items(godown=str(self.g2.id))[str(self.prod.id)]), D('750'))

    def test_items_without_warehouse_is_blank(self):
        r = self.client.get('/api/purchase/items/', {'item_type': 'PRODUCT'})
        rows = r.data['results'] if isinstance(r.data, dict) and 'results' in r.data else r.data
        self.assertEqual({x['current_stock'] for x in rows}, {''})

    # ── PR form line ─────────────────────────────────────────────────────
    def test_pr_line_current_stock_matches(self):
        r = self.client.get(f'/api/purchase/requests/{self.pr.id}/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        line = r.data['lines'][0]
        self.assertEqual(D(line['current_stock']), D('850'))   # PR is at godown G1
        r = self.client.get('/api/purchase/requests/')
        rows = r.data['results'] if isinstance(r.data, dict) and 'results' in r.data else r.data
        pr = next(x for x in rows if x['id'] == str(self.pr.id))
        self.assertEqual(D(pr['lines'][0]['current_stock']), D('850'))
