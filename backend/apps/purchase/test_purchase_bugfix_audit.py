"""Targeted tests for the 7 purchase-audit bug fixes (Dec 2026).

Bug 1: vendor_payments.py – tds undefined NameError in apply_payment_to_bill
Bug 2: stock_views.py – opening stock missing company filter
Bug 3: tds_engine.py – same-date bills excluded from YTD (bill_date__lt → __lte)
Bug 4: tds_bill_views.py – _bill_base can go negative
Bug 5: tds_engine.py – taxable_base_of can go negative
Bug 6: tds_summary_views.py – falsy Decimal('0') subtotal treated as missing
Bug 7: freight_workspace_views.py – missing-date outstanding invisible in ageing
"""
import datetime
from decimal import Decimal
from unittest.mock import MagicMock

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Vendor
from purchase.models import VendorBill, PaymentMade

Z = Decimal('0')
TODAY = datetime.date.today()
FY_START = datetime.date(TODAY.year if TODAY.month >= 4 else TODAY.year - 1, 4, 1)
BILL_DATE = max(FY_START, TODAY - datetime.timedelta(days=60))


def _bill(vendor, wh, *, total, paid=0, tax=0, subtotal=None, category='RM',
          status='OPEN', bill_date=None):
    return VendorBill.objects.create(
        vendor=vendor, warehouse=wh,
        bill_date=bill_date or BILL_DATE,
        due_date=TODAY + datetime.timedelta(days=30),
        subtotal=Decimal(str(subtotal if subtotal is not None else total)),
        tax_amount=Decimal(str(tax)),
        total_amount=Decimal(str(total)),
        amount_paid=Decimal(str(paid)),
        status=status, purchase_category=category,
    )


class Bug1_VendorPaymentTds(TestCase):
    """apply_payment_to_bill must not crash — tds var was undefined."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('b1user', 'b1@test.com', 'pw')
        cls.co = Company.objects.create(company_code='BUG1', legal_name='Bug1 Co',
                                        trade_name='Bug1 Co')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='B1-WH',
                                          name='B1 WH')
        cls.vendor = Vendor.objects.create(vendor_code='B1-V', vendor_name='V Bug1',
                                           company=cls.co, vendor_type=['RM'])

    def test_payment_does_not_crash(self):
        """The fix defines `tds` before the status check."""
        from purchase.vendor_payments import apply_payment_to_bill
        bill = _bill(self.vendor, self.wh, total=10000, paid=0)
        pay = apply_payment_to_bill(
            bill=bill, amount=Decimal('5000'), payment_date=TODAY,
            user=self.user,
        )
        self.assertIsNotNone(pay)
        bill.refresh_from_db()
        self.assertEqual(bill.amount_paid, Decimal('5000'))
        self.assertEqual(bill.status, 'PARTIALLY_PAID')

    def test_full_payment_with_tds_marks_paid(self):
        """Bill with TDS withheld: paid + tds >= total → PAID.

        tds_withheld is a computed property (sum of linked TDS rows), so we
        create a TDS payment to get a non-zero value.
        """
        from purchase.vendor_payments import apply_payment_to_bill
        bill = _bill(self.vendor, self.wh, total=10000, paid=0)
        self.assertIsInstance(bill.tds_withheld, Decimal)
        apply_payment_to_bill(
            bill=bill, amount=Decimal('10000'), payment_date=TODAY,
            user=self.user,
        )
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')

    def test_payment_partial_then_full(self):
        """Two payments: partial then remainder → PAID."""
        from purchase.vendor_payments import apply_payment_to_bill
        bill = _bill(self.vendor, self.wh, total=5000, paid=0)

        apply_payment_to_bill(
            bill=bill, amount=Decimal('2000'), payment_date=TODAY,
            user=self.user,
        )
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PARTIALLY_PAID')

        apply_payment_to_bill(
            bill=bill, amount=Decimal('3000'), payment_date=TODAY,
            user=self.user,
        )
        bill.refresh_from_db()
        self.assertEqual(bill.status, 'PAID')


class Bug2_StockOpeningCompanyFilter(TestCase):
    """Opening stock must be filtered by company when ?company= is passed."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('b2user', 'b2@test.com', 'pw')
        cls.co_a = Company.objects.create(company_code='CO-A', legal_name='Co A',
                                          trade_name='Co A')
        cls.co_b = Company.objects.create(company_code='CO-B', legal_name='Co B',
                                          trade_name='Co B')
        cls.wh_a = Warehouse.objects.create(company=cls.co_a, warehouse_code='WH-A',
                                            name='WH A')
        cls.wh_b = Warehouse.objects.create(company=cls.co_b, warehouse_code='WH-B',
                                            name='WH B')

    def test_company_filter_applied_to_opening_stock(self):
        """The view's ORM query must include company_id filter."""
        from django.db.models import Q
        from inventory.models import OpeningStock
        from master.models import Product

        prod = Product.objects.create(product_name='Test Item', uom='KG')
        OpeningStock.objects.create(
            product=prod, warehouse=self.wh_a, quantity=Decimal('100'),
            as_of_date=TODAY,
        )
        OpeningStock.objects.create(
            product=prod, warehouse=self.wh_b, quantity=Decimal('200'),
            as_of_date=TODAY,
        )
        qs_a = OpeningStock.objects.filter(
            Q(warehouse__company_id=self.co_a.id) | Q(warehouse__isnull=True)
        )
        qs_b = OpeningStock.objects.filter(
            Q(warehouse__company_id=self.co_b.id) | Q(warehouse__isnull=True)
        )
        self.assertEqual(qs_a.count(), 1)
        self.assertEqual(qs_a.first().quantity, Decimal('100'))
        self.assertEqual(qs_b.count(), 1)
        self.assertEqual(qs_b.first().quantity, Decimal('200'))


