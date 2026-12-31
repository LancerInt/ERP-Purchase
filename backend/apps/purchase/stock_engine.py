"""The ONE place stock is worked out.

Used by the Stock page (StockView + product history), the Movement Request /
PR "Available Stock" columns (stock_calc.on_hand_by_product), low-stock alerts
and Inventory Analytics, so every screen shows the same number.

Per product x warehouse:

    on_hand = Opening
            + Received   (receipt line items AND receipt packing materials)
            + Bill-in    (receipt-less scan / manual bills)
            + Returned   (StockIssue RETURN)
            - Used       (StockIssue USAGE)
            - Damage/Scrap (StockIssue DAMAGE + SCRAP)
            +/- Transfers / shifting (InventoryLedger)

Opening rule: the opening is the stock at the END of its as_of_date (a
physical count, or the workbook's "stock as on" closing). It already contains
everything received or used up to and including that day, so ONLY movements
dated AFTER the opening date are added. The latest opening on/before the
viewed date is the base; older openings are ignored, never summed.

An opening entered without a warehouse (older Stock-page entries) is the
product's company-wide count: it keeps its own warehouse-less bucket, and its
date is also the cut-off for that product's warehouses that have no opening of
their own, so receipts before it are not counted twice.

A rejected receipt and a cancelled bill never count, nor does a DELETED
receipt or bill (deleting only hides the header, is_active=False; its lines
stay active, so the header is checked). A draft receipt counts (same rule
as before).
"""
import datetime
from collections import Counter, defaultdict
from dataclasses import dataclass
from decimal import Decimal

from django.db.models import Count, Q, Sum
from django.db.models.functions import Coalesce, TruncDate

ZERO = Decimal('0')


@dataclass
class Bucket:
    opening: Decimal = ZERO
    opening_date: datetime.date = None
    received: Decimal = ZERO      # receipts: line items + packing materials
    bill_in: Decimal = ZERO       # receipt-less bills
    used: Decimal = ZERO
    returned: Decimal = ZERO
    damaged: Decimal = ZERO       # damage + scrap
    ledger_net: Decimal = ZERO
    receipts: int = 0
    skipped_before_opening: Decimal = ZERO   # inward qty ignored by the cut-off (for the preview report)

    @property
    def on_hand(self):
        return (self.opening + self.received + self.bill_in + self.returned
                - self.used - self.damaged + self.ledger_net)


class Cutoff:
    """Which opening date a movement at (product, warehouse) must come after."""

    def __init__(self, own, generic):
        self.own = own            # {(pid, wh): date}  wh may be None
        self.generic = generic    # {pid: date}        warehouse-less openings

    def date_for(self, pid, wh):
        d = self.own.get((pid, wh))
        if d is None and wh is not None:
            d = self.generic.get(pid)
        return d

    def counts(self, pid, wh, day):
        cut = self.date_for(pid, wh)
        return cut is None or day is None or day > cut


@dataclass
class StockResult:
    buckets: dict          # {(pid, wh): Bucket}
    receipt_rows: list     # [{pid, wh, gd, qty, receipts}] after the cut-off, largest first
    uom: dict              # {pid: dominant uom}
    cutoff: Cutoff


def _day(value):
    if isinstance(value, datetime.datetime):
        return value.date()
    return value


