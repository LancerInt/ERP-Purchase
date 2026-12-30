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
// Also compares bare digit runs so dimension specs still match across
// formatting differences — "75mm x 135mm" vs "75x135mm" are the same size,
// just written differently, and size is usually what distinguishes one SKU
// from another in this catalog.
export const nameScore = (a, b) => {
  const ta = normStr(a).split(/[^a-z0-9]+/).filter(Boolean);
  const tb = normStr(b).split(/[^a-z0-9]+/).filter(Boolean);
  if (!ta.length || !tb.length) return 0;
  const setB = new Set(tb);
  const wordScore = ta.filter((t) => setB.has(t)).length / Math.max(ta.length, tb.length);

  const numsA = normStr(a).match(/\d+/g) || [];
  const numsB = normStr(b).match(/\d+/g) || [];
  if (!numsA.length || !numsB.length) return wordScore; // nothing to compare — word score stands

  const setNumB = new Set(numsB);
  const numHit = numsA.filter((n) => setNumB.has(n)).length;
  // Both names carry a dimension/size number: if none of them agree, pull
  // the score DOWN hard even when the words otherwise overlap a lot —
  // "Steel Rod 20mm" must not match "Steel Rod 12mm" just because they
  // share "Steel Rod". If they DO share a number, blend it in as a boost.
  if (numHit === 0) return wordScore * 0.3;
  const numScore = numHit / Math.max(numsA.length, numsB.length);
  return Math.max(wordScore, (wordScore + numScore) / 2);
};

const NAME_MATCH_THRESHOLD = 0.5;

// Best product-master match for a bill item name — used to auto-add a
// missing line. Stricter than NAME_MATCH_THRESHOLD since this picks an
// actual product to insert, not just flag a possible match.
export const bestProductMatch = (name, productRaw, threshold = 0.45) => {
  let best = null, bestScore = 0;
  (productRaw || []).forEach((p) => {
    const sc = nameScore(p.product_name || '', name);
    if (sc > bestScore) { bestScore = sc; best = p; }
  });
  return best && bestScore >= threshold ? { id: best.id, name: best.product_name, score: bestScore } : null;
};

/**
 * @returns {Array<{key,label,dataField,billValue,formValue,suggestion,applyField,applyValue}>}
 *   applyField/applyValue present only for one-click "Apply bill value" on header fields.
 */
