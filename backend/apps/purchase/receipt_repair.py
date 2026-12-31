"""Repair an EXISTING Receipt Advice from its vendor invoice.

Flow (driven by ReceiptAdviceViewSet.repair_invoice):
  1. preview — the uploaded invoice file(s) are merged, extracted and matched
     against the receipt's goods + packing lines. A change PLAN is returned
     listing every value that would be written (old → new) on the receipt,
     its lines AND every linked Vendor Bill. Nothing is saved.
  2. apply — the operator confirmed the popup. The SAME extraction payload is
     echoed back and applied inside one transaction; bill totals are updated
     by delta so unrelated charges on the bill are preserved.

Old receipts are the whole point: approved receipts are allowed, and linked
bills are ALWAYS updated (business decision — even paid ones), each change
logged to the audit trail.
"""
from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation
from typing import Any, Dict, List, Optional

from django.db import transaction

from .invoice_freight import _is_freight_charge


# ── small helpers ─────────────────────────────────────────────────────────

def _bigrams(s: str):
    s = re.sub(r'[^a-z0-9]+', ' ', (s or '').lower()).strip()
    return {s[i:i + 2] for i in range(len(s) - 1)} if len(s) > 1 else set()


def _dice(a: str, b: str) -> float:
    A, B = _bigrams(a), _bigrams(b)
    if not A or not B:
        return 0.0
    return 2 * len(A & B) / (len(A) + len(B))


def _dec(v) -> Optional[Decimal]:
    if v in (None, ''):
        return None
    try:
        return Decimal(str(v))
    except (InvalidOperation, ValueError, TypeError):
        return None


def _gst_total(item: Dict[str, Any]) -> Optional[Decimal]:
    ig = _dec(item.get('igst'))
    if ig is not None:
        return ig
    c, s = _dec(item.get('cgst')), _dec(item.get('sgst'))
    if c is not None or s is not None:
        return (c or Decimal('0')) + (s or Decimal('0'))
    return _dec(item.get('tax'))


def _line_name(line, kind: str) -> str:
    if kind == 'packing':
        p = getattr(line, 'packaging_sku', None)
        return getattr(p, 'product_name', '') or ''
    for attr in ('product', 'machinery', 'service_catalogue'):
        o = getattr(line, attr, None)
        if o is not None:
            return (getattr(o, 'product_name', '') or getattr(o, 'name', '')
                    or getattr(o, 'service_name', '') or str(o))
    return ''


def _plausible_gst(v) -> bool:
    """GST rates run 0–28%; anything larger is a misread tax amount."""
    d = _dec(v)
    return d is None or Decimal('0') <= d <= Decimal('28')


def _diff(old, new) -> Optional[Dict[str, str]]:
    """old→new change entry, or None when there is nothing to change."""
    if new in (None, ''):
        return None
    od, nd = _dec(old), _dec(new)
    if od is not None and nd is not None:
        if od == nd:
            return None
    elif str(old or '').strip() == str(new or '').strip():
        return None
    return {'old': '' if old in (None, '') else str(old), 'new': str(new)}


# ── matching ──────────────────────────────────────────────────────────────

LINKED_SCORE = 9.99   # a person said "this bill item is that receipt line"


def _parse_links(links) -> Dict[int, tuple]:
    """{"0": "packing:<uuid>"} → {0: ('packing', '<uuid>')}; junk is ignored."""
    out = {}
    for k, v in (links or {}).items():
        try:
            idx = int(k)
        except (TypeError, ValueError):
            continue
        kind, _, pk = str(v or '').partition(':')
        if kind in ('goods', 'packing') and pk:
            out[idx] = (kind, pk)
    return out


def _receipt_candidates(receipt):
    out = []
    for ln in receipt.receipt_lines.all():
        out.append({'kind': 'goods', 'line': ln, 'pk': str(ln.pk),
                    'name': _line_name(ln, 'goods'),
                    'pid': ln.product_id,
                    'hsn': (ln.hsn_code or '').strip(),
                    'qty': _dec(ln.quantity_received)})
    for ln in receipt.packing_materials.all():
        out.append({'kind': 'packing', 'line': ln, 'pk': str(ln.pk),
                    'name': _line_name(ln, 'packing'),
                    'pid': ln.packaging_sku_id,
                    'hsn': (ln.hsn_code or '').strip(),
                    'qty': _dec(ln.quantity)})
    return out


