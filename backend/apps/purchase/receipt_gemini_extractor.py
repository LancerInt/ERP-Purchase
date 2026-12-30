"""Gemini-based document extractor for Purchase → Receipt Advice Auto-Fill.

Same pattern as quote_gemini_extractor: matches the user-validated Python
script (model ``gemini-2.5-flash-lite``, ``upload_file(path=…)``, no
``generation_config``). Prompt is invoice/DC/GRN-focused since receipts are
created against vendor invoices or delivery challans, not quotations.

Response contract (flat top-level, what the Receipt Advice form expects):
{
  "po_no":           "PO-2026-00199",
  "invoice_no":      "INV-12345",
  "vendor_name":     "Victory Cards",
  "receipt_date":    "YYYY-MM-DD",
  "driver_name":     "...",
  "vehicle_no":      "TN-30-A-1234",
  "lr_no":           "...",
  "transporter":     "Spicejet",
  "freight_terms":   "PAID" | "TO_PAY",
  "freight_value":   0,
  "advance_amount":  0,
  "remarks":         "...",
  "items": [{ product_name, product_code, batch_no, quantity, uom,
              rate, amount, godown, remarks }],
  "extraction_status": "success" | "partial" | "failed",
  "missing_fields":    [],
  "model_used":        "gemini-2.5-flash-lite",
  "attempts":          [{ model, status, response_preview, ... }],
  "warnings":          [],
  "raw_response":      "..."
}
"""

from __future__ import annotations

import logging
import mimetypes
import os
import re
import tempfile
from datetime import datetime
from typing import Any, Dict, List, Optional, Tuple
from common.ai_log import generate_logged

logger = logging.getLogger(__name__)


# ─── Schema ────────────────────────────────────────────────────────────────
HEADER_FIELDS: List[str] = [
    'po_no',
    'invoice_no',
    'invoice_date',
    'invoice_amount',
    'vendor_name',
    'receipt_date',
    'driver_name',
    'vehicle_no',
    'lr_no',
    'transporter',
    'freight_terms',
    'freight_value',
    'advance_amount',
    'remarks',
    # Added for Lancer AI's full-page check: lets the frontend verify the
    # SELECTED Vendor/Company/Warehouse against what the bill itself says,
    # not just the vendor NAME.
    'vendor_gstin',    # seller's own GSTIN — cross-checked against the selected Vendor master record
    'buyer_gstin',     # bill-to/consignee GSTIN — cross-checked against the selected Company
    'ship_to_city',    # consignee/ship-to city — cross-checked against the selected Warehouse
    'ship_to_state',
]
LINE_FIELDS: List[str] = [
    'product_name',
    'product_code',
    # HSN/SAC code as printed on the invoice line — kept separate from
    # product_code (the vendor's SKU) so the receipt/bill can carry it.
    'hsn',
    'batch_no',
    'quantity',
    'uom',
    'rate',
    # GST rate (%) for the line, captured as the split the invoice prints so
    # the Direct Receipt form can show CGST+SGST (intra-state) or IGST
    # (inter-state) separately. `tax` is the generic/combined GST % used when
    # the invoice prints a single GST figure.
    'igst',
    'cgst',
    'sgst',
    'tax',
    'amount',
    'godown',
    'remarks',
]
REQUIRED_FIELDS: List[str] = ['vendor_name', 'receipt_date']


EXTRACTION_PROMPT = """Read this vendor INVOICE / DELIVERY CHALLAN / GRN /
RECEIPT document carefully and extract EVERY field that is present. Do not
assume a fixed schema — capture whatever the document actually contains.

Output format (plain text, NO markdown, NO code fences, NO commentary):

=== HEADER FIELDS ===
<Every label/value pair found at the top of the document, one per line.>
Example:
PO No: PO-2026-00199
Invoice No: INV-12345
Invoice Date: 09-05-2026
Invoice Amount: 18500
Vendor: Victory Cards
Receipt Date: 10-05-2026
Vehicle No: TN-30-AB-1234
Driver Name: Suresh
Transporter: Spicejet
LR No: LR-44512
Freight Terms: Paid
Freight Value: 2500
Advance Amount: 5000
Vendor GSTIN: 33AAAFR6524Q1ZW
Buyer GSTIN: 33AAMCS0974N1ZT
Ship To City: Salem
Ship To State: Tamil Nadu
(include any other header field you find)

IMPORTANT — GSTIN DISAMBIGUATION (the document usually prints TWO GSTINs):
- The GSTIN printed near the SELLER's letterhead/company name/logo at the
  TOP of the document (the one issuing the invoice) → output as `Vendor GSTIN:`
- The GSTIN printed under "Buyer", "Bill To", or "Consignee" / "Ship To"
  (the one RECEIVING the goods) → output as `Buyer GSTIN:`
- Never output a bare, unqualified `GSTIN:` line — always attribute it to
  Vendor or Buyer based on which block it appears under.
- Also extract the city and state from the "Consignee"/"Ship To" address
  block (not the seller's address) as `Ship To City:` and `Ship To State:`.

IMPORTANT DATE DISAMBIGUATION:
- "Invoice Date" / "Bill Date" / "DC Date" / "GRN Date" → output as `Invoice Date:` (the vendor's bill date)
- "Received Date" / "Receipt Date" / a generic "Date:" stamped at the top → output as `Receipt Date:`
- If only ONE date is on the document, output it as `Invoice Date:` (we'll default Receipt Date to today)
- "Invoice Amount" / "Grand Total" / "Net Payable" / final total at the bottom → output as `Invoice Amount:`

=== LINE ITEMS ===
<For each product row, output one block. Include every column the table has.>
Example:
Item 1:
  Product: NEEM OIL
  SKU: 101
  HSN: 23069028
  Batch No: BTH-2026-04
  Quantity: 100
  UOM: KG
  Rate: 250
  IGST: 18
  Amount: 25000
  Godown: Main Godown
  (any other column the table has)

MULTI-SIZE / MULTI-VARIANT ROWS (common on handwritten invoices): one S.No
row often has ONE shared description and HSN but TWO OR MORE size/variant
lines stacked underneath it, each with its OWN Quantity, Rate and Amount
printed on its own line (often handwritten) right next to it. Treat EACH
size/variant as its OWN separate Item, repeating the shared product
description and HSN for each one, and taking that item's Quantity, Rate and
Amount ONLY from the numbers printed on that size's own line — never borrow a
number from a different size's row, and never leave a size's numbers blank
just because you already used some numbers for a different size above it.
Example — one printed row reads:
  "SACKS MADE OUT OF HDPE / PP WOVEN FABRIC    HSN 3923"
  "  SIZE: 24x42 (Blue)       2000   22.00   44000.00"
  "  SIZE: 22x32 (White)      2015   16.02   32280.30"
This is TWO items, not one and not three:
Item 1: Product: SACKS MADE OUT OF HDPE / PP WOVEN FABRIC — SIZE: 24x42 (Blue), HSN: 3923, Quantity: 2000, Rate: 22.00, Amount: 44000.00
Item 2: Product: SACKS MADE OUT OF HDPE / PP WOVEN FABRIC — SIZE: 22x32 (White), HSN: 3923, Quantity: 2015, Rate: 16.02, Amount: 32280.30
Each item carries its own matched Quantity/Rate/Amount triple from its own
row — never output an item with a Quantity but no Rate/Amount, or vice versa,
when its own row clearly has all three.

GST / TAX RATE PER LINE (important — the receipt needs the GST % on every row):
- Output rates as percentage numbers only (e.g. `18`), never the rupee tax amount.
- Inter-state invoice (IGST): output `IGST: 18`.
- Intra-state invoice (CGST + SGST): output BOTH `CGST: 9` and `SGST: 9` separately.
- "Integrated Tax" on the line table or in the totals means IGST — output
  `IGST: <rate>` for each item from its Rate % column.
- If the invoice prints a single combined GST figure, output `GST: 18`.
- If GST is shown once for the whole invoice, apply that same rate to every line.

=== TOTALS ===
<Subtotal, Tax, Grand Total — every total/summary on the document.
ALWAYS output the final payable as `Invoice Amount:` (the grand total incl. tax).>

=== OTHER ===
<Anything else: bank details, terms & conditions, notes>

RULES:
- Extract every visible field. Do not skip a field just because it doesn't fit a slot.
- Do not invent fields. No "N/A" placeholders for fields not on the document.
- Monetary values as plain numbers (no commas, no currency symbols).
- Quantities as plain numbers (strip "kg", "nos" etc., put them in UOM).
- Dates as printed; the parser will normalize them.
- Vendor: use the COMPANY NAME (e.g. "Victory Cards", "Rathi Steel"), NOT the GSTIN/tax number (e.g. 33AAAFR6524Q1ZW). The GSTIN is a 15-character alphanumeric tax ID — never output it as the vendor name.
- Invoice No is the bill's own number (often contains / or letters, e.g. AC/26-27/3819). NEVER output the E-Way Bill No, IRN, Ack No or Order/PO No as the Invoice No.
- Columns split into Rupees | Paise boxes (e.g. Rate printed as `0 | 47`) are ONE number: 0.47. Join them.
- Rate is the per-unit price column. NEVER put a tax amount, taxable value or line total into Rate.
- Amount is the TAXABLE value of the line (before GST). If the table has both "Taxable Value" and a
  "Total" (incl. tax) column, use Taxable Value.
- CGST / SGST / IGST on a line are the RATE % (e.g. 2.5), never the rupee tax amount next to it.
- Extra charges (Shipping, Freight, Packing & Forwarding, Loading, Courier, Insurance) are NOT line
  items. Put each in === TOTALS === as `<name>: <amount> (GST <rate>%)`, e.g. `Shipping charge: 3500 (GST 18%)`.
  Rate is always a SMALL number (price of ONE unit); Amount/Total is the LARGE
  number (Rate × Quantity). Example: Quantity 5000, Rate 114.09, Amount
  5,70,450 — output `Rate: 114.09`, NOT `Rate: 570450`. If you are not
  certain which column is the per-unit price, divide the line's Amount by
  its Quantity yourself and output that as Rate.
- Return ONLY the formatted text above.
"""


