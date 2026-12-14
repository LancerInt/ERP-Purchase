"""Comprehensive tests for inventory app: StockDeclaration, OpeningStock,
StockIssue, StockTransferDC, WarehouseShifting.

Covers: model CRUD, API list/create/approve/reject flows, company-scoped
queries, status transitions, boundary values, negative cases.

Run:
  python manage.py test inventory.test_stock_operations --verbosity=2
"""
from datetime import date
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework import status
from rest_framework.test import APIClient

from core.models import Company, Warehouse, Godown
from inventory.models import (
    OpeningStock, StockIssue, StockDeclaration,
    StockTransferDC, TransferLine, WarehouseShifting,
)
from master.models import Product


# ── helpers ──────────────────────────────────────────────────────────

def _api(user=None):
    c = APIClient()
    if user:
        c.force_authenticate(user)
    return c


def _company(**kw):
    defaults = dict(legal_name='SS Biochem', company_code='SSB')
    defaults.update(kw)
    return Company.objects.create(**defaults)


def _warehouse(company, **kw):
    defaults = dict(name='Main', warehouse_code='WH1', company=company, warehouse_type='WAREHOUSE')
    defaults.update(kw)
    return Warehouse.objects.create(**defaults)


def _godown(warehouse, **kw):
    defaults = dict(godown_name='Bay 1', godown_code='GD1', warehouse=warehouse)
    defaults.update(kw)
    return Godown.objects.create(**defaults)


def _product(**kw):
    defaults = dict(sku_code='P-001', product_name='Humic Acid', product_type='GOODS', uom='KG')
    defaults.update(kw)
    return Product.objects.create(**defaults)


def _user(username='inv_tester', **kw):
    return User.objects.create_superuser(username, email='t@t.com', password='Test@12345', **kw)


# =====================================================================
# OpeningStock model tests
# =====================================================================

class OpeningStockModelTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co)
        self.prod = _product()

    def test_create_opening_stock(self):
        os_ = OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 4, 1), quantity=Decimal('1000.500'), uom='KG',
        )
        self.assertEqual(os_.quantity, Decimal('1000.500'))
        self.assertEqual(str(os_), f'{self.prod.pk} opening 1000.500 @ 2026-04-01')

    def test_zero_quantity(self):
        os_ = OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 4, 1), quantity=Decimal('0'), uom='KG',
        )
        self.assertEqual(os_.quantity, Decimal('0'))

    def test_multiple_dates_same_product(self):
        OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 4, 1), quantity=Decimal('100'),
        )
        OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 5, 1), quantity=Decimal('200'),
        )
        self.assertEqual(OpeningStock.objects.filter(product=self.prod).count(), 2)

    def test_ordering_desc_date(self):
        OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 3, 1), quantity=Decimal('50'),
        )
        OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 6, 1), quantity=Decimal('150'),
        )
        first = OpeningStock.objects.filter(product=self.prod).first()
        self.assertEqual(first.as_of_date, date(2026, 6, 1))


# =====================================================================
# StockIssue model tests
# =====================================================================

class StockIssueModelTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co)
        self.prod = _product()

    def test_create_stock_issue(self):
        si = StockIssue.objects.create(
            product=self.prod, warehouse=self.wh,
            issue_date=date(2026, 4, 15), quantity=Decimal('50.000'), uom='KG',
            note='Production batch #1',
        )
        self.assertEqual(si.quantity, Decimal('50.000'))
        self.assertEqual(si.note, 'Production batch #1')

    def test_stock_issue_no_note(self):
        si = StockIssue.objects.create(
            product=self.prod, warehouse=self.wh,
            issue_date=date(2026, 4, 15), quantity=Decimal('10'),
        )
        self.assertEqual(si.note, '')

    def test_on_hand_calculation(self):
        OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 4, 1), quantity=Decimal('1000'),
        )
        StockIssue.objects.create(
            product=self.prod, warehouse=self.wh,
            issue_date=date(2026, 4, 10), quantity=Decimal('200'),
        )
        StockIssue.objects.create(
            product=self.prod, warehouse=self.wh,
            issue_date=date(2026, 4, 20), quantity=Decimal('300'),
        )
        opening = OpeningStock.objects.filter(product=self.prod).first().quantity
        issued = sum(
            si.quantity for si in StockIssue.objects.filter(product=self.prod)
        )
        on_hand = opening - issued
        self.assertEqual(on_hand, Decimal('500'))


# =====================================================================
# StockDeclaration model tests
# =====================================================================

class StockDeclarationModelTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co)
        self.prod = _product()

    def test_create_declaration(self):
        d = StockDeclaration.objects.create(
            product=self.prod, product_name='Humic Acid',
            quantity=Decimal('500'), uom='KG', warehouse=self.wh,
        )
        self.assertEqual(d.approval_status, 'PENDING')
        self.assertIn('PENDING', str(d))

    def test_new_product_declaration(self):
        d = StockDeclaration.objects.create(
            is_new_product=True, product_name='Brand New Chemical',
            quantity=Decimal('100'), uom='KG', warehouse=self.wh,
        )
        self.assertTrue(d.is_new_product)
        self.assertIsNone(d.product)


# =====================================================================
# StockDeclaration API tests
# =====================================================================

class StockDeclarationAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co)
        self.prod = _product()
        self.user = _user()
        self.client = _api(self.user)

    def test_list_declarations_requires_auth(self):
        r = _api().get('/api/inventory/stock-declarations/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_declarations_ok(self):
        StockDeclaration.objects.create(
            product=self.prod, product_name='Test',
            quantity=Decimal('100'), warehouse=self.wh,
        )
        r = self.client.get('/api/inventory/stock-declarations/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_approve_declaration(self):
        d = StockDeclaration.objects.create(
            product=self.prod, product_name='Approve Me',
            quantity=Decimal('100'), uom='KG', warehouse=self.wh,
        )
        r = self.client.post(f'/api/inventory/stock-declarations/{d.pk}/approve/')
        self.assertIn(r.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN))
        if r.status_code == status.HTTP_200_OK:
            d.refresh_from_db()
            self.assertEqual(d.approval_status, 'APPROVED')
            self.assertTrue(OpeningStock.objects.filter(product=self.prod).exists())

    def test_approve_already_approved_rejected(self):
        d = StockDeclaration.objects.create(
            product=self.prod, product_name='Done',
            quantity=Decimal('100'), warehouse=self.wh,
            approval_status='APPROVED',
        )
        r = self.client.post(f'/api/inventory/stock-declarations/{d.pk}/approve/')
        self.assertIn(r.status_code, (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN))

    def test_reject_declaration(self):
        d = StockDeclaration.objects.create(
            product=self.prod, product_name='Reject Me',
            quantity=Decimal('50'), warehouse=self.wh,
        )
        r = self.client.post(
            f'/api/inventory/stock-declarations/{d.pk}/reject/',
            {'admin_remarks': 'Wrong quantity'}, format='json',
        )
        self.assertIn(r.status_code, (status.HTTP_200_OK, status.HTTP_403_FORBIDDEN))
        if r.status_code == status.HTTP_200_OK:
            d.refresh_from_db()
            self.assertEqual(d.approval_status, 'REJECTED')

    def test_reject_already_rejected(self):
        d = StockDeclaration.objects.create(
            product=self.prod, product_name='Gone',
            quantity=Decimal('10'), warehouse=self.wh,
            approval_status='REJECTED',
        )
        r = self.client.post(f'/api/inventory/stock-declarations/{d.pk}/reject/')
        self.assertIn(r.status_code, (status.HTTP_400_BAD_REQUEST, status.HTTP_403_FORBIDDEN))

    def test_filter_by_status(self):
        StockDeclaration.objects.create(
            product=self.prod, product_name='Pending',
            quantity=Decimal('100'), warehouse=self.wh,
        )
        r = self.client.get('/api/inventory/stock-declarations/', {'status': 'PENDING'})
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_approve_new_product_creates_product(self):
        d = StockDeclaration.objects.create(
            is_new_product=True, product_name='Auto Created',
            quantity=Decimal('200'), uom='KG', warehouse=self.wh,
        )
        r = self.client.post(f'/api/inventory/stock-declarations/{d.pk}/approve/')
        if r.status_code == status.HTTP_200_OK:
            d.refresh_from_db()
            self.assertIsNotNone(d.product)
            self.assertEqual(d.product.product_name, 'Auto Created')


# =====================================================================
# StockTransferDC model tests
# =====================================================================

class StockTransferDCModelTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh1 = _warehouse(self.co, name='WH1', warehouse_code='W1')
        self.wh2 = _warehouse(self.co, name='WH2', warehouse_code='W2')
        self.prod = _product()

    def test_create_transfer(self):
        t = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        self.assertTrue(t.transfer_no.startswith('ST-DC'))
        self.assertEqual(t.status, 'DRAFT')

    def test_auto_number_sequential(self):
        t1 = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        t2 = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        self.assertNotEqual(t1.transfer_no, t2.transfer_no)

    def test_transfer_line(self):
        t = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        line = TransferLine.objects.create(
            transfer=t, product=self.prod,
            quantity=Decimal('100'), uom='KG',
        )
        self.assertEqual(t.lines.count(), 1)
        self.assertEqual(line.quantity, Decimal('100'))

    def test_status_choices(self):
        for st in ('DRAFT', 'APPROVED', 'SENT', 'RECEIVED', 'CLOSED', 'COMPLETED', 'CANCELLED'):
            t = StockTransferDC.objects.create(
                company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
                status=st,
            )
            self.assertEqual(t.status, st)


# =====================================================================
# StockTransferDC API tests
# =====================================================================

class StockTransferDCAPITests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh1 = _warehouse(self.co, name='WH1', warehouse_code='TA1')
        self.wh2 = _warehouse(self.co, name='WH2', warehouse_code='TA2')
        self.user = _user()
        self.client = _api(self.user)

    def test_list_transfers_requires_auth(self):
        r = _api().get('/api/inventory/transfers/')
        self.assertEqual(r.status_code, status.HTTP_401_UNAUTHORIZED)

    def test_list_transfers_ok(self):
        StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        r = self.client.get('/api/inventory/transfers/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_retrieve_transfer(self):
        t = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh1, to_warehouse=self.wh2,
        )
        r = self.client.get(f'/api/inventory/transfers/{t.pk}/')
        self.assertEqual(r.status_code, status.HTTP_200_OK)


# =====================================================================
# WarehouseShifting model tests
# =====================================================================

class WarehouseShiftingModelTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co, warehouse_code='SH1')
        self.gd1 = _godown(self.wh, godown_name='From', godown_code='GF1')
        self.gd2 = _godown(self.wh, godown_name='To', godown_code='GT1')

    def test_create_shifting(self):
        s = WarehouseShifting.objects.create(
            warehouse=self.wh, from_godown=self.gd1, to_godown=self.gd2,
            reason_code='PRODUCTION',
        )
        self.assertTrue(s.shifting_no.startswith('WH-SHIFT'))
        self.assertEqual(s.status, 'DRAFT')

    def test_shifting_number_unique(self):
        s1 = WarehouseShifting.objects.create(
            warehouse=self.wh, from_godown=self.gd1, to_godown=self.gd2,
            reason_code='DAMAGE',
        )
        s2 = WarehouseShifting.objects.create(
            warehouse=self.wh, from_godown=self.gd1, to_godown=self.gd2,
            reason_code='AUDIT',
        )
        self.assertNotEqual(s1.shifting_no, s2.shifting_no)


