"""Comprehensive Business Logic tests — TDS, bill classification, freight rules.

Covers pure-function logic that needs no database: tds_fresh, tds_engine helpers,
bill_classification mappings, and freight_rules (MSME + 194C + RCM).
"""
from datetime import date, timedelta
from decimal import Decimal
from types import SimpleNamespace
from unittest import TestCase


D = Decimal


# ═══════════════════════════════════════════════════════════════════════════
#  TDS FRESH (tds_fresh.py)
# ═══════════════════════════════════════════════════════════════════════════

class TdsFreshProfileTests(TestCase):
    """tds_profile: section + rate + base for a vendor."""

    def _profile(self, **kw):
        from purchase.tds_fresh import tds_profile
        defaults = dict(pan='ABCDE1234F', category='GOODS', party_type='COMPANY',
                        is_msme=False, transporter_decl=False,
                        fy_aggregate=0, this_bill_base=0)
        defaults.update(kw)
        return tds_profile(defaults)

    # ── 206AA no-PAN ──
    def test_no_pan_penal_rate(self):
        p = self._profile(pan='')
        self.assertEqual(p['section'], '206AA')
        self.assertEqual(p['rate'], D('0.05'))

    def test_no_pan_base_is_none(self):
        p = self._profile(pan='')
        self.assertIsNone(p['base'])

    # ── 194C(6) transporter declaration ──
    def test_freight_with_declaration_nil(self):
        p = self._profile(category='FREIGHT', transporter_decl=True)
        self.assertEqual(p['section'], '194C(6)')
        self.assertEqual(p['rate'], D('0'))

    # ── 194C freight without declaration ──
    def test_freight_individual_1pct(self):
        p = self._profile(category='FREIGHT', party_type='INDIVIDUAL',
                          this_bill_base=50000, fy_aggregate=200000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0.01'))

    def test_freight_company_2pct(self):
        p = self._profile(category='FREIGHT', party_type='COMPANY',
                          this_bill_base=50000, fy_aggregate=200000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0.02'))

    def test_freight_msme_1pct(self):
        p = self._profile(category='FREIGHT', is_msme=True,
                          this_bill_base=50000, fy_aggregate=200000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0.01'))

    # ── 194C expense ──
    def test_expense_category_194c(self):
        p = self._profile(category='EXPENSE', party_type='COMPANY',
                          this_bill_base=50000, fy_aggregate=200000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0.02'))

    def test_expenses_plural_194c(self):
        p = self._profile(category='EXPENSES', party_type='INDIVIDUAL',
                          this_bill_base=50000, fy_aggregate=200000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0.01'))

    # ── 194C thresholds ──
    def test_194c_below_both_thresholds_nil(self):
        p = self._profile(category='FREIGHT', this_bill_base=25000, fy_aggregate=80000)
        self.assertEqual(p['section'], '194C')
        self.assertEqual(p['rate'], D('0'))
        self.assertIn('below threshold', p['reason'])

    def test_194c_single_bill_above_30k(self):
        p = self._profile(category='FREIGHT', party_type='COMPANY',
                          this_bill_base=30001, fy_aggregate=30001)
        self.assertEqual(p['rate'], D('0.02'))

    def test_194c_fy_agg_above_1l(self):
        p = self._profile(category='FREIGHT', party_type='COMPANY',
                          this_bill_base=5000, fy_aggregate=100001)
        self.assertEqual(p['rate'], D('0.02'))

    # ── 194Q goods ──
    def test_goods_below_50l_zero(self):
        p = self._profile(fy_aggregate=4000000)
        self.assertEqual(p['section'], '194Q')
        self.assertEqual(p['rate'], D('0'))

    def test_goods_above_50l_0_1pct(self):
        p = self._profile(fy_aggregate=5500000)
        self.assertEqual(p['section'], '194Q')
        self.assertEqual(p['rate'], D('0.001'))
        self.assertEqual(p['base'], D('500000'))

    def test_goods_exactly_50l_zero(self):
        p = self._profile(fy_aggregate=5000000)
        self.assertEqual(p['section'], '194Q')
        self.assertEqual(p['rate'], D('0'))


class TdsFreshDueTests(TestCase):
    """tds_due: rate × base computation."""

    def test_194q_excess_base(self):
        from purchase.tds_fresh import tds_due
        profile = {'rate': D('0.001'), 'base': D('500000')}
        self.assertEqual(tds_due(profile), D('500.00'))

    def test_194c_per_bill_base(self):
        from purchase.tds_fresh import tds_due
        profile = {'rate': D('0.02'), 'base': None}
        self.assertEqual(tds_due(profile, taxable_base=100000), D('2000.00'))

    def test_zero_rate(self):
        from purchase.tds_fresh import tds_due
        profile = {'rate': D('0'), 'base': D('1000000')}
        self.assertEqual(tds_due(profile), D('0.00'))

    def test_penal_rate_on_per_bill(self):
        from purchase.tds_fresh import tds_due
        profile = {'rate': D('0.05'), 'base': None}
        self.assertEqual(tds_due(profile, taxable_base=50000), D('2500.00'))


class TdsFreshCategoryMappingTests(TestCase):

    def test_fresh_category_freight(self):
        from purchase.tds_fresh import _fresh_category
        self.assertEqual(_fresh_category('FREIGHT'), 'FREIGHT')

    def test_fresh_category_expense_variants(self):
        from purchase.tds_fresh import _fresh_category
        for cat in ('EXPENSES', 'EXPENSE', 'MACHINERY', 'LAB_EXPENSE'):
            self.assertEqual(_fresh_category(cat), 'EXPENSE', msg=cat)

    def test_fresh_category_goods_default(self):
        from purchase.tds_fresh import _fresh_category
        for cat in ('RM', 'PACKING', '', None, 'BOUGHT_NOTE'):
            self.assertEqual(_fresh_category(cat), 'GOODS', msg=str(cat))

    def test_fresh_party_type(self):
        from purchase.tds_fresh import _fresh_party_type
        self.assertEqual(_fresh_party_type('INDIVIDUAL_HUF'), 'INDIVIDUAL')
        self.assertEqual(_fresh_party_type('COMPANY_FIRM_LLP'), 'COMPANY')
        self.assertEqual(_fresh_party_type(None), 'COMPANY')
        self.assertEqual(_fresh_party_type(''), 'COMPANY')


# ═══════════════════════════════════════════════════════════════════════════
#  TDS ENGINE HELPERS (tds_engine.py)
# ═══════════════════════════════════════════════════════════════════════════

class DerivePanStatusTests(TestCase):

    def test_blank_pan_assumed_valid(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace(pan='', pan_status='')
        self.assertEqual(derive_pan_status(v), 'VALID')

    def test_valid_pan_format(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace(pan='ABCDE1234F', pan_status='')
        self.assertEqual(derive_pan_status(v), 'VALID')

    def test_malformed_pan(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace(pan='INVALID123', pan_status='')
        self.assertEqual(derive_pan_status(v), 'INVALID')

    def test_explicit_status_wins(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace(pan='ABCDE1234F', pan_status='MISSING')
        self.assertEqual(derive_pan_status(v), 'MISSING')

    def test_none_pan(self):
        from purchase.tds_engine import derive_pan_status
        v = SimpleNamespace(pan=None, pan_status='')
        self.assertEqual(derive_pan_status(v), 'VALID')


class DeducteeCategoryFromPanTests(TestCase):

    def test_individual_pan(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertEqual(deductee_category_from_pan('ABCPD1234F'), 'INDIVIDUAL_HUF')

    def test_huf_pan(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertEqual(deductee_category_from_pan('ABCHD1234F'), 'INDIVIDUAL_HUF')

    def test_company_pan(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertEqual(deductee_category_from_pan('ABCCD1234F'), 'COMPANY_FIRM_LLP')

    def test_firm_pan(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertEqual(deductee_category_from_pan('ABCFD1234F'), 'COMPANY_FIRM_LLP')

    def test_invalid_pan_returns_none(self):
        from purchase.tds_engine import deductee_category_from_pan
        self.assertIsNone(deductee_category_from_pan('BADPAN'))
        self.assertIsNone(deductee_category_from_pan(''))
        self.assertIsNone(deductee_category_from_pan(None))


class DeriveDeducteeCategoryTests(TestCase):

    def test_explicit_category_wins(self):
        from purchase.tds_engine import derive_deductee_category
        v = SimpleNamespace(deductee_category='INDIVIDUAL_HUF', pan='ABCCD1234F',
                            vendor_name='Some Corp Pvt Ltd')
        self.assertEqual(derive_deductee_category(v), 'INDIVIDUAL_HUF')

    def test_pan_beats_name(self):
        from purchase.tds_engine import derive_deductee_category
        v = SimpleNamespace(deductee_category='', pan='ABCPD1234F',
                            vendor_name='ABC Industries Pvt Ltd')
        self.assertEqual(derive_deductee_category(v), 'INDIVIDUAL_HUF')

    def test_name_heuristic_company(self):
        from purchase.tds_engine import derive_deductee_category
        v = SimpleNamespace(deductee_category='', pan='',
                            vendor_name='ABC Industries Pvt Ltd')
        self.assertEqual(derive_deductee_category(v), 'COMPANY_FIRM_LLP')

    def test_name_heuristic_individual(self):
        from purchase.tds_engine import derive_deductee_category
        v = SimpleNamespace(deductee_category='', pan='',
                            vendor_name='Ramesh Kumar')
        self.assertEqual(derive_deductee_category(v), 'INDIVIDUAL_HUF')


class CompanyRegexTests(TestCase):
    """_COMPANY_RE should match common entity suffixes."""

    def test_matches(self):
        from purchase.tds_engine import _COMPANY_RE
        for name in ['ABC Pvt Ltd', 'XYZ LLP', 'PQR Industries',
                      'Some Enterprises', 'ABC Traders', 'DEF Corporation',
                      'GHI Packaging Solutions', 'JKL Associates']:
            self.assertIsNotNone(_COMPANY_RE.search(name), msg=name)

    def test_no_match_plain_name(self):
        from purchase.tds_engine import _COMPANY_RE
        for name in ['Ramesh Kumar', 'Suresh Babu', 'John Smith']:
            self.assertIsNone(_COMPANY_RE.search(name), msg=name)


class ComputeTdsTests(TestCase):
    """compute_tds pure calculator with SimpleNamespace sections."""

    def _sec194q(self):
        return SimpleNamespace(code='194Q', is_194q=True,
                               single_bill_limit=0, annual_limit=5000000,
                               rate_ind_huf=D('0.1'), rate_others=D('0.1'),
                               rate_no_pan=D('5'))

    def _sec194c(self):
        return SimpleNamespace(code='194C', is_194q=False,
                               single_bill_limit=30000, annual_limit=100000,
                               rate_ind_huf=D('1'), rate_others=D('2'),
                               rate_no_pan=D('20'))

    def test_194q_below_threshold(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        r = compute_tds(v, self._sec194q(), D('100000'), ytd_base=D('4000000'))
        self.assertEqual(r['status'], 'NONE_DUE')
        self.assertEqual(r['tds_amount'], D('0'))

    def test_194q_above_threshold(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        r = compute_tds(v, self._sec194q(), D('200000'), ytd_base=D('5000000'))
        self.assertEqual(r['section'], '194Q')
        self.assertGreater(r['tds_amount'], D('0'))

    def test_194q_exempt_vendor(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=True, tds_exempt_reason='TCS seller')
        r = compute_tds(v, self._sec194q(), D('200000'), ytd_base=D('6000000'))
        self.assertEqual(r['status'], 'NONE_DUE')
        self.assertIn('exempt', r['reason'])

    def test_194c_below_both_thresholds(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        r = compute_tds(v, self._sec194c(), D('20000'), ytd_base=D('50000'))
        self.assertEqual(r['status'], 'NONE_DUE')

    def test_194c_single_bill_breach(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        r = compute_tds(v, self._sec194c(), D('35000'), ytd_base=D('0'))
        self.assertGreater(r['tds_amount'], D('0'))

    def test_no_section_missing_data(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F')
        r = compute_tds(v, None, D('100000'))
        self.assertEqual(r['status'], 'MISSING_DATA')

    def test_zero_base_none_due(self):
        from purchase.tds_engine import compute_tds
        v = SimpleNamespace(pan='ABCDE1234F', deductee_category='COMPANY_FIRM_LLP',
                            tds_exempt_194q=False)
        r = compute_tds(v, self._sec194q(), D('0'))
        self.assertEqual(r['status'], 'NONE_DUE')


# ═══════════════════════════════════════════════════════════════════════════
#  BILL CLASSIFICATION (bill_classification.py)
# ═══════════════════════════════════════════════════════════════════════════

class CreditorGroupMappingTests(TestCase):

    def test_known_groups(self):
        from purchase.bill_classification import category_from_creditor_group
        cases = {
            'RM': 'RM', 'rm purchase': 'RM', 'raw material': 'RM',
            'Transport': 'FREIGHT', 'freight': 'FREIGHT',
            'Packing Material': 'PACKING', 'packing': 'PACKING',
            'Labour Wages': 'EXPENSES', 'for service': 'EXPENSES',
            'R & D': 'EXPENSES',
        }
        for group, expected in cases.items():
            self.assertEqual(category_from_creditor_group(group), expected,
                             msg=f'group={group!r}')

    def test_unknown_group_empty(self):
        from purchase.bill_classification import category_from_creditor_group
        self.assertEqual(category_from_creditor_group('Other'), '')
        self.assertEqual(category_from_creditor_group('MSME'), '')
        self.assertEqual(category_from_creditor_group('Random'), '')

    def test_sundry_creditors_prefix_stripped(self):
        from purchase.bill_classification import category_from_creditor_group
        self.assertEqual(category_from_creditor_group('Sundry Creditors - RM'), 'RM')
        self.assertEqual(category_from_creditor_group('Sundry Creditors - Transport'), 'FREIGHT')

    def test_none_and_empty(self):
        from purchase.bill_classification import category_from_creditor_group
        self.assertEqual(category_from_creditor_group(None), '')
        self.assertEqual(category_from_creditor_group(''), '')


class ProductSubtypeMappingTests(TestCase):

    def test_mappings(self):
        from purchase.bill_classification import PRODUCT_SUBTYPE_TO_CATEGORY
        self.assertEqual(PRODUCT_SUBTYPE_TO_CATEGORY['RAW_MATERIAL'], 'RM')
        self.assertEqual(PRODUCT_SUBTYPE_TO_CATEGORY['PACKING_MATERIAL'], 'PACKING')
        self.assertEqual(PRODUCT_SUBTYPE_TO_CATEGORY['CAPITAL_GOOD'], 'MACHINERY')
        self.assertEqual(PRODUCT_SUBTYPE_TO_CATEGORY['MACHINE_SPARES'], 'MACHINERY')
        self.assertEqual(PRODUCT_SUBTYPE_TO_CATEGORY['CONSUMABLES'], 'EXPENSES')

    def test_ambiguous_not_mapped(self):
        from purchase.bill_classification import PRODUCT_SUBTYPE_TO_CATEGORY
        self.assertNotIn('TRADED_PRODUCTS', PRODUCT_SUBTYPE_TO_CATEGORY)
        self.assertNotIn('FINISHED_GOOD', PRODUCT_SUBTYPE_TO_CATEGORY)


# ═══════════════════════════════════════════════════════════════════════════
#  FREIGHT RULES — MSME (freight_rules.py)
# ═══════════════════════════════════════════════════════════════════════════

class MsmeProtectionTests(TestCase):

    def test_micro_protected(self):
        from purchase.freight_rules import is_msme_protected
        self.assertTrue(is_msme_protected('MICRO'))

    def test_small_protected(self):
        from purchase.freight_rules import is_msme_protected
        self.assertTrue(is_msme_protected('SMALL'))

    def test_medium_not_protected(self):
        from purchase.freight_rules import is_msme_protected
        self.assertFalse(is_msme_protected('MEDIUM'))

    def test_blank_not_protected(self):
        from purchase.freight_rules import is_msme_protected
        self.assertFalse(is_msme_protected(''))
        self.assertFalse(is_msme_protected(None))

    def test_case_insensitive(self):
        from purchase.freight_rules import is_msme_protected
        self.assertTrue(is_msme_protected('micro'))
        self.assertTrue(is_msme_protected('Small'))


class MsmeDueDateTests(TestCase):

    def test_with_agreement_45_days(self):
        from purchase.freight_rules import msme_limit_days, msme_due_date
        self.assertEqual(msme_limit_days(True), 45)
        d = date(2026, 1, 1)
        self.assertEqual(msme_due_date(d, True), date(2026, 2, 15))

    def test_without_agreement_15_days(self):
        from purchase.freight_rules import msme_limit_days, msme_due_date
        self.assertEqual(msme_limit_days(False), 15)
        d = date(2026, 1, 1)
        self.assertEqual(msme_due_date(d, False), date(2026, 1, 16))


class MsmeOverdueTests(TestCase):

    def test_not_yet_due(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), True, date(2026, 1, 10)), 0)

    def test_exactly_on_due_date(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), False, date(2026, 1, 16)), 0)

    def test_one_day_overdue(self):
        from purchase.freight_rules import msme_days_overdue
        self.assertEqual(msme_days_overdue(date(2026, 1, 1), False, date(2026, 1, 17)), 1)


class MsmeBreachTests(TestCase):

    def test_paid_never_breaches(self):
        from purchase.freight_rules import msme_breaches
        self.assertFalse(msme_breaches(date(2026, 1, 1), False, date(2026, 12, 31), is_paid=True))

    def test_unpaid_past_due_breaches(self):
        from purchase.freight_rules import msme_breaches
        self.assertTrue(msme_breaches(date(2026, 1, 1), False, date(2026, 1, 20), is_paid=False))

    def test_unpaid_before_due_no_breach(self):
        from purchase.freight_rules import msme_breaches
        self.assertFalse(msme_breaches(date(2026, 1, 1), True, date(2026, 1, 10), is_paid=False))


class MsmeDisallowanceTests(TestCase):

    def test_protected_and_breached(self):
        from purchase.freight_rules import msme_disallowance
        result = msme_disallowance(D('50000'), 'MICRO', False,
                                   date(2026, 1, 1), date(2026, 2, 1), False)
        self.assertEqual(result, D('50000.00'))

    def test_not_protected_zero(self):
        from purchase.freight_rules import msme_disallowance
        result = msme_disallowance(D('50000'), 'MEDIUM', False,
                                   date(2026, 1, 1), date(2026, 2, 1), False)
        self.assertEqual(result, D('0.00'))

    def test_protected_but_within_time(self):
        from purchase.freight_rules import msme_disallowance
        result = msme_disallowance(D('50000'), 'SMALL', True,
                                   date(2026, 1, 1), date(2026, 1, 10), False)
        self.assertEqual(result, D('0.00'))


# ═══════════════════════════════════════════════════════════════════════════
#  FREIGHT RULES — TDS 194C
# ═══════════════════════════════════════════════════════════════════════════

class TdsRate194cTests(TestCase):

    def test_no_pan_20pct(self):
        from purchase.freight_rules import tds_rate_194c
        self.assertEqual(tds_rate_194c(True, False), D('0.20'))
        self.assertEqual(tds_rate_194c(False, False), D('0.20'))

    def test_individual_1pct(self):
        from purchase.freight_rules import tds_rate_194c
        self.assertEqual(tds_rate_194c(True, True), D('0.01'))

    def test_company_2pct(self):
        from purchase.freight_rules import tds_rate_194c
        self.assertEqual(tds_rate_194c(False, True), D('0.02'))


class SmallCarrierExemptionTests(TestCase):

    def test_all_three_true(self):
        from purchase.freight_rules import tds_194c_exempt_small_carrier
        self.assertTrue(tds_194c_exempt_small_carrier(True, True, True))

    def test_missing_pan(self):
        from purchase.freight_rules import tds_194c_exempt_small_carrier
        self.assertFalse(tds_194c_exempt_small_carrier(True, False, True))

    def test_missing_declaration(self):
        from purchase.freight_rules import tds_194c_exempt_small_carrier
        self.assertFalse(tds_194c_exempt_small_carrier(True, True, False))

    def test_more_than_10(self):
        from purchase.freight_rules import tds_194c_exempt_small_carrier
        self.assertFalse(tds_194c_exempt_small_carrier(False, True, True))


class TdsBelowThresholdTests(TestCase):

    def test_both_below(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertTrue(tds_below_threshold(D('25000'), D('80000')))

    def test_single_over(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertFalse(tds_below_threshold(D('30001'), D('80000')))

    def test_annual_over(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertFalse(tds_below_threshold(D('25000'), D('100001')))

    def test_at_boundary_both(self):
        from purchase.freight_rules import tds_below_threshold
        self.assertTrue(tds_below_threshold(D('30000'), D('100000')))


class ComputeFreightTdsTests(TestCase):

    def test_zero_amount(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(0, is_individual=True, has_pan=True), D('0.00'))

    def test_negative_amount(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(-5000, is_individual=True, has_pan=True), D('0.00'))

    def test_small_carrier_exempt(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(D('50000'), is_individual=True, has_pan=True,
                                             owns_10_or_fewer_carriages=True, has_declaration=True),
                         D('0.00'))

    def test_below_threshold(self):
        from purchase.freight_rules import compute_freight_tds
        self.assertEqual(compute_freight_tds(D('25000'), is_individual=True, has_pan=True,
                                             this_payment=D('25000'),
                                             fy_aggregate_including_this=D('80000')),
                         D('0.00'))

    def test_above_threshold_individual(self):
        from purchase.freight_rules import compute_freight_tds
        result = compute_freight_tds(D('50000'), is_individual=True, has_pan=True,
                                     this_payment=D('50000'),
                                     fy_aggregate_including_this=D('200000'))
        self.assertEqual(result, D('500.00'))

    def test_above_threshold_company(self):
        from purchase.freight_rules import compute_freight_tds
        result = compute_freight_tds(D('50000'), is_individual=False, has_pan=True,
                                     this_payment=D('50000'),
                                     fy_aggregate_including_this=D('200000'))
        self.assertEqual(result, D('1000.00'))

    def test_no_pan_penal(self):
        from purchase.freight_rules import compute_freight_tds
        result = compute_freight_tds(D('50000'), is_individual=True, has_pan=False,
                                     this_payment=D('50000'),
                                     fy_aggregate_including_this=D('200000'))
        self.assertEqual(result, D('10000.00'))


# ═══════════════════════════════════════════════════════════════════════════
#  FREIGHT RULES — RCM / GTA
# ═══════════════════════════════════════════════════════════════════════════

class GtaExemptTests(TestCase):

    def test_agricultural_always_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('999999'), agricultural=True))

    def test_single_carriage_at_threshold(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('1500'), single_carriage=True))

    def test_single_carriage_above(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertFalse(gta_is_exempt(D('1501'), single_carriage=True))

    def test_single_consignee_at_threshold(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertTrue(gta_is_exempt(D('750'), single_consignee=True))

    def test_single_consignee_above(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertFalse(gta_is_exempt(D('751'), single_consignee=True))

    def test_no_flags_not_exempt(self):
        from purchase.freight_rules import gta_is_exempt
        self.assertFalse(gta_is_exempt(D('500')))


class RcmAppliesTests(TestCase):

    def test_gta_no_forward_not_exempt(self):
        from purchase.freight_rules import rcm_applies
        self.assertTrue(rcm_applies(is_gta=True, gta_opted_forward_charge=False, exempt=False))

    def test_gta_forward_charge(self):
        from purchase.freight_rules import rcm_applies
        self.assertFalse(rcm_applies(is_gta=True, gta_opted_forward_charge=True, exempt=False))

    def test_gta_exempt(self):
        from purchase.freight_rules import rcm_applies
        self.assertFalse(rcm_applies(is_gta=True, gta_opted_forward_charge=False, exempt=True))

    def test_not_gta(self):
        from purchase.freight_rules import rcm_applies
        self.assertFalse(rcm_applies(is_gta=False, gta_opted_forward_charge=False, exempt=False))