def compute_stock(*, company_id=None, warehouse_id=None, godown_id=None, product_ids=None,
                  search='', as_of=None):
    """Stock per (product, warehouse) as on `as_of` (None = everything).

    godown_id narrows receipts and transfers to that godown; opening, bills and
    hand-entered movements carry no godown and stay at warehouse level.
    """
    from inventory.models import InventoryLedger, OpeningStock, StockIssue
    from .models import PackingMaterialLine, ReceiptLine, VendorBillLine

    pids = list(product_ids) if product_ids is not None else None
    buckets = defaultdict(Bucket)
    uom_ctr = defaultdict(Counter)

    def scope(qs, *, wh_field, prod_field='product', allow_null_wh=False):
        if pids is not None:
            qs = qs.filter(**{f'{prod_field}_id__in': pids})
        if search:
            qs = qs.filter(**{f'{prod_field}__product_name__icontains': search})
        if warehouse_id:
            qs = qs.filter(**{f'{wh_field}_id': warehouse_id})
        if company_id:
            cond = Q(**{f'{wh_field}__company_id': company_id})
            if allow_null_wh:
                cond |= Q(**{f'{wh_field}__isnull': True})
            qs = qs.filter(cond)
        return qs

    # ── Openings: latest on/before as_of per (product, warehouse) ──────────
    oq = scope(OpeningStock.objects.all(), wh_field='warehouse', allow_null_wh=True)
    if as_of:
        oq = oq.filter(as_of_date__lte=as_of)
    own = {}
    for op in oq.order_by('product_id', 'warehouse_id', '-as_of_date').values(
            'product_id', 'warehouse_id', 'as_of_date', 'quantity', 'uom'):
        key = (op['product_id'], op['warehouse_id'])
        if key in own:
            continue
        own[key] = op['as_of_date']
        b = buckets[key]
        b.opening = op['quantity'] or ZERO
        b.opening_date = op['as_of_date']
    # Warehouse-less openings also set the cut-off for that product's warehouses
    # (looked up regardless of the warehouse filter).
    gq = OpeningStock.objects.filter(warehouse__isnull=True)
    if pids is not None:
        gq = gq.filter(product_id__in=pids)
    if as_of:
        gq = gq.filter(as_of_date__lte=as_of)
    generic = {}
    for op in gq.order_by('product_id', '-as_of_date').values('product_id', 'as_of_date'):
        generic.setdefault(op['product_id'], op['as_of_date'])
    cut = Cutoff(own, generic)

    # ── Receipts: line items + packing materials, per godown ───────────────
    gd_rows = defaultdict(lambda: {'qty': ZERO, 'receipts': set()})

    rq = scope(ReceiptLine.objects.filter(is_active=True, product__isnull=False)
               .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED'), wh_field='receipt__warehouse')
    pq = scope(PackingMaterialLine.objects.filter(is_active=True)
               .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED'),
               wh_field='receipt__warehouse', prod_field='packaging_sku')
    if as_of:
        rq = rq.filter(receipt__receipt_date__date__lte=as_of)
        pq = pq.filter(receipt__receipt_date__date__lte=as_of)
    if godown_id:
        rq = rq.filter(godown_location_id=godown_id)
        pq = pq.filter(godown_location_id=godown_id)

    sources = (
        (rq, 'product_id', Sum('quantity_received')),
        (pq, 'packaging_sku_id', Sum(Coalesce('net_quantity', 'quantity'))),
    )
    for qs, pfield, total in sources:
        for pid, uom in qs.values_list(pfield, 'uom'):
            uom_ctr[pid][uom or ''] += 1
        for r in (qs.values(pfield, 'receipt__warehouse_id', 'godown_location_id', 'receipt_id',
                            day=TruncDate('receipt__receipt_date'))
                  .annotate(q=total)):
            pid, wh = r[pfield], r['receipt__warehouse_id']
            q = r['q'] or ZERO
            if not cut.counts(pid, wh, r['day']):
                buckets[(pid, wh)].skipped_before_opening += q
                continue
            g = gd_rows[(pid, wh, r['godown_location_id'])]
            g['qty'] += q
            g['receipts'].add(r['receipt_id'])
            b = buckets[(pid, wh)]
            b.received += q

    receipt_rows = [{'pid': k[0], 'wh': k[1], 'gd': k[2], 'qty': v['qty'], 'receipts': len(v['receipts'])}
                    for k, v in gd_rows.items()]
    receipt_rows.sort(key=lambda r: r['qty'], reverse=True)
    rcount = Counter()
    for r in receipt_rows:
        rcount[(r['pid'], r['wh'])] += r['receipts']
    for key, n in rcount.items():
        buckets[key].receipts = n

    # ── Receipt-less bills (a bill linked to a receipt is carried by it) ───
    bq = scope(VendorBillLine.objects.filter(is_active=True, product__isnull=False,
                                             bill__receipt_advice__isnull=True, bill__is_active=True)
               .exclude(bill__status='CANCELLED'), wh_field='bill__warehouse')
    if as_of:
        bq = bq.filter(bill__bill_date__lte=as_of)
    for r in bq.values('product_id', 'bill__warehouse_id', 'bill__bill_date', 'uom').annotate(q=Sum('quantity')):
        pid, wh = r['product_id'], r['bill__warehouse_id']
        uom_ctr[pid][r['uom'] or ''] += 1
        q = r['q'] or ZERO
        if not cut.counts(pid, wh, r['bill__bill_date']):
            buckets[(pid, wh)].skipped_before_opening += q
            continue
        buckets[(pid, wh)].bill_in += q

    # ── Hand-entered movements: used / returned / damage / scrap ──────────
    iq = scope(StockIssue.objects.all(), wh_field='warehouse', allow_null_wh=True)
    if as_of:
        iq = iq.filter(issue_date__lte=as_of)
    for r in iq.values('product_id', 'warehouse_id', 'issue_date', 'movement_type').annotate(q=Sum('quantity')):
        pid, wh = r['product_id'], r['warehouse_id']
        if not cut.counts(pid, wh, r['issue_date']):
            continue
        q = r['q'] or ZERO
        b = buckets[(pid, wh)]
        t = r['movement_type'] or StockIssue.USAGE
        if t == StockIssue.RETURN:
            b.returned += q
        elif t in (StockIssue.DAMAGE, StockIssue.SCRAP):
            b.damaged += q
        else:
            b.used += q

    # ── Transfers / shifting ───────────────────────────────────────────────
    lq = scope(InventoryLedger.objects.filter(is_active=True, product__isnull=False), wh_field='warehouse')
    if as_of:
        lq = lq.filter(transaction_date__lte=as_of)
    if godown_id:
        lq = lq.filter(godown_id=godown_id)
    for r in (lq.values('product_id', 'warehouse_id', 'transaction_date')
              .annotate(tin=Sum('quantity_in'), tout=Sum('quantity_out'))):
        pid, wh = r['product_id'], r['warehouse_id']
        if not cut.counts(pid, wh, r['transaction_date']):
            continue
        buckets[(pid, wh)].ledger_net += (r['tin'] or ZERO) - (r['tout'] or ZERO)

    uom = {pid: (c.most_common(1)[0][0] if c else '') for pid, c in uom_ctr.items()}
    return StockResult(buckets=dict(buckets), receipt_rows=receipt_rows, uom=uom, cutoff=cut)


# ── Single product at one warehouse: availability for a new entry ──────────

def dated_changes(product_id, warehouse_id):
    """(opening_date, opening_qty, [(date, signed qty), ...]) for one product at
    one warehouse (all godowns), movements after the opening only. Same rules
    as compute_stock, one item at a time (used when a new entry is checked)."""
    from inventory.models import InventoryLedger, OpeningStock, StockIssue
    from .models import PackingMaterialLine, ReceiptLine, VendorBillLine

    own = (OpeningStock.objects.filter(product_id=product_id, warehouse_id=warehouse_id)
           .order_by('-as_of_date').values_list('as_of_date', 'quantity').first())
    if own:
        od, op = own[0], own[1] or ZERO
    else:
        # No opening of its own: a warehouse-less opening still sets the cut-off.
        od = (OpeningStock.objects.filter(product_id=product_id, warehouse__isnull=True)
              .order_by('-as_of_date').values_list('as_of_date', flat=True).first()) if warehouse_id else None
        op = ZERO

    changes = []

    def add(day, q):
        day = _day(day)
        if q and (od is None or day is None or day > od):
            changes.append((day or datetime.date.min, q))

    wh = {'receipt__warehouse_id': warehouse_id}
    for d, q in (ReceiptLine.objects.filter(is_active=True, product_id=product_id, **wh)
                 .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED')
                 .values_list(TruncDate('receipt__receipt_date'), 'quantity_received')):
        add(d, q or ZERO)
    for d, q, nq in (PackingMaterialLine.objects.filter(is_active=True, packaging_sku_id=product_id, **wh)
                     .filter(receipt__is_active=True).exclude(receipt__approval_status='REJECTED')
                     .values_list(TruncDate('receipt__receipt_date'), 'quantity', 'net_quantity')):
        add(d, (nq if nq is not None else q) or ZERO)
    for d, q in (VendorBillLine.objects.filter(is_active=True, product_id=product_id,
                                               bill__receipt_advice__isnull=True, bill__is_active=True, bill__warehouse_id=warehouse_id)
                 .exclude(bill__status='CANCELLED').values_list('bill__bill_date', 'quantity')):
        add(d, q or ZERO)
    for d, t, q in (StockIssue.objects.filter(product_id=product_id, warehouse_id=warehouse_id)
                    .values_list('issue_date', 'movement_type', 'quantity')):
        q = q or ZERO
        add(d, q if t == StockIssue.RETURN else -q)
    for d, qi, qo in (InventoryLedger.objects.filter(is_active=True, product_id=product_id, warehouse_id=warehouse_id)
                      .values_list('transaction_date', 'quantity_in', 'quantity_out')):
        add(d, (qi or ZERO) - (qo or ZERO))
    changes.sort(key=lambda c: c[0])
    return od, op, changes


def stock_on(product_id, warehouse_id, day):
    """On-hand at the end of `day` for one product at one warehouse."""
    od, op, changes = dated_changes(product_id, warehouse_id)
    return op + sum((q for d, q in changes if d <= day), ZERO)


def max_outward(product_id, warehouse_id, day):
    """The most that can go out on `day` without any day from then on going
    below zero (a back-dated issue must not break a later day)."""
    od, op, changes = dated_changes(product_id, warehouse_id)
    running = op + sum((q for d, q in changes if d <= day), ZERO)
    lowest = running
    for d, q in changes:
        if d > day:
            running += q
            lowest = min(lowest, running)
    return lowest


def opening_date_for(product_id, warehouse_id):
    """The opening date movements at this product x warehouse must come after."""
    return dated_changes(product_id, warehouse_id)[0]
