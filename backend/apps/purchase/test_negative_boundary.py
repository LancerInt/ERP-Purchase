"""Negative + Boundary Value tests — payments, TDS thresholds, freight edges.

Negative: zero/negative amounts, overpayment, missing fields, cancelled bills.
Boundary: exact threshold values for 194Q ₹50L, 194C ₹30K/₹1L, freight GTA,
MSME due dates, payment status transitions.
"""
import datetime
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import TestCase as PureTestCase

from django.test import TestCase

D = Decimal
TODAY = date.today()


# ═══════════════════════════════════════════════════════════════════════════
#  NEGATIVE — TDS FRESH (pure, no DB)
# ═══════════════════════════════════════════════════════════════════════════

class TdsFreshNegativeTests(PureTestCase):

    def _profile(self, **kw):
        from purchase.tds_fresh import tds_profile
        defaults = dict(pan='ABCDE1234F', category='GOODS', party_type='COMPANY',
                        is_msme=False, transporter_decl=False,
                        fy_aggregate=0, this_bill_base=0)
        defaults.update(kw)
        return tds_profile(defaults)

    def test_all_none_fields_safe(self):
        from purchase.tds_fresh import tds_profile
        p = tds_profile({'pan': None, 'category': None, 'party_type': None,
                         'is_msme': None, 'transporter_decl': None,
                         'fy_aggregate': None, 'this_bill_base': None})
        self.assertIn(p['section'], ('206AA', '194Q'))

    def test_empty_dict_safe(self):
        from purchase.tds_fresh import tds_profile
        p = tds_profile({})
        self.assertEqual(p['section'], '206AA')

    def test_tds_due_zero_rate(self):
        from purchase.tds_fresh import tds_due
        self.assertEqual(tds_due({'rate': D('0'), 'base': D('999999')}), D('0.00'))

    def test_tds_due_none_base_zero_taxable(self):
        from purchase.tds_fresh import tds_due
        self.assertEqual(tds_due({'rate': D('0.02'), 'base': None}, taxable_base=0), D('0.00'))

    def test_tds_due_negative_taxable(self):
        from purchase.tds_fresh import tds_due
        result = tds_due({'rate': D('0.02'), 'base': None}, taxable_base=-5000)
        self.assertEqual(result, D('-100.00'))

    def test_missing_keys_via_object(self):
        from purchase.tds_fresh import tds_profile
        v = SimpleNamespace()
        p = tds_profile(v)
        self.assertEqual(p['section'], '206AA')

    def test_negative_fy_aggregate(self):
        p = self._profile(fy_aggregate=-100000)
        self.assertEqual(p['section'], '194Q')
        self.assertEqual(p['rate'], D('0'))


# ═══════════════════════════════════════════════════════════════════════════
#  NEGATIVE — FREIGHT RULES (pure, no DB)
# ═══════════════════════════════════════════════════════════════════════════

class FreightNegativeTests(PureTestCase):

    def test_zero_amount_freight_tds(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(0, is_individual=True, has_pan=True), D('0.00'))

    def test_negative_amount_freight_tds(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(-10000, is_individual=True, has_pan=True), D('0.00'))

    def test_msme_disallowance_not_protected(self):
        from purchase.freight_rules import msme_disallowance
        self.assertEqual(
            msme_disallowance(D('50000'), 'MEDIUM', False, TODAY, TODAY + timedelta(60), False),
            D('0.00'))

    def test_msme_disallowance_blank_category(self):
        from purchase.freight_rules import msme_disallowance
        self.assertEqual(
            msme_disallowance(D('50000'), '', False, TODAY, TODAY + timedelta(60), False),
            D('0.00'))

    def test_gta_exempt_zero_freight(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('0'), single_carriage=True))

    def test_rcm_all_false(self):
        from purchase.freight_rules import rcm_applies
        self.assertFalse(rcm_applies(is_gta=False, gta_opted_forward_charge=False, exempt=False))


# ═══════════════════════════════════════════════════════════════════════════
#  NEGATIVE — TDS ENGINE HELPERS (pure, no DB)
# ═══════════════════════════════════════════════════════════════════════════

