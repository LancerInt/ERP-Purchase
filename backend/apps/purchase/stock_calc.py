"""One on-hand formula for every "Available Stock" column.

The Stock page (purchase.stock_views.StockView) is the truth for on-hand, and
both it and this helper now read from purchase.stock_engine.compute_stock:

    on_hand = latest OpeningStock (per product x warehouse)
            + receipts (line items + packing materials) after the opening date
            + receipt-less bill lines after the opening date
            + returned - used - damage/scrap after the opening date
            +/- transfers / shifting after the opening date

The Movement Request form and the PR form read stock through
/api/purchase/items/ and the PRLine serializer; both call `on_hand_by_product`,
so every page shows the same number the Stock page does.

Opening, bill-in and hand-entered movements carry no godown. When a godown is
requested the receipts (and transfers) are narrowed to it and the
warehouse-level opening / bill-in / movements are still applied — exactly what
StockView does under ?godown=.
"""
from decimal import Decimal

from .stock_engine import compute_stock


def on_hand_by_product(warehouse_id, product_ids=None, godown_id=None):
    """{str(product_id): Decimal on-hand} at `warehouse_id` (optionally one
    godown). Products with nothing on any source are absent — callers treat a
    missing key as Decimal('0')."""
    if not warehouse_id:
        return {}
    res = compute_stock(warehouse_id=warehouse_id, product_ids=product_ids, godown_id=godown_id)
    out = {}
    for (pid, wh), b in res.buckets.items():
        if str(wh) != str(warehouse_id):
            continue
        out[str(pid)] = out.get(str(pid), Decimal('0')) + b.on_hand
    return out


def on_hand_total(product_id, warehouse_id=None):
    """One product's on-hand at a warehouse, or across all warehouses (and the
    warehouse-less entries) when warehouse_id is None."""
    res = compute_stock(product_ids=[product_id], warehouse_id=warehouse_id)
    return sum((b.on_hand for b in res.buckets.values()), Decimal('0'))
