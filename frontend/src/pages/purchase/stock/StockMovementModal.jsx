// Record a stock movement for one product at one warehouse: Used, Returned to
// store, Damage or Scrap. Shared by the Stock list and the product history so
// both behave the same. Received is never typed here — it comes from Receipts.
// The server is the final check (it refuses anything that would take stock
// below zero, on the day or on a later day); this box shows the same numbers
// first so the person sees the problem before pressing Save.
import { useMemo, useState } from 'react';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import apiClient from '../../../utils/api.js';
import VoiceDictation, { STOCK_LANGUAGES as LANGUAGES } from '../../../components/common/VoiceDictation.jsx';

// One "speak in" choice (English / Tamil) for every stock screen, remembered on this device.
const LANG_KEY = 'dse.lang';
const readLang = () => {
  try {
    const v = JSON.parse(localStorage.getItem(LANG_KEY));
    return LANGUAGES.some((l) => l.code === v) ? v : 'en-IN';
  } catch { return 'en-IN'; }
};
const saveLang = (v) => { try { localStorage.setItem(LANG_KEY, JSON.stringify(v)); } catch { /* private mode */ } };

const fmtQty = (v) => Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export const MOVEMENT_TYPES = [
  { value: 'USAGE', label: 'Used', hint: 'Taken for production', out: true, cls: 'bg-rose-600 border-rose-600' },
  { value: 'RETURN', label: 'Returned', hint: 'Came back to the store unused', out: false, cls: 'bg-teal-600 border-teal-600' },
  { value: 'DAMAGE', label: 'Damage', hint: 'Broken / spoiled, not usable', out: true, cls: 'bg-amber-600 border-amber-600' },
  { value: 'SCRAP', label: 'Scrap', hint: 'Thrown away / written off', out: true, cls: 'bg-slate-600 border-slate-600' },
];

/**
 * props:
 *  productId, productName, uom
 *  warehouses: [{ id, name, on_hand, opening_date }]  (one or more; id '' = no warehouse)
 *  defaultWarehouseId, defaultDate (YYYY-MM-DD), defaultType
 *  onClose(), onSaved()
 */
