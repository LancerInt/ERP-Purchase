"""Universal payment lifecycle — every payment, not just freight.

  PENDING_ACK -> ACKNOWLEDGED -> ENTERED_IN_TALLY -> RECONCILED

Proves:
  * a new PaymentMade starts PENDING_ACK (the save() default)
  * POST /payments-made/{id}/acknowledge/ — FM/Admin only — PENDING_ACK -> ACKNOWLEDGED
  * POST /payments-made/{id}/mark-entered/ — requires ACKNOWLEDGED first
  * lifecycle_state is derived (ack_status + tally_entered_at + statement link)
  * the ack=pending / to_tally filters scope the finance queue across categories
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from master.models import Vendor
from purchase.models import PaymentMade
from purchase.payment_lifecycle import (
    lifecycle_state, PENDING_ACK, ACKNOWLEDGED, ENTERED_IN_TALLY,
)

TODAY = datetime.date.today()


class PaymentLifecycleTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.ss = Company.objects.create(company_code='COMP01', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.v = Vendor.objects.create(vendor_name='Sri Vinayaga', vendor_code='V-1', company=cls.ss)
        cls.admin = User.objects.create_superuser('plad', 'a@x.com', 'pw')
        cls.clerk = User.objects.create_user('plclerk', 'c@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.admin)

    def _mk(self):
        return PaymentMade.objects.create(vendor=self.v, payment_date=TODAY, amount=Decimal('1000'))

    # ── new payment starts PENDING_ACK ────────────────────────────────
    def test_new_payment_starts_pending_ack(self):
        p = self._mk()
        self.assertEqual(p.ack_status, 'PENDING_ACK')
        self.assertEqual(lifecycle_state(p), PENDING_ACK)

    # ── acknowledge ───────────────────────────────────────────────────
    def test_admin_acknowledges_any_payment(self):
        p = self._mk()
        r = self.c.post(f'/api/purchase/payments-made/{p.id}/acknowledge/')
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()['lifecycle_state'], ACKNOWLEDGED)
        p.refresh_from_db()
        self.assertEqual(p.ack_status, 'ACKNOWLEDGED')
        self.assertEqual(p.acknowledged_by_id, self.admin.id)

    def test_non_finance_cannot_acknowledge(self):
        p = self._mk()
        self.c.force_authenticate(self.clerk)
        r = self.c.post(f'/api/purchase/payments-made/{p.id}/acknowledge/')
        self.assertEqual(r.status_code, 403, r.content)

    # ── mark entered in Tally ─────────────────────────────────────────
    def test_mark_entered_requires_acknowledged(self):
        p = self._mk()  # still PENDING_ACK
        r = self.c.post(f'/api/purchase/payments-made/{p.id}/mark-entered/')
        self.assertEqual(r.status_code, 400, r.content)  # not acknowledged yet
        p.refresh_from_db()
        self.assertIsNone(p.tally_entered_at)

    def test_full_lifecycle_transition(self):
        p = self._mk()
        self.c.post(f'/api/purchase/payments-made/{p.id}/acknowledge/')
        r = self.c.post(f'/api/purchase/payments-made/{p.id}/mark-entered/')
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json()['lifecycle_state'], ENTERED_IN_TALLY)
        p.refresh_from_db()
        self.assertIsNotNone(p.tally_entered_at)
        self.assertEqual(p.tally_entered_by_id, self.admin.id)

    # ── queue filters ─────────────────────────────────────────────────
    def test_pending_and_to_tally_filters(self):
        a = self._mk()                                   # pending
        b = self._mk(); self.c.post(f'/api/purchase/payments-made/{b.id}/acknowledge/')  # to_tally
        pend = self.c.get('/api/purchase/payments-made/?slim=1&ack=pending').json()
        pend_rows = pend if isinstance(pend, list) else pend.get('results', [])
        self.assertTrue(all(x['ack_status'] == 'PENDING_ACK' for x in pend_rows))
        self.assertIn(str(a.id), [x['id'] for x in pend_rows])

        tot = self.c.get('/api/purchase/payments-made/?slim=1&ack=to_tally').json()
        tot_rows = tot if isinstance(tot, list) else tot.get('results', [])
        ids = [x['id'] for x in tot_rows]
        self.assertIn(str(b.id), ids)
        self.assertNotIn(str(a.id), ids)
