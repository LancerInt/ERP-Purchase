"""Freight Workspace analytics (standalone) — the data behind the Freight
Workspace page's sections. Reporting-only: reads FreightAdviceInbound +
Transporter, writes nothing.

One endpoint, GET /api/purchase/freight-workspace/, returns every section's
rollup so the page makes a single call:

  by_type        — Inward / Local / Outward split (freight_type LINEHAUL vs
                   LOCAL_DRAYAGE + direction), amount, count, share
  transporters   — per-transporter: amount, trips, paid, outstanding, overdue
                   days, MSME + tax-mode (RCM/GTA vs forward) flags
  routes         — destination_state rollup: trips, avg/trip, total
  payables       — this_week / ageing buckets / upcoming, from balance + due
  rcm            — GTA reverse-charge: base, 5% GST, ITC, forward-charge base
  tds_194c       — 194C: company 2% vs individual/HUF 1% base + TDS
  payment_eff    — avg days advice→payment, on-time %, slowest
  inactive       — transporters with no advice in the window

Company scoping mirrors FreightOverviewView._company_of.
"""
from datetime import date, datetime, timedelta
from decimal import Decimal

from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated


def _d(v):
    try:
        return Decimal(str(v if v is not None else 0))
    except Exception:
        return Decimal('0')


def _money(v):
    return str(_d(v).quantize(Decimal('0.01')))


def _pct(part, whole):
    if not whole:
        return 0.0
    return round(float(part) / float(whole) * 100, 1)


def _pd(s):
    try:
        return datetime.strptime(s, '%Y-%m-%d').date() if s else None
    except (ValueError, TypeError):
        return None


# Freight GST rates seen in the books: RCM (reverse charge, 5%) and
# forward-charge at 5% or 18% (matching the Tally "Freight Inward Charges @ 5%
# / @ 18% / - RCM" ledger split). TDS 194C rates.
_RCM_RATE = Decimal('0.05')
_FWD_5 = Decimal('0.05')
_FWD_18 = Decimal('0.18')
_TDS_COMPANY = Decimal('0.02')
_TDS_INDIVIDUAL = Decimal('0.01')


def _gst_treatment(t):
    """Decide a transporter's freight GST treatment, matching the real books.

    RCM is the CONSERVATIVE default: whenever a GTA's forward-charge election
    cannot be positively proven, the freight falls to reverse charge so the
    recipient self-invoices and pays the 5% — understating RCM is the costly
    mistake, so ambiguity resolves to RCM, never to forward or exempt.

      * NOT a GTA (explicitly is_gta=False — individual truck owner) -> EXEMPT.
        A GTA whose status is left at the default True is treated AS a GTA.
      * GTA that has validly OPTED forward charge -> FORWARD at its slab.
        "Validly opted" is strict: a non-blank annexure_v_opted_fy, a known
        fcm_slab ('5' or '18'/'12'), AND the GTA is GST-registered. Any gap
        (blank/half-filled election, unregistered GTA) -> RCM, not forward.
      * Every other GTA -> RCM at 5% (recipient self-invoices, pays 5%).

    Returns (mode, rate) where mode in {'RCM','FWD','EXEMPT'}.
    """
    # Only an explicit non-GTA is exempt; unknown/default GTA status => GTA.
    if getattr(t, 'is_gta', True) is False:
        return ('EXEMPT', Decimal('0'))
    opted_fy = (getattr(t, 'annexure_v_opted_fy', '') or '').strip()
    slab = str(getattr(t, 'fcm_slab', '') or '').strip()
    gst_reg = bool(getattr(t, 'gst_registered', True))
    # Forward charge requires a COMPLETE, registered election; otherwise RCM.
    if opted_fy and slab and gst_reg:
        rate = _FWD_5 if slab == '5' else _FWD_18
        return ('FWD', rate)
    return ('RCM', _RCM_RATE)


