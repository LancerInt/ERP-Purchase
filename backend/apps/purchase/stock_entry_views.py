"""Daily stock entry for factory floor staff (phone or PC).

    GET    /api/purchase/stock/entry/?warehouse=&date=
           the warehouses this person may enter for, every item with stock (or
           history) there with its quantity in hand, and today's entries.
    POST   /api/purchase/stock/entry/
           { warehouse, date, movement_type, reference?, note?, lines:[{product, quantity, uom?}] }
           saves several items in one go. Every line is checked first; if any
           line is wrong NOTHING is saved and each bad line says why:
             400  something to fix in the entry (quantity, reason, date)
             409  not enough stock any more (e.g. an offline entry replayed after
                  someone else used the stock) — the phone keeps it for review.
    DELETE /api/purchase/stock/entry/<id>/
           undo your own entry made today, unless that breaks a later day.

Received is never entered here: it comes from Receipts. All arithmetic is the
stock engine's (purchase.stock_engine), so the Stock page shows the same numbers.
"""
from collections import defaultdict
from decimal import Decimal, InvalidOperation

from django.db import transaction
from django.utils import timezone
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

ZERO = Decimal('0')
LABEL = {'USAGE': 'Used', 'RETURN': 'Returned', 'DAMAGE': 'Damage', 'SCRAP': 'Scrap'}


def _fmt(q):
    s = f'{Decimal(q or 0):,.3f}'.rstrip('0').rstrip('.')
    return s or '0'


def _allowed_warehouses(user):
    """Warehouses this user may enter stock for (their assigned scope, else all)."""
    from core.mixins import _user_allowed_warehouse_ids
    from core.models import Warehouse
    qs = Warehouse.objects.filter(is_active=True).select_related('company').order_by('name')
    ids = _user_allowed_warehouse_ids(user)
    if ids is not None:
        qs = qs.filter(id__in=ids)
    return list(qs)


def _entry_json(si, user):
    today = timezone.localdate()
    mine = si.created_by_id == user.id
    return {
        'id': str(si.id), 'date': si.issue_date.isoformat(),
        'time': timezone.localtime(si.created_at).strftime('%H:%M') if si.created_at else '',
        'product_id': str(si.product_id), 'product': si.product.product_name,
        'movement_type': si.movement_type, 'label': LABEL.get(si.movement_type, si.movement_type),
        'quantity': str(si.quantity), 'uom': si.uom, 'reference': si.reference, 'note': si.note,
        'by': (si.created_by.get_full_name() or si.created_by.username) if si.created_by_id else '',
        'can_undo': bool(mine and si.created_at and timezone.localtime(si.created_at).date() == today),
    }


