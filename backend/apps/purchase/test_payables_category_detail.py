"""Payables Overview — per-category drill (BILL-WISE + VENDOR-WISE).

The payments-made/summary endpoint returns `by_category_detail`, keyed by the
same category buckets as `by_category`. For each category it must give:

  - `vendors`: one row per vendor with their owing-bill count + owing total,
               biggest first
  - `bills`:   one row per STILL-OWING bill (balance > 0), biggest balance first

Only bills with a remaining balance are listed; fully-paid / cancelled bills
never appear. Per-category totals must tie back to `by_category.outstanding`.

Django TestCase + DRF APIClient.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company, Warehouse
from master.models import Vendor
from purchase.models import VendorBill

TODAY = datetime.date.today()
FY_START = datetime.date(TODAY.year if TODAY.month >= 4 else TODAY.year - 1, 4, 1)
D1 = max(FY_START + datetime.timedelta(days=5), TODAY - datetime.timedelta(days=3))


def _bill(vendor, wh, *, total, paid, category='RM', is_expense=False, status='OPEN'):
    return VendorBill.objects.create(
        vendor=vendor, warehouse=wh, bill_date=D1,
        subtotal=Decimal(str(total)), tax_amount=Decimal('0'),
        total_amount=Decimal(str(total)), amount_paid=Decimal(str(paid)),
        status=status, purchase_category=category, is_expense=is_expense,
    )


def _dec(x):
    return Decimal(str(x or 0))


class PayablesCategoryDetailTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.user = User.objects.create_superuser('pcd', 'pcd@example.com', 'pw12345')
        cls.ss = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem',
                                        trade_name='SS Biochem', pan='AAAAA0000A')
        cls.wh = Warehouse.objects.create(company=cls.ss, warehouse_code='WH-SS', name='SS WH')
        cls.alpha = Vendor.objects.create(vendor_code='V-A', vendor_name='Alpha Traders',
                                          company=cls.ss, vendor_type=['RM'])
        cls.beta = Vendor.objects.create(vendor_code='V-B', vendor_name='Beta Supplies',
                                         company=cls.ss, vendor_type=['RM'])

        # RM category, two vendors:
        #   Alpha: bill 5L paid 2L -> 3L owing ; bill 1L paid 0 -> 1L owing  => 4L, 2 bills
        #   Beta:  bill 2L paid 0  -> 2L owing                               => 2L, 1 bill
        #   + a fully-paid RM bill (must NOT appear)
        _bill(cls.alpha, cls.wh, total='500000', paid='200000', category='RM')
        _bill(cls.alpha, cls.wh, total='100000', paid='0', category='RM')
        _bill(cls.beta, cls.wh, total='200000', paid='0', category='RM')
        _bill(cls.alpha, cls.wh, total='150000', paid='150000', category='RM', status='PAID')

        # Packing category, one vendor, one owing bill.
        _bill(cls.beta, cls.wh, total='80000', paid='30000', category='PACKING')

    def setUp(self):
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _summary(self):
        r = self.client.get('/api/purchase/payments-made/summary/', {
            'company': 'SSB-002', 'period': 'custom',
            'from': D1.isoformat(), 'to': D1.isoformat(),
        })
        self.assertEqual(r.status_code, 200, r.content[:500])
        return r.json()

    def test_detail_has_every_category(self):
        s = self._summary()
        cats = {c['key'] for c in s['by_category']}
        self.assertTrue(cats, 'expected at least RM + PACKING categories')
        for key in cats:
            self.assertIn(key, s['by_category_detail'],
                          f'category {key} missing from by_category_detail')

    def test_vendor_wise_rm(self):
        rm = self._summary()['by_category_detail']['RM']
        by_vendor = {v['vendor']: v for v in rm['vendors']}
        self.assertEqual(_dec(by_vendor['Alpha Traders']['outstanding']), _dec('400000'))
        self.assertEqual(by_vendor['Alpha Traders']['count'], 2)
        self.assertEqual(_dec(by_vendor['Beta Supplies']['outstanding']), _dec('200000'))
        self.assertEqual(by_vendor['Beta Supplies']['count'], 1)
        # biggest first
        self.assertEqual(rm['vendors'][0]['vendor'], 'Alpha Traders')

    def test_bill_wise_rm_excludes_paid(self):
        rm = self._summary()['by_category_detail']['RM']
        self.assertEqual(len(rm['bills']), 3, 'should be 3 owing bills, paid one excluded')
        self.assertTrue(all(b['outstanding'] > 0 for b in rm['bills']))
        # biggest balance first
        self.assertEqual(_dec(rm['bills'][0]['outstanding']), _dec('300000'))

    def test_detail_ties_to_by_category(self):
        s = self._summary()
        cat_total = {c['key']: _dec(c['outstanding']) for c in s['by_category']}
        for key, d in s['by_category_detail'].items():
            vend_sum = sum((_dec(v['outstanding']) for v in d['vendors']), _dec(0))
            self.assertEqual(vend_sum, cat_total[key],
                             f'{key}: vendor rows {vend_sum} != by_category {cat_total[key]}')