def _match_items(receipt, items: List[Dict[str, Any]], links=None):
    """Greedy best-first match of extracted items onto receipt lines.

    Lines a person linked by hand (`links`, {item index: "kind:line id"}) are
    placed first. The rest: name similarity, with bonuses for an equal HSN, a
    close invoice quantity and a name this vendor's bills were matched to
    before. Returns (matches, unmatched_items):
    matches = [(item, kind, line, score)].
    """
    from .product_alias import remembered_product_id
    candidates = _receipt_candidates(receipt)

    used_items, used_lines, matches = set(), set(), []
    for idx, (kind, pk) in _parse_links(links).items():
        if not 0 <= idx < len(items) or idx in used_items:
            continue
        c = next((c for c in candidates if c['kind'] == kind and c['pk'] == pk
                  and id(c['line']) not in used_lines), None)
        if c is None:
            continue
        used_items.add(idx)
        used_lines.add(id(c['line']))
        matches.append((items[idx], c['kind'], c['line'], LINKED_SCORE))

    scored = []
    for idx, it in enumerate(items):
        if idx in used_items:
            continue
        iname = (it.get('product_name') or '').strip()
        ihsn = str(it.get('hsn') or '').strip()
        iqty = _dec(it.get('quantity'))
        # A name this vendor's bills were matched to before beats any fuzzy guess.
        mapped = remembered_product_id(receipt.vendor_id, iname)
        for c in candidates:
            s = _dice(iname, c['name'])
            if mapped and c['pid'] == mapped:
                s += 1.0
            if ihsn and c['hsn'] and ihsn == c['hsn']:
                s += 0.2
            if iqty is not None and c['qty']:
                try:
                    if abs(iqty - c['qty']) / c['qty'] <= Decimal('0.02'):
                        s += 0.25
                except (InvalidOperation, ZeroDivisionError):
                    pass
            scored.append((s, idx, c))

    scored.sort(key=lambda t: -t[0])
    for s, idx, c in scored:
        if s < 0.45:
            break
        if idx in used_items or id(c['line']) in used_lines:
            continue
        used_items.add(idx)
        used_lines.add(id(c['line']))
        matches.append((items[idx], c['kind'], c['line'], round(s, 2)))
    unmatched = [it for i, it in enumerate(items) if i not in used_items]
    return matches, unmatched


# ── additions (bill items the receipt has no line for) ────────────────────

ADD_MIN_SCORE = 0.6

_UOM_ALIASES = {
    'nos': 'NOS', 'no': 'NOS', "no's": 'NOS', 'no.s': 'NOS', 'numbers': 'NOS',
    'pcs': 'PCS', 'pc': 'PCS', 'pieces': 'PCS', 'piece': 'PCS',
    'kg': 'KG', 'kgs': 'KG', 'kilogram': 'KG', 'kilograms': 'KG',
    'ltr': 'LTR', 'ltrs': 'LTR', 'litre': 'LTR', 'litres': 'LTR', 'l': 'LTR',
    'set': 'SET', 'sets': 'SET', 'mt': 'MT', 'ton': 'MT', 'tons': 'MT',
}


def _norm_uom(u) -> str:
    s = str(u or '').strip()
    return _UOM_ALIASES.get(s.lower(), s.upper()[:10]) or 'NOS'


# ── billed in another unit (e.g. bags billed by weight, counted in pieces) ─

_UNIT_FAMILY = {
    'NOS': 'count', 'PCS': 'count', 'PC': 'count', 'NO': 'count', 'UNIT': 'count', 'UNITS': 'count',
    'KG': 'weight', 'G': 'weight', 'GM': 'weight', 'MT': 'weight', 'QTL': 'weight', 'TON': 'weight',
    'LTR': 'volume', 'L': 'volume', 'ML': 'volume', 'KL': 'volume',
}


