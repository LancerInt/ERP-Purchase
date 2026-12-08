"""One on-hand formula for every "Available Stock" column.

The Stock page (purchase.stock_views.StockView) is the truth for on-hand:

    on_hand = latest OpeningStock (per product × warehouse)
            + Σ ReceiptLine.quantity_received   (per godown when one is asked for)
            + Σ receipt-less VendorBillLine.quantity (scan / manual bills)
            − Σ StockIssue.quantity

The Movement Request form and the PR form read stock through other endpoints
(/api/purchase/items/ and the PRLine serializer) which used to sum the empty
InventoryLedger stub + opening − issues and so showed 0.00 for anything that
came in through a receipt or a bill. Both now call `on_hand_by_product`, so
every page shows the same number the Stock page does.

Opening, bill-in and issues carry no godown. When a godown is requested the
receipts are narrowed to it and the warehouse-level opening / bill-in / issues
are still applied — exactly what StockView does under ?godown= (it folds them
onto the only bucket left).
"""
from collections import defaultdict
from decimal import Decimal

from django.db.models import Sum


def on_hand_by_product(warehouse_id, product_ids=None, godown_id=None):
    """{str(product_id): Decimal on-hand} at `warehouse_id` (optionally one
    godown). Products with nothing on any source are absent — callers treat a
    missing key as Decimal('0')."""
    from inventory.models import OpeningStock, StockIssue
    from .models import ReceiptLine, VendorBillLine

    if not warehouse_id:
        return {}
    pid_filter = {'product_id__in': list(product_ids)} if product_ids is not None else {}
    out = defaultdict(lambda: Decimal('0'))

    # Receipts — the only godown-aware source.
    rq = (ReceiptLine.objects
          .filter(is_active=True, product__isnull=False, receipt__warehouse_id=warehouse_id, **pid_filter)
          .exclude(receipt__approval_status='REJECTED'))
    if godown_id:
        rq = rq.filter(godown_location_id=godown_id)
    for r in rq.values('product_id').annotate(q=Sum('quantity_received')):
        out[str(r['product_id'])] += r['q'] or Decimal('0')

    # Receipt-less bills (scan / manual) — a bill linked to a receipt is skipped
    # because the receipt above already carries those goods.
    bq = (VendorBillLine.objects
          .filter(is_active=True, product__isnull=False, bill__receipt_advice__isnull=True,
                  bill__warehouse_id=warehouse_id, **pid_filter)
          .exclude(bill__status='CANCELLED'))
    for r in bq.values('product_id').annotate(q=Sum('quantity')):
        out[str(r['product_id'])] += r['q'] or Decimal('0')

    # Opening — LATEST row per product at this warehouse, never a sum of dates.
    seen = set()
    oq = OpeningStock.objects.filter(warehouse_id=warehouse_id, **pid_filter).order_by('product_id', '-as_of_date')
    for op in oq.values('product_id', 'quantity'):
        pid = str(op['product_id'])
        if pid in seen:
            continue
        seen.add(pid)
        out[pid] += op['quantity'] or Decimal('0')

    # Issued / used.
    iq = StockIssue.objects.filter(warehouse_id=warehouse_id, **pid_filter)
    for r in iq.values('product_id').annotate(q=Sum('quantity')):
        out[str(r['product_id'])] -= r['q'] or Decimal('0')

    return dict(out)