def _claims_itc(t, mode):
    """ITC is claimable only when the recipient can actually take credit:
    RCM freight (self-invoice) and 18% forward charge both carry ITC, BUT only
    if the transporter is GST-registered. 5% forward charge never carries ITC.
    """
    if not bool(getattr(t, 'gst_registered', True)):
        return False
    return mode == 'RCM' or (mode == 'FWD' and str(getattr(t, 'fcm_slab', '') or '').strip() != '5')


def _direction_bucket(fa):
    """Map an advice to Inward / Local / Outward for the By-Type split.

    direction (INBOUND/OUTBOUND) is the primary axis; a LOCAL_DRAYAGE
    freight_type is surfaced as its own 'Local' bucket because that is how the
    business reads it (yard/godown moves), regardless of direction.
    """
    ft = (fa.freight_type or '').upper()
    if ft == 'LOCAL_DRAYAGE':
        return 'LOCAL'
    direction = (fa.direction or '').upper()
    if direction == 'OUTBOUND':
        return 'OUTWARD'
    return 'INWARD'


def _company_of(fa):
    if fa.vendor_bill_id and fa.vendor_bill and getattr(fa.vendor_bill, 'vendor', None):
        return str(getattr(fa.vendor_bill.vendor, 'company_id', '') or '')
    if fa.transporter_id and getattr(fa.transporter, 'company_id', None):
        return str(fa.transporter.company_id)
    ra = getattr(fa, 'receipt_advice', None)
    if ra and getattr(ra, 'warehouse', None):
        return str(getattr(ra.warehouse, 'company_id', '') or '')
    return ''


def _advice_total(fa):
    """Freight payable on an advice — prefer the stored payable_amount, else the
    advice's own getter, else base_amount."""
    for attr in ('payable_amount',):
        v = getattr(fa, attr, None)
        if v:
            return _d(v)
    if hasattr(fa, 'get_total_payable'):
        try:
            return _d(fa.get_total_payable())
        except Exception:
            pass
    return _d(getattr(fa, 'base_amount', 0))


def _advice_paid(fa):
    v = getattr(fa, 'total_paid', None)
    if v is not None:
        return _d(v)
    if hasattr(fa, 'get_total_paid'):
        try:
            return _d(fa.get_total_paid())
        except Exception:
            pass
    return Decimal('0')


