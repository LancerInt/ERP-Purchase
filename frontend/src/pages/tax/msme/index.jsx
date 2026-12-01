/**
 * MSME Compliance — §43B(h) / MSMED Act §15 45-day payment rule.
 *
 * Per-MSME-supplier outstanding bucketed by the 45-day (or 15-day without a
 * written agreement) payment deadline. Overdue MSME dues are disallowed as
 * expense until paid. Reads /api/purchase/msme-compliance/.
 *
 * Plain-header template (band=false default).
 */
import { useMemo } from 'react';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import ListState from '@/components/common/ListState.jsx';
import useApiData from '../../../hooks/useApiData.js';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import { formatCurrency } from '@/utils/formatters';

const CAT = {
  Micro: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  Small: 'bg-sky-50 text-sky-700 border-sky-200',
  Medium: 'bg-amber-50 text-amber-700 border-amber-200',
};
const BUCKET = {
  OVERDUE: { label: 'Disallowed', cls: 'bg-rose-50 text-rose-700' },
  DUE_SOON: { label: 'Due soon', cls: 'bg-amber-50 text-amber-700' },
  WITHIN: { label: 'Compliant', cls: 'bg-emerald-50 text-emerald-700' },
};

function DueCell({ days }) {
  if (days < 0) return <span className="font-bold text-rose-600">{-days}d overdue</span>;
  if (days <= 10) return <span className="font-bold text-amber-600">in {days}d</span>;
  return <span className="font-bold text-emerald-600">in {days}d</span>;
}

export default function MsmeCompliance() {
  const { company } = useGlobalCompany();
  const endpoint = useMemo(() => {
    const p = new URLSearchParams();
    if (company) p.set('company', company);
    return `/api/purchase/msme-compliance/?${p.toString()}`;
  }, [company]);
  const { data, isLoading, error, refetch } = useApiData(endpoint);

  const rows = data?.suppliers || [];
  const t = data?.totals || {};

  const tiles = [
    { k: 'MSME suppliers', v: data?.supplier_count ?? 0, s: 'micro + small', color: 'text-amber-600', rail: 'bg-amber-500', money: false },
    { k: 'Overdue > limit', v: formatCurrency(t.overdue), s: '§43B(h) disallowed', color: 'text-rose-600', rail: 'bg-rose-500' },
    { k: 'Due soon', v: formatCurrency(t.due_soon), s: 'pay to stay compliant', color: 'text-amber-600', rail: 'bg-amber-500' },
    { k: 'Within terms', v: formatCurrency(t.within), s: 'compliant', color: 'text-emerald-600', rail: 'bg-emerald-500' },
  ];

  return (
    <MainLayout>
      <PageHeader
        title="MSME Compliance"
        subtitle="§43B(h) 45-day payment compliance for MSME suppliers"
        breadcrumbs={[{ label: 'Tax / Compliance' }, { label: 'MSME Compliance' }]}
      />

      <ListState error={error} onRetry={refetch} errorMessage="Failed to load MSME compliance.">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          {tiles.map((tile, i) => (
            <div key={i} className="relative bg-white border border-slate-200 rounded-xl px-4 py-3 overflow-hidden shadow-sm">
              <span className={`absolute left-0 top-0 bottom-0 w-1 ${tile.rail}`} />
              <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{tile.k}</div>
              <div className={`font-extrabold text-xl tabular-nums mt-1 ${tile.color}`}>{tile.v}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">{tile.s}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-3 mb-4 text-[12px] text-teal-800">
          <b>§43B(h) / MSMED Act:</b> payments to MICRO &amp; SMALL suppliers must clear within <b>45 days</b> (15 without a written agreement). Overdue MSME dues are disallowed as expense until paid. MEDIUM has no 45-day protection.
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-3.5 border-b border-slate-100">
            <span className="font-semibold text-slate-700 text-sm">MSME dues by supplier</span>
            <span className="ml-auto text-[11px] text-slate-400">{rows.length} with outstanding · 45-day rule</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]" style={{ minWidth: 640 }}>
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-[10px] uppercase tracking-wide">
                  <th className="text-left font-bold px-4 py-2.5">Supplier</th>
                  <th className="text-left font-bold px-4 py-2.5">Category</th>
                  <th className="text-center font-bold px-4 py-2.5">Limit</th>
                  <th className="text-right font-bold px-4 py-2.5">Outstanding</th>
                  <th className="text-left font-bold px-4 py-2.5">Oldest due</th>
                  <th className="text-left font-bold px-4 py-2.5">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && !isLoading && (
                  <tr><td colSpan={6} className="text-center text-slate-400 py-8">No MSME dues outstanding.</td></tr>
                )}
                {rows.map((s) => {
                  const b = BUCKET[s.bucket] || BUCKET.WITHIN;
                  return (
                    <tr key={s.supplier_id} className="border-t border-slate-100 hover:bg-teal-50/40">
                      <td className="px-4 py-2.5 font-semibold text-slate-800">{s.supplier_name}
                        <span className="ml-1.5 text-[10px] text-slate-400">{s.supplier_type}</span>
                      </td>
                      <td className="px-4 py-2.5"><span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${CAT[s.msme_category] || 'bg-slate-100 text-slate-500 border-slate-200'}`}>{s.msme_category || '—'}</span></td>
                      <td className="px-4 py-2.5 text-center tabular-nums text-slate-500">{s.limit_days}d</td>
                      <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{formatCurrency(s.outstanding)}</td>
                      <td className="px-4 py-2.5"><DueCell days={s.oldest_days_left} /></td>
                      <td className="px-4 py-2.5"><span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold ${b.cls}`}>{b.label}</span></td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 font-extrabold text-slate-700">
                  <td className="px-4 py-2.5" colSpan={3}>Total MSME outstanding</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(t.outstanding)}</td>
                  <td className="px-4 py-2.5" colSpan={2} />
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </ListState>
    </MainLayout>
  );
}
