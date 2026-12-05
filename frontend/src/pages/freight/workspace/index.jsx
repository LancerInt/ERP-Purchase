/**
 * Freight Workspace — full-screen 360 view for the Freight module.
 *
 * Route: /freight/workspace
 *
 * Built on the SAME shell as the Purchase Workspace (Company-360): a portal
 * overlay with a top bar (company switcher + summary line), a collapsible
 * 250px left nav grouped into Freight Analytics / Payables / Transporters /
 * Accounts, and a content header with date-range presets. Themed slate +
 * indigo to match. All data comes from /api/purchase/freight-workspace/.
 */
import React, { useEffect, useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronLeft, ChevronDown, ChevronRight, AlertCircle, AlertTriangle,
  CreditCard, TrendingUp, MapPin, Shield, RotateCcw, Clock,
  Star, UserX, BarChart3, ArrowLeftRight, Receipt, Truck,
  Loader2, X, Calendar, Building2, Check, Timer, FileText, Image as ImageIcon,
} from 'lucide-react';
import { createPortal } from 'react-dom';
import apiClient from '../../../utils/api.js';
import TableExport from '@/components/common/TableExport.jsx';
import TopNav from '../../../components/layout/TopNav.jsx';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import { formatDate } from '@/utils/formatters';

const slug = (s) => String(s || 'export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ── Formatting ──────────────────────────────────────────────────────
const num = (v) => Number(v) || 0;
const fmtINR = (v) => {
  const n = num(v);
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)}Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)}L`;
  return `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
};
const fmtRup = (v) => `₹${Math.round(num(v)).toLocaleString('en-IN')}`;
const fmtDate = (iso) => (iso ? formatDate(iso) : '—');

// ── Date range presets (copied from Purchase workspace) ─────────────
const _today = new Date();
const _isoDate = (d) => d.toISOString().slice(0, 10);
const _fyYear = (d) => (d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1);
const _monthStart = (y, m) => `${y}-${String(m + 1).padStart(2, '0')}-01`;
const _monthEnd = (y, m) => _isoDate(new Date(y, m + 1, 0));
const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function buildDatePresets() {
  const ty = _today.getFullYear();
  const tm = _today.getMonth();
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

// ── Nav groups (mirror the Purchase workspace structure) ────────────
const NAV_GROUPS = [
  { title: 'FREIGHT ANALYTICS', items: [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'bytype', label: 'By Type', icon: Receipt },
    { id: 'turnover', label: 'Transporter Turnover', icon: ArrowLeftRight },
    { id: 'routes', label: 'Top Routes', icon: MapPin },
    { id: 'trend', label: 'Freight Trend', icon: TrendingUp },
  ] },
  { title: 'PAYABLES', items: [
    { id: 'pay_week', label: 'This Week', icon: AlertCircle },
    { id: 'pay_aged', label: 'Overdue Ageing', icon: AlertTriangle },
    { id: 'pay_up', label: 'Upcoming', icon: Clock },
    { id: 'top_tpt', label: 'Top Transporters', icon: CreditCard },
  ] },
  { title: 'TRANSPORTERS', items: [
    { id: 't_top', label: 'Top Transporters', icon: Star },
    { id: 't_inact', label: 'Inactive', icon: UserX },
    { id: 't_msme', label: 'MSME Compliance', icon: Shield },
  ] },
  { title: 'ACCOUNTS', items: [
    { id: 'ledger', label: 'Ledger', icon: FileText },
    { id: 'rcm', label: 'RCM / GTA GST', icon: RotateCcw },
    { id: 'tds', label: 'TDS 194C', icon: Shield },
    { id: 'payeff', label: 'Payment Efficiency', icon: Timer },
  ] },
];
const SECTION_TITLES = {};
NAV_GROUPS.forEach((g) => g.items.forEach((it) => { SECTION_TITLES[it.id] = it.label; }));

const DIR_OPTIONS = [
  { value: '', label: 'All Types' },
  { value: 'Inward', label: 'Inward' },
  { value: 'Local', label: 'Local' },
  { value: 'Outward', label: 'Outward' },
];

