"""Upload Invoice & Auto-fill: tie a "Not matched" bill item to a receipt line,
and bills priced in another unit than the store counted.

The live case (PUR-2026-00017, Rammia Enterprises): the receipt counted
9,232 NOS of "5 kg liner cover"; the invoice bills "HM NATURAL PLAIN BAGS.
SIZE: 12" X 16"" as 204.6 KG @ Rs.210 = 42,966 + 18% GST = 50,700.
Copying Rs.210 onto a 9,232-piece line would bill Rs.19.4 lakh.

Run: python manage.py test purchase.test_receipt_unit_link
"""
import json
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Product, Vendor
from purchase.models import PackingMaterialLine, ReceiptAdvice, VendorBill, VendorBillLine
from purchase.product_alias import remembered_product_id
from purchase.receipt_repair import apply_plan, build_plan

D = Decimal
BILL_NAME = 'HM NATURAL PLAIN BAGS. SIZE: 12" X 16"'


class ReceiptUnitLinkTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('rul', 'r@x.com', 'pw')
        co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=co, warehouse_type='FACTORY')
        cls.vendor = Vendor.objects.create(vendor_name='Rammia Enterprises - Salem', vendor_code='RM1', company=co)
        cls.liner = Product.objects.create(product_name='5 kg liner cover', sku_code='PM-TVP-0144',
                                           product_type='GOODS', goods_sub_type='PACKING_MATERIAL')
        Product.objects.create(product_name='PLAIN NEEM CAKE 50KG BAG', sku_code='FG-TVP-0217',
                               product_type='GOODS', goods_sub_type='FINISHED_GOOD')

    def setUp(self):
        self.ra = ReceiptAdvice.objects.create(vendor=self.vendor, warehouse=self.wh, created_by=self.user)
        self.line = PackingMaterialLine.objects.create(receipt=self.ra, packaging_sku=self.liner,
                                                       quantity=D('9232'), net_quantity=D('9232'), uom='NOS')
        self.link = {'0': f'packing:{self.line.pk}'}

    def data(self, qty=204.6, uom='KG', rate=210, amount=42966):
        return {'invoice_no': '211/2026-27', 'invoice_date': '2026-12-21', 'invoice_amount': 50700,
                'items': [{'product_name': BILL_NAME, 'quantity': qty, 'uom': uom, 'rate': rate,
                           'amount': amount, 'cgst': 9, 'sgst': 9, 'hsn': '39232990'}]}

    def test_not_matched_item_offers_the_receipt_lines(self):
        plan = build_plan(self.ra, self.data())
        self.assertEqual([u['idx'] for u in plan['unmatched']], [0])
        self.assertEqual([o['label'] for o in plan['link_options']], ['5 kg liner cover'])
        self.assertEqual(plan['link_options'][0]['value'], f'packing:{self.line.pk}')
        self.assertEqual(plan['lines'], [])

    def test_linking_keeps_counted_pieces_and_records_billed_kg(self):
        plan = build_plan(self.ra, self.data(), self.link)
        self.assertEqual(plan['unmatched'], [])
        entry = plan['lines'][0]
        self.assertTrue(entry['linked'])
        ch = entry['changes']
        self.assertEqual((ch['rate']['new'], ch['invoice_quantity']['new'], ch['invoice_uom']['new']),
                         ('210', '204.6', 'KG'))
        self.assertNotIn('quantity', ch)                     # the counted 9,232 NOS stays
        self.assertIn('counted 9,232 NOS', entry['billed_unit']['note'])
        checks = {c['code']: c for c in plan['checks']}
        self.assertEqual(checks['items']['level'], 'ok')
        self.assertEqual(checks['qty']['level'], 'ok')      # not flagged as a qty mismatch
        self.assertIn('billed 204.6 KG, counted 9,232 NOS', checks['billed_unit']['message'])
        self.assertEqual(plan['link_options'], [])          # the only line is now taken

    def test_confirm_saves_it_and_next_bill_matches_by_itself(self):
        apply_plan(self.ra, self.data(), self.user, add_keys=[], links=self.link)
        self.line.refresh_from_db()
        self.assertEqual((self.line.invoice_quantity, self.line.invoice_uom, self.line.rate),
                         (D('204.6'), 'KG', D('210')))
        self.assertEqual((self.line.quantity, self.line.net_quantity), (D('9232'), D('9232')))
        self.assertEqual(self.line.hsn_code, '39232990')
        self.assertEqual(remembered_product_id(self.vendor.id, BILL_NAME), self.liner.id)
        # Next invoice from Rammia: matched automatically, nothing left to fix.
        again = build_plan(self.ra, self.data())
        self.assertEqual(again['unmatched'], [])
        self.assertEqual(again['matched_count'], 1)
        self.assertEqual({c['code']: c['level'] for c in again['checks']}['items'], 'ok')

    def test_existing_bill_gets_billed_qty_and_unit_not_pieces_times_rate(self):
        import datetime
        bill = VendorBill.objects.create(vendor=self.vendor, warehouse=self.wh, receipt_advice=self.ra,
                                         bill_date=datetime.date(2026, 12, 21),
                                         subtotal=D('0'), total_amount=D('0'), status='OPEN',
                                         purchase_category='PACKING')
        bl = VendorBillLine.objects.create(bill=bill, product=self.liner, quantity=D('9232'), uom='NOS',
                                           rate=D('0'), amount=D('0'))
        plan = build_plan(self.ra, self.data(), self.link)
        bch = plan['bills'][0]['lines'][0]['changes']
        self.assertEqual((bch['quantity']['new'], bch['uom']['new'], bch['rate']['new']), ('204.6', 'KG', '210'))
        apply_plan(self.ra, self.data(), self.user, add_keys=[], links=self.link)
        bl.refresh_from_db()
        bill.refresh_from_db()
        self.assertEqual((bl.quantity, bl.uom, bl.amount), (D('204.6'), 'KG', D('42966.00')))
        self.assertEqual(bill.subtotal, D('42966.00'))      # not 9,232 x 210 = 19,38,720

    def test_same_unit_link_just_copies_the_rate(self):
        plan = build_plan(self.ra, self.data(qty=9232, uom='pcs', rate=4.654, amount=42965.73), self.link)
        ch = plan['lines'][0]['changes']
        self.assertEqual(ch['rate']['new'], '4.654')
        self.assertNotIn('invoice_quantity', ch)             # NOS and PCS are the same unit
        self.assertNotIn('billed_unit', plan['lines'][0])

    def test_unit_not_read_but_quantity_far_off_is_flagged(self):
        plan = build_plan(self.ra, self.data(uom=''), self.link)
        entry = plan['lines'][0]
        self.assertEqual(entry['changes']['invoice_quantity']['new'], '204.6')
        self.assertIn('unit not read', entry['billed_unit']['note'])
        self.assertEqual({c['code']: c['level'] for c in plan['checks']}['billed_unit'], 'warn')

    def test_popup_replans_with_a_link_without_reading_the_invoice_again(self):
        c = APIClient()
        c.force_authenticate(self.user)
        r = c.post(f'/api/purchase/receipts/{self.ra.id}/repair-invoice/',
                   {'mode': 'plan', 'extraction': json.dumps(self.data()), 'links': json.dumps(self.link)},
                   format='multipart')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertTrue(r.data['plan']['lines'][0]['linked'])
        self.assertEqual(r.data['plan']['links'], self.link)
        # The receipt screen reads the new fields.
        d = c.get(f'/api/purchase/receipts/{self.ra.id}/').data
        self.assertIn('invoice_quantity', d['packing_materials'][0])
        self.assertIn('invoice_uom', d['packing_materials'][0])
