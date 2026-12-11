import { useEffect, useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
  BarChart3, Package, AlertTriangle, Loader2,
  TrendingUp, ArrowRightLeft, Clock, ClipboardCheck, Box, Truck,
  ChevronLeft, ChevronRight, ChevronDown, X, Building2, Check,
} from 'lucide-react';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  PieChart, Pie, Cell,
} from 'recharts';
import TopNav from '../../../components/layout/TopNav.jsx';
import { useNavLayout } from '../../../hooks/useNavLayout.js';
import apiClient from '../../../utils/api.js';
import useLookup from '../../../hooks/useLookup.js';
import { useGlobalCompany } from '../../../hooks/useGlobalCompany.js';
import NavLayoutSwitcher from '../../../components/common/NavLayoutSwitcher.jsx';

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const fmtInt = (v) => (Number(v) || 0).toLocaleString('en-IN');
const fmtDate = (iso) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const fmtPct = (v) => `${Number(v || 0) >= 0 ? '+' : ''}${Number(v || 0).toFixed(1)}%`;

const RM_COLOR = '#10b981';
const PM_COLOR = '#0ea5e9';
const ACCENT = '#0d9488';
const ACCENT2 = '#6366f1';
const WARN_COLOR = '#f59e0b';

const selectCls = 'border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-0 sm:min-w-[150px] max-w-[46vw] sm:max-w-none';

const CATEGORY_OPTIONS = [
  { value: '', label: 'All Categories' },
  { value: 'RM', label: 'Raw Materials' },
  { value: 'PM', label: 'Packing Materials' },
];

// ── Nav groups (matches Purchase workspace pattern) ─────────────────
const NAV_GROUPS = [
  { title: 'Stock Analytics', items: [
    { id: 'overview',  label: 'Overview',         icon: BarChart3 },
    { id: 'warehouse', label: 'By Warehouse',     icon: Package },
    { id: 'top_prod',  label: 'Top Products',     icon: TrendingUp },
  ]},
  { title: 'Stock Health', items: [
    { id: 'low_stock', label: 'Low Stock Alerts',   icon: AlertTriangle },
    { id: 'variance',  label: 'Declaration Variance', icon: ClipboardCheck },
    { id: 'slow',      label: 'Slow Movers',        icon: Clock },
  ]},
  { title: 'Consumption', items: [
    { id: 'issues',    label: 'Monthly Issues',   icon: TrendingUp },
    { id: 'top_issue', label: 'Top Issued',       icon: Package },
    { id: 'recent_i',  label: 'Recent Issues',    icon: Box },
  ]},
  { title: 'Movements', items: [
    { id: 'transfers', label: 'Transfer Volume',  icon: Truck },
    { id: 'move_type', label: 'Movement Types',   icon: ArrowRightLeft },
    { id: 'recent_t',  label: 'Recent Transfers', icon: Truck },
  ]},
];
const SECTION_TITLES = {};
NAV_GROUPS.forEach(g => g.items.forEach(it => { SECTION_TITLES[it.id] = it.label; }));

// ── Reusable sub-components ─────────────────────────────────────────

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

const TH = 'text-left px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-teal-700 bg-teal-50/60 border-b border-teal-100';
const TD = 'px-3 py-2 text-xs text-slate-600';
const trCls = (i) => i % 2 === 0 ? 'bg-white' : 'bg-teal-50/40';

// ── Sidebar Nav (matches Purchase workspace) ────────────────────────

