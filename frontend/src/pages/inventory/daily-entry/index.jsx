// Daily Stock Entry â€” the factory floor screen (phone first, works on PC too).
// 1. pick the movement: Used / Returned / Damage / Scrap   (Received = Receipts)
// 2. find items (search or recently used) â€” stock in hand is shown
// 3. type quantities; see the balance after each; several items at once
// 4. Review â†’ Confirm once. If any line is wrong nothing is saved and the line
//    says why. Without internet the entry is kept on the phone and sent later;
//    the server checks the stock again then and flags a conflict for review.
// Server: /api/purchase/stock/entry/ (purchase/stock_entry_views.py).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Search, X, Undo2, PackagePlus, ChevronRight } from 'lucide-react';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import apiClient from '../../../utils/api.js';
import { confirm } from '@/components/common/confirm';
import VoiceDictation, { STOCK_LANGUAGES as LANGUAGES } from '../../../components/common/VoiceDictation.jsx';

// "two hundred and fifty" / "250" / "2,500" â†’ 250 / 2500. Returns '' if no number heard.
const WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES = { hundred: 100, thousand: 1000, lakh: 100000, lakhs: 100000 };
function spokenNumber(text) {
  const t = String(text || '').toLowerCase().replace(/,/g, '');
  const digits = t.match(/\d+(\.\d+)?/);
  if (digits) return digits[0];
  let total = 0, cur = 0, heard = false;
  for (const raw of t.split(/[\s-]+/)) {
    const w = raw.replace(/[^a-z]/g, '');   // voice typing adds full stops / commas
    if (w in WORDS) { cur += WORDS[w]; heard = true; }
    else if (w === 'hundred') { cur = (cur || 1) * 100; heard = true; }
    else if (w in SCALES) { total += (cur || 1) * SCALES[w]; cur = 0; heard = true; }
  }
  return heard ? String(total + cur) : '';
}

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });
const localToday = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const dmy = (iso) => (iso ? iso.split('-').reverse().join('-') : '');
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};

const TYPES = [
  { value: 'USAGE', label: 'Used', hint: 'Taken for production', out: true, on: 'bg-rose-600 border-rose-600 text-white', chip: 'bg-rose-50 text-rose-700 border-rose-200' },
  { value: 'RETURN', label: 'Returned', hint: 'Came back to the store', out: false, on: 'bg-teal-600 border-teal-600 text-white', chip: 'bg-teal-50 text-teal-700 border-teal-200' },
  { value: 'DAMAGE', label: 'Damage', hint: 'Broken / spoiled', out: true, on: 'bg-amber-600 border-amber-600 text-white', chip: 'bg-amber-50 text-amber-700 border-amber-200' },
  { value: 'SCRAP', label: 'Scrap', hint: 'Thrown away', out: true, on: 'bg-slate-700 border-slate-700 text-white', chip: 'bg-slate-100 text-slate-700 border-slate-300' },
];
const typeOf = (v) => TYPES.find((t) => t.value === v) || TYPES[0];

