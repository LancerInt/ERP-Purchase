"""Phase 0 of the factory stock plan: the Stock page counts correctly.

1. Only movements dated AFTER the opening date are added to it (the opening
   already contains everything up to the end of its day).
2. Packing materials received on receipts count in Received (net received qty
   when filled, else the invoice qty); rejected receipts never count.
3. Hand-entered movements have a type: Used / Returned / Damage / Scrap.
4. An issue larger than the stock in hand is refused, including a back-dated
   one that would push a later day below zero.
5. Every screen gives the same number: Stock page, product history,
   Movement Request / PR helper, low-stock alerts.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from inventory.models import OpeningStock, StockIssue
from inventory.stock_alerts import _compute_on_hand
from master.models import Product, Vendor
from purchase.models import PackingMaterialLine, ReceiptAdvice, ReceiptLine
from purchase.stock_calc import on_hand_by_product

D = Decimal
TODAY = timezone.localdate()
OPEN = TODAY - datetime.timedelta(days=10)       # opening as on this day
BEFORE = OPEN                                     # same day: already in the opening
AFTER = TODAY - datetime.timedelta(days=5)


def at(day):
    return timezone.make_aware(datetime.datetime.combine(day, datetime.time(12, 0)))


class Phase0Base(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('p0', 'p0@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='W-TVP-002', name='TVP-SS')
        cls.vendor = Vendor.objects.create(vendor_code='V1', vendor_name='Gemini Packs', company=cls.co, vendor_type=['PM'])
        cls.naga = Product.objects.create(product_name='Container Naga 100 ml', sku_code='PM-TVP-0003')
        cls.cap = Product.objects.create(product_name='BMS Measuring Cap', sku_code='PM-TVP-0100')
        cls.rm = Product.objects.create(product_name='Methanol', sku_code='RM-TVP-0001')

        # Naga 100 ml: opening 30,695 as on OPEN at TVP-SS.
        OpeningStock.objects.create(product=cls.naga, warehouse=cls.wh, as_of_date=OPEN, quantity=D('30695'))
        # An OLDER opening must be ignored, never added.
        OpeningStock.objects.create(product=cls.naga, warehouse=cls.wh,
                                    as_of_date=OPEN - datetime.timedelta(days=60), quantity=D('18195'))

        # Receipt on the opening day (20,000 Naga as packing material): already
        # inside the opening, must NOT be added again.
        r1 = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        PackingMaterialLine.objects.create(receipt=r1, packaging_sku=cls.naga, quantity=D('20000'), uom='PCS')
        ReceiptAdvice.objects.filter(pk=r1.pk).update(receipt_date=at(BEFORE))

        # Receipt after the opening: 5,000 Naga invoiced, 4,990 counted (net),
        # plus 8,250 caps with no net qty.
        r2 = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        PackingMaterialLine.objects.create(receipt=r2, packaging_sku=cls.naga, quantity=D('5000'),
                                           net_quantity=D('4990'), uom='PCS')
        PackingMaterialLine.objects.create(receipt=r2, packaging_sku=cls.cap, quantity=D('8250'), uom='NOS')
        ReceiptAdvice.objects.filter(pk=r2.pk).update(receipt_date=at(AFTER))

        # A rejected receipt never counts.
        r3 = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor, approval_status='REJECTED')
        PackingMaterialLine.objects.create(receipt=r3, packaging_sku=cls.cap, quantity=D('999'), uom='NOS')
        ReceiptAdvice.objects.filter(pk=r3.pk).update(receipt_date=at(AFTER))

        # Methanol: warehouse-less opening (older Stock-page entry) 180 as on OPEN;
        # a receipt line at TVP-SS before it is inside that count, one after is not.
        OpeningStock.objects.create(product=cls.rm, warehouse=None, as_of_date=OPEN, quantity=D('180'))
        r4 = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        ReceiptLine.objects.create(receipt=r4, product=cls.rm, line_no=1, quantity_received=D('50'), uom='LTR')
        ReceiptAdvice.objects.filter(pk=r4.pk).update(receipt_date=at(OPEN - datetime.timedelta(days=3)))
        r5 = ReceiptAdvice.objects.create(warehouse=cls.wh, vendor=cls.vendor)
        ReceiptLine.objects.create(receipt=r5, product=cls.rm, line_no=1, quantity_received=D('40'), uom='LTR')
        ReceiptAdvice.objects.filter(pk=r5.pk).update(receipt_date=at(AFTER))

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def rows(self, **params):
        r = self.client.get('/api/purchase/stock/', {'company': str(self.co.id), **params})
        self.assertEqual(r.status_code, 200, r.content[:300])
        out = {}
        for x in r.data['items']:
            out.setdefault((x['product'], x['warehouse']), []).append(x)
        return out

    def line(self, name, wh='TVP-SS', **params):
        rows = self.rows(**params)[(name, wh)]
        tot = lambda k: sum(D(x[k]) for x in rows)
        return {k: tot(k) for k in ('opening', 'received', 'returned', 'used', 'damaged', 'on_hand')}

    def issue(self, product, qty, day, **extra):
        body = {'action': 'issue', 'product': str(product.id), 'quantity': str(qty),
                'issue_date': day.isoformat(), 'warehouse': str(self.wh.id)}
        body.update(extra)
        return self.client.post('/api/purchase/stock/', body, format='json')


class CutoffAndPackingTests(Phase0Base):
    def test_opening_day_receipt_not_counted_twice_and_packing_counted(self):
        n = self.line('Container Naga 100 ml')
        # 30,695 opening + 4,990 counted after it; the 20,000 on the opening day is inside the opening.
        self.assertEqual((n['opening'], n['received'], n['on_hand']), (D('30695'), D('4990'), D('35685')))

    def test_packing_without_net_uses_invoice_qty_and_rejected_is_ignored(self):
        c = self.line('BMS Measuring Cap')
        self.assertEqual((c['received'], c['on_hand']), (D('8250'), D('8250')))

    def test_warehouse_less_opening_sets_the_cutoff(self):
        m = self.line('Methanol')
        self.assertEqual(m['received'], D('40'))       # 50 before the opening is inside the 180
        whless = self.line('Methanol', wh='')
        self.assertEqual(whless['opening'], D('180'))

    def test_viewing_an_earlier_date(self):
        n = self.line('Container Naga 100 ml', as_of=(AFTER - datetime.timedelta(days=1)).isoformat())
        self.assertEqual(n['on_hand'], D('30695'))     # the later receipt is not there yet

    def test_same_number_on_every_screen(self):
        page = self.line('Container Naga 100 ml')['on_hand']
        self.assertEqual(D(on_hand_by_product(self.wh.id)[str(self.naga.id)]), page)
        self.assertEqual(_compute_on_hand(self.naga.id, self.wh.id), page)
        hist = self.client.get(f'/api/purchase/stock/{self.naga.id}/', {'company': str(self.co.id)}).data
        self.assertEqual(D(hist['on_hand']), page)
        self.assertEqual(hist['uom'], 'PCS')    # the item's unit, shown (not typed) in the movement box
        refs = [m['reference'] for m in hist['moves']]
        self.assertEqual(len([m for m in hist['moves'] if m['type'] == 'Opening Stock']), 1)   # older opening hidden
        self.assertEqual(len([m for m in hist['moves'] if m['type'] == 'Receipt']), 1)         # opening-day receipt hidden
        self.assertTrue(any('Opening stock as on' in r for r in refs))
        an = self.client.get('/api/inventory/analytics/', {'company': str(self.co.id)})
        self.assertEqual(an.status_code, 200, an.content[:300])
        top = {r['product']: D(str(r['on_hand'])) for r in an.data.get('top_products', [])}
        self.assertEqual(top.get('Container Naga 100 ml'), page)


class DeletedDocumentsTests(Phase0Base):
    """Live, 31-12-2026: BMS caps showed 24,750 while active receipts held 8,250.
    Deleting a receipt hides the header only; its lines stay is_active=True."""

    def test_deleted_receipt_and_bill_never_count_anywhere(self):
        from purchase.models import VendorBill, VendorBillLine
        dup = ReceiptAdvice.objects.create(warehouse=self.wh, vendor=self.vendor)
        PackingMaterialLine.objects.create(receipt=dup, packaging_sku=self.cap, quantity=D('8250'), uom='NOS')
        ReceiptLine.objects.create(receipt=dup, product=self.rm, line_no=1, quantity_received=D('999'), uom='LTR')
        ReceiptAdvice.objects.filter(pk=dup.pk).update(receipt_date=at(AFTER), is_active=False)   # deleted duplicate
        bill = VendorBill.objects.create(vendor=self.vendor, warehouse=self.wh, bill_date=AFTER, status='OPEN',
                                         subtotal=D('0'), total_amount=D('0'), purchase_category='PACKING')
        VendorBillLine.objects.create(bill=bill, product=self.cap, quantity=D('777'), uom='NOS')
        VendorBill.objects.filter(pk=bill.pk).update(is_active=False)                            # deleted bill

        caps = self.line('BMS Measuring Cap')
        self.assertEqual((caps['received'], caps['on_hand']), (D('8250'), D('8250')))   # not 16,500 / 17,277
        self.assertEqual(self.line('Methanol')['received'], D('40'))                    # goods line too
        self.assertEqual(D(on_hand_by_product(self.wh.id)[str(self.cap.id)]), D('8250'))
        self.assertEqual(_compute_on_hand(self.cap.id, self.wh.id), D('8250'))
        hist = self.client.get(f'/api/purchase/stock/{self.cap.id}/').data
        self.assertEqual(D(hist['on_hand']), D('8250'))
        self.assertEqual(len([m for m in hist['moves'] if m['type'] in ('Receipt', 'Bill')]), 1)
        # Issuing is checked against the same number.
        self.assertEqual(self.issue(self.cap, 8251, TODAY).status_code, 400)


class PreviewCommandTests(Phase0Base):
    def test_preview_explains_changes_and_writes_nothing(self):
        from io import StringIO
        from django.core.management import call_command
        before = (StockIssue.objects.count(), OpeningStock.objects.count())
        out = StringIO()
        call_command('stock_phase0_preview', '--company', 'SSB-002', stdout=out)
        text = out.getvalue()
        self.assertIn('READ-ONLY', text)
        # Naga: old = 30,695 (no packing counted); new = 35,685.
        naga = next(line for line in text.splitlines() if 'Container Naga 100 ml' in line)
        self.assertIn('30,695.00', naga)
        self.assertIn('35,685.00', naga)
        self.assertIn('packing materials received', naga)
        self.assertIn('not added again', naga)
        self.assertEqual((StockIssue.objects.count(), OpeningStock.objects.count()), before)


class MovementTypeTests(Phase0Base):
    def test_return_adds_damage_and_scrap_take_out(self):
        d1 = OPEN + datetime.timedelta(days=1)
        self.assertEqual(self.issue(self.naga, 500, d1, reference='Batch 028').status_code, 201)
        self.assertEqual(self.issue(self.naga, 40, d1, movement_type='RETURN').status_code, 201)
        self.assertEqual(self.issue(self.naga, 10, d1, movement_type='DAMAGE', note='Cracked in handling').status_code, 201)
        self.assertEqual(self.issue(self.naga, 5, d1, movement_type='SCRAP', note='Old print').status_code, 201)
        n = self.line('Container Naga 100 ml')
        self.assertEqual((n['used'], n['returned'], n['damaged']), (D('500'), D('40'), D('15')))
        self.assertEqual(n['on_hand'], D('35685') - 500 + 40 - 15)
        hist = self.client.get(f'/api/purchase/stock/{self.naga.id}/').data
        types = [m['type'] for m in hist['moves']]
        self.assertIn('Returned', types)
        self.assertIn('Damage', types)
        self.assertEqual(StockIssue.objects.get(movement_type='USAGE').reference, 'Batch 028')

    def test_damage_needs_a_reason(self):
        r = self.issue(self.naga, 1, OPEN + datetime.timedelta(days=1), movement_type='DAMAGE')
        self.assertEqual((r.status_code, r.data['code']), (400, 'reason_required'))

    def test_existing_entries_default_to_usage(self):
        si = StockIssue.objects.create(product=self.cap, warehouse=self.wh, issue_date=TODAY, quantity=D('1'))
        self.assertEqual(si.movement_type, 'USAGE')


class OverIssueTests(Phase0Base):
    def test_cannot_issue_more_than_in_stock(self):
        r = self.issue(self.cap, 8251, TODAY)
        self.assertEqual((r.status_code, r.data['code']), (400, 'insufficient_stock'))
        self.assertIn('Only 8,250 in stock', r.data['detail'])
        self.assertEqual(self.issue(self.cap, 8250, TODAY).status_code, 201)
        self.assertEqual(self.issue(self.cap, 1, TODAY).status_code, 400)

    def test_back_dated_issue_cannot_break_a_later_day(self):
        self.assertEqual(self.issue(self.cap, 8000, TODAY).status_code, 201)
        r = self.issue(self.cap, 500, AFTER)              # 8,250 that day, but 8,000 already goes out later
        self.assertEqual(r.status_code, 400)
        self.assertIn('later entries already use the rest', r.data['detail'])
        self.assertEqual(self.issue(self.cap, 250, AFTER).status_code, 201)

    def test_nothing_before_the_receipt_arrives(self):
        r = self.issue(self.cap, 1, AFTER - datetime.timedelta(days=1))
        self.assertEqual(r.status_code, 400)              # caps arrive on AFTER

    def test_return_is_never_blocked(self):
        self.assertEqual(self.issue(self.cap, 5, TODAY, movement_type='RETURN').status_code, 201)

    def test_not_on_or_before_the_opening_day_and_not_in_the_future(self):
        r = self.issue(self.naga, 1, OPEN)
        self.assertEqual((r.status_code, r.data['code']), (400, 'before_opening'))
        r = self.issue(self.naga, 1, TODAY + datetime.timedelta(days=1))
        self.assertEqual(r.status_code, 400)
        self.assertIn('future', r.data['detail'])