# ─── Helpers ───────────────────────────────────────────────────────────────

def _guess_mime(filename: str) -> str:
    ext = (filename.rsplit('.', 1)[-1] or '').lower()
    by_ext = {
        'pdf': 'application/pdf',
        'png': 'image/png',
        'jpg': 'image/jpeg',
        'jpeg': 'image/jpeg',
        'webp': 'image/webp',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xls': 'application/vnd.ms-excel',
        'csv': 'text/csv',
        'txt': 'text/plain',
    }
    return by_ext.get(ext) or mimetypes.guess_type(filename)[0] or 'application/octet-stream'


def _coerce_number(v: Any) -> Optional[float]:
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s:
        return None
    cleaned = re.sub(r'[^\d.\-]', '', s.replace(',', ''))
    try:
        return float(cleaned) if cleaned not in ('', '-', '.', '-.') else None
    except (TypeError, ValueError):
        return None


_DATE_FORMATS = [
    '%Y-%m-%d',
    '%d-%m-%Y', '%d/%m/%Y', '%d.%m.%Y',
    # 2-digit year, numeric-only — common on handwritten/small-vendor
    # invoices (e.g. "14.12.26" for 14 Dec 2026).
    '%d-%m-%y', '%d/%m/%y', '%d.%m.%y',
    '%d-%b-%Y', '%d-%B-%Y', '%d %b %Y', '%d %B %Y',
    '%b %d, %Y', '%B %d, %Y',
    '%d-%b-%y', '%d-%B-%y',
    '%m/%d/%Y',
]


def _coerce_date(v: Any) -> str:
    if not v:
        return ''
    s = str(v).strip()
    if not s:
        return ''
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', s):
        return s
    for fmt in _DATE_FORMATS:
        try:
            return datetime.strptime(s, fmt).date().isoformat()
        except ValueError:
            continue
    m = re.match(r'(\d{1,2}[-/.\s]\w{2,9}[-/.\s]\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})', s)
    if m:
        for fmt in _DATE_FORMATS:
            try:
                return datetime.strptime(m.group(1), fmt).date().isoformat()
            except ValueError:
                continue
    return ''


# Label → schema field. Order matters: more specific phrases first.
# Invoice fields are distinct from receipt fields:
#   invoice_*  = what the vendor printed on the bill (their dating / numbering)
#   receipt_*  = when WE received the goods (our internal record)
# The Direct Receipt UI exposes invoice_no / invoice_date / invoice_amount as
# separate fields so this mapping must keep them separate too — previously
# "invoice date" was lumped into receipt_date which clobbered the UI field.
LABEL_TO_FIELD: List[Tuple[List[str], str]] = [
    (['po no', 'po number', 'purchase order no', 'po reference', 'order no', 'against po'], 'po_no'),
    (['hsn code', 'hsn', 'hsn sac', 'hsn/sac', 'sac code'], 'invoice_hsn'),
    (['invoice no', 'invoice number', 'bill no', 'bill number', 'gst invoice', 'tax invoice', 'dc no', 'delivery challan', 'dc number', 'grn no'], 'invoice_no'),
    (['invoice date', 'bill date', 'dc date', 'grn date', 'invoice dt', 'bill dt'], 'invoice_date'),
    (['invoice amount', 'invoice total', 'invoice value', 'bill amount', 'bill total', 'grand total', 'total amount', 'net payable', 'total invoice'], 'invoice_amount'),
    (['vendor', 'supplier', 'from', 'quoted by', 'company', 'issued by', 'seller', 'manufacturer'], 'vendor_name'),
    (['receipt date', 'received on', 'received date', 'document date', 'date', 'dated'], 'receipt_date'),
    (['driver name', 'driver'], 'driver_name'),
    (['vehicle no', 'vehicle number', 'lorry no', 'lorry number', 'truck no', 'truck number'], 'vehicle_no'),
    (['lr no', 'lr number', 'lr#', 'awb', 'consignment'], 'lr_no'),
    (['transporter', 'logistics partner', 'carrier'], 'transporter'),
    (['freight terms', 'freight'], 'freight_terms'),
    (['freight value', 'freight charges', 'freight amount'], 'freight_value'),
    (['advance amount', 'advance', 'advance paid'], 'advance_amount'),
    (['remarks', 'notes', 'comments', 'special instructions'], 'remarks'),
    (['vendor gstin', 'seller gstin', 'supplier gstin'], 'vendor_gstin'),
    (['buyer gstin', 'bill to gstin', 'consignee gstin', 'ship to gstin'], 'buyer_gstin'),
    (['ship to city', 'consignee city', 'delivery city'], 'ship_to_city'),
    (['ship to state', 'consignee state', 'delivery state'], 'ship_to_state'),
    # A bare, unqualified "GSTIN:" the model didn't attribute to Vendor/Buyer
    # per the prompt's instruction — safer to ignore than guess which party
    # it belongs to (same for other generic tax-id-ish labels).
    (['gstin', 'gst no', 'gst number', 'gst in', 'tax id', 'tin', 'pan', 'pan no'], '_ignore'),
]
LINE_LABEL_TO_FIELD: List[Tuple[List[str], str]] = [
    (['product', 'item', 'description', 'material', 'goods', 'particulars'], 'product_name'),
    (['hsn', 'hsn sac', 'hsn/sac', 'hsn code', 'sac', 'sac code', 'hsn sac code'], 'hsn'),
    (['sku', 'part no', 'part number', 'item code', 'product code', 'code', 'model', 'catalogue no', 'article'], 'product_code'),
    (['batch no', 'batch number', 'batch', 'lot no', 'lot number'], 'batch_no'),
    (['quantity', 'qty', 'nos', 'pcs', 'received qty', 'qty received'], 'quantity'),
    (['uom', 'unit', 'units', 'per'], 'uom'),
    (['rate', 'unit price', 'price', 'per unit', 'cost', 'mrp'], 'rate'),
    (['igst', 'igst %', 'igst rate'], 'igst'),
    (['cgst', 'cgst %', 'cgst rate'], 'cgst'),
    (['sgst', 'sgst %', 'sgst rate'], 'sgst'),
    (['gst', 'gst %', 'gst percent', 'gst rate', 'tax %', 'tax rate', 'gst percentage'], 'tax'),
    (['amount', 'total', 'line total', 'net amount', 'net value', 'subtotal'], 'amount'),
    (['godown', 'warehouse', 'location', 'storage'], 'godown'),
    (['remarks', 'notes'], 'remarks'),
]


