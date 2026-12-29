"""Invoice extraction + Upload Invoice & Auto-fill fixes.

Real case: Shree Kumaran Prints invoice 157 prints Rupees | Paise in separate
columns (rate "3 | 90", amount "9360 | 00"). The model glued them (390 /
936000), rate x qty still agreed so nothing caught it, and the SUB TOTAL was
taken as the invoice amount. Auto-fill also skipped the bill's third line
because the receipt had no line for it.

Run:
  python manage.py test purchase.test_receipt_invoice_fixes --verbosity=2
"""
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import SimpleTestCase, TestCase

from core.models import Company, Warehouse
from master.models import Vendor, Product
from purchase.models import ReceiptAdvice, PackingMaterialLine, ReceiptLine
from purchase.receipt_gemini_extractor import _parse_plain_text_response
from purchase.receipt_repair import build_plan, apply_plan


def _bill_157(rates, amounts, invoice_amount, grand_total_line='Grand Total: 14437.00'):
    names = ['Label - Batch No Sticker', 'Labels - EMP Box Wrapper', 'Drum Label - 25/50 Kg']
    qtys = [1650, 3000, 2400]
    items = '\n'.join(
        f"Item {i + 1}:\n  Product: {n}\n  HSN: 48211020\n  Quantity: {q}\n  UOM: Nos\n"
        f"  Rate: {r}\n  Amount: {a}\n"
        for i, (n, q, r, a) in enumerate(zip(names, qtys, rates, amounts))
    )
    return (
        "=== HEADER FIELDS ===\n"
        "Invoice No: 157\nInvoice Date: 12.12.2026\n"
        f"Invoice Amount: {invoice_amount}\nVendor: Shree Kumaran Prints\n\n"
        f"=== LINE ITEMS ===\n{items}\n"
        "=== TOTALS ===\nSub Total: 12235.50\nSGST 9%: 1101.19\nCGST 9%: 1101.19\n"
        f"Round off: -0.88\n{grand_total_line}\n"
    )


