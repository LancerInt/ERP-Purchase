import CustomDatePicker from "@/components/ui/CustomDatePicker";
import CustomSelect from "@/components/ui/CustomSelect";
import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { cleanFormData, getApiErrorMessage } from '../../../utils/formHelpers.js';
import useLookup from '../../../hooks/useLookup.js';
import useFieldPermissions from '../../../hooks/useFieldPermissions.js';
import usePermissions from '../../../hooks/usePermissions.js';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import EditGate from '../../../components/common/EditGate.jsx';
import useValidation from '../../../hooks/useValidation.jsx';
import useAllProducts from '../components/useAllProducts.js';
import FileAttachments, { uploadPendingFiles } from '../components/FileAttachments';
import AdditionalCharges, { sumAddToTotal, sumChargeGst, chargesHaveValue, CHARGE_TYPES } from '../../../components/common/AdditionalCharges';
import { Paperclip, FileText } from 'lucide-react';

// Map a Packing Material row to a bill-line shape. Packing materials
// use different field names (packaging_sku vs product, `quantity` vs
// `quantity_received`) but they should appear on the bill alongside
// goods receipt lines so the vendor can bill the operator for them.
// Without this, packing-only receipts produced an empty Line Items
// table on the bill form even though the Approval allowed them.
// A receipt line billed in ANOTHER unit than it was counted in (e.g. bags
// billed 204.6 KG @ Rs.210 but counted as 9,232 NOS) carries invoice_quantity
// + invoice_uom: the bill uses those, and the counted qty is not compared
// (different units). Otherwise the line's own qty / unit.
export function billedQtyUom(line, countedQty, countedUom) {
  const iq = parseFloat(line.invoice_quantity);
  if (!isNaN(iq) && iq > 0) {
    return { qty: iq, uom: line.invoice_uom || countedUom || '', otherUnit: true };
  }
  return { qty: countedQty, uom: countedUom || '', otherUnit: false };
}

export function packingLineToBillLine(pm) {
  const itemId = pm.packaging_sku || pm.packaging_sku_id || '';
  const billed = billedQtyUom(pm, parseFloat(pm.quantity) || 1, pm.uom);
  const qty = billed.qty;
  const netQty = billed.otherUnit ? NaN : parseFloat(pm.net_quantity);
  const diffQty = !isNaN(netQty) ? Math.round((qty - netQty) * 100) / 100 : null;
  return {
    item_type: 'PRODUCT',
    product: itemId,
    item_name: pm.packaging_sku_name || '',
    po_line_id: pm.po_line || '',
    description: pm.packaging_sku_name || '',
    quantity: String(qty),
    max_quantity: qty,
    net_quantity: !isNaN(netQty) ? netQty : null,
    diff_quantity: diffQty,
    uom: billed.uom,
    // Invoice-sourced pricing captured on the packing line (scan/manual).
    rate: pm.rate != null && pm.rate !== '' ? String(pm.rate) : '0',
    po_rate: null,
    discount_percent: '0',
    tax_percent: pm.gst_percentage != null && pm.gst_percentage !== '' ? String(pm.gst_percentage) : '0',
    cgst_percent: pm.cgst_percentage != null && pm.cgst_percentage !== '' ? String(pm.cgst_percentage) : '',
    sgst_percent: pm.sgst_percentage != null && pm.sgst_percentage !== '' ? String(pm.sgst_percentage) : '',
    igst_percent: pm.igst_percentage != null && pm.igst_percentage !== '' ? String(pm.igst_percentage) : '',
    hsn_code: pm.hsn_code || '',
    amount: (() => {
      const r = parseFloat(pm.rate) || 0;
      const g = parseFloat(pm.gst_percentage) || 0;
      return (qty * r * (1 + g / 100)).toFixed(2);
    })(),
    // Tag so the operator can spot packing-material lines visually
    // if we ever choose to render a badge; not persisted on save.
    _source: 'packing',
  };
}

