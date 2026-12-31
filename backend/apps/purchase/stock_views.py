"""Purchase-driven Stock view (standalone).

On-hand per product x warehouse comes from purchase.stock_engine: the latest
opening, plus receipts (line items + packing materials), receipt-less bills,
returns, minus usage and damage/scrap, plus transfers, counting only movements
dated AFTER the opening date. Movements are entered by hand on the Stock page
(this standalone has no production/dispatch feed); an issue larger than the
stock available is refused. 'Used' = total used, and an item is 'Unused' when
nothing has ever been used. Optional warehouse / company / godown / as-of filters.
"""
from decimal import Decimal

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.views import APIView
from rest_framework.response import Response
from rest_framework.permissions import IsAuthenticated


# ── UOM ↔ category rules ────────────────────────────────────────────────────
# RM (raw material) is measured by WEIGHT / VOLUME; PM (packing material) is
# counted in PIECES. A weight unit on a packing item (e.g. "MT" for Bag/Liner)
# is almost always a data-entry mistake, so the issue form validates against
# these sets and the API rejects a mismatch with a helpful message.
RM_UOMS = {'MT', 'KG', 'QTL', 'QUINTAL', 'G', 'GM', 'GRAM', 'TON', 'TONNE',
           'L', 'LTR', 'LITRE', 'LITER', 'ML', 'KL'}
PM_UOMS = {'PCS', 'PC', 'NOS', 'NO', 'UNIT', 'UNITS', 'ROLL', 'ROLLS', 'BAG',
           'BAGS', 'BOX', 'BOXES', 'BUNDLE', 'SET', 'SETS', 'PKT', 'PACKET',
           'SHEET', 'SHEETS', 'PAIR', 'DOZEN', 'REAM'}


def uom_fits_category(uom, category):
    """True if `uom` is sensible for the product's `category` (RM / PM).

    Returns True when there is no opinion (unknown category, blank uom, or a
    unit in neither list) so we never block a legitimate custom unit — we only
    flag a clear cross-type mistake (a weight unit on PM, or a count unit on RM).
    """
    u = (uom or '').strip().upper()
    cat = (category or '').strip().upper()
    if not u or cat not in ('RM', 'PM'):
        return True
    if cat == 'RM':
        # Wrong only if it's a KNOWN packing (count) unit.
        return u not in PM_UOMS
    # PM: wrong only if it's a KNOWN weight/volume unit.
    return u not in RM_UOMS


def allowed_uoms_for(category):
    """The suggested UOMs for a category, for the error message."""
    cat = (category or '').strip().upper()
    if cat == 'RM':
        return ['MT', 'KG', 'QTL', 'G', 'L', 'ML']
    if cat == 'PM':
        return ['PCS', 'NOS', 'ROLL', 'BAG', 'BOX', 'SET']
    return []


def _fmt_qty(q):
    """1,234.5 style for messages (Indian grouping not needed in plain text)."""
    q = Decimal(q or 0)
    s = f'{q:,.3f}'.rstrip('0').rstrip('.')
    return s or '0'


def product_category(product_id):
    """RM / PM / '' for a product, from the dominant purchase category of the
    (non-cancelled) bills it appears on — same rule the Stock list uses."""
    from collections import Counter
    from .models import VendorBillLine
    c = Counter()
    for bl in (VendorBillLine.objects.filter(product_id=product_id)
               .exclude(bill__status='CANCELLED')
               .values_list('bill__purchase_category', flat=True)):
        c[bl or ''] += 1
    if not c:
        return ''
    top = c.most_common(1)[0][0]
    return {'RM': 'RM', 'PACKING': 'PM', 'MAIZE': 'RM', 'BOUGHT_NOTE': 'RM'}.get(top, top or '')


