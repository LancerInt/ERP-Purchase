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
  FileSpreadsheet, FileText, ArrowUp, ArrowDown, Image as ImageIcon,
} from 'lucide-react';
import apiClient from '../../../utils/api.js';
import TopNav from '../../../components/layout/TopNav.jsx';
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

// Grouped sub-nav (dropdowns), mirroring the Purchase Workspace's four groups:
// Analytics · Payables · Ledgers (the expense analogue of Vendors) · Accounts.
const NAV_GROUPS = [
  { title: 'Expense Analytics', items: [
    { id: 'by_cat', label: 'By Category' },
    { id: 'monthly', label: 'Monthly Trend' },
    { id: 'budget', label: 'Budget vs Actual' },
  ] },
  { title: 'Payables', items: [
    { id: 'payables', label: 'Outstanding' },
    { id: 'due', label: 'Due & Overdue' },
    { id: 'payments', label: 'Payments' },
  ] },
  { title: 'Ledgers', items: [
    { id: 'by_ledger', label: 'By Ledger' },
    { id: 'top_spend', label: 'Top Spend' },
  ] },
  { title: 'Accounts', items: [
    { id: 'register', label: 'Register' },
    { id: 'entries', label: 'All Entries' },
  ] },
];
const SECTION_LABEL = Object.fromEntries(NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, i.label])));
const SECTION_GROUP = Object.fromEntries(NAV_GROUPS.flatMap((g) => g.items.map((i) => [i.id, g.title])));

const GROUP_LABEL = { DIRECT: 'Direct Expenses', INDIRECT: 'Indirect Expenses' };
const REASONS = [
  { v: 'BANK', t: 'Bank' }, { v: 'CASH', t: 'Cash' }, { v: 'UPI', t: 'UPI' }, { v: 'CREDIT', t: 'Credit (payable)' },
];