def _billed_unit(it: Dict[str, Any], kind: str, line):
    """(billed qty, billed uom) when the bill uses another unit than the one
    the line was counted in — e.g. 204.6 KG of bags @ ₹210/kg against a
    receipt line of 9,232 NOS — else None.

    NOS and PCS are the same thing. When the unit is missing on one side,
    only a quantity gap of more than 25% says it was billed differently."""
    bq = _dec(it.get('quantity'))
    if not bq:
        return None
    raw_b = str(it.get('uom') or '').strip()
    raw_l = str(getattr(line, 'uom', '') or '').strip()
    bu = _norm_uom(raw_b) if raw_b else ''
    lu = _norm_uom(raw_l) if raw_l else ''
    if bu and lu:
        if bu == lu or (_UNIT_FAMILY.get(bu) == 'count' and _UNIT_FAMILY.get(lu) == 'count'):
            return None
        return bq, bu
    rq = _dec(line.quantity if kind == 'packing' else line.quantity_received)
    try:
        if rq and abs(bq - rq) / rq > Decimal('0.25'):
            return bq, bu
    except (InvalidOperation, ZeroDivisionError):
        pass
    return None


def _counted_qty(kind: str, line):
    """What the store counted on the line (stock keeps this)."""
    if kind == 'packing':
        return _dec(line.net_quantity) if line.net_quantity is not None else _dec(line.quantity)
    return _dec(line.quantity_received)


def _best_product(name: str):
    """(product or None if below threshold, score, closest product)."""
    from master.models import Product
    # Bills append size/spec text: "Label - Batch No Sticker (115 x 10 mm) Full
    # Size Gumming". Also score the bare name before the first bracket.
    names = {name, re.split(r'[(\[]', name, maxsplit=1)[0].strip()} - {''}
    best, best_s = None, 0.0
    for p in Product.objects.filter(is_active=True).only('id', 'product_name', 'goods_sub_type'):
        s = max(_dice(n, p.product_name) for n in names)
        if s > best_s:
            best, best_s = p, s
    return (best if best_s >= ADD_MIN_SCORE else None), round(best_s, 2), best


def _addition_kind(receipt, product) -> str:
    sub = (product.goods_sub_type or '').upper()
    if sub == 'PACKING_MATERIAL':
        return 'packing'
    if sub:
        return 'goods'
    has_goods = receipt.receipt_lines.exists()
    return 'packing' if (receipt.packing_materials.exists() and not has_goods) else 'goods'


# ── invoice charges (shipping / freight / packing …) ──────────────────────

def _clean_charges(raw) -> List[Dict[str, Any]]:
    out = []
    for c in raw or []:
        amt = _dec(c.get('amount')) if isinstance(c, dict) else None
        if not amt:
            continue
        gst = _dec(c.get('gst'))
        out.append({
            'type': str(c.get('type') or 'OTHER')[:20],
            'label': str(c.get('label') or '')[:60],
            'amount': float(amt),
            'gst': float(gst) if (gst is not None and _plausible_gst(gst)) else None,
        })
    return out


def _charges_text(charges) -> str:
    return '; '.join(
        f"{c['label'] or c['type'].title()} {_fmt(c['amount'])}"
        + (f" + GST {_fmt(c['gst'])}%" if c.get('gst') else '')
        for c in charges)


# ── validation (shown at the top of the confirm popup) ────────────────────

def _fmt(v) -> str:
    d = _dec(v)
    if d is None:
        return '-'
    s = f'{d:,.2f}'
    return s[:-3] if s.endswith('.00') else s


def _fmt_qty(v) -> str:
    """Quantities as printed on a bill: 204.6, 9,232 (no trailing zeros)."""
    d = _dec(v)
    if d is None:
        return '-'
    s = f'{d:,.4f}'.rstrip('0').rstrip('.')
    return s or '0'


