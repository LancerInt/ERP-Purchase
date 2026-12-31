"""One-time renumber PUR-2026-00027 -> PUR-2026-00011 (migration 0032).

Run: python manage.py test purchase.test_rename_receipt_00027
"""
import importlib
from datetime import datetime
from decimal import Decimal

from django.apps import apps as django_apps
from django.contrib.auth.models import User
from django.test import TestCase

from core.models import Company, Warehouse
from master.models import Vendor
from purchase.models import FreightAdviceInbound, ReceiptAdvice, VendorCredit

mig = importlib.import_module('purchase.migrations.0032_rename_receipt_pur_2026_00027')


class RenameReceiptTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('rn', 'r@x.com', 'pw')
        co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=co, warehouse_type='FACTORY')
        cls.arun = Vendor.objects.create(vendor_name='Arun cans private limited', vendor_code='AC', company=co)

    def make(self, no, invoice='', vendor=None):
        r = ReceiptAdvice.objects.create(warehouse=self.wh, vendor=vendor or self.arun, invoice_no=invoice)
        ReceiptAdvice.objects.filter(pk=r.pk).update(receipt_advice_no=no)
        return ReceiptAdvice.objects.get(pk=r.pk)

    def setUp(self):
        for n in (10, 12, 25):
            self.make(f'PUR-2026-{n:05d}')
        self.r = self.make('PUR-2026-00027', invoice='AC/26-27/3814')

    def test_renames_the_arun_receipt_and_its_text_tags(self):
        vc = VendorCredit.objects.create(vendor=self.arun, credit_type='DEBIT', total_amount=Decimal('0'),
                                         credit_date=datetime(2026, 12, 29).date(),
                                         reason='Auto-generated debit note for Receipt PUR-2026-00027 shortfall '
                                                '[auto:receipt=PUR-2026-00027]')
        fa = FreightAdviceInbound.objects.create(receipt_advice=self.r, base_amount=Decimal('0'),
                                                 payable_amount=Decimal('0'),
                                                 remarks='Freight billed on vendor invoice AC/26-27/3814 '
                                                         '(receipt PUR-2026-00027) — paid in the vendor bill')
        mig.forwards(django_apps, None)
        self.r.refresh_from_db()
        self.assertEqual(self.r.receipt_advice_no, 'PUR-2026-00011')
        vc.refresh_from_db()
        fa.refresh_from_db()
        self.assertIn('[auto:receipt=PUR-2026-00011]', vc.reason)
        self.assertNotIn('00027', vc.reason)
        self.assertIn('(receipt PUR-2026-00011)', fa.remarks)

    def test_next_new_receipt_continues_after_25(self):
        mig.forwards(django_apps, None)
        if datetime.now().year != 2026:
            self.skipTest('numbers carry the calendar year; this check is for 2026')
        new = ReceiptAdvice.objects.create(warehouse=self.wh, vendor=self.arun)
        self.assertEqual(new.receipt_advice_no, 'PUR-2026-00026')

    def test_does_nothing_for_another_receipt_or_when_11_is_taken(self):
        other = self.make('PUR-2026-00030', invoice='SOMETHING-ELSE')
        ReceiptAdvice.objects.filter(pk=self.r.pk).update(invoice_no='DIFFERENT')
        mig.forwards(django_apps, None)
        self.assertTrue(ReceiptAdvice.objects.filter(receipt_advice_no='PUR-2026-00027').exists())
        self.assertFalse(ReceiptAdvice.objects.filter(receipt_advice_no='PUR-2026-00011').exists())
        other.refresh_from_db()
        self.assertEqual(other.receipt_advice_no, 'PUR-2026-00030')
        # 00011 already used: the Arun receipt keeps 00027.
        ReceiptAdvice.objects.filter(pk=self.r.pk).update(invoice_no='AC/26-27/3814')
        self.make('PUR-2026-00011')
        mig.forwards(django_apps, None)
        self.r.refresh_from_db()
        self.assertEqual(self.r.receipt_advice_no, 'PUR-2026-00027')

    def test_reversible(self):
        mig.forwards(django_apps, None)
        mig.backwards(django_apps, None)
        self.r.refresh_from_db()
        self.assertEqual(self.r.receipt_advice_no, 'PUR-2026-00027')


