"""API + Security tests — authentication enforcement, smoke checks, data integrity.

Covers:
  * Every major purchase API endpoint rejects unauthenticated requests (401)
  * Authenticated requests return valid responses (200/empty)
  * Smoke tests: key endpoints don't crash on empty DB
  * Data integrity: bill totals, payment sums, TDS consistency
"""
import datetime
import uuid
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from master.models import Vendor

D = Decimal
TODAY = datetime.date.today()


# ═══════════════════════════════════════════════════════════════════════════
#  AUTH ENFORCEMENT — unauthenticated requests must get 401/403
# ═══════════════════════════════════════════════════════════════════════════

class AuthEnforcementTests(TestCase):
    """Every purchase endpoint must reject unauthenticated GET requests."""

    ENDPOINTS = [
        '/api/purchase/bills/',
        '/api/purchase/payments-made/',
        '/api/purchase/requests/',
        '/api/purchase/orders/',
        '/api/purchase/receipts/',
        '/api/purchase/freight/',
        '/api/purchase/freight-payments/',
        '/api/purchase/vendor-credits/',
        '/api/purchase/rejections/',
        '/api/purchase/dashboard/',
        '/api/purchase/dashboard/analytics/',
        '/api/purchase/dashboard/records/',
        '/api/purchase/monthly-breakdown/',
        '/api/purchase/branch-transfers/',
        '/api/purchase/payables-calendar/',
        '/api/purchase/ledger/',
        '/api/purchase/vendor-activity/',
        '/api/purchase/accounts-summary/',
        '/api/purchase/freight-overview/',
        '/api/purchase/freight-workspace/',
        '/api/purchase/msme-compliance/',
        '/api/purchase/freight-ledger/',
        '/api/purchase/by-category/',
        '/api/purchase/tds-summary/',
        '/api/purchase/tds-bills/',
        '/api/purchase/stock/',
        '/api/purchase/item-rate-trend/',
        '/api/purchase/vendor-turnover/',
        '/api/purchase/item-vendor-bills/',
        '/api/purchase/expense-entries/',
        '/api/purchase/local-freight/',
        '/api/purchase/scan/batches/',
        '/api/purchase/lifecycle-graph/',
    ]

    def test_unauthenticated_requests_rejected(self):
        client = APIClient()
        for url in self.ENDPOINTS:
            r = client.get(url)
            self.assertIn(r.status_code, (401, 403),
                          msg=f'{url} returned {r.status_code} instead of 401/403')


# ═══════════════════════════════════════════════════════════════════════════
#  SMOKE — authenticated requests on empty DB don't crash
# ═══════════════════════════════════════════════════════════════════════════

class SmokeTests(TestCase):
    """Key endpoints return 200 on an empty database."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('smokeuser', 'smoke@x.com', 'pw12345')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    SMOKE_ENDPOINTS = [
        '/api/purchase/bills/',
        '/api/purchase/payments-made/',
        '/api/purchase/requests/',
        '/api/purchase/orders/',
        '/api/purchase/receipts/',
        '/api/purchase/freight/',
        '/api/purchase/dashboard/',
        '/api/purchase/monthly-breakdown/',
        '/api/purchase/branch-transfers/',
        '/api/purchase/tds-summary/',
        '/api/purchase/tds-bills/',
        '/api/purchase/stock/',
        '/api/purchase/item-rate-trend/',
        '/api/purchase/vendor-turnover/',
        '/api/purchase/item-vendor-bills/',
        '/api/purchase/by-category/',
        '/api/purchase/freight-overview/',
        '/api/purchase/freight-workspace/',
        '/api/purchase/msme-compliance/',
        '/api/purchase/expense-entries/',
    ]

    def test_smoke_endpoints_200(self):
        for url in self.SMOKE_ENDPOINTS:
            r = self.c.get(url)
            self.assertEqual(r.status_code, 200,
                             msg=f'{url} returned {r.status_code}: {r.content[:200]}')


# ═══════════════════════════════════════════════════════════════════════════
#  API — POST endpoints reject bad payloads
# ═══════════════════════════════════════════════════════════════════════════

class ApiValidationTests(TestCase):
    """POST endpoints with invalid data return 400, not 500."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('apival', 'av@x.com', 'pw12345')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def test_create_bill_missing_fields(self):
        r = self.c.post('/api/purchase/bills/', {}, format='json')
        self.assertIn(r.status_code, (400, 405))

    def test_create_payment_missing_fields(self):
        r = self.c.post('/api/purchase/payments-made/', {}, format='json')
        self.assertIn(r.status_code, (400, 405))

    def test_create_purchase_request_missing_fields(self):
        r = self.c.post('/api/purchase/requests/', {}, format='json')
        self.assertIn(r.status_code, (400, 405))

    def test_create_order_missing_fields(self):
        r = self.c.post('/api/purchase/orders/', {}, format='json')
        self.assertIn(r.status_code, (400, 405))


