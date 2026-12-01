/**
 * Branch Transfer — warehouse-to-warehouse goods transfer (Inventory).
 *
 * Goods move from a source warehouse to a destination warehouse. On DISPATCH a
 * Local Freight movement is created (In Transit); the destination confirms
 * receipt → Received. Reads /api/inventory/branch-transfers/.
 *
 * Follows the standard template: teal band PageHeader, metric band, shared
 * DataTable, global company filter.
 */
import { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import ListState from '@/components/common/ListState.jsx';
import useApiData from '../../../hooks/useApiData.js';
import apiClient from '../../../utils/api.js';
import useLookup from '../../../hooks/useLookup.js';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import { CTRL_ROW } from '@/components/common/controls';
import toast from 'react-hot-toast';
import { Plus, Truck, CheckCircle2, X, Loader2, Trash2 } from 'lucide-react';
import { formatDate, formatCurrency } from '@/utils/formatters';

const STATUS = {
  DRAFT: { label: 'Draft', cls: 'bg-slate-100 text-slate-600 border-slate-200' },
  IN_TRANSIT: { label: 'In Transit', cls: 'bg-amber-50 text-amber-700 border-amber-200' },
  RECEIVED: { label: 'Received', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  CANCELLED: { label: 'Cancelled', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};
const StatusPill = ({ s }) => {
  const m = STATUS[s] || STATUS.DRAFT;
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${m.cls}`}>{m.label}</span>;
};

export default function BranchTransferList() {
  const { company } = useGlobalCompany();
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState('');
  const period = usePeriodFilter('all');

  const endpoint = useMemo(() => {
    const p = new URLSearchParams();
    if (company) p.set('company', company);
    return `/api/inventory/branch-transfers/?${p.toString()}`;
  }, [company]);
  const { data, isLoading, error, refetch } = useApiData(endpoint);

  const rows = useMemo(() => {
    let list = Array.isArray(data) ? data : (data?.results || []);
    return list.filter((r) => period.match(r.transfer_date));
  }, [data, period]);

  const totals = useMemo(() => ({
    count: rows.length,
    draft: rows.filter((r) => r.status === 'DRAFT').length,
    transit: rows.filter((r) => r.status === 'IN_TRANSIT').length,
    received: rows.filter((r) => r.status === 'RECEIVED').length,
    value: rows.reduce((s, r) => s + Number(r.total_value || 0), 0),
  }), [rows]);

  const dispatchTransfer = async (row) => {
    setBusy(row.id);
    try {
      const { data: d } = await apiClient.post(`/api/inventory/branch-transfers/${row.id}/dispatch/`);
      toast.success(`Dispatched ${row.transfer_no} · created ${d.local_freight_no} (In Transit)`);
      refetch();
    } catch (e) { toast.error(e.response?.data?.error || 'Dispatch failed.'); }
    finally { setBusy(''); }
  };
  const confirmReceipt = async (row) => {
    const by = window.prompt ? '' : '';  // prompt blocked in some views; use a simple inline value
    setBusy(row.id);
    try {
      await apiClient.post(`/api/inventory/branch-transfers/${row.id}/confirm-receipt/`, { received_by: by });
      toast.success(`Received ${row.transfer_no} · freight closed`);
      refetch();
    } catch (e) { toast.error(e.response?.data?.error || 'Confirm failed.'); }
    finally { setBusy(''); }
  };

  const columns = [
    { key: 'transfer_no', label: 'Transfer No', sortable: true,
      render: (v, row) => (
        <div>
          <span className="font-bold text-primary-700">{v}</span>
          {row.local_freight_no && <div className="text-[10.5px] font-semibold text-indigo-600">▸ {row.local_freight_no}</div>}
        </div>
      ) },
    { key: 'transfer_date', label: 'Date', sortable: true, render: (v) => <span className="text-slate-500 whitespace-nowrap">{v ? formatDate(v) : '—'}</span> },
    { key: 'from_warehouse_name', label: 'From', sortable: true, render: (v) => <span className="font-medium whitespace-nowrap">{v || '—'}</span> },
    { key: 'to_warehouse_name', label: 'To', sortable: true, render: (v) => <span className="font-medium whitespace-nowrap">{v || '—'}</span> },
    { key: 'lines', label: 'Goods', sortable: false,
      render: (v) => (
        <div className="text-[11px] text-slate-600">
          {(v || []).slice(0, 3).map((l, i) => <div key={i}><b className="text-slate-800">{l.product_name}</b> {Number(l.quantity)} {l.uom}</div>)}
          {(v || []).length > 3 && <div className="text-slate-400">+{v.length - 3} more</div>}
        </div>
      ) },
    { key: 'transporter_name', label: 'Transporter / Lorry', sortable: true,
      render: (v, row) => <div>{v || '—'}<div className="text-[10.5px] text-slate-400 tabular-nums">{row.lorry_no || '—'}</div></div> },
    { key: 'total_value', label: 'Value', sortable: true,
      render: (v) => <span className="tabular-nums font-semibold text-slate-800">{formatCurrency(v)}</span> },
    { key: 'status', label: 'Status', sortable: true, render: (v) => <StatusPill s={v} /> },
    { key: 'action', label: '', sortable: false,
      render: (_, row) => {
        if (row.status === 'DRAFT') return (
          <button onClick={() => dispatchTransfer(row)} disabled={busy === row.id}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-sky-700 disabled:opacity-50">
            {busy === row.id ? <Loader2 size={12} className="animate-spin" /> : <Truck size={12} />} Dispatch
          </button>
        );
        if (row.status === 'IN_TRANSIT') return (
          <button onClick={() => confirmReceipt(row)} disabled={busy === row.id}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
            {busy === row.id ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />} Receipt
          </button>
        );
        return <span className="text-slate-300 text-xs">—</span>;
      } },
  ];

  return (
    <MainLayout>
      <PageHeader
        title="Branch Transfer"
        subtitle="Warehouse-to-warehouse goods transfer (branch / sister entity)"
        breadcrumbs={[{ label: 'Inventory' }, { label: 'Branch Transfer' }]}
        actions={{ right: (
          <button onClick={() => setShowNew(true)}
            className="inline-flex items-center gap-1.5 rounded bg-white px-3.5 py-2 text-sm font-bold text-[#12463c] hover:bg-teal-50">
            <Plus size={16} /> New Branch Transfer
          </button>
        ) }}
      />

      <div className={`${CTRL_ROW} mb-3`}>
        <PeriodNavigator allowAll {...period.navProps} />
      </div>

      <div className="metric-band metric-band--grid4 mb-3">
        <div className="px-3 py-2"><p className="text-[11px] text-slate-500">Transfers</p><p className="text-sm font-bold text-slate-900 tabular-nums">{totals.count}</p></div>
        <div className="px-3 py-2"><p className="text-[11px] text-slate-500">In Transit</p><p className={`text-sm font-bold money ${totals.transit ? 'text-amber-600' : 'text-slate-900'}`}>{totals.transit}</p></div>
        <div className="px-3 py-2"><p className="text-[11px] text-slate-500">Received</p><p className={`text-sm font-bold money ${totals.received ? 'text-emerald-600' : 'text-slate-900'}`}>{totals.received}</p></div>
        <div className="px-3 py-2"><p className="text-[11px] text-slate-500">Total value</p><p className="text-sm font-bold text-slate-900 money">{formatCurrency(totals.value)}</p></div>
      </div>

      <ListState error={error} onRetry={refetch} errorMessage="Failed to load branch transfers.">
        <DataTable
          persistKey="branch-transfers"
          exportFileName="branch-transfers"
          columns={columns}
          data={rows}
          isLoading={isLoading}
          pageSize={25}
          searchPlaceholder="Search transfer no, warehouse, lorry…"
        />
      </ListState>

      {showNew && <NewTransferModal company={company} onClose={() => setShowNew(false)} onSaved={() => { setShowNew(false); refetch(); }} />}
    </MainLayout>
  );
}

// ── Create modal ────────────────────────────────────────────────────
function NewTransferModal({ company, onClose, onSaved }) {
  const { options: warehouses } = useLookup('/api/warehouses/');
  const { options: transporters } = useLookup('/api/master/transporters/');
  const { options: products } = useLookup('/api/master/products/', { labelField: 'product_name' });
  const [form, setForm] = useState({
    transfer_date: new Date().toISOString().slice(0, 10),
    from_warehouse: '', to_warehouse: '', freight_ref: '', lorry_no: '', transporter: '',
  });
  const [lines, setLines] = useState([{ product: '', product_name: '', quantity: '', uom: 'KG', rate: '' }]);
  const [saving, setSaving] = useState(false);

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const setLine = (i, k, v) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, [k]: v } : l));
  const addLine = () => setLines((ls) => [...ls, { product: '', product_name: '', quantity: '', uom: 'KG', rate: '' }]);
  const delLine = (i) => setLines((ls) => ls.filter((_, j) => j !== i));

  const save = async (dispatchNow) => {
    if (!form.from_warehouse || !form.to_warehouse) { toast.error('Pick From and To warehouses.'); return; }
    if (form.from_warehouse === form.to_warehouse) { toast.error('From and To must differ.'); return; }
    setSaving(true);
    try {
      const body = {
        ...form,
        company: company || undefined,
        transporter: form.transporter || undefined,
        lines: lines.filter((l) => l.product || l.product_name).map((l) => ({
          product: l.product || undefined, product_name: l.product_name || undefined,
          quantity: l.quantity || 0, uom: l.uom || 'KG', rate: l.rate || 0,
        })),
      };
      const { data } = await apiClient.post('/api/inventory/branch-transfers/', body);
      if (dispatchNow) {
        const { data: d2 } = await apiClient.post(`/api/inventory/branch-transfers/${data.id}/dispatch/`);
        toast.success(`Dispatched ${data.transfer_no} · created ${d2.local_freight_no}`);
      } else {
        toast.success(`Saved ${data.transfer_no} as Draft`);
      }
      onSaved();
    } catch (e) { toast.error(e.response?.data?.error || e.response?.data?.detail || 'Save failed.'); }
    finally { setSaving(false); }
  };

  const sameWh = form.from_warehouse && form.from_warehouse === form.to_warehouse;

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-slate-900/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-5 py-4 bg-teal-700 text-white">
          <div><h3 className="font-bold text-[15px]">New Branch Transfer</h3><p className="text-[11.5px] opacity-90 mt-0.5">Goods move from one warehouse to another</p></div>
          <button onClick={onClose} className="w-7 h-7 grid place-items-center rounded bg-white/20 hover:bg-white/30"><X size={15} /></button>
        </div>
        <div className="p-5 max-h-[72vh] overflow-auto">
          <div className="grid grid-cols-2 gap-3">
            <Field label="From warehouse">
              <select value={form.from_warehouse} onChange={(e) => set('from_warehouse', e.target.value)} className="inp">
                <option value="">— select —</option>{warehouses.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
              </select>
            </Field>
            <Field label="To warehouse">
              <select value={form.to_warehouse} onChange={(e) => set('to_warehouse', e.target.value)} className="inp">
                <option value="">— select —</option>{warehouses.map((w) => <option key={w.value} value={w.value}>{w.label}</option>)}
              </select>
            </Field>
          </div>
          {sameWh && <p className="text-[11px] font-semibold text-rose-600 -mt-1 mb-2">From and To must be different warehouses.</p>}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Transfer date"><input type="date" value={form.transfer_date} onChange={(e) => set('transfer_date', e.target.value)} className="inp" /></Field>
            <Field label="Freight ref no"><input value={form.freight_ref} onChange={(e) => set('freight_ref', e.target.value)} placeholder="e.g. FR/5580" className="inp" /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Transporter">
              <select value={form.transporter} onChange={(e) => set('transporter', e.target.value)} className="inp">
                <option value="">— own vehicle —</option>{transporters.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </Field>
            <Field label="Lorry no"><input value={form.lorry_no} onChange={(e) => set('lorry_no', e.target.value)} placeholder="e.g. TN-66-L-2604" className="inp tabular-nums" /></Field>
          </div>

          <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-2 mt-1">Goods</p>
          {lines.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_80px_70px_70px_32px] gap-2 mb-2 items-center">
              <select value={l.product} onChange={(e) => { const p = products.find((x) => String(x.value) === e.target.value); setLine(i, 'product', e.target.value); setLine(i, 'product_name', p?.label || ''); }} className="inp">
                <option value="">— product —</option>{products.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
              </select>
              <input type="number" value={l.quantity} onChange={(e) => setLine(i, 'quantity', e.target.value)} placeholder="Qty" className="inp tabular-nums" />
              <input value={l.uom} onChange={(e) => setLine(i, 'uom', e.target.value)} placeholder="Unit" className="inp" />
              <input type="number" value={l.rate} onChange={(e) => setLine(i, 'rate', e.target.value)} placeholder="Rate" className="inp tabular-nums" />
              <button onClick={() => delLine(i)} className="h-[38px] rounded-lg bg-rose-50 text-rose-600 font-bold"><Trash2 size={13} className="mx-auto" /></button>
            </div>
          ))}
          <button onClick={addLine} className="w-full rounded-lg border border-dashed border-slate-300 py-2 text-[12px] font-semibold text-teal-700 hover:bg-teal-50">+ Add goods line</button>

          <div className="flex gap-2.5 pt-4">
            <button onClick={onClose} className="flex-1 rounded-lg border border-slate-300 py-2.5 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={() => save(false)} disabled={saving} className="flex-1 rounded-lg bg-teal-700 py-2.5 text-[13px] font-bold text-white hover:bg-teal-800 disabled:opacity-50">Save as Draft</button>
            <button onClick={() => save(true)} disabled={saving} className="flex-1 rounded-lg bg-sky-600 py-2.5 text-[13px] font-bold text-white hover:bg-sky-700 disabled:opacity-50 inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={14} className="animate-spin" />} Save &amp; Dispatch
            </button>
          </div>
        </div>
      </div>
      <style>{`.inp{width:100%;border:1px solid #cbd5e1;border-radius:9px;padding:9px 11px;font-size:13px;background:#f8fafc}`}</style>
    </div>,
    document.body,
  );
}

function Field({ label, children }) {
  return (
    <div className="mb-3">
      <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">{label}</label>
      {children}
    </div>
  );
}
