/**
 * Expense Workspace — full-screen portal (mirrors the Purchase / Freight
 * workspace). Shows the Direct / Indirect expense tree (Tally headline from
 * /api/purchase/by-category/ + the ERP's own staff entries from
 * /api/purchase/expense-entries/summary/), a register of ERP entries, and a
 * New Expense drawer that posts to /api/purchase/expense-entries/.
 */
import { useEffect, useMemo, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft, ChevronRight, ChevronDown, X, Plus, Trash2, Loader2, Receipt, Building2, Check,
} from 'lucide-react';
import apiClient from '../../../utils/api.js';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import toast from 'react-hot-toast';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';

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
  return { from: `${y}-04-01`, to: `${y + 1}-03-31`, label: `FY ${y}-${String((y + 1) % 100).padStart(2, '0')}` };
};

const SECTIONS = [
  { id: 'by_cat', label: 'By Category' },
  { id: 'register', label: 'Register' },
];

const GROUP_LABEL = { DIRECT: 'Direct Expenses', INDIRECT: 'Indirect Expenses' };
const REASONS = [
  { v: 'BANK', t: 'Bank' }, { v: 'CASH', t: 'Cash' }, { v: 'UPI', t: 'UPI' }, { v: 'CREDIT', t: 'Credit (payable)' },
];

