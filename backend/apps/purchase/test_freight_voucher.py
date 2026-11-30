"""Freight-payment Tally voucher numbering — FP/{CODE}/{FY}/{NNNN}.

Proves the number the ERP mints (and Tally then follows):
  * short company code from the trade name (SS Biochem -> SSB, United Agro -> UAI)
  * FY label resets Apr-Mar
  * running number is per company + FY, zero-padded to 4
  * mint scans existing PaymentMade.tally_voucher_no and returns max+1
  * undo/gap tolerance: a deleted voucher's number is NOT reused
"""
import datetime
from decimal import Decimal

from django.test import TestCase

from core.models import Company
from master.models import Vendor
from purchase.models import PaymentMade
from purchase.freight_voucher import (
    company_short_code, fy_label, voucher_prefix, mint_freight_voucher_no,
)

DEC = datetime.date(2026, 12, 12)   # FY 26-27
FEB = datetime.date(2026, 2, 10)    # FY 25-26


class FreightVoucherTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.ss = Company.objects.create(company_code='COMP01', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.uai = Company.objects.create(company_code='COMP02', legal_name='United Agro', trade_name='United Agro')
        cls.v = Vendor.objects.create(vendor_name='Sri Balaji Transports', vendor_code='V-1', company=cls.ss)

    def _pay(self, vno, date=DEC):
        return PaymentMade.objects.create(
            vendor=self.v, payment_date=date, amount=Decimal('1000'),
            tally_voucher_no=vno, payment_category='VENDOR')

    # ── pure helpers ──────────────────────────────────────────────────
    def test_short_code_from_name(self):
        self.assertEqual(company_short_code(self.ss), 'SSB')
        self.assertEqual(company_short_code(self.uai), 'UAI')

    def test_fy_label_resets_april(self):
        self.assertEqual(fy_label(DEC), '26-27')
        self.assertEqual(fy_label(FEB), '25-26')
        self.assertEqual(fy_label(datetime.date(2026, 4, 1)), '26-27')
        self.assertEqual(fy_label(datetime.date(2026, 3, 31)), '25-26')

    def test_prefix_shape(self):
        self.assertEqual(voucher_prefix(self.ss, DEC), 'FP/SSB/26-27/')

    # ── minting ───────────────────────────────────────────────────────
    def test_first_number_is_0001(self):
        self.assertEqual(mint_freight_voucher_no(self.ss, DEC), 'FP/SSB/26-27/0001')

    def test_runs_sequentially(self):
        self._pay('FP/SSB/26-27/0001')
        self._pay('FP/SSB/26-27/0002')
        self.assertEqual(mint_freight_voucher_no(self.ss, DEC), 'FP/SSB/26-27/0003')

    def test_series_is_per_company(self):
        self._pay('FP/SSB/26-27/0001')
        # UAI starts its OWN series at 0001, not continuing SSB's
        self.assertEqual(mint_freight_voucher_no(self.uai, DEC), 'FP/UAI/26-27/0001')

    def test_series_is_per_fy(self):
        self._pay('FP/SSB/26-27/0005')
        # a payment dated in the previous FY starts that FY's series fresh
        self.assertEqual(mint_freight_voucher_no(self.ss, FEB), 'FP/SSB/25-26/0001')

    def test_gap_not_reused_after_delete(self):
        self._pay('FP/SSB/26-27/0001')
        p2 = self._pay('FP/SSB/26-27/0002')
        self._pay('FP/SSB/26-27/0003')
        p2.delete()  # void the middle one
        # next is 0004 (max+1), NOT the freed 0002 — gaps are fine, like Tally
        self.assertEqual(mint_freight_voucher_no(self.ss, DEC), 'FP/SSB/26-27/0004')

    def test_ignores_non_freight_vouchers(self):
        # ordinary PAY- payments must not perturb the FP series
        PaymentMade.objects.create(vendor=self.v, payment_date=DEC, amount=Decimal('5'))  # PAY-...
        self.assertEqual(mint_freight_voucher_no(self.ss, DEC), 'FP/SSB/26-27/0001')
