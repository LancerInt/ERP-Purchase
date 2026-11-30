/**
 * FreightPayDialog — record a freight payment through the Payments Made hub.
 *
 * POSTs to /api/purchase/freight/{id}/pay/, which mints the Tally voucher no
 * (FP/CODE/FY/NNNN — ERP owns it, Tally follows), creates ONE PaymentMade
 * (transporter payee, UTR, PENDING_ACK) and marks the freight paid. A proof
 * file, if attached, is uploaded as a PAYMENT attachment on the new payment.
 *
 * The voucher number is auto (shown read-only); the operator enters amount,
 * bank account, mode, value date and the bank UTR. After recording, a Finance
 * Manager must acknowledge it (Freight Payments page) before it's keyed into Tally.
 */
import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Loader2, CheckCircle2 } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/formatters';

const MODES = [
  ['NEFT', 'Same-day'], ['RTGS', '≥ ₹2L'], ['IMPS', '24×7'],
  ['BANK_TRANSFER', 'Bank'], ['CHEQUE', 'Cheque'], ['CASH', 'Cash'],
];

export default function FreightPayDialog({ freight, onClose, onPaid }) {
  const balance = Number(freight?.balance ?? ((freight?.total_amount || 0) - (freight?.total_paid || 0))) || 0;
  const [amount, setAmount] = useState(balance);
  const [mode, setMode] = useState('NEFT');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [utr, setUtr] = useState('');
  const [accounts, setAccounts] = useState([]);
  const [bankAccount, setBankAccount] = useState('');
  const [proof, setProof] = useState(null);
  const [saving, setSaving] = useState(false);

  // Load the company's bank accounts (prefer a FREIGHT account as default).
  useEffect(() => {
    let alive = true;
    apiClient.get('/api/bank/accounts/').then((r) => {
      if (!alive) return;
      const list = r.data?.results || r.data || [];
      setAccounts(list);
      const freightAcct = list.find((a) => (a.account_type || '') === 'FREIGHT') || list[0];
      if (freightAcct) setBankAccount(String(freightAcct.id));
    }).catch(() => {});
    return () => { alive = false; };
  }, []);

  const submit = async () => {
    if (!(Number(amount) > 0)) { toast.error('Enter a valid amount.'); return; }
    setSaving(true);
    try {
      const { data } = await apiClient.post(`/api/purchase/freight/${freight.id}/pay/`, {
        amount: Number(amount),
        payment_mode: mode,
        payment_date: date,
        bank_account: bankAccount || null,
        utr: utr.trim(),
      });
      // Attach proof (optional) to the new payment.
      if (proof && data?.id) {
        const fd = new FormData();
        fd.append('module', 'PAYMENT');
        fd.append('record_id', data.id);
        fd.append('category', 'ACKNOWLEDGEMENT');
        fd.append('file', proof);
        try { await apiClient.post('/api/purchase/attachments/', fd); } catch { /* non-fatal */ }
      }
      toast.success(`Recorded ${data?.tally_voucher_no || 'payment'} · awaiting acknowledgement`);
      onPaid?.(data);
      onClose?.();
    } catch (e) {
      toast.error(e.response?.data?.error || e.response?.data?.detail || 'Failed to record payment.');
    } finally {
      setSaving(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[80] bg-slate-900/60 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-2xl w-full max-w-md overflow-hidden shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between px-5 py-4 bg-teal-700 text-white">
          <div>
            <h3 className="font-bold text-[15px]">Record Freight Payment</h3>
            <p className="text-[11.5px] opacity-90 mt-0.5">{freight?.advice_no || freight?.freight_no} · {freight?.transporter_name || freight?.paid_to || 'Transporter'}</p>
          </div>
          <button onClick={onClose} className="w-7 h-7 grid place-items-center rounded bg-white/20 hover:bg-white/30"><X size={15} /></button>
        </div>

        <div className="p-5 space-y-3.5">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">
              Tally voucher no <span className="ml-1 text-[9px] text-teal-700 bg-teal-50 rounded px-1.5 py-0.5 tracking-normal">AUTO · ERP mints, Tally follows</span>
            </label>
            <div className="w-full rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-[13px] font-bold text-teal-700 tabular-nums">Generated on save — FP/…</div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Amount (₹)</label>
              <input type="number" value={amount} onChange={(e) => setAmount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] tabular-nums" />
              <p className="text-[10.5px] text-slate-400 mt-1">Balance {formatCurrency(balance)}</p>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Value date</label>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px]" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">From account</label>
              <select value={bankAccount} onChange={(e) => setBankAccount(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px]">
                <option value="">— select —</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.nickname || a.bank_name} {a.account_number ? `· ${a.account_number}` : ''}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Mode</label>
              <select value={mode} onChange={(e) => setMode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px]">
                {MODES.map(([k, d]) => <option key={k} value={k}>{k}{d ? ` — ${d}` : ''}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">UTR / reference</label>
            <input value={utr} onChange={(e) => setUtr(e.target.value)} placeholder="e.g. HDFCN526120034821"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] tabular-nums" />
            <p className="text-[10.5px] text-slate-400 mt-1">Enter the bank UTR so the statement line auto-matches later.</p>
          </div>

          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">Payment proof</label>
            <label className={`flex items-center justify-center gap-2 cursor-pointer rounded-lg border border-dashed px-3 py-3 text-[12px] ${proof ? 'border-emerald-400 bg-emerald-50 text-emerald-700' : 'border-slate-300 text-slate-500'}`}>
              {proof ? <><CheckCircle2 size={15} /> {proof.name}</> : <>📎 Attach UTR slip / proof</>}
              <input type="file" className="hidden" accept="image/*,application/pdf" onChange={(e) => setProof(e.target.files?.[0] || null)} />
            </label>
          </div>

          <div className="flex gap-2.5 pt-1">
            <button onClick={onClose} className="flex-1 rounded-lg border border-slate-300 py-2.5 text-[13px] font-semibold text-slate-600 hover:bg-slate-50">Cancel</button>
            <button onClick={submit} disabled={saving}
              className="flex-1 rounded-lg bg-teal-700 py-2.5 text-[13px] font-bold text-white hover:bg-teal-800 disabled:opacity-50 inline-flex items-center justify-center gap-2">
              {saving && <Loader2 size={15} className="animate-spin" />} Confirm payment
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