# ═══════════════════════════════════════════════════════════════════════════
#  DATA INTEGRITY — bill totals and payment consistency
# ═══════════════════════════════════════════════════════════════════════════

class BillDataIntegrityTests(TestCase):
    """Bill amount_paid must equal sum of PaymentMade amounts."""

    @classmethod
    def setUpTestData(cls):
        cls.co = Company.objects.create(company_code='INTEG', legal_name='Integrity Co')
        cls.vendor = Vendor.objects.create(vendor_name='Integrity V', vendor_code='IV-1',
                                           company=cls.co)

    def _bill(self, total):
        from purchase.models import VendorBill
        return VendorBill.objects.create(
            vendor=self.vendor, bill_no=f'INT-{uuid.uuid4().hex[:8]}',
            bill_date=TODAY, total_amount=D(str(total)),
            amount_paid=D('0'), status='OPEN', is_active=True,
            subtotal=D(str(total)), total_is_net=False)

    def test_amount_paid_matches_payment_sum(self):
        from purchase.vendor_payments import apply_payment_to_bill
        from purchase.models import PaymentMade
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('3000'), payment_date=TODAY)
        apply_payment_to_bill(bill, D('2000'), payment_date=TODAY)
        bill.refresh_from_db()
        pmt_sum = PaymentMade.objects.filter(bill=bill).aggregate(
            t=django_sum('amount'))['t'] or D('0')
        self.assertEqual(bill.amount_paid, pmt_sum)
        self.assertEqual(bill.amount_paid, D('5000'))

    def test_reverse_keeps_consistency(self):
        from purchase.vendor_payments import apply_payment_to_bill, reverse_payment
        from purchase.models import PaymentMade
        bill = self._bill(10000)
        p1 = apply_payment_to_bill(bill, D('4000'), payment_date=TODAY)
        p2 = apply_payment_to_bill(bill, D('3000'), payment_date=TODAY)
        reverse_payment(p1)
        bill.refresh_from_db()
        pmt_sum = PaymentMade.objects.filter(bill=bill).aggregate(
            t=django_sum('amount'))['t'] or D('0')
        self.assertEqual(bill.amount_paid, pmt_sum)
        self.assertEqual(bill.amount_paid, D('3000'))

    def test_net_payable_non_negative_after_full_payment(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(10000)
        apply_payment_to_bill(bill, D('10000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertGreaterEqual(bill.net_payable_to_vendor, D('0'))

    def test_balance_due_equals_total_minus_paid(self):
        from purchase.vendor_payments import apply_payment_to_bill
        bill = self._bill(25000)
        apply_payment_to_bill(bill, D('10000'), payment_date=TODAY)
        bill.refresh_from_db()
        self.assertEqual(bill.balance_due, D('15000'))


class TdsDoubleCountIntegrityTests(TestCase):
    """_tds_already_in_total pure function consistency."""

    def test_no_tds_is_false(self):
        from purchase.models import _tds_already_in_total
        self.assertFalse(_tds_already_in_total(
            total_is_net=None, tds_withheld=D('0'), tds_deducted=D('0'),
            subtotal=D('10000'), tax_amount=D('1800'), total_amount=D('11800')))

    def test_explicit_net_flag_true(self):
        from purchase.models import _tds_already_in_total
        self.assertTrue(_tds_already_in_total(
            total_is_net=True, tds_withheld=D('500'), tds_deducted=D('500'),
            subtotal=D('10000'), tax_amount=D('1800'), total_amount=D('11300')))

    def test_explicit_gross_flag_false(self):
        from purchase.models import _tds_already_in_total
        self.assertFalse(_tds_already_in_total(
            total_is_net=False, tds_withheld=D('500'), tds_deducted=D('500'),
            subtotal=D('10000'), tax_amount=D('1800'), total_amount=D('11800')))

    def test_arithmetic_detection_deducted_net(self):
        from purchase.models import _tds_already_in_total
        result = _tds_already_in_total(
            total_is_net=None, tds_withheld=D('500'), tds_deducted=D('500'),
            subtotal=D('10000'), tax_amount=D('1800'),
            total_amount=D('11300'))
        self.assertTrue(result)

    def test_arithmetic_detection_gross(self):
        from purchase.models import _tds_already_in_total
        result = _tds_already_in_total(
            total_is_net=None, tds_withheld=D('500'), tds_deducted=D('0'),
            subtotal=D('10000'), tax_amount=D('1800'),
            total_amount=D('11800'))
        self.assertFalse(result)


# Need this import at module level for the aggregate call
from django.db.models import Sum as django_sum