def _match_label(label: str, table: List[Tuple[List[str], str]]) -> str:
    norm = re.sub(r'[^\w\s]', ' ', label.lower()).strip()
    norm = re.sub(r'\s+', ' ', norm)
    if not norm:
        return ''
    for keys, field in table:
        if norm in keys:
            return field
    for keys, field in table:
        for k in keys:
            if norm == k or norm.startswith(k + ' ') or norm.endswith(' ' + k) or k in norm:
                return field
    return ''


def _split_sections(text: str) -> Dict[str, str]:
    sections: Dict[str, str] = {}
    current = None
    buf: List[str] = []
    for line in text.splitlines():
        m = re.match(r'^\s*===\s*(.+?)\s*===\s*$', line)
        if m:
            if current is not None:
                sections[current] = '\n'.join(buf).strip()
            current = m.group(1).strip().upper()
            buf = []
        else:
            if current is None:
                current = 'HEADER FIELDS'
                buf = []
            buf.append(line)
    if current is not None:
        sections[current] = '\n'.join(buf).strip()
    return sections


def _parse_label_value_block(block: str) -> List[Tuple[str, str]]:
    pairs: List[Tuple[str, str]] = []
    for raw_line in block.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = re.match(r'^([^:]{1,80}?)\s*:\s*(.+)$', line)
        if m:
            pairs.append((m.group(1).strip(), m.group(2).strip()))
    return pairs


def _parse_items_block(block: str) -> List[Dict[str, Any]]:
    items: List[Dict[str, Any]] = []
    if not block.strip():
        return items

    blocks: List[str] = []
    cur: List[str] = []
    for line in block.splitlines():
        if re.match(r'^\s*Item\s+\d+\s*:\s*$', line, re.IGNORECASE):
            if cur:
                blocks.append('\n'.join(cur).strip())
                cur = []
        elif not line.strip():
            if cur:
                blocks.append('\n'.join(cur).strip())
                cur = []
        else:
            cur.append(line)
    if cur:
        blocks.append('\n'.join(cur).strip())

    numeric_keys = {'quantity', 'rate', 'amount', 'tax', 'igst', 'cgst', 'sgst'}
    for raw in blocks:
        if not raw:
            continue
        item: Dict[str, Any] = {f: '' if f not in numeric_keys else None for f in LINE_FIELDS}
        for label, value in _parse_label_value_block(raw):
            field = _match_label(label, LINE_LABEL_TO_FIELD)
            if not field:
                continue
            if field in numeric_keys:
                item[field] = _coerce_number(value)
            else:
                item[field] = value
        if any(v not in ('', None) for v in item.values()):
            items.append(item)
    return items