export default function ExpenseWorkspace() {
  const navigate = useNavigate();
  const { company, companies, setCompany } = useGlobalCompany();
  const fy = useMemo(fyWindow, []);
  const [section, setSection] = useState('by_cat');
  const [view, setView] = useState('all');           // all | DIRECT | INDIRECT
  const [q, setQ] = useState('');
  const [openGroups, setOpenGroups] = useState({ DIRECT: true, INDIRECT: true });
  const [companyMenu, setCompanyMenu] = useState(false);

  const [loading, setLoading] = useState(true);
  const [tallyGroups, setTallyGroups] = useState([]);   // from by-category .expenses.groups
  const [erpGroups, setErpGroups] = useState([]);       // from expense-entries/summary
  const [entries, setEntries] = useState([]);           // register rows
  const [drawer, setDrawer] = useState(false);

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
      apiClient.get(`/api/purchase/by-category/?${p.toString()}`).then((r) => r.data).catch(() => null),
      apiClient.get(`/api/purchase/expense-entries/summary/?${p.toString()}`).then((r) => r.data).catch(() => null),
      apiClient.get(`/api/purchase/expense-entries/?${p.toString()}&page_size=200`).then((r) => r.data).catch(() => null),
    ]).then(([bc, erp, reg]) => {
      setTallyGroups(bc?.expenses?.groups || []);
      setErpGroups(erp?.groups || []);
      setEntries(reg?.results || []);
      setLoading(false);
    });
  }, [company, fy.from, fy.to]);
  useEffect(load, [load]);

  // Merge Tally tree + ERP-entry tree into one {DIRECT,INDIRECT} structure.
  const merged = useMemo(() => {
    const out = {};
    ['DIRECT', 'INDIRECT'].forEach((g) => { out[g] = { subs: {}, tally: 0, erp: 0 }; });
    tallyGroups.forEach((grp) => {
      const g = grp.key;
      if (!out[g]) return;
      (grp.subcategories || []).forEach((s) => {
        const key = s.sub || '(Other)';
        out[g].subs[key] = out[g].subs[key] || { sub: key, tally: 0, erp: 0, erpCount: 0 };
        const tv = s.tally != null ? Number(s.tally) : null;
        if (tv != null) { out[g].subs[key].tally += tv; out[g].tally += tv; }
        // ERP bills classified on VendorBills (the by-category ERP column)
        out[g].subs[key].erp += Number(s.value) || 0;
        out[g].subs[key].erpCount += s.count || 0;
      });
    });
    erpGroups.forEach((grp) => {
      const g = grp.key;
      if (!out[g]) return;
      (grp.subcategories || []).forEach((s) => {
        const key = s.sub || '(Other)';
        out[g].subs[key] = out[g].subs[key] || { sub: key, tally: 0, erp: 0, erpCount: 0 };
        out[g].subs[key].erp += Number(s.value) || 0;
        out[g].subs[key].erpCount += s.count || 0;
        out[g].erp += Number(s.value) || 0;
      });
    });
    return out;
  }, [tallyGroups, erpGroups]);

  const totals = useMemo(() => {
    const d = merged.DIRECT || { tally: 0, erp: 0 };
    const i = merged.INDIRECT || { tally: 0, erp: 0 };
    const dv = d.tally || d.erp, iv = i.tally || i.erp;
    return { direct: dv, indirect: iv, total: dv + iv };
  }, [merged]);

  const goBack = useCallback(() => {
    if (window.history.state && window.history.state.idx > 0) navigate(-1);
    else navigate('/expenses/analytics');
  }, [navigate]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !drawer) goBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack, drawer]);

  const groupsToShow = view === 'all' ? ['DIRECT', 'INDIRECT'] : [view];

  const shell = (
    <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col text-[13px]">
      {/* Top bar */}
      <div className="flex items-center gap-2.5 px-4 py-2 bg-white border-b-2 border-slate-200 shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition" aria-label="Back">
          <ChevronLeft size={18} />
        </button>
        <div className="relative shrink-0">
          <button onClick={() => setCompanyMenu((o) => !o)}
            className="flex items-center gap-2.5 rounded-lg px-1.5 py-1 hover:bg-primary-50/70 transition">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-primary-500 to-primary-700 text-white grid place-items-center font-extrabold text-[13px]">{initials}</div>
            <div className="min-w-0 text-left">
              <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1">{coName}
                <ChevronDown size={13} className={`text-slate-400 transition-transform ${companyMenu ? 'rotate-180' : ''}`} /></div>
              <div className="text-[10px] text-slate-400 truncate">{fy.label} · Expense workspace</div>
            </div>
          </button>
          {companyMenu && (
            <>
              <div className="fixed inset-0 z-[5]" onClick={() => setCompanyMenu(false)} />
              <div className="absolute left-0 top-full mt-1.5 z-10 w-64 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5">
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
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12.5px] font-semibold hover:bg-primary-700 transition shrink-0">
          <Plus size={15} /> New Expense
        </button>
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-slate-600 transition ml-1" aria-label="Close"><X size={16} /></button>
      </div>

      {/* Sub-nav */}
      <nav className="flex gap-1 px-3 py-1.5 bg-white border-b border-slate-200 shrink-0 overflow-x-auto no-scrollbar">
        {SECTIONS.map((s) => (
          <button key={s.id} onClick={() => setSection(s.id)}
            className={`px-3 py-1.5 rounded-lg text-[12.5px] font-semibold whitespace-nowrap transition ${section === s.id ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50'}`}>
            {s.label}
          </button>
        ))}
      </nav>

      {/* Body */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-[1120px] mx-auto w-full px-4 py-4">
          {loading ? (
            <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : section === 'by_cat' ? (
            <ByCategory merged={merged} view={view} setView={setView} q={q} setQ={setQ}
              openGroups={openGroups} setOpenGroups={setOpenGroups} groupsToShow={groupsToShow} totals={totals} />
          ) : (
            <Register entries={entries} onChanged={load} />
          )}
        </div>
      </div>

      {drawer && (
        <NewExpenseDrawer company={company} companies={companies} onClose={() => setDrawer(false)}
          onSaved={() => { setDrawer(false); load(); }} />
      )}
    </div>
  );

  return createPortal(shell, document.body);
}

/* ─────────────── By Category tree ─────────────── */
function ByCategory({ merged, view, setView, q, setQ, openGroups, setOpenGroups, groupsToShow, totals }) {
  const tile = (k, v, cls) => (
    <div className={`bg-white border border-slate-200 rounded-xl p-3.5 ${cls}`}>
      <div className="text-[10.5px] uppercase tracking-wide text-slate-500 font-semibold">{k}</div>
      <div className="font-bold text-[20px] mt-1 tabular-nums">{v}</div>
    </div>
  );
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

      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/60 flex items-center justify-between">
          <h3 className="font-bold text-slate-800 text-sm">Expenses by Category</h3>
        </div>
        {groupsToShow.map((g) => {
          const data = merged[g] || { subs: {} };
          const subsArr = Object.values(data.subs)
            .filter((s) => s.sub.toLowerCase().includes(q.toLowerCase()));
          if (!subsArr.length) return null;
          const isD = g === 'DIRECT';
          const maxV = subsArr.reduce((m, r) => Math.max(m, r.tally || r.erp || 0), 0) || 1;
          const tot = subsArr.reduce((s, r) => s + (r.tally || r.erp || 0), 0);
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
                    const shown = r.tally || r.erp;
                    const gap = r.tally ? r.erp - r.tally : 0;
                    const pct = (shown / maxV) * 100;
                    return (
                      <div key={r.sub} className="px-4 pl-11 py-2.5 border-t border-slate-100/70">
                        <div className="flex items-center justify-between gap-3 mb-1">
                          <span className="text-[13px] text-slate-700 truncate">{r.sub}
                            {r.erpCount ? <span className="text-[11px] text-slate-400"> · {r.erpCount} ERP</span> : null}</span>
                          <span className="tabular-nums font-medium text-slate-800 shrink-0">{fmt(shown)}</span>
                        </div>
                        {r.tally > 0 && (
                          <div className="text-[11px] mb-1">
                            {Math.abs(gap) < 1 && r.erp > 0 ? <span className="font-medium text-emerald-600">✓ ties Tally</span>
                              : r.erp > 0 ? <span className="text-slate-400">ERP {fmt(r.erp)} <span className={gap > 0 ? 'text-amber-600' : 'text-sky-600'}>({gap > 0 ? '+' : ''}{fmt(gap)})</span></span>
                              : <span className="text-slate-300">no ERP entries yet</span>}
                          </div>
                        )}
                        {!r.tally && r.erp > 0 && <div className="text-[11px] mb-1"><span className="text-primary-600 font-medium">ERP entry</span></div>}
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
          Tally figure is the headline (Direct &amp; Indirect groups); the ERP column fills in from staff expense entries and classified bills.
        </p>
      </div>
    </>
  );
}

/* ─────────────── Register (ERP entries) ─────────────── */
function Register({ entries, onChanged }) {
  const act = (id, path, label) => {
    apiClient.post(`/api/purchase/expense-entries/${id}/${path}/`)
      .then(() => { toast.success(label); onChanged(); })
      .catch((e) => toast.error(getApiErrorMessage(e)));
  };
  if (!entries.length) {
    return <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center text-slate-400">No expense entries yet. Click <b>New Expense</b> to add one.</div>;
  }
  return (
    <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-[13px] min-w-[720px]">
          <thead>
            <tr className="bg-primary-50/60 text-left">
              {['Entry', 'Date', 'Ledger', 'Group', 'Amount', 'Status', 'Lifecycle', ''].map((h) => (
                <th key={h} className="px-4 py-2.5 text-[10.5px] uppercase tracking-wide text-slate-500 font-bold">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={e.id} className={i % 2 ? 'bg-slate-50/50' : ''}>
                <td className="px-4 py-2.5 font-semibold text-slate-800">{e.entry_no}</td>
                <td className="px-4 py-2.5 text-slate-600">{e.expense_date}</td>
                <td className="px-4 py-2.5 text-slate-700">{e.ledger_name}</td>
                <td className="px-4 py-2.5">
                  <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${e.group_type === 'DIRECT' ? 'text-amber-600' : 'text-violet-600'}`}>
                    <span className={`w-2 h-2 rounded-full ${e.group_type === 'DIRECT' ? 'bg-amber-500' : 'bg-violet-500'}`} />{e.group_display}</span>
                </td>
                <td className="px-4 py-2.5 tabular-nums font-semibold">{fmt(e.amount)}</td>
                <td className="px-4 py-2.5"><span className="text-[11px] font-semibold text-slate-600">{e.status_display}</span></td>
                <td className="px-4 py-2.5">
                  <span className="text-[11px] font-medium text-slate-500">{(e.ack_status || '').replace(/_/g, ' ').toLowerCase()}</span>
                </td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  {e.ack_status === 'PENDING_ACK' && (
                    <button onClick={() => act(e.id, 'acknowledge', 'Acknowledged')} className="text-[11px] text-primary-600 font-semibold hover:underline">Acknowledge</button>
                  )}
                  {e.ack_status === 'ACKNOWLEDGED' && (
                    <button onClick={() => act(e.id, 'mark-entered', 'Marked entered in Tally')} className="text-[11px] text-primary-600 font-semibold hover:underline">Mark entered</button>
                  )}
                  {e.ack_status === 'ENTERED_IN_TALLY' && <span className="text-[11px] text-emerald-600 font-semibold">✓ in Tally</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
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
            Saved to the expense register and the By-Category tree. Finance then acknowledges and marks it entered in Tally.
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