mig33 = importlib.import_module('purchase.migrations.0033_free_deleted_receipt_numbers')


class FreeDeletedNumbersTests(TestCase):
    """The live case: deleted receipts are only hidden, so PUR-2026-00011 and the
    duplicate PUR-2026-00026 still hold their numbers (0032 did nothing)."""

    @classmethod
    def setUpTestData(cls):
        co = Company.objects.create(legal_name='SSB', company_code='SSB')
        cls.wh = Warehouse.objects.create(name='TVP-SS', warehouse_code='TVPSS', company=co, warehouse_type='FACTORY')
        cls.arun = Vendor.objects.create(vendor_name='Arun cans private limited', vendor_code='AC', company=co)

    def make(self, no, invoice='', active=True):
        r = ReceiptAdvice.objects.create(warehouse=self.wh, vendor=self.arun, invoice_no=invoice)
        ReceiptAdvice.objects.filter(pk=r.pk).update(receipt_advice_no=no, is_active=active)
        return ReceiptAdvice.objects.get(pk=r.pk)

    def setUp(self):
        self.active = {n: self.make(f'PUR-2026-{n:05d}') for n in (10, 12, 25)}
        self.hidden11 = self.make('PUR-2026-00011', active=False)
        self.hidden26 = self.make('PUR-2026-00026', invoice='AC/26-27/3814', active=False)   # the deleted duplicate
        self.hidden5 = self.make('PUR-2026-00005', active=False)                          # below 25: left alone
        self.r = self.make('PUR-2026-00027', invoice='AC/26-27/3814')

    def test_0032_alone_does_nothing_because_00011_is_hidden_not_gone(self):
        mig.forwards(django_apps, None)
        self.r.refresh_from_db()
        self.assertEqual(self.r.receipt_advice_no, 'PUR-2026-00027')

    def test_frees_hidden_numbers_renames_and_next_is_26(self):
        mig.forwards(django_apps, None)
        mig33.forwards(django_apps, None)
        for obj in (self.r, self.hidden11, self.hidden26, self.hidden5):
            obj.refresh_from_db()
        self.assertEqual(self.r.receipt_advice_no, 'PUR-2026-00011')
        self.assertEqual(self.hidden11.receipt_advice_no, 'DEL-PUR-2026-00011')
        self.assertEqual(self.hidden26.receipt_advice_no, 'DEL-PUR-2026-00026')
        self.assertEqual(self.hidden5.receipt_advice_no, 'PUR-2026-00005')
        for n, obj in self.active.items():
            obj.refresh_from_db()
            self.assertEqual(obj.receipt_advice_no, f'PUR-2026-{n:05d}')
        if datetime.now().year == 2026:
            new = ReceiptAdvice.objects.create(warehouse=self.wh, vendor=self.arun)
            self.assertEqual(new.receipt_advice_no, 'PUR-2026-00026')

    def test_reversible(self):
        mig33.forwards(django_apps, None)
        mig33.backwards(django_apps, None)
        for obj in (self.r, self.hidden11, self.hidden26):
            obj.refresh_from_db()
        self.assertEqual((self.r.receipt_advice_no, self.hidden11.receipt_advice_no, self.hidden26.receipt_advice_no),
                         ('PUR-2026-00027', 'PUR-2026-00011', 'PUR-2026-00026'))

    def test_never_touches_another_database(self):
        ReceiptAdvice.objects.filter(pk=self.r.pk).update(invoice_no='OTHER')
        mig33.forwards(django_apps, None)
        self.hidden11.refresh_from_db()
        self.assertEqual(self.hidden11.receipt_advice_no, 'PUR-2026-00011')