def _parse_plain_text_response(text: str) -> Dict[str, Any]:
    sections = _split_sections(text)
    header_block = sections.get('HEADER FIELDS', '') or sections.get('HEADER', '')
    items_block = sections.get('LINE ITEMS', '') or sections.get('ITEMS', '')

    parsed: Dict[str, Any] = {f: '' for f in HEADER_FIELDS}
    for label, value in _parse_label_value_block(header_block):
        field = _match_label(label, LABEL_TO_FIELD)
        if not field or field == '_ignore':
            continue
        if field in ('receipt_date', 'invoice_date'):
            # Only overwrite with a value that actually parses as a date.
            # Some documents print a compound label like "P.O No.& Date"
            # whose value is really a PO number ("TVP/296") — that label
            # still matches the date keyword group, but its value is not a
            # date, so falling back to the raw text (the old behaviour) let
            # garbage clobber a date already correctly read moments earlier.
            coerced = _coerce_date(value)
            if coerced:
                parsed[field] = coerced
        elif field in ('freight_value', 'advance_amount', 'invoice_amount'):
            n = _coerce_number(value)
            parsed[field] = n if n is not None else ''
        elif field == 'freight_terms':
            v = value.upper()
            if 'PAID' in v and 'TO' not in v:
                parsed[field] = 'PAID'
            elif 'TO PAY' in v or 'TO_PAY' in v:
                parsed[field] = 'TO_PAY'
            else:
                parsed[field] = value
        else:
            parsed[field] = value

    parsed['items'] = _parse_items_block(items_block)
    parsed['charges'] = _extract_charges(parsed, sections.get('TOTALS', '') + '\n' + sections.get('OTHER', ''))

    # Invoice Date fallback: some documents print only a bare "Date:" near
    # the invoice number (no "Invoice Date" label), which lands in
    # receipt_date instead. The prompt already asks Gemini to call a single
    # date on the document the Invoice Date, but not every document gets
    # that right — so when invoice_date is still empty and receipt_date was
    # captured, use it there too. Bill creation reads bill_date from
    # invoice_date, so leaving it blank here would silently default a bill
    # to today's entry date instead of the real invoice date.
    if not parsed.get('invoice_date') and parsed.get('receipt_date'):
        parsed['invoice_date'] = parsed['receipt_date']

    # Invoice-level GST rates. Many invoices print the rate ONCE (e.g.
    # "CGST 9%" / "SGST 9%" / "IGST 18%" in the totals area) rather than as a
    # per-line column. Capture those percentages from anywhere in the document
    # and apply them to any line that didn't carry its own rate, so the per-line
    # GST still fills. `\b...\b` keeps CGST/SGST/IGST from matching inside each
    # other or inside GSTIN, and the trailing `%` captures the RATE, not the
    # rupee tax amount.
    def _rate(label_pattern):
        # Up to 16 junk chars between the label and the rate so real-world
        # spellings all land: "CGST 9%", "CGST9 (9%)", "SGST 9 %: 1036.80",
        # "CGST 2,227.77 (9%)" (amount first, rate in parens), "I GST 5%".
        m = re.search(rf'{label_pattern}[^%\n]{{0,16}}?(\d+(?:\.\d+)?)\s*%',
                      text, re.IGNORECASE)
        return _coerce_number(m.group(1)) if m else None

    inv_cgst = _rate(r'\bC\s*GST')
    inv_sgst = _rate(r'\bS\s*GST')
    # "Integrated Tax" is IGST on many computer-generated invoices, and some
    # print it spaced out as "I GST".
    inv_igst = _rate(r'\bI\s*GST') or _rate(r'\bIntegrated\s*Tax')
    inv_gst = (_rate(r'(?<![A-Za-z])GST(?!IN)')
               if (inv_cgst is None and inv_sgst is None and inv_igst is None) else None)
    # CGST+SGST wins over IGST when BOTH a CGST% and an SGST% are found —
    # an invoice that explicitly prints both is unambiguously intra-state.
    # Some invoices ALSO print a template "IGST @ 5%: 0.00" line (a form
    # field left at its default, with a zero rupee amount, i.e. not actually
    # applicable) which would otherwise win by matching first.
    _prefer_cgst_sgst = inv_cgst is not None and inv_sgst is not None
    for it in parsed['items']:
        if any(it.get(k) not in (None, '') for k in ('igst', 'cgst', 'sgst', 'tax')):
            continue
        if _prefer_cgst_sgst:
            it['cgst'] = inv_cgst
            it['sgst'] = inv_sgst
        elif inv_igst is not None:
            it['igst'] = inv_igst
        elif inv_cgst is not None or inv_sgst is not None:
            if inv_cgst is not None:
                it['cgst'] = inv_cgst
            if inv_sgst is not None:
                it['sgst'] = inv_sgst
        elif inv_gst is not None:
            it['tax'] = inv_gst

    # Invoice-level HSN fallback — one HSN/SAC code printed once near the top
    # applies to every line that didn't carry its own.
    _invoice_hsn = str(parsed.get('invoice_hsn') or '').strip()
    if _invoice_hsn:
        for it in parsed['items']:
            if not str(it.get('hsn') or '').strip():
                it['hsn'] = _invoice_hsn

    _fix_gst_amount_as_rate(parsed['items'])

    mismatched = []
    for it in parsed['items']:
        # HSN ↔ SKU cross-fill: some invoices print only an HSN that Gemini
        # labels SKU (or vice versa). A pure 4–8 digit product_code is an HSN.
        code = str(it.get('product_code') or '').strip()
        hsn = str(it.get('hsn') or '').strip()
        if not hsn and re.fullmatch(r'\d{4,8}', code):
            it['hsn'] = code
        elif hsn and not code:
            # Preserve the pre-split behaviour where the HSN doubled as the
            # code used for product matching.
            it['product_code'] = hsn

        # Rate sanity: when Rupees|Paise columns or tax columns confuse the
        # model, rate or amount comes back 0/blank or wildly off. Lines where
        # rate×qty disagrees with amount by >2% are resolved together below,
        # against the invoice totals.
        try:
            q = float(it.get('quantity')) if it.get('quantity') not in (None, '') else None
            amt = float(it.get('amount')) if it.get('amount') not in (None, '') else None
            rt = float(it.get('rate')) if it.get('rate') not in (None, '') else None
        except (TypeError, ValueError):
            q = amt = rt = None
        if q and amt and q > 0:
            if not rt or abs(rt * q - amt) / amt > 0.02:
                mismatched.append((it, q, amt, rt))
        elif q and rt and q > 0 and amt is None:
            # Amount missing but rate and quantity are present — fill the
            # gap the other way round so downstream totals still work.
            it['amount'] = round(rt * q, 2)

    _reconcile_rate_vs_amount(parsed['items'], mismatched, parsed, text)

    # Invoice-No guard: e-invoices carry an E-Way Bill No (usually 12 digits)
    # that the model sometimes returns as the invoice number instead. Two
    # checks, from most to least reliable:
    #  1. The extracted invoice_no is IDENTICAL to a number explicitly
    #     labelled "E-Way Bill No" elsewhere on the document — the strongest
    #     possible signal, independent of digit count.
    #  2. The old heuristic: invoice_no is a 10-14 digit number and the
    #     document mentions "e-way" anywhere (covers layouts where the E-Way
    #     Bill No isn't labelled plainly enough for check 1 to match).
    # Either way, re-read the real invoice number from its own "Invoice No"
    # label; if that also comes back empty/identical, blank it out rather
    # than keep a confirmed-wrong value — the operator fills it in by hand.
    inv_no = str(parsed.get('invoice_no') or '').strip()
    eway_match = re.search(r'e[-\s]?way\s*bill\s*no\.?\s*:?\s*(\d{6,14})', text, re.IGNORECASE)
    eway_no = eway_match.group(1) if eway_match else None
    is_eway_mixup = (
        (eway_no is not None and inv_no.replace(' ', '') == eway_no)
        or (re.fullmatch(r'\d{10,14}', inv_no) and re.search(r'e[-\s]?way', text, re.IGNORECASE))
    )
    if inv_no and is_eway_mixup:
        # The document can mention "Invoice No" more than once (the header
        # field Gemini got wrong, then again in the printed body text) — walk
        # every match and take the first one that isn't just the same wrong
        # number repeated.
        candidate = ''
        for m in re.finditer(r'Invoice\s*No\.?\s*:?\s*([A-Za-z0-9][A-Za-z0-9/\-]{2,24})',
                              text, re.IGNORECASE):
            cand = m.group(1).strip()
            if cand and cand.lower() not in (inv_no.lower(), 'e') and cand != eway_no:
                candidate = cand
                break
        parsed['invoice_no'] = candidate

    # Grand Total correction: Gemini sometimes maps the "Invoice Amount"
    # header field to the FIRST total-looking line it sees (often SUB TOTAL,
    # before GST/round-off are added) rather than the actual final payable
    # figure, however that invoice happens to label it (Grand Total, Total,
    # G.Total, Net Payable, Amount Chargeable, Invoice Amount, …). The real
    # grand total is always the LARGEST number on a line mentioning one of
    # these words — always cross-check against that and prefer it whenever
    # it's bigger than what was parsed.
    #
    # Scanning every number in the whole "=== TOTALS ===" section (not just
    # keyword lines) was tried and reverted: an "HSN/SAC Summary" recap table
    # often sits in or near that section and repeats the HSN code itself as a
    # bare number, which can be LARGER than the real total and would win
    # max() — e.g. HSN 39233090 beating a real total of 238852.34. So this
    # stays restricted to lines that actually mention a total/payable word,
    # with an explicit guard below that never accepts a number matching one
    # of this invoice's own HSN codes or product codes, however it was found.
    _known_codes = {
        str(it.get('hsn') or '').strip() for it in parsed['items']
    } | {
        str(it.get('product_code') or '').strip() for it in parsed['items']
    }
    _known_codes.discard('')

    _totals_scan = []
    for ln in text.splitlines():
        if re.search(r'total|payable|chargeable|net\s*amount|invoice\s*amount', ln, re.IGNORECASE):
            for num in re.findall(r'\d[\d,]*\.?\d*', ln):
                cleaned = num.replace(',', '')
                if cleaned in _known_codes:
                    continue
                v = _coerce_number(cleaned)
                if v is not None:
                    _totals_scan.append(v)
    if _totals_scan:
        _scanned_max = max(_totals_scan)
        try:
            _cur_amt = float(parsed.get('invoice_amount'))
        except (TypeError, ValueError):
            _cur_amt = None
        if _cur_amt is None or _scanned_max > _cur_amt + 0.01:
            parsed['invoice_amount'] = _scanned_max

    # Invoice amount last resort when still empty (no total/payable line on
    # the document at all): reconstruct from the lines (amount or qty×rate,
    # plus each line's GST) — e.g. 24,000 + 9% + 9% = 28,320.
    if parsed.get('invoice_amount') in (None, ''):
        total = 0.0
        found = False
        for it in parsed['items']:
            amt = it.get('amount')
            if amt in (None, ''):
                q, r = it.get('quantity'), it.get('rate')
                amt = (q * r) if (q is not None and r is not None) else None
            if amt in (None, ''):
                continue
            found = True
            gst_pct = it.get('igst')
            if gst_pct in (None, ''):
                gst_pct = (it.get('cgst') or 0) + (it.get('sgst') or 0)
            if not gst_pct:
                gst_pct = it.get('tax') or 0
            total += float(amt) * (1 + float(gst_pct) / 100.0)
        if found and total > 0:
            parsed['invoice_amount'] = round(total, 2)

    # Tax-INCLUSIVE amount correction. On some invoices (e.g. a "Total" column
    # per line) the line amount already contains GST — detected when the line
    # amounts sum to the grand total ITSELF (base amounts would sum lower).
    # Deflate each line by its own GST so rate/amount are the base figures a
    # bill expects (e.g. 11,48,175 ÷ 1.05 = 10,93,500 → rate 45, not 47.25).
    def _line_gst_pct(it):
        g = it.get('igst')
        if g in (None, ''):
            g = (it.get('cgst') or 0) + (it.get('sgst') or 0)
        if not g:
            g = it.get('tax') or 0
        try:
            return float(g or 0)
        except (TypeError, ValueError):
            return 0.0

    _fix_rupee_paise_and_subtotal(parsed, text, _line_gst_pct)
    _derive_missing_gst(parsed, text, _line_gst_pct)
    _derive_charge_gst(parsed, _line_gst_pct)

    try:
        _inv_amt = float(parsed.get('invoice_amount'))
    except (TypeError, ValueError):
        _inv_amt = None
    if _inv_amt and parsed['items'] and any(_line_gst_pct(i) for i in parsed['items']):
        _amts = []
        for it in parsed['items']:
            try:
                _amts.append(float(it.get('amount')))
            except (TypeError, ValueError):
                _amts = None
                break
        if _amts and abs(sum(_amts) - _inv_amt) <= max(1.0, _inv_amt * 0.001):
            for it in parsed['items']:
                g = _line_gst_pct(it)
                try:
                    amt = float(it.get('amount'))
                except (TypeError, ValueError):
                    continue
                base = amt / (1 + g / 100.0)
                it['amount'] = round(base, 2)
                try:
                    q = float(it.get('quantity'))
                except (TypeError, ValueError):
                    q = None
                if q:
                    it['rate'] = round(base / q, 4)

    # The vendor name must be the supplier's COMPANY name. Gemini sometimes
    # grabs the GSTIN / PAN / e-mail line instead, or returns nothing. When the
    # value is junk (or empty), try to recover the supplier's name from the
    # letterhead at the TOP of the document (first match = supplier, above the
    # buyer), else blank so the vendor-mapping popup / manual pick takes over.
    vn = (parsed.get('vendor_name', '') or '').strip()
    u = vn.upper()
    looks_gstin = bool(re.match(r'^\d{2}[A-Z]{5}\d{4}[A-Z]\d[A-Z][A-Z\d]$', u))
    looks_pan = bool(re.match(r'^[A-Z]{5}\d{4}[A-Z]$', u))
    looks_email = '@' in vn
    if (not vn) or looks_gstin or looks_pan or looks_email:
        # Supplier letterhead sits at the top — search only the first lines so a
        # buyer/consignee name lower down isn't picked by mistake.
        head = '\n'.join(text.splitlines()[:18])
        m = re.search(
            r'(?im)^\s*([A-Z][A-Za-z0-9&.\-\' ]{2,70}?'
            r'(?:Private Limited|Pvt\.?\s*Ltd\.?|Limited|LLP|Enterprises|Industries|'
            r'Traders|Agencies|Agency|Packaging|Packs?|Labels?|Prints?|Printers|Mills|'
            r'Papers?|Polymers|Plastics|Textiles|Chemicals|Foods|Agro|Steels?|'
            r'Corporation|& Co\.?|Company|Co\.?))\s*$',
            head,
        )
        if m:
            parsed['vendor_name'] = m.group(1).strip()
        else:
            # The suffix-based regex only catches names ending in a legal
            # suffix (Private Limited, Enterprises, …). Many small vendors
            # print just a bare trade name as the letterhead — no suffix, no
            # ":" label at all (e.g. "SUPER SACKS" as the very first line of
            # the document) — which _parse_label_value_block silently drops
            # since it only captures "label: value" lines. Fall back to the
            # first short, plausible-looking line of the whole document.
            _generic_titles = {
                'TAX INVOICE', 'INVOICE', 'ORIGINAL', 'ORIGINAL FOR RECIPIENT',
                'GST INVOICE', 'DELIVERY CHALLAN', 'E-INVOICE', 'CASH MEMO',
                'PROFORMA INVOICE', 'BILL', 'RETAIL INVOICE', 'QUOTATION',
                'ESTIMATE', 'RECEIPT',
            }
            candidate = ''
            for ln in text.splitlines()[:6]:
                cand = ln.strip()
                if not cand or len(cand) > 45:
                    continue
                if cand.upper() in _generic_titles:
                    continue
                if re.search(r'\d{2}[A-Z]{5}\d{4}[A-Z]', cand.upper()):  # GSTIN-shaped
                    continue
                if '@' in cand or re.search(r'\d{6,}', cand):  # e-mail / phone / pincode run
                    continue
                if not re.match(r"^[A-Za-z][A-Za-z0-9&.,\-' ]{1,44}$", cand):
                    continue
                if sum(c.isalpha() for c in cand) < 3:
                    continue
                candidate = cand
                break
            parsed['vendor_name'] = candidate
    return parsed