class TdsEngineNegativeTests(PureTestCase):

    def test_derive_pan_status_no_attributes(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace()
        self.assertEqual(derive_pan_status(v), 'VALID')

    def test_deductee_from_pan_empty(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertIsNone(deductee_category_from_pan(''))
        self.assertIsNone(deductee_category_from_pan(None))

    def test_derive_deductee_no_attributes(self):
        from purchase.tds_engine import derive_deductee_category
        v = SimpleNamespace()
        self.assertEqual(derive_deductee_category(v), 'INDIVIDUAL_HUF')

    def test_compute_tds_no_section(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F')
        r = compute_tds(v, None, D('100000'))
        self.assertEqual(r['status'], 'MISSING_DATA')
        self.assertEqual(r['tds_amount'], D('0'))

    def test_compute_tds_zero_base(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        sec = SimpleNamespace(code='194Q', is_194q=True, single_bill_limit=0,
                              annual_limit=5000000, rate_ind_huf=D('0.1'),
                              rate_others=D('0.1'), rate_no_pan=D('5'))
        r = compute_tds(v, sec, D('0'))
        self.assertEqual(r['status'], 'NONE_DUE')


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — TDS FRESH 194Q ₹50L threshold
# ═══════════════════════════════════════════════════════════════════════════

class Tds194QBoundaryTests(PureTestCase):

    def _profile(self, fy_agg):
        from purchase.tds_fresh import tds_profile
        return tds_profile({
            'pan': 'ABCDE1234F', 'category': 'GOODS', 'party_type': 'COMPANY',
            'is_msme': False, 'transporter_decl': False,
            'fy_aggregate': fy_agg,
        })

    def test_exactly_50l_zero(self):
        p = self._profile(5000000)
        self.assertEqual(p['rate'], D('0'))
        self.assertEqual(p['base'], D('0'))

    def test_50l_plus_one_rupee(self):
        p = self._profile(5000001)
        self.assertEqual(p['rate'], D('0.001'))
        self.assertEqual(p['base'], D('1'))

    def test_50l_plus_1000(self):
        from purchase.tds_fresh import tds_due
        p = self._profile(5001000)
        self.assertEqual(p['base'], D('1000'))
        self.assertEqual(tds_due(p), D('1.00'))

    def test_49_99_999(self):
        p = self._profile(4999999)
        self.assertEqual(p['rate'], D('0'))


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — TDS FRESH 194C thresholds (₹30K single / ₹1L annual)
# ═══════════════════════════════════════════════════════════════════════════

class Tds194CBoundaryTests(PureTestCase):

    def _profile(self, this_bill, fy_agg):
        from purchase.tds_fresh import tds_profile
        return tds_profile({
            'pan': 'ABCDE1234F', 'category': 'FREIGHT', 'party_type': 'COMPANY',
            'is_msme': False, 'transporter_decl': False,
            'fy_aggregate': fy_agg, 'this_bill_base': this_bill,
        })

    def test_single_29999_agg_99999_nil(self):
        p = self._profile(29999, 99999)
        self.assertEqual(p['rate'], D('0'))

    def test_single_exactly_30000_agg_below(self):
        """tds_fresh uses < C194_SINGLE_LIMIT (30000), so 30000 is NOT below."""
        p = self._profile(30000, 30000)
        self.assertEqual(p['rate'], D('0.02'))

    def test_single_30001_triggers(self):
        p = self._profile(30001, 30001)
        self.assertEqual(p['rate'], D('0.02'))

    def test_agg_exactly_100000_below(self):
        """tds_fresh uses < C194_ANNUAL_LIMIT (100000), so 100000 is NOT below."""
        p = self._profile(5000, 100000)
        self.assertEqual(p['rate'], D('0.02'))

    def test_agg_99999_below(self):
        p = self._profile(5000, 99999)
        self.assertEqual(p['rate'], D('0'))

    def test_agg_100001_triggers(self):
        p = self._profile(5000, 100001)
        self.assertEqual(p['rate'], D('0.02'))


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — FREIGHT TDS THRESHOLDS
# ═══════════════════════════════════════════════════════════════════════════

class FreightThresholdBoundaryTests(PureTestCase):

    def test_single_30000_agg_100000_below(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertTrue(tds_below_threshold(D('30000'), D('100000')))

    def test_single_30001_over(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertFalse(tds_below_threshold(D('30001'), D('100000')))

    def test_agg_100001_over(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertFalse(tds_below_threshold(D('30000'), D('100001')))

    def test_both_at_boundary(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertTrue(tds_below_threshold(D('30000'), D('100000')))

    def test_single_29999_agg_99999(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertTrue(tds_below_threshold(D('29999'), D('99999')))


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — GTA EXEMPTION
# ═══════════════════════════════════════════════════════════════════════════

class GtaExemptBoundaryTests(PureTestCase):

    def test_single_carriage_1500_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('1500'), single_carriage=True))

    def test_single_carriage_1501_not_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertFalse(gta_is_exempt(D('1501'), single_carriage=True))

    def test_single_carriage_1499_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('1499'), single_carriage=True))

    def test_single_consignee_750_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('750'), single_consignee=True))

    def test_single_consignee_751_not_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertFalse(gta_is_exempt(D('751'), single_consignee=True))

    def test_single_consignee_749_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('749'), single_consignee=True))


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — MSME DUE DATE
# ═══════════════════════════════════════════════════════════════════════════

class MsmeDueDateBoundaryTests(PureTestCase):

    def test_exactly_on_due_date_no_overdue(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), False, date(2026, 1, 16)), 0)

    def test_one_day_after_due(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), False, date(2026, 1, 17)), 1)

    def test_day_before_due(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), False, date(2026, 1, 15)), 0)

    def test_agreement_45_days_boundary(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), True, date(2026, 2, 15)), 0)
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), True, date(2026, 2, 16)), 1)


