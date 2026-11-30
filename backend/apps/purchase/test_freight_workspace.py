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


def _tpt(company, name, code, *, gta=False, msme=False, constitution='',
         opted_fy='', fcm='', gst_registered=True):
    return Transporter.objects.create(
        company=company, name=name, transporter_code=code,
        is_gta=gta, is_msme=msme, constitution=constitution,
        annexure_v_opted_fy=opted_fy, fcm_slab=fcm,
        gst_registered=gst_registered,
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

    # ── Stronger RCM: conservative default + strict forward + ITC guard ──

    def test_unit_gst_treatment_rule(self):
        """_gst_treatment resolves ambiguity to RCM, never to forward/exempt."""
        from purchase.freight_workspace_views import _gst_treatment
        # explicit non-GTA -> EXEMPT
        self.assertEqual(_gst_treatment(_tpt(self.ss, 'NonGTA', 'U-1', gta=False))[0], 'EXEMPT')
        # GTA, no election at all -> RCM
        self.assertEqual(_gst_treatment(_tpt(self.ss, 'Plain', 'U-2', gta=True))[0], 'RCM')
        # GTA, opted FY but NO slab (half-filled election) -> RCM, not forward
        self.assertEqual(_gst_treatment(_tpt(self.ss, 'HalfOpt', 'U-3', gta=True, opted_fy='2026-27'))[0], 'RCM')
        # GTA, opted + slab but UNREGISTERED -> RCM, not forward
        self.assertEqual(_gst_treatment(_tpt(self.ss, 'OptUnreg', 'U-4', gta=True, opted_fy='2026-27', fcm='18', gst_registered=False))[0], 'RCM')
        # GTA, complete + registered election -> FWD
        m, rate = _gst_treatment(_tpt(self.ss, 'GoodOpt', 'U-5', gta=True, opted_fy='2026-27', fcm='5', gst_registered=True))
        self.assertEqual(m, 'FWD')
        self.assertEqual(rate, Decimal('0.05'))

    def test_half_filled_election_falls_to_rcm(self):
        """A GTA with opted_fy but no fcm_slab must bill as RCM 5%, not forward."""
        half = _tpt(self.ss, 'HalfElection', 'TPT-HE', gta=True, opted_fy='2026-27')  # no fcm
        _adv(self.ss, half, 'HE-1', amount=80000)
        r = self._get(company=self.ss.id)['rcm']
        # 80000 joins the RCM base (base was 180000) -> 260000 @ 5%
        self.assertEqual(Decimal(r['rcm_base']), Decimal('260000'))
        self.assertEqual(Decimal(r['rcm_gst']), Decimal('13000.00'))
        self.assertEqual(Decimal(r['forward_base']), Decimal('0'))

    def test_unregistered_gta_rcm_blocks_itc(self):
        """RCM from an UNREGISTERED GTA still books 5% GST, but it is NOT ITC."""
        unreg = _tpt(self.ss, 'UnregGTA', 'TPT-UR', gta=True, gst_registered=False)
        _adv(self.ss, unreg, 'UR-1', amount=100000)
        r = self._get(company=self.ss.id)['rcm']
        # base counts (180000 + 100000 = 280000), GST accrues (14000),
        # but the unregistered 5000 is blocked from ITC.
        self.assertEqual(Decimal(r['rcm_base']), Decimal('280000'))
        self.assertEqual(Decimal(r['rcm_gst']), Decimal('14000.00'))
        # only the registered 180000 @5% = 9000 is creditable
        self.assertEqual(Decimal(r['itc_claimable']), Decimal('9000.00'))
        self.assertEqual(Decimal(r['itc_blocked']), Decimal('5000.00'))

    def test_itc_sum_reconciles_with_gst(self):
        """claimable + blocked ITC == total RCM/forward GST that carries any."""
        r = self._get(company=self.ss.id)['rcm']
        total_gst = Decimal(r['rcm_gst']) + Decimal(r['fwd5_gst']) + Decimal(r['fwd18_gst'])
        # fwd5 never claims; everything else is either claimable or blocked
        non_claiming = Decimal(r['fwd5_gst'])
        self.assertEqual(
            Decimal(r['itc_claimable']) + Decimal(r['itc_blocked']) + non_claiming,
            total_gst,
        )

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


class FreightRcmRuleTests(TestCase):
    """Edge cases for the hardened freight RCM / forward-charge / ITC rules.

    Each test builds its OWN company + transporters so the numbers are read in
    isolation (no coupling to a shared running total), letting one assertion
    name exactly one rule.
    """

    @classmethod
    def setUpTestData(cls):
        cls.co = Company.objects.create(company_code='RCM-TST', legal_name='RCM Test Co', trade_name='RCM Test Co')
        cls.other = Company.objects.create(company_code='OTH-TST', legal_name='Other Co', trade_name='Other Co')
        cls.user = User.objects.create_superuser('rcmfw', 'r@x.com', 'pw')

    def setUp(self):
        self.c = APIClient()
        self.c.force_authenticate(self.user)

    def _get(self, **params):
        r = self.c.get('/api/purchase/freight-workspace/', params)
        self.assertEqual(r.status_code, 200, r.content)
        return r.json()

    def _rcm(self, **params):
        return self._get(company=self.co.id, **params)['rcm']

    # ── unit-level decision table ─────────────────────────────────────

    def test_unit_default_gta_true_is_gta(self):
        """is_gta defaults True; a bare transporter is a GTA → RCM, not exempt."""
        from purchase.freight_workspace_views import _gst_treatment
        bare = _tpt(self.co, 'Default', 'RT-0', gta=True)
        self.assertEqual(_gst_treatment(bare)[0], 'RCM')

    def test_unit_forward_12_slab_rate(self):
        """Legacy 12% slab is a forward rate (anything not '5' → 18/12 band)."""
        from purchase.freight_workspace_views import _gst_treatment
        t = _tpt(self.co, 'Fcm12', 'RT-12', gta=True, opted_fy='2026-27', fcm='12')
        mode, rate = _gst_treatment(t)
        self.assertEqual(mode, 'FWD')
        self.assertEqual(rate, Decimal('0.18'))  # non-'5' slab maps to the 18% band

    def test_unit_claims_itc_matrix(self):
        from purchase.freight_workspace_views import _claims_itc
        reg = _tpt(self.co, 'Reg', 'RT-R', gta=True)
        unreg = _tpt(self.co, 'Unreg', 'RT-U', gta=True, gst_registered=False)
        fwd5 = _tpt(self.co, 'F5', 'RT-5', gta=True, opted_fy='2026-27', fcm='5')
        fwd18 = _tpt(self.co, 'F18', 'RT-18', gta=True, opted_fy='2026-27', fcm='18')
        self.assertTrue(_claims_itc(reg, 'RCM'))            # registered RCM → ITC
        self.assertFalse(_claims_itc(unreg, 'RCM'))         # unregistered RCM → no ITC
        self.assertFalse(_claims_itc(fwd5, 'FWD'))          # 5% forward → never ITC
        self.assertTrue(_claims_itc(fwd18, 'FWD'))          # 18% forward → ITC
        self.assertFalse(_claims_itc(reg, 'EXEMPT'))        # exempt → no GST, no ITC

    # ── endpoint aggregation ──────────────────────────────────────────

    def test_empty_company_zero_rcm(self):
        """A company with no freight returns zeroed RCM, not an error."""
        r = self._rcm()
        for k in ('rcm_base', 'rcm_gst', 'fwd5_base', 'fwd18_base', 'exempt_base',
                  'itc_claimable', 'itc_blocked'):
            self.assertEqual(Decimal(r[k]), Decimal('0'), k)

    def test_exempt_carries_no_gst_no_itc(self):
        """Explicit non-GTA freight is exempt: base only, zero GST, zero ITC."""
        non = _tpt(self.co, 'TruckOwner', 'RT-EX', gta=False)
        _adv(self.co, non, 'EX-1', amount=70000)
        r = self._rcm()
        self.assertEqual(Decimal(r['exempt_base']), Decimal('70000'))
        self.assertEqual(Decimal(r['rcm_base']), Decimal('0'))
        self.assertEqual(Decimal(r['forward_base']), Decimal('0'))
        self.assertEqual(Decimal(r['itc_claimable']), Decimal('0'))

    def test_fwd5_registered_base_but_no_itc(self):
        """5% forward from a registered GTA: GST accrues, but ITC stays zero."""
        f5 = _tpt(self.co, 'Fwd5Reg', 'RT-F5', gta=True, opted_fy='2026-27', fcm='5')
        _adv(self.co, f5, 'F5-1', amount=200000)
        r = self._rcm()
        self.assertEqual(Decimal(r['fwd5_base']), Decimal('200000'))
        self.assertEqual(Decimal(r['fwd5_gst']), Decimal('10000.00'))  # 5%
        self.assertEqual(Decimal(r['itc_claimable']), Decimal('0'))
        self.assertEqual(Decimal(r['itc_blocked']), Decimal('0'))  # 5% isn't "blocked", just never claims

    def test_mixed_portfolio_full_split(self):
        """One of each treatment in one company; every bucket + ITC reconciles."""
        rcm = _tpt(self.co, 'RcmReg', 'M-RCM', gta=True)                                   # 100000 RCM
        rcm_u = _tpt(self.co, 'RcmUnreg', 'M-RCMU', gta=True, gst_registered=False)        # 100000 RCM no ITC
        f5 = _tpt(self.co, 'F5', 'M-F5', gta=True, opted_fy='2026-27', fcm='5')            # 100000 FWD5
        f18 = _tpt(self.co, 'F18', 'M-F18', gta=True, opted_fy='2026-27', fcm='18')        # 100000 FWD18
        ex = _tpt(self.co, 'Ex', 'M-EX', gta=False)                                        # 100000 exempt
        for t, no in [(rcm, 'MX-1'), (rcm_u, 'MX-2'), (f5, 'MX-3'), (f18, 'MX-4'), (ex, 'MX-5')]:
            _adv(self.co, t, no, amount=100000)
        r = self._rcm()
        self.assertEqual(Decimal(r['rcm_base']), Decimal('200000'))     # both RCM slips
        self.assertEqual(Decimal(r['rcm_gst']), Decimal('10000.00'))    # 200000 @5%
        self.assertEqual(Decimal(r['fwd5_base']), Decimal('100000'))
        self.assertEqual(Decimal(r['fwd18_base']), Decimal('100000'))
        self.assertEqual(Decimal(r['exempt_base']), Decimal('100000'))
        self.assertEqual(Decimal(r['forward_base']), Decimal('200000'))
        # ITC = registered RCM 5000 + 18% FCM 18000 = 23000; unregistered RCM 5000 blocked
        self.assertEqual(Decimal(r['itc_claimable']), Decimal('23000.00'))
        self.assertEqual(Decimal(r['itc_blocked']), Decimal('5000.00'))

    def test_rcm_is_company_scoped(self):
        """RCM totals only count the queried company's freight."""
        here = _tpt(self.co, 'Here', 'SC-1', gta=True)
        there = _tpt(self.other, 'There', 'SC-2', gta=True)
        _adv(self.co, here, 'SC-A', amount=100000)
        _adv(self.other, there, 'SC-B', amount=999999)
        r = self._rcm()
        self.assertEqual(Decimal(r['rcm_base']), Decimal('100000'))  # not 1099999

    def test_itc_never_exceeds_total_gst(self):
        """Invariant: claimable ITC ≤ total GST charged, for any mix."""
        a = _tpt(self.co, 'A', 'INV-1', gta=True)
        b = _tpt(self.co, 'B', 'INV-2', gta=True, gst_registered=False)
        c = _tpt(self.co, 'C', 'INV-3', gta=True, opted_fy='2026-27', fcm='18')
        for t, no in [(a, 'IV-1'), (b, 'IV-2'), (c, 'IV-3')]:
            _adv(self.co, t, no, amount=50000)
        r = self._rcm()
        total_gst = Decimal(r['rcm_gst']) + Decimal(r['fwd5_gst']) + Decimal(r['fwd18_gst'])
        self.assertLessEqual(Decimal(r['itc_claimable']), total_gst)