export default function DailyStockEntry() {
  const [wh, setWh] = useState(() => store.get('dse.wh', ''));
  const [date, setDate] = useState(localToday());
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [mtype, setMtype] = useState('USAGE');
  const [q, setQ] = useState('');
  const [lines, setLines] = useState([]);           // [{ key, product_id, product, sku, uom, on_hand, qty, error }]
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [reviewing, setReviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');
  const [lang, setLang] = useState(() => {
    const v = store.get('dse.lang', 'en-IN');
    return LANGUAGES.some((l) => l.code === v) ? v : 'en-IN';
  });
  const changeLang = (v) => { setLang(v); store.set('dse.lang', v); };

  const t = typeOf(mtype);
  const needsReason = mtype === 'DAMAGE' || mtype === 'SCRAP';

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const p = new URLSearchParams({ date });
      if (wh) p.set('warehouse', wh);
      const { data: d } = await apiClient.get(`/api/purchase/stock/entry/?${p.toString()}`);
      setData(d);
      if (d.warehouse_id !== wh) { setWh(d.warehouse_id); store.set('dse.wh', d.warehouse_id); }
    } catch (err) {
      setData(null);
      setLoadError(err.response?.data?.detail || err.message || 'Could not load the stock.');
    } finally {
      setLoading(false);
    }
  }, [wh, date]);
  useEffect(() => { load(); }, [load]);

  const items = data?.items || [];
  const byId = useMemo(() => new Map(items.map((i) => [i.product_id, i])), [items]);
  const recentKey = `dse.recent.${wh}`;
  const recent = (store.get(recentKey, []) || []).map((id) => byId.get(id)).filter(Boolean);

  const results = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return items.filter((i) => {
      const hay = `${i.product} ${i.sku}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    }).slice(0, 30);
  }, [q, items]);

  // Balance after, per product, across every line for it in this entry.
  const takeByProduct = useMemo(() => {
    const m = new Map();
    for (const l of lines) m.set(l.product_id, (m.get(l.product_id) || 0) + Number(l.qty || 0));
    return m;
  }, [lines]);
  const afterFor = (l) => {
    const total = takeByProduct.get(l.product_id) || 0;
    return t.out ? Number(l.on_hand) - total : Number(l.on_hand) + total;
  };
  const beforeOpening = (l) => l.opening_date && date <= l.opening_date;
  const lineProblem = (l) => {
    if (l.error) return l.error;
    if (beforeOpening(l)) return `Opening stock is as on ${dmy(l.opening_date)}. Pick a later date.`;
    if (!Number(l.qty)) return '';
    if (Number(l.qty) < 0) return 'Quantity cannot be below zero.';
    if (t.out && afterFor(l) < 0) return `Only ${fmtQty(l.on_hand)} in stock.`;
    return '';
  };
  const ready = lines.length > 0 && lines.every((l) => Number(l.qty) > 0 && !lineProblem(l))
    && (!needsReason || note.trim()) && date <= (data?.today || localToday());

  const addItem = (it) => {
    setFormError('');
    setLines((ls) => (ls.some((l) => l.product_id === it.product_id) ? ls
      : [...ls, { key: `${it.product_id}-${Date.now()}`, ...it, qty: '', error: '' }]));
    setQ('');
    setTimeout(() => {
      const el = document.getElementById(`qty-${it.product_id}`);
      if (el) el.focus();
    }, 50);
  };
  const setQty = (key, qty) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, qty, error: '' } : l)));
  const removeLine = (key) => setLines((ls) => ls.filter((l) => l.key !== key));
  const resetEntry = () => { setLines([]); setReference(''); setNote(''); setReviewing(false); setFormError(''); };

  const changeWh = (v) => {
    if (lines.length) { toast.error('Save or clear the items first, then change the warehouse.'); return; }
    setWh(v); store.set('dse.wh', v);
  };

  const save = async () => {
    setSaving(true);
    setFormError('');
    const payload = {
      warehouse: wh, date, movement_type: mtype, reference, note,
      lines: lines.map((l) => ({ product: l.product_id, quantity: l.qty, uom: l.uom })),
    };
    try {
      const res = await apiClient.post('/api/purchase/stock/entry/', payload, {
        offline: { queue: true, label: `Stock ${t.label.toLowerCase()} (${lines.length} item${lines.length > 1 ? 's' : ''})`, kind: 'stock-entry', clientId: false },
      });
      const ids = [...new Set([...lines.map((l) => l.product_id), ...(store.get(recentKey, []) || [])])].slice(0, 8);
      store.set(recentKey, ids);
      if (res.offlineQueued) {
        toast.success('No internet: saved on this phone. It will be sent when you are back online.', { duration: 6000 });
      } else {
        toast.success(`${t.label}: ${lines.length} item${lines.length > 1 ? 's' : ''} saved.`);
      }
      resetEntry();
      load();
    } catch (err) {
      const d = err.response?.data || {};
      const errs = d.errors || [];
      if (errs.length) {
        setLines((ls) => ls.map((l, i) => {
          const e = errs.find((x) => x.line === i);
          return e ? { ...l, error: e.message } : l;
        }));
      }
      setFormError(d.detail || 'Could not save. Check the entry and try again.');
      setReviewing(false);
    } finally {
      setSaving(false);
    }
  };

  const undo = async (e) => {
    const ok = await confirm({
      title: 'Undo this entry?',
      message: `${e.label} ${fmtQty(e.quantity)} ${e.uom} of ${e.product} will be removed.`,
      confirmLabel: 'Undo', isDangerous: true,
    });
    if (!ok) return;
    try {
      await apiClient.delete(`/api/purchase/stock/entry/${e.id}/`);
      toast.success('Entry removed.');
      load();
    } catch (err) {
      toast.error(err.response?.data?.detail || 'Could not undo it.');
    }
  };

  const whName = data?.warehouse || '';
  return (
    <MainLayout>
      <PageHeader
        title="Daily Stock Entry"
        subtitle="Record material used, returned, damaged or scrapped. Received comes from Receipts."
        breadcrumbs={[{ label: 'Inventory', href: '/purchase/stock' }, { label: 'Daily Stock Entry' }]}
      />

      <div className="max-w-xl mx-auto grid gap-3 pb-24">
        {/* Where and when */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 grid grid-cols-2 gap-2">
          <label className="text-[11px] font-semibold text-slate-500 grid gap-1">Warehouse
            <select value={wh} onChange={(e) => changeWh(e.target.value)}
              className="h-11 px-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 bg-white">
              {(data?.warehouses || []).map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </label>
          <label className="text-[11px] font-semibold text-slate-500 grid gap-1">Date
            <input type="date" value={date} max={data?.today || localToday()} onChange={(e) => setDate(e.target.value || localToday())}
              className="h-11 px-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800" />
          </label>
          <label className="col-span-2 text-[11px] font-semibold text-slate-500 flex items-center justify-between gap-2">
            <span>ðŸŽ¤ Speak in</span>
            <select value={lang} onChange={(e) => changeLang(e.target.value)}
              className="h-9 px-2 rounded-lg border border-slate-300 text-sm text-slate-700 bg-white flex-1 max-w-[220px]">
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}{l.label !== l.name ? ` (${l.name})` : ''}</option>)}
            </select>
          </label>
        </div>

        {loadError && <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">{loadError}</div>}

        {!reviewing && (
          <>
            {/* 1. Movement */}
            <div className="bg-white border border-slate-200 rounded-xl p-3 grid gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">1 Â· What happened?</span>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Movement">
                {TYPES.map((x) => (
                  <button key={x.value} type="button" role="radio" aria-checked={mtype === x.value}
                    onClick={() => { setMtype(x.value); setFormError(''); setLines((ls) => ls.map((l) => ({ ...l, error: '' }))); }}
                    className={`h-14 rounded-xl border text-left px-3 ${mtype === x.value ? x.on : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'}`}>
                    <span className="block text-base font-bold leading-tight">{x.label}</span>
                    <span className={`block text-[11px] ${mtype === x.value ? 'text-white/85' : 'text-slate-400'}`}>{x.hint}</span>
                  </button>
                ))}
              </div>
              <Link to="/purchase/receipts/new" className="flex items-center justify-between text-xs text-teal-700 font-semibold bg-teal-50 border border-teal-100 rounded-lg px-3 py-2">
                <span className="flex items-center gap-2"><PackagePlus size={14} /> Material received? Enter it as a Receipt</span>
                <ChevronRight size={14} />
              </Link>
            </div>

            {/* 2. Items */}
            <div className="bg-white border border-slate-200 rounded-xl p-3 grid gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">2 Â· Which items?</span>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type or say the item, e.g. naga 100"
                    className="w-full h-11 pl-9 pr-9 rounded-lg border border-slate-300 text-sm" aria-label="Find item" />
                  {q && <button type="button" onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 p-1" aria-label="Clear search"><X size={16} /></button>}
                </div>
                <VoiceDictation large single lang={lang} title="Say the item name" onText={(txt) => setQ(txt.replace(/[.,!?]+$/, ''))} />
              </div>
              {loading && <p className="text-sm text-slate-400 px-1">Loading itemsâ€¦</p>}
              {q && !loading && (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-72 overflow-auto">
                  {results.length ? results.map((it) => (
                    <button key={it.product_id} type="button" onClick={() => addItem(it)}
                      className="w-full text-left px-3 py-2.5 hover:bg-teal-50 flex items-center justify-between gap-3">
                      <span className="min-w-0"><span className="block text-sm font-semibold text-slate-800 truncate">{it.product}</span>
                        <span className="block text-[11px] text-slate-400">{it.sku}</span></span>
                      <span className="text-right shrink-0"><span className="block text-sm font-bold text-indigo-700">{fmtQty(it.on_hand)}</span>
                        <span className="block text-[10px] text-slate-400">{it.uom || 'in stock'}</span></span>
                    </button>
                  )) : <p className="text-sm text-slate-400 px-3 py-3">No item at {whName} matches "{q}".</p>}
                </div>
              )}
              {!q && recent.length > 0 && (
                <div className="grid gap-1">
                  <span className="text-[11px] text-slate-400 px-1">Recently used</span>
                  <div className="flex flex-wrap gap-1.5">
                    {recent.map((it) => (
                      <button key={it.product_id} type="button" onClick={() => addItem(it)}
                        className="text-xs border border-slate-300 rounded-full px-3 py-1.5 bg-white hover:bg-teal-50 hover:border-teal-300 text-slate-700">
                        {it.product} <span className="text-slate-400">Â· {fmtQty(it.on_hand)}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {!q && !recent.length && !loading && <p className="text-xs text-slate-400 px-1">Search for an item to add it. Items you use often appear here next time.</p>}

              {/* Lines */}
              {lines.map((l) => {
                const after = afterFor(l);
                const problem = lineProblem(l);
                return (
                  <div key={l.key} className={`rounded-lg border p-3 grid gap-2 ${problem ? 'border-red-300 bg-red-50/50' : 'border-slate-200 bg-slate-50/60'}`}>
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0"><span className="block text-sm font-semibold text-slate-800">{l.product}</span>
                        <span className="block text-[11px] text-slate-500">In stock <b className="text-slate-700">{fmtQty(l.on_hand)}</b> {l.uom}</span></span>
                      <button type="button" onClick={() => removeLine(l.key)} className="text-slate-400 hover:text-red-600 p-1" aria-label={`Remove ${l.product}`}><X size={16} /></button>
                    </div>
                    <div className="flex items-center gap-2">
                      <input id={`qty-${l.product_id}`} type="number" inputMode="decimal" min="0" step="any" value={l.qty}
                        onChange={(e) => setQty(l.key, e.target.value)} placeholder="Quantity"
                        className="flex-1 min-w-0 h-12 px-3 rounded-lg border border-slate-300 text-lg font-bold text-slate-800 bg-white" aria-label={`Quantity of ${l.product}`} />
                      <VoiceDictation large single lang={lang} title="Say the quantity"
                        onText={(txt) => { const n = spokenNumber(txt); if (n) setQty(l.key, n); else toast.error(`Heard "${txt}" â€” say just the number.`); }} />
                      <span className="text-sm font-semibold text-slate-500 w-10">{l.uom}</span>
                      <span className="text-right w-28">
                        <span className="block text-[10px] text-slate-400">After</span>
                        <span className={`block text-base font-bold ${after < 0 ? 'text-red-600' : 'text-indigo-700'}`}>{fmtQty(after)}</span>
                      </span>
                    </div>
                    {problem && <p className="text-xs font-semibold text-red-600">{problem}</p>}
                  </div>
                );
              })}
            </div>

            {/* 3. Reference / reason */}
            {lines.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-3 grid gap-2">
                <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">3 Â· {needsReason ? 'Why?' : 'For which batch?'}</span>
                {!needsReason && (
                  <div className="flex items-center gap-2">
                    <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100}
                      placeholder="Batch / work order (optional), e.g. Batch 028"
                      className="flex-1 min-w-0 h-11 px-3 rounded-lg border border-slate-300 text-sm" aria-label="Production reference" />
                    <VoiceDictation large single lang={lang} title="Say the batch"
                      onText={(txt) => setReference(txt.replace(/[.!?]+$/, '').slice(0, 100))} />
                  </div>
                )}
                <div className="flex items-center gap-2">
                  <input value={note} onChange={(e) => { setNote(e.target.value); setFormError(''); }} maxLength={255}
                    placeholder={needsReason ? 'Reason (required): type or tap ðŸŽ¤ and speak' : 'Note (optional)'}
                    className={`flex-1 min-w-0 h-11 px-3 rounded-lg border text-sm ${needsReason && !note.trim() ? 'border-amber-400' : 'border-slate-300'}`}
                    aria-label={needsReason ? 'Reason' : 'Note'} />
                  <VoiceDictation large lang={lang} title={needsReason ? 'Say the reason' : 'Say a note'}
                    onText={(txt) => { setNote((prev) => (prev ? `${prev} ${txt}` : txt).slice(0, 255)); setFormError(''); }} />
                </div>
                <p className="text-[11px] text-slate-400">Tap ðŸŽ¤, speak, then tap it again to stop. Speaking in {LANGUAGES.find((l) => l.code === lang)?.name || 'English'}; it is typed in English.</p>
              </div>
            )}

            {formError && <div className="rounded-lg bg-red-50 border border-red-200 text-red-700 text-sm font-semibold px-3 py-2">{formError}</div>}

            {lines.length > 0 && (
              <div className="sticky bottom-3 z-10 flex gap-2">
                <button type="button" onClick={resetEntry} className="h-12 px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-600">Clear</button>
                <button type="button" disabled={!ready} onClick={() => setReviewing(true)}
                  className={`flex-1 h-12 rounded-xl text-white text-base font-bold disabled:opacity-40 ${t.on.split(' ')[0]}`}>
                  Review {lines.length} item{lines.length > 1 ? 's' : ''}
                </button>
              </div>
            )}
          </>
        )}

        {/* 4. Review and confirm */}
        {reviewing && (
          <div className="bg-white border border-slate-200 rounded-xl p-4 grid gap-3">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">4 Â· Check and confirm</span>
            <p className="text-sm text-slate-700">
              <b>{t.label}</b> at <b>{whName}</b> on <b>{dmy(date)}</b>
              {reference && <> Â· {reference}</>}{needsReason && <> Â· {note}</>}
            </p>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {lines.map((l) => (
                <div key={l.key} className="flex items-center justify-between px-3 py-2.5 gap-3">
                  <span className="min-w-0 text-sm font-semibold text-slate-800 truncate">{l.product}</span>
                  <span className="text-right shrink-0 text-sm">
                    <span className={`font-bold ${t.out ? 'text-rose-600' : 'text-teal-700'}`}>{t.out ? 'âˆ’' : '+'}{fmtQty(l.qty)} {l.uom}</span>
                    <span className="block text-[11px] text-slate-500">left {fmtQty(afterFor(l))}</span>
                  </span>
                </div>
              ))}
            </div>
            <p className="text-xs text-slate-500">{t.out ? `This takes the quantities out of ${whName} stock.` : `This adds the quantities back to ${whName} stock.`}</p>
            <div className="flex gap-2">
              <button type="button" onClick={() => setReviewing(false)} className="h-12 px-4 rounded-xl border border-slate-300 bg-white text-sm font-semibold text-slate-600">Edit</button>
              <button type="button" disabled={saving} onClick={save}
                className={`flex-1 h-12 rounded-xl text-white text-base font-bold disabled:opacity-50 ${t.on.split(' ')[0]}`}>
                {saving ? 'Savingâ€¦' : `Confirm ${t.label.toLowerCase()}`}
              </button>
            </div>
          </div>
        )}

        {/* Entered on this date */}
        <div className="bg-white border border-slate-200 rounded-xl p-3 grid gap-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Entered on {dmy(date)} at {whName}</span>
            <Link to="/purchase/stock" className="text-xs font-semibold text-teal-700">Stock page â†’</Link>
          </div>
          {(data?.entries || []).length ? (
            <div className="divide-y divide-slate-100">
              {data.entries.map((e) => (
                <div key={e.id} className="flex items-center justify-between gap-2 py-2">
                  <span className="min-w-0">
                    <span className="flex items-center gap-1.5">
                      <span className={`text-[10px] font-bold border rounded px-1.5 py-0.5 ${typeOf(e.movement_type).chip}`}>{e.label}</span>
                      <span className="text-sm font-semibold text-slate-800 truncate">{e.product}</span>
                    </span>
                    <span className="block text-[11px] text-slate-400">{e.time} Â· {e.by}{e.reference ? ` Â· ${e.reference}` : ''}{e.note ? ` Â· ${e.note}` : ''}</span>
                  </span>
                  <span className="flex items-center gap-2 shrink-0">
                    <span className="text-sm font-bold text-slate-700">{fmtQty(e.quantity)} <span className="text-[11px] font-medium text-slate-400">{e.uom}</span></span>
                    {e.can_undo && <button type="button" onClick={() => undo(e)} className="text-slate-400 hover:text-red-600 p-1" title="Undo" aria-label={`Undo ${e.label} ${e.product}`}><Undo2 size={15} /></button>}
                  </span>
                </div>
              ))}
            </div>
          ) : <p className="text-xs text-slate-400">Nothing entered yet for this day.</p>}
        </div>
      </div>
    </MainLayout>
  );
}