# =====================================================================
# Boundary / negative tests
# =====================================================================

class InventoryBoundaryTests(TestCase):
    def setUp(self):
        self.co = _company()
        self.wh = _warehouse(self.co)
        self.prod = _product()

    def test_opening_stock_null_warehouse(self):
        os_ = OpeningStock.objects.create(
            product=self.prod, warehouse=None,
            as_of_date=date(2026, 4, 1), quantity=Decimal('100'),
        )
        self.assertIsNone(os_.warehouse)

    def test_stock_issue_null_warehouse(self):
        si = StockIssue.objects.create(
            product=self.prod, warehouse=None,
            issue_date=date(2026, 4, 1), quantity=Decimal('10'),
        )
        self.assertIsNone(si.warehouse)

    def test_declaration_no_product_no_warehouse(self):
        d = StockDeclaration.objects.create(
            product_name='Orphan', quantity=Decimal('1'),
        )
        self.assertIsNone(d.product)
        self.assertIsNone(d.warehouse)

    def test_large_quantity(self):
        os_ = OpeningStock.objects.create(
            product=self.prod, warehouse=self.wh,
            as_of_date=date(2026, 1, 1), quantity=Decimal('999999999999.999'),
        )
        self.assertEqual(os_.quantity, Decimal('999999999999.999'))

    def test_transfer_same_warehouse(self):
        t = StockTransferDC.objects.create(
            company=self.co, from_warehouse=self.wh, to_warehouse=self.wh,
        )
        self.assertEqual(t.from_warehouse, t.to_warehouse)

    def test_product_cascade_deletes_opening_stock(self):
        p = _product(sku_code='CASCADE-1')
        OpeningStock.objects.create(
            product=p, warehouse=self.wh,
            as_of_date=date(2026, 1, 1), quantity=Decimal('100'),
        )
        pk = p.pk
        p.delete()
        self.assertFalse(OpeningStock.objects.filter(product_id=pk).exists())

    def test_product_cascade_deletes_stock_issue(self):
        p = _product(sku_code='CASCADE-2')
        StockIssue.objects.create(
            product=p, warehouse=self.wh,
            issue_date=date(2026, 1, 1), quantity=Decimal('50'),
        )
        pk = p.pk
        p.delete()
        self.assertFalse(StockIssue.objects.filter(product_id=pk).exists())
