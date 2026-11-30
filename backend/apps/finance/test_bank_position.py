"""Bank Position (Finance workspace › Cash & Bank).

/api/finance/bank-position/ gives one row per bank account:
    closing = opening_balance + Σ statement credits − Σ statement debits
grouped by account type (CC / OD / EXP / Freight). An OD opening is negative
and stays negative when nothing offsets it. The ?company= filter scopes rows
to one company, and the totals tie to the sum of the visible rows.

/api/finance/bank-account-ledger/?account=<id> gives one account's running
statement, the running balance seeded from the account's opening.

Django TestCase + DRF APIClient.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from bank.models import BankAccount, BankStatementUpload, BankStatementLine

TODAY = datetime.date.today()


def _acc(company, *, nickname, atype, opening):
    return BankAccount.objects.create(
        company=company, nickname=nickname, bank_name='Test Bank',
        account_type=atype, opening_balance=Decimal(str(opening)),
    )


def _line(acc, company, *, debit=0, credit=0, when=None):
    up, _ = BankStatementUpload.objects.get_or_create(
        bank_account=acc, company=company,
        defaults={'file_name': 'stmt.csv', 'parsing_status': 'PARSED'},
    )
    n = BankStatementLine.objects.filter(upload=up).count()
    return BankStatementLine.objects.create(
        upload=up, line_no=n + 1, txn_date=when or TODAY,
        debit=Decimal(str(debit)), credit=Decimal(str(credit)),
        narration='txn',
    )


class BankPositionTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.ss = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.uai = Company.objects.create(company_code='UAI-001', legal_name='United Agro', trade_name='United Agro')

        # SS Biochem — 4 accounts, one per type.
        cls.ss_cc = _acc(cls.ss, nickname='HDFC CC', atype='CC', opening=100000)
        cls.ss_od = _acc(cls.ss, nickname='ICICI OD', atype='OD', opening=-50000)
        cls.ss_exp = _acc(cls.ss, nickname='Axis EXP', atype='EXP', opening=20000)
        cls.ss_fr = _acc(cls.ss, nickname='Kotak FR', atype='FREIGHT', opening=10000)
        # UAI — one account, to prove the company filter.
        cls.uai_cc = _acc(cls.uai, nickname='HDFC CC', atype='CC', opening=70000)

        # Movement on the CC: +60,000 inflow, −25,000 outflow → closing 135,000.
        _line(cls.ss_cc, cls.ss, credit=40000)
        _line(cls.ss_cc, cls.ss, credit=20000)
        _line(cls.ss_cc, cls.ss, debit=25000)
        # OD draws another 30,000 (debit) → closing −80,000.
        _line(cls.ss_od, cls.ss, debit=30000)
        # UAI CC gets a 10,000 receipt → closing 80,000.
        _line(cls.uai_cc, cls.uai, credit=10000)

        cls.user = User.objects.create_superuser('bankpos', 'b@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def _pos(self, **params):
        r = self.c.get('/api/finance/bank-position/', params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def _row(self, data, nickname):
        return next(x for x in data['results'] if x['nickname'] == nickname)

    def test_all_companies_lists_every_account(self):
        data = self._pos()
        self.assertEqual(data['totals']['count'], 5)

    def test_company_filter_scopes_rows(self):
        data = self._pos(company='SSB-002')
        self.assertEqual(data['totals']['count'], 4)
        self.assertTrue(all(r['company_code'] == 'SSB-002' for r in data['results']))

    def test_cc_closing_is_opening_plus_credits_minus_debits(self):
        row = self._row(self._pos(company='SSB-002'), 'HDFC CC')
        self.assertEqual(Decimal(row['opening']), Decimal('100000'))
        self.assertEqual(Decimal(row['inflow']), Decimal('60000'))
        self.assertEqual(Decimal(row['outflow']), Decimal('25000'))
        self.assertEqual(Decimal(row['closing']), Decimal('135000'))

    def test_od_stays_negative_when_drawn(self):
        row = self._row(self._pos(company='SSB-002'), 'ICICI OD')
        self.assertEqual(row['account_type'], 'OD')
        self.assertEqual(Decimal(row['closing']), Decimal('-80000'))

    def test_account_with_no_lines_keeps_opening(self):
        row = self._row(self._pos(company='SSB-002'), 'Axis EXP')
        self.assertEqual(Decimal(row['inflow']), Decimal('0'))
        self.assertEqual(Decimal(row['outflow']), Decimal('0'))
        self.assertEqual(Decimal(row['closing']), Decimal('20000'))

    def test_totals_tie_to_rows(self):
        data = self._pos(company='SSB-002')
        s = sum(Decimal(r['closing']) for r in data['results'])
        self.assertEqual(Decimal(data['totals']['closing']), s)
        # 135000 - 80000 + 20000 + 10000
        self.assertEqual(Decimal(data['totals']['closing']), Decimal('85000'))

    def test_grouped_sort_cc_first(self):
        data = self._pos(company='SSB-002')
        self.assertEqual(data['results'][0]['account_type'], 'CC')

    def test_account_ledger_running_balance(self):
        r = self.c.get('/api/finance/bank-account-ledger/', {'account': self.ss_cc.id})
        self.assertEqual(r.status_code, 200, r.content)
        data = r.json()
        self.assertEqual(Decimal(data['account']['opening']), Decimal('100000'))
        self.assertEqual(len(data['results']), 3)
        # running: 100000 +40000 =140000, +20000 =160000, -25000 =135000
        self.assertEqual(Decimal(data['results'][-1]['balance']), Decimal('135000'))
        self.assertEqual(Decimal(data['totals']['closing_balance']), Decimal('135000'))

    def test_ledger_missing_account_is_empty(self):
        r = self.c.get('/api/finance/bank-account-ledger/')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()['results'], [])
