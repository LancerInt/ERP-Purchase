/**
 * RCM / Freight GST — the Tax/Compliance head view of freight reverse-charge GST.
 *
 * Reads the SAME data as the Freight Workspace RCM tab
 * (/api/purchase/freight-workspace/, the `rcm` + transporter blocks), surfaced
 * here as a standalone page under the one Tax/Compliance head.
 *
 * Plain-header template (band=false default): PageHeader + metric tiles + table.
 */
import { useMemo } from 'react';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import ListState from '@/components/common/ListState.jsx';
import useApiData from '../../../hooks/useApiData.js';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import { PeriodNavigator, usePeriodFilter } from '@/components/common/PeriodNavigator';
import { CTRL_ROW } from '@/components/common/controls';
import { formatCurrency } from '@/utils/formatters';

const TREAT = {
  RCM: { label: 'RCM', cls: 'bg-violet-50 text-violet-700 border-violet-200' },
  FWD: { label: 'Forward', cls: 'bg-sky-50 text-sky-700 border-sky-200' },
  EXEMPT: { label: 'Exempt', cls: 'bg-slate-100 text-slate-500 border-slate-200' },
};
const Pill = ({ mode, rate }) => {
  const m = TREAT[mode] || TREAT.EXEMPT;
  const label = mode === 'FWD' && rate ? `Forward ${rate}` : m.label;
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${m.cls}`}>{label}</span>;
};

export default function RcmFreightGst() {
  const { company } = useGlobalCompany();
  const period = usePeriodFilter('fy');

  const endpoint = useMemo(() => {
    const p = new URLSearchParams();
    if (company) p.set('company', company);
    if (period.range?.from) p.set('from', period.range.from);
    if (period.range?.to) p.set('to', period.range.to);
    return `/api/purchase/freight-workspace/?${p.toString()}`;
  }, [company, period.range]);
  const { data, isLoading, error, refetch } = useApiData(endpoint);

  const rcm = data?.rcm || {};
  const transporters = useMemo(() => (data?.transporters || []).filter((t) => Number(t.amount) > 0), [data]);

  // Derive each transporter's treatment pill from the advice-level tax_mode the
  // workspace already computes (rcm flag / tax_mode on the transporter rollup).
  const rows = useMemo(() => transporters.map((t) => {
    const mode = t.tax_mode || (t.rcm ? 'RCM' : 'FWD');
    return { ...t, mode };
  }), [transporters]);

  const n = (v) => Number(v || 0);
  const tiles = [
    { k: 'RCM base (GTA)', v: formatCurrency(rcm.rcm_base), s: 'reverse charge', color: 'text-violet-600', rail: 'bg-violet-500' },
    { k: 'RCM GST 5%', v: formatCurrency(rcm.rcm_gst), s: 'self-invoice · ITC', color: 'text-violet-600', rail: 'bg-violet-500' },
    { k: 'Forward GST', v: formatCurrency(n(rcm.fwd5_gst) + n(rcm.fwd18_gst)), s: '5% + 18% slabs', color: 'text-sky-600', rail: 'bg-sky-500' },
    { k: 'ITC claimable', v: formatCurrency(rcm.itc_claimable), s: 'RCM + 18% FCM', color: 'text-emerald-600', rail: 'bg-emerald-500' },
  ];

  return (
    <MainLayout>
      <PageHeader
        title="RCM / Freight GST"
        subtitle="Reverse-charge & GTA freight GST across all transporters"
        breadcrumbs={[{ label: 'Tax / Compliance' }, { label: 'RCM / Freight GST' }]}
      />

      <div className={`${CTRL_ROW} mb-3`}>
        <div className="ml-auto order-last"><PeriodNavigator allowAll {...period.navProps} /></div>
      </div>

      <ListState error={error} onRetry={refetch} errorMessage="Failed to load freight GST.">
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
          {tiles.map((t, i) => (
            <div key={i} className="relative bg-white border border-slate-200 rounded-xl px-4 py-3 overflow-hidden shadow-sm">
              <span className={`absolute left-0 top-0 bottom-0 w-1 ${t.rail}`} />
              <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">{t.k}</div>
              <div className={`font-extrabold text-xl tabular-nums mt-1 ${t.color}`}>{t.v}</div>
              <div className="text-[10px] text-slate-400 mt-0.5">{t.s}</div>
            </div>
          ))}
        </div>

        <div className="rounded-xl border border-teal-200 bg-teal-50/60 px-4 py-3 mb-4 text-[12px] text-teal-800">
          Freight GST by treatment: <b>RCM 5%</b> (GTA, reverse charge) · <b>Forward 5% / 18%</b> (GTA opted Annexure-V) · <b>Exempt</b> (non-GTA). ITC = RCM GST + 18%-forward GST (registered GTA only).
        </div>

        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="flex items-center gap-2 px-5 py-3.5 border-b border-slate-100">
            <span className="font-semibold text-slate-700 text-sm">By transporter</span>
            <span className="ml-auto text-[11px] text-slate-400">{rows.length} transporters</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]" style={{ minWidth: 560 }}>
              <thead>
                <tr className="bg-slate-50 text-slate-600 text-[10px] uppercase tracking-wide">
                  <th className="text-left font-bold px-4 py-2.5">Transporter</th>
                  <th className="text-left font-bold px-4 py-2.5">Treatment</th>
                  <th className="text-right font-bold px-4 py-2.5">Freight base</th>
                  <th className="text-left font-bold px-4 py-2.5">MSME</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && !isLoading && (
                  <tr><td colSpan={4} className="text-center text-slate-400 py-8">No freight in this period.</td></tr>
                )}
                {rows.map((t) => (
                  <tr key={t.id} className="border-t border-slate-100 hover:bg-teal-50/40">
                    <td className="px-4 py-2.5 font-semibold text-slate-800">{t.name}</td>
                    <td className="px-4 py-2.5"><Pill mode={t.mode} /></td>
                    <td className="px-4 py-2.5 text-right tabular-nums font-semibold">{formatCurrency(t.amount)}</td>
                    <td className="px-4 py-2.5">{t.is_msme ? <span className="inline-flex items-center rounded bg-amber-50 text-amber-700 px-1.5 py-0.5 text-[9px] font-extrabold">MSME</span> : <span className="text-slate-300">—</span>}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50 font-extrabold text-slate-700">
                  <td className="px-4 py-2.5" colSpan={2}>Total GST · ITC claimable</td>
                  <td className="px-4 py-2.5 text-right tabular-nums">{formatCurrency(n(rcm.rcm_gst) + n(rcm.fwd5_gst) + n(rcm.fwd18_gst))}</td>
                  <td className="px-4 py-2.5 text-emerald-600 tabular-nums">{formatCurrency(rcm.itc_claimable)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      </ListState>
    </MainLayout>
  );
}
