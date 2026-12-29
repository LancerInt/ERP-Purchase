"""Vendor-billed freight (shipping on the vendor's own invoice) → Freight Inward.

Arun Canns AC/26-27/3814 bills "Shipping charge 3,500 + GST 18%" itself. It must
show in the Freight module as ONE invoice-included Freight Inward record, linked
to the receipt from the moment the receipt is saved and to the vendor bill once
it is made — never a second, separately-payable freight.

Run:
  python manage.py test purchase.test_invoice_freight_link --verbosity=2
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase

from core.models import Company, Warehouse
from master.models import Vendor
from purchase.invoice_freight import sync_invoice_freight, sync_receipt_invoice_freight
from purchase.models import FreightAdviceInbound, ReceiptAdvice, VendorBill

SHIPPING = [{'type': 'SHIPPING', 'label': 'Shipping charge', 'amount': 3500.0, 'gst': 18.0}]


class InvoiceFreightLinkTests(TestCase):

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('ifl', 'i@x.com', 'pw')
        cls.co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP', warehouse_code='TVP', company=cls.co,
                                          warehouse_type='FACTORY')
        cls.vendor = Vendor.objects.create(vendor_name='Arun Canns', vendor_code='ARUN', company=cls.co)

    def _receipt(self, charges=SHIPPING):
        return ReceiptAdvice.objects.create(
            vendor=self.vendor, warehouse=self.wh, created_by=self.user,
            invoice_no='AC/26-27/3814', invoice_date=datetime.date(2026, 12, 18),
            invoice_amount=Decimal('78820.82'), invoice_charges=charges)

    def _bill(self, ra, charges):
        return VendorBill.objects.create(
            vendor=self.vendor, warehouse=self.wh, receipt_advice=ra,
            bill_date=datetime.date(2026, 12, 18), vendor_invoice_no='AC/26-27/3814',
            total_amount=Decimal('78820.82'), additional_charges=charges)

    def _fas(self):
        return FreightAdviceInbound.objects.filter(freight_source='INVOICE_INCLUDED')

    def test_shipping_label_counts_as_freight_on_a_bill(self):
        bill = self._bill(None, [{'type': 'SHIPPING', 'label': '', 'amount': '3500', 'add_to_total': True}])
        fa = sync_invoice_freight(bill, self.user)
        self.assertIsNotNone(fa)
        self.assertEqual(fa.base_amount, Decimal('3500'))

    def test_receipt_with_vendor_freight_creates_linked_freight_inward(self):
        ra = self._receipt()
        fa = sync_receipt_invoice_freight(ra, self.user)
        self.assertEqual(self._fas().count(), 1)
        self.assertEqual(fa.receipt_advice_id, ra.id)
        self.assertIsNone(fa.vendor_bill_id)
        self.assertEqual(fa.base_amount, Decimal('3500'))
        self.assertEqual(fa.transport_document_no, 'AC/26-27/3814')
        self.assertEqual(fa.freight_date, datetime.date(2026, 12, 18))

    def test_bill_from_that_receipt_reuses_the_same_freight_record(self):
        ra = self._receipt()
        first = sync_receipt_invoice_freight(ra, self.user)
        bill = self._bill(ra, [{'type': 'SHIPPING', 'label': 'Shipping charge', 'amount': '3500',
                                'gst': '18', 'add_to_total': True}])
        fa = sync_invoice_freight(bill, self.user)
        self.assertEqual(self._fas().count(), 1)
        self.assertEqual(fa.id, first.id)
        self.assertEqual(fa.vendor_bill_id, bill.id)
        self.assertEqual(fa.receipt_advice_id, ra.id)

    def test_resync_is_idempotent_and_removal_deletes(self):
        ra = self._receipt()
        sync_receipt_invoice_freight(ra, self.user)
        sync_receipt_invoice_freight(ra, self.user)
        self.assertEqual(self._fas().count(), 1)
        ra.invoice_charges = []
        ra.save()
        sync_receipt_invoice_freight(ra, self.user)
        self.assertEqual(self._fas().count(), 0)

    def test_receipt_sync_leaves_a_billed_freight_to_the_bill(self):
        ra = self._receipt()
        sync_receipt_invoice_freight(ra, self.user)
        bill = self._bill(ra, [{'type': 'SHIPPING', 'label': 'Shipping charge', 'amount': '3500',
                                'add_to_total': True}])
        sync_invoice_freight(bill, self.user)
        ra.invoice_charges = []
        ra.save()
        sync_receipt_invoice_freight(ra, self.user)   # bill still has the freight
        self.assertEqual(self._fas().count(), 1)

    def _api(self):
        from rest_framework.test import APIClient
        c = APIClient()
        c.force_authenticate(self.user)
        return c

    def test_deleting_the_bill_deletes_its_freight(self):
        ra = self._receipt()
        sync_receipt_invoice_freight(ra, self.user)
        bill = self._bill(ra, [{'type': 'SHIPPING', 'label': 'Shipping charge', 'amount': '3500',
                                'add_to_total': True}])
        sync_invoice_freight(bill, self.user)
        r = self._api().delete(f'/api/purchase/bills/{bill.id}/')
        self.assertIn(r.status_code, (200, 204), r.content[:300])
        self.assertEqual(self._fas().count(), 0)

    def test_deleting_the_bill_also_drops_receipt_freight_never_linked_to_it(self):
        # Live case FA-2026-00001: receipt freight that the bill never adopted.
        ra = self._receipt()
        sync_receipt_invoice_freight(ra, self.user)
        bill = self._bill(ra, [])
        r = self._api().delete(f'/api/purchase/bills/{bill.id}/')
        self.assertIn(r.status_code, (200, 204), r.content[:300])
        self.assertEqual(self._fas().count(), 0)

    def test_deleting_one_bill_leaves_other_receipts_freight(self):
        ra1, ra2 = self._receipt(), self._receipt()
        sync_receipt_invoice_freight(ra1, self.user)
        keep = sync_receipt_invoice_freight(ra2, self.user)
        bill = self._bill(ra1, [])
        self._api().delete(f'/api/purchase/bills/{bill.id}/')
        self.assertEqual(list(self._fas().values_list('id', flat=True)), [keep.id])

    def test_inward_freight_numbers_use_the_FI_prefix(self):
        fa1 = sync_receipt_invoice_freight(self._receipt(), self.user)
        fa2 = sync_receipt_invoice_freight(self._receipt(), self.user)
        year = datetime.date.today().year
        self.assertEqual(fa1.advice_no, f'FI-{year}-00001')
        self.assertEqual(fa2.advice_no, f'FI-{year}-00002')

    def test_migration_renames_FA_to_FI_closing_gaps(self):
        from importlib import import_module
        from django.apps import apps as django_apps
        mk = lambda no: FreightAdviceInbound.objects.create(
            advice_no=no, freight_source='INVOICE_INCLUDED', freight_type='LINEHAUL',
            base_amount=Decimal('3500'), payable_amount=Decimal('3500'), status='DRAFT')
        a = mk('FA-2026-00002')   # live: 00001 was deleted
        b = mk('FA-2026-00005')
        c = mk('FA-2025-00009')
        import_module('purchase.migrations.0030_freight_inward_fi_prefix').forwards(django_apps, None)
        for x in (a, b, c):
            x.refresh_from_db()
        self.assertEqual((a.advice_no, b.advice_no, c.advice_no),
                         ('FI-2026-00001', 'FI-2026-00002', 'FI-2025-00001'))

    def _receipt_with_transport(self):
        from django.core.files.uploadedfile import SimpleUploadedFile
        from purchase.models import PurchaseAttachment
        ra = self._receipt()
        ra.vehicle_number, ra.driver_name, ra.transporter_name = 'TN59DC2876', 'SURESH', 'On bill'
        ra.save()
        PurchaseAttachment.objects.create(
            module='RECEIPT', record_id=ra.id, file_name='AC-26-27-3814.jpg', file_size=3,
            file=SimpleUploadedFile('AC-26-27-3814.jpg', b'abc', content_type='image/jpeg'))
        return ra

    def test_receipt_freight_carries_vehicle_driver_and_the_invoice_attachment(self):
        from purchase.models import PurchaseAttachment
        fa = sync_receipt_invoice_freight(self._receipt_with_transport(), self.user)
        fa.refresh_from_db()
        self.assertEqual((fa.lorry_no, fa.driver_name), ('TN59DC2876', 'SURESH'))
        self.assertTrue(PurchaseAttachment.objects.filter(
            module='FREIGHT', record_id=fa.id, file_name='AC-26-27-3814.jpg').exists())

    def test_attachment_is_not_copied_twice(self):
        from purchase.models import PurchaseAttachment
        ra = self._receipt_with_transport()
        fa = sync_receipt_invoice_freight(ra, self.user)
        sync_receipt_invoice_freight(ra, self.user)
        self.assertEqual(PurchaseAttachment.objects.filter(module='FREIGHT', record_id=fa.id).count(), 1)

    def test_freight_list_shows_receipt_transporter_name(self):
        ra = self._receipt_with_transport()
        fa = sync_receipt_invoice_freight(ra, self.user)
        r = self._api().get(f'/api/purchase/freight/{fa.id}/')
        self.assertEqual(r.status_code, 200, r.content[:300])
        self.assertEqual(r.data['transporter_name'], 'On bill')
        self.assertEqual(r.data['lorry_no'], 'TN59DC2876')

    def test_backfill_migration_fills_existing_record(self):
        from importlib import import_module
        from django.apps import apps as django_apps
        from purchase.models import PurchaseAttachment
        ra = self._receipt_with_transport()
        fa = FreightAdviceInbound.objects.create(   # as live FI-2026-00001: no lorry, no files
            receipt_advice=ra, freight_source='INVOICE_INCLUDED', freight_type='LINEHAUL',
            base_amount=Decimal('3500'), payable_amount=Decimal('3500'), status='DRAFT')
        mod = import_module('purchase.migrations.0031_invoice_freight_backfill_transport')
        mod.forwards(django_apps, None)
        mod.forwards(django_apps, None)   # idempotent
        fa.refresh_from_db()
        self.assertEqual((fa.lorry_no, fa.driver_name), ('TN59DC2876', 'SURESH'))
        self.assertEqual(PurchaseAttachment.objects.filter(module='FREIGHT', record_id=fa.id).count(), 1)

    def test_transporter_shows_on_bill_for_invoice_freight_without_one(self):
        # Live FI-2026-00002: old receipt PUR-00012 has no transporter text.
        fa = sync_receipt_invoice_freight(self._receipt(), self.user)
        r = self._api().get(f'/api/purchase/freight/{fa.id}/')
        self.assertEqual(r.data['transporter_name'], 'On bill')

    def test_auto_fill_fills_blank_vehicle_and_transporter_then_freight(self):
        from purchase.receipt_repair import build_plan, apply_plan
        ra = self._receipt()      # no vehicle / transporter, like old PUR-00012
        data = {'invoice_no': 'G26-27/0643', 'invoice_amount': 265816, 'vehicle_no': 'TN 14 4433',
                'items': [], 'charges': [{'type': 'OTHER', 'label': 'Freight', 'amount': 6000, 'gst': 5}]}
        plan = build_plan(ra, data)
        self.assertEqual(plan['header']['vehicle_number']['new'], 'TN 14 4433')
        self.assertEqual(plan['header']['transporter_name']['new'], 'On bill')
        apply_plan(ra, data, self.user, add_keys=[])
        ra.refresh_from_db()
        self.assertEqual((ra.vehicle_number, ra.transporter_name), ('TN 14 4433', 'On bill'))
        fa = self._fas().get(receipt_advice=ra)
        self.assertEqual(fa.lorry_no, 'TN 14 4433')

    def test_auto_fill_never_overwrites_an_existing_vehicle(self):
        from purchase.receipt_repair import build_plan
        ra = self._receipt_with_transport()
        data = {'vehicle_no': 'XX 00 0000', 'items': [], 'charges': SHIPPING}
        plan = build_plan(ra, data)
        self.assertNotIn('vehicle_number', plan['header'])
        self.assertNotIn('transporter_name', plan['header'])

    def test_non_freight_charge_creates_nothing(self):
        ra = self._receipt([{'type': 'INSURANCE', 'label': 'Insurance', 'amount': 500.0, 'gst': 18.0}])
        self.assertIsNone(sync_receipt_invoice_freight(ra, self.user))
        self.assertEqual(self._fas().count(), 0)

    def test_saving_a_receipt_through_the_api_creates_it(self):
        from rest_framework.test import APIClient
        ra = self._receipt()
        c = APIClient()
        c.force_authenticate(self.user)
        r = c.patch(f'/api/purchase/receipts/{ra.id}/', {'remarks': 'touch'}, format='json')
        self.assertEqual(r.status_code, 200, r.content[:400])
        self.assertEqual(self._fas().filter(receipt_advice=ra).count(), 1)