export default function CreateVendorBill() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { isHidden, isReadOnly } = useFieldPermissions('Vendor Bill');
  const { canCreate } = usePermissions();
  const editable = canCreate('Vendor Bill');
  const { company: globalCompany, companies } = useGlobalCompany();
  const { options: vendorOptions, raw: vendorRaw } = useLookup('/api/vendors/');
  const { raw: warehouseRaw } = useLookup(
    globalCompany ? `/api/warehouses/?company=${globalCompany}&scope=true` : '/api/warehouses/?scope=true'
  );
  const warehouseOptions = warehouseRaw.map(w => ({ value: w.id, label: w.name }));
  const { raw: poRaw } = useLookup('/api/purchase/orders/');
  const { raw: receiptRaw } = useLookup('/api/purchase/receipts/');
  const { raw: productRaw } = useAllProducts();
  // Unified item catalogue — drives the line item dropdown so the
  // Bill can carry Machinery and Service rows (mirroring Receipt /
  // PO). Each row: { item_type, item_id, item_name, item_code, ... }.
  const { raw: purchaseItems } = useLookup('/api/purchase/items/');
  const vld = useValidation();

  // Fetch billed receipt IDs fresh (no cache) to exclude already-billed receipts
  const [billedReceiptIds, setBilledReceiptIds] = useState(new Set());
  useEffect(() => {
    apiClient.get('/api/purchase/bills/', { params: { page_size: 500 } }).then(res => {
      const bills = res.data?.results || res.data || [];
      setBilledReceiptIds(new Set(bills.filter(b => b.receipt_advice).map(b => b.receipt_advice)));
    }).catch(() => {});
  }, []);

  const poOptions = poRaw.map(p => ({ value: p.id, label: p.po_no }));
  const receiptOptions = receiptRaw
    .filter(r => !billedReceiptIds.has(r.id))
    .map(r => ({ value: r.id, label: r.receipt_advice_no }));
  const productOptions = productRaw.map(p => ({ value: p.id, label: `${p.sku_code || ''} - ${p.product_name}`, uom: p.uom || '' }));

  const [isLoading, setIsLoading] = useState(false);
  const [pendingAttachments, setPendingAttachments] = useState([]);
  const pendingAttachmentsRef = useRef([]);
  // Receipt attachments inherited from selected receipt (read-only display)
  const [receiptAttachments, setReceiptAttachments] = useState([]);
  const [receiptInvoiceAmt, setReceiptInvoiceAmt] = useState(0);
  const [roundOffInput, setRoundOffInput] = useState(null); // null = auto
  const addDays = (dateStr, days) => {
    const d = new Date(dateStr);
    d.setDate(d.getDate() + days);
    return d.toISOString().split('T')[0];
  };
  // Net days encoded in a PO's payment terms (NET_30 / "Net 45" → 30 / 45;
  // Immediate / COD / Advance → 0). Used to derive the bill's due date.
  const netDaysFromTerms = (terms) => {
    const t = String(terms || '').toUpperCase();
    if (!t || t.includes('IMMEDIATE') || t.includes('COD') || t.includes('ADVANCE')) return 0;
    const m = t.match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  };
  // Due date for a bill = bill date + the linked PO's net days. Falls back to
  // the legacy 15-day default when there's no PO / no terms to read.
  const dueFromPo = (billDate, poId) => {
    if (!billDate) return '';
    const po = (poRaw || []).find(p => String(p.id) === String(poId));
    return addDays(billDate, po?.payment_terms ? netDaysFromTerms(po.payment_terms) : 15);
  };

  // Due date source order: PO terms → vendor master credit terms → 15 days.
  const dueDateFor = (billDate, poId, vendorId) => {
    if (!billDate) return '';
    const po = (poRaw || []).find(pp => String(pp.id) === String(poId));
    if (po?.payment_terms) return addDays(billDate, netDaysFromTerms(po.payment_terms));
    const v = (vendorRaw || []).find(x => x.id === vendorId);
    const days = v?.custom_payment_days ? parseInt(v.custom_payment_days, 10)
      : (v?.payment_terms ? netDaysFromTerms(v.payment_terms) : null);
    return addDays(billDate, days != null && !isNaN(days) ? days : 15);
  };
  // Bill Category from the vendor master's type. Exactly one mappable type →
  // auto-set; several (or none) → left blank and the operator is prompted.
  const categoryFromVendor = (vendorId) => {
    const v = (vendorRaw || []).find(x => x.id === vendorId);
    if (!v) return '';
    const types = Array.isArray(v.vendor_type) ? v.vendor_type : (v.vendor_type ? [v.vendor_type] : []);
    const MAP = { RAW_MATERIAL: 'RM', PACKING_MATERIAL: 'PACKING', EXPENSE: 'EXPENSES', TRANSPORTER: 'FREIGHT' };
    const mapped = [...new Set(types.map(t => MAP[String(t || '').toUpperCase()]).filter(Boolean))];
    if (mapped.length === 1) return mapped[0];
    if (mapped.length > 1) toast('This vendor has multiple types — please pick the bill Category.', { icon: '⚠️' });
    return '';
  };

  const todayStr = new Date().toISOString().split('T')[0];
  const [formData, setFormData] = useState({
    vendor: '',
    vendor_invoice_no: '',
    bill_date: todayStr,
    due_date: addDays(todayStr, 15),
    purchase_order: '',
    receipt_advice: '',
    warehouse: '',
    purchase_category: '',
    notes: '',
    terms_and_conditions: '',
    status: 'DRAFT',
    is_expense: searchParams.get('is_expense') === 'true',
  });

  // Vendor masters are per company; the vendor must be the warehouse's company's.
  const vendorCompanyMismatch = (() => {
    const v = (vendorRaw || []).find(x => x.id === formData.vendor);
    const w = (warehouseRaw || []).find(x => x.id === formData.warehouse);
    if (!v?.company || !w?.company || String(v.company) === String(w.company)) return '';
    return `Vendor "${v.vendor_name}" belongs to ${v.company_name || 'another company'}, but warehouse ${w.name} belongs to ${w.company_name || 'a different company'}. Pick ${w.company_name || 'that company'}'s vendor.`;
  })();

  // Auto-default warehouse when the company has exactly one.
  useEffect(() => {
    if (!formData.warehouse && warehouseOptions.length === 1) {
      setFormData(prev => ({ ...prev, warehouse: warehouseOptions[0].value }));
    }
  }, [warehouseOptions]);

  const emptyLine = { item_type: 'PRODUCT', product: '', item_name: '', description: '', quantity: '1', max_quantity: null, uom: '', rate: '0', po_rate: null, discount_percent: '0', tax_percent: '0', cgst_percent: '', sgst_percent: '', igst_percent: '', hsn_code: '', amount: '0' };
  const [lines, setLines] = useState([{ ...emptyLine }]);
  const [additionalCharges, setAdditionalCharges] = useState([]);
  const [chargesRemarks, setChargesRemarks] = useState('');

  const calcLineAmount = (line) => {
    const qty = parseFloat(line.quantity) || 0;
    const rate = parseFloat(line.rate) || 0;
    const disc = parseFloat(line.discount_percent) || 0;
    const tax = parseFloat(line.tax_percent) || 0;
    const base = qty * rate;
    const discounted = base - (base * disc / 100);
    const withTax = discounted + (discounted * tax / 100);
    return Math.round(withTax * 100) / 100;
  };

  const handleLineChange = (idx, field, value) => {
    // Block quantity changes when linked to a receipt — quantity must match receipt
    if (field === 'quantity' && lines[idx]?.max_quantity) {
      toast.error('Quantity cannot be changed. Bill quantity must match the linked Receipt quantity.');
      return;
    }
    // Block rate changes when linked to a PO — rate must match PO unit price
    if (field === 'rate' && lines[idx]?.po_rate !== null && lines[idx]?.po_rate !== undefined) {
      toast.error('Unit price cannot be changed. It must match the linked Purchase Order price.');
      return;
    }
    setLines(prev => {
      const updated = [...prev];
      updated[idx] = { ...updated[idx], [field]: value };
      // GST split entry (manual fallback for old receipts): editing a split
      // field clears the opposite mode and recomputes the read-only Tax %.
      if (field === 'cgst_percent' || field === 'sgst_percent' || field === 'igst_percent') {
        const L = updated[idx];
        if (field === 'igst_percent' && value !== '') { L.cgst_percent = ''; L.sgst_percent = ''; }
        if ((field === 'cgst_percent' || field === 'sgst_percent') && value !== '') { L.igst_percent = ''; }
        L.tax_percent = L.igst_percent !== '' && L.igst_percent != null
          ? String(parseFloat(L.igst_percent) || 0)
          : String((parseFloat(L.cgst_percent) || 0) + (parseFloat(L.sgst_percent) || 0));
      }
      if (field === 'product') {
        const prod = productOptions.find(p => p.value === value);
        if (prod) updated[idx].uom = prod.uom;
      }
      updated[idx].amount = calcLineAmount(updated[idx]).toString();
      return updated;
    });
  };

  const addLine = () => setLines(prev => [...prev, { ...emptyLine }]);
  const removeLine = (idx) => setLines(prev => prev.filter((_, i) => i !== idx));

  // Summaries — use Math.round to avoid floating point precision issues
  const subtotal = lines.reduce((sum, l) => {
    const qty = parseFloat(l.quantity) || 0;
    const rate = parseFloat(l.rate) || 0;
    return sum + Math.round(qty * rate * 100) / 100;
  }, 0);
  const totalDiscount = lines.reduce((sum, l) => {
    const qty = parseFloat(l.quantity) || 0;
    const rate = parseFloat(l.rate) || 0;
    const disc = parseFloat(l.discount_percent) || 0;
    return sum + Math.round(qty * rate * disc) / 100;
  }, 0);
  const totalTax = lines.reduce((sum, l) => {
    const qty = parseFloat(l.quantity) || 0;
    const rate = parseFloat(l.rate) || 0;
    const disc = parseFloat(l.discount_percent) || 0;
    const tax = parseFloat(l.tax_percent) || 0;
    const base = Math.round((qty * rate - (qty * rate * disc / 100)) * 100) / 100;
    return sum + Math.round(base * tax) / 100;
  }, 0);
  const linesTotal = lines.reduce((sum, l) => sum + (parseFloat(l.amount) || 0), 0);
  const chargesTotal = sumAddToTotal(additionalCharges);
  const chargesGst = sumChargeGst(additionalCharges);
  const chargesBase = chargesTotal - chargesGst;
  // Shipping / freight billed by the vendor = ON-BILL freight. Stored in
  // other_charges, which Freight Overview / Freight Inward read (ex-GST),
  // so it counts as freight without a second transporter payment.
  const isFreightCharge = (c) => c.type === 'SHIPPING' || /freight|transport|cartage|delivery/i.test(c.label || '');
  const onBillFreight = additionalCharges
    .filter(c => c.add_to_total && isFreightCharge(c))
    .reduce((s, c) => s + (parseFloat(c.amount) || 0), 0);
  const computedTotal = Math.round((linesTotal + chargesTotal) * 100) / 100;
  // Round-off: match the vendor's printed total (receipt invoice amount) when
  // it is within ₹1 — vendors round up or down — else the nearest rupee.
  // An operator-typed value wins.
  const roundTarget = (receiptInvoiceAmt > 0 && Math.abs(receiptInvoiceAmt - computedTotal) < 1)
    ? receiptInvoiceAmt : Math.round(computedTotal);
  const autoRoundOff = Math.round((roundTarget - computedTotal) * 100) / 100;
  const roundOff = roundOffInput !== null ? (parseFloat(roundOffInput) || 0) : autoRoundOff;
  const totalAmount = Math.round((computedTotal + roundOff) * 100) / 100;

  const handleChange = (e) => {
    const { name, value } = e.target;
    if (name === 'bill_date' && value) {
      setFormData(prev => ({ ...prev, [name]: value, due_date: dueFromPo(value, prev.purchase_order) }));
    } else if (name === 'purchase_order') {
      // Re-derive the due date from the newly-linked PO's payment terms.
      setFormData(prev => ({ ...prev, [name]: value, due_date: prev.bill_date ? dueFromPo(prev.bill_date, value) : prev.due_date }));
    } else if (name === 'vendor') {
      // Auto-set the bill Category from the vendor master's type (single
      // mappable type only); the operator can always override.
      setFormData(prev => ({
        ...prev, vendor: value,
        purchase_category: prev.purchase_category || categoryFromVendor(value),
        due_date: prev.bill_date ? dueDateFor(prev.bill_date, prev.purchase_order, value) : prev.due_date,
      }));
    } else {
      setFormData(prev => ({ ...prev, [name]: value }));
    }
  };

  // Auto-fill everything from Receipt Advice
  const handleReceiptChange = (e) => {
    const receiptId = e.target.value;
    setFormData(prev => ({ ...prev, receipt_advice: receiptId }));
    setReceiptAttachments([]);

    if (!receiptId) return;

    // Fetch receipt attachments for the inherited section
    apiClient.get(`/api/purchase/attachments/?module=RECEIPT&record_id=${receiptId}`)
      .then(aRes => setReceiptAttachments(aRes.data?.results || aRes.data || []))
      .catch(() => setReceiptAttachments([]));

    apiClient.get(`/api/purchase/receipts/${receiptId}/`).then(res => {
      const r = res.data;
      // Auto-fill vendor and PO
      const poNos = r.linked_po_numbers || [];
      const poId = (r.linked_pos || [])[0] || '';

      setFormData(prev => ({
        ...prev,
        receipt_advice: receiptId,
        vendor: r.vendor || prev.vendor,
        purchase_order: poId,
        // Pull the vendor invoice number / date captured on the
        // receipt forward into the bill so the operator doesn't have
        // to retype what the OCR (or the manual entry) already
        // produced upstream. Keep an already-typed value untouched
        // so we don't clobber operator edits on form re-renders.
        vendor_invoice_no: prev.vendor_invoice_no || r.invoice_no || '',
        // Bill Date = the INVOICE's own date (never the entry date), with
        // the due date counted from it via PO / vendor credit terms.
        bill_date: r.invoice_date || prev.bill_date,
        due_date: dueDateFor(r.invoice_date || prev.bill_date, poId, r.vendor || prev.vendor),
        purchase_category: prev.purchase_category || categoryFromVendor(r.vendor || prev.vendor),
      }));

      // Auto-fill line items from BOTH receipt lines AND packing
      // materials. A receipt that only has packing-material rows
      // (allowed since the approval rules were relaxed) must still
      // produce a Bill with the packing items so the vendor can be
      // invoiced for them.
      const receiptLines = r.receipt_lines || [];
      const packingLines = r.packing_materials || [];
      const goodsLines = receiptLines.map(rl => {
        // Receipt lines carry one of three FKs — read whichever is
        // set, and carry item_type forward so the bill line save
        // routes to the matching FK column.
        const itemType = (rl.item_type || 'PRODUCT').toUpperCase();
        const itemId = rl.product || rl.machinery || rl.service_catalogue || rl.product_service || '';
        const prod = productOptions.find(p => p.value === itemId);
        const billed = billedQtyUom(rl, parseFloat(rl.quantity_received) || 1, rl.uom || (prod ? prod.uom : ''));
        const qty = billed.qty;
        const netQty = billed.otherUnit ? NaN : parseFloat(rl.net_quantity);
        const diffQty = !isNaN(netQty) ? Math.round((qty - netQty) * 100) / 100 : null;
        return {
          item_type: itemType,
          product: itemId,
          item_name: rl.item_name || rl.product_name || '',
          po_line_id: rl.po_line || '',
          description: rl.item_name || rl.product_name || (prod ? prod.label : ''),
          quantity: String(qty),
          max_quantity: qty,
          net_quantity: !isNaN(netQty) ? netQty : null,
          diff_quantity: diffQty,
          uom: billed.uom,
          // Invoice-sourced pricing captured on the receipt line.
          rate: rl.rate != null && rl.rate !== '' ? String(rl.rate) : '0',
          po_rate: null,
          discount_percent: '0',
          tax_percent: rl.gst_percentage != null && rl.gst_percentage !== '' ? String(rl.gst_percentage) : '0',
          cgst_percent: rl.cgst_percentage != null && rl.cgst_percentage !== '' ? String(rl.cgst_percentage) : '',
          sgst_percent: rl.sgst_percentage != null && rl.sgst_percentage !== '' ? String(rl.sgst_percentage) : '',
          igst_percent: rl.igst_percentage != null && rl.igst_percentage !== '' ? String(rl.igst_percentage) : '',
          hsn_code: rl.hsn_code || '',
          amount: (() => {
            const rr = parseFloat(rl.rate) || 0;
            const gg = parseFloat(rl.gst_percentage) || 0;
            return (qty * rr * (1 + gg / 100)).toFixed(2);
          })(),
        };
      });
      const newLines = [...goodsLines, ...packingLines.map(packingLineToBillLine)];
      if (newLines.length > 0) {
        setLines(newLines);
      }

      // If PO exists, fetch PO lines for rates — match by po_line ID for accuracy
      if (poId) {
        const selectedPO = poRaw.find(po => po.id === poId);
        if (selectedPO && selectedPO.po_lines) {
          setLines(prev => prev.map(line => {
            // Match by po_line ID first, fall back to product match
            const poLine = line.po_line_id
              ? selectedPO.po_lines.find(pl => pl.id === line.po_line_id)
              : selectedPO.po_lines.find(pl => pl.product_service === line.product);
            if (poLine) {
              // The INVOICE (receipt) data wins — the PO only fills gaps on
              // lines that carried no rate/GST from the receipt.
              if ((parseFloat(line.rate) || 0) > 0 || (parseFloat(line.tax_percent) || 0) > 0) {
                return line;
              }
              const rate = parseFloat(poLine.unit_price) || 0;
              const gst = parseFloat(poLine.gst) || 0;
              const qty = parseFloat(line.quantity) || 0;
              const base = qty * rate;
              const withTax = base + (base * gst / 100);
              return {
                ...line,
                rate: String(rate),
                po_rate: rate,
                tax_percent: String(gst),
                amount: withTax.toFixed(2),
              };
            }
            return line;
          }));
        }
      }
    }).catch(() => {});
  };

  // Auto-fill from receipt_id query param when redirected from Receipt page
  const [prefillReceiptData, setPrefillReceiptData] = useState(null);

  // Auto-fill from receipt_id query param — fetch receipt + PO data directly
  useEffect(() => {
    const receiptId = searchParams.get('receipt_id');
    if (!receiptId || prefillReceiptData) return;

    // Fetch receipt attachments for the inherited section
    apiClient.get(`/api/purchase/attachments/?module=RECEIPT&record_id=${receiptId}`)
      .then(aRes => setReceiptAttachments(aRes.data?.results || aRes.data || []))
      .catch(() => {});

    apiClient.get(`/api/purchase/receipts/${receiptId}/`).then(async (res) => {
      setPrefillReceiptData(res.data);
      const r = res.data;
      const poId = (r.linked_pos || [])[0] || '';

      setFormData(prev => ({
        ...prev,
        receipt_advice: receiptId,
        vendor: r.vendor || prev.vendor,
        purchase_order: poId,
        warehouse: r.warehouse || prev.warehouse,
        vendor_invoice_no: prev.vendor_invoice_no || r.invoice_no || '',
        // Bill Date = the INVOICE's own date (never the entry date), with
        // the due date counted from it via PO / vendor credit terms.
        bill_date: r.invoice_date || prev.bill_date,
        due_date: dueDateFor(r.invoice_date || prev.bill_date, poId, r.vendor || prev.vendor),
        purchase_category: prev.purchase_category || categoryFromVendor(r.vendor || prev.vendor),
      }));

      // Build line items from BOTH receipt lines AND packing materials —
      // a packing-only receipt (allowed by the updated approval rules)
      // would otherwise produce an empty Line Items table here.
      const receiptLines = r.receipt_lines || [];
      const packingLines = r.packing_materials || [];
      const goodsLines = receiptLines.map(rl => {
        const itemType = (rl.item_type || 'PRODUCT').toUpperCase();
        const itemId = rl.product || rl.machinery || rl.service_catalogue || rl.product_service || '';
        const billed = billedQtyUom(rl, parseFloat(rl.quantity_received) || 1, rl.uom);
        const qty = billed.qty;
        const netQty = billed.otherUnit ? NaN : parseFloat(rl.net_quantity);
        const diffQty = !isNaN(netQty) ? Math.round((qty - netQty) * 100) / 100 : null;
        const rlRate = parseFloat(rl.rate) || 0;
        const rlGst = parseFloat(rl.gst_percentage) || 0;
        const rlBase = qty * rlRate;
        const rlAmount = rlBase + (rlBase * rlGst / 100);
        return {
          item_type: itemType,
          product: itemId,
          item_name: rl.item_name || rl.product_name || '',
          po_line_id: rl.po_line || '',
          description: rl.item_name || rl.product_name || '',
          quantity: String(qty),
          max_quantity: qty,
          net_quantity: !isNaN(netQty) ? netQty : null,
          diff_quantity: diffQty,
          uom: billed.uom,
          rate: String(rlRate),
          po_rate: null,
          discount_percent: '0',
          tax_percent: String(rlGst),
          cgst_percent: rl.cgst_percentage != null && rl.cgst_percentage !== '' ? String(rl.cgst_percentage) : '',
          sgst_percent: rl.sgst_percentage != null && rl.sgst_percentage !== '' ? String(rl.sgst_percentage) : '',
          igst_percent: rl.igst_percentage != null && rl.igst_percentage !== '' ? String(rl.igst_percentage) : '',
          hsn_code: rl.hsn_code || '',
          amount: rlAmount.toFixed(2),
        };
      });
      let newLines = [...goodsLines, ...packingLines.map(packingLineToBillLine)];

      // Fetch PO directly to get rates & GST — match by po_line ID
      if (poId) {
        try {
          const poRes = await apiClient.get(`/api/purchase/orders/${poId}/`);
          const poData = poRes.data;
          if (poData?.po_lines) {
            newLines = newLines.map(line => {
              const poLine = line.po_line_id
                ? poData.po_lines.find(pl => pl.id === line.po_line_id)
                : poData.po_lines.find(pl => pl.product_service === line.product);
              if (poLine) {
                // Invoice (receipt) data wins — PO only fills gaps.
                if ((parseFloat(line.rate) || 0) > 0 || (parseFloat(line.tax_percent) || 0) > 0) {
                  return line;
                }
                const rate = parseFloat(poLine.unit_price) || 0;
                const gst = parseFloat(poLine.gst) || 0;
                const qty = parseFloat(line.quantity) || 0;
                const base = qty * rate;
                const withTax = base + (base * gst / 100);
                return {
                  ...line,
                  rate: String(rate),
                  po_rate: rate,
                  tax_percent: String(gst),
                  amount: withTax.toFixed(2),
                };
              }
              return line;
            });
          }
        } catch {}
      }

      // Fallback for Direct Receipts: if lines still have rate=0 and
      // the receipt header carries an invoice_amount, distribute it
      // evenly across all lines so the bill total isn't zero.
      const invoiceAmt = parseFloat(r.invoice_amount) || 0;
      setReceiptInvoiceAmt(invoiceAmt);
      // Shipping / freight / packing charges read off the vendor bill.
      const rc = Array.isArray(r.invoice_charges) ? r.invoice_charges : [];
      if (rc.length) {
        const known = new Set(CHARGE_TYPES.map(t => t.value));
        setAdditionalCharges(rc.map(c => ({
          type: known.has(c.type) ? c.type : 'OTHER',
          label: c.label || '',
          amount: String(c.amount ?? ''),
          gst: c.gst != null ? String(c.gst) : '',
          add_to_total: true,
        })));
        setChargesRemarks(prev => prev || `From vendor invoice ${r.invoice_no || ''}`.trim());
      }
      const allZero = invoiceAmt > 0 && newLines.every(l => parseFloat(l.rate) === 0);
      if (allZero && newLines.length > 0) {
        const perLine = Math.round((invoiceAmt / newLines.length) * 100) / 100;
        newLines = newLines.map(l => {
          const qty = parseFloat(l.quantity) || 1;
          const rate = Math.round((perLine / qty) * 100) / 100;
          const base = qty * rate;
          const gst = parseFloat(l.tax_percent) || 0;
          const amount = base + (base * gst / 100);
          return { ...l, rate: String(rate), amount: amount.toFixed(2) };
        });
      }

      setLines(newLines);
    }).catch(() => {});
  }, [searchParams]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    vld.clearAll();
    if (vendorCompanyMismatch) {
      toast.error(vendorCompanyMismatch);
      return;
    }
    // Validate quantities and rates before submit
    for (const line of lines) {
      if (!line.product) continue;
      const qty = parseFloat(line.quantity) || 0;
      if (qty <= 0) { toast.error('Quantity must be greater than 0.'); vld.highlight('line_items', 'Quantity must be greater than 0.'); return; }
      if (line.max_quantity && Math.abs(qty - line.max_quantity) > 0.001) {
        toast.error('Quantity cannot be changed. Bill quantity must match the linked Receipt quantity.');
        vld.highlight('line_items', 'Bill quantity must match the linked Receipt quantity.');
        return;
      }
      // Rate must match PO price
      if (line.po_rate !== null && line.po_rate !== undefined) {
        const rate = parseFloat(line.rate) || 0;
        if (Math.abs(rate - line.po_rate) > 0.001) {
          toast.error('Unit price cannot be changed. It must match the linked Purchase Order price.');
          vld.highlight('line_items', 'Unit price must match the linked Purchase Order price.');
          return;
        }
      }
    }
    if (chargesHaveValue(additionalCharges) && !chargesRemarks.trim()) {
      toast.error('Remarks are required when additional charges are added.');
      vld.highlight('charges_remarks', 'Remarks are required when additional charges are added.');
      return;
    }
    setIsLoading(true);
    try {
      const payload = cleanFormData({
        ...formData,
        subtotal: subtotal.toFixed(2),
        discount_amount: totalDiscount.toFixed(2),
        tax_amount: (totalTax + chargesGst).toFixed(2),
        adjustment: roundOff.toFixed(2),
        other_charges: onBillFreight.toFixed(2),
        total_amount: totalAmount.toFixed(2),
        additional_charges: additionalCharges.filter(c => parseFloat(c.amount) > 0),
        additional_charges_remarks: chargesRemarks.trim(),
        bill_lines: lines.filter(l => l.product).map(l => {
          // Route the picked id to the matching FK column based on
          // item_type. Goods (default) keep `product` for back-compat.
          const itemType = (l.item_type || 'PRODUCT').toUpperCase();
          // Machine spares are MACHINERY Products now → save to `product`.
          const fkPair = itemType === 'SERVICE'
            ? { service_catalogue: l.product }
            : { product: l.product };
          return {
            ...fkPair,
            description: l.description,
            quantity: l.quantity,
            uom: l.uom,
            rate: l.rate,
            discount_percent: l.discount_percent,
            tax_percent: l.tax_percent,
            cgst_percent: l.cgst_percent === '' || l.cgst_percent == null ? null : l.cgst_percent,
            sgst_percent: l.sgst_percent === '' || l.sgst_percent == null ? null : l.sgst_percent,
            igst_percent: l.igst_percent === '' || l.igst_percent == null ? null : l.igst_percent,
            hsn_code: l.hsn_code || '',
            amount: l.amount,
          };
        }),
      });
      const res = await apiClient.post('/api/purchase/bills/', payload);
      const newId = res.data?.id;

      // Use ref for latest pending files (avoids stale closure)
      const filesToUpload = pendingAttachmentsRef.current;
      if (filesToUpload.length > 0 && newId) {
        await uploadPendingFiles('BILL', newId, filesToUpload);
      }

      toast.success('Vendor Bill created successfully!');
      navigate('/purchase/bills');
    } catch (error) {
      toast.error(getApiErrorMessage(error));
    } finally {
      setIsLoading(false);
    }
  };

  const inputClass = "w-full border border-slate-200 rounded px-2 py-1 text-xs focus:ring-1 focus:ring-primary-500 focus:border-primary-400";
  const lockedInputClass = `${inputClass} bg-slate-100 cursor-not-allowed`;
  const labelClass = "block text-[11px] font-semibold text-slate-600 mb-0.5";

  return (
    <MainLayout>
      <PageHeader
        title={formData.is_expense ? 'New Expense' : 'Create Vendor Bill'}
        subtitle={formData.is_expense ? 'Booked to the Expense Register (excluded from purchase totals)' : undefined}
        hideCompanyFilter
        breadcrumbs={formData.is_expense ? [
          { label: 'Expenses', path: '/expenses/entries' },
          { label: 'Expense Entries', path: '/expenses/entries' },
          { label: 'New Expense' },
        ] : [
          { label: 'Purchase', path: '/purchase' },
          { label: 'Bills', path: '/purchase/bills' },
          { label: 'New Bill' },
        ]}
      />
      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        <form onSubmit={handleSubmit}>
          <EditGate canEdit={editable} className="space-y-2">
          <div className="lg:grid lg:grid-cols-[1fr_260px] lg:gap-3">
          {/* ── LEFT COLUMN ── */}
          <div className="space-y-2 min-w-0">
          {/* Bill Details */}
          <div>
            <h3 className="text-xs font-semibold text-slate-800 mb-1 pb-0.5 border-b">Bill Details</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-3 xl:grid-cols-3 gap-x-2 gap-y-1">
              {!isHidden('receipt_advice') && (
              <div>
                <label className={labelClass}>Receipt Advice <span className="text-red-500">*</span></label>
                {searchParams.get('receipt_id') && formData.receipt_advice ? (
                  <input type="text" readOnly value={prefillReceiptData?.receipt_advice_no || formData.receipt_advice} className={`${inputClass} bg-slate-50 cursor-not-allowed`} />
                ) : (
                  <CustomSelect name="receipt_advice" value={formData.receipt_advice} onChange={handleReceiptChange} required disabled={isReadOnly('receipt_advice')} className={isReadOnly('receipt_advice') ? lockedInputClass : inputClass}>
                    <option value="">Select Receipt Advice</option>
                    {receiptOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </CustomSelect>
                )}
              </div>
              )}
              {!isHidden('vendor') && (
              <div>
                <label className={labelClass}>Vendor <span className="text-red-500">*</span></label>
                <CustomSelect name="vendor" value={formData.vendor} onChange={handleChange} required disabled={isReadOnly('vendor')} className={isReadOnly('vendor') ? lockedInputClass : inputClass}>
                  <option value="">Select Vendor</option>
                  {vendorOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
                {vendorCompanyMismatch && <p className="mt-0.5 text-[11px] font-medium text-red-600">{vendorCompanyMismatch}</p>}
              </div>
              )}
              {!isHidden('purchase_order') && (
              <div>
                <label className={labelClass}>Purchase Order</label>
                {searchParams.get('receipt_id') && formData.purchase_order ? (
                  <input type="text" readOnly value={prefillReceiptData?.linked_po_numbers?.[0] || poOptions.find(o => o.value === formData.purchase_order)?.label || formData.purchase_order} className={`${inputClass} bg-slate-50 cursor-not-allowed`} />
                ) : (
                  <CustomSelect name="purchase_order" value={formData.purchase_order} onChange={handleChange} disabled={isReadOnly('purchase_order')} className={isReadOnly('purchase_order') ? lockedInputClass : inputClass}>
                    <option value="">Select PO (optional)</option>
                    {poOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </CustomSelect>
                )}
              </div>
              )}
              {!isHidden('vendor_invoice_no') && (
              <div>
                <label className={labelClass}>Vendor Invoice No</label>
                <input type="text" name="vendor_invoice_no" value={formData.vendor_invoice_no} onChange={handleChange} disabled={isReadOnly('vendor_invoice_no')} className={isReadOnly('vendor_invoice_no') ? lockedInputClass : inputClass} placeholder="Vendor's invoice number" />
              </div>
              )}
              {!isHidden('bill_date') && (
              <div>
                <label className={labelClass}>Bill Date <span className="text-red-500">*</span></label>
                <CustomDatePicker name="bill_date" value={formData.bill_date} onChange={handleChange} required disabled={isReadOnly('bill_date')} className={isReadOnly('bill_date') ? lockedInputClass : inputClass} />
              </div>
              )}
              {!isHidden('due_date') && (
              <div>
                <label className={labelClass}>Due Date</label>
                <CustomDatePicker name="due_date" value={formData.due_date} onChange={handleChange} disabled={isReadOnly('due_date')} className={isReadOnly('due_date') ? lockedInputClass : inputClass} />
              </div>
              )}
              {!isHidden('warehouse') && (
              <div>
                <label className={labelClass}>Warehouse <span className="text-red-500">*</span></label>
                <CustomSelect name="warehouse" value={formData.warehouse} onChange={handleChange} required className={inputClass}>
                  <option value="">Select Warehouse</option>
                  {warehouseOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                </CustomSelect>
              </div>
              )}
              {!isHidden('purchase_category') && (
              <div>
                <label className={labelClass}>Category</label>
                <CustomSelect name="purchase_category" value={formData.purchase_category} onChange={handleChange} className={inputClass}>
                  <option value="">— Unclassified —</option>
                  <option value="RM">RM Purchase</option>
                  <option value="PACKING">Packing Material</option>
                  <option value="MAIZE">Maize Purchase</option>
                  <option value="BOUGHT_NOTE">Bought Note (Exempt)</option>
                  <option value="FRUIT">Fruit Purchase</option>
                  <option value="FREIGHT">Freight / Transport</option>
                  <option value="EXPENSES">Expenses</option>
                  <option value="MACHINERY">Machinery / Capital</option>
                </CustomSelect>
              </div>
              )}
            </div>
          </div>

          {/* Payment Terms Note — derived from the linked PO's
              payment_terms so the day count matches what the operator
              actually agreed on. Previously hardcoded to "15 days"
              regardless of the PO's NET_15 / NET_30 / NET_45 setting. */}
          {(() => {
            const linkedPo = (poRaw || []).find(po => String(po.id) === String(formData?.purchase_order));
            const terms = linkedPo?.payment_terms || '';
            let message = '';
            const m = String(terms).match(/^NET_?(\d+)$/i);
            if (m) {
              message = `Payment should be made within ${m[1]} days from the billing date.`;
            } else if (terms === 'ADVANCE') {
              message = 'Payment is required in advance.';
            } else if (terms === 'COD') {
              message = 'Payment is due on delivery (Cash on Delivery).';
            }
            if (!message) return null;
            return (
              <div className="bg-amber-50 border-l-2 border-amber-400 px-2 py-1 rounded-r">
                <p className="text-[11px] font-medium text-amber-800">{message}</p>
              </div>
            );
          })()}

          {/* Line Items */}
          <div data-field="line_items">
            <h3 className={`text-xs font-semibold text-slate-800 mb-1 pb-0.5 border-b ${vld.fieldClass('line_items')}`}>Line Items</h3>
            {vld.errorMsg('line_items')}
            <div className="overflow-x-auto ios-scroll">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-gradient-to-r from-primary-50/70 to-sky-50/40 border-b">
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 w-7">#</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 min-w-[160px]">Product</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 min-w-[100px]">Description</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600" style={{ minWidth: 96 }}>Qty</th>
                    <th className="text-right px-1.5 py-1.5 font-medium text-slate-600 w-16">Diff in Qty</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600" style={{ minWidth: 72 }}>UOM</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600" style={{ minWidth: 110 }}>Rate</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 w-16">Disc %</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 min-w-[120px]">GST (CGST/SGST or IGST)</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 w-14" title="Combined total — computed from the split">Tax %</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 w-20">HSN</th>
                    <th className="text-left px-1.5 py-1.5 font-medium text-slate-600 w-24">Amount</th>
                    <th className="w-8"></th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, idx) => (
                    <tr key={idx} className="border-b">
                      <td className="px-1.5 py-1 text-slate-500">{idx + 1}</td>
                      <td className="px-1.5 py-0.5">
                        {/* Lines auto-filled from a Receipt are
                            read-only (locked to the receipt's item) so
                            the user can't accidentally swap a Machinery
                            line back to a Product. Manually-added lines
                            (no max_quantity) get the unified dropdown
                            with Products / Machinery / Services
                            grouped by type. */}
                        {line.max_quantity ? (
                          <div className="flex items-center gap-1">
                            <span className="text-xs text-slate-800">{line.item_name || line.description || '-'}</span>
                            {line.item_type && line.item_type !== 'PRODUCT' && (
                              <span className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                line.item_type === 'MACHINERY' ? 'bg-indigo-50 text-indigo-700' : 'bg-emerald-50 text-emerald-700'
                              }`}>
                                {line.item_type === 'MACHINERY' ? 'Machinery' : 'Service'}
                              </span>
                            )}
                          </div>
                        ) : (
                          <CustomSelect
                            value={line.product ? `${(line.item_type || 'PRODUCT').toUpperCase()}:${line.product}` : ''}
                            onChange={e => {
                              const v = e.target.value;
                              if (!v) {
                                handleLineChange(idx, 'product', '');
                                return;
                              }
                              const ci = v.indexOf(':');
                              const type = ci >= 0 ? v.slice(0, ci) : 'PRODUCT';
                              const id = ci >= 0 ? v.slice(ci + 1) : v;
                              setLines(prev => prev.map((row, ri) => ri === idx ? {
                                ...row,
                                item_type: type,
                                product: id,
                              } : row));
                            }}
                            className={inputClass}
                          >
                            <option value="">Select Item</option>
                            {['PRODUCT', 'MACHINERY', 'SERVICE'].map(type => {
                              const items = (purchaseItems || []).filter(it => it.item_type === type);
                              if (items.length === 0) return null;
                              const groupLabel = type === 'PRODUCT' ? 'Products' : type === 'MACHINERY' ? 'Machinery' : 'Services';
                              return (
                                <optgroup key={type} label={groupLabel}>
                                  {items
                                    .slice()
                                    .sort((a, b) => (a.item_name || '').localeCompare(b.item_name || ''))
                                    .map(it => (
                                      <option key={`${it.item_type}:${it.item_id}`} value={`${it.item_type}:${it.item_id}`}>
                                        {it.label || it.item_name}
                                      </option>
                                    ))}
                                </optgroup>
                              );
                            })}
                          </CustomSelect>
                        )}
                      </td>
                      <td className="px-1.5 py-0.5"><input type="text" value={line.description} onChange={e => handleLineChange(idx, 'description', e.target.value)} className={inputClass} /></td>
                      <td className="px-1.5 py-0.5"><input type="number" step="0.01" min="0.01" value={line.quantity} readOnly={!!line.max_quantity} onChange={e => handleLineChange(idx, 'quantity', e.target.value)} className={line.max_quantity ? `${inputClass} bg-slate-50 cursor-not-allowed` : inputClass} style={{ minWidth: 88 }} title={line.max_quantity ? `Locked to receipt quantity: ${line.max_quantity}` : ''} /></td>
                      <td className="px-1.5 py-0.5 text-right">
                        {line.diff_quantity != null ? (
                          <span className={`font-medium ${line.diff_quantity > 0 ? 'text-red-600' : line.diff_quantity < 0 ? 'text-amber-600' : 'text-emerald-600'}`}>
                            {Number(line.diff_quantity).toFixed(2)}
                          </span>
                        ) : <span className="text-slate-400">-</span>}
                      </td>
                      <td className="px-1.5 py-0.5"><input type="text" value={line.uom} onChange={e => handleLineChange(idx, 'uom', e.target.value)} className={inputClass} style={{ minWidth: 64 }} /></td>
                      <td className="px-1.5 py-0.5"><input type="number" step="0.01" value={line.rate} readOnly={line.po_rate !== null && line.po_rate !== undefined} onChange={e => handleLineChange(idx, 'rate', e.target.value)} className={line.po_rate !== null && line.po_rate !== undefined ? `${inputClass} bg-slate-50 cursor-not-allowed` : inputClass} style={{ minWidth: 100 }} title={line.po_rate !== null && line.po_rate !== undefined ? `Locked to PO price: ${line.po_rate}` : ''} /></td>
                      <td className="px-1.5 py-0.5"><input type="number" step="0.01" value={line.discount_percent} onChange={e => handleLineChange(idx, 'discount_percent', e.target.value)} className={inputClass} /></td>
                      <td className="px-1.5 py-0.5">
                        {/* Manual GST fallback: type CGST+SGST, or IGST. Filling one
                            side clears the other; Tax % derives automatically. */}
                        <div className="flex items-center gap-1">
                          <input type="number" step="0.01" min="0" max="100" value={line.cgst_percent ?? ''} onChange={e => handleLineChange(idx, 'cgst_percent', e.target.value)} placeholder="CGST" title="CGST %" className={inputClass} style={{ width: 54 }} />
                          <input type="number" step="0.01" min="0" max="100" value={line.sgst_percent ?? ''} onChange={e => handleLineChange(idx, 'sgst_percent', e.target.value)} placeholder="SGST" title="SGST %" className={inputClass} style={{ width: 54 }} />
                          <span className="text-slate-300 text-[10px]">or</span>
                          <input type="number" step="0.01" min="0" max="100" value={line.igst_percent ?? ''} onChange={e => handleLineChange(idx, 'igst_percent', e.target.value)} placeholder="IGST" title="IGST %" className={inputClass} style={{ width: 54 }} />
                        </div>
                      </td>
                      <td className="px-1.5 py-0.5">
                        <span className="inline-block px-2 py-1 rounded bg-slate-50 border border-slate-200 text-xs text-slate-700 min-w-[44px] text-center" title="Combined GST total (auto)">{line.tax_percent || '0'}</span>
                      </td>
                      <td className="px-1.5 py-0.5"><input type="text" value={line.hsn_code ?? ''} onChange={e => handleLineChange(idx, 'hsn_code', e.target.value)} placeholder="HSN" className={inputClass} style={{ minWidth: 72 }} /></td>
                      <td className="px-1.5 py-1 font-medium tabular-nums">{'\u20B9'}{(parseFloat(line.amount) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
                      <td className="px-1 py-0.5">
                        {lines.length > 1 && (
                          <button type="button" onClick={() => removeLine(idx)} className="text-red-500 hover:text-red-700 text-[10px]">Remove</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" onClick={addLine} className="mt-2 px-3 py-1.5 text-xs text-primary-600 border border-primary-300 rounded hover:bg-primary-50">
              + Add Item
            </button>
          </div>

          {/* Additional charges (shipping / courier / custom) */}
          <div data-field="charges_remarks">
          <AdditionalCharges
            charges={additionalCharges}
            remarks={chargesRemarks}
            withGst
            onChange={({ charges, remarks }) => { setAdditionalCharges(charges); vld.clearError('charges_remarks'); setChargesRemarks(remarks); }}
          />
          {vld.errorMsg('charges_remarks')}
          </div>
          </div>{/* end LEFT COLUMN */}

          {/* ── RIGHT COLUMN (sticky summary sidebar) ── */}
          <div className="mt-2 lg:mt-0">
            <div className="lg:sticky lg:top-2 space-y-2">
          {/* Summary */}
          <div className="bg-slate-50/80 border border-slate-200 rounded-lg p-2.5">
            <h3 className="text-xs font-semibold text-slate-800 mb-1 pb-0.5 border-b">Summary</h3>
            <div className="space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-500">Subtotal</span>
                <span className="font-medium tabular-nums">{'\u20B9'}{subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex justify-between text-red-600">
                <span>Discount</span>
                <span className="tabular-nums">-{'\u20B9'}{totalDiscount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Tax</span>
                <span className="tabular-nums">{'\u20B9'}{(totalTax + chargesGst).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
              {chargesBase > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Charges{onBillFreight > 0 ? ' (freight)' : ''}</span>
                  <span className="tabular-nums">{'\u20B9'}{chargesBase.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-slate-500" title="Auto: matches the vendor's invoice total (within ₹1), else nearest rupee. Type to override.">
                  Round off{roundOffInput !== null && (
                    <button type="button" onClick={() => setRoundOffInput(null)} className="ml-1 text-[10px] text-primary-600 underline">auto</button>
                  )}
                </span>
                <input
                  type="number" step="0.01"
                  value={roundOffInput !== null ? roundOffInput : autoRoundOff.toFixed(2)}
                  onChange={(e) => setRoundOffInput(e.target.value)}
                  className="w-20 text-right tabular-nums px-1 py-0.5 border border-slate-200 rounded text-xs bg-white"
                />
              </div>
              <div className="flex justify-between pt-1.5 border-t border-slate-200 font-bold text-sm">
                <span>Total</span>
                <span className="tabular-nums">{'\u20B9'}{totalAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
              </div>
            </div>
          </div>

          {/* Notes & Attachments — stacked in sidebar */}
          <div className="divide-y divide-slate-100 compact-sections">
              {!isHidden('terms_and_conditions') && (
              <div>
                <label className={labelClass}>Terms & Conditions</label>
                <textarea name="terms_and_conditions" value={formData.terms_and_conditions} onChange={handleChange} disabled={isReadOnly('terms_and_conditions')} className={isReadOnly('terms_and_conditions') ? lockedInputClass : inputClass} />
              </div>
              )}
              {!isHidden('notes') && (
              <div>
                <label className={labelClass}>Notes</label>
                <textarea name="notes" value={formData.notes} onChange={handleChange} disabled={isReadOnly('notes')} className={isReadOnly('notes') ? lockedInputClass : inputClass} />
              </div>
              )}
              <div>
                <label className={labelClass}>Attachments</label>
                <FileAttachments module="BILL" recordId={null} compact onPendingChange={(files) => { pendingAttachmentsRef.current = files; setPendingAttachments(files); }} />
                {receiptAttachments.length > 0 && (
                  <div className="mt-1 space-y-0.5">
                    <p className="text-[10px] font-semibold text-blue-700">From Receipt ({receiptAttachments.length})</p>
                    {receiptAttachments.map(f => (
                      <div key={f.id} className="flex items-center gap-1 text-[10px]">
                        <FileText size={10} className="text-blue-600 shrink-0" />
                        <span className="truncate text-slate-700" title={f.file_name}>{f.file_name}</span>
                        <a href={f.file} target="_blank" rel="noopener noreferrer" className="text-primary-600 hover:underline shrink-0">View</a>
                      </div>
                    ))}
                  </div>
                )}
              </div>
          </div>

          {/* Action buttons */}
          <div className="flex flex-col gap-1.5 pt-2 border-t">
            <button type="submit" disabled={isLoading} className="w-full px-4 py-2 bg-primary-600 text-white rounded text-xs font-semibold hover:bg-primary-700 disabled:opacity-50">
              {isLoading ? 'Saving...' : 'Save Bill'}
            </button>
            <button type="button" onClick={() => navigate(-1)} className="w-full px-3 py-1 border border-slate-200 rounded text-[11px] font-medium text-slate-700 hover:bg-slate-50">Cancel</button>
          </div>
            </div>
          </div>{/* end RIGHT COLUMN */}
          </div>{/* end 2-col grid */}
          </EditGate>
        </form>
      </div>
    </MainLayout>
  );
}