export default function ExpenseWorkspace() {
  const navigate = useNavigate();
  const { company, companies, setCompany } = useGlobalCompany();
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
    const p = new URLSearchParams({ from: fy.from, to: fy.to });
    if (company) p.set('company', company);
    Promise.all([
      apiClient.get(`/api/purchase/expense-entries/summary/?${p.toString()}`).then((r) => r.data).catch(() => null),
      apiClient.get(`/api/purchase/expense-entries/?${p.toString()}&page_size=200`).then((r) => r.data).catch(() => null),
    ]).then(([erp, reg]) => {
      setErpGroups(erp?.groups || []);
      setEntries(reg?.results || []);
      setLoading(false);
    });
  }, [company, fy.from, fy.to]);
  useEffect(load, [load]);

  // Per-section insight data (payables / by-ledger / monthly / top-spend /
  // payments / due / budget-vs-actual).
  const SECTION_EP = {
    top_spend: 'top-spend', by_ledger: 'by-ledger', monthly: 'monthly',
    payables: 'payables', payments: 'payments-list', due: 'due',
    budget: 'budget-vs-actual',
  };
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
    if (section === 'budget') p.set('fy_start_year', String(fy.startYear));
    else { p.set('from', fy.from); p.set('to', fy.to); }
    apiClient.get(`/api/purchase/expense-entries/${ep}/?${p.toString()}`)
      .then((r) => setSecData(r.data)).catch(() => setSecData(null))
      .finally(() => setSecLoading(false));
  }, [section, company, fy.from, fy.to, fy.startYear, secReload]);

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
    <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col text-[13px]">
      {/* Module bar — same top nav as a normal page (launcher, module pages,
          theme + layout switch, logout). Matches the Purchase workspace. */}
      <TopNav />
      {/* Top bar — relative z-50 so its company/profile dropdowns (z-[61]) paint
          above the nav row below (relative z-40) instead of being clipped. */}
      <div className="relative z-50 flex items-center gap-2.5 px-4 py-2 bg-white border-b-2 border-slate-200 shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition" aria-label="Back">
          <ChevronLeft size={18} />
        </button>
        {/* min-w-0 (not shrink-0): on a phone the company name truncates so
            the New button and the close ✕ stay on screen. */}
        <div className="relative min-w-0 shrink">
          <button onClick={() => setCompanyMenu((o) => !o)}
            className="flex items-center gap-2.5 rounded-lg px-1.5 py-1 hover:bg-primary-50/70 transition max-w-full">
            <div className="w-9 h-9 shrink-0 rounded-lg bg-gradient-to-br from-primary-500 to-primary-700 text-white grid place-items-center font-extrabold text-[13px]">{initials}</div>
            <div className="min-w-0 text-left">
              <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1"><span className="truncate">{coName}</span>
                <ChevronDown size={13} className={`shrink-0 text-slate-400 transition-transform ${companyMenu ? 'rotate-180' : ''}`} /></div>
              <div className="hidden sm:block text-[10px] text-slate-400 truncate">{fy.label} · Expense workspace</div>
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
        <div className="flex-1" />
        <button onClick={() => setDrawer(true)}
          className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12.5px] font-semibold hover:bg-primary-700 transition shrink-0">
          <Plus size={15} /> <span className="hidden sm:inline">New Expense</span><span className="sm:hidden">New</span>
        </button>
        <button onClick={toggleNav} title={navOpen ? 'Collapse menu' : 'Expand menu'}
          className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition ml-1">
          <ChevronDown size={18} className={`transition-transform ${navOpen ? '' : '-rotate-90'}`} />
        </button>
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-slate-600 transition" aria-label="Close"><X size={16} /></button>
      </div>

      {/* Collapsed indicator — when the sub-nav is hidden, show the active
          section + a quick expand, so context isn't lost. */}
      {!navOpen && (
        <button onClick={toggleNav}
          className="flex items-center gap-2 px-4 py-1 bg-primary-50/60 border-b border-primary-100 text-[11px] font-semibold text-primary-700 hover:bg-primary-50 transition shrink-0">
          <ChevronDown size={13} className="-rotate-90" />
          <span className="uppercase tracking-wide">{SECTION_GROUP[section]}</span>
          <span className="text-slate-400">·</span>
          <span className="text-slate-600">{SECTION_LABEL[section]}</span>
          <span className="ml-auto text-[10px] text-slate-400 font-medium">Show menu</span>
        </button>
      )}

      {/* Sub-nav — grouped dropdowns, like the Purchase Workspace. */}
      {navOpen && (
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

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1120px] mx-auto w-full px-4 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : section === 'by_cat' ? (
            <ByCategory merged={merged} view={view} setView={setView} q={q} setQ={setQ}
              openGroups={openGroups} setOpenGroups={setOpenGroups} groupsToShow={groupsToShow} totals={totals} />
          ) : section === 'entries' ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
              <p className="text-slate-600 mb-3">The full bill-style list, filters and settlement live on the Expense Entries page.</p>
              <button onClick={() => navigate('/expenses/entries')} className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary-600 text-white text-[13px] font-semibold hover:bg-primary-700">Open Expense Entries</button>
            </div>
          ) : section === 'register' ? (
            <Register entries={entries} onChanged={load} onOpen={(id) => setQuickId(id)} companyName={coName} period={fy.label} />
          ) : secLoading ? (
            <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : section === 'top_spend' ? (
            <TopSpend data={secData} onLedger={(l) => navigate(`/expenses/entries?ledger=${encodeURIComponent(l)}`)} companyName={coName} period={fy.label} />
          ) : section === 'by_ledger' ? (
            <ByLedger data={secData} company={company} from={fy.from} to={fy.to} companyName={coName} period={fy.label} />
          ) : section === 'monthly' ? (
            <MonthlyTrend data={secData} companyName={coName} period={fy.label} />
          ) : section === 'payables' ? (
            <Payables data={secData} onOpen={(id) => setQuickId(id)} companyName={coName} period={fy.label} />
          ) : section === 'payments' ? (
            <Payments data={secData} onOpen={(id) => setQuickId(id)} companyName={coName} period={fy.label} />
          ) : section === 'due' ? (
            <DueOverdue data={secData} onOpen={(id) => setQuickId(id)} companyName={coName} period={fy.label} />
          ) : section === 'budget' ? (
            <BudgetVsActual data={secData} company={company} fy={fy}
              onSaved={() => setSecReload((n) => n + 1)} companyName={coName} />
          ) : null}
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
function ByCategory({ merged, view, setView, q, setQ, openGroups, setOpenGroups, groupsToShow, totals }) {
  const tile = (k, v, cls) => kpiTile(k, v, cls);
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        {tile('Direct', fmt(totals.direct), 'border-l-[3px] border-l-amber-500')}
        {tile('Indirect', fmt(totals.indirect), 'border-l-[3px] border-l-violet-500')}
        {tile('Total expense', fmt(totals.total), 'border-l-[3px] border-l-primary-500')}
        {tile('Groups', '2', '')}
      </div>

      <div className="flex flex-wrap items-center gap-3 mb-3">
        <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden bg-white">
          {['all', 'DIRECT', 'INDIRECT'].map((v) => (
            <button key={v} onClick={() => setView(v)}
              className={`px-3.5 py-1.5 text-[12.5px] font-semibold ${view === v ? 'bg-primary-600 text-white' : 'text-slate-500 hover:bg-slate-50'}`}>
              {v === 'all' ? 'All' : v === 'DIRECT' ? 'Direct' : 'Indirect'}
            </button>
          ))}
        </div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter ledgers…"
          className="px-3 py-1.5 rounded-lg border border-slate-200 text-[13px] w-52 max-w-[48vw]" />
      </div>

      <div className="bg-white border border-slate-300 rounded-lg shadow-sm overflow-hidden">
        <div className="px-3 py-2.5 border-b-2 border-slate-300 bg-slate-100 flex items-center justify-between">
          <h3 className="font-bold uppercase tracking-wider text-slate-700 text-[10px]">Expenses by Category</h3>
        </div>
        {groupsToShow.map((g) => {
          const data = merged[g] || { subs: {} };
          const subsArr = Object.values(data.subs)
            .filter((s) => s.sub.toLowerCase().includes(q.toLowerCase()));
          if (!subsArr.length) return null;
          const isD = g === 'DIRECT';
          const maxV = subsArr.reduce((m, r) => Math.max(m, r.value || 0), 0) || 1;
          const tot = subsArr.reduce((s, r) => s + (r.value || 0), 0);
          const open = openGroups[g];
          return (
            <div key={g} className="border-t border-slate-100 first:border-t-0">
              <div role="button" tabIndex={0}
                onClick={() => setOpenGroups((o) => ({ ...o, [g]: !o[g] }))}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpenGroups((o) => ({ ...o, [g]: !o[g] })); } }}
                className="px-4 py-3.5 hover:bg-slate-50 cursor-pointer flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <ChevronRight size={14} className={`text-slate-400 transition-transform ${open ? 'rotate-90' : ''}`} />
                  <span className={`w-2.5 h-2.5 rounded-full ${isD ? 'bg-amber-500' : 'bg-violet-500'}`} />
                  <span className={`font-bold ${isD ? 'text-amber-700' : 'text-violet-700'}`}>{GROUP_LABEL[g]}</span>
                  <span className="text-[11px] text-slate-400">{subsArr.length} categories</span>
                </div>
                <span className="tabular-nums font-bold text-slate-800">{fmt(tot)}</span>
              </div>
              {open && (
                <div className="bg-slate-50/40">
                  {subsArr.map((r) => {
                    const pct = ((r.value || 0) / maxV) * 100;
                    return (
                      <div key={r.sub} className="px-4 pl-11 py-2.5 border-t border-slate-100/70">
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <span className="text-[13px] text-slate-700 truncate">{r.sub}
                            {r.count ? <span className="text-[11px] text-slate-400"> · {r.count} entries</span> : null}</span>
                          <span className="tabular-nums font-medium text-slate-800 shrink-0">{fmt(r.value)}</span>
                        </div>
                        <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div className={`h-full rounded-full ${isD ? 'bg-amber-500' : 'bg-violet-500'}`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
        <p className="text-[11px] text-slate-400 px-4 py-3 border-t border-slate-100">
          Direct &amp; Indirect expense groups, split by ledger / sub-category, from expense entries recorded in the ERP.
        </p>
      </div>
    </>
  );
}

/* ─────────────── Register (ERP entries) ─────────────── */
function Register({ entries, onChanged, onOpen, companyName, period }) {
  const act = (id, path, label) => {
    apiClient.post(`/api/purchase/expense-entries/${id}/${path}/`)
      .then(() => { toast.success(label); onChanged(); })
      .catch((e) => toast.error(getApiErrorMessage(e)));
  };
  const rows = (entries || []).map((e) => ({ ...e, __sort: { entry_no: e.entry_no, expense_date: e.expense_date, ledger_name: e.ledger_name, group_type: e.group_type, amount: Number(e.amount), status: e.status } }));
  if (!rows.length) return <Empty msg="No expense entries yet. Click New Expense to add one." />;
  const cols = [
    { field: 'entry_no', header: 'Entry', cell: (e) => <span className="font-semibold text-slate-800">{e.entry_no}</span> },
    { field: 'expense_date', header: 'Date', cell: (e) => <span className="text-slate-600">{e.expense_date}</span> },
    { field: 'ledger_name', header: 'Ledger', cell: (e) => <span className="text-slate-700">{e.ledger_name}</span> },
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
// Export toolbar — Excel (shared util) + PDF (styled print window). Same place
// and look as the Purchase Workspace's TableExport.
function TableTools({ cols, data, filename, title, companyName, period }) {
  if (!data || !data.length) return null;
  const xlCols = cols.map((c) => ({ field: c.field, header: c.header }));
  const rows = data.map((r) => {
    const o = {};
    cols.forEach((c) => { o[c.field] = c.exportVal ? c.exportVal(r) : r[c.field]; });
    return o;
  });
  const btn = 'text-[11px] font-semibold rounded-md px-2.5 py-1 border inline-flex items-center gap-1 transition';
  const toPdf = () => {
    const w = window.open('', '_blank');
    if (!w) { toast.error('Allow pop-ups to export PDF.'); return; }
    const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
    const ths = cols.map((c) => `<th style="text-align:${c.align === 'right' ? 'right' : 'left'}">${esc(c.header)}</th>`).join('');
    const trs = rows.map((r) => '<tr>' + cols.map((c) => `<td style="text-align:${c.align === 'right' ? 'right' : 'left'}">${esc(r[c.field])}</td>`).join('') + '</tr>').join('');
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>body{font-family:Inter,Arial,sans-serif;color:#1a2420;margin:28px}
      h1{font-size:18px;margin:0 0 2px}.meta{color:#64736d;font-size:12px;margin-bottom:16px}
      table{width:100%;border-collapse:collapse;font-size:11px}
      th{background:#eef2f1;text-transform:uppercase;font-size:9px;letter-spacing:.5px;color:#334155;padding:7px 8px;border-bottom:2px solid #cbd5e1}
      td{padding:6px 8px;border-bottom:1px solid #e9eef0}
      tbody tr:nth-child(even){background:#f7faf9}</style></head>
      <body><h1>${esc(title)}</h1><div class="meta">${esc(companyName || '')} · ${esc(period || '')}</div>
      <table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table>
      <script>window.onload=function(){window.print();}<\/script></body></html>`);
    w.document.close();
  };
  return (
    <div className="flex items-center gap-2">
      <button type="button" title="Download Excel"
        onClick={() => exportToExcel(rows, xlCols, filename, 'Sheet1', null, [title, `${companyName || ''} · ${period || ''}`])}
        className={`${btn} border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50`}><FileSpreadsheet size={12} /> Excel</button>
      <button type="button" title="Export PDF" onClick={toPdf}
        className={`${btn} border-slate-300 text-slate-600 bg-white hover:border-primary-400 hover:text-primary-700`}><FileText size={12} /> PDF</button>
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
function Table({ cols, data, filename, title, companyName, period, rowKey, onRowClick, expandRender, initialSort }) {
  const { sorted, sort, onSort } = useSort(data || [], initialSort);
  const [open, setOpen] = useState({});
  const hasExpand = !!expandRender;
  return (
    <div className="bg-white border border-slate-300 rounded-lg shadow-sm overflow-hidden">
      {filename && (
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-slate-200 bg-slate-50/70">
          <span className="text-[11px] font-semibold text-slate-500">{(data || []).length} rows</span>
          <TableTools cols={cols} data={sorted} filename={filename} title={title} companyName={companyName} period={period} />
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
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {kpiTile('Total spend', fmt(data.grand_total), 'border-l-[3px] border-l-primary-500')}
        {kpiTile('Top ledger', rows[0] ? rows[0].ledger_name : '—')}
        {kpiTile('Top share', rows[0] ? `${rows[0].share}%` : '—')}
      </div>
      <Table cols={cols} data={rows} rowKey={(r) => r.ledger_name} onRowClick={(r) => onLedger(r.ledger_name)}
        initialSort={{ key: 'total', dir: 'desc' }} filename="top-spend" title="Top Spend" companyName={companyName} period={period} />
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

/* Payables — outstanding + ageing. */
function Payables({ data, onOpen, companyName, period }) {
  const ageing = data?.ageing || {};
  const rows2 = (data?.rows || []).map((r) => ({ ...r, __sort: { entry_no: r.entry_no, ledger_name: r.ledger_name, expense_date: r.expense_date, outstanding: r.outstanding, age_days: r.age_days } }));
  if (!rows2.length) return <Empty msg="Nothing outstanding — all expenses are settled." />;
  const payCols = [
    { field: 'entry_no', header: 'Entry', cell: (r) => <span className="font-semibold text-slate-800">{r.entry_no}</span> },
    { field: 'ledger_name', header: 'Ledger', cell: (r) => <span className="text-slate-700">{r.ledger_name}</span> },
    { field: 'group_type', header: 'Group', cell: (r) => <GroupPill g={r.group_type} />, exportVal: (r) => r.group_type },
    { field: 'expense_date', header: 'Date', cell: (r) => <span className="text-slate-500">{r.expense_date}</span> },
    { field: 'outstanding', header: 'Outstanding', align: 'right', cell: (r) => <span className="text-rose-600">{fmt(r.outstanding)}</span>, exportVal: (r) => r.outstanding },
    { field: 'age_days', header: 'Age', cell: (r) => <span className={`text-[11px] font-semibold ${r.bucket === '90+' ? 'text-amber-600' : 'text-slate-500'}`}>{r.age_days}d</span>, exportVal: (r) => r.age_days },
    { field: 'attachment', header: 'Attachment', sortable: false, exportVal: (r) => (r.attachment ? 'yes' : ''), cell: (r) => <AttachmentCell has={!!r.attachment} onView={() => onOpen(r.id)} /> },
  ];
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 mb-4">
        {kpiTile('Outstanding', fmt(data.total_outstanding), 'border-l-[3px] border-l-rose-500')}
        {kpiTile('0–30 days', fmt(ageing['0-30']))}
        {kpiTile('31–60', fmt(ageing['31-60']))}
        {kpiTile('61–90', fmt(ageing['61-90']))}
        {kpiTile('90+', fmt(ageing['90+']), 'border-l-[3px] border-l-amber-500')}
      </div>
      <Table cols={payCols} data={rows2} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.id)}
        initialSort={{ key: 'outstanding', dir: 'desc' }} filename="payables" title="Expense Payables" companyName={companyName} period={period} />
    </>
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
      <div className="grid grid-cols-2 gap-3 mb-4">
        {kpiTile('Settlements', String(rows.length))}
        {kpiTile('Total paid', fmt(data.total), 'border-l-[3px] border-l-emerald-500')}
      </div>
      <Table cols={cols} data={rows} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.expense_id)}
        initialSort={{ key: 'payment_date', dir: 'desc' }} filename="payments" title="Expense Payments" companyName={companyName} period={period} />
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
function DueOverdue({ data, onOpen, companyName, period }) {
  if (!data) return <Empty msg="Nothing due — all expenses are settled." />;
  const rows = (data.rows || []).map((r) => ({ ...r, __sort: { entry_no: r.entry_no, ledger_name: r.ledger_name, due_date: r.due_date, outstanding: r.outstanding, days: r.days } }));
  const cols = [
    { field: 'ledger_name', header: 'Ledger', cell: (r) => <span className="font-semibold text-slate-800">{r.ledger_name}</span> },
    { field: 'entry_no', header: 'Entry', cell: (r) => <span className="text-slate-600">{r.entry_no}</span> },
    { field: 'group_type', header: 'Group', cell: (r) => <GroupPill g={r.group_type} />, exportVal: (r) => r.group_type },
    { field: 'due_date', header: 'Due Date', cell: (r) => <span className="text-slate-600">{r.due_date}</span> },
    { field: 'days', header: 'Days', align: 'right', cell: (r) => (
      <span className={`text-[11px] font-semibold ${r.days < 0 ? 'text-rose-600' : r.bucket === 'DUE' ? 'text-amber-600' : 'text-slate-500'}`}>
        {r.days < 0 ? `${-r.days}d late` : r.days === 0 ? 'today' : `in ${r.days}d`}
      </span>
    ), exportVal: (r) => r.days },
    { field: 'bucket', header: 'Status', sortable: false, cell: (r) => <DueBadge bucket={r.bucket} />, exportVal: (r) => r.bucket },
    { field: 'outstanding', header: 'Outstanding', align: 'right', cell: (r) => <span className="text-rose-600">{fmt(r.outstanding)}</span>, exportVal: (r) => r.outstanding },
    { field: 'attachment', header: 'Attachment', sortable: false, exportVal: (r) => (r.attachment ? 'yes' : ''), cell: (r) => <AttachmentCell has={!!r.attachment} onView={() => onOpen(r.id)} /> },
  ];
  if (!rows.length) return <Empty msg="Nothing due or overdue — all expenses are settled." />;
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        {kpiTile('Total Due (incl. overdue)', fmt(data.total_due_week), 'border-l-[3px] border-l-amber-500')}
        {kpiTile('Already Overdue', fmt(data.overdue_total), 'border-l-[3px] border-l-rose-500')}
        {kpiTile('Due This Week', fmt(data.week_total), 'border-l-[3px] border-l-primary-500')}
        {kpiTile('Ledgers Affected', String(data.vendors_affected))}
      </div>
      <p className="text-[11px] text-slate-400 mb-2">Due date = expense date + {data.term} days (payment term).</p>
      <Table cols={cols} data={rows} rowKey={(r) => r.id} onRowClick={(r) => onOpen(r.id)}
        filename="due-overdue" title="Expenses Due or Overdue" companyName={companyName} period={period} />
    </>
  );
}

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
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-4">
        {kpiTile('Total budget', fmt(data.total_budget), 'border-l-[3px] border-l-primary-500')}
        {kpiTile('Total actual', fmt(data.total_actual), 'border-l-[3px] border-l-slate-400')}
        {kpiTile('Variance', fmt(data.total_variance), `border-l-[3px] ${data.total_variance < 0 ? 'border-l-rose-500' : 'border-l-emerald-500'}`)}
      </div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-[11px] text-slate-400">{fy.label} budget per ledger vs actual spend. Over-budget rows flagged red.</p>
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
          filename={editing ? undefined : 'budget-vs-actual'} title="Budget vs Actual" companyName={companyName} period={fy.label} />
      )}
    </>
  );
}
