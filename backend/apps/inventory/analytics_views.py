"""Inventory Analytics — single endpoint returning KPIs, charts, and tables.

GET /api/inventory/analytics/?company=&warehouse=&category=
"""
import datetime
from collections import Counter
from decimal import Decimal

from django.db.models import Sum, Count, Max, Q
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from purchase.stock_views import product_category


def _cat_map(product_ids):
    """RM / PM / '' for a set of product IDs, batch-computed."""
    if not product_ids:
        return {}
    from purchase.models import VendorBillLine
    counters = {}
    for bl in (VendorBillLine.objects
               .filter(product_id__in=product_ids)
               .exclude(bill__status='CANCELLED')
               .values('product_id', 'bill__purchase_category')):
        counters.setdefault(bl['product_id'], Counter())[bl['bill__purchase_category'] or ''] += 1
    mapping = {'RM': 'RM', 'PACKING': 'PM', 'MAIZE': 'RM', 'BOUGHT_NOTE': 'RM'}
    result = {}
    for pid, ctr in counters.items():
        top = ctr.most_common(1)[0][0]
        result[pid] = mapping.get(top, top or '')
    return result


def _dominant_uom(product_ids):
    """Most-used UOM per product from receipt lines."""
    if not product_ids:
        return {}
    from purchase.models import ReceiptLine
    ctr = {}
    for rl in (ReceiptLine.objects
               .filter(product_id__in=product_ids, is_active=True)
               .values('product_id', 'uom')):
        ctr.setdefault(rl['product_id'], Counter())[rl['uom'] or ''] += 1
    return {pid: c.most_common(1)[0][0] if c else '' for pid, c in ctr.items()}


class InventoryAnalyticsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        company_id = (request.query_params.get('company') or '').strip() or None
        warehouse_id = (request.query_params.get('warehouse') or '').strip() or None
        category_filter = (request.query_params.get('category') or '').strip().upper() or None

        from purchase.models import ReceiptLine, VendorBillLine
        from inventory.models import (
            OpeningStock, StockIssue, InventoryLedger,
            StockDeclaration, StockTransferDC, TransferLine,
        )
        from master.models import Product
        from core.models import Warehouse

        today = datetime.date.today()
        month_start = today.replace(day=1)
        last_month_start = (month_start - datetime.timedelta(days=1)).replace(day=1)
        slow_mover_cutoff = today - datetime.timedelta(days=30)

        # ── Gather all product IDs with any stock activity ──
        receipt_qs = ReceiptLine.objects.filter(is_active=True, product__isnull=False)
        receipt_qs = receipt_qs.exclude(receipt__approval_status='REJECTED')
        if company_id:
            receipt_qs = receipt_qs.filter(receipt__warehouse__company_id=company_id)
        if warehouse_id:
            receipt_qs = receipt_qs.filter(receipt__warehouse_id=warehouse_id)

        received_agg = dict(
            receipt_qs
            .values('product_id')
            .annotate(total=Sum('quantity_received'))
            .values_list('product_id', 'total')
        )

        # Bill-in (receipt-less bills)
        bill_in_qs = (VendorBillLine.objects
                      .filter(is_active=True, product__isnull=False,
                              bill__receipt_advice__isnull=True)
                      .exclude(bill__status='CANCELLED'))
        if company_id:
            bill_in_qs = bill_in_qs.filter(bill__warehouse__company_id=company_id)
        if warehouse_id:
            bill_in_qs = bill_in_qs.filter(bill__warehouse_id=warehouse_id)
        bill_in_agg = dict(
            bill_in_qs
            .values('product_id')
            .annotate(total=Sum('quantity'))
            .values_list('product_id', 'total')
        )

        # Opening stock — use only the latest as_of_date per (product, warehouse)
        opening_base = OpeningStock.objects.all()
        if company_id:
            opening_base = opening_base.filter(warehouse__company_id=company_id)
        if warehouse_id:
            opening_base = opening_base.filter(warehouse_id=warehouse_id)
        # Get latest date per (product, warehouse) pair, then sum at that date
        latest_per_pw = {}
        for row in opening_base.values('product_id', 'warehouse_id').annotate(
                latest=Max('as_of_date')):
            latest_per_pw[(row['product_id'], row['warehouse_id'])] = row['latest']
        opening_agg = {}
        for (pid, wh_id), latest_dt in latest_per_pw.items():
            qty = (opening_base
                   .filter(product_id=pid, warehouse_id=wh_id, as_of_date=latest_dt)
                   .aggregate(total=Sum('quantity'))['total'])
            if qty:
                opening_agg[pid] = opening_agg.get(pid, Decimal('0')) + qty

        # Issues (used)
        issue_qs = StockIssue.objects.all()
        if company_id:
            issue_qs = issue_qs.filter(warehouse__company_id=company_id)
        if warehouse_id:
            issue_qs = issue_qs.filter(warehouse_id=warehouse_id)
        used_agg = dict(
            issue_qs
            .values('product_id')
            .annotate(total=Sum('quantity'))
            .values_list('product_id', 'total')
        )

        # Ledger net (transfers/shifting)
        ledger_qs = InventoryLedger.objects.filter(is_active=True, product__isnull=False)
        if company_id:
            ledger_qs = ledger_qs.filter(warehouse__company_id=company_id)
        if warehouse_id:
            ledger_qs = ledger_qs.filter(warehouse_id=warehouse_id)
        ledger_agg = {}
        for row in (ledger_qs.values('product_id')
                    .annotate(tin=Sum('quantity_in'), tout=Sum('quantity_out'))):
            ledger_agg[row['product_id']] = (row['tin'] or Decimal('0')) - (row['tout'] or Decimal('0'))

        # All product IDs with stock activity
        all_pids = (set(received_agg) | set(bill_in_agg) | set(opening_agg)
                    | set(used_agg) | set(ledger_agg))

        # Category map + UOM map
        cat_map = _cat_map(all_pids)
        uom_map = _dominant_uom(all_pids)

        # Product info (name, reorder_level)
        prod_info = {}
        if all_pids:
            for p in Product.objects.filter(id__in=all_pids).only(
                    'id', 'product_name', 'sku_code', 'reorder_level'):
                prod_info[p.id] = p

        # Compute on-hand per product
        stock_rows = []
        for pid in all_pids:
            cat = cat_map.get(pid, '')
            if category_filter and cat != category_filter:
                continue
            opening = opening_agg.get(pid) or Decimal('0')
            received = (received_agg.get(pid) or Decimal('0')) + (bill_in_agg.get(pid) or Decimal('0'))
            used = used_agg.get(pid) or Decimal('0')
            ledger_net = ledger_agg.get(pid, Decimal('0'))
            on_hand = opening + received - used + ledger_net

            p = prod_info.get(pid)
            rl = p.reorder_level if p else None
            if on_hand <= 0:
                status = 'negative'
            elif rl and on_hand < rl:
                status = 'low'
            else:
                status = 'ok'

            stock_rows.append({
                'product_id': pid,
                'product': p.product_name if p else '—',
                'category': cat,
                'on_hand': on_hand,
                'uom': uom_map.get(pid, ''),
                'reorder_level': rl,
                'stock_status': status,
            })

        # ── KPIs ──
        rm_rows = [r for r in stock_rows if r['category'] == 'RM']
        pm_rows = [r for r in stock_rows if r['category'] == 'PM']
        low_stock = [r for r in stock_rows if r['stock_status'] == 'low']
        neg_stock = [r for r in stock_rows if r['stock_status'] == 'negative']

        issues_this_month = issue_qs.filter(issue_date__gte=month_start).count()
        issues_last_month = issue_qs.filter(
            issue_date__gte=last_month_start,
            issue_date__lt=month_start,
        ).count()
        decl_pending_qs = StockDeclaration.objects.filter(approval_status='PENDING')
        if company_id:
            decl_pending_qs = decl_pending_qs.filter(warehouse__company_id=company_id)
        if warehouse_id:
            decl_pending_qs = decl_pending_qs.filter(warehouse_id=warehouse_id)
        declarations_pending = decl_pending_qs.count()

        # Warehouse names
        wh_names = {}
        if warehouse_id or company_id:
            wh_qs = Warehouse.objects.all()
            if company_id:
                wh_qs = wh_qs.filter(company_id=company_id)
            wh_names = {w.id: w.name for w in wh_qs}
        else:
            wh_names = {w.id: w.name for w in Warehouse.objects.all()}

        # ── Stock by warehouse (on-hand per warehouse) ──
        # Build per-(product, warehouse) on-hand from opening/received/used/ledger
        wh_product_oh = {}  # (wh_id, pid) → on_hand
        # Opening per product × warehouse
        for row in opening_base.values('product_id', 'warehouse_id').annotate(
                latest=Max('as_of_date')):
            pid, wh_id, latest_dt = row['product_id'], row['warehouse_id'], row['latest']
            if not wh_id:
                continue
            qty = (opening_base.filter(product_id=pid, warehouse_id=wh_id,
                                       as_of_date=latest_dt)
                   .aggregate(t=Sum('quantity'))['t'] or Decimal('0'))
            wh_product_oh[(wh_id, pid)] = wh_product_oh.get((wh_id, pid), Decimal('0')) + qty
        # Received from receipts per warehouse
        for row in receipt_qs.values('product_id', 'receipt__warehouse_id').annotate(
                total=Sum('quantity_received')):
            wh_id = row['receipt__warehouse_id']
            if wh_id:
                key = (wh_id, row['product_id'])
                wh_product_oh[key] = wh_product_oh.get(key, Decimal('0')) + (row['total'] or Decimal('0'))
        # Received from receipt-less bills per warehouse
        for row in bill_in_qs.values('product_id', 'bill__warehouse_id').annotate(
                total=Sum('quantity')):
            wh_id = row['bill__warehouse_id']
            if wh_id:
                key = (wh_id, row['product_id'])
                wh_product_oh[key] = wh_product_oh.get(key, Decimal('0')) + (row['total'] or Decimal('0'))
        # Subtract issues per warehouse
        issue_wh_qs = StockIssue.objects.all()
        if company_id:
            issue_wh_qs = issue_wh_qs.filter(warehouse__company_id=company_id)
        if warehouse_id:
            issue_wh_qs = issue_wh_qs.filter(warehouse_id=warehouse_id)
        for row in issue_wh_qs.filter(warehouse__isnull=False).values(
                'product_id', 'warehouse_id').annotate(total=Sum('quantity')):
            key = (row['warehouse_id'], row['product_id'])
            wh_product_oh[key] = wh_product_oh.get(key, Decimal('0')) - (row['total'] or Decimal('0'))
        # Add ledger net per warehouse
        for row in ledger_qs.filter(warehouse__isnull=False).values(
                'product_id', 'warehouse_id').annotate(
                tin=Sum('quantity_in'), tout=Sum('quantity_out')):
            net = (row['tin'] or Decimal('0')) - (row['tout'] or Decimal('0'))
            key = (row['warehouse_id'], row['product_id'])
            wh_product_oh[key] = wh_product_oh.get(key, Decimal('0')) + net

        # Aggregate to warehouse level by RM/PM
        wh_data = {}
        for (wh_id, pid), oh in wh_product_oh.items():
            cat = cat_map.get(pid, '')
            if wh_id not in wh_data:
                wh_data[wh_id] = {'rm_qty': Decimal('0'), 'pm_qty': Decimal('0')}
            if cat == 'RM':
                wh_data[wh_id]['rm_qty'] += oh
            elif cat == 'PM':
                wh_data[wh_id]['pm_qty'] += oh

        stock_by_warehouse = sorted([
            {
                'warehouse': wh_names.get(wh_id, str(wh_id)),
                'warehouse_id': str(wh_id),
                'rm_qty': str(d['rm_qty']),
                'pm_qty': str(d['pm_qty']),
            }
            for wh_id, d in wh_data.items()
            if wh_id
        ], key=lambda x: Decimal(x['rm_qty']), reverse=True)

        # ── RM vs PM split (product counts) ──
        rm_count = len(rm_rows)
        pm_count = len(pm_rows)
        other_count = len(stock_rows) - rm_count - pm_count

        # ── Top products by on_hand ──
        top_products = sorted(stock_rows, key=lambda r: r['on_hand'], reverse=True)[:10]

        # ── Low stock table ──
        low_stock_all = [r for r in stock_rows if r['stock_status'] in ('low', 'negative')]
        low_stock_all.sort(key=lambda r: r['on_hand'] - (r['reorder_level'] or Decimal('0')))

        # ── Issue trends (last 6 months) ──
        issue_trends = []
        for i in range(5, -1, -1):
            d = today.replace(day=1)
            # go back i months
            m = d.month - i
            y = d.year
            while m <= 0:
                m += 12
                y -= 1
            m_start = datetime.date(y, m, 1)
            if m == 12:
                m_end = datetime.date(y + 1, 1, 1)
            else:
                m_end = datetime.date(y, m + 1, 1)
            m_end -= datetime.timedelta(days=1)

            m_qs = issue_qs.filter(issue_date__gte=m_start, issue_date__lte=m_end)
            cnt = m_qs.count()
            total = m_qs.aggregate(t=Sum('quantity'))['t'] or Decimal('0')
            issue_trends.append({
                'month': m_start.isoformat(),
                'label': m_start.strftime('%b %Y'),
                'count': cnt,
                'total_qty': str(total),
            })

        # ── Top issued products ──
        top_issued_qs = (issue_qs
                         .values('product_id')
                         .annotate(total_qty=Sum('quantity'), issue_count=Count('id'))
                         .order_by('-issue_count')[:5])
        top_issued = []
        for row in top_issued_qs:
            pid = row['product_id']
            p = prod_info.get(pid)
            top_issued.append({
                'product': p.product_name if p else '—',
                'category': cat_map.get(pid, ''),
                'total_qty': str(row['total_qty'] or 0),
                'uom': uom_map.get(pid, ''),
                'issue_count': row['issue_count'],
            })

        # ── Recent issues ──
        recent_issues_qs = (issue_qs
                            .select_related('warehouse')
                            .order_by('-issue_date')[:10])
        recent_issues = [{
            'date': si.issue_date.isoformat() if si.issue_date else '',
            'product': (prod_info.get(si.product_id).product_name
                        if si.product_id in prod_info else '—'),
            'warehouse': si.warehouse.name if si.warehouse else '',
            'quantity': str(si.quantity),
            'uom': si.uom or '',
            'note': si.note or '',
        } for si in recent_issues_qs]

        # ── Declaration variance ──
        decl_qs = (StockDeclaration.objects
                   .filter(approval_status='APPROVED', product__isnull=False)
                   .select_related('product', 'warehouse'))
        if company_id:
            decl_qs = decl_qs.filter(warehouse__company_id=company_id)
        if warehouse_id:
            decl_qs = decl_qs.filter(warehouse_id=warehouse_id)
        # Latest approved declaration per product
        seen_products = set()
        declaration_variance = []
        for decl in decl_qs.order_by('-approved_at', '-created_at'):
            if decl.product_id in seen_products:
                continue
            seen_products.add(decl.product_id)
            # Find matching stock row
            stock_match = next((r for r in stock_rows if r['product_id'] == decl.product_id), None)
            system_qty = stock_match['on_hand'] if stock_match else Decimal('0')
            declared = decl.quantity or Decimal('0')
            variance = declared - system_qty
            var_pct = ((variance / system_qty * 100) if system_qty else Decimal('0'))
            declaration_variance.append({
                'product': decl.product.product_name if decl.product else '—',
                'warehouse': decl.warehouse.name if decl.warehouse else '',
                'declared_qty': str(declared),
                'system_qty': str(system_qty),
                'variance': str(variance),
                'variance_pct': f'{var_pct:+.1f}%',
            })
            if len(declaration_variance) >= 10:
                break

        # ── Slow movers ──
        last_issue_map = dict(
            issue_qs
            .values('product_id')
            .annotate(last=Max('issue_date'))
            .values_list('product_id', 'last')
        )
        slow_movers = []
        for r in stock_rows:
            if r['on_hand'] <= 0:
                continue
            last = last_issue_map.get(r['product_id'])
            if last and last < slow_mover_cutoff:
                days_idle = (today - last).days
                slow_movers.append({
                    'product': r['product'],
                    'category': r['category'],
                    'on_hand': str(r['on_hand']),
                    'uom': r['uom'],
                    'last_issued': last.isoformat(),
                    'days_idle': days_idle,
                })
            elif not last and r['on_hand'] > 0:
                slow_movers.append({
                    'product': r['product'],
                    'category': r['category'],
                    'on_hand': str(r['on_hand']),
                    'uom': r['uom'],
                    'last_issued': '',
                    'days_idle': 999,
                })
        slow_movers.sort(key=lambda x: x['days_idle'], reverse=True)
        slow_movers = slow_movers[:10]

        # ── Transfer summary ──
        transfer_qs = StockTransferDC.objects.exclude(status='CANCELLED')
        if company_id:
            transfer_qs = transfer_qs.filter(company_id=company_id)
        three_months_ago = today - datetime.timedelta(days=90)
        transfer_recent = transfer_qs.filter(
            transfer_date__gte=three_months_ago
        ).select_related('from_warehouse', 'to_warehouse')

        route_counts = {}
        for t in transfer_recent:
            fr = t.from_warehouse.name if t.from_warehouse else '?'
            to = t.to_warehouse.name if t.to_warehouse else '?'
            key = (fr, to)
            route_counts[key] = route_counts.get(key, 0) + 1
        transfer_summary = sorted([
            {'from_warehouse': k[0], 'to_warehouse': k[1], 'dc_count': v}
            for k, v in route_counts.items()
        ], key=lambda x: x['dc_count'], reverse=True)

        # ── Movement types ──
        movement_types = {
            'transfer_out': ledger_qs.filter(transaction_type='TRANSFER_OUT').count(),
            'transfer_in': ledger_qs.filter(transaction_type='TRANSFER_IN').count(),
            'shifting': ledger_qs.filter(
                transaction_type__in=['SHIFTING_IN', 'SHIFTING_OUT']).count(),
        }

        # ── Recent transfers ──
        recent_transfers_qs = (transfer_qs
                               .select_related('from_warehouse', 'to_warehouse')
                               .order_by('-transfer_date', '-created_date')[:10])
        recent_transfers = []
        for t in recent_transfers_qs:
            line_count = t.lines.count()
            recent_transfers.append({
                'date': t.transfer_date.isoformat() if t.transfer_date else '',
                'dc_no': t.transfer_no,
                'from_warehouse': t.from_warehouse.name if t.from_warehouse else '',
                'to_warehouse': t.to_warehouse.name if t.to_warehouse else '',
                'line_count': line_count,
                'status': t.status,
            })

        # ── Serialize stock rows ──
        def _ser(r):
            return {
                'product': r['product'],
                'product_id': str(r['product_id']),
                'category': r['category'],
                'on_hand': str(r['on_hand']),
                'uom': r['uom'],
                'reorder_level': str(r['reorder_level']) if r['reorder_level'] else '',
                'stock_status': r['stock_status'],
            }

        def _ser_low(r):
            deficit = r['on_hand'] - (r['reorder_level'] or Decimal('0'))
            return {
                'product': r['product'],
                'warehouse': '',
                'category': r['category'],
                'on_hand': str(r['on_hand']),
                'uom': r['uom'],
                'reorder_level': str(r['reorder_level']) if r['reorder_level'] else '',
                'deficit': str(deficit),
                'stock_status': r['stock_status'],
            }

        # Count unique warehouses with RM/PM on-hand
        rm_wh = set()
        pm_wh = set()
        for (wh_id, pid), oh in wh_product_oh.items():
            if oh <= 0 or not wh_id:
                continue
            cat = cat_map.get(pid, '')
            if cat == 'RM':
                rm_wh.add(wh_id)
            elif cat == 'PM':
                pm_wh.add(wh_id)

        return Response({
            'kpis': {
                'products_tracked': len(stock_rows),
                'rm_count': rm_count,
                'pm_count': pm_count,
                'total_rm_qty': str(sum(r['on_hand'] for r in rm_rows)),
                'total_pm_qty': str(sum(r['on_hand'] for r in pm_rows)),
                'rm_warehouses': len(rm_wh),
                'pm_warehouses': len(pm_wh),
                'low_stock_count': len(low_stock),
                'negative_stock_count': len(neg_stock),
                'issues_this_month': issues_this_month,
                'issues_last_month': issues_last_month,
                'declarations_pending': declarations_pending,
            },
            'stock_by_warehouse': stock_by_warehouse,
            'rm_pm_split': {'rm': rm_count, 'pm': pm_count, 'other': other_count},
            'top_products': [_ser(r) for r in top_products],
            'low_stock': [_ser_low(r) for r in low_stock_all],
            'issue_trends': issue_trends,
            'top_issued': top_issued,
            'recent_issues': recent_issues,
            'declaration_variance': declaration_variance,
            'slow_movers': slow_movers,
            'transfer_summary': transfer_summary,
            'movement_types': movement_types,
            'recent_transfers': recent_transfers,
        })