class StockView(APIView):
    """GET /api/purchase/stock/?warehouse=&search="""
    permission_classes = [IsAuthenticated]

    def get(self, request):
        import datetime
        from .stock_engine import compute_stock

        warehouse_id = (request.query_params.get('warehouse') or '').strip() or None
        company_id = (request.query_params.get('company') or '').strip() or None
        category = (request.query_params.get('category') or '').strip().upper() or None
        search = (request.query_params.get('search') or '').strip()
        godown_id = (request.query_params.get('godown') or '').strip() or None
        # As-of date: stock at the END of this day. Blank = today (current stock).
        as_of_raw = (request.query_params.get('as_of') or '').strip()
        as_of = None
        if as_of_raw:
            try:
                as_of = datetime.date.fromisoformat(as_of_raw[:10])
            except ValueError:
                as_of = None

        # All the arithmetic lives in the stock engine (opening cut-off, packing
        # materials, returns / damage / scrap, transfers). This view only shapes
        # rows: one per product x warehouse x godown that received goods.
        res = compute_stock(company_id=company_id, warehouse_id=warehouse_id, godown_id=godown_id,
                            search=search, as_of=as_of)
        buckets = res.buckets
        uom_map = res.uom
        rows = res.receipt_rows   # largest received first

        # Category (RM / PM) per product: take the dominant purchase category of
        # the bills that product appears on. RM -> RM, PACKING -> PM.
        # Scoped to product IDs in the current result set for performance.
        from collections import Counter
        from .models import VendorBillLine
        all_product_ids = {pw[0] for pw in buckets}
        cat_map = {}
        if all_product_ids:
            for bl in (VendorBillLine.objects.filter(product_id__in=all_product_ids)
                       .exclude(bill__status='CANCELLED')
                       .values('product_id', 'bill__purchase_category')):
                cat_map.setdefault(bl['product_id'], Counter())[bl['bill__purchase_category'] or ''] += 1

        def _cat(pid):
            c = cat_map.get(pid)
            if not c:
                return ''
            top = c.most_common(1)[0][0]
            return {'RM': 'RM', 'PACKING': 'PM', 'MAIZE': 'RM',
                    'BOUGHT_NOTE': 'RM'}.get(top, top or '')

        # Name maps for the warehouse / godown / product ids that appear.
        wh_ids = {k[1] for k in buckets if k[1]}
        gd_ids = {r['gd'] for r in rows if r['gd']}
        wh_name, gd_name = {}, {}
        if wh_ids:
            from core.models import Warehouse
            wh_name = {w.id: w.name for w in Warehouse.objects.filter(id__in=wh_ids)}
        if gd_ids:
            from core.models import Godown
            gd_name = {g.id: g.godown_name for g in Godown.objects.filter(id__in=gd_ids)}
        from master.models import Product
        prod = {p.id: p for p in Product.objects.filter(id__in=all_product_ids).only('id', 'product_name', 'sku_code')}

        def _row(pid, wh, gd, b, received, first, receipts):
            """One output row. Warehouse-level figures (opening, bill-in, used,
            returned, damage, transfers) sit on the FIRST row of that product x
            warehouse only, never split across godowns."""
            p = prod.get(pid)
            opening = b.opening if first else Decimal('0')
            bill_in = b.bill_in if first else Decimal('0')
            used = b.used if first else Decimal('0')
            returned = b.returned if first else Decimal('0')
            damaged = b.damaged if first else Decimal('0')
            ledger_net = b.ledger_net if first else Decimal('0')
            qty = opening + received + bill_in + returned - used - damaged + ledger_net
            return {
                'product_id': str(pid),
                'product': (p.product_name if p else '') or '—',
                'sku': (p.sku_code if p else '') or '',
                'category': _cat(pid),
                'uom': uom_map.get(pid, '') or '',
                'warehouse_id': str(wh) if wh else '',
                'warehouse': wh_name.get(wh, '') if wh else '',
                'godown_id': str(gd) if gd else '',
                'godown': gd_name.get(gd, '') if gd else '',
                'opening': str(opening),
                'opening_date': b.opening_date.isoformat() if (first and b.opening_date) else '',
                'received': str(received + bill_in),
                'returned': str(returned),
                'used': str(used),
                'damaged': str(damaged),
                'is_used': used > 0,
                'on_hand': str(qty),
                'receipts': receipts,
            }

        out = []
        total_qty = Decimal('0')
        placed = set()   # (pid, wh) whose warehouse-level figures are already on a row
        for r in rows:
            pid, wh = r['pid'], r['wh']
            if category and _cat(pid) != category:
                continue
            first = (pid, wh) not in placed
            placed.add((pid, wh))
            row = _row(pid, wh, r['gd'], buckets[(pid, wh)], r['qty'], first, r['receipts'])
            total_qty += Decimal(row['on_hand'])
            out.append(row)

        # Product x warehouse with opening / bill-in / movements but no receipt
        # in the window → one godown-less row, so opening-only, scan-only and
        # usage-only locations still show. Nothing at all → no row.
        for (pid, wh), b in buckets.items():
            if (pid, wh) in placed or pid not in prod:
                continue
            if category and _cat(pid) != category:
                continue
            if godown_id:   # these carry no godown, so a godown filter excludes them
                continue
            if not (b.opening_date or b.bill_in or b.used or b.returned or b.damaged or b.ledger_net):
                continue
            row = _row(pid, wh, None, b, Decimal('0'), True, 0)
            total_qty += Decimal(row['on_hand'])
            out.append(row)

        # Reorder levels per product for low-stock highlighting.
        from master.models import Product as _Product
        all_pids = {r['product_id'] for r in out}
        reorder_map = {}
        if all_pids:
            for p in _Product.objects.filter(id__in=all_pids, reorder_level__isnull=False):
                reorder_map[str(p.id)] = p.reorder_level
        for r in out:
            rl = reorder_map.get(r['product_id'])
            r['reorder_level'] = str(rl) if rl else ''
            if rl and Decimal(r['on_hand']) <= 0:
                r['stock_status'] = 'negative'
            elif rl and Decimal(r['on_hand']) < rl:
                r['stock_status'] = 'low'
            else:
                r['stock_status'] = 'ok'

        out.sort(key=lambda x: Decimal(x['on_hand']), reverse=True)
        return Response({
            'items': out,
            'item_count': len(out),
            'total_qty': str(total_qty),
            'as_of': as_of.isoformat() if as_of else None,
        })

    def post(self, request):
        """Set opening stock OR record a stock issue (used / consumed), by action.

        action='issue':  record a quantity USED out of stock.
            Body: { action:'issue', product, quantity, issue_date (YYYY-MM-DD),
                    warehouse?, uom?, note? }
        action omitted / 'opening':  set/update opening stock (upsert per date).
            Body: { product, quantity, as_of_date (YYYY-MM-DD), warehouse?, uom? }
        Both recompute the Stock figures dynamically.
        """
        import datetime
        from inventory.models import OpeningStock, StockIssue
        action = (request.data.get('action') or 'opening').strip().lower()
        product_id = request.data.get('product')
        qty = request.data.get('quantity')

        if action == 'reorder':
            if not product_id:
                return Response({'detail': 'product is required.'}, status=400)
            from master.models import Product
            try:
                p = Product.objects.get(id=product_id)
            except Product.DoesNotExist:
                return Response({'detail': 'product not found.'}, status=404)
            if qty is not None and str(qty).strip():
                try:
                    p.reorder_level = Decimal(str(qty))
                except Exception:
                    return Response({'detail': 'invalid quantity.'}, status=400)
            else:
                p.reorder_level = None
            p.save(update_fields=['reorder_level'])
            return Response({
                'id': str(p.id), 'product': p.product_name,
                'reorder_level': str(p.reorder_level) if p.reorder_level else '',
            })

        if action == 'issue':
            issue_date = request.data.get('issue_date') or request.data.get('as_of_date')
            if not product_id or qty is None or not issue_date:
                return Response({'detail': 'product, quantity and issue_date are required.'}, status=400)
            try:
                d = datetime.date.fromisoformat(str(issue_date)[:10])
                qty_d = Decimal(str(qty))
            except (ValueError, Exception):
                return Response({'detail': 'invalid quantity or date.'}, status=400)
            if qty_d <= 0:
                return Response({'detail': 'quantity must be greater than 0.'}, status=400)
            # UOM sanity: a packing (PM) item should not be issued in a weight
            # unit, nor a raw-material (RM) item in a count unit. Reject a clear
            # cross-type mistake with a helpful message, unless the caller
            # explicitly overrides via force_uom=true.
            # Store UOM uppercased so it reads consistently with receipt units
            # (MT / KG), never a stray lowercase 'kg'.
            uom = (request.data.get('uom') or '').strip().upper()
            force = str(request.data.get('force_uom', '')).lower() in ('1', 'true', 'yes')
            cat = product_category(product_id)
            if uom and not force and not uom_fits_category(uom, cat):
                allowed = allowed_uoms_for(cat)
                kind = 'packing' if cat == 'PM' else 'raw-material'
                return Response({
                    'detail': f"'{uom.upper()}' doesn't look right for a {kind} ({cat}) item. "
                              f"Try one of: {', '.join(allowed)}.",
                    'code': 'uom_mismatch',
                    'category': cat,
                    'allowed_uoms': allowed,
                }, status=400)
            wh_id = request.data.get('warehouse') or None
            mtype = (request.data.get('movement_type') or StockIssue.USAGE).strip().upper()
            if mtype not in dict(StockIssue.MOVEMENT_TYPE_CHOICES):
                return Response({'detail': 'movement_type must be USAGE, RETURN, DAMAGE or SCRAP.'}, status=400)
            note = (request.data.get('note') or '').strip()
            reference = (request.data.get('reference') or '').strip()
            if mtype in (StockIssue.DAMAGE, StockIssue.SCRAP) and not note:
                return Response({'detail': 'Give a reason for the damage or scrap.', 'code': 'reason_required'},
                                status=400)
            if d > timezone.localdate():
                return Response({'detail': 'The date cannot be in the future.'}, status=400)
            from .stock_engine import max_outward, opening_date_for
            od = opening_date_for(product_id, wh_id)
            if od and d <= od:
                return Response({
                    'detail': f"The opening stock is as on {od:%d-%m-%Y}. Enter movements dated after that day.",
                    'code': 'before_opening',
                }, status=400)
            # Never let stock go below zero: not on the day, and not on any
            # later day (a back-dated issue must not break later entries).
            with transaction.atomic():
                if mtype in StockIssue.OUTWARD_TYPES:
                    can_go = max_outward(product_id, wh_id, d)
                    if qty_d > can_go:
                        from .stock_engine import stock_on
                        that_day = stock_on(product_id, wh_id, d)
                        if can_go < that_day:
                            msg = (f"Only {_fmt_qty(max(can_go, Decimal('0')))} can go out on {d:%d-%m-%Y}: "
                                   f"later entries already use the rest (stock that day {_fmt_qty(that_day)}).")
                        else:
                            msg = (f"Only {_fmt_qty(that_day)} in stock on {d:%d-%m-%Y}, so "
                                   f"{_fmt_qty(qty_d)} cannot go out. Check the quantity, or enter the receipt first.")
                        return Response({'detail': msg, 'code': 'insufficient_stock',
                                         'available': str(max(can_go, Decimal('0')))}, status=400)
                row = StockIssue.objects.create(
                    product_id=product_id, issue_date=d, quantity=qty_d,
                    warehouse_id=wh_id, movement_type=mtype, reference=reference[:100],
                    uom=uom, note=note[:255],
                )
            from inventory.stock_alerts import check_low_stock
            check_low_stock(product_id, wh_id)
            return Response({'id': str(row.id), 'product': str(row.product_id),
                             'issue_date': row.issue_date.isoformat(),
                             'movement_type': row.movement_type,
                             'quantity': str(row.quantity)}, status=201)

        # Default: set / update opening stock.
        as_of = request.data.get('as_of_date')
        if not product_id or qty is None or not as_of:
            return Response({'detail': 'product, quantity and as_of_date are required.'}, status=400)
        try:
            as_of_d = datetime.date.fromisoformat(str(as_of)[:10])
            qty_d = Decimal(str(qty))
        except (ValueError, Exception):
            return Response({'detail': 'invalid quantity or date.'}, status=400)
        # Same UOM rule as issues: uppercase, and reject a clear PM↔weight /
        # RM↔count mismatch unless force_uom=true.
        uom = (request.data.get('uom') or '').strip().upper()
        force = str(request.data.get('force_uom', '')).lower() in ('1', 'true', 'yes')
        cat = product_category(product_id)
        if uom and not force and not uom_fits_category(uom, cat):
            allowed = allowed_uoms_for(cat)
            kind = 'packing' if cat == 'PM' else 'raw-material'
            return Response({
                'detail': f"'{uom}' doesn't look right for a {kind} ({cat}) item. "
                          f"Try one of: {', '.join(allowed)}.",
                'code': 'uom_mismatch', 'category': cat, 'allowed_uoms': allowed,
            }, status=400)
        row, _ = OpeningStock.objects.update_or_create(
            product_id=product_id, as_of_date=as_of_d,
            warehouse_id=request.data.get('warehouse') or None,
            defaults={'quantity': qty_d, 'uom': uom},
        )
        return Response({'id': str(row.id), 'product': str(row.product_id),
                         'as_of_date': row.as_of_date.isoformat(),
                         'quantity': str(row.quantity)}, status=201)