export function computeBillMismatches({
  extract,
  formData,
  vendorName = '',
  vendorGstin = '',     // selected Vendor's own GSTIN — catches a wrong-vendor-selected mistake
  companyGstin = '',    // selected Company's GSTIN — checked against the bill's Buyer GSTIN
  warehouseLoc = null,  // { city, state } of the selected Warehouse — checked against the bill's Ship To
  lines = [],       // [{ name, qty, productId, rate, dataField, rateField, hsn, hsnField, batch, batchField }]
  packing = [],     // same shape
  insights = null,  // { duplicate, product_rates, common_transporter, common_freight_terms }
}) {
  if (!extract) return [];
  const out = [];

  // ── Duplicate invoice (learned from this vendor's receipt history) ──
  if (insights?.duplicate) {
    out.push({
      key: 'duplicate', label: 'Possible duplicate invoice', dataField: 'invoice_no',
      billValue: '', formValue: '',
      suggestion: `Already received as ${insights.duplicate.receipt_no} on ${insights.duplicate.receipt_date} — make sure this isn't a repeat entry.`,
    });
  }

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

  // ── Vendor GSTIN (catches the right-NAME-wrong-RECORD case — e.g. two
  // branches of the same vendor with different GSTINs under one name) ──
  const normGstin = (s) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');
  const billVendorGstin = normGstin(extract.vendor_gstin);
  if (billVendorGstin && vendorGstin && billVendorGstin !== normGstin(vendorGstin)) {
    out.push({
      key: 'vendor-gstin', label: 'Vendor GSTIN', dataField: 'vendor',
      billValue: billVendorGstin, formValue: normGstin(vendorGstin),
      suggestion: `Bill's vendor GSTIN is ${billVendorGstin}, the selected vendor's GSTIN is ${normGstin(vendorGstin)} — wrong vendor record?`,
    });
  }

  // ── Company (bill's Buyer GSTIN vs the selected Company's GSTIN) ──
  const billBuyerGstin = normGstin(extract.buyer_gstin);
  if (billBuyerGstin && companyGstin && billBuyerGstin !== normGstin(companyGstin)) {
    out.push({
      key: 'company', label: 'Company', dataField: 'company',
      billValue: billBuyerGstin, formValue: normGstin(companyGstin),
      suggestion: `Bill is addressed to GSTIN ${billBuyerGstin}, the selected company's GSTIN is ${normGstin(companyGstin)}.`,
    });
  }

  // ── Warehouse (bill's Ship To city/state vs the selected Warehouse) ──
  const shipCity = normStr(extract.ship_to_city);
  const shipState = normStr(extract.ship_to_state);
  if (warehouseLoc && (shipCity || shipState)) {
    const whCity = normStr(warehouseLoc.city);
    const whState = normStr(warehouseLoc.state);
    const cityMismatch = shipCity && whCity && shipCity !== whCity;
    const stateMismatch = shipState && whState && shipState !== whState;
    if (cityMismatch || stateMismatch) {
      out.push({
        key: 'warehouse', label: 'Warehouse', dataField: 'warehouse',
        billValue: [extract.ship_to_city, extract.ship_to_state].filter(Boolean).join(', '),
        formValue: [warehouseLoc.city, warehouseLoc.state].filter(Boolean).join(', '),
        suggestion: `Bill ships to ${[extract.ship_to_city, extract.ship_to_state].filter(Boolean).join(', ')}, the selected warehouse is in ${[warehouseLoc.city, warehouseLoc.state].filter(Boolean).join(', ')}.`,
      });
    }
  }

  // ── Line items (products + quantities) ──
  // Each form line carries its own `dataField` (e.g. line-qty-2 / packing-qty-0)
  // so a qty mismatch highlights that exact row, not the whole section.
  const billItems = Array.isArray(extract.items) ? extract.items : [];
  const formLines = [...lines, ...packing].filter((l) => l.name || l.qty);
  // A form line that doesn't match ANY bill item well is "orphaned" — likely
  // the wrong product was picked on that row. When a bill item also has no
  // match, pair the two and offer "Replace" (swap the orphan's product)
  // alongside "Add" (insert a new line), instead of only ever adding.
  const orphanLines = formLines.filter((fl) => {
    let best = 0;
    billItems.forEach((it) => { best = Math.max(best, nameScore(fl.name, it.product_name || it.product_code || '')); });
    return best < NAME_MATCH_THRESHOLD;
  });
  const claimedOrphans = new Set();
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
      const orphan = orphanLines.find((o) => !claimedOrphans.has(o.dataField));
      if (orphan) claimedOrphans.add(orphan.dataField);
      out.push({
        key: `item-${idx}`, label: `Product: ${itName || 'line ' + (idx + 1)}`,
        dataField: orphan ? orphan.dataField : 'receipt-lines',
        billValue: itName + (itQty !== null ? ` × ${itQty}` : ''),
        formValue: orphan ? orphan.name : '(not added)',
        suggestion: orphan
          ? `"${itName}" is on the bill, but line shows "${orphan.name}" — wrong product on that line?`
          : `"${itName}" is on the bill but not added as a line.`,
        rawItem: it, // lets the UI offer "Add this line" (auto-match + insert)
        replaceCandidate: orphan || null, // lets the UI ALSO offer "Replace this line"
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
    // Rate — bill-stated rate for this line vs what was typed (distinct from
    // the vendor-history price-anomaly check below: this is bill-vs-form).
    const itRate = normNum(it.rate);
    const flRate = normNum(best.rate);
    if (itRate !== null && itRate > 0 && flRate !== null && !amountsMatch(flRate, itRate) && best.rateField) {
      out.push({
        key: `item-rate-${idx}`, label: `Rate — ${itName}`, dataField: best.rateField,
        billValue: String(itRate), formValue: String(flRate),
        suggestion: `Bill rate is ₹${itRate}, you entered ₹${flRate}.`,
        applyField: best.rateField, applyValue: String(itRate),
      });
    }
    // HSN — normalized to digits only (punctuation/spacing shouldn't flag).
    const normCode = (s) => String(s ?? '').replace(/\D/g, '');
    const itHsn = normCode(it.hsn);
    const flHsn = normCode(best.hsn);
    if (itHsn && flHsn && itHsn !== flHsn && best.hsnField) {
      out.push({
        key: `item-hsn-${idx}`, label: `HSN — ${itName}`, dataField: best.hsnField,
        billValue: it.hsn, formValue: best.hsn,
        suggestion: `Bill HSN is ${it.hsn}, you entered ${best.hsn}.`,
        applyField: best.hsnField, applyValue: String(it.hsn),
      });
    }
    // Batch No — exact-ish, case/space insensitive.
    const itBatch = normStr(it.batch_no);
    const flBatch = normStr(best.batch);
    if (itBatch && flBatch && itBatch !== flBatch && best.batchField) {
      out.push({
        key: `item-batch-${idx}`, label: `Batch — ${itName}`, dataField: best.batchField,
        billValue: it.batch_no, formValue: best.batch,
        suggestion: `Bill batch no is "${it.batch_no}", you entered "${best.batch}".`,
        applyField: best.batchField, applyValue: String(it.batch_no),
      });
    }
  });

  // ── Price anomaly (learned from this vendor's receipt history) ──
  // Independent of the bill's own items — compares what's typed against
  // what this vendor has actually charged for that product before.
  const rateHistory = insights?.product_rates || {};
  [...lines, ...packing].forEach((fl) => {
    const hist = fl.productId && rateHistory[fl.productId];
    if (!hist || hist.count < 2 || !hist.avg_rate) return;
    const rate = normNum(fl.rate);
    if (rate === null) return;
    const diff = (rate - hist.avg_rate) / hist.avg_rate;
    if (Math.abs(diff) <= 0.15) return;
    out.push({
      key: `rate-${fl.rateField}`, label: `Rate — ${fl.name || 'line'}`, dataField: fl.rateField,
      billValue: hist.avg_rate.toFixed(2), formValue: String(rate),
      suggestion: `This vendor usually charges ~₹${hist.avg_rate.toFixed(2)}, this entry is ₹${rate} (${diff > 0 ? '+' : ''}${Math.round(diff * 100)}%).`,
    });
  });

  return out;
}

