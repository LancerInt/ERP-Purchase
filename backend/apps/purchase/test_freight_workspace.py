"""Freight Workspace analytics — /api/purchase/freight-workspace/.

One rollup endpoint feeds the whole Freight Workspace page. The test proves:
  * by_type splits Inward / Local / Outward and totals tie total_freight
  * per-transporter amount/trips/outstanding, MSME + RCM(GTA) flags
  * RCM base = Σ GTA freight, GST = 5% of it, ITC = GST; forward base = non-GTA
  * TDS 194C: company constitution 2%, else 1%
  * routes roll up by destination_state with avg/trip
  * overdue ageing buckets the owing balance by days past due
  * company filter scopes rows

Django TestCase + DRF APIClient.
"""
import datetime
from decimal import Decimal

from django.contrib.auth.models import User
from django.test import TestCase
from rest_framework.test import APIClient

from core.models import Company
from master.models import Transporter
from purchase.models import FreightAdviceInbound

TODAY = datetime.date.today()
FY_START = datetime.date(TODAY.year if TODAY.month >= 4 else TODAY.year - 1, 4, 1)
D = max(FY_START + datetime.timedelta(days=5), TODAY - datetime.timedelta(days=10))


def _tpt(company, name, code, *, gta=False, msme=False, constitution='', opted_fy='', fcm=''):
    return Transporter.objects.create(
        company=company, name=name, transporter_code=code,
        is_gta=gta, is_msme=msme, constitution=constitution,
        annexure_v_opted_fy=opted_fy, fcm_slab=fcm,
    )


def _adv(company, tpt, no, *, amount, paid=0, ftype='LINEHAUL', direction='INBOUND',
         state='', due=None, freight_date=D):
    amt = Decimal(str(amount))
    paidd = Decimal(str(paid))
    return FreightAdviceInbound.objects.create(
        advice_no=no, transporter=tpt, freight_source='SEPARATE_SLIP',
        base_amount=amt, payable_amount=amt, total_paid=paidd,
        balance=amt - paidd, status='APPROVED', direction=direction,
        freight_type=ftype, destination_state=state,
        freight_date=freight_date, expected_arrival_date=due,
    )


class FreightWorkspaceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.ss = Company.objects.create(company_code='SSB-002', legal_name='SS Biochem', trade_name='SS Biochem')
        cls.uai = Company.objects.create(company_code='UAI-001', legal_name='United Agro', trade_name='United Agro')

        cls.bala = _tpt(cls.ss, 'Balamurugan', 'TPT-1', gta=True, msme=True, constitution='INDIVIDUAL')
        cls.vrl = _tpt(cls.ss, 'VRL Logistics', 'TPT-2', gta=True, constitution='COMPANY')
        cls.local = _tpt(cls.ss, 'Local Carrier', 'TPT-3', gta=False, constitution='INDIVIDUAL')
        cls.uai_t = _tpt(cls.uai, 'NKP Lines', 'TPT-4', gta=True)

        # SS: inward linehaul (GTA) 100000, 60000 paid → 40000 owing, 10d overdue
        _adv(cls.ss, cls.bala, 'FA-1', amount=100000, paid=60000, state='Tamil Nadu',
             due=TODAY - datetime.timedelta(days=10))
        # SS: inward linehaul (GTA, COMPANY) 50000 fully paid
        _adv(cls.ss, cls.vrl, 'FA-2', amount=50000, paid=50000, state='Tamil Nadu')
        # SS: local drayage (non-GTA) 20000 unpaid, due in 3 days
        _adv(cls.ss, cls.local, 'LF-1', amount=20000, paid=0, ftype='LOCAL_DRAYAGE',
             state='Tamil Nadu', due=TODAY + datetime.timedelta(days=3))
        # SS: outward linehaul (GTA) 30000
        _adv(cls.ss, cls.bala, 'OF-1', amount=30000, paid=0, direction='OUTBOUND',
             state='Karnataka', due=TODAY + datetime.timedelta(days=20))
        # UAI: one advice (company filter check)
        _adv(cls.uai, cls.uai_t, 'FA-9', amount=70000, paid=0, state='Tamil Nadu')

        cls.user = User.objects.create_superuser('fw', 'f@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def _get(self, **params):
        r = self.c.get('/api/purchase/freight-workspace/', params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def test_company_filter(self):
        ss = self._get(company=self.ss.id)
        self.assertEqual(ss['advice_count'], 4)
        all_ = self._get()
        self.assertEqual(all_['advice_count'], 5)

    def test_total_freight_ties(self):
        d = self._get(company=self.ss.id)
        # 100000 + 50000 + 20000 + 30000
        self.assertEqual(Decimal(d['total_freight']), Decimal('200000'))

    def test_by_type_split(self):
        d = self._get(company=self.ss.id)
        bt = {x['type']: Decimal(x['amount']) for x in d['by_type']}
        self.assertEqual(bt['Inward'], Decimal('150000'))   # FA-1 + FA-2
        self.assertEqual(bt['Local'], Decimal('20000'))     # LF-1
        self.assertEqual(bt['Outward'], Decimal('30000'))   # OF-1
        self.assertEqual(sum(bt.values()), Decimal(d['total_freight']))

    def test_transporter_rollup_and_flags(self):
        d = self._get(company=self.ss.id)
        bala = next(t for t in d['transporters'] if t['name'] == 'Balamurugan')
        self.assertEqual(Decimal(bala['amount']), Decimal('130000'))  # FA-1 + OF-1
        self.assertEqual(bala['trips'], 2)
        self.assertTrue(bala['is_msme'])
        self.assertTrue(bala['rcm'])  # GTA → reverse charge
        self.assertEqual(Decimal(bala['outstanding']), Decimal('70000'))  # 40000 + 30000

    def test_rcm_base_and_gst(self):
        d = self._get(company=self.ss.id)
        # GTA, NOT opted forward: FA-1 100000 + FA-2 50000 + OF-1 30000 = 180000 -> RCM 5%
        self.assertEqual(Decimal(d['rcm']['rcm_base']), Decimal('180000'))
        self.assertEqual(Decimal(d['rcm']['rcm_gst']), Decimal('9000.00'))     # 5%
        # non-GTA (LF-1 20000) -> EXEMPT, not forward
        self.assertEqual(Decimal(d['rcm']['exempt_base']), Decimal('20000'))
        self.assertEqual(Decimal(d['rcm']['forward_base']), Decimal('0'))
        self.assertEqual(Decimal(d['rcm']['itc_claimable']), Decimal('9000.00'))

    def test_rcm_full_rule_forward_and_exempt(self):
        # A GTA that OPTED forward charge at 18% (with ITC), and one at 5% (no ITC).
        fwd18 = _tpt(self.ss, 'Opted18', 'TPT-F18', gta=True, opted_fy='2026-27', fcm='18')
        fwd5 = _tpt(self.ss, 'Opted5', 'TPT-F05', gta=True, opted_fy='2026-27', fcm='5')
        _adv(self.ss, fwd18, 'FWD18', amount=100000)
        _adv(self.ss, fwd5, 'FWD05', amount=100000)
        d = self._get(company=self.ss.id)
        r = d['rcm']
        self.assertEqual(Decimal(r['fwd18_base']), Decimal('100000'))
        self.assertEqual(Decimal(r['fwd18_gst']), Decimal('18000.00'))   # 18%
        self.assertEqual(Decimal(r['fwd5_base']), Decimal('100000'))
        self.assertEqual(Decimal(r['fwd5_gst']), Decimal('5000.00'))     # 5% no ITC
        # ITC = RCM gst (9000) + 18% FCM gst (18000); 5% FCM has no ITC
        self.assertEqual(Decimal(r['itc_claimable']), Decimal('27000.00'))

    def test_tds_194c_rates(self):
        d = self._get(company=self.ss.id)
        # company constitution (VRL) 50000 @2% = 1000; rest 150000 @1% = 1500
        self.assertEqual(Decimal(d['tds_194c']['company_base']), Decimal('50000'))
        self.assertEqual(Decimal(d['tds_194c']['company_tds']), Decimal('1000.00'))
        self.assertEqual(Decimal(d['tds_194c']['individual_base']), Decimal('150000'))
        self.assertEqual(Decimal(d['tds_194c']['individual_tds']), Decimal('1500.00'))

    def test_routes_rollup(self):
        d = self._get(company=self.ss.id)
        tn = next(r for r in d['routes'] if r['state'] == 'Tamil Nadu')
        # FA-1 100000 + FA-2 50000 + LF-1 20000 = 170000 over 3 trips
        self.assertEqual(Decimal(tn['amount']), Decimal('170000'))
        self.assertEqual(tn['trips'], 3)

    def test_overdue_ageing(self):
        d = self._get(company=self.ss.id)
        buckets = {x['bucket']: Decimal(x['amount']) for x in d['payables']['ageing']}
        # FA-1 40000 owing, 10 days past due → 1–30 bucket
        self.assertEqual(buckets['1–30 days'], Decimal('40000'))

    def test_this_week(self):
        d = self._get(company=self.ss.id)
        # LF-1 due in 3 days
        refs = [x['advice_no'] for x in d['payables']['this_week']]
        self.assertIn('LF-1', refs)

    def test_ledger_credit_debit_balance(self):
        r = self.c.get('/api/purchase/freight-ledger/', {'company': self.ss.id})
        self.assertEqual(r.status_code, 200, r.content)
        d = r.json()
        # each advice credits, each (derived) payment debits
        advices = [x for x in d['results'] if x['doc_type'] == 'Advice']
        payments = [x for x in d['results'] if x['doc_type'] == 'Payment']
        self.assertEqual(len(advices), 4)          # FA-1, FA-2, LF-1, OF-1
        self.assertEqual(len(payments), 2)         # FA-1 (60000), FA-2 (50000)
        # closing balance = total credit − total debit = 200000 − 110000
        self.assertEqual(Decimal(d['totals']['closing_balance']), Decimal('90000'))
        self.assertEqual(Decimal(d['totals']['total_credit']), Decimal('200000'))
        self.assertEqual(Decimal(d['totals']['total_debit']), Decimal('110000'))

    def test_ledger_running_balance_per_party(self):
        r = self.c.get('/api/purchase/freight-ledger/', {'company': self.ss.id})
        d = r.json()
        # rows carry a running balance and sno
        self.assertTrue(all('balance' in x and 'sno' in x for x in d['results']))
