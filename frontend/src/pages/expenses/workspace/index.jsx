/**
 * Expense Workspace — full-screen portal (mirrors the Purchase / Freight
 * workspace). Pure ERP: shows the Direct / Indirect expense tree built from the
 * ERP's own staff entries (/api/purchase/expense-entries/summary/), a register
 * of those entries, and a New Expense drawer that posts to
 * /api/purchase/expense-entries/. No Tally mirror.
 */
import { useEffect, useMemo, useState, useCallback, Fragment } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, ChevronDown, X, Plus, Trash2, Loader2, Receipt, Building2, Check,
  FileSpreadsheet, FileText, ArrowUp, ArrowDown, Image as ImageIcon, Search, Download, Calendar,
} from 'lucide-react';
import apiClient from '../../../utils/api.js';
import TopNav from '../../../components/layout/TopNav.jsx';
import { useNavLayout } from '../../../hooks/useNavLayout.js';
import NavLayoutSwitcher from '../../../components/common/NavLayoutSwitcher.jsx';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import toast from 'react-hot-toast';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import exportToExcel from '../../../utils/exportExcel.js';
import ExpenseEntryQuickView from '../entries/ExpenseEntryQuickView.jsx';

const fmt = (v) => `₹${(Number(v) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtC = (v) => {
  const n = Number(v) || 0;
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return fmt(n);
};
const fyWindow = () => {
  const d = new Date();
  const y = d.getMonth() + 1 >= 4 ? d.getFullYear() : d.getFullYear() - 1;
  return { from: `${y}-04-01`, to: `${y + 1}-03-31`, startYear: y, label: `FY ${y}-${String((y + 1) % 100).padStart(2, '0')}` };
};

// ── Date range presets (same as Purchase Workspace) ──────────────────
const _today = new Date();
const _isoDate = (d) => d.toISOString().slice(0, 10);
const _fyYear = (d) => d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
const _monthStart = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}-01`;
const _monthEnd = (y, m) => _isoDate(new Date(y, m + 1, 0));
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDateShort = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso + 'T00:00:00');
  return `${d.getDate()} ${MONTH_ABBR[d.getMonth()]} ${d.getFullYear()}`;
};

function buildDatePresets() {
  const ty = _today.getFullYear(), tm = _today.getMonth();
  const fy = _fyYear(_today);
  const presets = [];
  presets.push({ key: 'fy', label: `FY ${fy}-${String(fy + 1).slice(2)}`, from: `${fy}-04-01`, to: `${fy + 1}-03-31` });
  presets.push({ key: 'pfy', label: `FY ${fy - 1}-${String(fy).slice(2)}`, from: `${fy - 1}-04-01`, to: `${fy}-03-31` });
  presets.push({ key: 'cm', label: MONTH_ABBR[tm] + ' ' + ty, from: _monthStart(ty, tm), to: _isoDate(_today) });
  for (let i = 1; i <= 5; i++) {
    const d = new Date(ty, tm - i, 1);
    presets.push({ key: `m${i}`, label: MONTH_ABBR[d.getMonth()] + ' ' + d.getFullYear(), from: _monthStart(d.getFullYear(), d.getMonth()), to: _monthEnd(d.getFullYear(), d.getMonth()) });
  }
  const qStarts = [[fy, 3], [fy, 6], [fy, 9], [fy + 1, 0]];
  const qLabels = ['Q1 (Apr-Jun)', 'Q2 (Jul-Sep)', 'Q3 (Oct-Dec)', 'Q4 (Jan-Mar)'];
  for (let i = 0; i < 4; i++) {
    const [qy, qm] = qStarts[i];
    const qEnd = new Date(qy, qm + 3, 0);
    if (qEnd <= _today) presets.push({ key: `q${i}`, label: qLabels[i], from: _monthStart(qy, qm), to: _isoDate(qEnd) });
    else if (new Date(qy, qm, 1) <= _today) presets.push({ key: `q${i}`, label: qLabels[i] + ' (so far)', from: _monthStart(qy, qm), to: _isoDate(_today) });
  }
  return presets;
}
const DATE_PRESETS = buildDatePresets();

// Grouped sub-nav (dropdowns), mirroring the Purchase Workspace's four groups:
// Analytics · Payables · Ledgers (the expense analogue of Vendors) · Accounts.
const NAV_GROUPS = [
  { title: 'Expense Analytics', items: [
    { id: 'by_cat', label: 'By Category' },
    { id: 'monthly', label: 'Monthly Trend' },
    { id: 'budget', label: 'Budget vs Actual' },
  ] },
  { title: 'Payables', items: [
    { id: 'pay_all', label: 'All Payables' },
    { id: 'pay_week', label: 'This Week' },
    { id: 'pay_aged', label: 'Overdue Ageing' },
    { id: 'pay_upcoming', label: 'Upcoming' },
    { id: 'payments', label: 'Payments' },
  ] },
{ title: 'Accounts', items: [
    { id: 'register', label: 'Ledger & By Categories' },
    { id: 'entries', label: 'All Entries' },
  ] },
];
const SECTION_LABEL = Object.fromEntries(NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label])));
const SECTION_GROUP = Object.fromEntries(NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, g.title])));

const GROUP_LABEL = { DIRECT: 'Direct Expenses', INDIRECT: 'Indirect Expenses' };
const REASONS = [
  { v: 'BANK', t: 'Bank' }, { v: 'CASH', t: 'Cash' }, { v: 'UPI', t: 'UPI' }, { v: 'CREDIT', t: 'Credit (payable)' },
];

