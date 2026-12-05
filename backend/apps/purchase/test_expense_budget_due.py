"""Expense Workspace: Budget vs Actual + Due/Overdue reminders.

Backend API tests (Django TestCase + DRF APIClient), the project's test style.
One company, a handful of expense entries with known amounts / dates / payments,
and one budget — so both new endpoints have something exact to prove:

  /api/purchase/expense-entries/due/            — due-date bucketing (term days)
  /api/purchase/expense-entries/budgets/        — upsert + list budgets
  /api/purchase/expense-entries/budget-vs-actual/ — budget vs spend per ledger
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from purchase.models import ExpenseEntry, ExpensePayment, ExpenseBudget


TODAY = datetime.date.today()


def _fy_start(d):
    return d.year - 1 if d.month < 4 else d.year


FY = _fy_start(TODAY)


def _entry(company, ledger, amount, *, days_ago=0, group='DIRECT', paid=0, sub=''):
    e = ExpenseEntry.objects.create(
        company=company, group_type=group, sub_category=sub, ledger_name=ledger,
        expense_date=TODAY - datetime.timedelta(days=days_ago),
        amount=Decimal(str(amount)), status='APPROVED',
    )
    if paid:
        ExpensePayment.objects.create(expense=e, payment_date=TODAY,
                                      amount=Decimal(str(paid)), mode='BANK')
        e.recompute_paid()
        e.save(update_fields=['amount_paid', 'updated_at'])
    return e


class ExpenseDueTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('exp-tester', 't@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')

        # term = 30 days. Due = expense_date + 30.
        # 1) 60 days ago, unpaid 10,000 -> due 30d ago -> OVERDUE.
        cls.overdue = _entry(cls.co, 'Office Rent', 10000, days_ago=60, group='INDIRECT')
        # 2) 27 days ago, unpaid 5,000 -> due in 3 days -> DUE (this week).
        cls.due_week = _entry(cls.co, 'Electricity', 5000, days_ago=27, group='DIRECT')
        # 3) 2 days ago, unpaid 7,000 -> due in 28 days -> UPCOMING.
        cls.upcoming = _entry(cls.co, 'Audit Fees', 7000, days_ago=2, group='INDIRECT')
        # 4) 60 days ago but FULLY PAID -> excluded (no outstanding).
        cls.paid = _entry(cls.co, 'Diesel', 9000, days_ago=60, group='DIRECT', paid=9000)

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _due(self, **params):
        params.setdefault('company', str(self.co.id))
        r = self.client.get('/api/purchase/expense-entries/due/', params)
        self.assertEqual(r.status_code, 200, r.content[:300])
        return r.data

    def test_buckets_and_totals(self):
        d = self._due(term=30)
        by_id = {r['entry_no']: r for r in d['rows']}
        self.assertEqual(by_id[self.overdue.entry_no]['bucket'], 'OVERDUE')
        self.assertEqual(by_id[self.due_week.entry_no]['bucket'], 'DUE')
        self.assertEqual(by_id[self.upcoming.entry_no]['bucket'], 'UPCOMING')
        # Fully-paid entry must not appear at all.
        self.assertNotIn(self.paid.entry_no, by_id)
        # KPI totals.
        self.assertEqual(d['overdue_total'], 10000.0)
        self.assertEqual(d['overdue_count'], 1)
        self.assertEqual(d['week_total'], 5000.0)
        self.assertEqual(d['week_count'], 1)
        self.assertEqual(d['upcoming_total'], 7000.0)
        # Total due this week = overdue + due.
        self.assertEqual(d['total_due_week'], 15000.0)
        # Overdue + due distinct ledgers -> 2 vendors affected.
        self.assertEqual(d['vendors_affected'], 2)

    def test_term_shifts_buckets(self):
        # With a 90-day term, the 60-day-old entry is no longer overdue.
        d = self._due(term=90)
        by_id = {r['entry_no']: r for r in d['rows']}
        self.assertEqual(by_id[self.overdue.entry_no]['bucket'], 'UPCOMING')
        self.assertEqual(d['overdue_total'], 0.0)

    def test_rows_sorted_overdue_first(self):
        d = self._due(term=30)
        buckets = [r['bucket'] for r in d['rows']]
        order = {'OVERDUE': 0, 'DUE': 1, 'UPCOMING': 2}
        self.assertEqual(buckets, sorted(buckets, key=lambda b: order[b]))


class ExpenseBudgetTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('bud-tester', 'b@e.com', 'pw12345')
        cls.co = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        # Spend this FY: Rent 1,20,000 (two entries), Electricity 60,000.
        fy_apr = datetime.date(FY, 4, 15)
        for amt in (70000, 50000):
            ExpenseEntry.objects.create(company=cls.co, group_type='INDIRECT', ledger_name='Office Rent',
                                        expense_date=fy_apr, amount=Decimal(str(amt)), status='APPROVED')
        ExpenseEntry.objects.create(company=cls.co, group_type='DIRECT', ledger_name='Electricity',
                                    expense_date=fy_apr, amount=Decimal('60000'), status='APPROVED')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_upsert_and_list_budget(self):
        # Create a budget for Office Rent: 1,00,000 for the FY.
        r = self.client.post('/api/purchase/expense-entries/budgets/', {
            'company': str(self.co.id), 'ledger_name': 'Office Rent',
            'group_type': 'INDIRECT', 'fy_start_year': FY, 'fy_amount': '100000',
        }, format='json')
        self.assertEqual(r.status_code, 200, r.content[:300])
        # Idempotent upsert: same key updates, not duplicates.
        r2 = self.client.post('/api/purchase/expense-entries/budgets/', {
            'company': str(self.co.id), 'ledger_name': 'Office Rent',
            'fy_start_year': FY, 'fy_amount': '120000',
        }, format='json')
        self.assertEqual(r2.status_code, 200)
        self.assertEqual(ExpenseBudget.objects.filter(company=self.co, ledger_name='Office Rent').count(), 1)
        lst = self.client.get('/api/purchase/expense-entries/budgets/',
                              {'company': str(self.co.id), 'fy_start_year': FY}).data
        row = next(r for r in lst['rows'] if r['ledger_name'] == 'Office Rent')
        self.assertEqual(row['fy_amount'], 120000.0)

    def test_budget_vs_actual_fy(self):
        ExpenseBudget.objects.create(company=self.co, ledger_name='Office Rent',
                                     group_type='INDIRECT', fy_start_year=FY, fy_amount=Decimal('100000'))
        d = self.client.get('/api/purchase/expense-entries/budget-vs-actual/',
                            {'company': str(self.co.id), 'fy_start_year': FY}).data
        rows = {r['ledger_name']: r for r in d['rows']}
        # Office Rent: budget 1,00,000, spent 1,20,000 -> over budget, variance -20,000.
        rent = rows['Office Rent']
        self.assertEqual(rent['budget'], 100000.0)
        self.assertEqual(rent['actual'], 120000.0)
        self.assertEqual(rent['variance'], -20000.0)
        self.assertTrue(rent['over'])
        self.assertEqual(rent['pct_used'], 120.0)
        # Electricity: spent 60,000 but no budget set -> has_budget False, budget 0.
        elec = rows['Electricity']
        self.assertFalse(elec['has_budget'])
        self.assertEqual(elec['actual'], 60000.0)

    def test_budget_vs_actual_month_override(self):
        # FY budget 1,20,000 -> default month budget 10,000; override Apr to 80,000.
        ym = f'{FY}-04'
        ExpenseBudget.objects.create(company=self.co, ledger_name='Office Rent',
                                     fy_start_year=FY, fy_amount=Decimal('120000'),
                                     month_overrides={ym: '80000'})
        d = self.client.get('/api/purchase/expense-entries/budget-vs-actual/',
                            {'company': str(self.co.id), 'fy_start_year': FY, 'month': ym}).data
        rent = next(r for r in d['rows'] if r['ledger_name'] == 'Office Rent')
        # April spend is 1,20,000 vs the 80,000 override.
        self.assertEqual(rent['budget'], 80000.0)
        self.assertEqual(rent['actual'], 120000.0)
        self.assertTrue(rent['over'])