class StockEntryView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        import datetime
        from inventory.models import StockIssue
        from master.models import Product
        from .stock_engine import compute_stock

        whs = _allowed_warehouses(request.user)
        if not whs:
            return Response({'detail': 'No warehouse is assigned to you. Ask the admin.'}, status=403)
        wid = request.query_params.get('warehouse') or ''
        wh = next((w for w in whs if str(w.id) == wid), whs[0])
        try:
            day = datetime.date.fromisoformat((request.query_params.get('date') or '')[:10])
        except ValueError:
            day = timezone.localdate()

        res = compute_stock(warehouse_id=wh.id, as_of=day)
        pids = {pid for (pid, w) in res.buckets if str(w) == str(wh.id)}
        prods = {p.id: p for p in Product.objects.filter(id__in=pids).only('id', 'product_name', 'sku_code', 'uom')}
        items = []
        for (pid, w), b in res.buckets.items():
            p = prods.get(pid)
            if not p or str(w) != str(wh.id):
                continue
            od = b.opening_date or res.cutoff.date_for(pid, w)
            items.append({
                'product_id': str(pid), 'product': p.product_name, 'sku': p.sku_code or '',
                'uom': (res.uom.get(pid) or p.uom or '').upper(), 'on_hand': str(b.on_hand),
                'opening_date': od.isoformat() if od else '',
            })
        items.sort(key=lambda x: x['product'].lower())

        today_qs = (StockIssue.objects.filter(warehouse=wh, issue_date=day)
                    .select_related('product', 'created_by').order_by('-created_at'))
        return Response({
            'warehouses': [{'id': str(w.id), 'name': w.name,
                            'company': w.company.trade_name if w.company_id else ''} for w in whs],
            'warehouse_id': str(wh.id), 'warehouse': wh.name, 'date': day.isoformat(),
            'today': timezone.localdate().isoformat(),
            'items': items,
            'entries': [_entry_json(si, request.user) for si in today_qs[:200]],
        })

    def post(self, request):
        import datetime
        from inventory.models import StockIssue
        from master.models import Product
        from .stock_engine import max_outward, opening_date_for, stock_on

        d = request.data
        whs = {str(w.id): w for w in _allowed_warehouses(request.user)}
        wh = whs.get(str(d.get('warehouse') or ''))
        if not wh:
            return Response({'detail': 'Pick one of your warehouses.'}, status=400)
        mtype = str(d.get('movement_type') or '').upper()
        if mtype not in LABEL:
            return Response({'detail': 'Pick Used, Returned, Damage or Scrap.'}, status=400)
        try:
            day = datetime.date.fromisoformat(str(d.get('date') or '')[:10])
        except ValueError:
            return Response({'detail': 'Pick the date.'}, status=400)
        if day > timezone.localdate():
            return Response({'detail': 'The date cannot be in the future.'}, status=400)
        reference = str(d.get('reference') or '').strip()[:100]
        note = str(d.get('note') or '').strip()[:255]
        if mtype in ('DAMAGE', 'SCRAP') and not note:
            return Response({'detail': 'Give a reason for the damage or scrap.', 'code': 'reason_required'}, status=400)
        lines = d.get('lines') or []
        if not isinstance(lines, list) or not lines:
            return Response({'detail': 'Add at least one item.'}, status=400)

        errors, clean = [], []
        prods = {str(p.id): p for p in Product.objects.filter(id__in=[str(l.get('product') or '') for l in lines
                                                                      if isinstance(l, dict) and l.get('product')])}
        for i, line in enumerate(lines):
            line = line if isinstance(line, dict) else {}
            p = prods.get(str(line.get('product') or ''))
            try:
                q = Decimal(str(line.get('quantity')))
            except (InvalidOperation, TypeError, ValueError):
                q = None
            if not p:
                errors.append({'line': i, 'message': 'Pick the item.'})
            elif q is None or q <= 0:
                errors.append({'line': i, 'product': str(p.id), 'message': 'Enter a quantity above zero.'})
            else:
                clean.append((i, p, q, str(line.get('uom') or '').strip().upper()[:10]))
        if errors:
            return Response({'detail': 'Some lines need fixing. Nothing was saved.', 'errors': errors}, status=400)

        with transaction.atomic():
            # Lock the items so two phones cannot spend the same stock at once.
            list(Product.objects.select_for_update().filter(id__in=[p.id for _, p, _, _ in clean]))
            stock_errors, wanted = [], defaultdict(lambda: ZERO)
            for i, p, q, _u in clean:
                od = opening_date_for(p.id, wh.id)
                if od and day <= od:
                    errors.append({'line': i, 'product': str(p.id),
                                   'message': f'{p.product_name}: the opening stock is as on {od:%d-%m-%Y}. '
                                              'Use a later date.'})
                    continue
                if mtype in StockIssue.OUTWARD_TYPES:
                    wanted[p.id] += q
                    can = max_outward(p.id, wh.id, day)
                    if wanted[p.id] > can:
                        have = stock_on(p.id, wh.id, day)
                        if can < have:
                            msg = (f'{p.product_name}: only {_fmt(max(can, ZERO))} can go out on {day:%d-%m-%Y}; '
                                   'later entries already use the rest.')
                        else:
                            msg = f'{p.product_name}: only {_fmt(have)} in stock, so {_fmt(wanted[p.id])} cannot go out.'
                        stock_errors.append({'line': i, 'product': str(p.id), 'message': msg,
                                             'available': str(max(can, ZERO))})
            if errors:
                return Response({'detail': 'Some lines need fixing. Nothing was saved.', 'errors': errors}, status=400)
            if stock_errors:
                return Response({'detail': 'Not enough stock. Nothing was saved.', 'errors': stock_errors,
                                 'code': 'insufficient_stock'}, status=409)
            made = [StockIssue.objects.create(
                product=p, warehouse=wh, issue_date=day, movement_type=mtype, quantity=q, uom=u or (p.uom or ''),
                reference=reference, note=note, created_by=request.user, updated_by=request.user,
            ) for _i, p, q, u in clean]

        from inventory.stock_alerts import check_low_stock
        for si in made:
            try:
                check_low_stock(si.product_id, wh.id)
            except Exception:   # an alert must never undo a saved entry
                pass
        made = StockIssue.objects.filter(id__in=[m.id for m in made]).select_related('product', 'created_by')
        return Response({'saved': len(made), 'entries': [_entry_json(si, request.user) for si in made]}, status=201)


class StockEntryUndoView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request, pk):
        from inventory.models import StockIssue
        from .stock_engine import max_outward

        si = StockIssue.objects.filter(id=pk).select_related('product').first()
        if not si:
            return Response({'detail': 'This entry is already gone.'}, status=404)
        today = timezone.localdate()
        if si.created_by_id != request.user.id or not si.created_at or timezone.localtime(si.created_at).date() != today:
            return Response({'detail': 'Only your own entries from today can be undone here. Ask the office for older ones.'},
                            status=403)
        if si.movement_type == StockIssue.RETURN:
            # Taking a return back out must not push this or a later day below zero.
            if si.quantity > max_outward(si.product_id, si.warehouse_id, si.issue_date):
                return Response({'detail': 'Undoing this return would make stock go below zero, because later entries '
                                           'already use it. Undo those first.'}, status=409)
        si.delete()
        return Response(status=204)
