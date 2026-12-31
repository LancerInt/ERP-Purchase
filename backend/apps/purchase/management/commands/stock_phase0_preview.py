"""READ-ONLY: what the Phase 0 stock fix changes, item by item.

Compares the OLD Stock-page arithmetic (latest opening + every receipt line +
receipt-less bills - every issue + transfers, no cut-off, no packing materials)
with the NEW one (purchase.stock_engine: packing materials counted, only
movements after the opening date, returns / damage / scrap).

Nothing is written to the database.

    python manage.py stock_phase0_preview
    python manage.py stock_phase0_preview --company SSB-002 --warehouse TVP-SS --top 40
    python manage.py stock_phase0_preview --csv stock_phase0_preview.csv
"""
import csv
from collections import defaultdict
from decimal import Decimal

from django.core.management.base import BaseCommand, CommandError
from django.db.models import Sum

ZERO = Decimal('0')


def old_on_hand(company_id=None, warehouse_id=None):
    """The Stock page as it was before Phase 0, per (product, warehouse)."""
    from inventory.models import InventoryLedger, OpeningStock, StockIssue
    from purchase.models import ReceiptLine, VendorBillLine

    out = defaultdict(lambda: ZERO)

    def wh_scope(qs, field, allow_null=False):
        if warehouse_id:
            qs = qs.filter(**{f'{field}_id': warehouse_id})
        if company_id:
            from django.db.models import Q
            cond = Q(**{f'{field}__company_id': company_id})
            if allow_null:
                cond |= Q(**{f'{field}__isnull': True})
            qs = qs.filter(cond)
        return qs

    rq = wh_scope(ReceiptLine.objects.filter(is_active=True, product__isnull=False)
                  .exclude(receipt__approval_status='REJECTED'), 'receipt__warehouse')
    for r in rq.values('product_id', 'receipt__warehouse_id').annotate(q=Sum('quantity_received')):
        out[(r['product_id'], r['receipt__warehouse_id'])] += r['q'] or ZERO
    bq = wh_scope(VendorBillLine.objects.filter(is_active=True, product__isnull=False,
                                                bill__receipt_advice__isnull=True)
                  .exclude(bill__status='CANCELLED'), 'bill__warehouse')
    for r in bq.values('product_id', 'bill__warehouse_id').annotate(q=Sum('quantity')):
        out[(r['product_id'], r['bill__warehouse_id'])] += r['q'] or ZERO
    seen = set()
    oq = wh_scope(OpeningStock.objects.all(), 'warehouse', allow_null=True)
    for op in oq.order_by('product_id', 'warehouse_id', '-as_of_date').values('product_id', 'warehouse_id', 'quantity'):
        k = (op['product_id'], op['warehouse_id'])
        if k not in seen:
            seen.add(k)
            out[k] += op['quantity'] or ZERO
    iq = wh_scope(StockIssue.objects.all(), 'warehouse', allow_null=True)
    for r in iq.values('product_id', 'warehouse_id').annotate(q=Sum('quantity')):
        out[(r['product_id'], r['warehouse_id'])] -= r['q'] or ZERO
    lq = wh_scope(InventoryLedger.objects.filter(is_active=True, product__isnull=False), 'warehouse')
    for r in lq.values('product_id', 'warehouse_id').annotate(i=Sum('quantity_in'), o=Sum('quantity_out')):
        out[(r['product_id'], r['warehouse_id'])] += (r['i'] or ZERO) - (r['o'] or ZERO)
    return out


def packing_received(company_id=None, warehouse_id=None):
    """Packing materials on receipts per (product, warehouse) — never counted before."""
    from django.db.models.functions import Coalesce
    from purchase.models import PackingMaterialLine
    qs = (PackingMaterialLine.objects.filter(is_active=True, receipt__is_active=True)
          .exclude(receipt__approval_status='REJECTED'))
    if warehouse_id:
        qs = qs.filter(receipt__warehouse_id=warehouse_id)
    if company_id:
        qs = qs.filter(receipt__warehouse__company_id=company_id)
    return {(r['packaging_sku_id'], r['receipt__warehouse_id']): r['q'] or ZERO
            for r in qs.values('packaging_sku_id', 'receipt__warehouse_id')
            .annotate(q=Sum(Coalesce('net_quantity', 'quantity')))}


