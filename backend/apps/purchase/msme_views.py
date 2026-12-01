"""MSME compliance — §43B(h) / MSMED Act §15 45-day payment rule.

GET /api/purchase/msme-compliance/  → per-MSME-supplier outstanding, bucketed by
the 45-day (or 15-day, no written agreement) payment deadline:

  * MICRO / SMALL vendors get the §15 protection; MEDIUM does not.
  * limit = 45 days WITH a written agreement, else 15 days.
  * an unpaid bill older than its limit is OVERDUE → §43B(h) disallowed as
    expense until paid.

Reporting-only; reads VendorBill. Company-scoped via the vendor's company.
"""
from datetime import date
from decimal import Decimal

from django.db.models import F
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated


def _d(v):
    try:
        return Decimal(str(v if v is not None else 0))
    except Exception:
        return Decimal('0')


def _limit_days(vendor):
    """§15 payment limit for an MSME vendor: 45 days with a written agreement,
    else 15. (MEDIUM has no protection — handled by the caller.)"""
    return 45 if getattr(vendor, 'has_written_agreement', False) else 15


class MsmeComplianceView(APIView):
    """Per-MSME-supplier outstanding + 45-day compliance status."""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        from purchase.models import VendorBill

        company = request.query_params.get('company')
        today = date.today()

        qs = VendorBill.objects.select_related('vendor').filter(
            vendor__is_msme=True,
        ).exclude(status__in=['CANCELLED'])
        if company:
            qs = qs.filter(vendor__company_id=company)
        # Only MICRO / SMALL get §15 protection; MEDIUM is excluded from the rule.
        qs = qs.filter(vendor__msme_category__in=['MICRO', 'SMALL'])

        suppliers = {}
        total_overdue = Decimal('0')
        total_due_soon = Decimal('0')
        total_within = Decimal('0')

        for b in qs:
            outstanding = _d(b.total_amount) - _d(b.amount_paid)
            if outstanding <= 0:
                continue
            v = b.vendor
            bill_date = getattr(b, 'bill_date', None)
            limit = _limit_days(v)
            age = (today - bill_date).days if bill_date else 0
            days_left = limit - age  # negative => overdue

            if days_left < 0:
                bucket = 'OVERDUE'
                total_overdue += outstanding
            elif days_left <= 10:
                bucket = 'DUE_SOON'
                total_due_soon += outstanding
            else:
                bucket = 'WITHIN'
                total_within += outstanding

            key = v.id
            s = suppliers.get(key)
            if s is None:
                s = {
                    'supplier_id': str(v.id),
                    'supplier_name': v.vendor_name,
                    'supplier_type': 'Vendor',
                    'msme_category': (v.msme_category or '').title(),
                    'udyam_no': getattr(v, 'msme_udyam_no', '') or '',
                    'limit_days': limit,
                    'outstanding': Decimal('0'),
                    'oldest_days_left': days_left,
                    'bucket': bucket,
                    'bill_count': 0,
                }
                suppliers[key] = s
            s['outstanding'] += outstanding
            s['bill_count'] += 1
            # keep the WORST (smallest days_left) as the supplier's status
            if days_left < s['oldest_days_left']:
                s['oldest_days_left'] = days_left
                s['bucket'] = bucket

        rows = sorted(suppliers.values(), key=lambda x: x['oldest_days_left'])
        for r in rows:
            r['outstanding'] = str(r['outstanding'].quantize(Decimal('0.01')))

        return Response({
            'suppliers': rows,
            'supplier_count': len(rows),
            'totals': {
                'overdue': str(total_overdue.quantize(Decimal('0.01'))),
                'due_soon': str(total_due_soon.quantize(Decimal('0.01'))),
                'within': str(total_within.quantize(Decimal('0.01'))),
                'outstanding': str((total_overdue + total_due_soon + total_within).quantize(Decimal('0.01'))),
            },
        })