function SidebarNav({ section, selectSection }) {
  const activeGroupTitle = SECTION_GROUP[section];
  const [expanded, setExpanded] = useState(() =>
    new Set(NAV_GROUPS.map(g => g.title))
  );
  const [collapsed, setCollapsed] = useState(() => {
    try { return localStorage.getItem('ew-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const toggleCollapse = () => setCollapsed(prev => {
    const next = !prev;
    try { localStorage.setItem('ew-sidebar-collapsed', next ? '1' : '0'); } catch { /* ignore */ }
    return next;
  });
  const toggle = (title) => setExpanded(prev => {
    const next = new Set(prev);
    next.has(title) ? next.delete(title) : next.add(title);
    return next;
  });

  if (collapsed) {
    return (
      <aside className="w-12 flex-shrink-0 bg-white border-r border-slate-200 flex flex-col items-center py-2 overflow-y-auto">
        <button onClick={toggleCollapse} title="Expand sidebar"
          className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition mb-2">
          <ChevronRight size={16} />
        </button>
        {NAV_GROUPS.flatMap(g => g.items).map(it => {
          const isActive = section === it.id;
          return (
            <button key={it.id} onClick={() => selectSection(it.id)} title={it.label}
              className={`w-9 h-9 grid place-items-center rounded-lg mb-0.5 transition ${isActive ? 'bg-primary-50 text-primary-700' : 'text-slate-400 hover:bg-slate-50 hover:text-slate-700'}`}>
              <Receipt size={15} />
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
        {NAV_GROUPS.map((g) => {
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
                  {g.items.map((it) => {
                    const isActive = section === it.id;
                    return (
                      <button key={it.id} onClick={() => selectSection(it.id)}
                        className={`w-full flex items-center gap-2 px-4 py-1.5 text-[12px] text-left font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold border-r-2 border-primary-600' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'}`}>
                        <span className="truncate">{it.label}</span>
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

export default function ExpenseWorkspace() {
  const navigate = useNavigate();
  const { company, companies, setCompany } = useGlobalCompany();
  const { layout: navLayout } = useNavLayout();
  const isSidebar = navLayout === 'side';
  const fy = useMemo(fyWindow, []);


  const [section, setSection] = useState('by_cat');
  const [openGroup, setOpenGroup] = useState(null);
  const [view, setView] = useState('all');           // all | DIRECT | INDIRECT
  const [q, setQ] = useState('');
  const [openGroups, setOpenGroups] = useState({ DIRECT: true, INDIRECT: true });
  const [companyMenu, setCompanyMenu] = useState(false);
  // Collapse the sub-nav band to give the content max height. Persisted per browser.
  const [navOpen, setNavOpen] = useState(() => {
    try { return localStorage.getItem('ew-nav-open') !== '0'; } catch { return true; }
  });
  const toggleNav = useCallback(() => {
    setNavOpen((v) => { const n = !v; try { localStorage.setItem('ew-nav-open', n ? '1' : '0'); } catch { /* ignore */ } return n; });
  }, []);

  // Date range filtering (same as Purchase workspace)
  const [dateFrom, setDateFrom] = useState(fy.from);
  const [dateTo, setDateTo] = useState(fy.to);
  const [activePeriod, setActivePeriod] = useState('fy');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [filterGroup, setFilterGroup] = useState('');   // '' | DIRECT | INDIRECT
  const applyPreset = (p) => { setDateFrom(p.from); setDateTo(p.to); setActivePeriod(p.key); setShowDatePicker(false); };
  const fyButtons = useMemo(() => DATE_PRESETS.filter(p => p.key === 'fy' || p.key === 'pfy'), []);
  const periodLabel = useMemo(() => {
    const p = DATE_PRESETS.find(x => x.key === activePeriod);
    if (p) return p.label;
    return `${fmtDateShort(dateFrom)} — ${fmtDateShort(dateTo)}`;
  }, [activePeriod, dateFrom, dateTo]);

  const [loading, setLoading] = useState(true);
  const [erpGroups, setErpGroups] = useState([]);       // from expense-entries/summary
  const [entries, setEntries] = useState([]);           // register rows
  const [drawer, setDrawer] = useState(false);
  const [quickId, setQuickId] = useState(null);         // centered detail popup

  const co = useMemo(
    () => (companies || []).find((c) => String(c.id) === String(company)) || null,
    [companies, company],
  );
  const coName = co ? (co.legal_name || co.trade_name || 'Company') : 'All Companies';
  const initials = (coName || 'CO').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  const load = useCallback(() => {
    setLoading(true);
    const p = new URLSearchParams({ from: dateFrom, to: dateTo });
    if (company) p.set('company', company);
    if (filterGroup) p.set('group_type', filterGroup);
    Promise.all([
      apiClient.get(`/api/purchase/expense-entries/summary/?${p.toString()}`).then((r) => r.data).catch(() => null),
      apiClient.get(`/api/purchase/expense-entries/?${p.toString()}&page_size=200`).then((r) => r.data).catch(() => null),
    ]).then(([erp, reg]) => {
      setErpGroups(erp?.groups || []);
      setEntries(reg?.results || []);
      setLoading(false);
    });
  }, [company, dateFrom, dateTo, filterGroup]);
  useEffect(load, [load]);

  // Per-section insight data (payables / by-ledger / monthly / top-spend /
  // payments / due / budget-vs-actual).
  const SECTION_EP = {
    top_spend: 'top-spend', by_ledger: 'by-ledger', monthly: 'monthly',
    pay_all: 'payables', pay_week: 'payables', pay_aged: 'payables', pay_upcoming: 'payables',
    payments: 'payments-list', budget: 'budget-vs-actual',
  };
  const [payView, setPayView] = useState('bills');       // bills | ledgers
  const [payLedgerOpen, setPayLedgerOpen] = useState(null);
  const [secData, setSecData] = useState(null);
  const [secLoading, setSecLoading] = useState(false);
  const [secReload, setSecReload] = useState(0);  // bump to refetch after edits
  useEffect(() => {
    const ep = SECTION_EP[section];
    if (!ep) { setSecData(null); return; }
    setSecLoading(true);
    const p = new URLSearchParams();
    if (company) p.set('company', company);
    // Budget vs Actual is FY-scoped (not date-range); others take from/to.
    if (section === 'budget') p.set('fy_start_year', String(_fyYear(new Date(dateFrom))));
    else { p.set('from', dateFrom); p.set('to', dateTo); }
    if (filterGroup) p.set('group_type', filterGroup);
    apiClient.get(`/api/purchase/expense-entries/${ep}/?${p.toString()}`)
      .then((r) => setSecData(r.data)).catch(() => setSecData(null))
      .finally(() => setSecLoading(false));
  }, [section, company, dateFrom, dateTo, filterGroup, secReload]);

  // ERP-only tree: {DIRECT,INDIRECT} -> {subs:{[sub]:{sub,value,count}}, value}.
  const merged = useMemo(() => {
    const out = {};
    ['DIRECT', 'INDIRECT'].forEach((g) => { out[g] = { subs: {}, value: 0 }; });
    erpGroups.forEach((grp) => {
      const g = grp.key;
      if (!out[g]) return;
      (grp.subcategories || []).forEach((s) => {
        const key = s.sub || '(Other)';
        out[g].subs[key] = out[g].subs[key] || { sub: key, value: 0, count: 0 };
        out[g].subs[key].value += Number(s.value) || 0;
        out[g].subs[key].count += s.count || 0;
        out[g].value += Number(s.value) || 0;
      });
    });
    return out;
  }, [erpGroups]);

  const totals = useMemo(() => {
    const d = (merged.DIRECT || { value: 0 }).value;
    const i = (merged.INDIRECT || { value: 0 }).value;
    return { direct: d, indirect: i, total: d + i };
  }, [merged]);

  const goBack = useCallback(() => {
    if (window.history.state && window.history.state.idx > 0) navigate(-1);
    else navigate('/expenses/entries');
  }, [navigate]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !drawer) goBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack, drawer]);

  const groupsToShow = view === 'all' ? ['DIRECT', 'INDIRECT'] : [view];

  const shell = (
    <div className="fixed inset-0 z-[60] bg-slate-50 flex flex-col text-[13px]">
      {/* Module bar — TopNav mode only; in Sidebar mode the main layout
          already renders the sidebar outside the portal. */}
      {!isSidebar && <TopNav />}
      {/* Top bar — relative z-50 so its company/profile dropdowns (z-[61]) paint
          above the nav row below (relative z-40) instead of being clipped. */}
      <div className="relative z-50 flex items-center gap-2.5 px-4 py-2 bg-white border-b-2 border-slate-200 shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition" aria-label="Back">
          <ChevronLeft size={18} />
        </button>
        <div className="relative flex-1 min-w-0">
          <button type="button" onClick={() => setCompanyMenu((o) => !o)}
            className="flex items-center gap-2.5 max-w-full rounded-lg px-1.5 py-1 -mx-1.5 odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70 transition">
            <div className="w-9 h-9 shrink-0 rounded-lg bg-gradient-to-br from-primary-500 to-violet-500 text-white flex items-center justify-center font-extrabold text-[13px]">{initials}</div>
            <div className="min-w-0 text-left">
              <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1">
                {coName}
                <ChevronDown size={13} className={`text-slate-400 transition-transform ${companyMenu ? 'rotate-180' : ''}`} />
              </div>
              <div className="text-[10px] text-slate-400 truncate">{[co?.gstin && `GSTIN: ${co.gstin}`, periodLabel, 'Expense workspace'].filter(Boolean).join(' · ')}</div>
            </div>
          </button>
          {companyMenu && (
            <>
              <div className="fixed inset-0 z-[60]" onClick={() => setCompanyMenu(false)} />
              <div className="absolute left-0 top-full mt-1.5 z-[61] w-64 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5">
                <div className="px-3 py-1 text-[9px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5"><Building2 size={11} /> Company</div>
                {[{ id: '', legal_name: 'All Companies' }, ...(companies || [])].map((c) => {
                  const cid = String(c.id || '');
                  const active = cid === String(company || '');
                  return (
                    <button key={cid || 'all'} onClick={() => { setCompany(cid); setCompanyMenu(false); }}
                      className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-left hover:bg-primary-50 ${active ? 'text-primary-700 font-semibold bg-primary-50/60' : 'text-slate-700'}`}>
                      <span className="truncate">{c.legal_name || c.trade_name || 'Company'}</span>
                      {active && <Check size={14} className="text-primary-600 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
        <div className="hidden md:flex items-center gap-3.5 text-[11px] font-medium text-slate-600 ml-2">
          <span>Direct <b className="ml-1 text-amber-600">{fmtC(totals.direct)}</b></span>
          <span>Indirect <b className="ml-1 text-violet-600">{fmtC(totals.indirect)}</b></span>
          <span>Total <b className="ml-1 text-primary-600">{fmtC(totals.total)}</b></span>
        </div>
        <button onClick={() => setDrawer(true)}
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12.5px] font-semibold hover:bg-primary-700 transition shrink-0">
          <Plus size={15} /> <span className="hidden sm:inline">New Expense</span><span className="sm:hidden">New</span>
        </button>
        {isSidebar && <NavLayoutSwitcher className="hidden sm:inline-flex" />}
        {!isSidebar && (
          <button onClick={toggleNav} title={navOpen ? 'Collapse menu' : 'Expand menu'}
            className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition ml-1">
            <ChevronDown size={18} className={`transition-transform ${navOpen ? '' : '-rotate-90'}`} />
          </button>
        )}
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-slate-600 transition" aria-label="Close"><X size={16} /></button>
      </div>

      {/* Collapsed indicator — TopNav mode only, when the sub-nav is hidden */}
      {!isSidebar && !navOpen && (
        <button onClick={toggleNav}
          className="flex items-center gap-2 px-4 py-1 bg-primary-50/60 border-b border-primary-100 text-[11px] font-semibold text-primary-700 hover:bg-primary-50 transition shrink-0">
          <ChevronDown size={13} className="-rotate-90" />
          <span className="uppercase tracking-wide">{SECTION_GROUP[section]}</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-600">{SECTION_LABEL[section]}</span>
          <span className="ml-auto text-[10px] text-slate-400 font-medium">Show menu</span>
        </button>
      )}

      {/* Sub-nav — TopNav mode: grouped dropdowns, like the Purchase Workspace. */}
      {!isSidebar && navOpen && (
      <nav className="relative z-40 flex flex-wrap items-center gap-1 px-3 py-1.5 bg-white border-b border-slate-200 shrink-0">
        {NAV_GROUPS.map((g) => {
          const groupActive = SECTION_GROUP[section] === g.title;
          const open = openGroup === g.title;
          return (
            <div key={g.title} className="relative shrink-0">
              <button onClick={() => setOpenGroup(open ? null : g.title)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-bold uppercase tracking-wide transition ${groupActive ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50'}`}>
                <span>{g.title}</span>
                <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
              </button>
              {open && (
                <>
                  <div className="fixed inset-0 z-[60]" onClick={() => setOpenGroup(null)} />
                  <div className="absolute left-0 top-full mt-1 z-[61] w-52 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 max-h-[70vh] overflow-y-auto">
                    {g.items.map((it) => {
                      const isActive = section === it.id;
                      return (
                        <button key={it.id} onClick={() => { setSection(it.id); setOpenGroup(null); }}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-left font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'}`}>
                          <span className="truncate">{it.label}</span>
                          {isActive && <Check size={14} className="text-primary-600 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          );
        })}
        {/* Current section label, so the active page name is visible at a glance. */}
        <span className="ml-1 text-[12.5px] font-semibold text-slate-400">· {SECTION_LABEL[section]}</span>
      </nav>
      )}

      {/* Content header — section title + filters, matching Purchase Workspace */}
      {(isSidebar || navOpen) && (
      <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 flex-shrink-0">
        <h2 className="text-base font-bold text-slate-900 shrink-0">{SECTION_LABEL[section]}</h2>
        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5 ml-auto">
          {/* Category (Direct/Indirect) dropdown — global filter */}
          <select value={filterGroup} onChange={(e) => setFilterGroup(e.target.value)}
            className="border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-0 sm:min-w-[150px] max-w-[46vw] sm:max-w-none">
            <option value="">All Categories</option>
            <option value="DIRECT">Direct Expenses</option>
            <option value="INDIRECT">Indirect Expenses</option>
          </select>

          {/* By Category section — extra inline filters */}
          {section === 'by_cat' && (
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter ledgers…"
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 text-[12px] w-48 max-w-[46vw] focus:border-primary-400 focus:ring-1 focus:ring-primary-100" />
            </div>
          )}

          {/* FY / Month / More date filters — matching Purchase Workspace */}
          <div className="relative flex flex-wrap items-center gap-1.5">
            {fyButtons.map((p) => (
              <button key={p.key} type="button" onClick={() => applyPreset(p)}
                className={`px-2 py-1 rounded text-[10px] font-semibold border transition whitespace-nowrap ${activePeriod === p.key ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-slate-600 border-slate-200 hover:border-primary-400'}`}>
                {p.label}
              </button>
            ))}
            {(() => {
              const monthPresets = DATE_PRESETS.filter((p) => p.key === 'cm' || p.key.startsWith('m'));
              const isMonth = activePeriod === 'cm' || String(activePeriod).startsWith('m');
              return (
                <select value={isMonth ? activePeriod : ''}
                  onChange={(e) => { const p = monthPresets.find((x) => x.key === e.target.value); if (p) applyPreset(p); }}
                  className={`px-2 py-1 rounded text-[10px] font-semibold border transition whitespace-nowrap cursor-pointer focus:outline-none ${isMonth ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-slate-600 border-slate-200 hover:border-primary-400'}`}>
                  {!isMonth && <option value="" disabled>Month</option>}
                  {monthPresets.map((p) => <option key={p.key} value={p.key} className="text-slate-700 bg-white">{p.label}</option>)}
                </select>
              );
            })()}
            <button type="button" onClick={() => setShowDatePicker((v) => !v)}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[10px] font-semibold border transition whitespace-nowrap ${activePeriod === 'custom' || showDatePicker ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-slate-600 border-slate-200 hover:border-primary-400'}`}>
              <Calendar size={11} /> {activePeriod === 'custom' ? `${fmtDateShort(dateFrom)} — ${fmtDateShort(dateTo)}` : 'More'}
            </button>
            {showDatePicker && (
              <div className="absolute right-0 top-full mt-1 z-30 bg-white rounded-lg border border-slate-200 shadow-lg p-3 w-[340px] max-w-[calc(100vw-24px)]">
                <div className="text-[9px] font-semibold text-primary-700 uppercase tracking-wide mb-1.5">Month</div>
                <div className="flex flex-wrap gap-1 mb-3">
                  {DATE_PRESETS.filter((p) => p.key === 'cm' || p.key.startsWith('m')).map((p) => (
                    <button key={p.key} type="button" onClick={() => applyPreset(p)}
                      className={`px-2 py-1 rounded text-[10px] font-medium border transition ${activePeriod === p.key ? 'bg-primary-100 text-primary-800 border-primary-300' : 'bg-slate-50 text-slate-600 border-slate-100 hover:border-primary-300'}`}>
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="text-[9px] font-semibold text-primary-700 uppercase tracking-wide mb-1.5">Quarter</div>
                <div className="flex flex-wrap gap-1 mb-3">
                  {DATE_PRESETS.filter((p) => p.key.startsWith('q')).map((p) => (
                    <button key={p.key} type="button" onClick={() => applyPreset(p)}
                      className={`px-2 py-1 rounded text-[10px] font-medium border transition ${activePeriod === p.key ? 'bg-primary-100 text-primary-800 border-primary-300' : 'bg-slate-50 text-slate-600 border-slate-100 hover:border-primary-300'}`}>
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="text-[9px] font-semibold text-primary-700 uppercase tracking-wide mb-1.5">Custom Range</div>
                <div className="flex items-center gap-2">
                  <input type="date" defaultValue={dateFrom} onChange={(e) => { setDateFrom(e.target.value); setActivePeriod('custom'); }}
                    className="border border-slate-200 rounded px-2 py-1 text-xs flex-1" />
                  <span className="text-xs text-slate-400">to</span>
                  <input type="date" defaultValue={dateTo} onChange={(e) => { setDateTo(e.target.value); setActivePeriod('custom'); }}
                    className="border border-slate-200 rounded px-2 py-1 text-xs flex-1" />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      )}

      {/* Body */}
      <div className="flex flex-1 min-h-0">
      {/* ── Sidebar mode: vertical nav panel on the left ── */}
      {isSidebar && (
        <SidebarNav section={section} selectSection={(id) => { setSection(id); setOpenGroup(null); }} />
      )}
      {/* ── Main content ── */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : section === 'by_cat' ? (
            <ByCategory merged={merged} view={view} q={q}
              openGroups={openGroups} setOpenGroups={setOpenGroups} groupsToShow={groupsToShow} totals={totals}
              companyName={coName} period={periodLabel} />
          ) : section === 'entries' ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
              <p className="text-slate-600 mb-3">The full bill-style list, filters and settlement live on the Expense Entries page.</p>
              <button onClick={() => navigate('/expenses/entries')} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary-600 text-white text-[13px] font-semibold hover:bg-primary-700">Open Expense Entries</button>
            </div>
          ) : section === 'register' ? (
            <Register entries={entries} onChanged={load} onOpen={(id) => setQuickId(id)} companyName={coName} period={periodLabel} />
          ) : secLoading ? (
            <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : section === 'top_spend' ? (
            <TopSpend data={secData} onLedger={(l) => navigate(`/expenses/entries?ledger=${encodeURIComponent(l)}`)} companyName={coName} period={periodLabel} />
          ) : section === 'by_ledger' ? (
            <ByLedger data={secData} company={company} from={dateFrom} to={dateTo} companyName={coName} period={periodLabel} />
          ) : section === 'monthly' ? (
            <MonthlyTrend data={secData} companyName={coName} period={periodLabel} />
          ) : (section === 'pay_all' || section === 'pay_week' || section === 'pay_aged' || section === 'pay_upcoming') ? (
            <PayablesView section={section} data={secData} onOpen={(id) => setQuickId(id)}
              companyName={coName} period={periodLabel} payView={payView} setPayView={setPayView}
              payLedgerOpen={payLedgerOpen} setPayLedgerOpen={setPayLedgerOpen} />
          ) : section === 'payments' ? (
            <Payments data={secData} onOpen={(id) => setQuickId(id)} companyName={coName} period={periodLabel} />
          ) : section === 'budget' ? (
            <BudgetVsActual data={secData} company={company} fy={fy}
              onSaved={() => setSecReload((n) => n + 1)} companyName={coName} />
          ) : null}
      </div>
      </div>
      </div>

      {drawer && (
        <NewExpenseDrawer company={company} companies={companies} onClose={() => setDrawer(false)}
          onSaved={() => { setDrawer(false); load(); }} />
      )}

      {quickId && (
        <ExpenseEntryQuickView
          id={quickId}
          onClose={() => setQuickId(null)}
          onChanged={load}
          onOpenFull={(id) => { setQuickId(null); navigate(`/expenses/entries/${id}`); }}
        />
      )}
    </div>
  );

  return createPortal(shell, document.body);
}

/* ─────────────── By Category tree ─────────────── */
function ByCategory({ merged, view, q, openGroups, setOpenGroups, groupsToShow, totals, companyName, period }) {
  const allRows = useMemo(() => {
    const out = [];
    groupsToShow.forEach((g) => {
      const data = merged[g] || { subs: {} };
      const subsArr = Object.values(data.subs)
        .filter((s) => s.sub.toLowerCase().includes((q || '').toLowerCase()))
        .sort((a, b) => (b.value || 0) - (a.value || 0));
      if (!subsArr.length) return;
      const tot = subsArr.reduce((s, r) => s + (r.value || 0), 0);
      out.push({ _group: true, key: g, label: GROUP_LABEL[g], count: subsArr.length, value: tot, subs: subsArr });
    });
    return out;
  }, [merged, groupsToShow, q]);

  const totalCategories = allRows.reduce((s, g) => s + g.count, 0);

  const exportRows = useMemo(() => {
    const rows = [];
    allRows.forEach((g) => {
      g.subs.forEach((r) => {
        rows.push({ group: g.key === 'DIRECT' ? 'Direct' : 'Indirect', category: r.sub, entries: r.count || 0, amount: r.value || 0 });
      });
    });
    return rows;
  }, [allRows]);
  const exportCols = [
    { field: 'group', header: 'Group' },
    { field: 'category', header: 'Category' },
    { field: 'entries', header: 'Entries' },
    { field: 'amount', header: 'Amount' },
  ];

  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
        <Card label="Direct" value={fmt(totals.direct)} color="text-amber-600" borderColor="border-amber-400" />
        <Card label="Indirect" value={fmt(totals.indirect)} color="text-violet-600" borderColor="border-violet-400" />
        <Card label="Total Expense" value={fmt(totals.total)} color="text-primary-600" borderColor="border-primary-400" />
        <Card label="Categories" value={String(totalCategories)} sub={`${allRows.length} groups`} />
      </div>

      <div className="bg-white border border-slate-300 rounded-lg shadow-sm overflow-hidden">
        {exportRows.length > 0 && (
          <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 bg-slate-50/70">
            <span className="text-[11px] font-semibold text-slate-500">{totalCategories} categories</span>
            <TableTools cols={exportCols} data={exportRows} filename="expenses-by-category"
              title="Expenses by Category" companyName={companyName} period={period}
              kpis={[
                { label: 'Direct', value: fmt(totals.direct), tone: 'amber' },
                { label: 'Indirect', value: fmt(totals.indirect), tone: 'violet' },
                { label: 'Total Expense', value: fmt(totals.total), tone: 'primary' },
                { label: 'Categories', value: String(totalCategories), tone: 'indigo' },
              ]}
              chartSpec={{ labelField: 'category', valueField: 'amount' }} />
          </div>
        )}
        <div className="overflow-x-auto">
          <table className="w-full min-w-[500px] border-collapse">
            <thead>
              <tr>
                <th className="sticky top-0 z-10 w-8 bg-primary-50 border-b-2 border-slate-300" />
                <th className="text-left sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 bg-primary-50 border-b-2 border-slate-300">Category</th>
                <th className="text-right sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 bg-primary-50 border-b-2 border-slate-300 border-l border-primary-100">Entries</th>
                <th className="text-right sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 bg-primary-50 border-b-2 border-slate-300 border-l border-primary-100">Amount</th>
                <th className="sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 bg-primary-50 border-b-2 border-slate-300 border-l border-primary-100 w-[180px]">Share</th>
              </tr>
            </thead>
            <tbody>
              {allRows.map((g) => {
                const isD = g.key === 'DIRECT';
                const open = openGroups[g.key];
                const maxV = g.subs.reduce((m, r) => Math.max(m, r.value || 0), 0) || 1;
                return (
                  <Fragment key={g.key}>
                    <tr onClick={() => setOpenGroups((o) => ({ ...o, [g.key]: !o[g.key] }))}
                      className="cursor-pointer hover:bg-primary-50/70 bg-slate-50/60 border-b border-slate-200">
                      <td className="w-8 px-1 py-2 text-center text-slate-400">
                        <ChevronDown size={13} className={`inline transition-transform ${open ? '' : '-rotate-90'}`} />
                      </td>
                      <td className="px-3 py-2 text-[12px] font-bold">
                        <span className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${isD ? 'bg-amber-500' : 'bg-violet-500'}`} />
                          <span className={isD ? 'text-amber-700' : 'text-violet-700'}>{g.label}</span>
                          <span className="text-[10px] text-slate-400 font-medium">{g.count} categories</span>
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right text-[11px] font-semibold tabular-nums text-slate-600 border-l border-slate-100">
                        {g.subs.reduce((s, r) => s + (r.count || 0), 0)}
                      </td>
                      <td className="px-3 py-2 text-right text-[12px] font-bold tabular-nums text-slate-900 border-l border-slate-100">{fmt(g.value)}</td>
                      <td className="px-3 py-2 border-l border-slate-100" />
                    </tr>
                    {open && g.subs.map((r, i) => {
                      const pct = ((r.value || 0) / maxV) * 100;
                      return (
                        <tr key={r.sub} className={`transition-colors duration-150 ${i % 2 ? 'bg-primary-50/40' : 'bg-white'} hover:bg-primary-50`}>
                          <td className="w-8 border-b border-slate-100" />
                          <td className="px-3 pl-10 py-1.5 text-[11px] text-slate-700 border-b border-slate-100">{r.sub}</td>
                          <td className="px-3 py-1.5 text-right text-[11px] tabular-nums font-semibold text-slate-600 border-b border-slate-100 border-l border-slate-100">{r.count || '—'}</td>
                          <td className="px-3 py-1.5 text-right text-[11px] tabular-nums font-semibold text-slate-800 border-b border-slate-100 border-l border-slate-100">{fmt(r.value)}</td>
                          <td className="px-3 py-1.5 border-b border-slate-100 border-l border-slate-100">
                            <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div className={`h-full rounded-full ${isD ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${pct}%` }} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </Fragment>
                );
              })}
              {allRows.length === 0 && (
                <tr><td colSpan={5} className="text-center py-10 text-slate-400 text-[12px]">No expense categories found.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function Card({ label, value, sub, color, borderColor }) {
  return (
    <div className={`bg-white border border-slate-300 rounded-lg px-3 py-2.5 shadow-sm ${borderColor ? `border-l-[3px] ${borderColor}` : ''}`}>
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-600">{label}</div>
      <div className={`text-lg font-extrabold tabular-nums mt-0.5 ${color || 'text-slate-900'}`}>{value}</div>
      {sub && <div className="text-[10px] font-medium text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}

/* ─────────────── Register (ERP entries) ─────────────── */
function Register({ entries, onChanged, onOpen, companyName, period }) {
  const act = (id, path, label) => {
    apiClient.post(`/api/purchase/expense-entries/${id}/${path}/`)
      .then(() => { toast.success(label); onChanged(); })
      .catch((e) => toast.error(getApiErrorMessage(e)));
  };
  const rows = (entries || []).map((e) => ({ ...e, __sort: { entry_no: e.entry_no, expense_date: e.expense_date, ledger_name: e.ledger_name, sub_category: e.sub_category || '', group_type: e.group_type, amount: Number(e.amount), status: e.status } }));
  if (!rows.length) return <Empty msg="No expense entries yet. Click New Expense to add one." />;
  const cols = [
    { field: 'entry_no', header: 'Entry', cell: (e) => <span className="font-semibold text-slate-800">{e.entry_no}</span> },
    { field: 'expense_date', header: 'Date', cell: (e) => <span className="text-slate-600">{e.expense_date}</span> },
    { field: 'ledger_name', header: 'Ledger', cell: (e) => <span className="text-slate-700">{e.ledger_name}</span> },
    { field: 'sub_category', header: 'Category', cell: (e) => <span className="text-slate-600">{e.sub_category || '—'}</span> },
    { field: 'group_type', header: 'Group', cell: (e) => (
      <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${e.group_type === 'DIRECT' ? 'text-amber-600' : 'text-violet-600'}`}>
        <span className={`w-2 h-2 rounded-full ${e.group_type === 'DIRECT' ? 'bg-amber-500' : 'bg-violet-500'}`} />{e.group_display}</span>
    ), exportVal: (e) => e.group_type },
    { field: 'amount', header: 'Amount', align: 'right', cell: (e) => fmt(e.amount), exportVal: (e) => Number(e.amount) },
    { field: 'status', header: 'Status', cell: (e) => <span className="text-[11px] font-semibold text-slate-600">{e.status_display}</span>, exportVal: (e) => e.status_display },
    { field: 'ack', header: 'Approval', sortable: false, cell: (e) => <span className="text-[11px] font-medium text-slate-500">{e.ack_status === 'ACKNOWLEDGED' || e.ack_status === 'ENTERED_IN_TALLY' ? 'acknowledged' : 'pending ack'}</span>, exportVal: (e) => e.ack_status },
    { field: 'act', header: '', align: 'right', sortable: false, exportVal: () => '', cell: (e) => (
      <span className="whitespace-nowrap">
        {e.ack_status === 'PENDING_ACK' && <button onClick={(ev) => { ev.stopPropagation(); act(e.id, 'acknowledge', 'Acknowledged'); }} className="text-[11px] text-primary-600 font-semibold hover:underline">Acknowledge</button>}
        {e.ack_status !== 'PENDING_ACK' && e.status !== 'APPROVED' && <button onClick={(ev) => { ev.stopPropagation(); act(e.id, 'approve', 'Approved'); }} className="text-[11px] text-primary-600 font-semibold hover:underline">Approve</button>}
        {e.status === 'APPROVED' && <span className="text-[11px] text-emerald-600 font-semibold">✓ approved</span>}
      </span>
    ) },
    { field: 'attachment', header: 'Attachment', sortable: false, exportVal: (e) => (e.attachment ? 'yes' : ''), cell: (e) => <AttachmentCell has={!!e.attachment} onView={() => onOpen && onOpen(e.id)} /> },
  ];
  return <Table cols={cols} data={rows} rowKey={(e) => e.id} initialSort={{ key: 'expense_date', dir: 'desc' }}
    onRowClick={onOpen ? (e) => onOpen(e.id) : undefined}
    filename="expense-register" title="Expense Register" companyName={companyName} period={period} />;
}

/* ─────────────── New Expense drawer ─────────────── */
function NewExpenseDrawer({ company, companies, onClose, onSaved }) {
  const [type, setType] = useState('DIRECT');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    company: company || (companies && companies[0] && String(companies[0].id)) || '',
    ledger_name: '', sub_category: '', amount: '', expense_date: new Date().toISOString().slice(0, 10),
    payment_mode: 'BANK', ref_no: '', narration: '',
  });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const submit = (e) => {
    e.preventDefault();
    if (!form.company) { toast.error('Pick a company'); return; }
    if (!form.ledger_name.trim()) { toast.error('Enter a ledger'); return; }
    if (!(parseFloat(form.amount) > 0)) { toast.error('Enter an amount'); return; }
    setSaving(true);
    apiClient.post('/api/purchase/expense-entries/', {
      ...form, group_type: type, sub_category: form.sub_category || form.ledger_name,
    }).then(() => { toast.success('Expense saved'); onSaved(); })
      .catch((err) => toast.error(getApiErrorMessage(err)))
      .finally(() => setSaving(false));
  };

  const input = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-[13.5px] focus:ring-2 focus:ring-primary-500 focus:border-primary-500';

  return createPortal(
    <>
      <div className="fixed inset-0 bg-slate-900/45 z-[60]" onClick={onClose} />
      <aside className="fixed top-0 right-0 bottom-0 w-[min(440px,100%)] bg-white z-[61] shadow-2xl flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h2 className="font-bold text-[17px]">New Expense</h2>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100" aria-label="Close"><X size={18} /></button>
        </div>
        <form onSubmit={submit} className="flex-1 overflow-y-auto p-5 space-y-3.5">
          <div>
            <label className="block text-[12px] font-semibold mb-1.5">Expense type</label>
            <div className="flex rounded-lg border border-slate-200 overflow-hidden">
              {['DIRECT', 'INDIRECT'].map((t) => (
                <button key={t} type="button" onClick={() => setType(t)}
                  className={`flex-1 py-2.5 text-[13px] font-semibold ${type === t ? (t === 'DIRECT' ? 'bg-amber-500 text-white' : 'bg-violet-600 text-white') : 'text-slate-500'}`}>
                  {t === 'DIRECT' ? 'Direct' : 'Indirect'}
                </button>
              ))}
            </div>
          </div>
          {(companies || []).length > 1 && (
            <div>
              <label className="block text-[12px] font-semibold mb-1.5">Company</label>
              <select className={input} value={form.company} onChange={(e) => set('company', e.target.value)}>
                {(companies || []).map((c) => <option key={c.id} value={String(c.id)}>{c.legal_name || c.trade_name}</option>)}
              </select>
            </div>
          )}
          <div>
            <label className="block text-[12px] font-semibold mb-1.5">Ledger <span className="text-red-500">*</span></label>
            <input className={input} value={form.ledger_name} onChange={(e) => set('ledger_name', e.target.value)} placeholder="e.g. RENT EXPENSE" required />
          </div>
          <div>
            <label className="block text-[12px] font-semibold mb-1.5">Sub-category</label>
            <input className={input} value={form.sub_category} onChange={(e) => set('sub_category', e.target.value)} placeholder="defaults to ledger" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold mb-1.5">Amount (₹) <span className="text-red-500">*</span></label>
              <input className={input} type="number" min="0" step="0.01" value={form.amount} onChange={(e) => set('amount', e.target.value)} required />
            </div>
            <div>
              <label className="block text-[12px] font-semibold mb-1.5">Date <span className="text-red-500">*</span></label>
              <input className={input} type="date" value={form.expense_date} onChange={(e) => set('expense_date', e.target.value)} required />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[12px] font-semibold mb-1.5">Payment mode</label>
              <select className={input} value={form.payment_mode} onChange={(e) => set('payment_mode', e.target.value)}>
                {REASONS.map((r) => <option key={r.v} value={r.v}>{r.t}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[12px] font-semibold mb-1.5">Bill / Ref no.</label>
              <input className={input} value={form.ref_no} onChange={(e) => set('ref_no', e.target.value)} placeholder="INV-2291" />
            </div>
          </div>
          <div>
            <label className="block text-[12px] font-semibold mb-1.5">Narration</label>
            <textarea className={input} rows={2} value={form.narration} onChange={(e) => set('narration', e.target.value)} />
          </div>
          <p className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-3 py-2">
            Saved to the expense register and the By-Category tree. Finance then acknowledges and approves it.
          </p>
        </form>
        <div className="flex gap-2.5 px-5 py-4 border-t border-slate-200">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg border border-slate-300 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={submit} disabled={saving} className="flex-1 py-2 rounded-lg bg-primary-600 text-white text-[13px] font-semibold hover:bg-primary-700 disabled:opacity-50">
            {saving ? 'Saving…' : 'Save expense'}
          </button>
        </div>
      </aside>
    </>,
    document.body,
  );
}

/* ─────────────── Shared table bits — SAME format as the Purchase Workspace
    (slate-300 framed card, sticky slate-100 header, faint column dividers,
    10px header / 11px body, right-aligned tabular numbers). ─────────────── */
const GPILL = {
  DIRECT: 'bg-amber-50 text-amber-700 border-amber-200',
  INDIRECT: 'bg-violet-50 text-violet-700 border-violet-200',
};
function GroupPill({ g }) {
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${GPILL[g] || ''}`}>{g === 'DIRECT' ? 'Direct' : 'Indirect'}</span>;
}
// "Attachment" cell — a small View button that opens the row's detail popup
// (where the uploaded file is shown), matching the Purchase workspace. A dash
// when the entry has no attachment.
function AttachmentCell({ has, onView }) {
  if (!has) return <span className="text-slate-300">—</span>;
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onView(); }}
      title="View attachment"
      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-primary-600 hover:border-primary-400 hover:text-primary-800 hover:bg-primary-50 transition">
      <ImageIcon size={12} /> View
    </button>
  );
}
// ── PDF report builder (same as Purchase Workspace) ───────────────────
const _esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const _INDIGO_SHADES = ['#4f46e5', '#6366f1', '#818cf8', '#a5b4fc', '#c7d2fe', '#4338ca', '#3730a3', '#6d28d9'];
const _PIE_COLORS = ['#4f46e5', '#059669', '#d97706', '#dc2626', '#0284c7', '#7c3aed', '#94a3b8'];

function parseNum(s) {
  if (s == null) return 0;
  if (typeof s === 'number') return s;
  const str = String(s).trim();
  const m = str.replace(/[₹,\s%]/g, '').match(/^(-?[\d.]+)\s*(cr|l|k)?/i);
  if (!m) return 0;
  let n = parseFloat(m[1]) || 0;
  const suf = (m[2] || '').toLowerCase();
  if (suf === 'cr') n *= 1e7; else if (suf === 'l') n *= 1e5; else if (suf === 'k') n *= 1e3;
  return n;
}
function chartNum(n) {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${(n / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `₹${(n / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `₹${(n / 1e3).toFixed(0)}K`;
  return n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
}

function buildChartSvg(points, chartType) {
  const pts = points.filter(p => p && isFinite(p.value)).slice();
  if (!pts.length) return '';
  const trunc = (s) => { s = String(s || ''); return s.length > 14 ? s.slice(0, 13) + '…' : s; };

  if (chartType === 'pie') {
    const sorted = [...pts].sort((a, b) => b.value - a.value);
    const top = sorted.slice(0, 6);
    const restV = sorted.slice(6).reduce((s, p) => s + p.value, 0);
    const slices = restV > 0 ? [...top, { label: 'Others', value: restV }] : top;
    const total = slices.reduce((s, p) => s + p.value, 0) || 1;
    let a0 = -Math.PI / 2; const cx = 95, cy = 95, r = 80;
    const arcs = slices.map((p, i) => {
      const frac = p.value / total; const a1 = a0 + frac * 2 * Math.PI;
      const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0);
      const x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
      const large = frac > 0.5 ? 1 : 0;
      const d = `M${cx},${cy} L${x0.toFixed(1)},${y0.toFixed(1)} A${r},${r} 0 ${large} 1 ${x1.toFixed(1)},${y1.toFixed(1)} Z`;
      a0 = a1;
      return `<path d="${d}" fill="${_PIE_COLORS[i % _PIE_COLORS.length]}" stroke="#fff" stroke-width="1"/>`;
    }).join('');
    const legend = slices.map((p, i) => `
      <div style="display:flex;align-items:center;gap:6px;font-size:10px;color:#334155;margin:2px 0">
        <span style="width:9px;height:9px;border-radius:2px;background:${_PIE_COLORS[i % _PIE_COLORS.length]};display:inline-block"></span>
        ${_esc(trunc(p.label))} · ${((p.value / total) * 100).toFixed(0)}%
      </div>`).join('');
    return `<div style="display:flex;align-items:center;gap:20px;flex-wrap:wrap">
      <svg viewBox="0 0 190 190" width="190" height="190">${arcs}</svg>
      <div>${legend}</div></div>`;
  }

  const data = (chartType === 'bar' ? [...pts].sort((a, b) => b.value - a.value) : pts).slice(0, chartType === 'bar' ? 8 : 24);
  const max = Math.max(1, ...data.map(p => p.value));
  const W = 560, H = 170, padB = 34, padL = 8, padT = 16, plotH = H - padB - padT;
  const axis = `<line x1="${padL}" y1="${H - padB}" x2="${W - 8}" y2="${H - padB}" stroke="#cbd5e1"/>`;

  if (chartType === 'line') {
    const n = data.length; const step = (W - padL - 16) / Math.max(1, n - 1);
    const pxy = data.map((p, i) => [padL + i * step, padT + plotH - (p.value / max) * plotH]);
    const poly = pxy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const dots = pxy.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" fill="#4f46e5"/>`).join('');
    const labels = data.map((p, i) => `<text x="${(padL + i * step).toFixed(1)}" y="${H - padB + 12}" font-size="7" fill="#64748b" text-anchor="middle">${_esc(trunc(p.label))}</text>`).join('');
    const grid = [0.25, 0.5, 0.75, 1].map(f => `<line x1="${padL}" y1="${(padT + plotH - f * plotH).toFixed(1)}" x2="${W - 8}" y2="${(padT + plotH - f * plotH).toFixed(1)}" stroke="#eef2f7"/>`).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" font-family="Inter,Arial,sans-serif">${grid}${axis}
      <polyline points="${poly}" fill="none" stroke="#4f46e5" stroke-width="2"/>${dots}${labels}</svg>`;
  }

  const n = data.length; const gap = 10; const bw = Math.max(8, (W - padL - 16 - gap * n) / n);
  const bars = data.map((p, i) => {
    const h = (p.value / max) * plotH; const x = padL + i * (bw + gap); const y = padT + plotH - h;
    const lbl = i < 3 ? `<text x="${(x + bw / 2).toFixed(1)}" y="${(y - 3).toFixed(1)}" font-size="7.5" font-weight="700" fill="#334155" text-anchor="middle">${chartNum(p.value)}</text>` : '';
    return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" rx="3" fill="${_INDIGO_SHADES[i % _INDIGO_SHADES.length]}"/>
      <text x="${(x + bw / 2).toFixed(1)}" y="${H - padB + 12}" font-size="7" fill="#64748b" text-anchor="middle">${_esc(trunc(p.label))}</text>${lbl}`;
  }).join('');
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" font-family="Inter,Arial,sans-serif">${axis}${bars}</svg>`;
}

function buildReportHtml(opts) {
  const {
    title, metaLines = [], cols, data, landscape, content = 'everything',
    chartType = 'bar', kpis = [], chartSpec, showBanner = true, showTotals = true,
    companyName = '', initials = 'SB',
  } = opts;
  const esc = _esc;
  const firstField = cols[0]?.field;
  const isParent = (r) => firstField != null && !/^\s/.test(String(r[firstField] ?? ''));
  const hasNesting = data.some(r => firstField != null && /^\s/.test(String(r[firstField] ?? '')));

  const wantSummary = content === 'summary_table' || content === 'everything';
  const wantChart = (content === 'table_chart' || content === 'everything') && !!chartSpec;

  const toneColor = { indigo: '#4f46e5', emerald: '#059669', amber: '#d97706', rose: '#dc2626', violet: '#7c3aed', primary: '#4f46e5' };
  const kpiHtml = (wantSummary && kpis.length) ? `<div class="kpis">${kpis.map(k => {
    const c = toneColor[k.tone] || '#4f46e5';
    return `<div class="kpi" style="border-top-color:${c}"><div class="k">${esc(k.label)}</div><div class="v" style="color:${c}">${esc(k.value)}</div></div>`;
  }).join('')}</div>` : '';

  let chartHtml = '';
  if (wantChart) {
    const src = hasNesting ? data.filter(isParent) : data;
    const points = src
      .filter(r => !/^total/i.test(String(r[firstField] ?? '').trim()))
      .map(r => ({ label: String(r[chartSpec.labelField] ?? ''), value: parseNum(r[chartSpec.valueField]) }))
      .filter(p => p.value > 0);
    const svg = buildChartSvg(points, chartType);
    if (svg) {
      const lblHdr = (cols.find(c => c.field === chartSpec.labelField)?.header) || 'Item';
      const valHdr = (cols.find(c => c.field === chartSpec.valueField)?.header) || 'Value';
      chartHtml = `<p class="sec">${esc(lblHdr)} by ${esc(valHdr)}</p><div class="chart">${svg}</div>`;
    }
  }

  const thead = `<tr>${cols.map((c, i) => `<th style="text-align:${i === 0 ? 'left' : 'right'}">${esc(c.header)}</th>`).join('')}</tr>`;
  const lastIsTotal = showTotals && data.length && /^total/i.test(String(data[data.length - 1][firstField] ?? '').trim());
  const tbody = data.map((r, ri) => {
    const cls = [];
    if (hasNesting && isParent(r)) cls.push('parent');
    if (lastIsTotal && ri === data.length - 1) cls.push('total');
    return `<tr${cls.length ? ` class="${cls.join(' ')}"` : ''}>${cols.map((c, i) => {
      let v = esc(r[c.field]);
      if (i === 0) v = v.replace(/^ +/, (m) => '&nbsp;'.repeat(m.length));
      return `<td style="text-align:${i === 0 ? 'left' : 'right'}">${v}</td>`;
    }).join('')}</tr>`;
  }).join('');

  const today = new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
  const metaRight = (showBanner ? metaLines : []).concat(`Generated ${today}`).map(esc).join('<br>');

  const w = window.open('', '_blank');
  if (!w) return;
  w.document.write(`<!doctype html><html><head><title>${esc(title)}</title><meta charset="utf-8">
  <style>
    @page{size:A4 ${landscape ? 'landscape' : 'portrait'};margin:0}
    *{box-sizing:border-box}
    body{font-family:Inter,Arial,sans-serif;color:#0f172a;margin:0}
    .wrap{padding:14mm 12mm}
    .rhead{background:linear-gradient(100deg,#4f46e5,#6366f1);color:#fff;padding:16px 22px;display:flex;align-items:center;justify-content:space-between;margin:-14mm -12mm 16px}
    .rhead .l{display:flex;align-items:center;gap:12px}
    .logo{width:38px;height:38px;border-radius:9px;background:rgba(255,255,255,.2);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:14px}
    .co{font-size:15px;font-weight:800}.rt{font-size:11px;color:#c7d2fe;margin-top:1px}
    .rhead .meta{text-align:right;font-size:10px;color:#c7d2fe;line-height:1.5}
    .kpis{display:flex;gap:10px;margin-bottom:16px}
    .kpi{flex:1;border:1px solid #e2e8f0;border-radius:9px;padding:9px 11px;border-top:3px solid #4f46e5}
    .kpi .k{font-size:8.5px;font-weight:800;letter-spacing:.04em;text-transform:uppercase;color:#64748b}
    .kpi .v{font-size:15px;font-weight:800;margin-top:2px}
    .sec{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.05em;color:#4f46e5;margin:0 0 8px}
    .chart{border:1px solid #e2e8f0;border-radius:9px;padding:12px;margin-bottom:16px}
    table{width:100%;border-collapse:collapse;font-size:10.5px}
    th{background:#eef2ff;color:#3730a3;padding:6px 8px;border:1px solid #e2e8f0;font-size:8.5px;text-transform:uppercase;letter-spacing:.03em}
    td{padding:5px 8px;border:1px solid #eef2f7}
    tbody tr:nth-child(even) td{background:#f8fafc}
    tbody tr.parent td{font-weight:800;background:#eef2ff}
    tbody tr.total td{font-weight:800;background:#f1f5f9;border-top:2px solid #cbd5e1}
    .rfoot{margin-top:14px;padding-top:8px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:9px;display:flex;justify-content:space-between}
  </style></head>
  <body><div class="wrap">
    <div class="rhead"><div class="l"><div class="logo">${esc(initials)}</div>
      <div><div class="co">${esc(companyName || 'Company')}</div><div class="rt">${esc(title)}</div></div></div>
      <div class="meta">${metaRight}</div></div>
    ${wantSummary ? '<p class="sec">Summary</p>' : ''}${kpiHtml}
    ${chartHtml}
    <p class="sec">Details</p>
    <table><thead>${thead}</thead><tbody>${tbody}</tbody></table>
    <div class="rfoot"><span>Lancer ERP · Expense Analytics</span><span>${esc(companyName)}</span></div>
  </div><script>window.onload=function(){window.print();}<\/script></body></html>`);
  w.document.close();
}

function ReportDialog({ open, onClose, onGenerate, defaults = {}, canChart }) {
  const [content, setContent] = useState(canChart ? 'everything' : 'summary_table');
  const [chartType, setChartType] = useState('bar');
  const [showBanner, setShowBanner] = useState(true);
  const [showTotals, setShowTotals] = useState(true);
  const [landscape, setLandscape] = useState(!!defaults.landscape);
  useEffect(() => {
    if (open) {
      setContent(canChart ? 'everything' : 'summary_table');
      setChartType('bar'); setShowBanner(true); setShowTotals(true); setLandscape(!!defaults.landscape);
    }
  }, [open, canChart, defaults.landscape]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;

  const wantsChart = content === 'table_chart' || content === 'everything';
  const OPTS = [
    { v: 'table', d: 'Table only', s: 'Just the data, formatted' },
    { v: 'summary_table', d: 'Summary + table', s: 'KPI tiles on top' },
    ...(canChart ? [{ v: 'table_chart', d: 'Table + chart', s: 'Chart drawn from the data' }] : []),
    ...(canChart ? [{ v: 'everything', d: 'Everything', s: 'Summary · chart · table' }] : []),
  ];
  const Toggle = ({ label, on, set }) => (
    <div className="flex items-center justify-between text-[12px] text-slate-600 py-0.5">
      <span>{label}</span>
      <button type="button" onClick={() => set(v => !v)}
        className={`w-[34px] h-[19px] rounded-full relative transition ${on ? 'bg-primary-600' : 'bg-slate-300'}`}>
        <span className={`absolute top-0.5 w-[15px] h-[15px] rounded-full bg-white transition-all ${on ? 'left-[17px]' : 'left-0.5'}`} />
      </button>
    </div>
  );

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-4">
      <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-900/50" />
      <div className="relative w-full max-w-[340px] bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <span className="text-[13px] font-extrabold text-slate-900">Build report</span>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-700"><X size={16} /></button>
        </div>
        <div className="px-4 py-3.5 flex flex-col gap-4 max-h-[70vh] overflow-y-auto">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Include</p>
            {OPTS.map(o => (
              <button key={o.v} type="button" onClick={() => setContent(o.v)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg border text-left mb-1.5 transition ${content === o.v ? 'border-primary-500 bg-primary-50' : 'border-slate-200 hover:border-primary-300'}`}>
                <span className={`w-3.5 h-3.5 rounded-full border-2 flex-shrink-0 relative ${content === o.v ? 'border-primary-600' : 'border-slate-300'}`}>
                  {content === o.v && <span className="absolute inset-0.5 rounded-full bg-primary-600" />}
                </span>
                <span><span className="block text-[12.5px] font-semibold text-slate-800">{o.d}</span><span className="block text-[10.5px] text-slate-400">{o.s}</span></span>
              </button>
            ))}
          </div>
          {canChart && wantsChart && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Chart type</p>
              <div className="flex gap-1.5">
                {['bar', 'line', 'pie'].map(t => (
                  <button key={t} type="button" onClick={() => setChartType(t)}
                    className={`text-[11.5px] font-bold rounded-lg px-3 py-1.5 border capitalize transition ${chartType === t ? 'bg-primary-600 text-white border-primary-600' : 'bg-white text-slate-600 border-slate-200 hover:border-primary-300'}`}>{t}</button>
                ))}
              </div>
            </div>
          )}
          <div>
            <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">Options</p>
            <Toggle label="Company · period banner" on={showBanner} set={setShowBanner} />
            <Toggle label="Totals row" on={showTotals} set={setShowTotals} />
            <Toggle label="Landscape" on={landscape} set={setLandscape} />
          </div>
        </div>
        <div className="px-4 py-3 border-t border-slate-200 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="text-[12.5px] font-bold rounded-lg px-3.5 py-2 border border-slate-200 text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="button" onClick={() => { onGenerate({ content, chartType, showBanner, showTotals, landscape }); onClose(); }}
            className="text-[12.5px] font-bold rounded-lg px-3.5 py-2 bg-primary-600 text-white hover:bg-primary-700">Preview &amp; download</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

// Export toolbar — Excel + styled PDF report (same as Purchase Workspace).
function TableTools({ cols, data, filename, title, companyName, period, kpis, chartSpec, initials }) {
  const [dlgOpen, setDlgOpen] = useState(false);
  if (!data || !data.length) return null;
  const xlCols = cols.map((c) => ({ field: c.field, header: c.header }));
  const rows = data.map((r) => {
    const o = {};
    cols.forEach((c) => { o[c.field] = c.exportVal ? c.exportVal(r) : r[c.field]; });
    return o;
  });
  const canChart = !!chartSpec;
  const btn = 'text-[11px] font-semibold rounded-md px-2.5 py-1 border inline-flex items-center gap-1 transition';
  return (
    <div className="flex items-center gap-2">
      <button type="button" title="Download Excel"
        onClick={() => exportToExcel(rows, xlCols, filename, 'Sheet1', null, [title, `${companyName || ''} · ${period || ''}`])}
        className={`${btn} border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50`}><FileSpreadsheet size={12} /> Excel</button>
      <button type="button" title="Build report (PDF)" onClick={() => setDlgOpen(true)}
        className={`${btn} border-slate-300 text-slate-600 bg-white hover:border-primary-400 hover:text-primary-700`}><FileText size={12} /> PDF</button>
      <ReportDialog open={dlgOpen} onClose={() => setDlgOpen(false)} canChart={canChart}
        onGenerate={(opts) => buildReportHtml({
          ...opts, title, cols, data: rows, companyName,
          initials: initials || (companyName || 'CO').split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase(),
          metaLines: [period || ''], kpis: kpis || [], chartSpec,
        })} />
    </div>
  );
}

// Sort hook: click a column to toggle asc/desc; returns sorted data + header props.
function useSort(data, initial = null) {
  const [sort, setSort] = useState(initial); // {key, dir}
  const sorted = useMemo(() => {
    if (!sort) return data;
    const col = sort.key;
    const arr = [...data].sort((a, b) => {
      const av = a.__sort?.[col] ?? a[col]; const bv = b.__sort?.[col] ?? b[col];
      if (typeof av === 'number' && typeof bv === 'number') return av - bv;
      return String(av ?? '').localeCompare(String(bv ?? ''));
    });
    return sort.dir === 'desc' ? arr.reverse() : arr;
  }, [data, sort]);
  const onSort = (key) => setSort((s) => s && s.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' });
  return { sorted, sort, onSort };
}

// Full table: sortable headers, optional expandable rows, same ERP format.
function Table({ cols, data, filename, title, companyName, period, rowKey, onRowClick, expandRender, initialSort, kpis, chartSpec }) {
  const { sorted, sort, onSort } = useSort(data || [], initialSort);
  const [open, setOpen] = useState({});
  const hasExpand = !!expandRender;
  return (
    <div className="bg-white border border-slate-300 rounded-lg shadow-sm overflow-hidden">
      {filename && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 bg-slate-50/70">
          <span className="text-[11px] font-semibold text-slate-500">{(data || []).length} rows</span>
          <TableTools cols={cols} data={sorted} filename={filename} title={title} companyName={companyName} period={period} kpis={kpis} chartSpec={chartSpec} />
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[680px] border-collapse
          [&_tbody_td]:px-2 [&_tbody_td]:py-1.5 [&_tbody_td]:text-[11px]
          [&_tbody_td]:border-b [&_tbody_td]:border-slate-100 [&_tbody_td]:border-l [&_tbody_td]:border-slate-100
          [&_tbody_td:first-child]:border-l-0">
          <thead>
            <tr>
              {hasExpand && <th className="sticky top-0 z-10 w-8 bg-primary-50 border-b-2 border-slate-300" />}
              {cols.map((c) => {
                const active = sort && sort.key === c.field;
                return (
                  <th key={c.field}
                    onClick={c.sortable === false ? undefined : () => onSort(c.field)}
                    className={`${c.align === 'right' ? 'text-right' : 'text-left'} sticky top-0 z-10 px-3 py-2.5 text-[11px] font-bold uppercase tracking-wider text-primary-700 bg-primary-50 border-b-2 border-slate-300 border-l border-primary-100 [&:first-child]:border-l-0 ${c.sortable === false ? '' : 'cursor-pointer select-none hover:bg-primary-100/70'}`}>
                    <span className={`inline-flex items-center gap-1 ${c.align === 'right' ? 'flex-row-reverse' : ''}`}>
                      {c.header}
                      {active && (sort.dir === 'asc' ? <ArrowUp size={10} /> : <ArrowDown size={10} />)}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => {
              const key = rowKey ? rowKey(r) : i;
              const isOpen = hasExpand && open[key];
              return (
                <Fragment key={key}>
                  <tr className={`transition-colors duration-150 ${i % 2 ? 'bg-primary-50/40' : 'bg-white'} ${(onRowClick || hasExpand) ? 'hover:bg-primary-50 cursor-pointer' : ''}`}
                    onClick={() => { if (hasExpand) setOpen((o) => ({ ...o, [key]: !o[key] })); else if (onRowClick) onRowClick(r); }}>
                    {hasExpand && <td className="w-8 px-1 py-1.5 text-center text-slate-400 border-b border-slate-100"><ChevronRight size={13} className={`inline transition-transform ${isOpen ? 'rotate-90' : ''}`} /></td>}
                    {cols.map((c) => (
                      <td key={c.field} className={`px-2 py-1.5 border-b border-slate-100 border-l border-slate-100 [&:first-child]:border-l-0 text-[11px] ${c.align === 'right' ? 'text-right tabular-nums font-semibold text-slate-800' : ''}`}>
                        {c.cell ? c.cell(r) : r[c.field]}
                      </td>
                    ))}
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={cols.length + 1} className="!p-0 !border-l-0 bg-slate-50/60">{expandRender(r)}</td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
function Empty({ msg }) {
  return <div className="bg-white border border-slate-300 rounded-lg shadow-sm p-10 text-center text-slate-400">{msg}</div>;
}
function kpiTile(k, v, cls = '') {
  return (
    <div className={`bg-white border border-slate-300 rounded-lg shadow-sm px-3 py-2.5 ${cls}`}>
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-600">{k}</div>
      <div className="text-lg font-extrabold tabular-nums mt-0.5 text-slate-900">{v}</div>
    </div>
  );
}

/* Top Spend — where the money goes (biggest ledgers, % share). */
function TopSpend({ data, onLedger, companyName, period }) {
  const rows = (data?.rows || []).map((r) => ({ ...r, __sort: { ledger_name: r.ledger_name, total: r.total, share: r.share, count: r.count } }));
  if (!rows.length) return <Empty msg="No expense data for this period." />;
  const max = rows.reduce((m, r) => Math.max(m, r.total), 0) || 1;
  const cols = [
    { field: 'ledger_name', header: 'Ledger', cell: (r) => (
      <div><div className="font-semibold text-slate-800">{r.ledger_name}</div>
      <div className="h-1.5 mt-1 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full rounded-full ${r.group_type === 'DIRECT' ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${(r.total / max) * 100}%` }} /></div></div>
    ) },
    { field: 'group_type', header: 'Group', cell: (r) => <GroupPill g={r.group_type} />, exportVal: (r) => r.group_type },
    { field: 'total', header: 'Spend', align: 'right', cell: (r) => fmt(r.total), exportVal: (r) => r.total },
    { field: 'share', header: 'Share', align: 'right', cell: (r) => `${r.share}%`, exportVal: (r) => r.share },
    { field: 'count', header: 'Entries', align: 'right', cell: (r) => r.count },
  ];
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
        <Card label="Total Spend" value={fmt(data.grand_total)} color="text-primary-600" borderColor="border-primary-400" />
        <Card label="Top Ledger" value={rows[0] ? rows[0].ledger_name : '—'} />
        <Card label="Top Share" value={rows[0] ? `${rows[0].share}%` : '—'} />
      </div>
      <Table cols={cols} data={rows} rowKey={(r) => r.ledger_name} onRowClick={(r) => onLedger(r.ledger_name)}
        initialSort={{ key: 'total', dir: 'desc' }} filename="top-spend" title="Top Spend" companyName={companyName} period={period}
        kpis={[{ label: 'Total Spend', value: fmt(data.grand_total), tone: 'primary' }, { label: 'Top Ledger', value: rows[0]?.ledger_name || '—' }, { label: 'Top Share', value: rows[0] ? `${rows[0].share}%` : '—' }]}
        chartSpec={{ labelField: 'ledger_name', valueField: 'total' }} />
    </>
  );
}

/* By Ledger — per-ledger roll-up; expand a row to see that ledger's entries. */
function LedgerEntries({ ledger, company, from, to }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    const p = new URLSearchParams({ page_size: '50', from, to });
    if (company) p.set('company', company);
    apiClient.get(`/api/purchase/expense-entries/?${p.toString()}`)
      .then((r) => setRows((r.data?.results || []).filter((e) => e.ledger_name === ledger)))
      .catch(() => setRows([]));
  }, [ledger, company, from, to]);
  if (rows === null) return <div className="px-4 py-3 text-[12px] text-slate-400">Loading entries…</div>;
  if (!rows.length) return <div className="px-4 py-3 text-[12px] text-slate-400">No entries in this period.</div>;
  return (
    <table className="w-full text-[11px] [&_td]:px-3 [&_td]:py-1.5 [&_td]:border-b [&_td]:border-slate-100">
      <tbody>
        {rows.map((e) => (
          <tr key={e.id} className="hover:bg-white">
            <td className="font-semibold text-slate-700 w-32">{e.entry_no}</td>
            <td className="text-slate-500 w-24">{e.expense_date}</td>
            <td className="text-slate-500">{e.ref_no || e.narration || '—'}</td>
            <td className="text-right tabular-nums font-semibold w-28">{fmt(e.amount)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
function ByLedger({ data, company, from, to, companyName, period }) {
  const rows = (data?.rows || []).map((r) => ({ ...r, __sort: { ledger_name: r.ledger_name, total: r.total, count: r.count, avg: r.avg, outstanding: r.outstanding, last: r.last } }));
  if (!rows.length) return <Empty msg="No expense data for this period." />;
  const cols = [
    { field: 'ledger_name', header: 'Ledger', cell: (r) => <span className="font-semibold text-slate-800">{r.ledger_name}</span> },
    { field: 'group_type', header: 'Group', cell: (r) => <GroupPill g={r.group_type} />, exportVal: (r) => r.group_type },
    { field: 'total', header: 'Total', align: 'right', cell: (r) => fmt(r.total), exportVal: (r) => r.total },
    { field: 'count', header: 'Entries', align: 'right', cell: (r) => r.count },
    { field: 'avg', header: 'Avg', align: 'right', cell: (r) => fmt(r.avg), exportVal: (r) => r.avg },
    { field: 'outstanding', header: 'Outstanding', align: 'right', cell: (r) => <span className={r.outstanding > 0 ? 'text-rose-600' : 'text-slate-400'}>{r.outstanding > 0 ? fmt(r.outstanding) : '—'}</span>, exportVal: (r) => r.outstanding },
    { field: 'last', header: 'Last', cell: (r) => <span className="text-slate-500">{r.last || '—'}</span> },
  ];
  return (
    <Table cols={cols} data={rows} rowKey={(r) => r.ledger_name} initialSort={{ key: 'total', dir: 'desc' }}
      filename="by-ledger" title="Expenses by Ledger" companyName={companyName} period={period}
      expandRender={(r) => <LedgerEntries ledger={r.ledger_name} company={company} from={from} to={to} />} />
  );
}

/* Monthly Trend — Direct vs Indirect per month. */
function MonthlyTrend({ data, companyName, period }) {
  const rows = (data?.rows || []).map((r) => ({ ...r, __sort: { month: r.month, DIRECT: r.DIRECT, INDIRECT: r.INDIRECT, total: r.total } }));
  if (!rows.length) return <Empty msg="No expense data for this period." />;
  const max = rows.reduce((m, r) => Math.max(m, r.total), 0) || 1;
  const cols = [
    { field: 'month', header: 'Month', cell: (r) => <span className="font-semibold text-slate-800">{r.month}</span> },
    { field: 'DIRECT', header: 'Direct', align: 'right', cell: (r) => <span className="text-amber-700">{fmt(r.DIRECT)}</span>, exportVal: (r) => r.DIRECT },
    { field: 'INDIRECT', header: 'Indirect', align: 'right', cell: (r) => <span className="text-violet-700">{fmt(r.INDIRECT)}</span>, exportVal: (r) => r.INDIRECT },
    { field: 'total', header: 'Total', align: 'right', cell: (r) => fmt(r.total), exportVal: (r) => r.total },
    { field: 'split', header: 'Split', sortable: false, cell: (r) => (
      <div className="h-2.5 rounded-full bg-slate-100 overflow-hidden flex" style={{ width: `${(r.total / max) * 100}%`, minWidth: '8px' }}>
        <div className="h-full bg-amber-500" style={{ width: `${r.total ? (r.DIRECT / r.total) * 100 : 0}%` }} />
        <div className="h-full bg-violet-500" style={{ width: `${r.total ? (r.INDIRECT / r.total) * 100 : 0}%` }} />
      </div>
    ), exportVal: () => '' },
  ];
  return <Table cols={cols} data={rows} rowKey={(r) => r.month} filename="monthly-trend" title="Monthly Expense Trend" companyName={companyName} period={period} />;
}

/* ─────────────── Payables — This Week / Overdue Ageing / Upcoming ─────────────── */
const AGE_BANDS = [[0, 30, '0-30'], [31, 60, '31-60'], [61, 90, '61-90'], [91, Infinity, '90+']];
const bandOf = (days) => (AGE_BANDS.find(([lo, hi]) => days >= lo && days <= hi) || AGE_BANDS[0])[2];

function PayViewToggle({ value, onChange }) {
  return (
    <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5 h-[30px]">
      {[['bills', 'Bill-wise'], ['ledgers', 'Ledger-wise']].map(([k, lbl]) => (
        <button key={k} type="button" onClick={() => onChange(k)}
          className={`px-2.5 text-[12px] font-semibold rounded leading-none transition ${value === k ? 'bg-white text-primary-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
          {lbl}
        </button>
      ))}
    </div>
  );
}

function PayLedgerTable({ ledgers, variant, openKey, onToggle, onOpen, emptyText }) {
  const isUp = variant === 'upcoming';
  const isAged = variant === 'aged';
  const extraHead = isAged ? <><th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Worst Late</th><th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Band</th></>
    : isUp ? <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Due In</th>
    : <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Status</th>;
  const colSpan = 3 + (isAged ? 2 : 1) + 1;
  return (
    <table className="w-full">
      <thead className="bg-primary-50 sticky top-0"><tr>
        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Ledger</th>
        <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Entries</th>
        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Earliest Due</th>
        {extraHead}
        <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Outstanding</th>
      </tr></thead>
      <tbody>
        {ledgers.map((v, i) => {
          const key = v.ledger_name;
          const open = openKey === key;
          return (
            <Fragment key={i}>
              <tr onClick={() => onToggle(open ? null : key)}
                className={`cursor-pointer hover:bg-primary-50/70 ${open ? 'bg-primary-50' : 'odd:bg-white even:bg-primary-50/40'}`}>
                <td className="px-2 py-1.5 text-[11px] font-bold text-slate-800">
                  <ChevronDown size={12} className={`inline-block mr-1 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
                  {v.ledger_name}
                </td>
                <td className="px-2 py-1.5 text-[11px] text-right text-slate-600">{v.count}</td>
                <td className="px-2 py-1.5 text-[11px] text-slate-800">{v.earliestDue || '—'}</td>
                {isAged && <td className="px-2 py-1.5 text-[11px] text-right text-red-600">{v.worstLate}d</td>}
                {isAged && <td className="px-2 py-1.5 text-[11px]"><span className="text-[8px] font-bold px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-700">{bandOf(v.worstLate)}</span></td>}
                {isUp && <td className="px-2 py-1.5 text-[11px] text-right text-emerald-600">in {v.soonestDueIn}d</td>}
                {(variant === 'week' || variant === 'all') && <td className="px-2 py-1.5 text-[11px]"><span className={`text-[8px] font-bold px-1.5 py-0.5 rounded-full ${v.hasOverdue ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{v.hasOverdue ? 'OVERDUE' : 'DUE'}</span></td>}
                <td className="px-2 py-1.5 text-[11px] text-right font-bold text-red-600">{fmt(v.amt)}</td>
              </tr>
              {open && (
                <tr><td colSpan={colSpan} className="bg-slate-50 border-t border-slate-200 px-3 py-2">
                  <div className="bg-white rounded-md border border-slate-200 overflow-auto max-h-[50vh]">
                    <table className="w-full min-w-[520px]">
                      <thead className="bg-primary-50"><tr>
                        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Entry</th>
                        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Date</th>
                        <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Days</th>
                        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Category</th>
                        <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Outstanding</th>
                        <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Attachment</th>
                      </tr></thead>
                      <tbody>
                        {v.entries.map((e, ei) => (
                          <tr key={ei} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70 cursor-pointer" onClick={() => onOpen(e.id)}>
                            <td className="px-2 py-1.5 text-[11px] font-semibold text-primary-700 hover:underline">{e.entry_no}</td>
                            <td className="px-2 py-1.5 text-[11px] text-slate-800">{e.expense_date}</td>
                            <td className="px-2 py-1.5 text-[11px] text-right"><span className={e.age_days > 90 ? 'text-red-600 font-semibold' : 'text-slate-600'}>{e.age_days}d</span></td>
                            <td className="px-2 py-1.5 text-[11px] text-slate-600">{e.sub_category || '—'}</td>
                            <td className="px-2 py-1.5 text-[11px] text-right font-bold text-red-600">{fmt(e.outstanding)}</td>
                            <td className="px-2 py-1.5 text-[11px]"><AttachmentCell has={!!e.attachment} onView={() => onOpen(e.id)} /></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </td></tr>
              )}
            </Fragment>
          );
        })}
        {ledgers.length === 0 && <tr><td colSpan={colSpan} className="text-center py-8 text-slate-400 text-sm">{emptyText}</td></tr>}
      </tbody>
    </table>
  );
}

function PayablesView({ section, data, onOpen, companyName, period, payView, setPayView, payLedgerOpen, setPayLedgerOpen }) {
  const allRows = useMemo(() => {
    if (!data?.rows) return [];
    const today = new Date(); today.setHours(0, 0, 0, 0);
    return data.rows.map((r) => {
      const age = r.age_days ?? 0;
      const overdue = age > 0;
      return { ...r, overdue, dueIn: -age };
    });
  }, [data]);

  // This Week: overdue OR due within 7 days (age <= 7).
  const weekRows = useMemo(() => allRows.filter((r) => r.overdue || r.age_days <= 7), [allRows]);
  // Overdue Ageing: overdue only.
  const overdueRows = useMemo(() => allRows.filter((r) => r.overdue).sort((a, b) => b.age_days - a.age_days), [allRows]);
  // Upcoming: not yet overdue (age_days <= 0 means not overdue, but here age_days is days since expense, so if outstanding > 0 and age <= 30 we show).
  const upcomingRows = useMemo(() => allRows.filter((r) => !r.overdue).sort((a, b) => a.age_days - b.age_days), [allRows]);

  const rows = section === 'pay_all' ? allRows : section === 'pay_week' ? weekRows : section === 'pay_aged' ? overdueRows : upcomingRows;
  const totalAmt = rows.reduce((s, r) => s + (r.outstanding || 0), 0);
  const overdueAmt = weekRows.filter((r) => r.overdue).reduce((s, r) => s + (r.outstanding || 0), 0);
  const dueAmt = weekRows.filter((r) => !r.overdue).reduce((s, r) => s + (r.outstanding || 0), 0);
  const ledgersAffected = new Set(rows.map((r) => r.ledger_name)).size;

  // Ageing bands
  const bands = useMemo(() => AGE_BANDS.map(([lo, hi, label]) => {
    const br = overdueRows.filter((r) => r.age_days >= lo && r.age_days <= hi);
    return { label, total: br.reduce((s, r) => s + (r.outstanding || 0), 0), count: br.length };
  }), [overdueRows]);

  // Ledger-wise grouping
  const ledgerGroups = useMemo(() => {
    const m = new Map();
    for (const r of rows) {
      let g = m.get(r.ledger_name);
      if (!g) {
        g = { ledger_name: r.ledger_name, count: 0, amt: 0, worstLate: 0, soonestDueIn: Infinity, hasOverdue: false, earliestDue: null, entries: [] };
        m.set(r.ledger_name, g);
      }
      g.count += 1;
      g.amt += r.outstanding || 0;
      g.entries.push(r);
      if (r.overdue) g.hasOverdue = true;
      if (r.age_days > g.worstLate) g.worstLate = r.age_days;
      if (!r.overdue && r.age_days < g.soonestDueIn) g.soonestDueIn = r.age_days;
      if (r.expense_date && (!g.earliestDue || r.expense_date < g.earliestDue)) g.earliestDue = r.expense_date;
    }
    const out = [...m.values()];
    out.forEach((g) => g.entries.sort((a, b) => (b.outstanding || 0) - (a.outstanding || 0)));
    return out.sort((a, b) => b.amt - a.amt);
  }, [rows]);

  // Export columns
  const exportCols = [
    { field: 'ledger', header: 'Ledger' }, { field: 'entry_no', header: 'Entry' },
    { field: 'category', header: 'Category' }, { field: 'group', header: 'Group' },
    { field: 'date', header: 'Date' }, { field: 'age', header: 'Age' },
    { field: 'outstanding', header: 'Outstanding' },
  ];
  const exportData = rows.map((r) => ({
    ledger: r.ledger_name, entry_no: r.entry_no, category: r.sub_category || '',
    group: r.group_type, date: r.expense_date, age: `${r.age_days}d`,
    outstanding: fmt(r.outstanding),
  }));

  const sectionTitle = section === 'pay_all' ? 'All outstanding payables' : section === 'pay_week' ? 'Due or overdue this week' : section === 'pay_aged' ? 'Overdue bills' : 'Upcoming payables';
  const emptyText = section === 'pay_all' ? 'No outstanding payables.' : section === 'pay_week' ? 'No payables due this week.' : section === 'pay_aged' ? 'No overdue payables.' : 'No upcoming payables.';
  const variant = section === 'pay_all' ? 'all' : section === 'pay_week' ? 'week' : section === 'pay_aged' ? 'aged' : 'upcoming';

  if (!data) return <Empty msg="Loading payables…" />;

  return (
    <div>
      {/* KPI Cards */}
      {section === 'pay_all' && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
          <Card label="Total Outstanding" value={fmt(totalAmt)} sub={`${rows.length} entries`} color="text-rose-600" borderColor="border-rose-400" />
          <Card label="Overdue" value={fmt(overdueAmt)} sub={`${overdueRows.length} entries`} color="text-red-600" borderColor="border-red-400" />
          <Card label="Not Yet Due" value={fmt(dueAmt)} sub={`${upcomingRows.length} entries`} color="text-emerald-600" borderColor="border-emerald-400" />
          <Card label="Ledgers" value={String(ledgersAffected)} sub="affected" />
        </div>
      )}
      {section === 'pay_week' && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
          <Card label="Total Due This Week" value={fmt(totalAmt)} sub={`${rows.length} entries`} color="text-amber-600" borderColor="border-amber-400" />
          <Card label="Already Overdue" value={fmt(overdueAmt)} sub={`${weekRows.filter((r) => r.overdue).length} past due`} color="text-red-600" borderColor="border-red-400" />
          <Card label="Due This Week" value={fmt(dueAmt)} sub={`${weekRows.filter((r) => !r.overdue).length} entries`} color="text-emerald-600" borderColor="border-emerald-400" />
          <Card label="Ledgers" value={String(ledgersAffected)} sub="affected" />
        </div>
      )}
      {section === 'pay_aged' && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mb-4">
            <Card label="Total Overdue" value={fmt(totalAmt)} sub={`${rows.length} entries`} color="text-red-600" borderColor="border-red-400" />
            <Card label="Ageing Bands" value={String(bands.filter((b) => b.count > 0).length)} sub="active bands" />
            <Card label="Ledgers" value={String(ledgersAffected)} sub="with overdue" color="text-red-600" />
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
            {bands.map((b) => (
              <div key={b.label} className="bg-white rounded-lg border border-rose-200 p-2.5 text-center">
                <div className="text-[9px] font-bold uppercase tracking-wider text-rose-700">{b.label}</div>
                <div className="text-base font-extrabold text-red-600 tabular-nums mt-0.5">{fmtC(b.total)}</div>
                <div className="text-[10px] text-rose-400">{b.count} entr{b.count === 1 ? 'y' : 'ies'}</div>
              </div>
            ))}
          </div>
        </>
      )}
      {section === 'pay_upcoming' && (
        <div className="grid grid-cols-2 md:grid-cols-3 gap-2 mb-4">
          <Card label="Upcoming Total" value={fmt(totalAmt)} sub={`${rows.length} entries`} color="text-primary-600" borderColor="border-primary-400" />
          <Card label="Ledgers" value={String(ledgersAffected)} sub="with upcoming" />
        </div>
      )}

      {/* Table header bar */}
      <div className="flex items-center justify-between gap-3 mb-1.5">
        <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">{payView === 'ledgers' ? `Ledgers — ${sectionTitle}` : sectionTitle}</div>
        <div className="flex items-center gap-2">
          <PayViewToggle value={payView} onChange={setPayView} />
          <TableTools cols={exportCols} data={exportData} filename={`expense-${variant}`}
            title={`Expense Payables — ${SECTION_LABEL[section]}`} companyName={companyName} period={period}
            kpis={[{ label: 'Total', value: fmt(totalAmt), tone: 'rose' }, { label: 'Entries', value: String(rows.length) }, { label: 'Ledgers', value: String(ledgersAffected) }]}
            chartSpec={{ labelField: 'ledger', valueField: 'outstanding' }} />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[70vh]">
        {payView === 'ledgers' ? (
          <PayLedgerTable ledgers={ledgerGroups} variant={variant}
            openKey={payLedgerOpen} onToggle={setPayLedgerOpen} onOpen={onOpen}
            emptyText={emptyText} />
        ) : (
          <table className="w-full">
            <thead className="bg-primary-50 sticky top-0"><tr>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Ledger</th>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Entry</th>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Category</th>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Date</th>
              <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Days</th>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Status</th>
              <th className="px-2 py-1.5 text-right text-[9px] font-bold uppercase tracking-wider text-primary-800">Outstanding</th>
              <th className="px-2 py-1.5 text-left text-[9px] font-bold uppercase tracking-wider text-primary-800">Attachment</th>
            </tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70 cursor-pointer" onClick={() => onOpen(r.id)}>
                  <td className="px-2 py-1.5 text-[11px] font-bold text-slate-800">{r.ledger_name}</td>
                  <td className="px-2 py-1.5 text-[11px] font-semibold text-primary-700">{r.entry_no}</td>
                  <td className="px-2 py-1.5 text-[11px] text-slate-600">{r.sub_category || '—'}</td>
                  <td className="px-2 py-1.5 text-[11px] text-slate-600">{r.expense_date}</td>
                  <td className="px-2 py-1.5 text-[11px] text-right"><span className={r.overdue ? 'text-red-600 font-semibold' : 'text-emerald-600'}>{r.overdue ? `${r.age_days}d late` : `${r.age_days}d`}</span></td>
                  <td className="px-2 py-1.5 text-[11px]"><span className={`text-[8px] font-bold px-1.5 py-0.5 rounded-full ${r.overdue ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{r.overdue ? 'OVERDUE' : 'DUE'}</span></td>
                  <td className="px-2 py-1.5 text-[11px] text-right font-bold text-red-600">{fmt(r.outstanding)}</td>
                  <td className="px-2 py-1.5 text-[11px]"><AttachmentCell has={!!r.attachment} onView={() => onOpen(r.id)} /></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={8} className="text-center py-8 text-slate-400 text-sm">{emptyText}</td></tr>}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* Payments — all settlements. */
function Payments({ data, onOpen, companyName, period }) {
  const rows = (data?.rows || []).map((r) => ({ ...r, __sort: { payment_date: r.payment_date, entry_no: r.entry_no, ledger_name: r.ledger_name, mode: r.mode, amount: r.amount } }));
  if (!rows.length) return <Empty msg="No payments recorded for this period." />;
  const cols = [
    { field: 'payment_date', header: 'Date', cell: (r) => <span className="text-slate-600">{r.payment_date}</span> },
    { field: 'entry_no', header: 'Entry', cell: (r) => <span className="font-semibold text-slate-800">{r.entry_no}</span> },
    { field: 'ledger_name', header: 'Ledger', cell: (r) => <span className="text-slate-700">{r.ledger_name}</span> },
    { field: 'mode', header: 'Mode', cell: (r) => <span className="text-slate-500">{r.mode}</span> },
    { field: 'utr', header: 'UTR / Ref', cell: (r) => <span className="text-slate-500">{r.utr || '—'}</span> },
    { field: 'amount', header: 'Amount', align: 'right', cell: (r) => <span className="text-emerald-600">{fmt(r.amount)}</span>, exportVal: (r) => r.amount },
  ];
  return (
    <>
      <div className="grid grid-cols-2 gap-2 mb-4">
        <Card label="Settlements" value={String(rows.length)} />
        <Card label="Total Paid" value={fmt(data.total)} color="text-emerald-600" borderColor="border-emerald-400" />
      </div>
      <Table cols={cols} data={rows} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.expense_id)}
        initialSort={{ key: 'payment_date', dir: 'desc' }} filename="payments" title="Expense Payments" companyName={companyName} period={period}
        kpis={[{ label: 'Settlements', value: String(rows.length) }, { label: 'Total Paid', value: fmt(data.total), tone: 'emerald' }]} />
    </>
  );
}

/* Due & Overdue — unpaid expenses bucketed by derived due date (expense + term). */
function DueBadge({ bucket }) {
  const map = {
    OVERDUE: 'bg-rose-50 text-rose-700 border-rose-200',
    DUE: 'bg-amber-50 text-amber-700 border-amber-200',
    UPCOMING: 'bg-slate-50 text-slate-500 border-slate-200',
  };
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-bold ${map[bucket] || ''}`}>{bucket}</span>;
}
/* DueOverdue removed — replaced by PayablesView (This Week / Overdue Ageing / Upcoming) */

/* Budget vs Actual — planned FY (or month) ceiling per ledger vs actual spend. */
function BudgetVsActual({ data, company, fy, onSaved, companyName }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({});     // ledger_name -> amount string
  const [saving, setSaving] = useState(false);

  if (!data) return <Empty msg="No expense data for this period." />;
  const rows = (data.rows || []).map((r) => ({ ...r, __sort: { ledger_name: r.ledger_name, budget: r.budget, actual: r.actual, variance: r.variance, pct_used: r.pct_used ?? -1 } }));

  const startEdit = () => {
    const d = {};
    rows.forEach((r) => { d[r.ledger_name] = r.has_budget ? String(r.budget) : ''; });
    setDraft(d); setEditing(true);
  };
  const saveAll = async () => {
    setSaving(true);
    try {
      const changed = rows.filter((r) => {
        const v = (draft[r.ledger_name] ?? '').trim();
        return v !== '' && Number(v) !== r.budget;
      });
      for (const r of changed) {
        await apiClient.post('/api/purchase/expense-entries/budgets/', {
          company, ledger_name: r.ledger_name, group_type: r.group_type,
          fy_start_year: fy.startYear, fy_amount: Number(draft[r.ledger_name]),
        });
      }
      toast.success(changed.length ? `Saved ${changed.length} budget${changed.length > 1 ? 's' : ''}` : 'No changes');
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(getApiErrorMessage(e) || 'Could not save budgets');
    } finally { setSaving(false); }
  };

  const cols = [
    { field: 'ledger_name', header: 'Ledger', cell: (r) => <span className="font-semibold text-slate-800">{r.ledger_name}</span> },
    { field: 'group_type', header: 'Group', cell: (r) => r.group_type ? <GroupPill g={r.group_type} /> : <span className="text-slate-300">—</span>, exportVal: (r) => r.group_type },
    { field: 'budget', header: 'Budget', align: 'right', sortable: !editing, cell: (r) => editing
      ? <input type="number" min="0" step="1000" value={draft[r.ledger_name] ?? ''} onClick={(e) => e.stopPropagation()}
          onChange={(e) => setDraft((d) => ({ ...d, [r.ledger_name]: e.target.value }))}
          placeholder="0" className="w-28 px-2 py-1 text-right rounded border border-slate-200 text-[12px] focus:outline-none focus:ring-2 focus:ring-primary-500" />
      : (r.has_budget ? <span className="tabular-nums">{fmt(r.budget)}</span> : <span className="text-slate-300">not set</span>), exportVal: (r) => r.budget },
    { field: 'actual', header: 'Actual', align: 'right', cell: (r) => <span className="tabular-nums font-semibold text-slate-800">{fmt(r.actual)}</span>, exportVal: (r) => r.actual },
    { field: 'pct_used', header: 'Used', align: 'right', cell: (r) => {
      if (r.pct_used == null) return <span className="text-slate-300">—</span>;
      const pct = Math.min(r.pct_used, 100);
      return (
        <div className="flex items-center gap-2 justify-end">
          <div className="h-1.5 w-16 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full rounded-full ${r.over ? 'bg-rose-500' : r.pct_used > 80 ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} /></div>
          <span className={`text-[11px] font-semibold tabular-nums ${r.over ? 'text-rose-600' : 'text-slate-500'}`}>{r.pct_used}%</span>
        </div>
      );
    }, exportVal: (r) => r.pct_used },
    { field: 'variance', header: 'Variance', align: 'right', cell: (r) => r.has_budget
      ? <span className={`tabular-nums font-semibold ${r.variance < 0 ? 'text-rose-600' : 'text-emerald-600'}`}>{r.variance < 0 ? `(${fmt(-r.variance)})` : fmt(r.variance)}</span>
      : <span className="text-slate-300">—</span>, exportVal: (r) => r.variance },
  ];
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-4">
        <Card label="Total Budget" value={fmt(data.total_budget)} color="text-primary-600" borderColor="border-primary-400" />
        <Card label="Total Actual" value={fmt(data.total_actual)} />
        <Card label="Variance" value={fmt(data.total_variance)} color={data.total_variance < 0 ? 'text-rose-600' : 'text-emerald-600'} borderColor={data.total_variance < 0 ? 'border-rose-400' : 'border-emerald-400'} />
      </div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-[11px] text-slate-400">{periodLabel} budget per ledger vs actual spend. Over-budget rows flagged red.</p>
        {editing ? (
          <div className="flex items-center gap-2">
            <button onClick={() => setEditing(false)} className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-500 text-[12px] font-semibold hover:bg-slate-50">Cancel</button>
            <button onClick={saveAll} disabled={saving} className="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12px] font-semibold hover:bg-primary-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save budgets'}</button>
          </div>
        ) : (
          <button onClick={startEdit} className="px-3 py-1.5 rounded-lg bg-primary-50 text-primary-700 text-[12px] font-semibold hover:bg-primary-100">Set budgets</button>
        )}
      </div>
      {!rows.length ? <Empty msg="No ledgers yet — add expenses first." /> : (
        <Table cols={cols} data={rows} rowKey={(r) => r.ledger_name} initialSort={{ key: 'actual', dir: 'desc' }}
          filename={editing ? undefined : 'budget-vs-actual'} title="Budget vs Actual" companyName={companyName} period={periodLabel} />
      )}
    </>
  );
}