/**
 * Transport Details vs the scanned freight bill — only called when the
 * operator actually uploaded one (extract may be null, meaning skip).
 * Same mismatch shape as computeBillMismatches so it merges straight into
 * the same list/chat/highlight pipeline.
 */
export function computeFreightMismatches({ extract, formData }) {
  if (!extract || extract.extraction_status === 'failed') return [];
  const out = [];
  const checks = [
    ['transporter_name', 'transporter_name', 'Transporter'],
    ['freight_bill_no', 'freight_bill_no', 'Freight Bill No'],
    ['driver_name', 'driver_name', 'Driver Name'],
  ];
  checks.forEach(([billKey, formKey, label]) => {
    const billVal = String(extract[billKey] || '').trim();
    const formVal = String(formData[formKey] || '').trim();
    if (billVal && normStr(billVal) !== normStr(formVal)) {
      out.push({
        key: `freight-${formKey}`, label, dataField: formKey,
        billValue: billVal, formValue: formVal || '(empty)',
        suggestion: `Freight bill shows "${billVal}", you entered "${formVal || '(empty)'}".`,
        applyField: formKey, applyValue: billVal,
      });
    }
  });
  const billVehicle = normStr(extract.vehicle_no);
  if (billVehicle && billVehicle !== normStr(formData.vehicle_number)) {
    out.push({
      key: 'freight-vehicle', label: 'Vehicle No', dataField: 'vehicle_number',
      billValue: extract.vehicle_no, formValue: formData.vehicle_number || '(empty)',
      suggestion: `Freight bill shows vehicle "${extract.vehicle_no}", you entered "${formData.vehicle_number || '(empty)'}".`,
      applyField: 'vehicle_number', applyValue: extract.vehicle_no,
    });
  }
  const billDate = normDate(extract.freight_bill_date);
  if (billDate && billDate !== normDate(formData.freight_bill_date)) {
    out.push({
      key: 'freight-date', label: 'Freight Bill Date', dataField: 'freight_bill_date',
      billValue: billDate, formValue: normDate(formData.freight_bill_date) || '(empty)',
      suggestion: `Freight bill date is ${billDate}, you entered ${normDate(formData.freight_bill_date) || '(empty)'}.`,
      applyField: 'freight_bill_date', applyValue: billDate,
    });
  }
  const billVal = normNum(extract.freight_value);
  const formVal = normNum(formData.freight_value);
  if (billVal !== null && billVal > 0 && (formVal === null || !amountsMatch(formVal, billVal))) {
    out.push({
      key: 'freight-value', label: 'Freight Value', dataField: 'freight_value',
      billValue: String(billVal), formValue: formVal === null ? '(empty)' : String(formVal),
      suggestion: `Freight bill shows ₹${billVal}, you entered ${formVal === null ? '(empty)' : `₹${formVal}`}.`,
      applyField: 'freight_value', applyValue: String(billVal),
    });
  }
  const billAdv = normNum(extract.advance_amount);
  const formAdv = normNum(formData.advance_amount);
  if (billAdv !== null && billAdv > 0 && (formAdv === null || !amountsMatch(formAdv, billAdv))) {
    out.push({
      key: 'freight-advance', label: 'Advance Amount', dataField: 'advance_amount',
      billValue: String(billAdv), formValue: formAdv === null ? '(empty)' : String(formAdv),
      suggestion: `Freight bill shows advance ₹${billAdv}, you entered ${formAdv === null ? '(empty)' : `₹${formAdv}`}.`,
      applyField: 'advance_amount', applyValue: String(billAdv),
    });
  }
  if (extract.freight_terms) {
    const billTerms = String(extract.freight_terms).toUpperCase();
    const formTerms = String(formData.freight_terms || '').toUpperCase();
    if (billTerms !== formTerms) {
      out.push({
        key: 'freight-terms', label: 'Freight Terms', dataField: 'freight_terms',
        billValue: billTerms, formValue: formTerms || '(empty)',
        suggestion: `Freight bill shows "${billTerms}", you selected "${formTerms || '(empty)'}".`,
        applyField: 'freight_terms', applyValue: billTerms,
      });
    }
  }
  return out;
}