class FreightLedgerView(APIView):
    """GET /api/purchase/freight-ledger/ — a running freight statement.

    Each freight advice CREDITS the ledger (we owe the transporter); each
    payment DEBITS it (we paid). Balance is the running freight payable per
    transporter, exactly like the vendor ledger's credit/debit/balance.

    Query params: company (id), from, to (YYYY-MM-DD, default this FY).
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from .models import FreightAdviceInbound, FreightPaymentInbound

        company = request.query_params.get('company') or None
        today = date.today()
        fy_start = date(today.year if today.month >= 4 else today.year - 1, 4, 1)
        frm = _pd(request.query_params.get('from')) or fy_start
        to = _pd(request.query_params.get('to')) or today

        qs = (FreightAdviceInbound.objects
              .filter(is_active=True)
              .exclude(status='CANCELLED')
              .select_related('transporter', 'vendor_bill', 'vendor_bill__vendor',
                              'receipt_advice', 'receipt_advice__warehouse')
              .prefetch_related('freight_payments'))
        advices = [fa for fa in qs if not company or _company_of(fa) == str(company)]

        # which advices carry a slip image (for the ledger Attachment column)
        from .models import PurchaseAttachment
        att_ids = set(PurchaseAttachment.objects.filter(
            module='FREIGHT', record_id__in=[fa.id for fa in advices],
            file_type__istartswith='image/').values_list('record_id', flat=True))

        rows = []
        for fa in advices:
            tname = fa.transporter.name if fa.transporter_id and fa.transporter else 'Unspecified'
            amt = _advice_total(fa)
            fd = getattr(fa, 'freight_date', None)
            rows.append({
                'date': _date(fd), 'doc_type': 'Advice', 'reference': fa.advice_no or '',
                'party': tname, 'particulars': (getattr(fa, 'remarks', '') or '').strip()
                or f'{(fa.freight_type or "").replace("_", " ").title()} — {fa.destination_state or ""}'.strip(' —'),
                'sub': fa.destination_state or '',
                'debit': '0', 'credit': str(amt),
                'advice_id': fa.id, 'has_attachment': fa.id in att_ids,
                'link': f'/freight/inward/{fa.id}',
            })
            # explicit payment rows, else a single derived payment for total_paid
            pays = list(getattr(fa, 'freight_payments').all()) if hasattr(fa, 'freight_payments') else []
            if pays:
                for p in pays:
                    rows.append({
                        'date': _date(getattr(p, 'payment_date', None)), 'doc_type': 'Payment',
                        'reference': getattr(p, 'reference_no', '') or '',
                        'party': tname,
                        'particulars': (getattr(p, 'notes', '') or '').strip()
                        or f'Payment ({getattr(p, "payment_mode", "") or ""})'.strip(),
                        'debit': str(_d(getattr(p, 'amount_paid', 0))), 'credit': '0',
                        'link': '',
                    })
            else:
                paid = _advice_paid(fa)
                if paid > 0:
                    pd = getattr(fa, 'approved_at', None)
                    pd = pd.date() if hasattr(pd, 'date') else (pd or fd)
                    rows.append({
                        'date': _date(pd), 'doc_type': 'Payment', 'reference': fa.advice_no or '',
                        'party': tname, 'particulars': 'Freight payment',
                        'debit': str(paid), 'credit': '0', 'link': '',
                    })

        # running balance per transporter (credit raises, debit lowers)
        rows.sort(key=lambda r: (r['date'] or '9999', r['reference'] or ''))
        party_bal = {}
        for i, r in enumerate(rows, start=1):
            c, d = _d(r['credit']), _d(r['debit'])
            key = r['party']
            bal = party_bal.get(key, Decimal('0')) + (c - d)
            party_bal[key] = bal
            r['balance'] = str(bal)
            r['sno'] = i

        visible = [r for r in rows if (not frm or (r['date'] or '') >= frm.isoformat())
                   and (not to or (r['date'] or '') <= to.isoformat())]
        for i, r in enumerate(visible, start=1):
            r['sno'] = i
        tot_c = sum((_d(r['credit']) for r in visible), Decimal('0'))
        tot_d = sum((_d(r['debit']) for r in visible), Decimal('0'))

        # transporter-wise rollup (Vendor-wise view) — one row per transporter
        tpt_group = {}
        for r in visible:
            g = tpt_group.setdefault(r['party'], {'party': r['party'], 'debit': Decimal('0'),
                                                  'credit': Decimal('0'), 'advices': 0, 'payments': 0})
            g['debit'] += _d(r['debit'])
            g['credit'] += _d(r['credit'])
            if r['doc_type'] == 'Advice':
                g['advices'] += 1
            else:
                g['payments'] += 1
        tpt_out = sorted(
            [{'party': g['party'], 'debit': str(g['debit']), 'credit': str(g['credit']),
              'closing': str(g['credit'] - g['debit']), 'advices': g['advices'], 'payments': g['payments']}
             for g in tpt_group.values()],
            key=lambda x: _d(x['closing']), reverse=True)

        return Response({
            'results': visible,
            'transporters': tpt_out,
            'totals': {
                'total_debit': str(tot_d), 'total_credit': str(tot_c),
                'closing_balance': str(sum(party_bal.values(), Decimal('0'))),
                'count': len(visible),
                'voucher_count': len(visible),
                'transporter_count': len(tpt_group),
            },
        })


def _date(v):
    return str(v)[:10] if v else ''


class FreightWorkspaceView(APIView):
    """GET /api/purchase/freight-workspace/

    Query params: company (id), from, to (YYYY-MM-DD, default this FY).
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from .models import FreightAdviceInbound

        company = request.query_params.get('company') or None
        today = date.today()
        fy_start = date(today.year if today.month >= 4 else today.year - 1, 4, 1)
        frm = _pd(request.query_params.get('from')) or fy_start
        to = _pd(request.query_params.get('to')) or today

        qs = (FreightAdviceInbound.objects
              .filter(is_active=True)
              .exclude(status='CANCELLED')
              .select_related('transporter', 'vendor_bill', 'vendor_bill__vendor',
                              'receipt_advice', 'receipt_advice__warehouse'))
        if frm:
            qs = qs.filter(freight_date__gte=frm)
        if to:
            qs = qs.filter(freight_date__lte=to)

        advices = [fa for fa in qs if not company or _company_of(fa) == str(company)]

        # which advices carry an image attachment (slip) → show a View button
        from .models import PurchaseAttachment
        att_ids = set(PurchaseAttachment.objects.filter(
            module='FREIGHT', record_id__in=[fa.id for fa in advices],
            file_type__istartswith='image/').values_list('record_id', flat=True))

        by_type = {'INWARD': {'amount': Decimal('0'), 'count': 0},
                   'LOCAL': {'amount': Decimal('0'), 'count': 0},
                   'OUTWARD': {'amount': Decimal('0'), 'count': 0}}
        transporters = {}          # id -> rollup
        routes = {}                # state -> {trips, amount}
        rcm_base = Decimal('0')
        fwd5_base = Decimal('0')
        fwd18_base = Decimal('0')
        exempt_base = Decimal('0')
        # GST that actually earns ITC (RCM / 18%-FCM from a registered GTA).
        # An unregistered GTA's RCM/18% GST is a cost, not credit.
        itc_gst = Decimal('0')
        blocked_itc_gst = Decimal('0')   # GST paid but NOT creditable
        tds_company_base = Decimal('0')
        tds_individual_base = Decimal('0')
        pay_days = []
        ageing = {'b30': Decimal('0'), 'b60': Decimal('0'), 'b90': Decimal('0'), 'b90p': Decimal('0')}
        ageing_n = {'b30': 0, 'b60': 0, 'b90': 0, 'b90p': 0}
        this_week = []
        upcoming = {'d15': Decimal('0'), 'd30': Decimal('0'), 'd45': Decimal('0'),
                    'd60': Decimal('0'), 'd75': Decimal('0'), 'd90': Decimal('0')}
        total_freight = Decimal('0')
        total_paid = Decimal('0')
        advice_rows = []   # flat per-advice list (for client-side grouping/expand)

        for fa in advices:
            amt = _advice_total(fa)
            paid = _advice_paid(fa)
            bal = _d(getattr(fa, 'balance', None)) if getattr(fa, 'balance', None) is not None else (amt - paid)
            total_freight += amt
            total_paid += paid

            # by type
            by_type[_direction_bucket(fa)]['amount'] += amt
            by_type[_direction_bucket(fa)]['count'] += 1

            t = fa.transporter
            tname = t.name if t else 'Unspecified'
            tid = t.id if t else 0
            slot = transporters.setdefault(tid, {
                'id': tid, 'name': tname, 'amount': Decimal('0'), 'trips': 0,
                'paid': Decimal('0'), 'outstanding': Decimal('0'),
                'is_msme': bool(getattr(t, 'is_msme', False)),
                'is_gta': bool(getattr(t, 'is_gta', False)),
                'rcm': _gst_treatment(t)[0] == 'RCM',
                'tax_mode': _gst_treatment(t)[0],  # RCM / FWD / EXEMPT
                'constitution': getattr(t, 'constitution', '') or '',
                'last_date': None,
            })
            slot['amount'] += amt
            slot['trips'] += 1
            slot['paid'] += paid
            slot['outstanding'] += bal
            fd = getattr(fa, 'freight_date', None)
            if fd and (slot['last_date'] is None or fd > slot['last_date']):
                slot['last_date'] = fd

            # flat advice row (for Slip-wise / Transporter-wise expand tables)
            fd_due = getattr(fa, 'expected_arrival_date', None) or fd
            due_in = (fd_due - today).days if fd_due else None
            advice_rows.append({
                'id': fa.id,
                'advice_no': fa.advice_no or '',
                'transporter_id': tid,
                'transporter': tname,
                'direction': _direction_bucket(fa).title(),
                'destination': getattr(fa, 'destination_state', '') or 'Unspecified',
                'date': fd.isoformat() if fd else None,
                'due_in': due_in,
                'amount': _money(amt),
                'outstanding': _money(bal),
                'rcm': _gst_treatment(t)[0] == 'RCM',
                'tax_mode': _gst_treatment(t)[0],
                'is_msme': bool(getattr(t, 'is_msme', False)),
                'has_attachment': fa.id in att_ids,
            })

            # routes — with per-direction (Inward / Local / Outward) split
            state = (getattr(fa, 'destination_state', '') or 'Unspecified')
            r = routes.setdefault(state, {'state': state, 'trips': 0, 'amount': Decimal('0'),
                                          'inward': Decimal('0'), 'local': Decimal('0'), 'outward': Decimal('0')})
            r['trips'] += 1
            r['amount'] += amt
            _bucket = _direction_bucket(fa)
            if _bucket == 'LOCAL':
                r['local'] += amt
            elif _bucket == 'OUTWARD':
                r['outward'] += amt
            else:
                r['inward'] += amt

            # GTA GST treatment — RCM (5%) / forward (5% or 18%) / exempt.
            # RCM is the conservative default (see _gst_treatment).
            mode, rate = _gst_treatment(t)
            gst_here = Decimal('0')
            # A mode is "ITC-bearing" when its GST would be creditable for a
            # GST-registered GTA: RCM and 18%-forward. 5%-forward never bears
            # ITC by design, and exempt has no GST — neither is "blocked".
            itc_bearing = False
            if mode == 'RCM':
                rcm_base += amt
                gst_here = amt * _RCM_RATE
                itc_bearing = True
            elif mode == 'FWD':
                if rate == _FWD_18:
                    fwd18_base += amt
                    gst_here = amt * _FWD_18
                    itc_bearing = True
                else:
                    fwd5_base += amt
                    gst_here = amt * _FWD_5
            else:
                exempt_base += amt
            # Of the ITC-bearing GST, credit what _claims_itc allows (registered
            # GTA); the rest is blocked (GST paid on an unregistered GTA).
            if itc_bearing and gst_here:
                if _claims_itc(t, mode):
                    itc_gst += gst_here
                else:
                    blocked_itc_gst += gst_here

            # TDS 194C — company constitution 2%, else 1%
            constitution = (getattr(t, 'constitution', '') or '').upper()
            if 'COMPANY' in constitution:
                tds_company_base += amt
            else:
                tds_individual_base += amt

            # payment efficiency — days from advice to (approx) settlement
            adv_dt = getattr(fa, 'freight_date', None)
            pay_dt = getattr(fa, 'approved_at', None)
            if adv_dt and pay_dt and paid > 0:
                pd = pay_dt.date() if hasattr(pay_dt, 'date') else pay_dt
                pay_days.append((pd - adv_dt).days)

            # ageing + due windows on the still-owing balance
            if bal > 0:
                due = getattr(fa, 'expected_arrival_date', None) or fd
                if not due:
                    ageing['b90p'] += bal; ageing_n['b90p'] += 1
                else:
                    delta = (due - today).days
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
                    else:
                        if delta <= 7:
                            this_week.append({
                                'transporter': tname,
                                'advice_no': fa.advice_no or '',
                                'amount': _money(bal),
                                'due_in': delta,
                            })
                        for k, lim in (('d15', 15), ('d30', 30), ('d45', 45),
                                       ('d60', 60), ('d75', 75), ('d90', 90)):
                            if delta <= lim:
                                upcoming[k] += bal
                                break

        # finalize transporters
        tlist = []
        for s in transporters.values():
            last = s.pop('last_date')
            s['last_advice_days'] = (today - last).days if last else None
            s['amount'] = _money(s['amount'])
            s['paid'] = _money(s['paid'])
            s['outstanding'] = _money(s['outstanding'])
            s['pct'] = _pct(_d(s['amount']), total_freight)
            tlist.append(s)
        tlist.sort(key=lambda x: _d(x['amount']), reverse=True)

        by_type_out = [{
            'type': lbl,
            'amount': _money(by_type[key]['amount']),
            'count': by_type[key]['count'],
            'pct': _pct(by_type[key]['amount'], total_freight),
        } for key, lbl in (('INWARD', 'Inward'), ('LOCAL', 'Local'), ('OUTWARD', 'Outward'))]

        routes_out = sorted(
            [{'state': r['state'], 'trips': r['trips'], 'amount': _money(r['amount']),
              'avg': _money(r['amount'] / r['trips'] if r['trips'] else 0),
              'inward': _money(r['inward']), 'local': _money(r['local']), 'outward': _money(r['outward'])}
             for r in routes.values()],
            key=lambda x: _d(x['amount']), reverse=True)

        rcm_gst = rcm_base * _RCM_RATE
        fwd5_gst = fwd5_base * _FWD_5
        fwd18_gst = fwd18_base * _FWD_18
        # ITC claimable is accumulated per-slip through _claims_itc: RCM GST and
        # 18%-FCM GST earn credit ONLY from a GST-registered GTA. 5%-FCM and an
        # unregistered GTA's GST are a cost (tracked as blocked_itc_gst).
        itc = itc_gst
        tds_company = tds_company_base * _TDS_COMPANY
        tds_individual = tds_individual_base * _TDS_INDIVIDUAL

        on_time = len([d for d in pay_days if d <= 30])
        inactive = [t for t in tlist if t['last_advice_days'] is not None and t['last_advice_days'] > 90]

        return Response({
            'from': frm.isoformat(), 'to': to.isoformat(),
            'total_freight': _money(total_freight),
            'total_paid': _money(total_paid),
            'total_payable': _money(total_freight - total_paid),
            'advice_count': len(advices),
            'transporter_count': len([t for t in tlist if t['id']]),
            'by_type': by_type_out,
            'transporters': tlist,
            'advices': advice_rows,
            'routes': routes_out,
            'payables': {
                'this_week': sorted(this_week, key=lambda x: x['due_in']),
                'ageing': [
                    {'bucket': '1–30 days', 'count': ageing_n['b30'], 'amount': _money(ageing['b30'])},
                    {'bucket': '31–60 days', 'count': ageing_n['b60'], 'amount': _money(ageing['b60'])},
                    {'bucket': '61–90 days', 'count': ageing_n['b90'], 'amount': _money(ageing['b90'])},
                    {'bucket': '90+ days', 'count': ageing_n['b90p'], 'amount': _money(ageing['b90p'])},
                ],
                'upcoming': [{'window': k, 'amount': _money(v)} for k, v in upcoming.items()],
            },
            'rcm': {
                'rcm_base': _money(rcm_base),
                'rcm_gst': _money(rcm_gst),
                'fwd5_base': _money(fwd5_base),
                'fwd5_gst': _money(fwd5_gst),
                'fwd18_base': _money(fwd18_base),
                'fwd18_gst': _money(fwd18_gst),
                'exempt_base': _money(exempt_base),
                'forward_base': _money(fwd5_base + fwd18_base),
                'itc_claimable': _money(itc),
                'itc_blocked': _money(blocked_itc_gst),
            },
            'tds_194c': {
                'company_base': _money(tds_company_base),
                'company_tds': _money(tds_company),
                'individual_base': _money(tds_individual_base),
                'individual_tds': _money(tds_individual),
                'total_base': _money(tds_company_base + tds_individual_base),
                'total_tds': _money(tds_company + tds_individual),
            },
            'payment_eff': {
                'avg_days': round(sum(pay_days) / len(pay_days), 1) if pay_days else None,
                'on_time_pct': _pct(on_time, len(pay_days)) if pay_days else None,
                'slowest_days': max(pay_days) if pay_days else None,
                'sampled': len(pay_days),
            },
            'inactive': inactive,
        })