class StockProductView(APIView):
    """GET /api/purchase/stock/<product_id>/ — the movement history that builds
    one product's on-hand: opening balance(s) + each receipt (date, GRN no,
    vendor, qty). Optional company / as_of filters, same as the list."""
    permission_classes = [IsAuthenticated]

    def get(self, request, product_id):
        import datetime
        from .models import ReceiptLine
        from master.models import Product
        from inventory.models import OpeningStock, StockIssue, InventoryLedger

        company_id = (request.query_params.get('company') or '').strip() or None
        as_of_raw = (request.query_params.get('as_of') or '').strip()
        as_of = None
        if as_of_raw:
            try:
                as_of = datetime.date.fromisoformat(as_of_raw[:10])
            except ValueError:
                as_of = None

        product = Product.objects.filter(id=product_id).first()
        if not product:
            return Response({'detail': 'product not found.'}, status=404)

        # Same rules as the Stock page: the latest opening per warehouse is the
        # base, and only movements dated after it are listed / counted.
        from .stock_engine import compute_stock
        stock = compute_stock(company_id=company_id, product_ids=[product.id], as_of=as_of)
        cut = stock.cutoff
        from core.models import Warehouse
        wh_names = {w.id: w.name for w in Warehouse.objects.filter(id__in=[k[1] for k in stock.buckets if k[1]])}
        by_warehouse = sorted((
            {'warehouse_id': str(wh) if wh else '', 'warehouse': wh_names.get(wh, '') if wh else '',
             'on_hand': str(b.on_hand),
             'opening_date': b.opening_date.isoformat() if b.opening_date else (
                 cut.date_for(product.id, wh).isoformat() if cut.date_for(product.id, wh) else '')}
            for (_pid, wh), b in stock.buckets.items()), key=lambda x: x['warehouse'])

        def counts(wh_id, day):
            if isinstance(day, datetime.datetime):
                day = day.date()
            return cut.counts(product.id, wh_id, day)

        moves = []
        # Opening balances: the latest per warehouse only (older ones are
        # replaced by it, never added). A manually entered opening with NO
        # warehouse is company-agnostic, so a company filter keeps it.
        opq = OpeningStock.objects.filter(product_id=product_id).select_related('warehouse')
        if company_id:
            opq = opq.filter(Q(warehouse__company_id=company_id) | Q(warehouse__isnull=True))
        if as_of:
            opq = opq.filter(as_of_date__lte=as_of)
        for op in opq.order_by('as_of_date'):
            if cut.own.get((product.id, op.warehouse_id)) != op.as_of_date:
                continue
            moves.append({
                'date': op.as_of_date.isoformat() if op.as_of_date else None,
                'type': 'Opening Stock',
                'reference': f'Opening stock as on {op.as_of_date.isoformat()}' if op.as_of_date else 'Opening stock',
                'vendor': '',
                'qty_in': str(op.quantity or 0),
                'qty_out': '0',
                'uom': op.uom or '',
                'warehouse': op.warehouse.name if op.warehouse else '',
                'godown': '',
            })

        # Receipt lines for this product.
        rlq = (ReceiptLine.objects.filter(product_id=product_id, is_active=True)
               .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED')
               .select_related('receipt', 'receipt__vendor', 'receipt__warehouse', 'godown_location'))
        if company_id:
            rlq = rlq.filter(receipt__warehouse__company_id=company_id)
        if as_of:
            rlq = rlq.filter(receipt__receipt_date__date__lte=as_of)
        for rl in rlq.order_by('receipt__receipt_date'):
            rc = rl.receipt
            if not counts(rc.warehouse_id, timezone.localtime(rc.receipt_date).date() if rc.receipt_date else None):
                continue
            moves.append({
                'date': timezone.localtime(rc.receipt_date).date().isoformat() if rc and rc.receipt_date else None,
                'type': 'Receipt',
                'reference': rc.receipt_advice_no if rc else '',
                'vendor': (rc.vendor.vendor_name if (rc and rc.vendor_id) else ''),
                'qty_in': str(rl.quantity_received or 0),
                'qty_out': '0',
                'uom': rl.uom or '',
                'warehouse': (rc.warehouse.name if (rc and rc.warehouse_id) else ''),
                'godown': (rl.godown_location.godown_name if rl.godown_location_id else ''),
            })

        # Packing materials received on receipts (containers, caps, labels ...).
        from .models import PackingMaterialLine
        pmq = (PackingMaterialLine.objects.filter(packaging_sku_id=product_id, is_active=True)
               .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED')
               .select_related('receipt', 'receipt__vendor', 'receipt__warehouse', 'godown_location'))
        if company_id:
            pmq = pmq.filter(receipt__warehouse__company_id=company_id)
        if as_of:
            pmq = pmq.filter(receipt__receipt_date__date__lte=as_of)
        for pm in pmq.order_by('receipt__receipt_date'):
            rc = pm.receipt
            day = timezone.localtime(rc.receipt_date).date() if rc.receipt_date else None
            if not counts(rc.warehouse_id, day):
                continue
            qty = pm.net_quantity if pm.net_quantity is not None else pm.quantity
            moves.append({
                'date': day.isoformat() if day else None,
                'type': 'Receipt',
                'reference': rc.receipt_advice_no,
                'vendor': (rc.vendor.vendor_name if rc.vendor_id else ''),
                'qty_in': str(qty or 0),
                'qty_out': '0',
                'uom': pm.uom or '',
                'warehouse': (rc.warehouse.name if rc.warehouse_id else ''),
                'godown': (pm.godown_location.godown_name if pm.godown_location_id else ''),
            })

        # Bill lines from receipt-LESS bills (scan / manual) — these bring goods
        # in just like a receipt. Receipt-linked bills are skipped here because
        # the receipt above already counted them (no double count).
        from .models import VendorBillLine as _VBL
        blq = (_VBL.objects.filter(product_id=product_id, is_active=True,
                                   bill__receipt_advice__isnull=True, bill__is_active=True)
               .exclude(bill__status='CANCELLED')
               .select_related('bill', 'bill__vendor', 'bill__warehouse'))
        if company_id:
            blq = blq.filter(bill__warehouse__company_id=company_id)
        if as_of:
            blq = blq.filter(bill__bill_date__lte=as_of)
        for bl in blq.order_by('bill__bill_date'):
            b = bl.bill
            if not counts(b.warehouse_id, b.bill_date):
                continue
            moves.append({
                'date': b.bill_date.isoformat() if b and b.bill_date else None,
                'type': 'Bill',
                'reference': (b.vendor_invoice_no or b.bill_no or '') if b else '',
                'vendor': (b.vendor.vendor_name if (b and b.vendor_id) else ''),
                'qty_in': str(bl.quantity or 0),
                'qty_out': '0',
                'uom': bl.uom or '',
                'warehouse': (b.warehouse.name if (b and b.warehouse_id) else ''),
                'godown': '',
            })

        # Stock issues (used / consumed) — these go OUT. A manually entered issue
        # with NO warehouse is company-agnostic, so a company filter keeps it.
        isq = StockIssue.objects.filter(product_id=product_id).select_related('warehouse')
        if company_id:
            isq = isq.filter(Q(warehouse__company_id=company_id) | Q(warehouse__isnull=True))
        if as_of:
            isq = isq.filter(issue_date__lte=as_of)
        total_used = Decimal('0')
        type_label = {StockIssue.USAGE: 'Issued', StockIssue.RETURN: 'Returned',
                      StockIssue.DAMAGE: 'Damage', StockIssue.SCRAP: 'Scrap'}
        for si in isq.order_by('issue_date'):
            if not counts(si.warehouse_id, si.issue_date):
                continue
            inward = si.movement_type == StockIssue.RETURN
            if si.movement_type in (StockIssue.USAGE, ''):
                total_used += si.quantity or Decimal('0')
            ref = ' · '.join(x for x in (si.reference, si.note) if x)
            moves.append({
                'date': si.issue_date.isoformat() if si.issue_date else None,
                'type': type_label.get(si.movement_type, 'Issued'),
                'reference': ref or ('Returned to store' if inward else 'Stock used'),
                'vendor': '',
                'qty_in': str(si.quantity or 0) if inward else '0',
                'qty_out': '0' if inward else str(si.quantity or 0),
                'uom': si.uom or '',
                'warehouse': si.warehouse.name if si.warehouse else '',
                'godown': '',
            })

        # InventoryLedger movements (transfers / shifting).
        ldq = InventoryLedger.objects.filter(
            product_id=product_id, is_active=True,
        ).select_related('warehouse', 'godown')
        if company_id:
            from django.db.models import Q as _Q
            ldq = ldq.filter(_Q(warehouse__company_id=company_id) | _Q(warehouse__isnull=True))
        if as_of:
            ldq = ldq.filter(transaction_date__lte=as_of)
        type_labels = {
            'TRANSFER_OUT': 'Transfer Out',
            'TRANSFER_IN': 'Transfer In',
            'SHIFTING_OUT': 'Shifting Out',
            'SHIFTING_IN': 'Shifting In',
        }
        for le in ldq.order_by('transaction_date'):
            if not counts(le.warehouse_id, le.transaction_date):
                continue
            moves.append({
                'date': le.transaction_date.isoformat() if le.transaction_date else None,
                'type': type_labels.get(le.transaction_type, le.transaction_type or 'Ledger'),
                'reference': le.reference_no or '',
                'vendor': '',
                'qty_in': str(le.quantity_in or 0),
                'qty_out': str(le.quantity_out or 0),
                'uom': le.uom or '',
                'warehouse': le.warehouse.name if le.warehouse else '',
                'godown': le.godown.godown_name if le.godown else '',
            })

        moves.sort(key=lambda m: (m['date'] or '9999'))
        # Running balance = cumulative in − out.
        running = Decimal('0')
        for m in moves:
            running += Decimal(str(m['qty_in'] or 0)) - Decimal(str(m['qty_out'] or 0))
            m['balance'] = str(running)

        return Response({
            'product_id': str(product.id),
            'product': product.product_name,
            'sku': product.sku_code or '',
            'on_hand': str(running),
            'used': str(total_used),
            'is_used': total_used > 0,
            'by_warehouse': by_warehouse,
            'uom': (stock.uom.get(product.id) or product.uom or '').upper(),
            'moves': moves,
        })