/**
 * Weighment Details vs each row's own scanned slip. `rows` is the
 * weighmentDetails array — only rows carrying a `_weighmentExtract` (i.e.
 * actually scanned) are checked; manually-typed rows are left alone.
 */
export function computeWeighmentMismatches(rows) {
  const out = [];
  (rows || []).forEach((row, idx) => {
    const x = row._weighmentExtract;
    if (!x) return;
    const prefix = `weighment-${idx}`;
    if (x.weighment_name && normStr(x.weighment_name) !== normStr(row.weighment_name)) {
      out.push({
        key: `${prefix}-name`, label: `Weighment Name (row ${idx + 1})`, dataField: `weighment-name-${idx}`,
        billValue: x.weighment_name, formValue: row.weighment_name || '(empty)',
        suggestion: `Slip shows "${x.weighment_name}", you entered "${row.weighment_name || '(empty)'}".`,
      });
    }
    if (x.weighment_number && normStr(x.weighment_number) !== normStr(row.weighment_number)) {
      out.push({
        key: `${prefix}-number`, label: `Weighment Number (row ${idx + 1})`, dataField: `weighment-number-${idx}`,
        billValue: x.weighment_number, formValue: row.weighment_number || '(empty)',
        suggestion: `Slip shows "${x.weighment_number}", you entered "${row.weighment_number || '(empty)'}".`,
      });
    }
    const xFirst = normNum(x.first_weight);
    const rowFirst = normNum(row.first_weight);
    if (xFirst !== null && !amountsMatch(rowFirst, xFirst)) {
      out.push({
        key: `${prefix}-first`, label: `Gross Weight (row ${idx + 1})`, dataField: `weighment-first-${idx}`,
        billValue: String(xFirst), formValue: rowFirst === null ? '(empty)' : String(rowFirst),
        suggestion: `Slip shows gross ${xFirst}, you entered ${rowFirst === null ? '(empty)' : rowFirst}.`,
      });
    }
    const xSecond = normNum(x.second_weight);
    const rowSecond = normNum(row.second_weight);
    if (xSecond !== null && !amountsMatch(rowSecond, xSecond)) {
      out.push({
        key: `${prefix}-second`, label: `Tare Weight (row ${idx + 1})`, dataField: `weighment-second-${idx}`,
        billValue: String(xSecond), formValue: rowSecond === null ? '(empty)' : String(rowSecond),
        suggestion: `Slip shows tare ${xSecond}, you entered ${rowSecond === null ? '(empty)' : rowSecond}.`,
      });
    }
  });
  return out;
}