def _build_checks(receipt, data, items, matches, additions, unmatched) -> List[Dict[str, str]]:
    """Plain-language checks of the bill against itself and the receipt.
    level: ok | warn | error. Advisory — they never block the confirm."""
    checks = []

    def add(code, level, message):
        checks.append({'code': code, 'level': level, 'message': message})

    add('items', 'error' if unmatched else ('warn' if additions else 'ok'),
        f'{len(items)} item(s) on the bill: {len(matches)} matched to this receipt, '
        f'{len(additions)} to add, {len(unmatched)} not in the product master.')

    bad, sub, expected = [], Decimal('0'), Decimal('0')
    for it in items:
        name = it.get('product_name') or 'Item'
        q, r, a = _dec(it.get('quantity')), _dec(it.get('rate')), _dec(it.get('amount'))
        if q and r is not None and a and abs(q * r - a) > max(Decimal('1'), a * Decimal('0.02')):
            bad.append(f'{name}: {_fmt(q)} × {_fmt(r)} = {_fmt(q * r)}, but the bill line says {_fmt(a)}')
        amt = a if a else ((q * r) if (q and r is not None) else Decimal('0'))
        sub += amt
        expected += amt * (1 + (_gst_total(it) or Decimal('0')) / 100)
    add('line_math', 'error' if bad else 'ok',
        '; '.join(bad) if bad else 'Every bill line adds up (qty × rate = amount).')

    charges = _clean_charges(data.get('charges'))
    ch_base = sum((Decimal(str(c['amount'])) for c in charges), Decimal('0'))
    ch_gst = sum((Decimal(str(c['amount'])) * Decimal(str(c['gst'] or 0)) / 100 for c in charges), Decimal('0'))
    goods_gst = expected - sub
    expected += ch_base + ch_gst
    sub_label = f'Lines {_fmt(sub)}' + (f' + charges {_fmt(ch_base)}' if charges else '')

    inv = _dec(data.get('invoice_amount'))
    has_gst = any(_gst_total(it) for it in items)
    if inv is None:
        add('total', 'warn', 'No invoice total could be read from the bill.')
    elif has_gst:
        diff = inv - expected
        if abs(diff) <= max(Decimal('2'), inv * Decimal('0.01')):
            add('total', 'ok', f'{sub_label} + GST {_fmt(goods_gst + ch_gst)} = {_fmt(expected)}, '
                               f'matches the invoice total {_fmt(inv)}.')
        elif diff > 0:
            add('total', 'warn', f'Invoice total {_fmt(inv)} is {_fmt(diff)} more than lines + GST '
                                 f'({_fmt(expected)}) — extra charges such as freight?')
        else:
            add('total', 'error', f'Lines + GST = {_fmt(expected)}, but the invoice total is {_fmt(inv)} '
                                  f'(off by {_fmt(-diff)}). A rate or amount was probably misread.')
    else:
        if inv < (sub + ch_base) * Decimal('0.99'):
            add('total', 'error', f'{sub_label} add up to {_fmt(sub + ch_base)}, more than the invoice '
                                  f'total {_fmt(inv)}.')
        else:
            add('total', 'warn', f'{sub_label}, invoice total {_fmt(inv)} — GST % not read, '
                                 f'so the tax can\'t be verified.')
    if charges:
        add('charges', 'ok', f'Extra charges on the bill: {_charges_text(charges)}. Saved on the receipt '
                             f'and pre-filled in the bill\'s Additional Charges.')

    diffs, other_unit = [], []
    for it, kind, line, _s in matches:
        rq = line.quantity if kind == 'packing' else line.quantity_received
        bq = _dec(it.get('quantity'))
        billed = _billed_unit(it, kind, line)
        if billed:
            other_unit.append(f'{_line_name(line, kind)}: billed {_fmt_qty(billed[0])} {billed[1] or "(unit not read)"}, '
                              f'counted {_fmt_qty(_counted_qty(kind, line))} {line.uom}')
            continue
        if rq is not None and bq is not None and _dec(rq) != bq:
            diffs.append(f'{_line_name(line, kind)}: received {_fmt(rq)}, billed {_fmt(bq)}')
    add('qty', 'warn' if diffs else 'ok',
        '; '.join(diffs) if diffs else 'Received qty matches the billed qty on every matched line.')
    if other_unit:
        add('billed_unit', 'warn' if any('(unit not read)' in x for x in other_unit) else 'ok',
            'Billed in another unit — stock keeps the counted quantity, the bill uses the billed one: '
            + '; '.join(other_unit) + '.')

    old = _dec(getattr(receipt, 'invoice_amount', None))
    if inv is not None:
        if old and inv < old - 1:
            add('invoice_amount', 'warn', f'Bill total {_fmt(inv)} is LOWER than the {_fmt(old)} already on '
                                          f'this receipt — check it is not the sub-total.')
        else:
            add('invoice_amount', 'ok', f'Invoice total {_fmt(inv)}.')

    impossible = [f"{it.get('product_name') or 'Item'} ({_fmt(_gst_total(it))}%)" for it in items
                  if not all(_plausible_gst(it.get(k)) for k in ('cgst', 'sgst', 'igst', 'tax'))]
    missing = [it.get('product_name') or 'Item' for it in items if not _gst_total(it)]
    if impossible:
        add('gst', 'error', f'GST % looks like a rupee amount, not a rate: {", ".join(impossible)}. '
                            f'It will not be saved — check the GST columns on the bill.')
    else:
        add('gst', 'warn' if missing else 'ok',
            f'No GST % read for: {", ".join(missing)}.' if missing else 'GST % read on every line.')
    return checks


