import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3, Package, AlertTriangle, Loader2,
  TrendingUp, ArrowRightLeft, Clock, ClipboardCheck, Box, Truck,
} from 'lucide-react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell,
} from 'recharts';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import useLookup from '../../../hooks/useLookup.js';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const fmtInt = (v) => (Number(v) || 0).toLocaleString('en-IN');
const fmtDate = (iso) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const fmtPct = (v) => `${Number(v || 0) >= 0 ? '+' : ''}${Number(v || 0).toFixed(1)}%`;

const RM_COLOR = '#10b981';
const PM_COLOR = '#0ea5e9';
const ACCENT = '#0d9488';
const ACCENT2 = '#6366f1';
const WARN_COLOR = '#f59e0b';
const DANGER_COLOR = '#ef4444';

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'health', label: 'Stock Health' },
  { key: 'issues', label: 'Issue Trends' },
  { key: 'movements', label: 'Movements' },
];

const CATEGORY_OPTIONS = [
  { value: '', label: 'All Categories' },
  { value: 'RM', label: 'Raw Materials' },
  { value: 'PM', label: 'Packing Materials' },
];

// ── Reusable sub-components ──────────────────────────────────────────

function SectionCard({ icon: Icon, title, subtitle, tone = 'slate', children, right }) {
  const toneCls = {
    slate: 'bg-slate-100 text-slate-600', indigo: 'bg-indigo-50 text-indigo-600',
    sky: 'bg-sky-50 text-sky-600', emerald: 'bg-emerald-50 text-emerald-600',
    teal: 'bg-teal-50 text-teal-600', amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
  }[tone] || 'bg-slate-100 text-slate-600';
  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`p-1 rounded-lg shrink-0 ${toneCls}`}><Icon size={15} /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-800 truncate">{title}</h2>
            {subtitle && <p className="text-[10px] text-slate-500 truncate">{subtitle}</p>}
          </div>
        </div>
        {right}
      </div>
      {children}
    </div>
  );
}

function QtyTooltip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white border border-slate-200 rounded-lg shadow-md px-3 py-2 text-xs max-w-[250px]">
      <p className="font-semibold text-slate-700 mb-1">{label}</p>
      {payload.map(p => (
        <p key={p.dataKey} className="flex items-center gap-2 tabular-nums">
          <span className="w-2 h-2 rounded-full" style={{ background: p.color }} />
          <span className="text-slate-500">{p.name}:</span>
          <span className="font-medium text-slate-800">{fmtQty(p.value)}</span>
        </p>
      ))}
    </div>
  );
}

function KpiTile({ label, value, sub, onClick, accent }) {
  return (
    <button onClick={onClick} type="button"
      className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5 text-left hover:shadow-md hover:border-teal-300 transition group">
      <p className="text-[10px] font-medium text-slate-400 uppercase tracking-wider mb-1">{label}</p>
      <p className={`text-xl font-bold tabular-nums ${accent || 'text-slate-800'}`}>{value}</p>
      {sub && <p className="text-xs text-slate-500 mt-0.5">{sub}</p>}
    </button>
  );
}

function StatusChip({ status }) {
  const cls = {
    negative: 'bg-red-50 text-red-600', low: 'bg-amber-50 text-amber-600',
    ok: 'bg-emerald-50 text-emerald-600', zero: 'bg-red-50 text-red-600',
  }[status] || 'bg-slate-100 text-slate-500';
  return <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${cls}`}>{status}</span>;
}

function CatChip({ cat }) {
  const cls = cat === 'RM' ? 'bg-emerald-50 text-emerald-600' : cat === 'PM' ? 'bg-sky-50 text-sky-600' : 'bg-slate-100 text-slate-500';
  return <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${cls}`}>{cat || '—'}</span>;
}

// Teal-soft table header style (standing rule)
const TH = 'text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-teal-700 bg-teal-50/60 border-b border-teal-100';
const TD = 'px-3 py-2 text-xs text-slate-600';
const trCls = (i) => i % 2 === 0 ? 'bg-white' : 'bg-teal-50/40';

// ── Main component ───────────────────────────────────────────────────