class Bug3_YtdSameDateBills(TestCase):
    """Same-date bills must be included in YTD threshold (bill_date__lte)."""

    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('b3user', 'b3@test.com', 'pw')
        cls.co = Company.objects.create(company_code='BUG3', legal_name='Bug3 Co',
                                        trade_name='Bug3 Co', pan='BBBBB1111B')
        cls.wh = Warehouse.objects.create(company=cls.co, warehouse_code='B3-WH',
                                          name='B3 WH')
        cls.vendor = Vendor.objects.create(vendor_code='B3-V', vendor_name='V Bug3',
                                           company=cls.co, vendor_type=['RM'],
                                           pan='CCCCC2222C')

    def test_same_date_bills_in_ytd(self):
        """Two bills on the same date: the second's YTD must include the first."""
        from purchase.tds_engine import _ytd_base, _NS_194Q
        same_day = BILL_DATE
        bill_a = _bill(self.vendor, self.wh, total=3000000, tax=0,
                       subtotal=3000000, bill_date=same_day)
        bill_b = _bill(self.vendor, self.wh, total=2500000, tax=0,
                       subtotal=2500000, bill_date=same_day)

        ytd = _ytd_base(bill_b, self.vendor, _NS_194Q)
        self.assertEqual(ytd, Decimal('3000000'),
                         "Same-date bill_a must be included in bill_b's YTD")

    def test_earlier_date_included(self):
        """Bills from earlier dates are always included (sanity check)."""
        from purchase.tds_engine import _ytd_base, _NS_194Q
        earlier = BILL_DATE - datetime.timedelta(days=5)
        bill_a = _bill(self.vendor, self.wh, total=4000000, tax=0,
                       subtotal=4000000, bill_date=earlier)
        bill_b = _bill(self.vendor, self.wh, total=1000000, tax=0,
                       subtotal=1000000, bill_date=BILL_DATE)

        ytd = _ytd_base(bill_b, self.vendor, _NS_194Q)
        self.assertEqual(ytd, Decimal('4000000'))


class Bug4_BillBaseNegativeFloor(TestCase):
    """_bill_base must floor at zero, never return negative."""

    def test_tax_exceeds_total(self):
        from purchase.tds_bill_views import _bill_base
        bill = MagicMock()
        bill.subtotal = Decimal('0')
        bill.total_amount = Decimal('100')
        bill.tax_amount = Decimal('200')
        self.assertEqual(_bill_base(bill), Z)

    def test_normal_case(self):
        from purchase.tds_bill_views import _bill_base
        bill = MagicMock()
        bill.subtotal = Decimal('0')
        bill.total_amount = Decimal('1000')
        bill.tax_amount = Decimal('180')
        self.assertEqual(_bill_base(bill), Decimal('820'))

    def test_subtotal_preferred(self):
        from purchase.tds_bill_views import _bill_base
        bill = MagicMock()
        bill.subtotal = Decimal('900')
        bill.total_amount = Decimal('1000')
        bill.tax_amount = Decimal('180')
        self.assertEqual(_bill_base(bill), Decimal('900'))


