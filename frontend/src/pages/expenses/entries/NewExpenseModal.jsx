/** New Expense entry modal — posts to /api/purchase/expense-entries/. */
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useGlobalCompany } from '@/hooks/useGlobalCompany.js';
import apiClient from '../../../utils/api.js';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import toast from 'react-hot-toast';

const MODES = [['BANK', 'Bank'], ['CASH', 'Cash'], ['UPI', 'UPI'], ['CREDIT', 'Credit (payable)']];

export default function NewExpenseModal({ onClose, onSaved }) {
  const { company, companies } = useGlobalCompany();
  const [type, setType] = useState('DIRECT');
  const [saving, setSaving] = useState(false);
  const [f, setF] = useState({
    company: company || (companies && companies[0] && String(companies[0].id)) || '',
    ledger_name: '', sub_category: '', amount: '', expense_date: new Date().toISOString().slice(0, 10),
    payment_mode: 'BANK', ref_no: '', narration: '',
  });
  const set = (k, v) => setF((s) => ({ ...s, [k]: v }));
  const input = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-[13.5px] focus:ring-2 focus:ring-primary-500 focus:border-primary-500';

  const submit = () => {
    if (!f.company) { toast.error('Pick a company'); return; }
    if (!f.ledger_name.trim()) { toast.error('Enter a ledger'); return; }
    if (!(parseFloat(f.amount) > 0)) { toast.error('Enter an amount'); return; }
    setSaving(true);
    apiClient.post('/api/purchase/expense-entries/', { ...f, group_type: type, sub_category: f.sub_category || f.ledger_name })
      .then(() => onSaved())
      .catch((err) => toast.error(getApiErrorMessage(err)))
      .finally(() => setSaving(false));
  };

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-start sm:items-center justify-center p-3 sm:p-6">
      <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-900/50" />
      <div className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl flex flex-col max-h-[92vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <h2 className="font-bold text-[17px]">New Expense</h2>
          <button onClick={onClose} className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100" aria-label="Close"><X size={18} /></button>
        </div>
        <div className="p-5 space-y-3.5 overflow-y-auto">
          <div>
            <label className="block text-[12px] font-semibold mb-1.5">Expense type</label>
            <div className="flex rounded-lg border border-slate-200 overflow-hidden">
              {['DIRECT', 'INDIRECT'].map((t) => (
                <button key={t} type="button" onClick={() => setType(t)}
                  className={`flex-1 py-2.5 text-[13px] font-semibold ${type === t ? (t === 'DIRECT' ? 'bg-amber-500 text-white' : 'bg-violet-600 text-white') : 'text-slate-500'}`}>{t === 'DIRECT' ? 'Direct' : 'Indirect'}</button>
              ))}
            </div>
          </div>
          {(companies || []).length > 1 && (
            <div><label className="block text-[12px] font-semibold mb-1.5">Company</label>
              <select className={input} value={f.company} onChange={(e) => set('company', e.target.value)}>
                {(companies || []).map((c) => <option key={c.id} value={String(c.id)}>{c.legal_name || c.trade_name}</option>)}
              </select></div>
          )}
          <div><label className="block text-[12px] font-semibold mb-1.5">Ledger <span className="text-red-500">*</span></label>
            <input className={input} value={f.ledger_name} onChange={(e) => set('ledger_name', e.target.value)} placeholder="e.g. RENT EXPENSE" /></div>
          <div><label className="block text-[12px] font-semibold mb-1.5">Sub-category</label>
            <input className={input} value={f.sub_category} onChange={(e) => set('sub_category', e.target.value)} placeholder="defaults to ledger" /></div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="block text-[12px] font-semibold mb-1.5">Amount (₹) <span className="text-red-500">*</span></label>
              <input className={input} type="number" min="0" step="0.01" value={f.amount} onChange={(e) => set('amount', e.target.value)} /></div>
            <div><label className="block text-[12px] font-semibold mb-1.5">Date <span className="text-red-500">*</span></label>
              <input className={input} type="date" value={f.expense_date} onChange={(e) => set('expense_date', e.target.value)} /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div><label className="block text-[12px] font-semibold mb-1.5">Payment mode</label>
              <select className={input} value={f.payment_mode} onChange={(e) => set('payment_mode', e.target.value)}>{MODES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>
            <div><label className="block text-[12px] font-semibold mb-1.5">Bill / Ref no.</label>
              <input className={input} value={f.ref_no} onChange={(e) => set('ref_no', e.target.value)} placeholder="INV-2291" /></div>
          </div>
          <div><label className="block text-[12px] font-semibold mb-1.5">Narration</label>
            <textarea className={input} rows={2} value={f.narration} onChange={(e) => set('narration', e.target.value)} /></div>
        </div>
        <div className="flex gap-2.5 px-5 py-4 border-t border-slate-200">
          <button onClick={onClose} className="flex-1 py-2 rounded-lg border border-slate-300 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
          <button onClick={submit} disabled={saving} className="flex-1 py-2 rounded-lg bg-primary-600 text-white text-[13px] font-semibold hover:bg-primary-700 disabled:opacity-50">{saving ? 'Saving…' : 'Save expense'}</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
