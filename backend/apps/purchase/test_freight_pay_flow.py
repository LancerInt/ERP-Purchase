"""Freight payment via the Payments Made hub + finance acknowledgement.

End-to-end of the flow the demo shows:
  * POST /api/purchase/freight/{id}/pay/ mints the Tally voucher no, creates ONE
    PaymentMade (freight FK, transporter payee, UTR, PENDING_ACK) and marks the
    freight paid.
  * POST /api/purchase/freight/{id}/acknowledge-payment/ — Finance Manager /
    Admin only — flips PENDING_ACK -> ACKNOWLEDGED (cleared for Tally).
  * guards: invoice-included, freight_terms=PAID, over-balance, LINEHAUL full-pay.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from master.models import Transporter
from purchase.models import FreightAdviceInbound, PaymentMade

TODAY = datetime.date.today()


def _fa(company, tpt, no, *, amount, ftype='LOCAL_DRAYAGE', source='SEPARATE_SLIP',
        terms='TO_PAY'):
    amt = Decimal(str(amount))
    return FreightAdviceInbound.objects.create(
        advice_no=no, transporter=tpt, freight_source=source,
        base_amount=amt, payable_amount=amt, total_paid=Decimal('0'),
        balance=amt, status='APPROVED', direction='INBOUND',
        freight_type=ftype, freight_terms=terms, freight_date=TODAY,
    )


class FreightPayFlowTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.ss = Company.objects.create(company_code='COMP01', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.tpt = Transporter.objects.create(company=cls.ss, name='Sri Balaji Transports', transporter_code='T-1')
        cls.admin = User.objects.create_superuser('fadm', 'a@x.com', 'pw')
        cls.clerk = User.objects.create_user('clerk', 'c@x.com', 'pw')  # no role → not FM

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.admin)

    def _pay(self, fa, **body):
        return self.c.post(f'/api/purchase/freight/{fa.id}/pay/', body, format='json')

    # ── pay creates a hub PaymentMade ─────────────────────────────────
    def test_pay_creates_hub_payment_with_voucher(self):
        fa = _fa(self.ss, self.tpt, 'FA-P1', amount=50000)
        r = self._pay(fa, amount='50000', payment_mode='NEFT', utr='HDFCN123')
        self.assertEqual(r.status_code, 201, r.content)
        d = r.json()
        self.assertTrue(d['tally_voucher_no'].startswith('FP/SSB/'))
        self.assertEqual(d['ack_status'], 'PENDING_ACK')
        self.assertEqual(d['utr'], 'HDFCN123')
        self.assertEqual(d['transporter_name'], 'Sri Balaji Transports')
        pay = PaymentMade.objects.get(pk=d['id'])
        self.assertEqual(pay.freight_id, fa.id)
        self.assertIsNone(pay.vendor_id)  # transporter payee, no vendor
        # freight is now paid
        fa.refresh_from_db()
        self.assertEqual(fa.status, 'PAID')
        self.assertEqual(fa.total_paid, Decimal('50000'))
        self.assertEqual(fa.balance, Decimal('0'))

    def test_pay_shows_in_payments_made_list(self):
        fa = _fa(self.ss, self.tpt, 'FA-P2', amount=20000)
        self._pay(fa, amount='20000')
        r = self.c.get('/api/purchase/payments-made/?slim=1')
        self.assertEqual(r.status_code, 200, r.content)
        rows = r.json() if isinstance(r.json(), list) else r.json().get('results', [])
        vouchers = [x.get('tally_voucher_no') for x in rows]
        self.assertTrue(any(v and v.startswith('FP/SSB/') for v in vouchers))

    def test_pay_accepts_string_date(self):
        """The frontend sends payment_date as an ISO STRING — minting must not
        crash on it (regression: fy_label did .month on a str)."""
        fa = _fa(self.ss, self.tpt, 'FA-SD', amount=12000)
        r = self.c.post(f'/api/purchase/freight/{fa.id}/pay/',
                        {'amount': '12000', 'payment_date': '2026-11-30', 'payment_mode': 'NEFT'},
                        format='json')
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()['tally_voucher_no'].startswith('FP/SSB/26-27/'))

    def test_voucher_runs_sequentially(self):
        f1 = _fa(self.ss, self.tpt, 'FA-S1', amount=1000)
        f2 = _fa(self.ss, self.tpt, 'FA-S2', amount=1000)
        v1 = self._pay(f1, amount='1000').json()['tally_voucher_no']
        v2 = self._pay(f2, amount='1000').json()['tally_voucher_no']
        self.assertEqual(int(v1.split('/')[-1]) + 1, int(v2.split('/')[-1]))

    # ── guards ────────────────────────────────────────────────────────
    def test_over_balance_rejected(self):
        fa = _fa(self.ss, self.tpt, 'FA-OB', amount=10000)
        r = self._pay(fa, amount='15000')
        self.assertEqual(r.status_code, 400, r.content)

    def test_linehaul_partial_rejected(self):
        fa = _fa(self.ss, self.tpt, 'FA-LH', amount=10000, ftype='LINEHAUL')
        r = self._pay(fa, amount='4000')
        self.assertEqual(r.status_code, 400, r.content)

    def test_invoice_included_rejected(self):
        fa = _fa(self.ss, self.tpt, 'FA-II', amount=10000, source='INVOICE_INCLUDED')
        r = self._pay(fa, amount='10000')
        self.assertEqual(r.status_code, 400, r.content)

    def test_terms_paid_rejected(self):
        fa = _fa(self.ss, self.tpt, 'FA-TP', amount=10000, terms='PAID')
        r = self._pay(fa, amount='10000')
        self.assertEqual(r.status_code, 400, r.content)

    # ── acknowledgement gate ──────────────────────────────────────────
    def test_admin_can_acknowledge(self):
        fa = _fa(self.ss, self.tpt, 'FA-A1', amount=30000)
        pid = self._pay(fa, amount='30000').json()['id']
        r = self.c.post(f'/api/purchase/freight/{fa.id}/acknowledge-payment/', {'payment_id': pid}, format='json')
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()['ack_status'], 'ACKNOWLEDGED')
        pay = PaymentMade.objects.get(pk=pid)
        self.assertEqual(pay.acknowledged_by_id, self.admin.id)
        self.assertIsNotNone(pay.acknowledged_at)

    def test_non_finance_user_cannot_acknowledge(self):
        fa = _fa(self.ss, self.tpt, 'FA-A2', amount=30000)
        self._pay(fa, amount='30000')
        self.c.force_authenticate(self.clerk)
        r = self.c.post(f'/api/purchase/freight/{fa.id}/acknowledge-payment/', {}, format='json')
        self.assertEqual(r.status_code, 403, r.content)
        # still pending
        self.assertTrue(PaymentMade.objects.filter(freight=fa, ack_status='PENDING_ACK').exists())

    def test_acknowledge_nothing_pending_404(self):
        fa = _fa(self.ss, self.tpt, 'FA-A3', amount=30000)  # never paid
        r = self.c.post(f'/api/purchase/freight/{fa.id}/acknowledge-payment/', {}, format='json')
        self.assertEqual(r.status_code, 404, r.content)

    # ── bank reconcile (Phase 4) + undo (Phase 0 fix) ─────────────────
    def _bank_setup(self):
        from bank.models import BankAccount, BankStatementUpload, BankStatementLine
        acct = BankAccount.objects.create(company=self.ss, code='FR1', nickname='HDFC Freight',
                                          bank_name='HDFC', account_number='2290', account_type='FREIGHT')
        up = BankStatementUpload.objects.create(bank_account=acct, company=self.ss,
                                                file_name='stmt.csv', parsing_status='PARSED')
        line = BankStatementLine.objects.create(
            upload=up, line_no=1, txn_date=TODAY, narration='NEFT DR SRI BALAJI',
            reference_no='HDFCUTR999', debit=Decimal('40000'), credit=Decimal('0'))
        return up, line

    def test_bank_line_records_freight_payment(self):
        fa = _fa(self.ss, self.tpt, 'FA-BK1', amount=40000)
        up, line = self._bank_setup()
        r = self.c.post(f'/api/finance/bank-statements/{up.id}/create-entry/',
                        {'line_id': str(line.id), 'freight': str(fa.id)}, format='json')
        self.assertEqual(r.status_code, 201, r.content)
        self.assertTrue(r.json()['tally_voucher_no'].startswith('FP/SSB/'))
        line.refresh_from_db()
        self.assertIsNotNone(line.matched_vendor_payment_id)
        pay = line.matched_vendor_payment
        self.assertEqual(pay.freight_id, fa.id)
        self.assertEqual(pay.utr, 'HDFCUTR999')     # UTR carried from the statement
        fa.refresh_from_db()
        self.assertEqual(fa.status, 'PAID')

    def test_undo_bank_freight_payment_restores_freight(self):
        fa = _fa(self.ss, self.tpt, 'FA-BK2', amount=40000)
        up, line = self._bank_setup()
        pid = self.c.post(f'/api/finance/bank-statements/{up.id}/create-entry/',
                          {'line_id': str(line.id), 'freight': str(fa.id)}, format='json').json()['payment_id']
        # delete the payment → line unlinks, freight returns to unpaid
        r = self.c.delete(f'/api/purchase/payments-made/{pid}/')
        self.assertIn(r.status_code, (200, 204), r.content)
        line.refresh_from_db()
        self.assertIsNone(line.matched_vendor_payment_id)
        fa.refresh_from_db()
        self.assertEqual(fa.total_paid, Decimal('0'))
        self.assertNotEqual(fa.status, 'PAID')
