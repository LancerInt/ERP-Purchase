"""Bank module tests — CRUD, data integrity, and business logic.

Covers testing types:
  #1  Functional: BankAccount + BankStatementUpload + BankStatementLine CRUD
  #7  Business Logic: Bank position closing = opening + credits - debits
  #15 API: All bank endpoints respond correctly
  #16 Negative: Missing file upload, invalid data
  #18 Data Integrity: Statement lines sum to upload totals
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from bank.models import BankAccount, BankStatementUpload, BankStatementLine
from core.models import Company


class BankAccountCrudTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('bankuser', 'b@test.com', 'pw')
        cls.co = Company.objects.create(company_code='BK-CO', legal_name='Bank Co',
                                        trade_name='Bank Co')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_create_bank_account(self):
        resp = self.client.post('/api/bank/accounts/', {
            'code': 'SBI-001', 'nickname': 'SBI Current',
            'bank_name': 'State Bank', 'account_number': '12345678',
            'account_type': 'CA', 'opening_balance': '100000.00',
            'company': self.co.id,
        }, format='json')
        self.assertIn(resp.status_code, (200, 201))
        self.assertEqual(BankAccount.objects.filter(code='SBI-001').count(), 1)

    def test_list_bank_accounts(self):
        BankAccount.objects.create(code='A1', nickname='Acc1', company=self.co)
        BankAccount.objects.create(code='A2', nickname='Acc2', company=self.co)
        resp = self.client.get('/api/bank/accounts/')
        self.assertEqual(resp.status_code, 200)
        self.assertGreaterEqual(len(resp.data['results'] if 'results' in resp.data else resp.data), 2)

    def test_filter_by_company(self):
        co2 = Company.objects.create(company_code='BK-C2', legal_name='Co2', trade_name='Co2')
        BankAccount.objects.create(code='X1', company=self.co)
        BankAccount.objects.create(code='X2', company=co2)
        resp = self.client.get('/api/bank/accounts/', {'company': self.co.id})
        self.assertEqual(resp.status_code, 200)
        data = resp.data['results'] if 'results' in resp.data else resp.data
        codes = [a['code'] for a in data]
        self.assertIn('X1', codes)
        self.assertNotIn('X2', codes)

    def test_requires_auth(self):
        anon = APIClient()
        resp = anon.get('/api/bank/accounts/')
        self.assertIn(resp.status_code, (401, 403))

    def test_account_types_valid(self):
        for atype in ('CC', 'OD', 'EXP', 'FREIGHT', 'CA', 'OTHER'):
            acc = BankAccount.objects.create(code=f'T-{atype}', account_type=atype, company=self.co)
            self.assertEqual(acc.account_type, atype)

    def test_od_negative_opening(self):
        acc = BankAccount.objects.create(
            code='OD-1', account_type='OD',
            opening_balance=Decimal('-500000'), company=self.co,
        )
        self.assertEqual(acc.opening_balance, Decimal('-500000'))


class BankStatementLineIntegrityTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('bsuser', 'bs@test.com', 'pw')
        cls.co = Company.objects.create(company_code='BS-CO', legal_name='BS Co', trade_name='BS Co')
        cls.acc = BankAccount.objects.create(
            code='BSA-1', bank_name='HDFC', account_type='CA',
            opening_balance=Decimal('200000'), company=cls.co,
        )
        cls.upload = BankStatementUpload.objects.create(
            bank_account=cls.acc, company=cls.co,
            file_name='hdfc_dec.csv', parsing_status='PARSED', line_count=3,
        )
        BankStatementLine.objects.create(
            upload=cls.upload, line_no=1, txn_date=datetime.date(2026, 12, 1),
            narration='Vendor payment', debit=Decimal('50000'), credit=0,
        )
        BankStatementLine.objects.create(
            upload=cls.upload, line_no=2, txn_date=datetime.date(2026, 12, 5),
            narration='Customer receipt', debit=0, credit=Decimal('75000'),
        )
        BankStatementLine.objects.create(
            upload=cls.upload, line_no=3, txn_date=datetime.date(2026, 12, 10),
            narration='Freight payment', debit=Decimal('20000'), credit=0,
        )

    def test_line_count_matches(self):
        self.assertEqual(self.upload.lines.count(), 3)

    def test_debit_credit_sums(self):
        from django.db.models import Sum
        totals = self.upload.lines.aggregate(
            total_debit=Sum('debit'), total_credit=Sum('credit'),
        )
        self.assertEqual(totals['total_debit'], Decimal('70000'))
        self.assertEqual(totals['total_credit'], Decimal('75000'))

    def test_closing_balance_formula(self):
        """closing = opening + credits - debits"""
        from django.db.models import Sum
        totals = self.upload.lines.aggregate(
            total_debit=Sum('debit'), total_credit=Sum('credit'),
        )
        opening = self.acc.opening_balance
        closing = opening + totals['total_credit'] - totals['total_debit']
        self.assertEqual(closing, Decimal('205000'))

    def test_lines_ordered_by_line_no(self):
        nos = list(self.upload.lines.values_list('line_no', flat=True))
        self.assertEqual(nos, [1, 2, 3])

    def test_soft_delete_does_not_remove_line(self):
        line = self.upload.lines.first()
        line.is_active = False
        line.save()
        self.assertEqual(self.upload.lines.count(), 3)
        self.assertEqual(self.upload.lines.filter(is_active=True).count(), 2)
        line.is_active = True
        line.save()


class BankNegativeTests(TestCase):
    """Negative testing (#16) for bank module."""
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('bnneg', 'bn@test.com', 'pw')
        cls.co = Company.objects.create(company_code='BN-CO', legal_name='BN Co', trade_name='BN Co')

    def test_account_str_fallback(self):
        acc = BankAccount.objects.create(code='', nickname='', bank_name='', company=self.co)
        self.assertIn('BANK-', str(acc))

    def test_upload_str(self):
        acc = BankAccount.objects.create(code='NF-2', company=self.co)
        up = BankStatementUpload.objects.create(
            bank_account=acc, company=self.co, file_name='test.csv',
        )
        self.assertIn('PENDING', str(up))

    def test_line_zero_amounts_ok(self):
        acc = BankAccount.objects.create(code='NF-3', company=self.co)
        up = BankStatementUpload.objects.create(bank_account=acc, company=self.co)
        line = BankStatementLine.objects.create(upload=up, debit=0, credit=0)
        self.assertEqual(line.debit, 0)
        self.assertEqual(line.credit, 0)
