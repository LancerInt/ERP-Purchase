// Bill Check agent — compares the Gemini-scanned bill (extractResult) against
// what the operator entered on the Receipt Advice form, and returns a list of
// mismatches the UI can surface (highlight field, suggest the bill value, and
// block Save until fixed).
//
// Matching is deliberately LENIENT to avoid false alarms:
//   - strings   → trimmed, lower-cased, inner whitespace collapsed
//   - invoice #  → also strips spaces (keeps slashes/dashes — they're meaningful)
//   - dates      → compared as YYYY-MM-DD
//   - amounts    → numeric, tolerant of rounding (±max(1, 0.5%))
//   - names      → token-overlap fuzzy score (vendor + line products)

export const normStr = (s) =>
  String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

// Invoice numbers: ignore spaces + case, keep structural chars.
export const normInvoiceNo = (s) =>
  String(s ?? '').trim().toLowerCase().replace(/\s+/g, '');

export const normNum = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = parseFloat(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : null;
};

// Collapse any parseable date to YYYY-MM-DD. Accepts ISO, dd-mm-yyyy,
// dd/mm/yyyy. Returns '' when it can't parse.
export const normDate = (v) => {
  if (!v) return '';
  const s = String(v).trim();
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmy) {
    let [, d, m, y] = dmy;
    if (y.length === 2) y = `20${y}`;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }
  const t = Date.parse(s);
  if (!Number.isNaN(t)) {
    const dt = new Date(t);
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${dt.getFullYear()}-${mm}-${dd}`;
  }
  return '';
};

const amountsMatch = (a, b) => {
  if (a === null || b === null) return true; // nothing to compare
  const tol = Math.max(1, Math.abs(b) * 0.005);
  return Math.abs(a - b) <= tol;
};

// Token-overlap similarity in [0,1]. Lenient enough that
// "Rammia Enterprises" ~ "Rammia Enterprises - Salem" scores high.
export const nameScore = (a, b) => {
  const ta = normStr(a).split(/[^a-z0-9]+/).filter(Boolean);
  const tb = normStr(b).split(/[^a-z0-9]+/).filter(Boolean);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const hit = ta.filter((t) => setB.has(t)).length;
  return hit / Math.max(ta.length, tb.length);
};

const NAME_MATCH_THRESHOLD = 0.5;

/**
 * @returns {Array<{key,label,dataField,billValue,formValue,suggestion,applyField,applyValue}>}
 *   applyField/applyValue present only for one-click "Apply bill value" on header fields.
 */
export function computeBillMismatches({
  extract,
  formData,
  vendorName = '',
  lines = [],       // [{ name, qty }]
  packing = [],     // [{ name, qty }]
}) {
  if (!extract) return [];
  const out = [];

  // ── Invoice No ──
  const billInv = extract.invoice_no ? String(extract.invoice_no).trim() : '';
  if (billInv) {
    const formInv = formData.invoice_no || '';
    if (!formInv.trim()) {
      out.push({
        key: 'invoice_no', label: 'Invoice No', dataField: 'invoice_no',
        billValue: billInv, formValue: '(empty)',
        suggestion: `Bill shows "${billInv}" — add it.`,
        applyField: 'invoice_no', applyValue: billInv,
      });
    } else if (normInvoiceNo(formInv) !== normInvoiceNo(billInv)) {
      out.push({
        key: 'invoice_no', label: 'Invoice No', dataField: 'invoice_no',
        billValue: billInv, formValue: formInv,
        suggestion: `Bill shows "${billInv}", you entered "${formInv}".`,
        applyField: 'invoice_no', applyValue: billInv,
      });
    }
  }

  // ── Invoice Date ──
  const billDate = normDate(extract.invoice_date);
  if (billDate) {
    const formDate = normDate(formData.invoice_date);
    if (!formDate) {
      out.push({
        key: 'invoice_date', label: 'Invoice Date', dataField: 'invoice_date',
        billValue: billDate, formValue: '(empty)',
        suggestion: `Bill date is ${billDate} — add it.`,
        applyField: 'invoice_date', applyValue: billDate,
      });
    } else if (formDate !== billDate) {
      out.push({
        key: 'invoice_date', label: 'Invoice Date', dataField: 'invoice_date',
        billValue: billDate, formValue: formDate,
        suggestion: `Bill date is ${billDate}, you entered ${formDate}.`,
        applyField: 'invoice_date', applyValue: billDate,
      });
    }
  }

  // ── Invoice Amount ──
  const billAmt = normNum(extract.invoice_amount);
  if (billAmt !== null && billAmt > 0) {
    const formAmt = normNum(formData.invoice_amount);
    if (formAmt === null || formAmt === 0) {
      out.push({
        key: 'invoice_amount', label: 'Invoice Amount', dataField: 'invoice_amount',
        billValue: String(billAmt), formValue: '(empty)',
        suggestion: `Bill total is ${billAmt} — add it.`,
        applyField: 'invoice_amount', applyValue: String(billAmt),
      });
    } else if (!amountsMatch(formAmt, billAmt)) {
      out.push({
        key: 'invoice_amount', label: 'Invoice Amount', dataField: 'invoice_amount',
        billValue: String(billAmt), formValue: String(formAmt),
        suggestion: `Bill total is ${billAmt}, you entered ${formAmt}.`,
        applyField: 'invoice_amount', applyValue: String(billAmt),
      });
    }
  }

  // ── Vendor ──
  const billVendor = extract.vendor_name ? String(extract.vendor_name).trim() : '';
  if (billVendor) {
    if (!vendorName) {
      out.push({
        key: 'vendor', label: 'Vendor', dataField: 'vendor',
        billValue: billVendor, formValue: '(none selected)',
        suggestion: `Bill vendor is "${billVendor}" — select the matching vendor.`,
      });
    } else if (nameScore(vendorName, billVendor) < NAME_MATCH_THRESHOLD) {
      out.push({
        key: 'vendor', label: 'Vendor', dataField: 'vendor',
        billValue: billVendor, formValue: vendorName,
        suggestion: `Bill vendor is "${billVendor}", you selected "${vendorName}".`,
      });
    }
  }

  // ── Line items (products + quantities) ──
  // Each form line carries its own `dataField` (e.g. line-qty-2 / packing-qty-0)
  // so a qty mismatch highlights that exact row, not the whole section.
  const billItems = Array.isArray(extract.items) ? extract.items : [];
  const formLines = [...lines, ...packing].filter((l) => l.name || l.qty);
  billItems.forEach((it, idx) => {
    const itName = it.product_name || it.product_code || '';
    const itQty = normNum(it.quantity);
    if (!itName && itQty === null) return;
    // Best matching form line by product name.
    let best = null;
    let bestScore = 0;
    formLines.forEach((fl) => {
      const sc = nameScore(fl.name, itName);
      if (sc > bestScore) { bestScore = sc; best = fl; }
    });
    if (!best || bestScore < NAME_MATCH_THRESHOLD) {
      out.push({
        key: `item-${idx}`, label: `Product: ${itName || 'line ' + (idx + 1)}`,
        dataField: 'receipt-lines',
        billValue: itName + (itQty !== null ? ` × ${itQty}` : ''),
        formValue: '(not added)',
        suggestion: `"${itName}" is on the bill but not added as a line.`,
      });
      return;
    }
    const flQty = normNum(best.qty);
    if (itQty !== null && flQty !== null && !amountsMatch(flQty, itQty)) {
      out.push({
        key: `item-qty-${idx}`, label: `Qty — ${itName}`,
        dataField: best.dataField || 'receipt-lines',
        billValue: String(itQty), formValue: String(flQty),
        suggestion: `Bill qty is ${itQty}, you entered ${flQty}.`,
        applyField: best.applyField, applyValue: String(itQty),
      });
    }
  });

  return out;
}
