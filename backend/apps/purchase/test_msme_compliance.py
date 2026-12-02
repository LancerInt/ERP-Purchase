"""MSME compliance — /api/purchase/msme-compliance/.

Proves §43B(h) / §15 45-day rule:
  * only MICRO / SMALL MSME vendors counted (MEDIUM excluded)
  * outstanding = total − paid; fully paid bills drop out
  * overdue when age > limit (45 with written agreement, else 15)
  * totals bucket into overdue / due_soon / within
  * company scope
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from master.models import Vendor
from purchase.models import VendorBill

TODAY = datetime.date.today()


def _vendor(co, name, code, *, msme=True, cat='MICRO', agreement=False):
    return Vendor.objects.create(
        company=co, vendor_name=name, vendor_code=code,
        is_msme=msme, msme_category=cat, has_written_agreement=agreement,
    )


def _bill(vendor, no, *, total, paid=0, days_ago=0):
    return VendorBill.objects.create(
        vendor=vendor, bill_no=no,
        bill_date=TODAY - datetime.timedelta(days=days_ago),
        total_amount=Decimal(str(total)), amount_paid=Decimal(str(paid)),
        status='OPEN',
    )


class MsmeComplianceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.co = Company.objects.create(company_code='COMP01', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.user = User.objects.create_superuser('msme', 'm@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def _get(self, **params):
        r = self.c.get('/api/purchase/msme-compliance/', params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_only_micro_small_counted(self):
        micro = _vendor(self.co, 'MicroCo', 'M-1', cat='MICRO')
        medium = _vendor(self.co, 'MediumCo', 'M-2', cat='MEDIUM')
        nonmsme = _vendor(self.co, 'PlainCo', 'M-3', msme=False, cat='')
        _bill(micro, 'B1', total=10000, days_ago=10)
        _bill(medium, 'B2', total=50000, days_ago=100)   # MEDIUM → excluded
        _bill(nonmsme, 'B3', total=20000, days_ago=100)   # non-MSME → excluded
        d = self._get(company=self.co.id)
        names = [s['supplier_name'] for s in d['suppliers']]
        self.assertEqual(names, ['MicroCo'])

    def test_overdue_past_15_days_no_agreement(self):
        v = _vendor(self.co, 'NoAgree', 'M-4', cat='SMALL', agreement=False)  # 15-day limit
        _bill(v, 'B1', total=100000, days_ago=20)  # 20 > 15 → overdue
        d = self._get(company=self.co.id)
        s = d['suppliers'][0]
        self.assertEqual(s['limit_days'], 15)
        self.assertEqual(s['bucket'], 'OVERDUE')
        self.assertEqual(Decimal(d['totals']['overdue']), Decimal('100000.00'))

    def test_within_terms_with_agreement(self):
        v = _vendor(self.co, 'Agree', 'M-5', cat='MICRO', agreement=True)  # 45-day limit
        _bill(v, 'B1', total=80000, days_ago=20)  # 20 < 45 → within
        d = self._get(company=self.co.id)
        s = d['suppliers'][0]
        self.assertEqual(s['limit_days'], 45)
        self.assertEqual(s['bucket'], 'WITHIN')
        self.assertEqual(Decimal(d['totals']['within']), Decimal('80000.00'))

    def test_outstanding_nets_payment(self):
        v = _vendor(self.co, 'PartPaid', 'M-6', cat='MICRO', agreement=True)
        _bill(v, 'B1', total=100000, paid=60000, days_ago=10)
        _bill(v, 'B2', total=50000, paid=50000, days_ago=10)  # fully paid → drops
        d = self._get(company=self.co.id)
        s = d['suppliers'][0]
        self.assertEqual(Decimal(s['outstanding']), Decimal('40000.00'))
        self.assertEqual(s['bill_count'], 1)

    def test_due_soon_bucket(self):
        v = _vendor(self.co, 'Soon', 'M-7', cat='MICRO', agreement=True)  # 45-day
        _bill(v, 'B1', total=30000, days_ago=40)  # days_left = 5 → due soon (<=10)
        d = self._get(company=self.co.id)
        self.assertEqual(d['suppliers'][0]['bucket'], 'DUE_SOON')
        self.assertEqual(Decimal(d['totals']['due_soon']), Decimal('30000.00'))

    def test_company_scope(self):
        other = Company.objects.create(company_code='COMP02', legal_name='United Agro', trade_name='United Agro')
        v1 = _vendor(self.co, 'Mine', 'M-8', cat='MICRO')
        v2 = _vendor(other, 'Theirs', 'M-9', cat='MICRO')
        _bill(v1, 'B1', total=10000, days_ago=5)
        _bill(v2, 'B2', total=99999, days_ago=5)
        d = self._get(company=self.co.id)
        self.assertEqual([s['supplier_name'] for s in d['suppliers']], ['Mine'])