class Command(BaseCommand):
    help = 'READ-ONLY: per item, the Stock page On Hand before and after the Phase 0 fix, and why it changed.'

    def add_arguments(self, parser):
        parser.add_argument('--company', default='', help='Company code, e.g. SSB-002 (default: all)')
        parser.add_argument('--warehouse', default='', help='Warehouse name or code, e.g. TVP-SS (default: all)')
        parser.add_argument('--top', type=int, default=30, help='How many of the biggest changes to list')
        parser.add_argument('--csv', default='', help='Also write every changed row to this CSV file')

    def handle(self, *args, **opts):
        from core.models import Company, Warehouse
        from master.models import Product
        from purchase.stock_engine import compute_stock

        company_id = warehouse_id = None
        if opts['company']:
            co = Company.objects.filter(company_code__iexact=opts['company']).first()
            if not co:
                raise CommandError(f"No company with code {opts['company']}")
            company_id = co.id
        if opts['warehouse']:
            w = (Warehouse.objects.filter(name__iexact=opts['warehouse']).first()
                 or Warehouse.objects.filter(warehouse_code__iexact=opts['warehouse']).first())
            if not w:
                raise CommandError(f"No warehouse named {opts['warehouse']}")
            warehouse_id = w.id

        old = old_on_hand(company_id, warehouse_id)
        pack = packing_received(company_id, warehouse_id)
        new = compute_stock(company_id=company_id, warehouse_id=warehouse_id)

        keys = set(old) | set(new.buckets)
        names = {p.id: p for p in Product.objects.filter(id__in={k[0] for k in keys}).only('id', 'product_name', 'sku_code')}
        whn = {w.id: w.name for w in Warehouse.objects.filter(id__in={k[1] for k in keys if k[1]})}

        rows = []
        for k in keys:
            b = new.buckets.get(k)
            new_oh = b.on_hand if b else ZERO
            old_oh = old.get(k, ZERO)
            if new_oh == old_oh:
                continue
            reasons = []
            if pack.get(k):
                reasons.append(f'packing materials received {pack[k]:,.0f}')
            if b and b.skipped_before_opening:
                reasons.append(f'receipts on/before opening {b.opening_date or "(company-wide opening)"} not added again: {b.skipped_before_opening:,.0f}')
            if b and (b.returned or b.damaged):
                reasons.append('returns / damage / scrap')
            p = names.get(k[0])
            rows.append({
                'product': p.product_name if p else str(k[0]), 'sku': p.sku_code if p else '',
                'warehouse': whn.get(k[1], '(no warehouse)') if k[1] else '(no warehouse)',
                'old_on_hand': old_oh, 'new_on_hand': new_oh, 'change': new_oh - old_oh,
                'why': '; '.join(reasons) or 'other (issue/opening dated before the opening)',
            })
        rows.sort(key=lambda r: abs(r['change']), reverse=True)

        total_items = len(keys)
        pack_items = sum(1 for k in pack if pack[k])
        cut_items = sum(1 for b in new.buckets.values() if b.skipped_before_opening)
        self.stdout.write('READ-ONLY preview of the Phase 0 stock fix (nothing was changed)')
        self.stdout.write(f'  item x warehouse lines looked at : {total_items}')
        self.stdout.write(f'  lines whose On Hand changes      : {len(rows)}')
        self.stdout.write(f'  lines gaining packing materials  : {pack_items} '
                          f'(total {sum(pack.values(), ZERO):,.0f} units)')
        self.stdout.write(f'  lines with receipts inside the opening (no longer added twice): {cut_items} '
                          f'(total {sum((b.skipped_before_opening for b in new.buckets.values()), ZERO):,.0f} units)')
        self.stdout.write('')
        self.stdout.write(f"  {'Product':44} {'Warehouse':14} {'Old':>12} {'New':>12} {'Change':>12}  Why")
        for r in rows[:opts['top']]:
            self.stdout.write(f"  {r['product'][:44]:44} {r['warehouse'][:14]:14} {r['old_on_hand']:>12,.2f} "
                              f"{r['new_on_hand']:>12,.2f} {r['change']:>+12,.2f}  {r['why']}")
        if opts['csv']:
            with open(opts['csv'], 'w', newline='', encoding='utf-8') as fh:
                wr = csv.DictWriter(fh, fieldnames=list(rows[0].keys()) if rows else ['product'])
                wr.writeheader()
                wr.writerows(rows)
            self.stdout.write(f"\n  All {len(rows)} changed lines written to {opts['csv']}")