function SidebarNav({ activeSection, selectSection }) {
  const [expanded, setExpanded] = useState(() => new Set(NAV_GROUPS.map(g => g.title)));
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('inv-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const toggleCollapse = () => setCollapsed(prev => {
    const next = !prev;
    try { localStorage.setItem('inv-sidebar-collapsed', next ? '1' : '0'); } catch { /* */ }
    return next;
  });
  const toggle = (title) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(title) ? next.delete(title) : next.add(title);
    return next;
  });
  const activeGroupTitle = NAV_GROUPS.find(g => g.items.some(i => i.id === activeSection))?.title;

  if (collapsed) {
    return (
      <aside className="w-12 flex-shrink-0 bg-white border-r border-slate-200 flex flex-col items-center py-2 overflow-y-auto">
        <button onClick={toggleCollapse} title="Expand sidebar"
          className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition mb-2">
          <ChevronRight size={16} />
        </button>
        {NAV_GROUPS.flatMap(g => g.items).map(item => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <button key={item.id} onClick={() => selectSection(item.id)} title={item.label}
              className={`w-9 h-9 grid place-items-center rounded-lg mb-0.5 transition ${isActive ? 'bg-primary-50 text-primary-700' : 'text-slate-400 hover:bg-slate-50 hover:text-slate-700'}`}>
              <Icon size={15} />
            </button>
          );
        })}
        <div className="mt-auto pt-2 border-t border-slate-100">
          <NavLayoutSwitcher className="flex-col" />
        </div>
      </aside>
    );
  }

  return (
    <aside className="w-52 flex-shrink-0 bg-white border-r border-slate-200 overflow-y-auto flex flex-col">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-100">
        <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Navigation</span>
        <button onClick={toggleCollapse} title="Collapse sidebar"
          className="p-1 rounded hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition">
          <ChevronLeft size={14} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto py-1">
        {NAV_GROUPS.map(g => {
          const groupActive = g.title === activeGroupTitle;
          const isOpen = expanded.has(g.title);
          return (
            <div key={g.title} className="mb-0.5">
              <button onClick={() => toggle(g.title)}
                className={`w-full flex items-center justify-between px-3 py-1.5 text-[11px] font-bold uppercase tracking-wider transition ${groupActive ? 'text-primary-700 bg-primary-50/60' : 'text-slate-400 hover:text-slate-600 hover:bg-slate-50'}`}>
                <span>{g.title}</span>
                <ChevronDown size={11} className={`transition-transform ${isOpen ? 'rotate-180' : ''}`} />
              </button>
              {isOpen && (
                <div className="py-0.5">
                  {g.items.map(item => {
                    const Icon = item.icon;
                    const isActive = activeSection === item.id;
                    return (
                      <button key={item.id} onClick={() => selectSection(item.id)}
                        className={`w-full flex items-center gap-2 px-4 py-1.5 text-[12px] text-left font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold border-r-2 border-primary-600' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}>
                        <Icon size={13} className="flex-shrink-0" />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="border-t border-slate-100 px-3 py-2">
        <NavLayoutSwitcher className="w-full justify-center" />
      </div>
    </aside>
  );
}

// ── Main component ──────────────────────────────────────────────────

export default function InventoryAnalytics() {
  const navigate = useNavigate();
  const { company, companies, setCompany } = useGlobalCompany();
  const { layout: navLayout } = useNavLayout();
  const isSidebar = navLayout === 'side';
  const { options: warehouseOptions } = useLookup(
    company ? `/api/warehouses/?company=${company}` : '/api/warehouses/',
  );

  const [activeSection, setActiveSection] = useState('overview');
  const [companyId, setCompanyId] = useState(company || '');
  const [warehouseId, setWarehouseId] = useState('');
  const [category, setCategory] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
  const [openGroup, setOpenGroup] = useState(null);
  const [topBandOpen, setTopBandOpen] = useState(() => {
    try { return localStorage.getItem('inv-topband-open') !== '0'; } catch { return true; }
  });
  const toggleTopBand = useCallback(() => {
    setTopBandOpen(v => { const n = !v; try { localStorage.setItem('inv-topband-open', n ? '1' : '0'); } catch {} return n; });
  }, []);

  const goBack = useCallback(() => { navigate(-1); }, [navigate]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') goBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack]);

  useEffect(() => { if (company) setCompanyId(company); }, [company]);

  const co = useMemo(
    () => (companies || []).find(c => String(c.id) === String(company)) || null,
    [companies, company],
  );
  const companyName = co ? (co.legal_name || co.trade_name || co.company_code || 'Company') : 'All Companies';
  const initials = (companyName || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';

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

  const sectionTitle = SECTION_TITLES[activeSection] || 'Overview';
  const activeGroupTitle = NAV_GROUPS.find(g => g.items.some(i => i.id === activeSection))?.title;
  const selectSection = useCallback((id) => { setActiveSection(id); setOpenGroup(null); }, []);

  return createPortal(
    <div className="fixed inset-0 z-[60] bg-slate-50 flex flex-col text-[13px] leading-relaxed">
      {/* ── TopNav for top-nav mode ── */}
      {!isSidebar && <TopNav />}
      {/* ── Workspace top bar ── */}
      <div className="relative z-50 flex items-center gap-2.5 px-4 py-2 bg-white border-b-2 border-slate-200 flex-shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition"><ChevronLeft size={18} /></button>
        {/* Company switcher */}
        <div className="relative flex-1 min-w-0">
          <button type="button" onClick={() => setCompanyMenuOpen(o => !o)}
            className="flex items-center gap-2.5 max-w-full rounded-lg px-1.5 py-1 -mx-1.5 hover:bg-primary-50/70 transition">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-primary-500 to-violet-500 text-white flex items-center justify-center font-extrabold text-[13px] flex-shrink-0">{initials}</div>
            <div className="min-w-0 text-left">
              <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1">
                {companyName}
                <ChevronDown size={13} className={`text-slate-400 transition-transform ${companyMenuOpen ? 'rotate-180' : ''}`} />
              </div>
              <div className="text-[10px] text-slate-400 truncate">Inventory workspace</div>
            </div>
          </button>
          {companyMenuOpen && (
            <>
              <div className="fixed inset-0 z-[60]" onClick={() => setCompanyMenuOpen(false)} />
              <div className="absolute left-0 top-full mt-1.5 z-[61] w-64 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5">
                <div className="px-3 py-1 text-[9px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5"><Building2 size={11} /> Company</div>
                {[{ id: '', legal_name: 'All Companies', trade_name: '' }, ...(companies || [])].map((c) => {
                  const cid = String(c.id || '');
                  const isActive = cid === String(company || '');
                  const nm = c.legal_name || c.trade_name || c.company_code || 'Company';
                  return (
                    <button key={cid || 'all'} type="button"
                      onClick={() => { setCompany(cid); setCompanyMenuOpen(false); }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-left hover:bg-primary-50 ${isActive ? 'text-primary-700 font-semibold bg-primary-50/60' : 'text-slate-700'}`}>
                      <span className="truncate">{nm}</span>
                      {isActive && <Check size={14} className="text-primary-600 flex-shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        {isSidebar && <NavLayoutSwitcher className="hidden sm:inline-flex" />}
        {!isSidebar && (
          <button onClick={toggleTopBand} title={topBandOpen ? 'Collapse menu & filters' : 'Expand menu & filters'}
            className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition ml-2">
            <ChevronDown size={18} className={`transition-transform ${topBandOpen ? '' : '-rotate-90'}`} />
          </button>
        )}
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-slate-600 transition"><X size={16} /></button>
      </div>

      {/* ── Collapsed indicator: TopNav mode only, when the top band is hidden ── */}
      {!isSidebar && !topBandOpen && (
        <button onClick={toggleTopBand}
          className="flex items-center gap-2 px-4 py-1 bg-primary-50/60 border-b border-primary-100 text-[11px] font-semibold text-primary-700 hover:bg-primary-50 transition flex-shrink-0">
          <ChevronDown size={13} className="-rotate-90" />
          <span className="uppercase tracking-wide">{activeGroupTitle}</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-600">{sectionTitle}</span>
          <span className="ml-auto text-[10px] text-slate-400 font-medium">Show menu &amp; filters</span>
        </button>
      )}

      {/* ── Nav bar — TopNav mode: horizontal group dropdowns ── */}
      {!isSidebar && topBandOpen && (
      <div className="relative z-40 flex flex-wrap items-center gap-1 px-3 py-1.5 bg-white border-b-2 border-slate-200 flex-shrink-0">
        {NAV_GROUPS.map(g => {
          const groupActive = g.title === activeGroupTitle;
          const open = openGroup === g.title;
          return (
            <div key={g.title} className="relative flex-shrink-0">
              <button onClick={() => setOpenGroup(open ? null : g.title)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-bold uppercase tracking-wide transition ${groupActive ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50'}`}>
                <span>{g.title}</span>
                <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
              </button>
              {open && (
                <>
                  <div className="fixed inset-0 z-[60]" onClick={() => setOpenGroup(null)} />
                  <div className="absolute left-0 top-full mt-1 z-[61] w-56 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 max-h-[70vh] overflow-y-auto">
                    {g.items.map(item => {
                      const Icon = item.icon;
                      const isActive = activeSection === item.id;
                      return (
                        <button key={item.id} onClick={() => selectSection(item.id)}
                          className={`w-full flex items-center gap-2 px-3 py-2 text-[12.5px] text-left font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'}`}>
                          <Icon size={14} className="flex-shrink-0" />
                          <span className="truncate">{item.label}</span>
                          {isActive && <Check size={14} className="text-primary-600 flex-shrink-0 ml-auto" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      )}

      {/* ── Sidebar + content ── */}
      <div className="flex flex-1 min-h-0">
        {isSidebar && (
          <SidebarNav activeSection={activeSection} selectSection={selectSection} />
        )}

        {/* ── Content area ── */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Content header: section title + filters */}
          {(isSidebar || topBandOpen) && (
          <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 flex-shrink-0">
            <h2 className="text-base font-bold text-slate-900 shrink-0">{sectionTitle}</h2>
            <div className="flex flex-wrap items-center gap-2 ml-auto">
              <select value={warehouseId} onChange={e => setWarehouseId(e.target.value)} className={selectCls}>
                <option value="">All Warehouses</option>
                {warehouseOptions.map(w => <option key={w.value} value={w.value}>{w.label}</option>)}
              </select>
              <select value={category} onChange={e => setCategory(e.target.value)} className={selectCls}>
                {CATEGORY_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
          </div>
          )}

          {/* Scrollable content */}
          <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50/40">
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
                {/* ═══════ OVERVIEW ═══════ */}
                {activeSection === 'overview' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                      <KpiTile label="Products Tracked" value={fmtInt(kpis.products_tracked)} onClick={() => setActiveSection('low_stock')}
                        sub={<><span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 mr-1" />{kpis.rm_count || 0} RM
                          <span className="inline-block w-1.5 h-1.5 rounded-full bg-sky-500 ml-2 mr-1" />{kpis.pm_count || 0} PM</>} />
                      <KpiTile label="Total RM On-Hand" value={<>{fmtQty(kpis.total_rm_qty)} <span className="text-sm font-normal text-slate-400">MT</span></>}
                        sub={`across ${kpis.rm_warehouses || 0} warehouses`} onClick={() => setActiveSection('warehouse')} />
                      <KpiTile label="Total PM On-Hand" value={<>{fmtInt(kpis.total_pm_qty)} <span className="text-sm font-normal text-slate-400">PCS</span></>}
                        sub={`across ${kpis.pm_warehouses || 0} warehouses`} onClick={() => setActiveSection('warehouse')} />
                      <KpiTile label="Low / Negative"
                        value={<><span className="text-amber-500">{kpis.low_stock_count || 0}</span> / <span className="text-red-500">{kpis.negative_stock_count || 0}</span></>}
                        sub="below reorder level" onClick={() => setActiveSection('low_stock')} accent="text-amber-500" />
                      <KpiTile label="Issues This Month" value={fmtInt(kpis.issues_this_month)}
                        sub={kpis.issues_last_month ? <span className="text-slate-500">{kpis.issues_last_month} last month</span> : ''} onClick={() => setActiveSection('issues')} />
                      <KpiTile label="Declarations" value={<>{kpis.declarations_pending || 0} <span className="text-sm font-normal text-slate-400">pending</span></>}
                        sub="awaiting approval" onClick={() => setActiveSection('variance')} accent="text-indigo-500" />
                    </div>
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
                  </div>
                )}

                {/* ═══════ BY WAREHOUSE ═══════ */}
                {activeSection === 'warehouse' && (
                  <SectionCard icon={Package} title="Stock by Warehouse" tone="teal">
                    <div className="p-3" style={{ height: Math.max(280, whChart.length * 40 + 60) }}>
                      {whChart.length > 0 ? (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={whChart} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                            <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11, fill: '#475569' }} />
                            <Tooltip content={<QtyTooltip />} />
                            <Bar dataKey="rm" name="RM (MT)" fill={RM_COLOR} radius={[0, 4, 4, 0]} barSize={16} />
                            <Bar dataKey="pm" name="PM (PCS)" fill={PM_COLOR} radius={[0, 4, 4, 0]} barSize={16} />
                          </BarChart>
                        </ResponsiveContainer>
                      ) : <p className="text-center text-slate-400 text-xs pt-20">No warehouse data</p>}
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ TOP PRODUCTS ═══════ */}
                {activeSection === 'top_prod' && (
                  <SectionCard icon={TrendingUp} title="Top Products by On-Hand" subtitle="Highest-quantity items currently in stock" tone="teal">
                    <div className="p-3" style={{ height: Math.max(280, topProducts.length * 32 + 40) }}>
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
                )}

                {/* ═══════ LOW STOCK ═══════ */}
                {activeSection === 'low_stock' && (
                  <SectionCard icon={AlertTriangle} title="Low Stock & Reorder Alerts" tone="rose"
                    right={lowStock.filter(r => r.stock_status === 'negative').length > 0 &&
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 text-red-600">
                        {lowStock.filter(r => r.stock_status === 'negative').length} negative
                      </span>}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={TH}>Warehouse</th><th className={TH}>Cat</th>
                          <th className={`${TH} text-right`}>On-Hand</th><th className={`${TH} text-right`}>Reorder</th>
                          <th className={`${TH} text-right`}>Deficit</th><th className={TH}>Status</th>
                        </tr></thead>
                        <tbody>
                          {lowStock.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-xs">All items above reorder level</td></tr>}
                          {lowStock.map((r, i) => (
                            <tr key={i} className={trCls(i)}>
                              <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                              <td className={TD}>{r.warehouse}</td>
                              <td className={TD}><CatChip cat={r.category} /></td>
                              <td className={`${TD} text-right tabular-nums font-semibold ${r.stock_status === 'negative' ? 'text-red-600' : r.stock_status === 'low' ? 'text-amber-600' : ''}`}>
                                {fmtQty(r.on_hand)} {r.uom}</td>
                              <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.reorder_level)} {r.uom}</td>
                              <td className={`${TD} text-right tabular-nums ${Number(r.deficit) < 0 ? 'text-red-600' : 'text-amber-600'}`}>{fmtQty(r.deficit)}</td>
                              <td className={TD}><StatusChip status={r.stock_status} /></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ DECLARATION VARIANCE ═══════ */}
                {activeSection === 'variance' && (
                  <SectionCard icon={ClipboardCheck} title="Declaration Variance" subtitle="Physical count vs system stock" tone="indigo">
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={`${TH} text-right`}>Declared</th>
                          <th className={`${TH} text-right`}>System</th><th className={`${TH} text-right`}>Var %</th>
                        </tr></thead>
                        <tbody>
                          {declVariance.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">No declarations to compare</td></tr>}
                          {declVariance.map((r, i) => (
                            <tr key={i} className={trCls(i)}>
                              <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                              <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.declared_qty)}</td>
                              <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.system_qty)}</td>
                              <td className={`${TD} text-right tabular-nums font-semibold ${r.variance_pct?.startsWith('-') ? 'text-red-600' : 'text-emerald-600'}`}>{r.variance_pct}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ SLOW MOVERS ═══════ */}
                {activeSection === 'slow' && (
                  <SectionCard icon={Clock} title="Slow Movers" subtitle="No issues in 30+ days" tone="amber">
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={`${TH} text-right`}>On-Hand</th>
                          <th className={`${TH} text-right`}>Idle</th><th className={TH}>Age</th>
                        </tr></thead>
                        <tbody>
                          {slowMovers.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">All items active</td></tr>}
                          {slowMovers.map((r, i) => (
                            <tr key={i} className={trCls(i)}>
                              <td className={`${TD} font-medium text-slate-800`}>{r.product}</td>
                              <td className={`${TD} text-right tabular-nums`}>{fmtQty(r.on_hand)} {r.uom}</td>
                              <td className={`${TD} text-right tabular-nums`}>{r.days_idle}d</td>
                              <td className={TD}>
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${r.days_idle >= 90 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
                                  {r.days_idle >= 90 ? '90d' : r.days_idle >= 60 ? '60d' : '30d'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ MONTHLY ISSUES ═══════ */}
                {activeSection === 'issues' && (
                  <SectionCard icon={TrendingUp} title="Monthly Consumption" tone="teal">
                    <div className="p-3" style={{ height: 300 }}>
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
                )}

                {/* ═══════ TOP ISSUED ═══════ */}
                {activeSection === 'top_issue' && (
                  <SectionCard icon={Package} title="Top Issued Products" tone="indigo">
                    <div className="p-3" style={{ height: Math.max(280, topIssued.length * 36 + 40) }}>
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
                )}

                {/* ═══════ RECENT ISSUES ═══════ */}
                {activeSection === 'recent_i' && (
                  <SectionCard icon={Box} title="Recent Issues" tone="slate">
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Date</th><th className={TH}>Product</th><th className={TH}>Warehouse</th>
                          <th className={`${TH} text-right`}>Qty</th><th className={TH}>UOM</th><th className={TH}>Note</th>
                        </tr></thead>
                        <tbody>
                          {recentIssues.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent issues</td></tr>}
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
                )}

                {/* ═══════ TRANSFER VOLUME ═══════ */}
                {activeSection === 'transfers' && (
                  <SectionCard icon={Truck} title="Transfer Volume" subtitle="Last 3 months" tone="teal">
                    <div className="p-3" style={{ height: Math.max(240, transferVolume.length * 40 + 40) }}>
                      {transferVolume.length > 0 ? (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={transferVolume} layout="vertical" margin={{ left: 10, right: 20, top: 5, bottom: 5 }}>
                            <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" horizontal={false} />
                            <XAxis type="number" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                            <YAxis type="category" dataKey="name" width={100} tick={{ fontSize: 10, fill: '#475569' }} />
                            <Tooltip content={<QtyTooltip />} />
                            <Bar dataKey="count" name="DCs" fill={ACCENT} radius={[0, 4, 4, 0]} barSize={18} />
                          </BarChart>
                        </ResponsiveContainer>
                      ) : <p className="text-center text-slate-400 text-xs pt-16">No transfer data</p>}
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ MOVEMENT TYPES ═══════ */}
                {activeSection === 'move_type' && (
                  <SectionCard icon={ArrowRightLeft} title="Movement Types" tone="indigo">
                    <div className="p-3 flex items-center justify-center gap-6" style={{ height: 280 }}>
                      {moveTypes.length > 0 ? (
                        <>
                          <ResponsiveContainer width={160} height={160}>
                            <PieChart>
                              <Pie data={moveTypes} dataKey="value" cx="50%" cy="50%" innerRadius={40} outerRadius={65} paddingAngle={3}>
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
                )}

                {/* ═══════ RECENT TRANSFERS ═══════ */}
                {activeSection === 'recent_t' && (
                  <SectionCard icon={Truck} title="Recent Transfers" tone="slate">
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Date</th><th className={TH}>DC No</th><th className={TH}>From</th>
                          <th className={TH}>To</th><th className={`${TH} text-right`}>Items</th><th className={TH}>Status</th>
                        </tr></thead>
                        <tbody>
                          {recentTransfers.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent transfers</td></tr>}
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
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
