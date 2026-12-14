"""Bank Position (standalone) for the Finance workspace Cash & Bank group.

A per-account bank ledger built live from imported bank-statement lines:
    closing = opening_balance + Σ credit (inflow) − Σ debit (outflow)
grouped by the account's type (CC / OD / EXP / Freight). An OD drawn balance
is negative. No Tally.

    GET /api/finance/bank-position/          — one row per bank account
    GET /api/finance/bank-account-ledger/    — statement lines for one account
"""
from decimal import Decimal, InvalidOperation

from django.db.models import Sum, Q
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated


def _dec(v):
    try:
        return Decimal(str(v if v is not None else 0))
    except (InvalidOperation, ValueError, TypeError):
        return Decimal('0')


def _date(v):
    return str(v)[:10] if v else ''


# Display order for the account-type groups in the workspace.
_TYPE_ORDER = {'CC': 0, 'OD': 1, 'EXP': 2, 'FREIGHT': 3, 'CA': 4, 'OTHER': 5}


def _company_filter(request):
    """The optional ?company=<company_code> filter the workspace sends."""
    return (request.query_params.get('company')
            or request.query_params.get('company_code') or '').strip()


class BankPositionView(APIView):
    """GET /api/finance/bank-position/ — opening/inflow/outflow/closing per account.

    Inflow = Σ statement credits, outflow = Σ statement debits, within the
    optional [date_from, date_to] window. Closing always includes the account's
    full opening balance (the window scopes the movement, not the opening).
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from bank.models import BankAccount, BankStatementLine

        company = _company_filter(request)
        date_from = request.query_params.get('date_from') or None
        date_to = request.query_params.get('date_to') or None

        accounts = BankAccount.objects.all().select_related('company')
        if company:
            accounts = accounts.filter(company__company_code=company)

        line_filter = Q()
        if date_from:
            line_filter &= Q(statement_uploads__lines__txn_date__gte=date_from)
        if date_to:
            line_filter &= Q(statement_uploads__lines__txn_date__lte=date_to)

        accounts = accounts.annotate(
            total_inflow=Sum('statement_uploads__lines__credit', filter=line_filter, default=Decimal('0')),
            total_outflow=Sum('statement_uploads__lines__debit', filter=line_filter, default=Decimal('0')),
        )

        rows = []
        tot_open = tot_in = tot_out = tot_close = Decimal('0')
        for acc in accounts:
            inflow = _dec(acc.total_inflow)
            outflow = _dec(acc.total_outflow)
            opening = _dec(acc.opening_balance)
            closing = opening + inflow - outflow

            tot_open += opening
            tot_in += inflow
            tot_out += outflow
            tot_close += closing

            rows.append({
                'id': acc.id,
                'account_type': acc.account_type or 'OTHER',
                'account_type_label': acc.get_account_type_display() if acc.account_type else 'Other',
                'nickname': acc.nickname or acc.code or '',
                'bank_name': acc.bank_name or '',
                'account_number': acc.account_number or '',
                'company_code': getattr(acc.company, 'company_code', '') or '',
                'company_name': getattr(acc.company, 'trade_name', '') or getattr(acc.company, 'legal_name', '') or '',
                'opening': str(opening),
                'inflow': str(inflow),
                'outflow': str(outflow),
                'closing': str(closing),
            })

        rows.sort(key=lambda r: (r['company_name'], _TYPE_ORDER.get(r['account_type'], 9), r['nickname']))
        return Response({
            'results': rows,
            'totals': {
                'opening': str(tot_open),
                'inflow': str(tot_in),
                'outflow': str(tot_out),
                'closing': str(tot_close),
                'count': len(rows),
            },
        })


class BankAccountLedgerView(APIView):
    """GET /api/finance/bank-account-ledger/?account=<id> — the drill.

    One running statement for a single account: every statement line with a
    running balance seeded from the account's opening balance.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from bank.models import BankAccount, BankStatementLine

        acc_id = request.query_params.get('account') or request.query_params.get('account_id')
        if not acc_id:
            return Response({'results': [], 'totals': {}})
        try:
            acc = BankAccount.objects.select_related('company').get(pk=acc_id)
        except BankAccount.DoesNotExist:
            return Response({'results': [], 'totals': {}})

        date_from = request.query_params.get('date_from') or None
        date_to = request.query_params.get('date_to') or None

        lines = (BankStatementLine.objects
                 .filter(upload__bank_account=acc)
                 .only('txn_date', 'narration', 'reference_no', 'debit', 'credit', 'matched_vendor_payment_id')
                 .order_by('txn_date', 'upload_id', 'line_no'))

        running = _dec(acc.opening_balance)
        all_rows = []
        for ln in lines.iterator():
            credit = _dec(ln.credit)
            debit = _dec(ln.debit)
            running += credit - debit
            all_rows.append({
                'date': _date(ln.txn_date),
                'narration': (ln.narration or '').strip(),
                'reference': ln.reference_no or '',
                'debit': str(debit),
                'credit': str(credit),
                'balance': str(running),
                'recorded': bool(ln.matched_vendor_payment_id),
            })

        visible = all_rows
        if date_from:
            visible = [r for r in visible if r['date'] >= date_from]
        if date_to:
            visible = [r for r in visible if r['date'] <= date_to]

        for i, r in enumerate(visible, start=1):
            r['sno'] = i

        tot_d = sum((_dec(r['debit']) for r in visible), Decimal('0'))
        tot_c = sum((_dec(r['credit']) for r in visible), Decimal('0'))
        return Response({
            'account': {
                'id': acc.id,
                'nickname': acc.nickname or acc.code or '',
                'account_type': acc.account_type or 'OTHER',
                'bank_name': acc.bank_name or '',
                'opening': str(_dec(acc.opening_balance)),
            },
            'results': visible,
            'totals': {
                'total_debit': str(tot_d),
                'total_credit': str(tot_c),
                'closing_balance': str(running),
                'count': len(visible),
            },
        })
