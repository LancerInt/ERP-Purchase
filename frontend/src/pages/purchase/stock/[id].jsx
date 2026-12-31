// Stock → product movement history: the latest opening per warehouse, then each
// receipt (incl. packing materials), return (in) and each use / damage / scrap
// (out) after it, with a running balance that builds this product's on-hand.
import { useState, useEffect, useCallback } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { MinusCircle } from 'lucide-react';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import DataTable from '../../../components/common/DataTable';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';
import apiClient from '../../../utils/api.js';
import StockMovementModal from './StockMovementModal.jsx';

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const fmtDate = (d) => d ? new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const todayISO = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export default function StockProductDetail() {
  const { id } = useParams();
  const [searchParams] = useSearchParams();
  const { company } = useGlobalCompany();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState(null);   // movement box open?

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      if (company) p.set('company', company);
      const asOf = searchParams.get('as_of');
      if (asOf) p.set('as_of', asOf);
      const { data } = await apiClient.get(`/api/purchase/stock/${id}/?${p.toString()}`);
      setData(data);
    } catch (e) {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [id, company, searchParams]);

  useEffect(() => { load(); }, [load]);

  const warehouses = (data?.by_warehouse || []).map((w) => ({
    id: w.warehouse_id, name: w.warehouse, on_hand: Number(w.on_hand || 0), opening_date: w.opening_date,
  }));

  const TYPE_CLS = {
    'Opening Stock': 'bg-slate-50 text-slate-600 border-slate-200',
    'Receipt': 'bg-emerald-50 text-emerald-700 border-emerald-200',
    'Bill': 'bg-sky-50 text-sky-700 border-sky-200',
    'Issued': 'bg-rose-50 text-rose-700 border-rose-200',
    'Returned': 'bg-teal-50 text-teal-700 border-teal-200',
    'Damage': 'bg-amber-50 text-amber-700 border-amber-200',
    'Scrap': 'bg-slate-100 text-slate-700 border-slate-300',
    'Transfer In': 'bg-teal-50 text-teal-700 border-teal-200',
    'Transfer Out': 'bg-orange-50 text-orange-700 border-orange-200',
    'Shifting In': 'bg-cyan-50 text-cyan-700 border-cyan-200',
    'Shifting Out': 'bg-amber-50 text-amber-700 border-amber-200',
  };
  const columns = [
    { key: 'date', label: 'Date', sortable: true, render: (v) => fmtDate(v) },
    { key: 'type', label: 'Type', sortable: true,
      render: (v) => <span className={`inline-block text-[10px] font-semibold rounded px-1.5 py-0.5 border ${TYPE_CLS[v] || 'bg-slate-50 text-slate-600 border-slate-200'}`}>{v}</span> },
    { key: 'reference', label: 'Reference', sortable: true },
    { key: 'vendor', label: 'Vendor', sortable: true, render: (v) => v || '—' },
    { key: 'warehouse', label: 'Warehouse', sortable: true,
      render: (v) => v ? <span className="text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 whitespace-nowrap">{v}</span> : '—' },
    { key: 'godown', label: 'Godown', sortable: true,
      render: (v) => v ? <span className="text-[11px] font-medium text-slate-600 whitespace-nowrap">{v}</span> : '—' },
    { key: 'qty_in', label: 'Qty In', align: 'right',
      render: (v) => Number(v) ? <span className="text-emerald-700">{fmtQty(v)}</span> : '—' },
    { key: 'qty_out', label: 'Qty Out', align: 'right',
      render: (v) => Number(v) ? <span className="text-rose-600">{fmtQty(v)}</span> : '—' },
    { key: 'uom', label: 'UOM', render: (v) => v ? String(v).toUpperCase() : '—' },
    { key: 'balance', label: 'Balance', align: 'right',
      render: (v) => <span className="font-semibold text-indigo-700">{fmtQty(v)}</span> },
  ];

  // Default UOM for a new usage entry: the unit on the product's most recent
  // in/out movement (receipt or prior issue), else blank.
  const defaultUom = (() => {
    const withUom = (data?.moves || []).filter((m) => m.uom);
    return withUom.length ? withUom[withUom.length - 1].uom : '';
  })();

  return (
    <MainLayout>
      <PageHeader
        title={data?.product || 'Stock'}
        breadcrumbs={[
          { label: 'Purchase', href: '/purchase/analytics' },
          { label: 'Stock', href: '/purchase/stock' },
          { label: data?.product || 'Product' },
        ]}
        actions={{ right: (
          <button type="button" disabled={!warehouses.length}
            title={warehouses.length ? 'Record used / returned / damage / scrap' : 'No stock at any warehouse yet'}
            onClick={() => setIssue(true)}
            className="inline-flex items-center gap-2 px-3 h-9 rounded-lg bg-rose-600 text-white text-sm font-medium hover:bg-rose-700 disabled:opacity-50">
            <MinusCircle size={16} /> Record movement
          </button>
        ) }}
      />

      {data && (
        <div className="mb-3 flex items-center gap-4 text-sm">
          {data.sku && <span className="text-slate-500">SKU: <span className="font-medium text-slate-700">{data.sku}</span></span>}
          <span className="text-slate-500">Used: <span className="font-semibold text-rose-600">{fmtQty(data.used)}</span></span>
          <span className="text-slate-500">On hand: <span className="font-semibold text-indigo-700">{fmtQty(data.on_hand)}</span></span>
          <span className={`inline-block text-[10px] font-semibold rounded px-1.5 py-0.5 border ${data.is_used ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-slate-50 text-slate-500 border-slate-200'}`}>
            {data.is_used ? 'Used' : 'Unused'}
          </span>
          {warehouses.length > 1 && warehouses.map((w) => (
            <span key={w.id || 'none'} className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded px-1.5 py-0.5 whitespace-nowrap">
              {w.name || 'No warehouse'}: <span className="font-semibold text-slate-700">{fmtQty(w.on_hand)}</span>
            </span>
          ))}
        </div>
      )}

      <DataTable
        dense
        persistKey="purchase-stock-moves"
        exportFileName={`stock-${(data?.product || 'product').replace(/[^\w-]+/g, '_')}`}
        columns={columns}
        data={data?.moves || []}
        isLoading={loading}
        pageSize={20}
        emptyMessage="No movements for this product."
      />

      {issue && (
        <StockMovementModal
          productId={id}
          productName={data?.product}
          uom={data?.uom || defaultUom}
          warehouses={warehouses}
          defaultWarehouseId={(warehouses.find((w) => w.id) || warehouses[0])?.id || ''}
          defaultDate={todayISO()}
          onClose={() => setIssue(null)}
          onSaved={() => { setIssue(null); load(); }}
        />
      )}
    </MainLayout>
  );
}