class RupeePaiseScaleTests(SimpleTestCase):

    def test_glued_rupee_paise_columns_are_divided_by_100(self):
        p = _parse_plain_text_response(_bill_157([47, 70, 390], [77550, 210000, 936000], '12235.50'))
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [0.47, 0.70, 3.90])
        self.assertEqual([round(i['amount'], 2) for i in p['items']], [775.50, 2100.00, 9360.00])

    def test_subtotal_taken_as_invoice_amount_is_replaced_by_grand_total(self):
        p = _parse_plain_text_response(_bill_157([47, 70, 390], [77550, 210000, 936000], '12235.50'))
        self.assertEqual(float(p['invoice_amount']), 14437.00)

    def test_correct_rates_with_subtotal_amount_are_not_deflated(self):
        # Without the grand-total fix the "tax-inclusive" step would shrink
        # these by 18% because the lines sum to the (wrong) invoice amount.
        p = _parse_plain_text_response(_bill_157([0.47, 0.70, 3.90], [775.50, 2100, 9360], '12235.50'))
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [0.47, 0.70, 3.90])
        self.assertEqual(float(p['invoice_amount']), 14437.00)

    def test_correct_bill_is_left_alone(self):
        p = _parse_plain_text_response(_bill_157([0.47, 0.70, 3.90], [775.50, 2100, 9360], '14437.00'))
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [0.47, 0.70, 3.90])
        self.assertEqual(float(p['invoice_amount']), 14437.00)

    def test_glued_without_printed_grand_total_falls_back_to_computed(self):
        p = _parse_plain_text_response(
            _bill_157([47, 70, 390], [77550, 210000, 936000], '12235.50', grand_total_line=''))
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [0.47, 0.70, 3.90])
        self.assertAlmostEqual(float(p['invoice_amount']), 14437.89, places=2)

    def test_subtotal_without_line_gst_uses_labelled_grand_total(self):
        # Live case: the model put no GST on the lines and gave the SUB TOTAL
        # as the invoice amount; only the printed GRAND TOTAL is right.
        text = _bill_157([0.47, 0.70, 3.90], [775.50, 2100, 9360], '12235.50').replace(
            'SGST 9%: 1101.19\nCGST 9%: 1101.19\n', '')
        p = _parse_plain_text_response(text)
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [0.47, 0.70, 3.90])
        self.assertEqual(float(p['invoice_amount']), 14437.00)

    def test_exempt_bill_where_subtotal_is_the_total_is_unchanged(self):
        text = _bill_157([0.47, 0.70, 3.90], [775.50, 2100, 9360], '12235.50').replace(
            'SGST 9%: 1101.19\nCGST 9%: 1101.19\nRound off: -0.88\nGrand Total: 14437.00\n',
            'Grand Total: 12235.50\n')
        p = _parse_plain_text_response(text)
        self.assertEqual(float(p['invoice_amount']), 12235.50)

    def test_amount_read_as_paise_fragment_keeps_the_printed_rate(self):
        # Live case: "775 | 50" came back as amount 50, so amount/qty gave
        # rate 0.0303. Only rate 0.47 makes the lines add up to the subtotal.
        p = _parse_plain_text_response(_bill_157([0.47, 0.70, 3.90], [50, 2100, 9360], '14437.00'))
        self.assertEqual(round(p['items'][0]['rate'], 4), 0.47)
        self.assertEqual(round(p['items'][0]['amount'], 2), 775.50)

    def test_glued_rate_with_paise_fragment_amount(self):
        p = _parse_plain_text_response(_bill_157([47, 0.70, 3.90], [50, 2100, 9360], '14437.00'))
        self.assertEqual(round(p['items'][0]['rate'], 4), 0.47)
        self.assertEqual(round(p['items'][0]['amount'], 2), 775.50)

    def test_gst_amount_read_as_rate_is_converted_to_the_slab(self):
        # Live case, Supreme Packs 2627075: "CGST % | Amount" columns — the
        # model put the rupee amount (2543.63) into the CGST % field.
        text = (
            "=== HEADER FIELDS ===\nInvoice No: 2627075\nInvoice Amount: 280754\n"
            "Vendor: Supreme Packs\n\n=== LINE ITEMS ===\n"
            "Item 1:\n  Product: Corrugated box for eMpower 10kg\n  HSN: 481910\n  Quantity: 4040\n"
            "  Rate: 41\n  CGST: 4141.00\n  SGST: 4141.00\n  Amount: 165640\n\n"
            "Item 2:\n  Product: Corrugated box for eMpower 20kg(4*5kg)\n  HSN: 481910\n  Quantity: 1330\n"
            "  Rate: 76.50\n  CGST: 2543.63\n  SGST: 2543.63\n  Amount: 101745\n\n"
            "=== TOTALS ===\nTaxable Amount: 267385.00\nTotal Amount After Tax: 280754.00\n"
        )
        p = _parse_plain_text_response(text)
        for it in p['items']:
            self.assertEqual(float(it['cgst']), 2.5)
            self.assertEqual(float(it['sgst']), 2.5)
        self.assertEqual([round(i['rate'], 2) for i in p['items']], [41.0, 76.5])
        self.assertEqual(float(p['invoice_amount']), 280754.0)

    def _supreme_no_gst(self, igst=False):
        return (
            "=== HEADER FIELDS ===\nInvoice No: 2627075\nInvoice Amount: 280754\nVendor: Supreme Packs\n\n"
            "=== LINE ITEMS ===\nItem 1:\n  Product: Corrugated box 10kg\n  Quantity: 4040\n  Rate: 41\n"
            "  Amount: 165640\n\nItem 2:\n  Product: Corrugated box 20kg\n  Quantity: 1330\n  Rate: 76.50\n"
            "  Amount: 101745\n\n=== TOTALS ===\nTaxable Amount: 267385.00\n"
            + ("Add: IGST: 13369.26\n" if igst else "Add: CGST: 6684.63\nAdd: SGST: 6684.63\n")
            + "Total Amount After Tax: 280754.00\n"
        )

    def test_missing_gst_is_derived_from_totals_as_cgst_sgst(self):
        # Live read of Supreme Packs 2627075 returned no GST % at all.
        p = _parse_plain_text_response(self._supreme_no_gst())
        for it in p['items']:
            self.assertEqual(float(it['cgst']), 2.5)
            self.assertEqual(float(it['sgst']), 2.5)
            self.assertIn(it.get('igst'), (None, ''))

    def test_missing_gst_is_derived_as_igst_when_bill_says_igst(self):
        p = _parse_plain_text_response(self._supreme_no_gst(igst=True))
        for it in p['items']:
            self.assertEqual(float(it['igst']), 5.0)

    def test_missing_gst_not_guessed_when_total_fits_no_slab(self):
        text = self._supreme_no_gst().replace('Invoice Amount: 280754', 'Invoice Amount: 290000')
        p = _parse_plain_text_response(text)
        for it in p['items']:
            self.assertFalse(any(it.get(k) for k in ('cgst', 'sgst', 'igst', 'tax')))

    def _supreme_total_column(self, r1, r2):
        # Live bad read: "Total" column (incl. GST) taken as the line amount.
        return (
            "=== HEADER FIELDS ===\nInvoice No: 2627075\nInvoice Amount: 280754.26\nVendor: Supreme Packs\n\n"
            f"=== LINE ITEMS ===\nItem 1:\n  Product: Corrugated box 10kg\n  Quantity: 4040\n  Rate: {r1}\n"
            f"  Amount: 173922.00\n\nItem 2:\n  Product: Corrugated box 20kg\n  Quantity: 1330\n  Rate: {r2}\n"
            "  Amount: 106832.26\n\n=== TOTALS ===\nTaxable Amount: 267385.00\nTotal Tax: 13369.26\n"
            "Total Amount After Tax: 280754.00\n"
        )

    def _assert_supreme_right(self, p):
        self.assertEqual([round(i['rate'], 4) for i in p['items']], [41.0, 76.5])
        self.assertEqual([round(i['amount'], 2) for i in p['items']], [165640.0, 101745.0])
        for it in p['items']:
            self.assertEqual(float(it['cgst']), 2.5)
            self.assertEqual(float(it['sgst']), 2.5)

    def test_total_column_as_amount_with_printed_rate_keeps_the_rate(self):
        self._assert_supreme_right(_parse_plain_text_response(self._supreme_total_column(41, 76.50)))

    def test_total_column_as_amount_with_tax_inclusive_rate_is_deflated(self):
        self._assert_supreme_right(_parse_plain_text_response(self._supreme_total_column(43.05, 80.325)))

    def test_qtek_single_line_bill_unchanged(self):
        text = (
            "=== HEADER FIELDS ===\nInvoice No: Q1980/26-27\nInvoice Amount: 28320\n"
            "Vendor: Qtek Labels Private Limited\n\n=== LINE ITEMS ===\nItem 1:\n"
            "  Product: Labels\n  Quantity: 10000\n  UOM: Nos\n  Rate: 2.40\n"
            "  CGST: 9\n  SGST: 9\n  Amount: 24000\n\n=== TOTALS ===\nTotal: 28320.00\n"
        )
        p = _parse_plain_text_response(text)
        self.assertEqual(round(p['items'][0]['rate'], 4), 2.40)
        self.assertEqual(round(p['items'][0]['amount'], 2), 24000.00)
        self.assertEqual(float(p['invoice_amount']), 28320.00)