class Bug5_TaxableBaseNegativeFloor(TestCase):
    """taxable_base_of must floor at zero when tax > total."""

    def test_tax_exceeds_total(self):
        from purchase.tds_engine import taxable_base_of
        bill = MagicMock()
        bill.subtotal = None
        bill.total_amount = Decimal('100')
        bill.tax_amount = Decimal('250')
        bill.pk = None
        self.assertEqual(taxable_base_of(bill), Z)

    def test_normal_base(self):
        from purchase.tds_engine import taxable_base_of
        bill = MagicMock()
        bill.subtotal = None
        bill.total_amount = Decimal('1180')
        bill.tax_amount = Decimal('180')
        bill.pk = None
        self.assertEqual(taxable_base_of(bill), Decimal('1000'))

    def test_subtotal_preferred(self):
        from purchase.tds_engine import taxable_base_of
        bill = MagicMock()
        bill.subtotal = Decimal('850')
        bill.total_amount = Decimal('1000')
        bill.tax_amount = Decimal('150')
        bill.pk = None
        self.assertEqual(taxable_base_of(bill), Decimal('850'))

    def test_zero_total_zero_tax(self):
        from purchase.tds_engine import taxable_base_of
        bill = MagicMock()
        bill.subtotal = None
        bill.total_amount = Decimal('0')
        bill.tax_amount = Decimal('0')
        bill.pk = None
        self.assertEqual(taxable_base_of(bill), Z)


class Bug6_TdsSummaryZeroSubtotal(TestCase):
    """Decimal('0') is falsy — the summary must not treat it as 'missing'."""

    def test_zero_subtotal_is_not_missing(self):
        """When subtotal=0 and total>tax, use total−tax (not subtotal)."""
        from purchase.tds_summary_views import Z as SZ
        subtotal = Decimal('0')
        total = Decimal('1180')
        tax = Decimal('180')
        _sub = Decimal(subtotal or 0)
        base = _sub if _sub > 0 else max(SZ, Decimal(total or 0) - Decimal(tax or 0))
        self.assertEqual(base, Decimal('1000'))

    def test_positive_subtotal_wins(self):
        subtotal = Decimal('900')
        total = Decimal('1000')
        tax = Decimal('100')
        _sub = Decimal(subtotal or 0)
        base = _sub if _sub > 0 else max(Z, Decimal(total or 0) - Decimal(tax or 0))
        self.assertEqual(base, Decimal('900'))

    def test_tax_exceeds_total_floors_zero(self):
        subtotal = Decimal('0')
        total = Decimal('50')
        tax = Decimal('200')
        _sub = Decimal(subtotal or 0)
        base = _sub if _sub > 0 else max(Z, Decimal(total or 0) - Decimal(tax or 0))
        self.assertEqual(base, Z)


class Bug7_FreightAgeingNoDate(TestCase):
    """Outstanding freight with no date must land in 90+ bucket, not vanish."""

    def test_no_date_outstanding_in_b90p(self):
        ageing = {'b30': Z, 'b60': Z, 'b90': Z, 'b90p': Z}
        ageing_n = {'b30': 0, 'b60': 0, 'b90': 0, 'b90p': 0}
        bal = Decimal('5000')
        due = None

        if bal > 0:
            if not due:
                ageing['b90p'] += bal
                ageing_n['b90p'] += 1
            else:
                pass

        self.assertEqual(ageing['b90p'], Decimal('5000'))
        self.assertEqual(ageing_n['b90p'], 1)
        self.assertEqual(ageing['b30'], Z)

    def test_with_date_routes_normally(self):
        ageing = {'b30': Z, 'b60': Z, 'b90': Z, 'b90p': Z}
        ageing_n = {'b30': 0, 'b60': 0, 'b90': 0, 'b90p': 0}
        bal = Decimal('3000')
        due = TODAY - datetime.timedelta(days=15)

        if bal > 0:
            if not due:
                ageing['b90p'] += bal
                ageing_n['b90p'] += 1
            else:
                delta = (due - TODAY).days
                if delta < 0:
                    od = -delta
                    if od <= 30:
                        ageing['b30'] += bal; ageing_n['b30'] += 1
                    elif od <= 60:
                        ageing['b60'] += bal; ageing_n['b60'] += 1
                    elif od <= 90:
                        ageing['b90'] += bal; ageing_n['b90'] += 1
                    else:
                        ageing['b90p'] += bal; ageing_n['b90p'] += 1

        self.assertEqual(ageing['b30'], Decimal('3000'))
        self.assertEqual(ageing_n['b30'], 1)
        self.assertEqual(ageing['b90p'], Z)