# ── plan ──────────────────────────────────────────────────────────────────

RECEIPT_LINE_FIELDS = (
    # (line attr, extraction key resolver)
    ('rate', lambda it: it.get('rate')),
    ('hsn_code', lambda it: it.get('hsn')),
    ('cgst_percentage', lambda it: it.get('cgst')),
    ('sgst_percentage', lambda it: it.get('sgst')),
    ('igst_percentage', lambda it: it.get('igst')),
    ('gst_percentage', _gst_total),
)


def _vendor_credit_days(vendor) -> Optional[int]:
    """Credit days from the vendor master (custom days, else digits in the
    payment-terms code, e.g. NET_30 → 30)."""
    if vendor is None:
        return None
    days = getattr(vendor, 'custom_payment_days', None)
    if days:
        try:
            return int(days)
        except (TypeError, ValueError):
            pass
    m = re.search(r'(\d+)', str(getattr(vendor, 'payment_terms', '') or ''))
    return int(m.group(1)) if m else None


def build_plan(receipt, data: Dict[str, Any], links=None) -> Dict[str, Any]:
    """`links`: {bill item index: "goods|packing:<line id>"} — bill items a
    person tied to a receipt line in the popup ("This is: 5 kg liner cover")."""
    items = list(data.get('items') or [])
    matches, unmatched = _match_items(receipt, items, links)

    header = {}
    for field, key in (('invoice_no', 'invoice_no'),
                       ('invoice_date', 'invoice_date'),
                       ('invoice_amount', 'invoice_amount')):
        ch = _diff(getattr(receipt, field, None), data.get(key))
        if ch:
            header[field] = ch
    charges = _clean_charges(data.get('charges'))
    old_charges = _clean_charges(getattr(receipt, 'invoice_charges', None))
    if charges and charges != old_charges:
        header['invoice_charges'] = {'old': _charges_text(old_charges) or '',
                                     'new': _charges_text(charges)}
    # Freight billed on the vendor invoice: the bill is also the transport
    # document — fill the receipt's BLANK vehicle no / transporter from it
    # (never overwrite what the gate entered).
    if any(_is_freight_charge(c) for c in charges):
        veh = str(data.get('vehicle_no') or '').strip()[:50]
        if veh and not (receipt.vehicle_number or '').strip():
            header['vehicle_number'] = {'old': '', 'new': veh}
        if not (receipt.transporter_name or '').strip():
            header['transporter_name'] = {'old': '', 'new': 'On bill'}

    lines = []
    for it, kind, line, score in matches:
        changes = {}
        for attr, resolver in RECEIPT_LINE_FIELDS:
            new = resolver(it)
            if attr.endswith('percentage') and not _plausible_gst(new):
                continue
            ch = _diff(getattr(line, attr, None), new)
            if ch:
                changes[attr] = ch
        entry = {
            'kind': kind,
            'id': str(line.pk),
            'name': _line_name(line, kind) or (it.get('product_name') or ''),
            'bill_name': it.get('product_name') or '',
            'match_score': score,
            'linked': score >= LINKED_SCORE,
            'changes': changes,
        }
        # Billed in another unit: keep the counted quantity (stock), record the
        # billed quantity + unit so the Bill comes out as the invoice does.
        billed = _billed_unit(it, kind, line)
        if billed:
            bq, bu = billed
            for attr, new in (('invoice_quantity', bq), ('invoice_uom', bu)):
                ch = _diff(getattr(line, attr, None), new)
                if ch:
                    changes[attr] = ch
            counted = _counted_qty(kind, line)
            entry['billed_unit'] = {
                'qty': str(bq), 'uom': bu, 'counted': str(counted or ''), 'counted_uom': line.uom or '',
                'note': (f'Billed {_fmt_qty(bq)} {bu or "(unit not read — check the bill line)"}'
                         f'{" @ " + _fmt(it.get("rate")) if it.get("rate") not in (None, "") else ""}; '
                         f'counted {_fmt_qty(counted)} {line.uom}. Stock keeps {_fmt_qty(counted)} {line.uom}; '
                         f'the bill uses {_fmt_qty(bq)} {bu or line.uom}.'),
            }
        # Surface the PO-rate flag the save() will set, so the popup warns.
        new_rate = _dec((changes.get('rate') or {}).get('new'))
        if new_rate is not None and getattr(line, 'po_line_id', None):
            po_price = getattr(getattr(line, 'po_line', None), 'unit_price', None)
            if po_price is not None and new_rate != po_price:
                entry['po_rate_changed'] = True
                entry['po_rate'] = str(po_price)
        if changes or entry['linked']:
            lines.append(entry)

    # Linked bills — ALWAYS updated on apply (explicit business decision).
    bills = []
    inv_no = data.get('invoice_no') or ''
    inv_date = data.get('invoice_date') or ''
    line_rate_by_pk = {}
    for it, kind, line, _s in matches:
        r = _dec(it.get('rate'))
        if r is not None:
            key = ('P', getattr(line, 'packaging_sku_id', None)) if kind == 'packing' \
                else ('G', getattr(line, 'product_id', None))
            line_rate_by_pk[key] = (it, line, kind)
    for bill in receipt.vendor_bills.filter(is_active=True):
        bchanges = {}
        ch = _diff(bill.vendor_invoice_no, inv_no)
        if ch:
            bchanges['vendor_invoice_no'] = ch
        ch = _diff(str(bill.bill_date or ''), inv_date)
        if ch:
            bchanges['bill_date'] = ch
            days = _vendor_credit_days(bill.vendor)
            if days is not None:
                from datetime import date, timedelta
                try:
                    y, m, d = (int(x) for x in inv_date.split('-'))
                    bchanges['due_date'] = {
                        'old': str(bill.due_date or ''),
                        'new': str(date(y, m, d) + timedelta(days=days)),
                    }
                except (ValueError, TypeError):
                    pass
        blines = []
        for bl in bill.bill_lines.all():
            hit = (line_rate_by_pk.get(('G', bl.product_id))
                   or line_rate_by_pk.get(('P', bl.product_id)))
            if not hit:
                continue
            it, rline, rkind = hit
            lch = {}
            # Billed in another unit: the bill line must carry the BILLED qty
            # and unit with the rate, or 9,232 NOS x Rs.210/kg would be billed.
            billed = _billed_unit(it, rkind, rline)
            if billed:
                ch = _diff(bl.quantity, billed[0])
                if ch:
                    lch['quantity'] = ch
                if billed[1]:
                    ch = _diff(bl.uom, billed[1])
                    if ch:
                        lch['uom'] = ch
            for attr, src in (('rate', it.get('rate')),
                              ('hsn_code', it.get('hsn')),
                              ('cgst_percent', it.get('cgst')),
                              ('sgst_percent', it.get('sgst')),
                              ('igst_percent', it.get('igst'))):
                if attr.endswith('_percent') and not _plausible_gst(src):
                    continue
                ch = _diff(getattr(bl, attr, None), src)
                if ch:
                    lch[attr] = ch
            if lch:
                blines.append({'id': str(bl.pk),
                               'name': bl.description or _line_name(rline, 'goods'),
                               'changes': lch})
        if bchanges or blines:
            bills.append({'id': str(bill.pk), 'bill_no': bill.bill_no,
                          'status': bill.status,
                          'changes': bchanges, 'lines': blines})

    # Bill items with no receipt line: offer them as new lines when a master
    # product matches. Keyed by item index — the apply step re-derives the
    # plan from the same echoed extraction, so the keys line up.
    additions, still_unmatched = [], []
    for idx, it in enumerate(items):
        if not any(it is u for u in unmatched):
            continue
        name = it.get('product_name') or ''
        from .product_alias import remembered_product_id
        from master.models import Product
        mapped_id = remembered_product_id(receipt.vendor_id, name) if name else None
        mapped = Product.objects.filter(pk=mapped_id, is_active=True).first() if mapped_id else None
        if mapped:
            product, score, closest = mapped, 1.0, mapped
        else:
            product, score, closest = _best_product(name) if name else (None, 0.0, None)
        if product is None or _dec(it.get('quantity')) in (None, Decimal('0')):
            still_unmatched.append({
                'idx': idx,
                'name': name or '(unnamed)', 'qty': it.get('quantity'), 'rate': it.get('rate'),
                'uom': str(it.get('uom') or ''),
                'closest': closest.product_name if closest else '',
                'closest_score': score,
            })
            continue
        gst = _gst_total(it)
        additions.append({
            'key': f'i{idx}',
            'name': name,
            'product_id': str(product.id),
            'product_name': product.product_name,
            'match_score': score,
            'kind': _addition_kind(receipt, product),
            'qty': it.get('quantity'),
            'uom': _norm_uom(it.get('uom')),
            'rate': it.get('rate'),
            'hsn': str(it.get('hsn') or ''),
            'cgst': it.get('cgst'), 'sgst': it.get('sgst'), 'igst': it.get('igst'),
            'gst': str(gst) if gst is not None else None,
        })

    # Receipt lines nothing on the bill matched yet — what a "Not matched" bill
    # item can be tied to by hand ("This is: …").
    taken = {(k, str(line.pk)) for _it, k, line, _s in matches}
    link_options = [{
        'value': f"{c['kind']}:{c['pk']}", 'label': c['name'] or '(no name)',
        'kind': c['kind'], 'qty': str(c['qty'] or ''), 'uom': c['line'].uom or '',
    } for c in _receipt_candidates(receipt) if (c['kind'], c['pk']) not in taken]

    return {
        'checks': _build_checks(receipt, data, items, matches, additions, still_unmatched),
        'header': header,
        'lines': lines,
        'additions': additions,
        'unmatched': still_unmatched,
        'link_options': link_options,
        'links': {str(k): f'{v[0]}:{v[1]}' for k, v in _parse_links(links).items()},
        'bills': bills,
        'matched_count': len(matches),
    }