GST_SLABS = (0.0, 0.1, 0.25, 1.5, 2.5, 3.0, 5.0, 6.0, 9.0, 12.0, 14.0, 18.0, 28.0)

# Invoice-level charges (not goods): keyword → AdditionalCharges type.
_CHARGE_KINDS = (
    (r'shipping', 'SHIPPING', None),
    (r'courier', 'COURIER', None),
    (r'packing\s*(?:&|and)\s*forwarding|forwarding|packing', 'PACKING', None),
    (r'loading|unloading|handling', 'HANDLING', None),
    (r'insurance', 'INSURANCE', None),
    (r'freight|transport(?:ation)?|cartage|delivery', 'OTHER', 'Freight'),
)
_CHARGE_WORD = r'(?:' + '|'.join(k for k, _t, _l in _CHARGE_KINDS) + r')'


def _charge_kind(name: str):
    for pat, typ, label in _CHARGE_KINDS:
        if re.search(pat, name, re.IGNORECASE):
            return typ, label
    return None, None


def _extract_charges(parsed: Dict[str, Any], totals_text: str) -> List[Dict[str, Any]]:
    """Shipping / freight / packing / loading / insurance charges on the bill.

    Two sources: lines in the TOTALS block ("Shipping charge: 3500 (GST18
    (18%))"), and item rows that are really a charge ("freight 1 x 6000") —
    those are moved out of items so they don't pose as goods."""
    charges = []

    keep = []
    whole = re.compile(rf'^\s*{_CHARGE_WORD}(?:\s*charges?)?\s*$', re.IGNORECASE)
    for it in parsed.get('items') or []:
        name = str(it.get('product_name') or '')
        if whole.match(name):
            typ, label = _charge_kind(name)
            try:
                amt = float(it.get('amount')) if it.get('amount') not in (None, '') else (
                    float(it.get('quantity') or 1) * float(it.get('rate')))
            except (TypeError, ValueError):
                amt = None
            if amt:
                g = it.get('igst')
                if g in (None, ''):
                    g = (it.get('cgst') or 0) + (it.get('sgst') or 0) or it.get('tax')
                charges.append({'type': typ, 'label': label or name.strip(),
                                'amount': round(amt, 2), 'gst': float(g) if g else None})
                continue
        keep.append(it)
    parsed['items'] = keep

    line_re = re.compile(rf'^\s*(?:add\s*:?\s*)?({_CHARGE_WORD}[^:\d(]*)', re.IGNORECASE)
    for ln in (totals_text or '').splitlines():
        if re.search(r'total', ln, re.IGNORECASE):
            continue
        m = line_re.match(ln)
        if not m:
            continue
        pct = re.search(r'(\d+(?:\.\d+)?)\s*%', ln)
        clean = re.sub(r'\d+(?:\.\d+)?\s*%|GST\s*\d+|SAC\s*:?\s*\d+', ' ', ln, flags=re.IGNORECASE)
        nums = [_coerce_number(n.replace(',', '')) for n in re.findall(r'\d[\d,]*\.?\d*', clean)]
        nums = [n for n in nums if n]
        if not nums:
            continue
        typ, label = _charge_kind(m.group(1))
        label = label or re.sub(r'\s+', ' ', m.group(1)).strip(' :-')
        amt = round(float(nums[-1]), 2)
        if any(c['type'] == typ and abs(c['amount'] - amt) < 0.01 for c in charges):
            continue
        charges.append({'type': typ, 'label': label, 'amount': amt,
                        'gst': float(pct.group(1)) if pct else None})
    return charges


