"""Tests for PurchaseLifecycleGraphView actor/created_by attribution.

Verifies that timeline entries include 'actor' and node data includes
'created_by' for every lifecycle step (PR, RFQ, PO, GRN, bill, payment, credit).

Run:
  python manage.py test purchase.test_lifecycle_actor --verbosity=2
"""
from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from core.models import Company, Warehouse, StakeholderUser
from purchase.models import (
    PurchaseRequest, PRLine,
    RFQHeader, PurchaseOrder, POLine,
    ReceiptAdvice, ReceiptLine,
    VendorBill, PaymentMade, VendorCredit,
)
from master.models import Vendor, Product


def _api(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


class LifecycleActorTests(TestCase):
    """Ensure the lifecycle graph API returns actor info on timeline + node data."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('lifecycle_tester', 't@t.com', 'Test@12345',
                                                  first_name='Swetha', last_name='Raman')
        cls.co = Company.objects.create(legal_name='Test Co', company_code='TST')
        cls.wh = Warehouse.objects.create(name='WH1', warehouse_code='WH1', company=cls.co, warehouse_type='FACTORY')

        cls.vendor = Vendor.objects.create(
            vendor_name='Test Vendor', vendor_code='TV001', company=cls.co,
        )
        cls.product = Product.objects.create(
            product_name='Widget', sku_code='WDG001', product_type='GOODS',
        )
        cls.stakeholder = StakeholderUser.objects.create(
            user=cls.user, status='ACTIVE',
        )

        # PR
        cls.pr = PurchaseRequest.objects.create(
            pr_no='PR-TEST-001', warehouse=cls.wh, company=cls.co,
            priority='HIGH', approval_status='APPROVED',
            created_by=cls.user,
        )
        PRLine.objects.create(
            purchase_request=cls.pr, product_service=cls.product,
            quantity_requested=10, uom='NOS', line_no=1,
        )

        # RFQ (created_by is StakeholderUser, not auth.User)
        cls.rfq = RFQHeader.objects.create(
            rfq_no='RFQ-TEST-001', rfq_mode='OPEN',
            created_by=cls.stakeholder,
        )
        cls.rfq.linked_prs.add(cls.pr)

        # PO
        cls.po = PurchaseOrder.objects.create(
            po_no='PO-TEST-001', vendor=cls.vendor, warehouse=cls.wh,
            company=cls.co, po_date=date.today(), status='ISSUED',
            created_by=cls.user,
        )
        cls.po.linked_prs.add(cls.pr)
        POLine.objects.create(
            po=cls.po, product_service=cls.product,
            quantity_ordered=10, unit_price=Decimal('100.00'), uom='NOS', line_no=1,
        )

        # GRN / Receipt (linked_pos is M2M, not FK)
        cls.grn = ReceiptAdvice.objects.create(
            receipt_advice_no='GRN-TEST-001',
            vendor=cls.vendor, warehouse=cls.wh,
            created_by=cls.user,
        )
        cls.grn.linked_pos.add(cls.po)
        ReceiptLine.objects.create(
            receipt=cls.grn, product=cls.product,
            quantity_received=10, uom='NOS', line_no=1,
        )

        # Bill
        cls.bill = VendorBill.objects.create(
            bill_no='BILL-TEST-001', vendor=cls.vendor,
            bill_date=date.today(), due_date=date.today() + timedelta(days=30),
            total_amount=Decimal('1000.00'), amount_paid=Decimal('500.00'),
            receipt_advice=cls.grn, status='OPEN',
            created_by=cls.user,
        )

        # Payment
        cls.payment = PaymentMade.objects.create(
            payment_no='PAY-TEST-001', bill=cls.bill,
            amount=Decimal('500.00'), payment_date=date.today(),
            payment_mode='BANK_TRANSFER', status='APPROVED',
            created_by=cls.user,
        )

        # Credit
        cls.credit = VendorCredit.objects.create(
            credit_no='CR-TEST-001', vendor=cls.vendor, bill=cls.bill,
            credit_type='CREDIT', total_amount=Decimal('50.00'),
            credit_date=date.today(), status='APPLIED',
            reason='Defective goods',
            created_by=cls.user,
        )

    def setUp(self):
        self.client = _api(self.user)

    def _get_graph(self):
        r = self.client.get('/api/purchase/lifecycle-graph/', {'pr_id': str(self.pr.pk)})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        return r.data

    # ── Timeline actor tests ──────────────────────────────────────

    def test_timeline_entries_have_actor(self):
        data = self._get_graph()
        for entry in data['timeline']:
            self.assertIn('actor', entry, f"Timeline entry '{entry['label']}' missing 'actor' key")

    def test_pr_timeline_actor(self):
        data = self._get_graph()
        pr_events = [t for t in data['timeline'] if t['type'] == 'pr']
        self.assertTrue(pr_events)
        for ev in pr_events:
            self.assertIn('actor', ev)

    def test_rfq_timeline_actor(self):
        data = self._get_graph()
        rfq_events = [t for t in data['timeline'] if t['type'] == 'rfq']
        self.assertTrue(rfq_events)
        self.assertEqual(rfq_events[0]['actor'], 'Swetha Raman')

    def test_po_timeline_actor(self):
        data = self._get_graph()
        po_events = [t for t in data['timeline'] if t['type'] == 'po']
        self.assertTrue(po_events)
        self.assertEqual(po_events[0]['actor'], 'Swetha Raman')

    def test_grn_timeline_actor(self):
        data = self._get_graph()
        grn_events = [t for t in data['timeline'] if t['type'] == 'grn']
        self.assertTrue(grn_events)
        self.assertEqual(grn_events[0]['actor'], 'Swetha Raman')

    def test_bill_timeline_actor(self):
        data = self._get_graph()
        bill_events = [t for t in data['timeline'] if t['type'] == 'bill']
        self.assertTrue(bill_events)
        self.assertEqual(bill_events[0]['actor'], 'Swetha Raman')

    def test_payment_timeline_actor(self):
        data = self._get_graph()
        pay_events = [t for t in data['timeline'] if t['type'] == 'payment']
        self.assertTrue(pay_events)
        self.assertEqual(pay_events[0]['actor'], 'Swetha Raman')

    # ── Node data created_by tests ────────────────────────────────

    def test_rfq_node_created_by(self):
        data = self._get_graph()
        rfq_nodes = [n for n in data['nodes'] if n['type'] == 'rfq']
        self.assertTrue(rfq_nodes)
        self.assertEqual(rfq_nodes[0]['data']['created_by'], 'Swetha Raman')

    def test_po_node_created_by(self):
        data = self._get_graph()
        po_nodes = [n for n in data['nodes'] if n['type'] == 'po']
        self.assertTrue(po_nodes)
        self.assertEqual(po_nodes[0]['data']['created_by'], 'Swetha Raman')

    def test_bill_node_created_by(self):
        data = self._get_graph()
        bill_nodes = [n for n in data['nodes'] if n['type'] == 'bill']
        self.assertTrue(bill_nodes)
        self.assertEqual(bill_nodes[0]['data']['created_by'], 'Swetha Raman')

    def test_payment_node_created_by(self):
        data = self._get_graph()
        pay_nodes = [n for n in data['nodes'] if n['type'] == 'payment']
        self.assertTrue(pay_nodes)
        self.assertEqual(pay_nodes[0]['data']['created_by'], 'Swetha Raman')

    def test_credit_node_created_by(self):
        data = self._get_graph()
        cr_nodes = [n for n in data['nodes'] if n['type'] == 'credit']
        self.assertTrue(cr_nodes)
        self.assertEqual(cr_nodes[0]['data']['created_by'], 'Swetha Raman')

    # ── _user_display edge cases ──────────────────────────────────

    def test_user_display_none(self):
        from purchase.views import PurchaseLifecycleGraphView
        self.assertEqual(PurchaseLifecycleGraphView._user_display(None), '')

    def test_user_display_full_name(self):
        from purchase.views import PurchaseLifecycleGraphView
        self.assertEqual(PurchaseLifecycleGraphView._user_display(self.user), 'Swetha Raman')

    def test_user_display_username_fallback(self):
        from purchase.views import PurchaseLifecycleGraphView
        u = User.objects.create_user('noname_user', password='Test@12345')
        self.assertEqual(PurchaseLifecycleGraphView._user_display(u), 'noname_user')

    # ── No created_by → empty string, not crash ──────────────────

    def test_no_created_by_still_works(self):
        """PR with no created_by on linked objects should still return valid graph."""
        pr2 = PurchaseRequest.objects.create(
            pr_no='PR-TEST-002', warehouse=self.wh, company=self.co,
            priority='LOW', approval_status='DRAFT',
        )
        r = self.client.get('/api/purchase/lifecycle-graph/', {'pr_id': str(pr2.pk)})
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        for entry in r.data['timeline']:
            self.assertIn('actor', entry)