export default function InventoryAnalytics() {
  const navigate = useNavigate();
  const { company: globalCompany } = useGlobalCompany();
  const { options: companyOptions } = useLookup('/api/companies/');
  const { options: warehouseOptions } = useLookup(
    globalCompany ? `/api/warehouses/?company=${globalCompany}` : '/api/warehouses/',
  );

  const [tab, setTab] = useState('overview');
  const [companyId, setCompanyId] = useState(globalCompany || '');
  const [warehouseId, setWarehouseId] = useState('');
  const [category, setCategory] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => { if (globalCompany) setCompanyId(globalCompany); }, [globalCompany]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    const p = new URLSearchParams();
    if (companyId) p.set('company', companyId);
    if (warehouseId) p.set('warehouse', warehouseId);
    if (category) p.set('category', category);
    apiClient.get(`/api/inventory/analytics/?${p.toString()}`)
      .then(r => { if (!cancelled) setData(r.data); })
      .catch(e => { if (!cancelled) setError(e.response?.data?.detail || 'Failed to load analytics.'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [companyId, warehouseId, category]);

  // Derived chart data
  const kpis = data?.kpis || {};
  const whChart = useMemo(() => (data?.stock_by_warehouse || []).map(w => ({
    name: w.warehouse, rm: Number(w.rm_qty) || 0, pm: Number(w.pm_qty) || 0,
  })), [data]);
  const splitData = useMemo(() => [
    { name: 'Raw Materials', value: kpis.rm_count || 0, color: RM_COLOR },
    { name: 'Packing Materials', value: kpis.pm_count || 0, color: PM_COLOR },
  ], [kpis]);
  const topProducts = useMemo(() => (data?.top_products || []).map(p => ({
    name: p.product, qty: Number(p.on_hand) || 0, cat: p.category,
    uom: p.uom, fill: p.category === 'RM' ? RM_COLOR : PM_COLOR,
  })), [data]);
  const monthlyIssues = useMemo(() => (data?.issue_trends || []).map(m => ({
    name: m.label, count: m.count || 0, qty: Number(m.total_qty) || 0,
  })), [data]);
  const topIssued = useMemo(() => (data?.top_issued || []).map(p => ({
    name: p.product, qty: Number(p.total_qty) || 0, uom: p.uom,
  })), [data]);
  const transferVolume = useMemo(() => (data?.transfer_summary || []).map(t => ({
    name: `${t.from_warehouse} → ${t.to_warehouse}`, count: t.dc_count || 0,
  })), [data]);
  const moveTypes = useMemo(() => {
    const types = data?.movement_types || {};
    return [
      { name: 'Transfer Out', value: types.transfer_out || 0, color: ACCENT },
      { name: 'Transfer In', value: types.transfer_in || 0, color: ACCENT2 },
      { name: 'Shifting', value: types.shifting || 0, color: WARN_COLOR },
    ].filter(d => d.value > 0);
  }, [data]);

  const lowStock = data?.low_stock || [];
  const declVariance = data?.declaration_variance || [];
  const slowMovers = data?.slow_movers || [];
  const recentIssues = data?.recent_issues || [];
  const recentTransfers = data?.recent_transfers || [];

  // Company quick-toggle
  const companyButtons = useMemo(() => {
    const bio = companyOptions.find(c => /biochem/i.test(c.label));
    const uai = companyOptions.find(c => /united\s*agro/i.test(c.label));
    return [...(bio ? [bio] : []), ...(uai ? [uai] : [])];
  }, [companyOptions]);
  const shortName = (label) => /biochem/i.test(label) ? 'SS Biochem' : /united\s*agro/i.test(label) ? 'United Agro' : label;

  return (
    <MainLayout>
      <PageHeader
        title="Inventory Analytics"
        subtitle="Stock overview, consumption trends and warehouse movements"
      />

      {/* ── Filter bar (matches Purchase workspace content header) ── */}
      <div className="bg-white rounded-lg border border-slate-200 shadow-sm mb-4">
        <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {/* Company toggles + tab selector on the left */}
          <div className="flex items-center gap-2">
            {companyButtons.map(c => {
              const active = String(companyId) === String(c.value);
              return (
                <button key={c.value} type="button"
                  onClick={() => { setCompanyId(active ? '' : c.value); setWarehouseId(''); }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition whitespace-nowrap ${
                    active ? 'bg-teal-600 text-white border-teal-600 shadow-sm'
                           : 'bg-white text-slate-700 border-slate-200 hover:border-teal-300 hover:text-teal-600'}`}>
                  {shortName(c.label)}
                </button>
              );
            })}
          </div>
          {/* Filters on the right */}
          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <select value={warehouseId} onChange={e => setWarehouseId(e.target.value)}
              className="border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-0 sm:min-w-[160px] max-w-[46vw] sm:max-w-none">
              <option value="">All Warehouses</option>
              {warehouseOptions.map(w => <option key={w.value} value={w.value}>{w.label}</option>)}
            </select>
            <select value={category} onChange={e => setCategory(e.target.value)}
              className="border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-0 sm:min-w-[150px] max-w-[46vw] sm:max-w-none">
              {CATEGORY_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </div>
        </div>
        {/* Tab bar inside the card */}
        <div className="flex gap-0 border-t border-slate-100 px-2">
          {TABS.map(t => (
            <button key={t.key} type="button" onClick={() => setTab(t.key)}
              className={`px-4 py-2 text-xs font-medium border-b-2 -mb-[1px] transition whitespace-nowrap ${
                tab === t.key
                  ? 'border-teal-500 text-teal-600 font-semibold'
                  : 'border-transparent text-slate-400 hover:text-slate-600'}`}>
              {t.label}
              {t.key === 'health' && lowStock.length > 0 && (
                <span className="ml-1.5 text-[10px] text-red-500 font-semibold">{lowStock.length}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ── Loading / Error ── */}
      {loading && (
        <div className="flex items-center justify-center py-20 text-slate-400 gap-2">
          <Loader2 size={18} className="animate-spin" />
          <span className="text-sm">Loading analytics…</span>
        </div>
      )}
      {error && !loading && (
        <div className="text-center py-16 text-red-500 text-sm">{error}</div>
      )}

      {!loading && !error && data && (
        <>
          {/* ═══════ OVERVIEW TAB ═══════ */}
          {tab === 'overview' && (
            <div className="space-y-4">
              {/* KPI tiles */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <KpiTile label="Products Tracked" value={fmtInt(kpis.products_tracked)} onClick={() => setTab('health')}
                  sub={<><span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1" />{kpis.rm_count || 0} RM
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-sky-500 ml-2 mr-1" />{kpis.pm_count || 0} PM</>} />
                <KpiTile label="Total RM On-Hand" value={<>{fmtQty(kpis.total_rm_qty)} <span className="text-sm font-normal text-slate-400">MT</span></>}
                  sub={`across ${kpis.rm_warehouses || 0} warehouses`} onClick={() => setTab('health')} />
                <KpiTile label="Total PM On-Hand" value={<>{fmtInt(kpis.total_pm_qty)} <span className="text-sm font-normal text-slate-400">PCS</span></>}
                  sub={`across ${kpis.pm_warehouses || 0} warehouses`} onClick={() => setTab('health')} />
                <KpiTile label="Low / Negative"
                  value={<><span className="text-amber-500">{kpis.low_stock_count || 0}</span> / <span className="text-red-500">{kpis.negative_stock_count || 0}</span></>}
                  sub="below reorder level" onClick={() => setTab('health')} accent="text-amber-500" />
                <KpiTile label="Issues This Month" value={fmtInt(kpis.issues_this_month)}
                  sub={kpis.issues_last_month ? <span className="text-slate-500">
                    {kpis.issues_last_month} last month</span> : ''} onClick={() => setTab('issues')} />
                <KpiTile label="Declarations" value={<>{kpis.declarations_pending || 0} <span className="text-sm font-normal text-slate-400">pending</span></>}
                  sub="awaiting approval" onClick={() => setTab('health')} accent="text-indigo-500" />
              </div>

              {/* Stock by Warehouse + RM/PM split */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SectionCard icon={Package} title="Stock by Warehouse" tone="teal">
                  <div className="p-3" style={{ height: 240 }}>
                    {whChart.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={whChart} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <YAxis type="category" dataKey="name" width={90} tick={{ fontSize: 10, fill: '#475569' }} />
                          <Tooltip content={<QtyTooltip />} />
                          <Bar dataKey="rm" name="RM (MT)" fill={RM_COLOR} radius={[0, 4, 4, 0]} barSize={14} />
                          <Bar dataKey="pm" name="PM (PCS)" fill={PM_COLOR} radius={[0, 4, 4, 0]} barSize={14} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <p className="text-center text-slate-400 text-xs pt-20">No warehouse data</p>}
                  </div>
                </SectionCard>

                <SectionCard icon={BarChart3} title="RM vs PM Split" tone="emerald">
                  <div className="p-3 flex items-center justify-center gap-6" style={{ height: 240 }}>
                    {splitData.some(d => d.value > 0) ? (
                      <>
                        <ResponsiveContainer width={140} height={140}>
                          <PieChart>
                            <Pie data={splitData} dataKey="value" cx="50%" cy="50%" innerRadius={35} outerRadius={60} paddingAngle={3}>
                              {splitData.map((d, i) => <Cell key={i} fill={d.color} />)}
                            </Pie>
                            <Tooltip formatter={(v, name) => [fmtInt(v), name]} />
                          </PieChart>
                        </ResponsiveContainer>
                        <div className="space-y-2">
                          {splitData.map(d => (
                            <div key={d.name} className="flex items-center gap-2 text-xs">
                              <span className="w-2.5 h-2.5 rounded" style={{ background: d.color }} />
                              <span className="text-slate-600">{d.name}</span>
                              <span className="font-semibold text-slate-800 ml-auto tabular-nums">{fmtInt(d.value)}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : <p className="text-slate-400 text-xs">No data</p>}
                  </div>
                </SectionCard>
              </div>

              {/* Top Products */}
              <SectionCard icon={TrendingUp} title="Top Products by On-Hand" subtitle="Highest-quantity items currently in stock" tone="teal">
                <div className="p-3" style={{ height: Math.max(200, topProducts.length * 32 + 40) }}>
                  {topProducts.length > 0 ? (
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={topProducts} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                        <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                        <YAxis type="category" dataKey="name" width={110} tick={{ fontSize: 10, fill: '#475569' }} />
                        <Tooltip content={<QtyTooltip />} />
                        <Bar dataKey="qty" name="On-Hand" radius={[0, 4, 4, 0]} barSize={16}>
                          {topProducts.map((p, i) => <Cell key={i} fill={p.fill} />)}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  ) : <p className="text-center text-slate-400 text-xs pt-16">No product data</p>}
                </div>
              </SectionCard>
            </div>
          )}

          {/* ═══════ STOCK HEALTH TAB ═══════ */}
          {tab === 'health' && (
            <div className="space-y-4">
              {/* Low Stock Alerts */}
              <SectionCard icon={AlertTriangle} title="Low Stock & Reorder Alerts" tone="rose"
                right={lowStock.filter(r => r.stock_status === 'negative').length > 0 &&
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 text-red-600">
                    {lowStock.filter(r => r.stock_status === 'negative').length} negative
                  </span>}>
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr>
                      <th className={TH}>Product</th>
                      <th className={TH}>Warehouse</th>
                      <th className={TH}>Cat</th>
                      <th className={`${TH} text-right`}>On-Hand</th>
                      <th className={`${TH} text-right`}>Reorder</th>
                      <th className={`${TH} text-right`}>Deficit</th>
                      <th className={TH}>Status</th>
                    </tr></thead>
                    <tbody>
                      {lowStock.length === 0 && (
                        <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-xs">All items above reorder level</td></tr>
                      )}
                      {lowStock.map((r, i) => (
                        <tr key={i} className={trCls(i)}>
                          <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                          <td className={TD}>{r.warehouse}</td>
                          <td className={TD}><CatChip cat={r.category} /></td>
                          <td className={`${TD} text-right tabular-nums font-semibold ${
                            r.stock_status === 'negative' ? 'text-red-600' : r.stock_status === 'low' ? 'text-amber-600' : ''}`}>
                            {fmtQty(r.on_hand)} {r.uom}
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.reorder_level)} {r.uom}</td>
                          <td className={`${TD} text-right tabular-nums ${Number(r.deficit) < 0 ? 'text-red-600' : 'text-amber-600'}`}>
                            {fmtQty(r.deficit)}
                          </td>
                          <td className={TD}><StatusChip status={r.stock_status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>

              {/* Declaration Variance + Slow Movers */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SectionCard icon={ClipboardCheck} title="Declaration Variance" subtitle="Physical count vs system stock" tone="indigo">
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr>
                        <th className={TH}>Product</th>
                        <th className={`${TH} text-right`}>Declared</th>
                        <th className={`${TH} text-right`}>System</th>
                        <th className={`${TH} text-right`}>Var %</th>
                      </tr></thead>
                      <tbody>
                        {declVariance.length === 0 && (
                          <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">No declarations to compare</td></tr>
                        )}
                        {declVariance.map((r, i) => (
                          <tr key={i} className={trCls(i)}>
                            <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                            <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.declared_qty)}</td>
                            <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.system_qty)}</td>
                            <td className={`${TD} text-right tabular-nums font-semibold ${
                              r.variance_pct?.startsWith('-') ? 'text-red-600' : 'text-emerald-600'}`}>
                              {r.variance_pct}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </SectionCard>

                <SectionCard icon={Clock} title="Slow Movers" subtitle="No issues in 30+ days" tone="amber">
                  <div className="overflow-x-auto">
                    <table className="w-full">
                      <thead><tr>
                        <th className={TH}>Product</th>
                        <th className={`${TH} text-right`}>On-Hand</th>
                        <th className={`${TH} text-right`}>Idle</th>
                        <th className={TH}>Age</th>
                      </tr></thead>
                      <tbody>
                        {slowMovers.length === 0 && (
                          <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">All items active</td></tr>
                        )}
                        {slowMovers.map((r, i) => (
                          <tr key={i} className={trCls(i)}>
                            <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                            <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.on_hand)} {r.uom}</td>
                            <td className={`${TD} text-right tabular-nums`}>{r.days_idle}d</td>
                            <td className={TD}>
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                r.days_idle >= 90 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
                                {r.days_idle >= 90 ? '90d' : r.days_idle >= 60 ? '60d' : '30d'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </SectionCard>
              </div>
            </div>
          )}

          {/* ═══════ ISSUE TRENDS TAB ═══════ */}
          {tab === 'issues' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SectionCard icon={TrendingUp} title="Monthly Consumption" tone="teal">
                  <div className="p-3" style={{ height: 240 }}>
                    {monthlyIssues.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={monthlyIssues} margin={{ left: 10, right: 10, top: 5, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                          <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <YAxis tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <Tooltip content={<QtyTooltip />} />
                          <Bar dataKey="count" name="Issues" fill={ACCENT} radius={[4, 4, 0, 0]} barSize={28} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <p className="text-center text-slate-400 text-xs pt-20">No issue data</p>}
                  </div>
                </SectionCard>

                <SectionCard icon={Package} title="Top Issued Products" tone="indigo">
                  <div className="p-3" style={{ height: 240 }}>
                    {topIssued.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={topIssued} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 10, fill: '#475569' }} />
                          <Tooltip content={<QtyTooltip />} />
                          <Bar dataKey="qty" name="Issued Qty" fill={ACCENT2} radius={[0, 4, 4, 0]} barSize={16} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <p className="text-center text-slate-400 text-xs pt-20">No data</p>}
                  </div>
                </SectionCard>
              </div>

              {/* Recent Issues table */}
              <SectionCard icon={Box} title="Recent Issues" tone="slate">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr>
                      <th className={TH}>Date</th>
                      <th className={TH}>Product</th>
                      <th className={TH}>Warehouse</th>
                      <th className={`${TH} text-right`}>Qty</th>
                      <th className={TH}>UOM</th>
                      <th className={TH}>Note</th>
                    </tr></thead>
                    <tbody>
                      {recentIssues.length === 0 && (
                        <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent issues</td></tr>
                      )}
                      {recentIssues.map((r, i) => (
                        <tr key={i} className={trCls(i)}>
                          <td className={TD}>{fmtDate(r.date)}</td>
                          <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                          <td className={TD}>{r.warehouse}</td>
                          <td className={`${TD} text-right tabular-nums font-medium`}>{fmtQty(r.quantity)}</td>
                          <td className={TD}>{r.uom}</td>
                          <td className={`${TD} text-slate-400`}>{r.note || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>
            </div>
          )}

          {/* ═══════ MOVEMENTS TAB ═══════ */}
          {tab === 'movements' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SectionCard icon={Truck} title="Transfer Volume" subtitle="Last 3 months" tone="teal">
                  <div className="p-3" style={{ height: 200 }}>
                    {transferVolume.length > 0 ? (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={transferVolume} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                          <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <YAxis type="category" dataKey="name" width={80} tick={{ fontSize: 10, fill: '#475569' }} />
                          <Tooltip content={<QtyTooltip />} />
                          <Bar dataKey="count" name="DCs" fill={ACCENT} radius={[0, 4, 4, 0]} barSize={18} />
                        </BarChart>
                      </ResponsiveContainer>
                    ) : <p className="text-center text-slate-400 text-xs pt-16">No transfer data</p>}
                  </div>
                </SectionCard>

                <SectionCard icon={ArrowRightLeft} title="Movement Types" tone="indigo">
                  <div className="p-3 flex items-center justify-center gap-6" style={{ height: 200 }}>
                    {moveTypes.length > 0 ? (
                      <>
                        <ResponsiveContainer width={130} height={130}>
                          <PieChart>
                            <Pie data={moveTypes} dataKey="value" cx="50%" cy="50%" innerRadius={30} outerRadius={55} paddingAngle={3}>
                              {moveTypes.map((d, i) => <Cell key={i} fill={d.color} />)}
                            </Pie>
                            <Tooltip formatter={(v, name) => [fmtInt(v), name]} />
                          </PieChart>
                        </ResponsiveContainer>
                        <div className="space-y-2">
                          {moveTypes.map(d => (
                            <div key={d.name} className="flex items-center gap-2 text-xs">
                              <span className="w-2.5 h-2.5 rounded" style={{ background: d.color }} />
                              <span className="text-slate-600">{d.name}</span>
                              <span className="font-semibold text-slate-800 ml-auto tabular-nums">{fmtInt(d.value)}</span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : <p className="text-slate-400 text-xs">No movements</p>}
                  </div>
                </SectionCard>
              </div>

              {/* Recent Transfers table */}
              <SectionCard icon={Truck} title="Recent Transfers" tone="slate">
                <div className="overflow-x-auto">
                  <table className="w-full">
                    <thead><tr>
                      <th className={TH}>Date</th>
                      <th className={TH}>DC No</th>
                      <th className={TH}>From</th>
                      <th className={TH}>To</th>
                      <th className={`${TH} text-right`}>Items</th>
                      <th className={TH}>Status</th>
                    </tr></thead>
                    <tbody>
                      {recentTransfers.length === 0 && (
                        <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent transfers</td></tr>
                      )}
                      {recentTransfers.map((r, i) => (
                        <tr key={i} className={trCls(i)} style={{ cursor: 'pointer' }}
                          onClick={() => r.id && navigate(`/inventory/transfers/${r.id}`)}>
                          <td className={TD}>{fmtDate(r.date)}</td>
                          <td className={`${TD} font-medium text-slate-800`}>{r.dc_no || '—'}</td>
                          <td className={TD}>{r.from_warehouse}</td>
                          <td className={TD}>{r.to_warehouse}</td>
                          <td className={`${TD} text-right tabular-nums`}>{r.line_count}</td>
                          <td className={TD}>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                              r.status === 'RECEIVED' ? 'bg-emerald-50 text-emerald-600'
                              : r.status === 'IN_TRANSIT' ? 'bg-indigo-50 text-indigo-600'
                              : 'bg-slate-100 text-slate-500'}`}>
                              {(r.status || '').replace(/_/g, ' ')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>
            </div>
          )}
        </>
      )}
    </MainLayout>
  );
}