def _derive_charge_gst(parsed: Dict[str, Any], gst_pct) -> None:
    """Fill a charge's missing GST % from what is left of the invoice total
    after goods + GST and the charge itself (78820.82 − 74690.81 − 3500 = 630
    → 18%). Only when exactly one charge lacks a rate and it lands on a slab."""
    charges = parsed.get('charges') or []
    open_ = [c for c in charges if c.get('gst') is None]
    if len(open_) != 1:
        return
    try:
        inv = float(parsed.get('invoice_amount'))
        goods = sum(float(it.get('amount')) * (1 + gst_pct(it) / 100.0) for it in parsed.get('items') or [])
    except (TypeError, ValueError):
        return
    fixed = sum(c['amount'] * (1 + (c.get('gst') or 0) / 100.0) for c in charges if c not in open_)
    c = open_[0]
    left = inv - goods - fixed - c['amount']
    slab = min(GST_SLABS, key=lambda s: abs(c['amount'] * s / 100 - left))
    if abs(c['amount'] * slab / 100 - left) <= 1.0:
        c['gst'] = slab


def _fix_gst_amount_as_rate(items) -> None:
    """A GST rate can never exceed 28%. Bills that print "CGST % | Amount"
    side by side get the rupee amount read as the rate (2543.63 for 2.5%).
    Convert it back via the line's taxable amount and snap to a GST slab;
    if no slab fits, drop it rather than keep an impossible rate."""
    for it in items:
        try:
            q = float(it.get('quantity')) if it.get('quantity') not in (None, '') else None
            r = float(it.get('rate')) if it.get('rate') not in (None, '') else None
            base = float(it.get('amount')) if it.get('amount') not in (None, '') else None
        except (TypeError, ValueError):
            q = r = base = None
        if not base and q and r:
            base = q * r
        for k in ('cgst', 'sgst', 'igst', 'tax'):
            try:
                v = float(it.get(k)) if it.get(k) not in (None, '') else None
            except (TypeError, ValueError):
                v = None
            if v is None or v <= 28:
                continue
            fixed = None
            if base:
                pct = v / base * 100
                slab = min(GST_SLABS, key=lambda s: abs(s - pct))
                if abs(slab - pct) <= max(0.05, slab * 0.02):
                    fixed = slab
            it[k] = fixed


_GRAND_TOTAL_RE = (r'grand\s*total|g\.\s*total|net\s*(amount|payable)|amount\s*payable|'
                   r'total\s*amount\s*after\s*tax|total\s*invoice\s*value|balance\s*due')


def _printed_totals(text: str) -> Tuple[List[float], List[float]]:
    """Numbers on total-ish lines of the model's text: (all, grand-total-labelled)."""
    printed, grand = [], []
    for ln in text.splitlines():
        if re.search(r'total|payable|chargeable|taxable|invoice\s*(amount|value)', ln, re.IGNORECASE):
            for n in re.findall(r'\d[\d,]*\.?\d*', ln):
                v = _coerce_number(n.replace(',', ''))
                if v:
                    printed.append(float(v))
                    if re.search(_GRAND_TOTAL_RE, ln, re.IGNORECASE):
                        grand.append(float(v))
    return printed, grand


def _reconcile_rate_vs_amount(items, mismatched, parsed, text) -> None:
    """Resolve lines where rate×qty ≠ amount.

    Either value can be the misread one (rate "3 | 90" → 390, amount
    "775 | 50" → 50). Try each line's printed rate, rate÷100 and amount÷qty,
    keep the combination whose total matches the invoice (subtotal, or a
    total less 0–28% GST). Nothing convincing → the old rule (amount wins).
    """
    if not mismatched:
        return
    from itertools import product as _combos

    def num(v):
        try:
            return float(v) if v not in (None, '') else None
        except (TypeError, ValueError):
            return None

    def fallback():
        for it, q, amt, _rt in mismatched:
            it['rate'] = round(amt / q, 4)

    printed, _grand = _printed_totals(text)
    inv = num(parsed.get('invoice_amount'))
    refs = ([inv] if inv else []) + printed
    if not refs or len(mismatched) > 5:
        return fallback()
    targets = [r / (1 + g) for r in refs for g in (0, 0.05, 0.12, 0.18, 0.28)]

    ids = {id(m[0]) for m in mismatched}
    base = 0.0
    for it in items:
        if id(it) in ids:
            continue
        a = num(it.get('amount'))
        if a is None:
            q, r = num(it.get('quantity')), num(it.get('rate'))
            a = q * r if (q is not None and r is not None) else 0.0
        base += a

    # (value, penalty): the printed rate is preferred whenever it balances the
    # bill — a "Total" column (incl. GST) read as the amount would otherwise
    # win with a tax-inclusive rate (41 → 43.05 on a 5% bill).
    options = []
    for _it, q, amt, rt in mismatched:
        opts = [(amt / q, 1.0)]
        if rt:
            opts += [(rt, 0.0), (rt / 100, 0.5)]
        options.append(opts)

    best = None
    for combo in _combos(*options):
        s = base + sum(q * c for (_it, q, _a, _r), (c, _p) in zip(mismatched, combo))
        err = min(abs(s - t) / t for t in targets if t > 0)
        score = (err > 0.005, sum(p for _c, p in combo), err)
        if best is None or score < best[0]:
            best = (score, combo)
    if best is None or best[0][0]:
        return fallback()
    for (it, q, _a, _r), (c, _p) in zip(mismatched, best[1]):
        it['rate'] = round(c, 4)
        it['amount'] = round(q * c, 2)


