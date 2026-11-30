/**
 * TableExport — a shared Excel + PDF export control for analytics tables,
 * extracted from the Purchase Workspace so other workspaces (Freight, Finance,
 * Inventory) use the identical export UI and report styling.
 *
 * Usage:
 *   <TableExport cols={cols} data={data} filename="freight-this-week"
 *     title="Freight — This Week" metaLines={[...]} kpis={[...]}
 *     companyName={companyName} initials={initials} />
 *
 * cols: [{ field, header }]  ·  data: [{ [field]: value }]  (strings already
 * formatted). A row whose first-column value starts with spaces is treated as a
 * nested detail row (its parent is bolded in Excel + PDF).
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileSpreadsheet, FileText, X } from 'lucide-react';
import exportToExcel from '../../utils/exportExcel.js';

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
const _esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const _INDIGO_SHADES = ['#4f46e5', '#6366f1', '#818cf8', '#a5b4fc', '#c7d2fe', '#4338ca', '#3730a3', '#6d28d9'];
const _PIE_COLORS = ['#4f46e5', '#059669', '#d97706', '#dc2626', '#0284c7', '#7c3aed', '#94a3b8'];

function buildChartSvg(points, chartType) {
  const pts = points.filter((p) => p && isFinite(p.value)).slice();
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
  const max = Math.max(1, ...data.map((p) => p.value));
  const W = 560, H = 170, padB = 34, padL = 8, padT = 16, plotH = H - padB - padT;
  const axis = `<line x1="${padL}" y1="${H - padB}" x2="${W - 8}" y2="${H - padB}" stroke="#cbd5e1"/>`;

  if (chartType === 'line') {
    const n = data.length; const step = (W - padL - 16) / Math.max(1, n - 1);
    const pxy = data.map((p, i) => [padL + i * step, padT + plotH - (p.value / max) * plotH]);
    const poly = pxy.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    const dots = pxy.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.5" fill="#4f46e5"/>`).join('');
    const labels = data.map((p, i) => `<text x="${(padL + i * step).toFixed(1)}" y="${H - padB + 12}" font-size="7" fill="#64748b" text-anchor="middle">${_esc(trunc(p.label))}</text>`).join('');
    const grid = [0.25, 0.5, 0.75, 1].map((f) => `<line x1="${padL}" y1="${(padT + plotH - f * plotH).toFixed(1)}" x2="${W - 8}" y2="${(padT + plotH - f * plotH).toFixed(1)}" stroke="#eef2f7"/>`).join('');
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
    companyName = '', initials = 'SB', footerText = 'Lancer ERP',
  } = opts;
  const esc = _esc;
  const firstField = cols[0]?.field;
  const isParent = (r) => firstField != null && !/^\s/.test(String(r[firstField] ?? ''));
  const hasNesting = data.some((r) => firstField != null && /^\s/.test(String(r[firstField] ?? '')));

  const wantSummary = content === 'summary_table' || content === 'everything';
  const wantChart = (content === 'table_chart' || content === 'everything') && !!chartSpec;

  const toneColor = { indigo: '#4f46e5', emerald: '#059669', amber: '#d97706', rose: '#dc2626' };
  const kpiHtml = (wantSummary && kpis.length) ? `<div class="kpis">${kpis.map((k) => {
    const c = toneColor[k.tone] || '#4f46e5';
    return `<div class="kpi" style="border-top-color:${c}"><div class="k">${esc(k.label)}</div><div class="v" style="color:${c}">${esc(k.value)}</div></div>`;
  }).join('')}</div>` : '';

  let chartHtml = '';
  if (wantChart) {
    const src = hasNesting ? data.filter(isParent) : data;
    const points = src
      .filter((r) => !/^total/i.test(String(r[firstField] ?? '').trim()))
      .map((r) => ({ label: String(r[chartSpec.labelField] ?? ''), value: parseNum(r[chartSpec.valueField]) }))
      .filter((p) => p.value > 0);
    const svg = buildChartSvg(points, chartType);
    if (svg) {
      const lblHdr = (cols.find((c) => c.field === chartSpec.labelField)?.header) || 'Item';
      const valHdr = (cols.find((c) => c.field === chartSpec.valueField)?.header) || 'Value';
      chartHtml = `<p class="sec">${esc(lblHdr)} by ${esc(valHdr)}</p><div class="chart">${svg}</div>`;
    }
  }

  const thead = `<tr>${cols.map((c, i) => `<th style="text-align:${i === 0 ? 'left' : 'right'}">${esc(c.header)}</th>`).join('')}</tr>`;
  const lastIsTotal = showTotals && data.length && /^total|^closing/i.test(String(data[data.length - 1][firstField] ?? '').trim());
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
    <div class="rfoot"><span>${esc(footerText)}</span><span>${esc(companyName)}</span></div>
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
      <button type="button" onClick={() => set((v) => !v)}
        className={`w-[34px] h-[19px] rounded-full relative transition ${on ? 'bg-indigo-600' : 'bg-slate-300'}`}>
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
            {OPTS.map((o) => (
              <button key={o.v} type="button" onClick={() => setContent(o.v)}
                className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg border text-left mb-1.5 transition ${content === o.v ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-indigo-300'}`}>
                <span className={`w-3.5 h-3.5 rounded-full border-2 flex-shrink-0 relative ${content === o.v ? 'border-indigo-600' : 'border-slate-300'}`}>
                  {content === o.v && <span className="absolute inset-0.5 rounded-full bg-indigo-600" />}
                </span>
                <span><span className="block text-[12.5px] font-semibold text-slate-800">{o.d}</span><span className="block text-[10.5px] text-slate-400">{o.s}</span></span>
              </button>
            ))}
          </div>
          {canChart && wantsChart && (
            <div>
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-2">Chart type</p>
              <div className="flex gap-1.5">
                {['bar', 'line', 'pie'].map((t) => (
                  <button key={t} type="button" onClick={() => setChartType(t)}
                    className={`text-[11.5px] font-bold rounded-lg px-3 py-1.5 border capitalize transition ${chartType === t ? 'bg-indigo-600 text-white border-indigo-600' : 'bg-white text-slate-600 border-slate-200 hover:border-indigo-300'}`}>{t}</button>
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
            className="text-[12.5px] font-bold rounded-lg px-3.5 py-2 bg-indigo-600 text-white hover:bg-indigo-700">Preview &amp; download</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default function TableExport({ cols, data, filename, title, metaLines = [], landscape, boldRow, kpis, chartSpec, companyName, initials, footerText }) {
  const [dlgOpen, setDlgOpen] = useState(false);
  if (!data || data.length === 0) return null;
  const btn = 'text-[11px] font-semibold rounded-md px-2.5 py-1 border inline-flex items-center gap-1 transition';
  const firstField = cols[0]?.field;
  const hasNesting = firstField != null && data.some((r) => /^\s/.test(String(r[firstField] ?? '')));
  const isBold = boldRow || (hasNesting ? (row) => !/^\s/.test(String(row[firstField] ?? '')) : null);
  const canChart = !!chartSpec;
  return (
    <div className="flex items-center gap-2">
      <button type="button" title="Download Excel"
        onClick={() => exportToExcel(data, cols, filename, 'Sheet1', null, [title, ...metaLines], isBold)}
        className={`${btn} border-emerald-200 text-emerald-700 bg-white hover:bg-emerald-50`}>
        <FileSpreadsheet size={12} /> Excel
      </button>
      <button type="button" title="Build PDF report"
        onClick={() => setDlgOpen(true)}
        className={`${btn} border-slate-300 text-slate-600 bg-white hover:border-indigo-400 hover:text-indigo-700`}>
        <FileText size={12} /> PDF
      </button>
      <ReportDialog
        open={dlgOpen} onClose={() => setDlgOpen(false)} canChart={canChart} defaults={{ landscape }}
        onGenerate={(chosen) => buildReportHtml({
          title, metaLines, cols, data, landscape: chosen.landscape, content: chosen.content,
          chartType: chosen.chartType, kpis, chartSpec, showBanner: chosen.showBanner,
          showTotals: chosen.showTotals, companyName, initials, footerText,
        })}
      />
    </div>
  );
}