# ═══════════════════════════════════════════════════════════════════════════
#  BOUNDARY — PAYMENT STATUS TRANSITIONS (needs DB)
# ═══════════════════════════════════════════════════════════════════════════

class PaymentBoundaryTests(TestCase):
    """Bill payment status boundaries — exact total, partial, reverse."""

    @classmethod
    def setUpTestData(cls):
        from core.models import Company
        from master.models import Vendor
        cls.co = Company.objects.create(company_code='BNDRY', legal_name='Boundary Co')
        cls.vendor = Vendor.objects.create(vendor_name='Boundary Vendor', vendor_code='BV-1',
                                           company=cls.co)

    def _bill(self, total, paid=0):
        from purchase.models import VendorBill
        import uuid
        return VendorBill.objects.create(
            vendor=self.vendor, bill_no=f'BND-{uuid.uuid4().hex[:8]}',
            bill_date=TODAY, total_amount=D(str(total)),
            amount_paid=D(str(paid)), status='OPEN', is_active=True,
            subtotal=D(str(total)), total_is_net=False)

    def test_pay_exact_total_becomes_paid(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('10000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')
        self.assertEqual(bill.amount_paid, D('10000'))

    def test_pay_within_paisa_tolerance_becomes_paid(self):
        """The 0.01 tolerance means 9999.99 on a 10000 bill is PAID."""
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('9999.99'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')

    def test_pay_two_paisa_less_partially_paid(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('9999.98'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PARTIALLY_PAID')

    def test_pay_then_reverse_back_to_open(self):
        from purchase.vendor_payments import apply_payment_to_bill, reverse_payment
        bill = self._bill(10000)
        pmt = apply_payment_to_bill(bill, D('5000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PARTIALLY_PAID')
        reverse_payment(pmt)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'OPEN')
        self.assertEqual(bill.amount_paid, D('0'))

    def test_pay_full_then_reverse_back_to_open(self):
        from purchase.vendor_payments import apply_payment_to_bill, reverse_payment
        bill = self._bill(10000)
        pmt = apply_payment_to_bill(bill, D('10000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')
        reverse_payment(pmt)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'OPEN')

    def test_two_partial_payments_to_paid(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('6000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PARTIALLY_PAID')
        apply_payment_to_bill(bill, D('4000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')


# ═══════════════════════════════════════════════════════════════════════════
#  NEGATIVE — PAYMENT VALIDATION (needs DB)
# ═══════════════════════════════════════════════════════════════════════════

class PaymentNegativeTests(TestCase):
    """Payments that must be rejected."""

    @classmethod
    def setUpTestData(cls):
        from core.models import Company
        from master.models import Vendor
        cls.co = Company.objects.create(company_code='NEGPAY', legal_name='Neg Pay Co')
        cls.vendor = Vendor.objects.create(vendor_name='Neg Vendor', vendor_code='NV-1',
                                           company=cls.co)

    def _bill(self, total, paid=0):
        from purchase.models import VendorBill
        import uuid
        return VendorBill.objects.create(
            vendor=self.vendor, bill_no=f'NEG-{uuid.uuid4().hex[:8]}',
            bill_date=TODAY, total_amount=D(str(total)),
            amount_paid=D(str(paid)), status='OPEN', is_active=True,
            subtotal=D(str(total)), total_is_net=False)

    def test_zero_amount_rejected(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        with self.assertRaises(ValueError):
            apply_payment_to_bill(bill, D('0'), payment_date=TODAY)

    def test_negative_amount_rejected(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        with self.assertRaises(ValueError):
            apply_payment_to_bill(bill, D('-500'), payment_date=TODAY)

    def test_overpayment_rejected(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        with self.assertRaises(ValueError):
            apply_payment_to_bill(bill, D('10001'), payment_date=TODAY)

    def test_double_overpayment_rejected(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('8000'), payment_date=TODAY)
        bill.refresh_from_db()
        with self.assertRaises(ValueError):
            apply_payment_to_bill(bill, D('2001'), payment_date=TODAY)