def _derive_missing_gst(parsed: Dict[str, Any], text: str, gst_pct) -> None:
    """No line carries a GST % but the bill gives taxable lines and a grand
    total: the ratio is the GST rate (280754 / 267385 = 5%). Only applied
    when it lands on a real slab, as CGST+SGST halves unless the bill names
    IGST / Integrated Tax."""
    items = parsed.get('items') or []
    if not items or any(gst_pct(it) for it in items):
        return
    try:
        inv = float(parsed.get('invoice_amount'))
        base = sum(float(it.get('amount')) for it in items)
    except (TypeError, ValueError):
        return
    if inv <= 0 or base <= 0:
        return
    igst = bool(re.search(r'\bI\s*GST\b|Integrated\s*Tax', text, re.IGNORECASE))
    slabs = [s for s in GST_SLABS if s > 0]

    def set_gst(it, slab):
        if igst:
            it['igst'] = slab
        else:
            it['cgst'] = it['sgst'] = slab / 2

    if abs(inv - base) <= 1.0:
        # Lines already INCLUDE GST (a "Total" column read as the amount):
        # the bill's printed taxable value reveals the rate. Take it back out.
        printed, _grand = _printed_totals(text)
        for t in sorted(set(printed)):
            if t >= base - 1.0:
                continue
            slab = min(slabs, key=lambda s: abs(t * (1 + s / 100) - base))
            if abs(t * (1 + slab / 100) - base) <= 1.5:
                for it in items:
                    try:
                        q = float(it.get('quantity'))
                    except (TypeError, ValueError):
                        q = None
                    amt = float(it.get('amount')) / (1 + slab / 100)
                    if q:
                        it['rate'] = round(amt / q, 4)
                        it['amount'] = round(it['rate'] * q, 2)
                    else:
                        it['amount'] = round(amt, 2)
                    set_gst(it, slab)
                return
        return
    if inv < base:
        return
    pct = (inv / base - 1) * 100
    slab = min(slabs, key=lambda s: abs(s - pct))
    # Round-off moves the total by up to ₹1 — allow that much slack only.
    if abs(base * (1 + slab / 100) - inv) > 1.0:
        return
    for it in items:
        set_gst(it, slab)


def _fix_rupee_paise_and_subtotal(parsed: Dict[str, Any], text: str, gst_pct) -> None:
    """Two total-level corrections the per-line rate check can't make.

    1. Rupees | Paise columns glued by the model ("3 | 90" → 390, "9360 | 00"
       → 936000): rate and amount are both 100x and still agree with each
       other. Detected when the lines only fit the invoice total after ÷100.
    2. SUB TOTAL taken as the invoice amount: lines sum to it exactly while
       GST applies. Replaced with the printed total matching lines + GST (or
       the computed one after a ÷100 fix). Must run before the tax-inclusive
       step, which would otherwise shrink every line by its GST.
    """
    items = parsed.get('items') or []
    if not items:
        return

    def num(v):
        try:
            return float(v) if v not in (None, '') else None
        except (TypeError, ValueError):
            return None

    def line_amt(it):
        a = num(it.get('amount'))
        if a is None:
            q, r = num(it.get('quantity')), num(it.get('rate'))
            a = q * r if (q is not None and r is not None) else None
        return a

    amounts = [line_amt(it) for it in items]
    if any(a is None for a in amounts):
        return
    total = sum(amounts)
    if total <= 0:
        return

    printed, grand = _printed_totals(text)
    inv = num(parsed.get('invoice_amount'))
    refs = [inv] if inv else printed

    # Base lines sit between total/1.30 (up to 28% GST + charges) and total.
    def fits(x):
        return any(t / 1.30 <= x <= t * 1.02 for t in refs)

    scaled = False
    if refs and not fits(total) and fits(total / 100):
        for it in items:
            for k in ('rate', 'amount'):
                v = num(it.get(k))
                if v is not None:
                    it[k] = round(v / 100, 4)
        total /= 100
        scaled = True

    if not inv or abs(inv - total) > max(1.0, total * 0.01):
        return
    if any(gst_pct(it) for it in items):
        expected = sum((line_amt(it) or 0) * (1 + gst_pct(it) / 100.0) for it in items)
        near = [t for t in printed
                if abs(t - expected) <= max(1.5, expected * 0.01)
                and abs(t - total) > max(1.0, total * 0.01)]
        if near:
            parsed['invoice_amount'] = min(near, key=lambda t: abs(t - expected))
            return
        if scaled:
            parsed['invoice_amount'] = round(expected, 2)
            return
    # No usable line GST: trust a printed grand total that sits above the
    # subtotal by a plausible tax margin.
    above = [t for t in grand if total * 1.001 < t <= total * 1.30]
    if above:
        parsed['invoice_amount'] = max(above)


def _is_usable(parsed: Dict[str, Any]) -> bool:
    if any(parsed.get(f) for f in HEADER_FIELDS):
        return True
    for line in parsed.get('items') or []:
        if line.get('product_name') or line.get('product_code') or line.get('batch_no'):
            return True
    return False


def _missing_required(parsed: Dict[str, Any]) -> List[str]:
    return [f for f in REQUIRED_FIELDS if not parsed.get(f)]


# ─── Gemini call (same shape as quote_gemini_extractor) ────────────────────