export default function StockMovementModal({
  productId, productName, uom: initialUom, warehouses = [], defaultWarehouseId = '',
  defaultDate, defaultType = 'USAGE', onClose, onSaved,
}) {
  const [type, setType] = useState(defaultType);
  const [wh, setWh] = useState(defaultWarehouseId || (warehouses[0]?.id ?? ''));
  const [date, setDate] = useState(defaultDate);
  const [qty, setQty] = useState('');
  // The item's unit is already known (from its receipts / opening), so it is
  // shown, not typed: no "KG" slipping in for a counted item.
  const uom = String(initialUom || '').toUpperCase();
  const [lang, setLang] = useState(readLang);
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const mt = MOVEMENT_TYPES.find((m) => m.value === type) || MOVEMENT_TYPES[0];
  const current = warehouses.find((w) => String(w.id) === String(wh));
  const inStock = Number(current?.on_hand || 0);
  const q = Number(qty || 0);
  const after = mt.out ? inStock - q : inStock + q;
  const needsReason = type === 'DAMAGE' || type === 'SCRAP';
  const tooMuch = mt.out && q > 0 && after < 0;
  const beforeOpening = current?.opening_date && date && date <= current.opening_date;
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

  const problem = useMemo(() => {
    if (beforeOpening) return `The opening stock is as on ${current.opening_date.split('-').reverse().join('-')}. Pick a later date.`;
    if (date > today) return 'The date cannot be in the future.';
    if (tooMuch) return `Only ${fmtQty(inStock)} in stock here, so ${fmtQty(q)} cannot go out.`;
    return '';
  }, [beforeOpening, current, date, today, tooMuch, inStock, q]);

  const save = async (e) => {
    e.preventDefault();
    setError('');
    if (!q || q <= 0) { setError('Enter a quantity above zero.'); return; }
    if (needsReason && !note.trim()) { setError('Give a reason for the damage or scrap.'); return; }
    if (problem) { setError(problem); return; }
    setSaving(true);
    try {
      await apiClient.post('/api/purchase/stock/', {
        action: 'issue', movement_type: type, product: productId, warehouse: wh || null,
        quantity: qty, issue_date: date, uom: uom || '', reference, note,
      });
      toast.success(`${mt.label}: ${fmtQty(q)} ${uom || ''} recorded.`);
      onSaved?.();
    } catch (err) {
      setError(err.response?.data?.detail || 'Could not save. Check the entry and try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/30 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <form onClick={(e) => e.stopPropagation()} onSubmit={save} className="bg-white rounded-xl shadow-xl w-full max-w-md p-5">
        <div className="flex items-center justify-between mb-1">
          <h3 className="font-semibold text-slate-800">Record stock movement</h3>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-600" aria-label="Close"><X size={18} /></button>
        </div>
        <p className="text-sm text-slate-500 mb-4">{productName}</p>

        <div className="grid grid-cols-4 gap-1.5 mb-1" role="radiogroup" aria-label="Movement">
          {MOVEMENT_TYPES.map((m) => (
            <button key={m.value} type="button" role="radio" aria-checked={type === m.value}
              onClick={() => { setType(m.value); setError(''); }}
              className={`h-9 rounded-lg border text-xs font-semibold ${type === m.value ? `${m.cls} text-white` : 'border-slate-300 text-slate-600 hover:bg-slate-50'}`}>
              {m.label}
            </button>
          ))}
        </div>
        <p className="text-[11px] text-slate-400 mb-3">{mt.hint}. Received comes from Receipts.</p>

        <div className="grid grid-cols-2 gap-2 mb-3">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Warehouse</label>
            <select value={wh} onChange={(e) => setWh(e.target.value)}
              className="w-full h-10 px-2 rounded-lg border border-slate-300 text-sm bg-white">
              {warehouses.map((w) => <option key={w.id || 'none'} value={w.id}>{w.name || 'No warehouse'}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">Date</label>
            <input type="date" required value={date} max={today} onChange={(e) => setDate(e.target.value)}
              className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm" />
          </div>
        </div>

        <div className="flex gap-2 mb-3">
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-600 mb-1">Quantity</label>
            <input type="number" step="any" min="0" required value={qty} onChange={(e) => { setQty(e.target.value); setError(''); }}
              className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm" placeholder="0" autoFocus />
          </div>
          <div className="w-24">
            <span className="block text-xs font-medium text-slate-600 mb-1">UOM</span>
            <span className="flex items-center h-10 px-3 rounded-lg bg-slate-50 border border-slate-200 text-sm font-semibold text-slate-700"
              title="The item's unit">{uom || '—'}</span>
          </div>
        </div>

        <div className="flex items-center justify-between rounded-lg bg-slate-50 border border-slate-200 px-3 py-2 mb-3 text-sm">
          <span className="text-slate-500">In stock <span className="font-semibold text-slate-800">{fmtQty(inStock)}</span></span>
          <span className="text-slate-500">After this entry{' '}
            <span className={`font-semibold ${after < 0 ? 'text-red-600' : 'text-indigo-700'}`}>{fmtQty(after)}</span>
          </span>
        </div>

        {(type === 'USAGE' || type === 'RETURN') && (
          <>
            <label className="block text-xs font-medium text-slate-600 mb-1">Production reference <span className="text-slate-400">(batch / work order, optional)</span></label>
            <input type="text" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100}
              className="w-full h-10 px-3 mb-3 rounded-lg border border-slate-300 text-sm" placeholder="e.g. Batch 028" />
          </>
        )}
        <div className="flex items-center justify-between mb-1 gap-2">
          <label htmlFor="smm-note" className="text-xs font-medium text-slate-600">
            {needsReason ? <>Reason <span className="text-red-500">*</span></> : <>Note <span className="text-slate-400">(optional)</span></>}
          </label>
          <label className="flex items-center gap-1 text-[11px] text-slate-500">🎤 Speak in
            <select value={lang} onChange={(e) => { setLang(e.target.value); saveLang(e.target.value); }}
              className="h-7 min-w-[92px] pl-2 pr-6 rounded-md border border-slate-200 text-xs text-slate-700 bg-white" aria-label="Voice language">
              {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
            </select>
          </label>
        </div>
        <div className="flex items-center gap-2 mb-3">
          <input id="smm-note" type="text" value={note} onChange={(e) => { setNote(e.target.value); setError(''); }} maxLength={255}
            className="flex-1 min-w-0 h-10 px-3 rounded-lg border border-slate-300 text-sm"
            placeholder={needsReason ? 'Type or tap 🎤 and say why, e.g. cracked in handling' : 'Type or tap 🎤 and speak, e.g. line 2'} />
          <VoiceDictation large lang={lang} title={needsReason ? 'Say the reason' : 'Say a note'}
            onText={(txt) => { setNote((prev) => (prev ? `${prev} ${txt}` : txt).slice(0, 255)); setError(''); }} />
        </div>

        {(error || problem) && <p className="text-sm text-red-600 font-medium mb-3">{error || problem}</p>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 h-9 rounded-lg border border-slate-300 text-sm text-slate-600 hover:bg-slate-50">Cancel</button>
          <button type="submit" disabled={saving || !!problem}
            className={`px-4 h-9 rounded-lg text-white text-sm font-medium disabled:opacity-50 ${mt.cls.split(' ')[0]}`}>
            {saving ? 'Saving…' : `Save ${mt.label.toLowerCase()}`}
          </button>
        </div>
      </form>
    </div>
  );
}