def _arun_3814(shipping_line='Shipping charge: 3500.00 (GST18 (18%))'):
    return (
        "=== HEADER FIELDS ===\nInvoice No: AC/26-27/3814\nInvoice Amount: 78820.82\n"
        "Vendor: Arun Canns Private Limited\n\n=== LINE ITEMS ===\n"
        "Item 1:\n  Product: HDPE CONTAINER (250ML TAPPER YELLOW)\n  HSN: 39233090\n  Quantity: 3762\n"
        "  UOM: pcs\n  Rate: 10.40\n  Amount: 39124.80\n\n"
        "Item 2:\n  Product: MEASURING CUP - 75ML\n  HSN: 39235010\n  Quantity: 8250\n  UOM: pcs\n"
        "  Rate: 2.93\n  Amount: 24172.50\n\n"
        f"=== TOTALS ===\nSub Total: 63297.30\n{shipping_line}\nCGST9 (9%): 6011.76\n"
        "SGST9 (9%): 6011.76\nTotal: 78820.82\n"
    )


class InvoiceChargesTests(SimpleTestCase):

    def test_shipping_charge_with_printed_gst(self):
        p = _parse_plain_text_response(_arun_3814())
        self.assertEqual(len(p['items']), 2)
        self.assertEqual(p['charges'], [{'type': 'SHIPPING', 'label': 'Shipping charge',
                                         'amount': 3500.0, 'gst': 18.0}])

    def test_shipping_charge_gst_derived_from_total(self):
        p = _parse_plain_text_response(_arun_3814('Shipping charge: 3500.00'))
        self.assertEqual(p['charges'][0]['amount'], 3500.0)
        self.assertEqual(p['charges'][0]['gst'], 18.0)

    def test_freight_listed_as_an_item_moves_to_charges(self):
        # Gemini Pack G26-27/0643 prints freight as item 2 (1 x 6000).
        text = (
            "=== HEADER FIELDS ===\nInvoice No: G26-27/0643\nInvoice Amount: 265816\nVendor: Gemini Pack\n\n"
            "=== LINE ITEMS ===\nItem 1:\n  Product: 5 ply corrugated paper boxes\n  Quantity: 1990\n"
            "  UOM: set\n  Rate: 124.20\n  Amount: 247158\n\nItem 2:\n  Product: freight\n  Quantity: 1\n"
            "  Rate: 6000\n  Amount: 6000\n\n=== TOTALS ===\nTotal Amount Before Tax: 253158.00\n"
            "CGST @ 2.5%: 6328.95\nSGST @ 2.5%: 6328.95\nTotal Invoice Value: 265816.00\n"
        )
        p = _parse_plain_text_response(text)
        self.assertEqual([i['product_name'] for i in p['items']], ['5 ply corrugated paper boxes'])
        self.assertEqual(p['charges'], [{'type': 'OTHER', 'label': 'Freight', 'amount': 6000.0, 'gst': 5.0}])

    def test_bill_without_charges_has_empty_list(self):
        p = _parse_plain_text_response(_bill_157([0.47, 0.70, 3.90], [775.50, 2100, 9360], '14437.00'))
        self.assertEqual(p['charges'], [])


class RepairAddsMissingLinesTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('repair_tester', 'r@t.com', 'Test@12345')
        cls.co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP', warehouse_code='TVP', company=cls.co,
                                          warehouse_type='FACTORY')
        cls.vendor = Vendor.objects.create(vendor_name='Shree Kumaran Prints', vendor_code='SKP',
                                           company=cls.co)
        mk = lambda name, sku: Product.objects.create(
            product_name=name, sku_code=sku, product_type='GOODS', goods_sub_type='PACKING_MATERIAL')
        cls.box = mk('Label Empower L Box', 'PM-BOX')
        cls.drum = mk('Label Empower G Drum - 25/50 Kg', 'PM-DRUM')
        cls.sticker = mk('Label Batch No Sticker', 'PM-STK')

        cls.ra = ReceiptAdvice.objects.create(vendor=cls.vendor, warehouse=cls.wh, created_by=cls.user)
        PackingMaterialLine.objects.create(receipt=cls.ra, packaging_sku=cls.box,
                                           quantity=Decimal('3000'), uom='NOS')
        PackingMaterialLine.objects.create(receipt=cls.ra, packaging_sku=cls.drum,
                                           quantity=Decimal('2400'), uom='NOS')

    def _extraction(self):
        return {
            'invoice_no': '157', 'invoice_date': '2026-12-12', 'invoice_amount': 14437.0,
            'items': [
                {'product_name': 'Label - Batch No Sticker', 'hsn': '48211020', 'quantity': 1650,
                 'uom': 'Nos', 'rate': 0.47, 'amount': 775.5, 'cgst': 9, 'sgst': 9},
                {'product_name': 'Labels - EMP Box Wrapper', 'hsn': '48211020', 'quantity': 3000,
                 'uom': 'Nos', 'rate': 0.70, 'amount': 2100, 'cgst': 9, 'sgst': 9},
                {'product_name': 'Drum Label - 25/50 Kg', 'hsn': '48211020', 'quantity': 2400,
                 'uom': 'Nos', 'rate': 3.90, 'amount': 9360, 'cgst': 9, 'sgst': 9},
            ],
        }

    def test_plan_offers_unmatched_item_as_addition_with_master_product(self):
        plan = build_plan(self.ra, self._extraction())
        self.assertEqual(len(plan['additions']), 1)
        add = plan['additions'][0]
        self.assertEqual(add['product_id'], str(self.sticker.id))
        self.assertEqual(add['kind'], 'packing')
        self.assertEqual(Decimal(str(add['qty'])), Decimal('1650'))
        self.assertEqual(plan['unmatched'], [])

    def test_apply_with_key_creates_the_packing_line(self):
        data = self._extraction()
        key = build_plan(self.ra, data)['additions'][0]['key']
        apply_plan(self.ra, data, self.user, add_keys=[key])
        line = PackingMaterialLine.objects.get(receipt=self.ra, packaging_sku=self.sticker)
        self.assertEqual(line.quantity, Decimal('1650'))
        self.assertEqual(line.rate, Decimal('0.47'))
        self.assertEqual(line.uom, 'NOS')
        self.assertEqual(line.hsn_code, '48211020')
        self.assertEqual(line.gst_percentage, Decimal('18'))
        self.assertEqual(self.ra.packing_materials.count(), 3)

    def test_apply_without_key_adds_nothing(self):
        apply_plan(self.ra, self._extraction(), self.user, add_keys=[])
        self.assertEqual(self.ra.packing_materials.count(), 2)

    def test_long_bill_description_still_matches_short_master_name(self):
        # Live read: the model returns the size/spec text after the name.
        data = self._extraction()
        data['items'][0]['product_name'] = ('Label - Batch No Sticker (115 x 10 mm) '
                                            'Full Size Gumming - Digital Print out')
        plan = build_plan(self.ra, data)
        self.assertEqual(len(plan['additions']), 1)
        self.assertEqual(plan['additions'][0]['product_id'], str(self.sticker.id))

    def test_item_with_no_master_product_stays_unmatched(self):
        data = self._extraction()
        data['items'][0]['product_name'] = 'Completely Unknown Widget XYZ'
        plan = build_plan(self.ra, data)
        self.assertEqual(plan['additions'], [])
        self.assertEqual(len(plan['unmatched']), 1)
        self.assertIn('closest', plan['unmatched'][0])

    def _check(self, plan, code):
        return next((c for c in plan['checks'] if c['code'] == code), None)

    def test_checks_on_a_clean_bill(self):
        plan = build_plan(self.ra, self._extraction())
        self.assertEqual(self._check(plan, 'items')['level'], 'warn')  # 1 to add
        self.assertEqual(self._check(plan, 'line_math')['level'], 'ok')
        self.assertEqual(self._check(plan, 'total')['level'], 'ok')
        self.assertEqual(self._check(plan, 'gst')['level'], 'ok')
        self.assertIn('3 item', self._check(plan, 'items')['message'])

    def test_check_flags_line_math_and_total_mismatch(self):
        data = self._extraction()
        data['items'][2]['amount'] = 936000
        plan = build_plan(self.ra, data)
        self.assertEqual(self._check(plan, 'line_math')['level'], 'error')
        self.assertIn('Drum Label', self._check(plan, 'line_math')['message'])
        self.assertEqual(self._check(plan, 'total')['level'], 'error')

    def test_check_flags_received_vs_billed_qty(self):
        line = self.ra.packing_materials.get(packaging_sku=self.box)
        line.quantity = Decimal('3010')
        line.save()
        plan = build_plan(self.ra, self._extraction())
        c = self._check(plan, 'qty')
        self.assertEqual(c['level'], 'warn')
        self.assertIn('3010', c['message'].replace(',', ''))

    def test_check_flags_lowering_invoice_amount_and_missing_gst(self):
        self.ra.invoice_amount = Decimal('14437.00')
        self.ra.save()
        data = self._extraction()
        data['invoice_amount'] = 12235.5
        for it in data['items']:
            it.pop('cgst'); it.pop('sgst')
        plan = build_plan(self.ra, data)
        self.assertEqual(self._check(plan, 'invoice_amount')['level'], 'warn')
        self.assertEqual(self._check(plan, 'gst')['level'], 'warn')

    def test_impossible_gst_rate_is_never_proposed_and_is_flagged(self):
        data = self._extraction()
        data['items'][2].update(cgst=2543.63, sgst=2543.63)
        plan = build_plan(self.ra, data)
        for l in plan['lines']:
            for attr in ('cgst_percentage', 'sgst_percentage', 'gst_percentage'):
                if attr in l['changes']:
                    self.assertLessEqual(Decimal(l['changes'][attr]['new']), Decimal('28'))
        c = self._check(plan, 'gst')
        self.assertEqual(c['level'], 'error')
        self.assertIn('Drum Label', c['message'])
        apply_plan(self.ra, data, self.user, add_keys=[])  # must not crash

    def test_charges_count_in_the_total_check_and_are_saved(self):
        data = self._extraction()
        data['invoice_amount'] = 14437.0 + 4130.0
        data['charges'] = [{'type': 'SHIPPING', 'label': 'Shipping charge', 'amount': 3500.0, 'gst': 18.0}]
        plan = build_plan(self.ra, data)
        self.assertEqual(self._check(plan, 'total')['level'], 'ok')
        self.assertIn('Shipping', self._check(plan, 'charges')['message'])
        self.assertIn('invoice_charges', plan['header'])
        apply_plan(self.ra, data, self.user, add_keys=[])
        self.ra.refresh_from_db()
        self.assertEqual(self.ra.invoice_charges[0]['amount'], 3500.0)

    def test_endpoint_preview_then_apply_end_to_end(self):
        """The real HTTP path: upload an image → preview → apply (AI stubbed)."""
        import io, json
        from unittest import mock
        from PIL import Image
        from django.core.files.uploadedfile import SimpleUploadedFile
        from rest_framework.test import APIClient
        from purchase.models import PurchaseAttachment

        buf = io.BytesIO()
        Image.new('RGB', (200, 280), 'white').save(buf, format='JPEG')
        img = lambda: SimpleUploadedFile('bill157.jpg', buf.getvalue(), content_type='image/jpeg')
        c = APIClient()
        c.force_authenticate(self.user)
        url = f'/api/purchase/receipts/{self.ra.id}/repair-invoice/'
        stub = dict(self._extraction(), extraction_status='success', vendor_name='Shree Kumaran Prints')
        with mock.patch('purchase.receipt_gemini_extractor.extract_receipt', return_value=stub):
            r = c.post(url, {'mode': 'preview', 'file': img()}, format='multipart')
        self.assertEqual(r.status_code, 200, r.content[:500])
        keys = [a['key'] for a in r.data['plan']['additions']]
        self.assertEqual(len(keys), 1)

        r = c.post(url, {'mode': 'apply', 'file': img(),
                         'extraction': json.dumps(r.data['extraction']),
                         'add_lines': json.dumps(keys)}, format='multipart')
        self.assertEqual(r.status_code, 200, r.content[:500])
        self.assertEqual(self.ra.packing_materials.count(), 3)
        self.assertTrue(PurchaseAttachment.objects.filter(module='RECEIPT', record_id=self.ra.id).exists())

    def test_goods_product_is_added_as_receipt_line(self):
        rm = Product.objects.create(product_name='Neem Seed', sku_code='RM-NEEM',
                                    product_type='GOODS', goods_sub_type='RAW_MATERIAL')
        data = self._extraction()
        data['items'][0].update(product_name='Neem Seed', uom='Kg', quantity=500, rate=42)
        key = build_plan(self.ra, data)['additions'][0]['key']
        apply_plan(self.ra, data, self.user, add_keys=[key])
        line = ReceiptLine.objects.get(receipt=self.ra, product=rm)
        self.assertEqual(line.quantity_received, Decimal('500'))
        self.assertEqual(line.uom, 'KG')
        self.assertEqual(line.line_no, 1)