def _call_gemini(model_name: str, file_bytes: bytes, mime: str, filename: str,
                 debug_sink: Optional[Dict[str, Any]] = None) -> Tuple[Optional[str], str]:
    try:
        import google.generativeai as genai  # type: ignore
    except ImportError as exc:
        return None, f'google-generativeai not installed ({exc}). Run: pip install google-generativeai'

    api_key = os.environ.get('GEMINI_API_KEY', '').strip()
    if not api_key:
        return None, 'GEMINI_API_KEY not configured in backend/.env'

    INLINE_LIMIT = 20 * 1024 * 1024  # 20 MB — Gemini's inline data limit

    try:
        genai.configure(api_key=api_key)
        model = genai.GenerativeModel(model_name)
    except Exception as exc:
        logger.exception('Gemini init failed (model=%s)', model_name)
        return None, f'Gemini init error: {type(exc).__name__}: {exc}'

    use_inline = len(file_bytes) <= INLINE_LIMIT
    upload_path = 'inline' if use_inline else 'files-api'

    tmp_path: Optional[str] = None
    response = None
    try:
        if use_inline:
            try:
                response = generate_logged(
                    model,
                    [{'mime_type': mime, 'data': file_bytes}, EXTRACTION_PROMPT],
                    what='receipt-inline', model_name=model_name,
                    request_options={'timeout': 90},
                )
            except Exception as exc:
                logger.exception('Gemini inline generate_content failed (model=%s)', model_name)
                return None, f'Gemini API error: {type(exc).__name__}: {exc}'
        else:
            ext = ''
            if '.' in filename:
                ext = '.' + filename.rsplit('.', 1)[-1].lower()
            elif mime == 'application/pdf':
                ext = '.pdf'
            elif mime.startswith('image/'):
                ext = '.' + mime.split('/', 1)[1]
            tmp = tempfile.NamedTemporaryFile(delete=False, suffix=ext)
            tmp.write(file_bytes)
            tmp.flush()
            tmp.close()
            tmp_path = tmp.name

            try:
                sample_file = genai.upload_file(path=tmp_path, display_name=filename or 'Receipt')
            except Exception as exc:
                logger.exception('Gemini upload failed (model=%s)', model_name)
                return None, f'Gemini upload error: {type(exc).__name__}: {exc}'

            try:
                response = generate_logged(
                    model, [sample_file, EXTRACTION_PROMPT],
                    what='receipt-filesapi', model_name=model_name,
                    request_options={'timeout': 90},
                )
            except Exception as exc:
                logger.exception('Gemini generate_content failed (model=%s)', model_name)
                return None, f'Gemini API error: {type(exc).__name__}: {exc}'

        text = ''
        try:
            text = (getattr(response, 'text', '') or '').strip()
        except Exception:
            text = ''
        if not text:
            for cand in (getattr(response, 'candidates', None) or []):
                content = getattr(cand, 'content', None)
                for part in (getattr(content, 'parts', None) or []):
                    piece = getattr(part, 'text', '') or ''
                    if piece:
                        text += piece
            text = text.strip()

        finish_reason = ''
        safety = ''
        try:
            cands = getattr(response, 'candidates', None) or []
            if cands:
                finish_reason = str(getattr(cands[0], 'finish_reason', '') or '')
                safety = str(getattr(cands[0], 'safety_ratings', '') or '')[:200]
        except Exception:
            pass

        if debug_sink is not None:
            debug_sink['upload_path'] = upload_path
            debug_sink['response_length'] = len(text)
            debug_sink['response_preview'] = text[:800]
            debug_sink['finish_reason'] = finish_reason
            debug_sink['safety'] = safety

        if not text:
            return None, f'Empty response from Gemini (finish_reason={finish_reason})'

        return text, f'ok (model={model_name})'
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass


# ─── Public entry point ────────────────────────────────────────────────────

_STATUS_RANK = {'failed': 0, 'partial': 1, 'success': 2}


def _try_extract(model_name: str, file_bytes: bytes, mime: str, filename: str):
    """Run a single Gemini extraction attempt. Returns (response, attempt_meta).

    The response is the same dict shape `_format_response` would return — so
    callers can rank attempts by `extraction_status` and pick the best one.
    """
    debug: Dict[str, Any] = {}
    text, status_msg = _call_gemini(model_name, file_bytes, mime, filename, debug_sink=debug)
    attempt = {'model': model_name, 'status': status_msg, **debug}

    if not text:
        resp = _format_response(_empty_payload(), model_name, [attempt], '', [
            'Gemini returned no text. See diagnostics.'
        ])
        return resp, attempt

    try:
        parsed = _parse_plain_text_response(text)
    except Exception as exc:
        logger.exception('Plain-text response parsing failed')
        resp = _format_response(_empty_payload(), model_name, [attempt], text, [
            f'Response parsing failed: {type(exc).__name__}: {exc}',
        ])
        return resp, attempt

    warnings: List[str] = []
    if not _is_usable(parsed):
        warnings.append('No usable fields parsed from the model response. The raw response is in `raw_response` for review.')
    elif _missing_required(parsed):
        warnings.append('Some required fields are missing — review before saving.')

    # Incomplete-line safety net: a line that has a product name/quantity but
    # no rate AND no amount usually means a handwritten or multi-variant row
    # got split awkwardly (numbers landed on a different line than their
    # product). Flag it rather than let it look like a complete, verified row.
    _incomplete = [
        (i + 1, it.get('product_name') or it.get('product_code') or f'line {i + 1}')
        for i, it in enumerate(parsed.get('items') or [])
        if (it.get('product_name') or it.get('product_code'))
        and it.get('rate') in (None, '')
        and it.get('amount') in (None, '')
    ]
    if _incomplete:
        names = ', '.join(f'#{n} "{name}"' for n, name in _incomplete[:4])
        more = f' and {len(_incomplete) - 4} more' if len(_incomplete) > 4 else ''
        warnings.append(
            f'Rate/Amount missing on {len(_incomplete)} line(s) ({names}{more}) — '
            'likely a row the scan could not fully line up (common on handwritten '
            'multi-size tables). Fill these in by hand before saving.'
        )

    resp = _format_response(parsed, model_name, [attempt], text, warnings)
    return resp, attempt


def extract_receipt(file_bytes: bytes, filename: str) -> Dict[str, Any]:
    mime = _guess_mime(filename)
    primary = (os.environ.get('GEMINI_PRIMARY_MODEL') or 'gemini-2.5-flash-lite').strip()
    # Fall back to the heavier model when the lite one returns failed/partial.
    # Override via GEMINI_FALLBACK_MODEL; empty string disables the fallback.
    fallback_env = os.environ.get('GEMINI_FALLBACK_MODEL')
    fallback = (fallback_env if fallback_env is not None else 'gemini-2.5-flash').strip()

    primary_resp, primary_attempt = _try_extract(primary, file_bytes, mime, filename)
    attempts = [primary_attempt]

    primary_status = primary_resp.get('extraction_status', 'failed')

    # Retry with the heavier model only when primary didn't fully succeed AND
    # a fallback is configured AND it's actually a different model.
    if (
        primary_status != 'success'
        and fallback
        and fallback.lower() != primary.lower()
    ):
        logger.info('Receipt extraction primary=%s returned %s — retrying with %s',
                    primary, primary_status, fallback)
        fallback_resp, fallback_attempt = _try_extract(fallback, file_bytes, mime, filename)
        attempts.append(fallback_attempt)
        fallback_status = fallback_resp.get('extraction_status', 'failed')

        if _STATUS_RANK.get(fallback_status, 0) > _STATUS_RANK.get(primary_status, 0):
            fallback_resp['attempts'] = attempts
            return fallback_resp

    primary_resp['attempts'] = attempts
    return primary_resp


def _empty_payload() -> Dict[str, Any]:
    out: Dict[str, Any] = {f: '' for f in HEADER_FIELDS}
    out['items'] = []
    return out


def _format_response(parsed: Dict[str, Any], model_used: str,
                     attempts: List[Dict[str, Any]], raw_response: str,
                     warnings: List[str]) -> Dict[str, Any]:
    parsed = parsed or _empty_payload()
    missing = _missing_required(parsed)
    has_items = bool(parsed.get('items'))
    has_anything = _is_usable(parsed)

    if not has_anything:
        status = 'failed'
    elif missing or not has_items:
        status = 'partial'
    else:
        status = 'success'

    if missing:
        warnings = list(warnings) + [
            f"Required field(s) missing: {', '.join(missing)} — review before saving."
        ]
    if not has_items and has_anything:
        warnings = list(warnings) + ['No line items detected.']

    response: Dict[str, Any] = {f: parsed.get(f, '') for f in HEADER_FIELDS}
    response['items'] = parsed.get('items') or []
    response['charges'] = parsed.get('charges') or []
    response['extraction_status'] = status
    response['missing_fields'] = missing
    response['model_used'] = model_used
    response['attempts'] = attempts
    response['warnings'] = warnings
    response['raw_response'] = raw_response[:6000]
    return response