// ── Shared cells (identical to Purchase workspace) ──────────────────
function Card({ label, value, sub, color, borderColor }) {
  return (
    <div className={`bg-white border border-slate-300 rounded-lg px-3 py-2.5 shadow-sm ${borderColor ? `border-l-[3px] ${borderColor}` : ''}`}>
      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-600">{label}</div>
      <div className={`text-lg font-extrabold tabular-nums mt-0.5 ${color || 'text-slate-900'}`}>{value}</div>
      {sub && <div className="text-[10px] font-medium text-slate-500 mt-0.5">{sub}</div>}
    </div>
  );
}
function TH({ children, right }) {
  return <th className={`${right ? 'text-right' : 'text-left'} sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-700 bg-slate-100 border-b-2 border-slate-300 border-l border-slate-200 [&:first-child]:border-l-0`}>{children}</th>;
}
function TD({ children, right, bold, color, colSpan }) {
  const weight = bold ? 'font-bold' : (right ? 'font-semibold' : '');
  return <td colSpan={colSpan} className={`px-2 py-1.5 border-b border-slate-100 border-l border-slate-100 [&:first-child]:border-l-0 text-[11px] ${right ? 'text-right tabular-nums text-slate-800' : ''} ${weight} ${color || ''}`}>{children}</td>;
}
const Pill = ({ children, tone }) => {
  const c = {
    rcm: 'bg-violet-50 text-violet-700', fwd: 'bg-slate-100 text-slate-500',
    msme: 'bg-primary-50 text-primary-700', inw: 'bg-primary-600 text-white',
    loc: 'bg-primary-50 text-primary-700 border border-primary-100', out: 'bg-amber-50 text-amber-700',
  }[tone] || 'bg-slate-100 text-slate-600';
  return <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[8px] font-bold uppercase ${c}`}>{children}</span>;
};
function Bars({ data }) {
  const max = Math.max(...data.map((d) => num(d.value)), 1);
  return (
    <div className="flex flex-col gap-2 p-3">
      {data.map((d, i) => (
        <div key={i} className="grid grid-cols-[130px_1fr_90px] items-center gap-2.5 text-[11px]">
          <span className="text-slate-600 font-semibold truncate">{d.label}</span>
          <span className="h-3.5 bg-slate-100 rounded overflow-hidden">
            <span className="block h-full bg-gradient-to-r from-primary-400 to-primary-600 rounded" style={{ width: `${num(d.value) / max * 100}%` }} />
          </span>
          <span className="text-right tabular-nums font-bold text-slate-600">{fmtINR(d.value)}</span>
        </div>
      ))}
    </div>
  );
}
const TableBox = ({ children }) => (
  <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[70vh]">
    <table className="w-full">{children}</table>
  </div>
);

// Titled summary card — header row (title + count + Excel/PDF), then the table.
// Matches the Purchase workspace "Product Summary" structure exactly.
function SummaryCard({ title, count, countLabel = 'rows', expandHint, right, children }) {
  return (
    <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[70vh]">
      <div className="px-4 py-2.5 border-b border-slate-100 flex items-center justify-between gap-3 sticky top-0 bg-white z-20">
        <div className="text-[12px] font-bold text-slate-800">{title}
          {count != null && <span className="font-medium text-slate-500 text-[11px] ml-1">({count} {countLabel}{expandHint ? ' · click to expand' : ''})</span>}
        </div>
        {right}
      </div>
      <table className="w-full">{children}</table>
    </div>
  );
}

// Transporter GST-treatment pill (RCM / FWD / EXEMPT).
function TaxPill({ mode }) {
  if (mode === 'EXEMPT') return <Pill tone="fwd">Exempt</Pill>;
  if (mode === 'FWD') return <Pill tone="loc">Fwd</Pill>;
  return <Pill tone="rcm">RCM</Pill>;
}

// Ledger voucher-type pill.
function VchPill({ type }) {
  const cls = { Advice: 'bg-rose-50 text-rose-700', Payment: 'bg-emerald-50 text-emerald-700' }[type] || 'bg-primary-50 text-primary-700';
  return <span className={`inline-block text-[9px] font-bold px-1.5 py-0.5 rounded ${cls}`}>{type}</span>;
}
// Sortable table header (click to toggle asc/desc).
function STH({ children, right, sortKey, sort, onSort }) {
  const active = sort?.key === sortKey;
  return (
    <th onClick={() => onSort(sortKey)}
      className={`${right ? 'text-right' : 'text-left'} sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-slate-700 bg-slate-100 border-b-2 border-slate-300 border-l border-slate-200 [&:first-child]:border-l-0 cursor-pointer select-none hover:bg-slate-200/70`}>
      <span className={`inline-flex items-center gap-1 ${right ? 'flex-row-reverse' : ''}`}>
        {children}
        <span className={`text-[8px] ${active ? 'text-primary-600' : 'text-slate-300'}`}>{active ? (sort.dir === 'asc' ? '▲' : '▼') : '▲'}</span>
      </span>
    </th>
  );
}
function sortRows(rows, key, dir, getters) {
  if (!key) return rows;
  const get = getters[key] || ((r) => r[key]);
  const sign = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const va = get(a), vb = get(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sign;
    return String(va).localeCompare(String(vb), undefined, { numeric: true }) * sign;
  });
}

// Attachment cell — a small View button that opens the freight-slip image.
function AttachmentCell({ onView, has }) {
  if (!has) return <span className="text-slate-300 text-[11px]">—</span>;
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onView(); }}
      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-primary-600 hover:border-primary-400 hover:text-primary-800 hover:bg-primary-50 transition">
      <ImageIcon size={12} /> View
    </button>
  );
}

// Freight-slip image lightbox — fetches the advice's FREIGHT image attachments
// and shows them with prev/next, matching the Purchase bill image viewer.
function FreightSlipView({ advice, onClose }) {
  const [files, setFiles] = useState(null);
  const [idx, setIdx] = useState(0);
  useEffect(() => {
    if (!advice) return;
    setFiles(null); setIdx(0);
    apiClient.get(`/api/purchase/attachments/?module=FREIGHT&record_id=${advice.id}`)
      .then((r) => setFiles((r.data?.results || r.data || []).filter((a) => (a.file_type || '').startsWith('image/'))))
      .catch(() => setFiles([]));
  }, [advice]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (!advice) return null;
  const cur = files && files[idx];
  const url = cur ? (cur.file_url || cur.file) : '';
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center p-4" onClick={onClose}>
      <div className="absolute inset-0 bg-slate-900/70" />
      <div className="relative w-full max-w-[560px] bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[13px] font-extrabold text-slate-900 truncate">Freight slip · {advice.advice_no}</div>
            <div className="text-[11px] text-slate-500 truncate">{advice.transporter} · {advice.direction} · {fmtRup(advice.amount)}</div>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            {url && <a href={url} target="_blank" rel="noreferrer" className="text-[11px] font-semibold text-primary-600 hover:text-primary-800">Open ↗</a>}
            <button onClick={onClose} className="text-slate-400 hover:text-slate-700"><X size={18} /></button>
          </div>
        </div>
        <div className="bg-slate-50 flex items-center justify-center min-h-[280px] p-3 relative">
          {files === null ? (
            <div className="flex items-center text-slate-400 text-sm"><Loader2 size={18} className="animate-spin mr-2" /> Loading…</div>
          ) : files.length === 0 ? (
            <div className="text-slate-400 text-sm py-10">No slip image attached.</div>
          ) : (
            <>
              <img src={url} alt={cur.file_name || 'Freight slip'} className="max-h-[62vh] max-w-full object-contain rounded" />
              {files.length > 1 && (
                <>
                  <button onClick={() => setIdx((i) => (i - 1 + files.length) % files.length)} className="absolute left-2 top-1/2 -translate-y-1/2 bg-white/90 rounded-full p-1.5 shadow hover:bg-white"><ChevronLeft size={18} /></button>
                  <button onClick={() => setIdx((i) => (i + 1) % files.length)} className="absolute right-2 top-1/2 -translate-y-1/2 bg-white/90 rounded-full p-1.5 shadow hover:bg-white"><ChevronRight size={18} /></button>
                </>
              )}
            </>
          )}
        </div>
        {files && files.length > 1 && <div className="px-4 py-2 text-center text-[11px] text-slate-500">{idx + 1} / {files.length}</div>}
      </div>
    </div>,
    document.body,
  );
}

// Slip-wise / Transporter-wise segmented toggle (mirrors Purchase PayViewToggle).
function ViewToggle({ value, onChange }) {
  return (
    <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5 h-[30px]">
      {[['slips', 'Slip-wise'], ['tpt', 'Transporter-wise']].map(([k, lbl]) => (
        <button key={k} type="button" onClick={() => onChange(k)}
          className={`px-2.5 text-[12px] font-semibold rounded leading-none transition ${value === k ? 'bg-white text-primary-700 shadow-sm' : 'text-slate-500 hover:text-slate-700'}`}>
          {lbl}
        </button>
      ))}
    </div>
  );
}

// Expandable transporter table — each transporter row expands to its advices.
// Copied from the Purchase workspace's PayVendorTable (chevron toggle +
// nested detail table). `rows` carry { ref, date, due_in, overdue, amount, dir }.
function TptExpandTable({ groups, openKey, onToggle, dueCol, emptyText, onSlip }) {
  const colSpan = 4;
  return (
    <table className="w-full">
      <thead><tr><TH>Transporter</TH><TH right>Advices</TH>{dueCol ? <TH>Earliest Due</TH> : <TH>Tax</TH>}<TH right>Outstanding</TH></tr></thead>
      <tbody>
        {groups.map((g, i) => {
          const key = g.id ?? g.name;
          const open = openKey === key;
          return (
            <React.Fragment key={i}>
              <tr onClick={() => onToggle(open ? null : key)}
                className={`cursor-pointer hover:bg-primary-50/70 ${open ? 'bg-primary-50' : 'odd:bg-white even:bg-primary-50/40'}`}>
                <TD bold>
                  <ChevronDown size={12} className={`inline-block mr-1 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
                  {g.name}{g.is_msme && <span className="ml-1.5 text-[8px] font-bold px-1 py-0.5 rounded bg-primary-50 text-primary-700 align-middle">MSME</span>}
                </TD>
                <TD right>{g.advices.length}</TD>
                {dueCol
                  ? <TD color="text-slate-800">{g.nextDue != null ? (g.nextDue < 0 ? `${-g.nextDue}d late` : `in ${g.nextDue}d`) : '—'}</TD>
                  : <TD><TaxPill mode={g.tax_mode || (g.rcm ? 'RCM' : 'FWD')} /></TD>}
                <TD right bold>{fmtRup(g.amount)}</TD>
              </tr>
              {open && (
                <tr>
                  <td colSpan={colSpan} className="bg-slate-50 border-t border-slate-200 px-3 py-2">
                    <div className="bg-white rounded-md border border-slate-200 overflow-auto max-h-[50vh]">
                      <table className="w-full min-w-[520px]">
                        <thead><tr><TH>Advice</TH><TH>Date</TH><TH>Direction</TH><TH right>Due</TH><TH right>Amount</TH><TH>Attachment</TH></tr></thead>
                        <tbody>
                          {g.advices.map((a, ai) => (
                            <tr key={ai} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                              <TD bold>{a.advice_no || a.ref}</TD>
                              <TD color="text-slate-800">{fmtDate(a.date)}</TD>
                              <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                              <TD right color={a.due_in != null && a.due_in < 0 ? 'text-red-600' : 'text-emerald-600'}>{a.due_in != null ? (a.due_in < 0 ? `${-a.due_in}d late` : `in ${a.due_in}d`) : '—'}</TD>
                              <TD right bold>{fmtRup(a.amount)}</TD>
                              <TD><AttachmentCell has={a.has_attachment} onView={() => onSlip && onSlip(a)} /></TD>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
        {groups.length === 0 && <tr><td colSpan={colSpan} className="text-center py-8 text-slate-400 text-sm">{emptyText}</td></tr>}
      </tbody>
    </table>
  );
}

export default function FreightWorkspace() {
  const navigate = useNavigate();
  const { company, setCompany, companies } = useGlobalCompany();

  const [companyMenuOpen, setCompanyMenuOpen] = useState(false);
  const [profileCollapsed, setProfileCollapsed] = useState(false);
  // Collapse the left sidebar to give the content max width. Persisted per browser.
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    try { return localStorage.getItem('fw-sidebar-open') !== '0'; } catch { return true; }
  });
  const toggleSidebar = useCallback(() => {
    setSidebarOpen((v) => { const n = !v; try { localStorage.setItem('fw-sidebar-open', n ? '1' : '0'); } catch { /* ignore */ } return n; });
  }, []);
  const [expandedGroups, setExpandedGroups] = useState(() =>
    Object.fromEntries(NAV_GROUPS.map((g) => [g.title, true])));
  const [activeSection, setActiveSection] = useState('overview');
  const [activePeriod, setActivePeriod] = useState('fy');
  const [dateFrom, setDateFrom] = useState(DATE_PRESETS[0].from);
  const [dateTo, setDateTo] = useState(DATE_PRESETS[0].to);
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [dir, setDir] = useState('');
  const [tptView, setTptView] = useState('slips');   // 'slips' | 'tpt'
  const [tptOpen, setTptOpen] = useState(null);       // expanded transporter key
  const [routeOpen, setRouteOpen] = useState(null);   // expanded destination key
  const [slipAdvice, setSlipAdvice] = useState(null); // advice whose slip image is open
  const [upWindow, setUpWindow] = useState('');        // '' | '15' | '30' | ... days window

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // ledger has its own fetch (loads when the Ledger section is open)
  const [ledger, setLedger] = useState(null);
  const [ledgerLoading, setLedgerLoading] = useState(false);
  const [ledgerView, setLedgerView] = useState('bill');          // 'bill' | 'tpt'
  const [ledgerSort, setLedgerSort] = useState({ key: null, dir: 'asc' });
  const toggleLedgerSort = (key) => setLedgerSort((s) => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }));

  // ── data ──
  useEffect(() => {
    let alive = true;
    setLoading(true); setError('');
    const cp = company ? `company=${company}&` : '';
    apiClient.get(`/api/purchase/freight-workspace/?${cp}from=${dateFrom}&to=${dateTo}`)
      .then((r) => { if (alive) setData(r.data); })
      .catch(() => { if (alive) setError('Could not load freight workspace.'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [company, dateFrom, dateTo]);

  // ── ledger fetch (only when the Ledger section is open) ──
  useEffect(() => {
    if (activeSection !== 'ledger') return;
    let alive = true;
    setLedgerLoading(true); setLedger(null);
    const cp = company ? `company=${company}&` : '';
    apiClient.get(`/api/purchase/freight-ledger/?${cp}from=${dateFrom}&to=${dateTo}`)
      .then((r) => { if (alive) setLedger(r.data); })
      .catch(() => { if (alive) setLedger({ results: [], totals: {} }); })
      .finally(() => { if (alive) setLedgerLoading(false); });
    return () => { alive = false; };
  }, [activeSection, company, dateFrom, dateTo]);

  // ── handlers (copied pattern) ──
  const applyPreset = (p) => { setDateFrom(p.from); setDateTo(p.to); setActivePeriod(p.key); setShowDatePicker(false); };
  const toggleGroup = (title) => setExpandedGroups((prev) => ({ ...prev, [title]: !prev[title] }));
  const selectSection = (sid) => {
    setActiveSection(sid);
    const group = NAV_GROUPS.find((g) => g.items.some((i) => i.id === sid));
    if (group && !expandedGroups[group.title]) setExpandedGroups((prev) => ({ ...prev, [group.title]: true }));
  };
  const goBack = useCallback(() => { navigate('/freight/inward'); }, [navigate]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') goBack(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goBack]);

  const fyButtons = useMemo(() => DATE_PRESETS.filter((p) => p.key === 'fy' || p.key === 'pfy'), []);

  // ── company meta ──
  const co = useMemo(() => (companies || []).find((c) => String(c.id) === String(company)), [companies, company]);
  const companyName = co ? (co.legal_name || co.trade_name || co.company_code || 'Company') : 'All Companies';
  const companyGstin = co?.gstin || '';
  const initials = (companyName || 'A').split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

  // ── derived ──
  const byType = data?.by_type || [];
  const transporters = data?.transporters || [];
  const totalFreight = num(data?.total_freight);
  const paid = num(data?.total_paid);
  const payable = num(data?.total_payable);
  const rcmGst = num(data?.rcm?.rcm_gst);
  const sectionTitle = SECTION_TITLES[activeSection] || activeSection;

  const advicesAll = data?.advices || [];

  // Group advices by transporter for the expandable Transporter-wise view.
  const groupByTpt = (rows) => {
    const m = new Map();
    rows.forEach((a) => {
      const key = a.transporter_id || a.transporter;
      if (!m.has(key)) m.set(key, { id: a.transporter_id, name: a.transporter, rcm: a.rcm, tax_mode: a.tax_mode, is_msme: a.is_msme, amount: 0, nextDue: null, advices: [] });
      const g = m.get(key);
      g.advices.push(a);
      g.amount += num(a.amount);
      if (a.due_in != null && (g.nextDue == null || a.due_in < g.nextDue)) g.nextDue = a.due_in;
    });
    return [...m.values()].sort((x, y) => y.amount - x.amount);
  };

  // Export metadata + company initials for PDF/Excel.
  const exportMeta = [companyName, `${fmtDate(dateFrom)} — ${fmtDate(dateTo)}`];
  const reportKpis = [
    { label: 'Total Freight', value: fmtINR(totalFreight), tone: 'indigo' },
    { label: 'Paid', value: fmtINR(paid), tone: 'emerald' },
    { label: 'Payable', value: fmtINR(payable), tone: 'amber' },
    { label: 'RCM GST', value: fmtINR(rcmGst), tone: 'rose' },
  ];

  // Per-section export spec (cols + flat data) for the Excel/PDF buttons.
  const exportSpec = useMemo(() => {
    if (!data) return null;
    const dirRows = (rows) => rows.map((a) => ({ advice: a.advice_no, transporter: a.transporter, direction: a.direction, due: a.due_in != null ? (a.due_in < 0 ? `${-a.due_in}d late` : `in ${a.due_in}d`) : '—', amount: fmtRup(a.amount) }));
    const dirCols = [{ field: 'advice', header: 'Advice' }, { field: 'transporter', header: 'Transporter' }, { field: 'direction', header: 'Direction' }, { field: 'due', header: 'Due' }, { field: 'amount', header: 'Amount' }];
    switch (activeSection) {
      case 'bytype':
      case 'overview':
        return { title: 'Freight by Type', filename: `freight-by-type-${slug(companyName)}`, chartSpec: { labelField: 'type', valueField: 'amount' },
          cols: [{ field: 'type', header: 'Type' }, { field: 'count', header: 'Advices' }, { field: 'amount', header: 'Freight' }, { field: 'pct', header: 'Share' }],
          data: byType.map((t) => ({ type: t.type, count: t.count, amount: fmtRup(t.amount), pct: `${t.pct}%` })) };
      case 'turnover':
      case 'top_tpt':
      case 't_top':
        return { title: 'Top Transporters', filename: `transporters-${slug(companyName)}`, chartSpec: { labelField: 'transporter', valueField: 'freight' },
          cols: [{ field: 'transporter', header: 'Transporter' }, { field: 'trips', header: 'Trips' }, { field: 'freight', header: 'Freight' }, { field: 'paid', header: 'Paid' }, { field: 'outstanding', header: 'Outstanding' }],
          data: transporters.map((t) => ({ transporter: t.name, trips: t.trips, freight: fmtRup(t.amount), paid: fmtRup(t.paid), outstanding: fmtRup(t.outstanding) })) };
      case 'routes':
        return { title: 'Top Routes', filename: `routes-${slug(companyName)}`, chartSpec: { labelField: 'route', valueField: 'total' },
          cols: [{ field: 'route', header: 'Destination' }, { field: 'trips', header: 'Trips' }, { field: 'inward', header: 'Inward' }, { field: 'local', header: 'Local' }, { field: 'outward', header: 'Outward' }, { field: 'avg', header: 'Avg/trip' }, { field: 'total', header: 'Total' }],
          data: (data.routes || []).map((r) => ({ route: r.state, trips: r.trips, inward: num(r.inward) ? fmtRup(r.inward) : '—', local: num(r.local) ? fmtRup(r.local) : '—', outward: num(r.outward) ? fmtRup(r.outward) : '—', avg: fmtRup(r.avg), total: fmtRup(r.amount) })) };
      case 'pay_week':
        return { title: 'Freight — Due This Week', filename: `freight-this-week-${slug(companyName)}`, cols: dirCols, data: dirRows(advicesAll.filter((a) => a.due_in != null && a.due_in <= 7)) };
      case 'pay_up': {
        const up = advicesAll.filter((a) => a.due_in != null && a.due_in >= 0 && (!upWindow || a.due_in <= Number(upWindow)));
        return { title: 'Freight — Upcoming', filename: `freight-upcoming-${slug(companyName)}`, cols: dirCols, data: dirRows(up) };
      }
      case 'pay_aged':
        return { title: 'Freight — Overdue Ageing', filename: `freight-ageing-${slug(companyName)}`,
          cols: [{ field: 'bucket', header: 'Bucket' }, { field: 'count', header: 'Advices' }, { field: 'amount', header: 'Amount' }],
          data: (data.payables?.ageing || []).map((b) => ({ bucket: b.bucket, count: b.count, amount: fmtRup(b.amount) })) };
      case 'tds':
        return { title: 'TDS 194C on Freight', filename: `freight-tds-${slug(companyName)}`,
          cols: [{ field: 'section', header: 'Section' }, { field: 'base', header: 'Base' }, { field: 'rate', header: 'Rate' }, { field: 'tds', header: 'TDS' }],
          data: [{ section: '194C — company', base: fmtRup(data.tds_194c?.company_base), rate: '2%', tds: fmtRup(data.tds_194c?.company_tds) },
            { section: '194C — individual/HUF', base: fmtRup(data.tds_194c?.individual_base), rate: '1%', tds: fmtRup(data.tds_194c?.individual_tds) }] };
      case 'ledger':
        if (ledgerView === 'tpt') {
          return { title: 'Freight Ledger — Transporter-wise', filename: `freight-ledger-transporter-${slug(companyName)}`,
            cols: [{ field: 'party', header: 'Transporter' }, { field: 'advices', header: 'Advices' }, { field: 'payments', header: 'Payments' }, { field: 'debit', header: 'Debit' }, { field: 'credit', header: 'Credit' }, { field: 'closing', header: 'Closing' }],
            data: (ledger?.transporters || []).map((v) => ({ party: v.party, advices: v.advices, payments: v.payments, debit: fmtRup(v.debit), credit: fmtRup(v.credit), closing: fmtRup(v.closing) })) };
        }
        return { title: 'Freight Ledger', filename: `freight-ledger-${slug(companyName)}`,
          cols: [{ field: 'date', header: 'Date' }, { field: 'type', header: 'Type' }, { field: 'ref', header: 'Reference' }, { field: 'party', header: 'Transporter' }, { field: 'debit', header: 'Debit' }, { field: 'credit', header: 'Credit' }, { field: 'balance', header: 'Balance' }],
          data: (ledger?.results || []).map((r) => ({ date: fmtDate(r.date), type: r.doc_type, ref: r.reference, party: r.party, debit: num(r.debit) ? fmtRup(r.debit) : '', credit: num(r.credit) ? fmtRup(r.credit) : '', balance: fmtRup(r.balance) })) };
      default:
        return null;
    }
  }, [data, activeSection, byType, transporters, advicesAll, ledger, ledgerView, upWindow, companyName]);

  const tiles = useMemo(() => ([
    { label: 'Total Freight', value: fmtINR(totalFreight), sub: `${data?.advice_count || 0} advices`, borderColor: 'border-primary-400', color: 'text-primary-600' },
    { label: 'Paid', value: fmtINR(paid), sub: 'settled', borderColor: 'border-emerald-400', color: 'text-emerald-600' },
    { label: 'Payable', value: fmtINR(payable), sub: 'open', borderColor: 'border-amber-400', color: 'text-amber-600' },
    { label: 'RCM GST 5%', value: fmtINR(rcmGst), sub: 'govt · ITC claimable', borderColor: 'border-violet-400', color: 'text-violet-600' },
  ]), [totalFreight, paid, payable, rcmGst, data]);

  // Export button for a card header — pulls the section's exportSpec.
  const ExportBtns = ({ landscape }) => (exportSpec ? (
    <TableExport cols={exportSpec.cols} data={exportSpec.data} filename={exportSpec.filename}
      title={exportSpec.title} metaLines={exportMeta} kpis={reportKpis} landscape={landscape}
      chartSpec={exportSpec.chartSpec} companyName={companyName} initials={initials}
      footerText="Lancer ERP · Freight Workspace" />
  ) : null);

  // ── section renderers ──
  // Expandable transporter summary (Product-Summary structure): each row expands
  // to its advices. Used for Top Transporters.
  function TopTptTable({ limit, title = 'Transporter Summary', withExport }) {
    const list = limit ? transporters.slice(0, limit) : transporters;
    const advByTpt = (tid, tname) => advicesAll.filter((a) => (a.transporter_id || a.transporter) === (tid || tname));
    return (
      <SummaryCard title={title} count={list.length} countLabel="transporters" expandHint right={withExport ? <ExportBtns /> : null}>
        <thead><tr><TH>Transporter</TH><TH>Tax</TH><TH>MSME</TH><TH right>Trips</TH><TH right>Freight</TH><TH right>Paid</TH><TH right>Outstanding</TH></tr></thead>
        <tbody>
          {list.map((t) => {
            const open = tptOpen === (t.id || t.name);
            const adv = advByTpt(t.id, t.name);
            return (
              <React.Fragment key={t.id}>
                <tr onClick={() => setTptOpen(open ? null : (t.id || t.name))}
                  className={`cursor-pointer hover:bg-primary-50/70 ${open ? 'bg-primary-50' : 'odd:bg-white even:bg-primary-50/40'}`}>
                  <TD bold>
                    <ChevronDown size={12} className={`inline-block mr-1 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
                    {t.name}
                  </TD>
                  <TD><TaxPill mode={t.tax_mode || (t.rcm ? 'RCM' : 'FWD')} /></TD>
                  <TD>{t.is_msme ? <Pill tone="msme">MSME</Pill> : '—'}</TD>
                  <TD right>{num(t.trips)}</TD>
                  <TD right bold color="text-primary-700">{fmtRup(t.amount)}</TD>
                  <TD right color="text-emerald-600">{fmtRup(t.paid)}</TD>
                  <TD right color={num(t.outstanding) > 0 ? 'text-amber-600' : 'text-slate-500'}>{fmtRup(t.outstanding)}</TD>
                </tr>
                {open && (
                  <tr>
                    <td colSpan={7} className="bg-slate-50 border-t border-slate-200 px-3 py-2">
                      <div className="bg-white rounded-md border border-slate-200 overflow-auto max-h-[50vh]">
                        <table className="w-full min-w-[520px]">
                          <thead><tr><TH>Advice</TH><TH>Date</TH><TH>Direction</TH><TH right>Due</TH><TH right>Amount</TH><TH right>Outstanding</TH><TH>Attachment</TH></tr></thead>
                          <tbody>
                            {adv.map((a, ai) => (
                              <tr key={ai} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                                <TD bold>{a.advice_no}</TD>
                                <TD color="text-slate-800">{fmtDate(a.date)}</TD>
                                <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                                <TD right color={a.due_in != null && a.due_in < 0 ? 'text-red-600' : 'text-emerald-600'}>{a.due_in != null ? (a.due_in < 0 ? `${-a.due_in}d late` : `in ${a.due_in}d`) : '—'}</TD>
                                <TD right bold>{fmtRup(a.amount)}</TD>
                                <TD right color={num(a.outstanding) > 0 ? 'text-amber-600' : 'text-slate-400'}>{fmtRup(a.outstanding)}</TD>
                                <TD><AttachmentCell has={a.has_attachment} onView={() => setSlipAdvice(a)} /></TD>
                              </tr>
                            ))}
                            {adv.length === 0 && <tr><td colSpan={7} className="text-center py-4 text-slate-400 text-xs">No advices in this window.</td></tr>}
                          </tbody>
                        </table>
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
          {list.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-sm">No transporters in this period.</td></tr>}
        </tbody>
      </SummaryCard>
    );
  }

  function renderContent() {
    if (!data) return null;
    switch (activeSection) {
      case 'overview':
        return (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
              {tiles.map((t, i) => <Card key={i} {...t} />)}
            </div>
            <div className="mb-4"><ByTypeTable /></div>
            <TopTptTable limit={5} title="Top Transporters" />
          </div>
        );
      case 'bytype':
        return <ByTypeTable />;
      case 'turnover':
        return (
          <div className="bg-white rounded-lg border border-slate-300 shadow-sm">
            <Bars data={transporters.slice(0, 12).map((t) => ({ label: t.name, value: t.amount }))} />
          </div>
        );
      case 'routes':
        return (
          <SummaryCard title="Top Routes" count={(data.routes || []).length} countLabel="destinations" expandHint right={<ExportBtns landscape />}>
            <thead><tr><TH>Destination</TH><TH right>Trips</TH><TH right>Inward</TH><TH right>Local</TH><TH right>Outward</TH><TH right>Avg / trip</TH><TH right>Total</TH></tr></thead>
            <tbody>
              {(data.routes || []).map((r, i) => {
                const open = routeOpen === r.state;
                const adv = advicesAll.filter((a) => (a.destination || 'Unspecified') === r.state);
                return (
                  <React.Fragment key={i}>
                    <tr onClick={() => setRouteOpen(open ? null : r.state)}
                      className={`cursor-pointer hover:bg-primary-50/70 ${open ? 'bg-primary-50' : 'odd:bg-white even:bg-primary-50/40'}`}>
                      <TD bold>
                        <ChevronDown size={12} className={`inline-block mr-1 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} />
                        {r.state}
                      </TD>
                      <TD right>{num(r.trips)}</TD>
                      <TD right color={num(r.inward) ? 'text-teal-700' : 'text-slate-300'}>{num(r.inward) ? fmtRup(r.inward) : '—'}</TD>
                      <TD right color={num(r.local) ? 'text-sky-700' : 'text-slate-300'}>{num(r.local) ? fmtRup(r.local) : '—'}</TD>
                      <TD right color={num(r.outward) ? 'text-amber-700' : 'text-slate-300'}>{num(r.outward) ? fmtRup(r.outward) : '—'}</TD>
                      <TD right>{fmtRup(r.avg)}</TD>
                      <TD right bold color="text-primary-700">{fmtRup(r.amount)}</TD>
                    </tr>
                    {open && (
                      <tr>
                        <td colSpan={7} className="bg-slate-50 border-t border-slate-200 px-3 py-2">
                          <div className="bg-white rounded-md border border-slate-200 overflow-auto max-h-[50vh]">
                            <table className="w-full min-w-[520px]">
                              <thead><tr><TH>Advice</TH><TH>Date</TH><TH>Transporter</TH><TH>Direction</TH><TH right>Due</TH><TH right>Amount</TH><TH>Attachment</TH></tr></thead>
                              <tbody>
                                {adv.map((a, ai) => (
                                  <tr key={ai} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                                    <TD bold>{a.advice_no}</TD>
                                    <TD color="text-slate-800">{fmtDate(a.date)}</TD>
                                    <TD>{a.transporter}</TD>
                                    <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                                    <TD right color={a.due_in != null && a.due_in < 0 ? 'text-red-600' : 'text-emerald-600'}>{a.due_in != null ? (a.due_in < 0 ? `${-a.due_in}d late` : `in ${a.due_in}d`) : '—'}</TD>
                                    <TD right bold>{fmtRup(a.amount)}</TD>
                                    <TD><AttachmentCell has={a.has_attachment} onView={() => setSlipAdvice(a)} /></TD>
                                  </tr>
                                ))}
                                {adv.length === 0 && <tr><td colSpan={7} className="text-center py-4 text-slate-400 text-xs">No advices for this destination.</td></tr>}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                );
              })}
              {(data.routes || []).length === 0 && <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-sm">No routes with a destination recorded.</td></tr>}
            </tbody>
          </SummaryCard>
        );
      case 'trend':
        return (
          <div className="bg-white rounded-lg border border-slate-300 shadow-sm">
            <div className="px-3 pt-3 text-[11px] text-slate-500">Freight spend by direction for the selected period.</div>
            <Bars data={byType.map((t) => ({ label: t.type, value: t.amount }))} />
          </div>
        );
      case 'pay_week': {
        const rows = advicesAll.filter((a) => a.due_in != null && a.due_in <= 7);
        const overdue = rows.filter((a) => a.due_in < 0);
        const due = rows.filter((a) => a.due_in >= 0);
        const totalDue = rows.reduce((s, a) => s + num(a.amount), 0);
        const overdueTotal = overdue.reduce((s, a) => s + num(a.amount), 0);
        const dueTotal = due.reduce((s, a) => s + num(a.amount), 0);
        const tptCount = new Set(rows.map((a) => a.transporter)).size;
        return (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
              <Card label="Total Due This Week" value={fmtINR(totalDue)} sub={`${rows.length} advices`} color="text-amber-600" borderColor="border-amber-400" />
              <Card label="Already Overdue" value={fmtINR(overdueTotal)} sub={`${overdue.length} past due`} color="text-red-600" borderColor="border-red-400" />
              <Card label="Due This Week" value={fmtINR(dueTotal)} sub={`${due.length} advices`} color="text-emerald-600" borderColor="border-emerald-400" />
              <Card label="Transporters" value={tptCount} sub="affected" />
            </div>
            <div className="flex items-center justify-between gap-3 mb-1.5">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">{tptView === 'tpt' ? 'Transporters due or overdue this week' : 'Due or overdue this week'}</div>
              <div className="flex items-center gap-2">
                <ViewToggle value={tptView} onChange={(v) => { setTptView(v); setTptOpen(null); }} />
                <ExportBtns />
              </div>
            </div>
            {tptView === 'tpt' ? (
              <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[70vh]">
                <TptExpandTable groups={groupByTpt(rows)} openKey={tptOpen} onToggle={setTptOpen} onSlip={setSlipAdvice} dueCol emptyText="No freight due this week." />
              </div>
            ) : (
              <TableBox>
                <thead><tr><TH>Transporter</TH><TH>Advice</TH><TH>Direction</TH><TH right>Days</TH><TH>Status</TH><TH right>Outstanding</TH><TH>Attachment</TH></tr></thead>
                <tbody>
                  {rows.map((a, i) => (
                    <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                      <TD bold>{a.transporter}{a.is_msme && <span className="ml-1.5 text-[8px] font-bold px-1 py-0.5 rounded bg-primary-50 text-primary-700 align-middle">MSME</span>}</TD>
                      <TD>{a.advice_no}</TD>
                      <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                      <TD right color={a.due_in < 0 ? 'text-red-600' : 'text-emerald-600'}>{a.due_in < 0 ? `${-a.due_in}d late` : `in ${a.due_in}d`}</TD>
                      <TD><span className={`text-[8px] font-bold px-1.5 py-0.5 rounded-full ${a.due_in < 0 ? 'bg-rose-50 text-rose-700' : 'bg-amber-50 text-amber-700'}`}>{a.due_in < 0 ? 'OVERDUE' : 'DUE'}</span></TD>
                      <TD right bold color={a.due_in < 0 ? 'text-red-600' : 'text-slate-800'}>{fmtRup(a.amount)}</TD>
                      <TD><AttachmentCell has={a.has_attachment} onView={() => setSlipAdvice(a)} /></TD>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-sm">No freight due this week.</td></tr>}
                </tbody>
              </TableBox>
            )}
          </div>
        );
      }
      case 'pay_up': {
        const allUp = advicesAll.filter((a) => a.due_in != null && a.due_in >= 0);
        const WINDOWS = [['15', 'Within 15 days'], ['30', 'Within 30 days'], ['45', 'Within 45 days'], ['60', 'Within 60 days'], ['75', 'Within 75 days'], ['90', 'Within 90 days']];
        // cumulative total within each window
        const winTotal = (lim) => allUp.filter((a) => a.due_in <= lim).reduce((s, a) => s + num(a.amount), 0);
        const rows = upWindow ? allUp.filter((a) => a.due_in <= Number(upWindow)) : allUp;
        const tptCount = new Set(rows.map((a) => a.transporter)).size;
        return (
          <div>
            <div className="grid grid-cols-3 md:grid-cols-6 gap-2 mb-4">
              {WINDOWS.map(([k, lbl]) => (
                <div key={k} onClick={() => setUpWindow(upWindow === k ? '' : k)}
                  className={`cursor-pointer bg-white rounded-lg border p-2.5 text-center transition ${upWindow === k ? 'border-primary-500 ring-1 ring-primary-200' : 'border-slate-200 hover:border-primary-300'}`}>
                  <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500">{lbl}</div>
                  <div className="text-base font-extrabold text-amber-600 tabular-nums mt-0.5">{fmtINR(winTotal(Number(k)))}</div>
                </div>
              ))}
            </div>
            <div className="flex items-center justify-between gap-3 mb-1.5 flex-wrap">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-600">Upcoming payables <span className="text-slate-400 font-medium normal-case">· {tptCount} transporters</span></div>
              <div className="flex items-center gap-2">
                <select value={upWindow} onChange={(e) => setUpWindow(e.target.value)}
                  className="border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-[140px]">
                  <option value="">All upcoming</option>
                  {WINDOWS.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                </select>
                <ViewToggle value={tptView} onChange={(v) => { setTptView(v); setTptOpen(null); }} />
                <ExportBtns />
              </div>
            </div>
            {tptView === 'tpt' ? (
              <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[70vh]">
                <TptExpandTable groups={groupByTpt(rows)} openKey={tptOpen} onToggle={setTptOpen} onSlip={setSlipAdvice} dueCol emptyText="No upcoming freight." />
              </div>
            ) : (
              <TableBox>
                <thead><tr><TH>Transporter</TH><TH>Advice</TH><TH>Direction</TH><TH right>Due in</TH><TH right>Outstanding</TH><TH>Attachment</TH></tr></thead>
                <tbody>
                  {rows.map((a, i) => (
                    <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                      <TD bold>{a.transporter}{a.is_msme && <span className="ml-1.5 text-[8px] font-bold px-1 py-0.5 rounded bg-primary-50 text-primary-700 align-middle">MSME</span>}</TD>
                      <TD>{a.advice_no}</TD>
                      <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                      <TD right color="text-emerald-600">in {a.due_in}d</TD>
                      <TD right bold>{fmtRup(a.amount)}</TD>
                      <TD><AttachmentCell has={a.has_attachment} onView={() => setSlipAdvice(a)} /></TD>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-sm">No upcoming freight.</td></tr>}
                </tbody>
              </TableBox>
            )}
          </div>
        );
      }
      case 'pay_aged': {
        const ageing = data.payables?.ageing || [];
        const total = ageing.reduce((s, b) => s + num(b.amount), 0);
        const totalN = ageing.reduce((s, b) => s + num(b.count), 0);
        // which overdue advices fall in a bucket (by days past due)
        const bucketOf = (od) => od <= 30 ? '1–30 days' : od <= 60 ? '31–60 days' : od <= 90 ? '61–90 days' : '90+ days';
        const overdueAdv = advicesAll.filter((a) => a.due_in != null && a.due_in < 0 && num(a.outstanding) > 0);
        const advByBucket = (label) => overdueAdv.filter((a) => bucketOf(-a.due_in) === label);
        return (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-4">
              {ageing.map((b) => (
                <div key={b.bucket} className="bg-white rounded-lg border border-rose-200 p-2.5 text-center">
                  <div className="text-[9px] font-bold uppercase tracking-wider text-rose-700">{b.bucket}</div>
                  <div className="text-base font-extrabold text-red-600 tabular-nums mt-0.5">{fmtINR(b.amount)}</div>
                  <div className="text-[10px] text-rose-400">{b.count} advice{num(b.count) === 1 ? '' : 's'}</div>
                </div>
              ))}
            </div>
            <SummaryCard title="Overdue Ageing" count={ageing.length} countLabel="buckets" expandHint right={<ExportBtns />}>
              <thead><tr><TH>Bucket</TH><TH right>Advices</TH><TH right>Amount</TH></tr></thead>
              <tbody>
                {ageing.map((b) => {
                  const open = routeOpen === b.bucket;
                  const adv = advByBucket(b.bucket);
                  return (
                    <React.Fragment key={b.bucket}>
                      <tr onClick={() => num(b.count) && setRouteOpen(open ? null : b.bucket)}
                        className={`${num(b.count) ? 'cursor-pointer' : ''} hover:bg-primary-50/70 ${open ? 'bg-primary-50' : 'odd:bg-white even:bg-primary-50/40'}`}>
                        <TD bold>
                          {num(b.count) ? <ChevronDown size={12} className={`inline-block mr-1 text-slate-400 transition-transform ${open ? '' : '-rotate-90'}`} /> : <span className="inline-block w-[12px] mr-1" />}
                          {b.bucket}
                        </TD>
                        <TD right>{num(b.count)}</TD>
                        <TD right bold color="text-red-600">{fmtRup(b.amount)}</TD>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={3} className="bg-slate-50 border-t border-slate-200 px-3 py-2">
                            <div className="bg-white rounded-md border border-slate-200 overflow-auto max-h-[50vh]">
                              <table className="w-full min-w-[520px]">
                                <thead><tr><TH>Advice</TH><TH>Transporter</TH><TH>Direction</TH><TH right>Days late</TH><TH right>Outstanding</TH><TH>Attachment</TH></tr></thead>
                                <tbody>
                                  {adv.map((a, ai) => (
                                    <tr key={ai} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                                      <TD bold>{a.advice_no}</TD>
                                      <TD>{a.transporter}</TD>
                                      <TD><Pill tone={a.direction === 'Inward' ? 'inw' : a.direction === 'Local' ? 'loc' : 'out'}>{a.direction}</Pill></TD>
                                      <TD right color="text-red-600">{-a.due_in}d late</TD>
                                      <TD right bold>{fmtRup(a.outstanding)}</TD>
                                      <TD><AttachmentCell has={a.has_attachment} onView={() => setSlipAdvice(a)} /></TD>
                                    </tr>
                                  ))}
                                  {adv.length === 0 && <tr><td colSpan={6} className="text-center py-4 text-slate-400 text-xs">No advices in this bucket.</td></tr>}
                                </tbody>
                              </table>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
                <tr className="bg-slate-100 font-bold sticky bottom-0 z-20 border-t-2 border-slate-300 [&>td]:bg-slate-100"><TD bold>Total overdue</TD><TD right>{totalN}</TD><TD right bold>{fmtRup(total)}</TD></tr>
              </tbody>
            </SummaryCard>
          </div>
        );
      }
      case 'top_tpt':
      case 't_top':
        return <TopTptTable title="Top Transporters" withExport />;
      case 't_inact':
        return (
          <TableBox>
            <thead><tr><TH>Transporter</TH><TH right>Last advice</TH><TH right>Period freight</TH></tr></thead>
            <tbody>
              {(data.inactive || []).map((t) => (
                <tr key={t.id} className="odd:bg-white even:bg-primary-50/40"><TD bold>{t.name}</TD><TD right>{t.last_advice_days} days</TD><TD right>{fmtRup(t.amount)}</TD></tr>
              ))}
              {(data.inactive || []).length === 0 && <tr><td colSpan={3} className="text-center py-8 text-slate-400 text-sm">All transporters active in this window.</td></tr>}
            </tbody>
          </TableBox>
        );
      case 't_msme': {
        const msme = transporters.filter((t) => t.is_msme);
        const total = transporters.filter((t) => t.id).length;
        return (
          <div>
            <div className="grid grid-cols-3 gap-2 mb-4">
              <Card label="MSME transporters" value={msme.length} sub={`of ${total}`} color="text-primary-600" />
              <Card label="With outstanding" value={msme.filter((t) => num(t.outstanding) > 0).length} sub="45-day rule applies" color="text-red-600" borderColor="border-red-400" />
              <Card label="Clear" value={msme.filter((t) => num(t.outstanding) === 0).length} sub="nothing owed" color="text-emerald-600" borderColor="border-emerald-400" />
            </div>
            {msme.length > 0 && (
              <TableBox>
                <thead><tr><TH>MSME Transporter</TH><TH right>Freight</TH><TH right>Outstanding</TH></tr></thead>
                <tbody>{msme.map((t) => (
                  <tr key={t.id} className="odd:bg-white even:bg-primary-50/40"><TD bold>{t.name}</TD><TD right>{fmtRup(t.amount)}</TD><TD right color={num(t.outstanding) > 0 ? 'text-amber-600' : 'text-slate-500'}>{fmtRup(t.outstanding)}</TD></tr>
                ))}</tbody>
              </TableBox>
            )}
          </div>
        );
      }
      case 'rcm': {
        const r = data.rcm || {};
        return (
          <div>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
              <Card label="RCM GST 5%" value={fmtINR(r.rcm_gst)} sub={`on ${fmtINR(r.rcm_base)} · ITC claimable`} borderColor="border-violet-400" color="text-violet-600" />
              <Card label="ITC Claimable" value={fmtINR(r.itc_claimable)} sub="RCM + 18% FCM" borderColor="border-emerald-400" color="text-emerald-600" />
              <Card label="Forward-charge" value={fmtINR(r.forward_base)} sub="5% + 18% in bill" borderColor="border-sky-400" color="text-sky-600" />
              <Card label="Exempt" value={fmtINR(r.exempt_base)} sub="non-GTA · no GST" />
            </div>
            <SummaryCard title="GST Treatment by Rule" count={4} countLabel="buckets" right={<ExportBtns />}>
              <thead><tr><TH>Treatment</TH><TH>Rule</TH><TH right>Freight Base</TH><TH right>Rate</TH><TH right>GST</TH><TH right>ITC</TH></tr></thead>
              <tbody>
                <tr className="odd:bg-white even:bg-primary-50/40">
                  <TD bold><Pill tone="rcm">RCM</Pill></TD>
                  <TD color="text-slate-500">GTA, not opted forward — recipient pays 5%</TD>
                  <TD right>{fmtRup(r.rcm_base)}</TD><TD right>5%</TD>
                  <TD right bold color="text-violet-600">{fmtRup(r.rcm_gst)}</TD>
                  <TD right color="text-emerald-600">{fmtRup(r.rcm_gst)}</TD>
                </tr>
                <tr className="odd:bg-white even:bg-primary-50/40">
                  <TD bold><Pill tone="loc">FWD 5%</Pill></TD>
                  <TD color="text-slate-500">GTA opted forward (Annexure V) — 5%, no ITC</TD>
                  <TD right>{fmtRup(r.fwd5_base)}</TD><TD right>5%</TD>
                  <TD right bold color="text-sky-600">{fmtRup(r.fwd5_gst)}</TD>
                  <TD right color="text-slate-400">—</TD>
                </tr>
                <tr className="odd:bg-white even:bg-primary-50/40">
                  <TD bold><Pill tone="out">FWD 18%</Pill></TD>
                  <TD color="text-slate-500">GTA opted forward — 18%, with ITC</TD>
                  <TD right>{fmtRup(r.fwd18_base)}</TD><TD right>18%</TD>
                  <TD right bold color="text-amber-600">{fmtRup(r.fwd18_gst)}</TD>
                  <TD right color="text-emerald-600">{fmtRup(r.fwd18_gst)}</TD>
                </tr>
                <tr className="odd:bg-white even:bg-primary-50/40">
                  <TD bold><Pill tone="fwd">EXEMPT</Pill></TD>
                  <TD color="text-slate-500">Non-GTA / individual truck owner — no GST</TD>
                  <TD right>{fmtRup(r.exempt_base)}</TD><TD right>—</TD>
                  <TD right color="text-slate-400">—</TD><TD right color="text-slate-400">—</TD>
                </tr>
                <tr className="bg-slate-100 font-bold sticky bottom-0 z-20 border-t-2 border-slate-300 [&>td]:bg-slate-100">
                  <TD bold>Total</TD><TD> </TD>
                  <TD right>{fmtRup(num(r.rcm_base) + num(r.fwd5_base) + num(r.fwd18_base) + num(r.exempt_base))}</TD>
                  <TD> </TD>
                  <TD right bold>{fmtRup(num(r.rcm_gst) + num(r.fwd5_gst) + num(r.fwd18_gst))}</TD>
                  <TD right bold color="text-emerald-600">{fmtRup(r.itc_claimable)}</TD>
                </tr>
              </tbody>
            </SummaryCard>
            <div className="bg-primary-50 border border-primary-100 rounded-lg px-4 py-3 text-[11.5px] text-primary-800 leading-relaxed mt-3">
              <b>GTA RCM rules:</b> On GTA freight where the transporter has <b>not</b> opted forward charge, GST is not paid to the transporter — you self-invoice, pay <b>5%</b> under reverse charge, and claim it back as ITC. A GTA that filed <b>Annexure V</b> bills GST forward (5% no-ITC, or 18% with ITC). A <b>non-GTA</b> individual truck owner is <b>exempt</b> — no GST either way.
            </div>
          </div>
        );
      }
      case 'tds': {
        const t = data.tds_194c || {};
        return (
          <SummaryCard title="TDS 194C on Freight" count={2} countLabel="sections" right={<ExportBtns />}>
            <thead><tr><TH>Section</TH><TH right>Freight base</TH><TH right>Rate</TH><TH right>TDS</TH></tr></thead>
            <tbody>
              <tr className="odd:bg-white even:bg-primary-50/40"><TD bold>194C — company</TD><TD right>{fmtRup(t.company_base)}</TD><TD right>2%</TD><TD right bold>{fmtRup(t.company_tds)}</TD></tr>
              <tr className="odd:bg-white even:bg-primary-50/40"><TD bold>194C — individual / HUF</TD><TD right>{fmtRup(t.individual_base)}</TD><TD right>1%</TD><TD right bold>{fmtRup(t.individual_tds)}</TD></tr>
              <tr className="bg-slate-50 font-bold"><TD bold>Total</TD><TD right>{fmtRup(t.total_base)}</TD><TD right></TD><TD right bold>{fmtRup(t.total_tds)}</TD></tr>
            </tbody>
          </SummaryCard>
        );
      }
      case 'ledger': {
        if (ledgerLoading) return <div className="flex items-center justify-center py-24 text-slate-400"><Loader2 size={22} className="animate-spin text-primary-500 mr-2" /> <span className="text-sm">Loading ledger…</span></div>;
        const rows = ledger?.results || [];
        const tptRows = ledger?.transporters || [];
        const tot = ledger?.totals || {};
        return (
          <div>
            <div className="text-[11px] text-slate-500 mb-3">An <b>Advice</b> credits the ledger (we owe the transporter); a <b>Payment</b> debits it. <b>Balance</b> is the running freight payable.</div>
            <div className="flex items-center justify-between gap-3 mb-3 flex-wrap">
              <div className="flex items-center gap-2">
                <div className="inline-flex bg-white border border-slate-300 rounded-lg p-0.5 gap-0.5">
                  <button type="button" onClick={() => setLedgerView('bill')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${ledgerView === 'bill' ? 'bg-primary-600 text-white' : 'text-slate-500 hover:text-primary-600'}`}>Advice-wise</button>
                  <button type="button" onClick={() => setLedgerView('tpt')}
                    className={`px-3 py-1.5 rounded-md text-xs font-bold transition ${ledgerView === 'tpt' ? 'bg-primary-600 text-white' : 'text-slate-500 hover:text-primary-600'}`}>Transporter-wise</button>
                </div>
                <span className="text-[11px] text-slate-400 font-medium">{tot.transporter_count || 0} transporters · {tot.voucher_count || 0} vouchers</span>
              </div>
              <ExportBtns landscape />
            </div>

            {ledgerView === 'bill' ? (
              <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[72vh]">
                <table className="w-full">
                  <thead><tr>
                    <STH sortKey="date" sort={ledgerSort} onSort={toggleLedgerSort}>Date</STH>
                    <STH sortKey="particulars" sort={ledgerSort} onSort={toggleLedgerSort}>Particulars</STH>
                    <STH sortKey="party" sort={ledgerSort} onSort={toggleLedgerSort}>Transporter</STH>
                    <STH sortKey="doc_type" sort={ledgerSort} onSort={toggleLedgerSort}>Vch Type</STH>
                    <STH sortKey="reference" sort={ledgerSort} onSort={toggleLedgerSort}>Vch No</STH>
                    <STH right sortKey="debit" sort={ledgerSort} onSort={toggleLedgerSort}>Debit</STH>
                    <STH right sortKey="credit" sort={ledgerSort} onSort={toggleLedgerSort}>Credit</STH>
                    <STH right sortKey="balance" sort={ledgerSort} onSort={toggleLedgerSort}>Balance</STH>
                    <TH>Attachment</TH>
                  </tr></thead>
                  <tbody>
                    {sortRows(rows, ledgerSort.key, ledgerSort.dir, {
                      debit: (r) => num(r.debit), credit: (r) => num(r.credit),
                      balance: (r) => num(r.balance), date: (r) => r.date || '',
                    }).map((r, i) => (
                      <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                        <TD color="text-slate-800">{fmtDate(r.date)}</TD>
                        <TD>{r.doc_type}{r.sub && <span className="block text-[9px] text-slate-400">{r.sub}</span>}</TD>
                        <TD bold>{r.party}</TD>
                        <TD><VchPill type={r.doc_type} /></TD>
                        <TD>{r.reference || '—'}</TD>
                        <TD right color="text-emerald-700">{num(r.debit) ? fmtRup(r.debit) : ''}</TD>
                        <TD right color="text-rose-600">{num(r.credit) ? fmtRup(r.credit) : ''}</TD>
                        <TD right bold color="text-slate-800">{fmtRup(r.balance)}</TD>
                        <TD>{r.has_attachment ? <AttachmentCell has onView={() => setSlipAdvice({ id: r.advice_id, advice_no: r.reference, transporter: r.party, direction: r.sub || '', amount: r.credit })} /> : <span className="text-slate-300">—</span>}</TD>
                      </tr>
                    ))}
                    {rows.length === 0 && <tr><td colSpan={9} className="text-center py-8 text-slate-400 text-sm">No freight ledger entries in this period.</td></tr>}
                    {rows.length > 0 && (
                      <tr className="bg-slate-100 font-bold sticky bottom-0 z-20 border-t-2 border-slate-300 [&>td]:bg-slate-100">
                        <TD> </TD><TD>Total · {tot.voucher_count} vouchers</TD><TD> </TD><TD> </TD><TD> </TD>
                        <TD right color="text-emerald-700">{fmtRup(tot.total_debit)}</TD>
                        <TD right color="text-rose-600">{fmtRup(tot.total_credit)}</TD>
                        <TD right bold>{fmtRup(tot.closing_balance)}</TD>
                        <TD> </TD>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="bg-white rounded-lg border border-slate-300 shadow-sm overflow-auto max-h-[72vh]">
                <table className="w-full">
                  <thead><tr>
                    <STH sortKey="party" sort={ledgerSort} onSort={toggleLedgerSort}>Transporter</STH>
                    <STH right sortKey="advices" sort={ledgerSort} onSort={toggleLedgerSort}>Advices</STH>
                    <STH right sortKey="payments" sort={ledgerSort} onSort={toggleLedgerSort}>Payments</STH>
                    <STH right sortKey="debit" sort={ledgerSort} onSort={toggleLedgerSort}>Debit</STH>
                    <STH right sortKey="credit" sort={ledgerSort} onSort={toggleLedgerSort}>Credit</STH>
                    <STH right sortKey="closing" sort={ledgerSort} onSort={toggleLedgerSort}>Closing Balance</STH>
                  </tr></thead>
                  <tbody>
                    {sortRows(tptRows, ledgerSort.key, ledgerSort.dir, {
                      debit: (r) => num(r.debit), credit: (r) => num(r.credit),
                      closing: (r) => num(r.closing), advices: (r) => num(r.advices), payments: (r) => num(r.payments),
                    }).map((v, i) => (
                      <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                        <TD bold>{v.party}</TD>
                        <TD right>{num(v.advices)}</TD>
                        <TD right>{num(v.payments)}</TD>
                        <TD right color="text-emerald-700">{num(v.debit) ? fmtRup(v.debit) : ''}</TD>
                        <TD right color="text-rose-600">{num(v.credit) ? fmtRup(v.credit) : ''}</TD>
                        <TD right bold>{fmtRup(v.closing)}</TD>
                      </tr>
                    ))}
                    {tptRows.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-sm">No transporters in this period.</td></tr>}
                    {tptRows.length > 0 && (
                      <tr className="bg-slate-100 font-bold sticky bottom-0 z-20 border-t-2 border-slate-300 [&>td]:bg-slate-100">
                        <TD>Total · {tot.transporter_count} transporters</TD><TD> </TD><TD> </TD>
                        <TD right color="text-emerald-700">{fmtRup(tot.total_debit)}</TD>
                        <TD right color="text-rose-600">{fmtRup(tot.total_credit)}</TD>
                        <TD right bold>{fmtRup(tot.closing_balance)}</TD>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        );
      }
      case 'payeff': {
        const p = data.payment_eff || {};
        if (!p.sampled) return <div className="bg-white rounded-lg border border-slate-300 shadow-sm p-6 text-center text-sm text-slate-500">No settled advices with recorded payment dates in this window yet.</div>;
        return (
          <div className="grid grid-cols-3 gap-2">
            <Card label="Avg days to pay" value={p.avg_days ?? '—'} sub="advice → payment" color="text-primary-600" />
            <Card label="On-time %" value={p.on_time_pct != null ? `${p.on_time_pct}%` : '—'} sub="within 30 days" color="text-emerald-600" borderColor="border-emerald-400" />
            <Card label="Slowest" value={p.slowest_days ?? '—'} sub="days" />
          </div>
        );
      }
      default:
        return null;
    }
  }

  function ByTypeTable() {
    return (
      <SummaryCard title="Freight by Type" count={byType.length} countLabel="directions" right={<ExportBtns />}>
        <thead><tr><TH>Type</TH><TH right>Advices</TH><TH right>Freight</TH><TH right>Share</TH></tr></thead>
        <tbody>
          {byType.map((t, i) => (
            <tr key={i} className="odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
              <TD><Pill tone={t.type === 'Inward' ? 'inw' : t.type === 'Local' ? 'loc' : 'out'}>{t.type}</Pill></TD>
              <TD right>{num(t.count)}</TD><TD right bold>{fmtRup(t.amount)}</TD><TD right>{t.pct}%</TD>
            </tr>
          ))}
          <tr className="bg-slate-50 font-bold"><TD bold>Total</TD><TD right>{data?.advice_count || 0}</TD><TD right bold>{fmtRup(totalFreight)}</TD><TD right>100%</TD></tr>
        </tbody>
      </SummaryCard>
    );
  }

  // ── Render ──
  return createPortal(
    <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col text-[13px] leading-relaxed">
      {/* ── Module bar — same top nav as a normal page (launcher, module pages,
          theme + layout switch, logout). Matches Purchase/Expense workspaces. ── */}
      <TopNav />
      {/* ── Top bar — relative z-50 so its company/profile dropdowns (z-[61])
          paint above the content/sidebar below instead of being clipped. ── */}
      <div className="relative z-50 flex items-center gap-2.5 px-4 py-2 bg-white border-b-2 border-slate-200 flex-shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition"><ChevronLeft size={18} /></button>
        <div className="relative flex-1 min-w-0">
          <button type="button" onClick={() => setCompanyMenuOpen((o) => !o)}
            className="flex items-center gap-2.5 max-w-full rounded-lg px-1.5 py-1 -mx-1.5 hover:bg-primary-50/70 transition">
            <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-primary-500 to-violet-500 text-white flex items-center justify-center font-extrabold text-[13px] flex-shrink-0">{initials}</div>
            <div className="min-w-0 text-left">
              <div className="text-sm font-bold text-slate-900 truncate flex items-center gap-1">
                {companyName}
                <ChevronDown size={13} className={`text-slate-400 transition-transform ${companyMenuOpen ? 'rotate-180' : ''}`} />
              </div>
              <div className="text-[10px] text-slate-400 truncate">{[companyGstin && `GSTIN: ${companyGstin}`, 'Freight workspace'].filter(Boolean).join(' · ')}</div>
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
        <div className="hidden md:flex items-center gap-3.5 text-[11px] font-medium text-slate-600">
          <span>Freight <b className="ml-1 text-primary-600">{fmtINR(totalFreight)}</b></span>
          <span>Paid <b className="ml-1 text-emerald-600">{fmtINR(paid)}</b></span>
          <span>Payable <b className="ml-1 text-amber-600">{fmtINR(payable)}</b></span>
          {rcmGst > 0 && <span>RCM GST <b className="ml-1 text-violet-600">{fmtINR(rcmGst)}</b></span>}
        </div>
        <button onClick={toggleSidebar} title={sidebarOpen ? 'Collapse menu' : 'Expand menu'}
          className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-primary-600 transition ml-2">
          <ChevronLeft size={18} className={`transition-transform ${sidebarOpen ? '' : 'rotate-180'}`} />
        </button>
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-slate-400 hover:text-slate-600 transition"><X size={16} /></button>
      </div>

      <div className="flex flex-1 min-h-0">
        {/* ── Sidebar ── */}
        {sidebarOpen && (
        <div className="flex-shrink-0 w-[250px] bg-white border-r-2 border-slate-200 flex flex-col overflow-hidden">
          <div className="p-3 border-b border-slate-100 flex-shrink-0">
            <button onClick={() => setProfileCollapsed(!profileCollapsed)}
              className="w-full flex items-center justify-between text-[10px] font-semibold text-primary-600">
              <span className="flex items-center gap-1"><span className="w-1.5 h-1.5 rounded-full bg-primary-500"></span> Company Profile</span>
              <ChevronDown size={10} className={`text-slate-400 transition-transform ${profileCollapsed ? '-rotate-90' : ''}`} />
            </button>
            <div className={`overflow-hidden transition-all duration-200 ${profileCollapsed ? 'max-h-0 opacity-0' : 'max-h-[500px] opacity-100 mt-2'}`}>
              <div className="space-y-1 text-[11px]">
                <div className="flex justify-between"><span className="text-slate-600 font-medium">GSTIN</span><span className={`font-semibold tabular-nums ${companyGstin ? 'text-slate-900' : 'text-slate-300'}`}>{companyGstin || '—'}</span></div>
                <div className="border-t border-slate-100 my-1.5 pt-1.5"></div>
                <div className="flex justify-between"><span className="text-slate-600 font-medium">Total Freight</span><span className="font-bold text-primary-600">{fmtINR(totalFreight)}</span></div>
                <div className="flex justify-between"><span className="text-slate-600 font-medium">Paid</span><span className="font-bold text-emerald-600">{fmtINR(paid)}</span></div>
                <div className="flex justify-between"><span className="text-slate-600 font-medium">Payable</span><span className="font-bold text-amber-600">{fmtINR(payable)}</span></div>
                <div className="border-t border-slate-100 my-1.5 pt-1.5"></div>
                <div className="flex justify-between"><span className="text-slate-600 font-medium">Transporters</span><span className="font-bold text-slate-900">{data?.transporter_count ?? 0}</span></div>
                <div className="flex justify-between"><span className="text-slate-600 font-medium">Advices</span><span className="font-bold text-slate-900">{data?.advice_count ?? 0}</span></div>
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1.5">
            {NAV_GROUPS.map((g) => (
              <div key={g.title} className="mb-0.5">
                <button onClick={() => toggleGroup(g.title)}
                  className="w-full flex items-center gap-1 px-2 py-1.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 hover:text-primary-800 hover:bg-primary-50 rounded transition-colors">
                  <ChevronDown size={11} className={`text-primary-400 transition-transform ${expandedGroups[g.title] ? '' : '-rotate-90'}`} />
                  <span>{g.title}</span>
                </button>
                {expandedGroups[g.title] && g.items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeSection === item.id;
                  return (
                    <button key={item.id} onClick={() => selectSection(item.id)}
                      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-[11px] font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold border-l-2 border-primary-600' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'}`}>
                      <Icon size={14} className="flex-shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
        )}

        {/* ── Main content ── */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          <div className="px-5 py-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 flex-shrink-0">
            <h2 className="text-base font-bold text-slate-900 shrink-0">{sectionTitle}</h2>
            <div className="flex items-center gap-2.5 ml-auto">
              {(activeSection === 'bytype' || activeSection === 'overview') && (
                <select value={dir} onChange={(e) => setDir(e.target.value)}
                  className="border border-slate-300 rounded-lg pl-3 pr-8 py-1.5 text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-[130px]">
                  {DIR_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              )}
              <div className="relative flex items-center gap-1.5">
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
                  <Calendar size={11} /> {activePeriod === 'custom' ? `${fmtDate(dateFrom)} — ${fmtDate(dateTo)}` : 'More'}
                </button>
                {showDatePicker && (
                  <div className="absolute right-0 top-full mt-1 z-30 bg-white rounded-lg border border-slate-200 shadow-lg p-3 w-[340px]">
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

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {loading ? (
              <div className="flex items-center justify-center py-24 text-slate-400">
                <Loader2 size={22} className="animate-spin text-primary-500 mr-2" /> <span className="text-sm">Loading…</span>
              </div>
            ) : error ? (
              <div className="flex items-center justify-center py-24 text-slate-400 text-sm">{error}</div>
            ) : renderContent()}
          </div>
        </div>
      </div>
      {slipAdvice && <FreightSlipView advice={slipAdvice} onClose={() => setSlipAdvice(null)} />}
    </div>,
    document.body,
  );
}