# ── apply ─────────────────────────────────────────────────────────────────

@transaction.atomic
def apply_plan(receipt, data: Dict[str, Any], user, add_keys=None, links=None) -> Dict[str, Any]:
    """Re-derive the plan from the extraction payload server-side and write
    it. `add_keys` lists the additions the operator ticked; only those are
    created. `links` are the bill items the operator tied to receipt lines.
    Returns the plan that was applied."""
    plan = build_plan(receipt, data, links)

    # Receipt header (invoice_charges carries display text in the plan; the
    # real list comes from the extraction).
    for field, ch in plan['header'].items():
        if field == 'invoice_charges':
            receipt.invoice_charges = _clean_charges(data.get('charges'))
        else:
            setattr(receipt, field, ch['new'])
    if plan['header']:
        receipt.save()
    if {'invoice_charges', 'vehicle_number', 'transporter_name'} & set(plan['header']):
        from .invoice_freight import sync_receipt_invoice_freight
        sync_receipt_invoice_freight(receipt, user)

    # Receipt / packing lines — go through each line's save() so the
    # PO-rate-changed and deviation flags recompute server-side.
    from .models import ReceiptLine, PackingMaterialLine
    model_by_kind = {'goods': ReceiptLine, 'packing': PackingMaterialLine}
    for entry in plan['lines']:
        model = model_by_kind[entry['kind']]
        line = model.objects.get(pk=entry['id'])
        for attr, ch in entry['changes'].items():
            val = ch['new']
            if attr in ('rate', 'gst_percentage', 'cgst_percentage',
                        'sgst_percentage', 'igst_percentage', 'invoice_quantity'):
                val = _dec(val)
            setattr(line, attr, val)
        line.save()

    # New lines for bill items the receipt never had (only the ticked ones).
    # Bills are NOT changed for these — a bill line needs its own review.
    keys = set(add_keys or [])
    picked = [a for a in plan['additions'] if a['key'] in keys]
    if picked:
        from master.models import Product
        godown = {
            'goods': next((l.godown_location_id for l in receipt.receipt_lines.all()
                           if l.godown_location_id), None),
            'packing': next((l.godown_location_id for l in receipt.packing_materials.all()
                             if l.godown_location_id), None),
        }
        next_no = max([l.line_no or 0 for l in receipt.receipt_lines.all()] + [0]) + 1
        for a in picked:
            product = Product.objects.get(pk=a['product_id'])
            pct = lambda v: _dec(v) if _plausible_gst(v) else None
            common = {
                'uom': a['uom'], 'rate': _dec(a['rate']), 'hsn_code': a['hsn'][:20],
                'cgst_percentage': pct(a['cgst']), 'sgst_percentage': pct(a['sgst']),
                'igst_percentage': pct(a['igst']), 'gst_percentage': pct(a['gst']),
                'godown_location_id': godown[a['kind']] or godown['goods'] or godown['packing'],
                'remarks': f"Added from invoice {data.get('invoice_no') or ''}".strip(),
            }
            if a['kind'] == 'packing':
                PackingMaterialLine.objects.create(
                    receipt=receipt, packaging_sku=product, quantity=_dec(a['qty']),
                    condition='NEW', **common)
            else:
                ReceiptLine.objects.create(
                    receipt=receipt, product=product, line_no=next_no,
                    quantity_received=_dec(a['qty']),
                    category=(product.goods_sub_type or '')[:80], **common)
                next_no += 1
    plan['added_count'] = len(picked)

    # Learn this vendor's wording from what the operator just confirmed: every
    # matched bill line and every added line becomes a remembered name.
    from .product_alias import remember
    learned, _unmatched = _match_items(receipt, list(data.get('items') or []), links)
    for it, kind, line, _s in learned:
        pid = line.packaging_sku_id if kind == 'packing' else line.product_id
        remember(receipt.vendor_id, it.get('product_name'), pid, user)
    for a in picked:
        remember(receipt.vendor_id, a['name'], a['product_id'], user)

    # Linked bills — delta-update totals so unrelated charges survive.
    from .models import VendorBill, VendorBillLine
    for bentry in plan['bills']:
        bill = VendorBill.objects.get(pk=bentry['id'])
        for field, ch in bentry['changes'].items():
            setattr(bill, field, ch['new'] or None)
        old_sub = bill.subtotal or Decimal('0')
        old_tax = bill.tax_amount or Decimal('0')
        for lentry in bentry['lines']:
            bl = VendorBillLine.objects.get(pk=lentry['id'])
            for attr, ch in lentry['changes'].items():
                val = ch['new']
                if attr in ('rate', 'cgst_percent', 'sgst_percent', 'igst_percent', 'quantity'):
                    val = _dec(val)
                setattr(bl, attr, val)
            rate = bl.rate or Decimal('0')
            qty = bl.quantity or Decimal('0')
            disc = bl.discount_percent or Decimal('0')
            bl.amount = (qty * rate * (1 - disc / 100)).quantize(Decimal('0.01'))
            bl.save()  # syncs tax_percent from the split
        # Recompute GST splits + subtotal from ALL lines, then delta the total.
        agg = {'sub': Decimal('0'), 'cgst': Decimal('0'),
               'sgst': Decimal('0'), 'igst': Decimal('0')}
        for bl in bill.bill_lines.all():
            amt = bl.amount or Decimal('0')
            agg['sub'] += amt
            agg['cgst'] += amt * (bl.cgst_percent or 0) / 100
            agg['sgst'] += amt * (bl.sgst_percent or 0) / 100
            agg['igst'] += amt * (bl.igst_percent or 0) / 100
        new_tax = (agg['cgst'] + agg['sgst'] + agg['igst']).quantize(Decimal('0.01'))
        if new_tax or agg['sub'] != old_sub:
            bill.subtotal = agg['sub'].quantize(Decimal('0.01'))
            bill.cgst_amount = agg['cgst'].quantize(Decimal('0.01'))
            bill.sgst_amount = agg['sgst'].quantize(Decimal('0.01'))
            bill.igst_amount = agg['igst'].quantize(Decimal('0.01'))
            if new_tax:
                bill.tax_amount = new_tax
            bill.total_amount = (bill.total_amount or Decimal('0')) \
                + (bill.subtotal - old_sub) + ((bill.tax_amount or Decimal('0')) - old_tax)
        bill.save()

        try:
            from common.audit import audit_event
            audit_event(user=user, module='Vendor Bill', action='EDIT', record=bill,
                        details=f'Updated from invoice repair of {receipt.receipt_advice_no}.')
        except Exception:  # noqa: BLE001
            pass

    try:
        from common.audit import audit_event
        n_lines = len(plan['lines'])
        audit_event(user=user, module='Receipt Advice', action='EDIT', record=receipt,
                    details=(f'Invoice repair applied: {n_lines} line(s) updated, '
                             f"{plan['added_count']} line(s) added, "
                             f"{len(plan['bills'])} bill(s) synced, "
                             f"invoice {data.get('invoice_no') or '-'}"))
    except Exception:  # noqa: BLE001
        pass

    return plan
