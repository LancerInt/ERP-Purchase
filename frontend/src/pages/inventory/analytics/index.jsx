import { useEffect, useMemo, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { createPortal } from 'react-dom';
import {
  BarChart3, Package, AlertTriangle, Loader2,
  TrendingUp, ArrowRightLeft, Clock, ClipboardCheck, Box, Truck,
  ChevronLeft, ChevronRight, ChevronDown, X, Building2, Check,
  FileSpreadsheet, FileText,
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
import exportToExcel from '../../../utils/exportExcel.js';

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const fmtInt = (v) => (Number(v) || 0).toLocaleString('en-IN');
const fmtDate = (iso) => iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
const fmtPct = (v) => `${Number(v || 0) >= 0 ? '+' : ''}${Number(v || 0).toFixed(1)}%`;

const RM_COLOR = '#10b981';
const PM_COLOR = '#0ea5e9';
const ACCENT = '#0d9488';
const ACCENT2 = '#6366f1';
const WARN_COLOR = '#f59e0b';

const selectCls = 'border border-slate-300 rounded-lg pl-2.5 pr-7 sm:pl-3 sm:pr-8 py-1.5 text-xs sm:text-sm font-medium text-slate-700 bg-white focus:border-primary-400 focus:ring-1 focus:ring-primary-100 min-w-0 sm:min-w-[150px] max-w-[44vw] sm:max-w-none';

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
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2 sm:py-2.5 border-b border-slate-100">
        <div className="flex items-center gap-2 min-w-0">
          <span className={`p-1 rounded-lg shrink-0 ${toneCls}`}><Icon size={15} /></span>
          <div className="min-w-0">
            <h2 className="text-xs sm:text-sm font-semibold text-slate-800 truncate">{title}</h2>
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
      <p className={`text-base sm:text-xl font-bold tabular-nums ${accent || 'text-slate-800'}`}>{value}</p>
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

const TH_BASE = 'sticky top-0 z-10 px-3 py-2.5 text-[10px] font-bold uppercase tracking-wider text-primary-700 bg-slate-100 border-b-2 border-slate-300 border-l border-slate-200 [&:first-child]:border-l-0';
const TH = `text-left ${TH_BASE}`;
const TH_R = `text-right ${TH_BASE}`;
const TD = 'px-2 py-1.5 border-b border-slate-100 border-l border-slate-100 [&:first-child]:border-l-0 text-[11px] text-slate-600';
const TD_R = `${TD} text-right tabular-nums text-slate-800 font-semibold`;
const trCls = 'odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70';

// ── Export infrastructure (mirrored from Purchase workspace) ────────
const slug = (s) => String(s || 'export').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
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
  if (a >= 1e5) return `${(n / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(0)}K`;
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

  const toneColor = { indigo: '#4f46e5', emerald: '#059669', amber: '#d97706', rose: '#dc2626' };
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
    <div class="rfoot"><span>Lancer ERP · Inventory Analytics</span><span>${esc(companyName)}</span></div>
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

function TableExport({ cols, data, filename, title, metaLines = [], landscape, boldRow, kpis, chartSpec, companyName, initials }) {
  const [dlgOpen, setDlgOpen] = useState(false);
  const empty = !data || data.length === 0;
  const btn = 'text-[11px] font-semibold rounded-md px-2.5 py-1 border inline-flex items-center gap-1 transition';
  const firstField = cols[0]?.field;
  const hasNesting = !empty && firstField != null && data.some(r => /^\s/.test(String(r[firstField] ?? '')));
  const isBold = boldRow || (hasNesting ? (row) => !/^\s/.test(String(row[firstField] ?? '')) : null);
  const canChart = !!chartSpec;
  return (
    <div className="flex items-center gap-2">
      <button type="button" title="Download Excel" disabled={empty}
        onClick={() => !empty && exportToExcel(data, cols, filename, 'Sheet1', null, [title, ...metaLines], isBold)}
        className={`${btn} border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50 ${empty ? 'opacity-40 cursor-not-allowed' : ''}`}>
        <FileSpreadsheet size={12} /> Excel
      </button>
      <button type="button" title="Build PDF report" disabled={empty}
        onClick={() => !empty && setDlgOpen(true)}
        className={`${btn} border-slate-300 text-slate-600 bg-white hover:border-primary-400 hover:text-primary-700 ${empty ? 'opacity-40 cursor-not-allowed' : ''}`}>
        <FileText size={12} /> PDF
      </button>
      <ReportDialog
        open={dlgOpen} onClose={() => setDlgOpen(false)} canChart={canChart} defaults={{ landscape }}
        onGenerate={(chosen) => buildReportHtml({
          title, metaLines, cols, data, landscape: chosen.landscape, content: chosen.content,
          chartType: chosen.chartType, kpis, chartSpec, showBanner: chosen.showBanner,
          showTotals: chosen.showTotals, companyName, initials,
        })}
      />
    </div>
  );
}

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
      <div className="relative z-50 flex items-center gap-1.5 sm:gap-2.5 px-2.5 sm:px-4 py-2 bg-white border-b-2 border-slate-200 flex-shrink-0">
        <button onClick={goBack} className="p-1.5 rounded-lg hover:bg-primary-50 text-primary-600 transition"><ChevronLeft size={18} /></button>
        {/* Company switcher */}
        <div className="relative flex-1 min-w-0">
          <button type="button" onClick={() => setCompanyMenuOpen(o => !o)}
            className="flex items-center gap-2.5 max-w-full rounded-lg px-1.5 py-1 -mx-1.5 hover:bg-primary-50/70 transition">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-lg bg-gradient-to-br from-primary-500 to-violet-500 text-white flex items-center justify-center font-extrabold text-[11px] sm:text-[13px] flex-shrink-0">{initials}</div>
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
      <div className="relative z-40 flex items-center gap-1 px-3 py-1.5 bg-white border-b-2 border-slate-200 flex-shrink-0 overflow-x-auto">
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
          <div className="hidden md:block">
            <SidebarNav activeSection={activeSection} selectSection={selectSection} />
          </div>
        )}

        {/* ── Content area ── */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Mobile-only horizontal nav (sidebar mode on small screens) */}
          {isSidebar && (
            <div className="md:hidden relative z-40 flex items-center gap-1 px-3 py-1.5 bg-white border-b border-slate-200 flex-shrink-0 overflow-x-auto">
              {NAV_GROUPS.map(g => {
                const groupActive = g.title === activeGroupTitle;
                const open = openGroup === g.title;
                return (
                  <div key={g.title} className="relative flex-shrink-0">
                    <button onClick={() => setOpenGroup(open ? null : g.title)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold uppercase tracking-wide whitespace-nowrap transition ${groupActive ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50'}`}>
                      <span>{g.title}</span>
                      <ChevronDown size={11} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
                    </button>
                    {open && (
                      <>
                        <div className="fixed inset-0 z-[60]" onClick={() => setOpenGroup(null)} />
                        <div className="absolute left-0 top-full mt-1 z-[61] w-52 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5 max-h-[60vh] overflow-y-auto">
                          {g.items.map(item => {
                            const Icon = item.icon;
                            const isActive = activeSection === item.id;
                            return (
                              <button key={item.id} onClick={() => selectSection(item.id)}
                                className={`w-full flex items-center gap-2 px-3 py-2 text-[12px] text-left font-medium transition-colors ${isActive ? 'bg-primary-50 text-primary-700 font-semibold' : 'text-slate-700 hover:bg-slate-50'}`}>
                                <Icon size={13} className="flex-shrink-0" />
                                <span className="truncate">{item.label}</span>
                                {isActive && <Check size={13} className="text-primary-600 flex-shrink-0 ml-auto" />}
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
          {/* Content header: section title + filters */}
          {(isSidebar || topBandOpen) && (
          <div className="px-3 sm:px-5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 flex-shrink-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 shrink-0">{sectionTitle}</h2>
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
          <div className="flex-1 overflow-y-auto p-3 sm:p-5 bg-slate-50/40">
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
                  <SectionCard icon={Package} title="Stock by Warehouse" tone="teal"
                    right={<TableExport cols={[{field:'name',header:'Warehouse'},{field:'rm',header:'RM Qty'},{field:'pm',header:'PM Qty'}]}
                      data={whChart} filename={`inv-by-warehouse-${slug(companyName)}`} title="Stock by Warehouse"
                      chartSpec={{labelField:'name',valueField:'rm'}} companyName={companyName} initials={initials} />}>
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
                    {whChart.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-200">
                        <table className="w-full">
                          <thead><tr>
                            <th className={TH}>Warehouse</th><th className={TH_R}>RM Qty</th><th className={TH_R}>PM Qty</th>
                          </tr></thead>
                          <tbody>
                            {whChart.map((w, i) => (
                              <tr key={i} className={trCls}>
                                <td className={`${TD} font-semibold text-slate-800`}>{w.name}</td>
                                <td className={TD_R}>{fmtQty(w.rm)}</td>
                                <td className={TD_R}>{fmtQty(w.pm)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </SectionCard>
                )}

                {/* ═══════ TOP PRODUCTS ═══════ */}
                {activeSection === 'top_prod' && (
                  <SectionCard icon={TrendingUp} title="Top Products by On-Hand" subtitle="Highest-quantity items currently in stock" tone="teal"
                    right={<TableExport cols={[{field:'name',header:'Product'},{field:'qty',header:'On-Hand'},{field:'cat',header:'Category'},{field:'uom',header:'UOM'}]}
                      data={topProducts} filename={`inv-top-products-${slug(companyName)}`} title="Top Products by On-Hand"
                      chartSpec={{labelField:'name',valueField:'qty'}} companyName={companyName} initials={initials} />}>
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
                    {topProducts.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-200">
                        <table className="w-full">
                          <thead><tr>
                            <th className={TH}>Product</th><th className={TH_R}>On-Hand</th><th className={TH}>Category</th><th className={TH}>UOM</th>
                          </tr></thead>
                          <tbody>
                            {topProducts.map((p, i) => (
                              <tr key={i} className={trCls}>
                                <td className={`${TD} font-semibold text-slate-800`}>{p.name}</td>
                                <td className={TD_R}>{fmtQty(p.qty)}</td>
                                <td className={TD}><CatChip cat={p.cat} /></td>
                                <td className={TD}>{p.uom}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </SectionCard>
                )}

                {/* ═══════ LOW STOCK ═══════ */}
                {activeSection === 'low_stock' && (
                  <SectionCard icon={AlertTriangle} title="Low Stock & Reorder Alerts" tone="rose"
                    right={<div className="flex items-center gap-2">
                      {lowStock.filter(r => r.stock_status === 'negative').length > 0 &&
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-red-50 text-red-600">
                          {lowStock.filter(r => r.stock_status === 'negative').length} negative
                        </span>}
                      <TableExport cols={[{field:'product',header:'Product'},{field:'warehouse',header:'Warehouse'},{field:'category',header:'Cat'},{field:'on_hand',header:'On-Hand'},{field:'reorder_level',header:'Reorder'},{field:'deficit',header:'Deficit'},{field:'stock_status',header:'Status'}]}
                        data={lowStock} filename={`inv-low-stock-${slug(companyName)}`} title="Low Stock & Reorder Alerts"
                        companyName={companyName} initials={initials} />
                    </div>}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={TH}>Warehouse</th><th className={TH}>Cat</th>
                          <th className={TH_R}>On-Hand</th><th className={TH_R}>Reorder</th>
                          <th className={TH_R}>Deficit</th><th className={TH}>Status</th>
                        </tr></thead>
                        <tbody>
                          {lowStock.length === 0 && <tr><td colSpan={7} className="text-center py-8 text-slate-400 text-xs">All items above reorder level</td></tr>}
                          {lowStock.map((r, i) => (
                            <tr key={i} className={trCls}>
                              <td className={`${TD} font-semibold text-slate-800`}>{r.product}</td>
                              <td className={TD}>{r.warehouse}</td>
                              <td className={TD}><CatChip cat={r.category} /></td>
                              <td className={`${TD_R} ${r.stock_status === 'negative' ? 'text-red-600' : r.stock_status === 'low' ? 'text-amber-600' : ''}`}>
                                {fmtQty(r.on_hand)} {r.uom}</td>
                              <td className={TD_R}>{fmtQty(r.reorder_level)} {r.uom}</td>
                              <td className={`${TD_R} ${Number(r.deficit) < 0 ? 'text-red-600' : 'text-amber-600'}`}>{fmtQty(r.deficit)}</td>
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
                  <SectionCard icon={ClipboardCheck} title="Declaration Variance" subtitle="Physical count vs system stock" tone="indigo"
                    right={<TableExport cols={[{field:'product',header:'Product'},{field:'declared_qty',header:'Declared'},{field:'system_qty',header:'System'},{field:'variance_pct',header:'Var %'}]}
                      data={declVariance} filename={`inv-decl-variance-${slug(companyName)}`} title="Declaration Variance"
                      companyName={companyName} initials={initials} />}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={TH_R}>Declared</th>
                          <th className={TH_R}>System</th><th className={TH_R}>Var %</th>
                        </tr></thead>
                        <tbody>
                          {declVariance.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">No declarations to compare</td></tr>}
                          {declVariance.map((r, i) => (
                            <tr key={i} className={trCls}>
                              <td className={`${TD} font-semibold text-slate-800`}>{r.product}</td>
                              <td className={TD_R}>{fmtQty(r.declared_qty)}</td>
                              <td className={TD_R}>{fmtQty(r.system_qty)}</td>
                              <td className={`${TD_R} ${r.variance_pct?.startsWith('-') ? 'text-red-600' : 'text-emerald-600'}`}>{r.variance_pct}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </SectionCard>
                )}

                {/* ═══════ SLOW MOVERS ═══════ */}
                {activeSection === 'slow' && (
                  <SectionCard icon={Clock} title="Slow Movers" subtitle="No issues in 30+ days" tone="amber"
                    right={<TableExport cols={[{field:'product',header:'Product'},{field:'on_hand',header:'On-Hand'},{field:'days_idle',header:'Days Idle'}]}
                      data={slowMovers} filename={`inv-slow-movers-${slug(companyName)}`} title="Slow Movers"
                      companyName={companyName} initials={initials} />}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Product</th><th className={TH_R}>On-Hand</th>
                          <th className={TH_R}>Idle</th><th className={TH}>Age</th>
                        </tr></thead>
                        <tbody>
                          {slowMovers.length === 0 && <tr><td colSpan={4} className="text-center py-8 text-slate-400 text-xs">All items active</td></tr>}
                          {slowMovers.map((r, i) => (
                            <tr key={i} className={trCls}>
                              <td className={`${TD} font-semibold text-slate-800`}>{r.product}</td>
                              <td className={TD_R}>{fmtQty(r.on_hand)} {r.uom}</td>
                              <td className={TD_R}>{r.days_idle}d</td>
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
                  <SectionCard icon={TrendingUp} title="Monthly Consumption" tone="teal"
                    right={<TableExport cols={[{field:'name',header:'Month'},{field:'count',header:'Issues'},{field:'qty',header:'Qty'}]}
                      data={monthlyIssues} filename={`inv-monthly-issues-${slug(companyName)}`} title="Monthly Consumption"
                      chartSpec={{labelField:'name',valueField:'count'}} companyName={companyName} initials={initials} />}>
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
                    {monthlyIssues.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-200">
                        <table className="w-full">
                          <thead><tr>
                            <th className={TH}>Month</th><th className={TH_R}>Issues</th><th className={TH_R}>Qty</th>
                          </tr></thead>
                          <tbody>
                            {monthlyIssues.map((m, i) => (
                              <tr key={i} className={trCls}>
                                <td className={`${TD} font-semibold text-slate-800`}>{m.name}</td>
                                <td className={TD_R}>{fmtInt(m.count)}</td>
                                <td className={TD_R}>{fmtQty(m.qty)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </SectionCard>
                )}

                {/* ═══════ TOP ISSUED ═══════ */}
                {activeSection === 'top_issue' && (
                  <SectionCard icon={Package} title="Top Issued Products" tone="indigo"
                    right={<TableExport cols={[{field:'name',header:'Product'},{field:'qty',header:'Qty'},{field:'uom',header:'UOM'}]}
                      data={topIssued} filename={`inv-top-issued-${slug(companyName)}`} title="Top Issued Products"
                      chartSpec={{labelField:'name',valueField:'qty'}} companyName={companyName} initials={initials} />}>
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
                    {topIssued.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-200">
                        <table className="w-full">
                          <thead><tr>
                            <th className={TH}>Product</th><th className={TH_R}>Qty</th><th className={TH}>UOM</th>
                          </tr></thead>
                          <tbody>
                            {topIssued.map((p, i) => (
                              <tr key={i} className={trCls}>
                                <td className={`${TD} font-semibold text-slate-800`}>{p.name}</td>
                                <td className={TD_R}>{fmtQty(p.qty)}</td>
                                <td className={TD}>{p.uom}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </SectionCard>
                )}

                {/* ═══════ RECENT ISSUES ═══════ */}
                {activeSection === 'recent_i' && (
                  <SectionCard icon={Box} title="Recent Issues" tone="slate"
                    right={<TableExport cols={[{field:'date',header:'Date'},{field:'product',header:'Product'},{field:'warehouse',header:'Warehouse'},{field:'quantity',header:'Qty'},{field:'uom',header:'UOM'},{field:'note',header:'Note'}]}
                      data={recentIssues} filename={`inv-recent-issues-${slug(companyName)}`} title="Recent Issues"
                      companyName={companyName} initials={initials} landscape />}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Date</th><th className={TH}>Product</th><th className={TH}>Warehouse</th>
                          <th className={TH_R}>Qty</th><th className={TH}>UOM</th><th className={TH}>Note</th>
                        </tr></thead>
                        <tbody>
                          {recentIssues.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent issues</td></tr>}
                          {recentIssues.map((r, i) => (
                            <tr key={i} className={trCls}>
                              <td className={TD}>{fmtDate(r.date)}</td>
                              <td className={`${TD} font-semibold text-slate-800`}>{r.product}</td>
                              <td className={TD}>{r.warehouse}</td>
                              <td className={TD_R}>{fmtQty(r.quantity)}</td>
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
                  <SectionCard icon={Truck} title="Transfer Volume" subtitle="Last 3 months" tone="teal"
                    right={<TableExport cols={[{field:'name',header:'Route'},{field:'count',header:'DCs'}]}
                      data={transferVolume} filename={`inv-transfers-${slug(companyName)}`} title="Transfer Volume"
                      chartSpec={{labelField:'name',valueField:'count'}} companyName={companyName} initials={initials} />}>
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
                    {transferVolume.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-200">
                        <table className="w-full">
                          <thead><tr>
                            <th className={TH}>Route</th><th className={TH_R}>DCs</th>
                          </tr></thead>
                          <tbody>
                            {transferVolume.map((t, i) => (
                              <tr key={i} className={trCls}>
                                <td className={`${TD} font-semibold text-slate-800`}>{t.name}</td>
                                <td className={TD_R}>{fmtInt(t.count)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </SectionCard>
                )}

                {/* ═══════ MOVEMENT TYPES ═══════ */}
                {activeSection === 'move_type' && (
                  <SectionCard icon={ArrowRightLeft} title="Movement Types" tone="indigo"
                    right={<TableExport cols={[{field:'name',header:'Type'},{field:'value',header:'Count'}]}
                      data={moveTypes} filename={`inv-move-types-${slug(companyName)}`} title="Movement Types"
                      chartSpec={{labelField:'name',valueField:'value'}} companyName={companyName} initials={initials} />}>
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
                  <SectionCard icon={Truck} title="Recent Transfers" tone="slate"
                    right={<TableExport cols={[{field:'date',header:'Date'},{field:'dc_no',header:'DC No'},{field:'from_warehouse',header:'From'},{field:'to_warehouse',header:'To'},{field:'line_count',header:'Items'},{field:'status',header:'Status'}]}
                      data={recentTransfers} filename={`inv-recent-transfers-${slug(companyName)}`} title="Recent Transfers"
                      companyName={companyName} initials={initials} landscape />}>
                    <div className="overflow-x-auto">
                      <table className="w-full">
                        <thead><tr>
                          <th className={TH}>Date</th><th className={TH}>DC No</th><th className={TH}>From</th>
                          <th className={TH}>To</th><th className={TH_R}>Items</th><th className={TH}>Status</th>
                        </tr></thead>
                        <tbody>
                          {recentTransfers.length === 0 && <tr><td colSpan={6} className="text-center py-8 text-slate-400 text-xs">No recent transfers</td></tr>}
                          {recentTransfers.map((r, i) => (
                            <tr key={i} className={trCls} style={{ cursor: 'pointer' }}
                              onClick={() => r.id && navigate(`/inventory/transfers/${r.id}`)}>
                              <td className={TD}>{fmtDate(r.date)}</td>
                              <td className={`${TD} font-semibold text-slate-800`}>{r.dc_no || '—'}</td>
                              <td className={TD}>{r.from_warehouse}</td>
                              <td className={TD}>{r.to_warehouse}</td>
                              <td className={TD_R}>{r.line_count}</td>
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
