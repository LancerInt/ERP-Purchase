/**
 * Slide-in read view for one ExpenseEntry: header, money summary (amount / paid
 * / outstanding), the acknowledge → approve lifecycle, the settlement list and a
 * quick "record payment" form. Mirrors BillQuickView.
 */
import { useEffect, useState, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { X, ExternalLink, Loader2, Image as ImageIcon, FileText } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import { formatCurrency, formatDate } from '@/utils/formatters';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import toast from 'react-hot-toast';

const MODES = [['BANK', 'Bank'], ['CASH', 'Cash'], ['UPI', 'UPI'], ['CREDIT', 'Credit']];

export default function ExpenseEntryQuickView({ id, onClose, onChanged, onOpenFull }) {
  const [e, setE] = useState(null);
  const [loading, setLoading] = useState(true);
  const [payOpen, setPayOpen] = useState(false);
  const [pay, setPay] = useState({ payment_date: new Date().toISOString().slice(0, 10), amount: '', mode: 'BANK', utr: '' });

  const load = useCallback(() => {
    setLoading(true);
    apiClient.get(`/api/purchase/expense-entries/${id}/`).then((r) => { setE(r.data); setLoading(false); })
      .catch(() => setLoading(false));
  }, [id]);
  useEffect(load, [load]);
  useEffect(() => {
    const h = (ev) => { if (ev.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  const act = (path, label) => {
    apiClient.post(`/api/purchase/expense-entries/${id}/${path}/`)
      .then((r) => { setE(r.data); toast.success(label); onChanged && onChanged(); })
      .catch((err) => toast.error(getApiErrorMessage(err)));
  };

  const submitPay = () => {
    if (!(parseFloat(pay.amount) > 0)) { toast.error('Enter an amount'); return; }
    apiClient.post(`/api/purchase/expense-entries/${id}/pay/`, pay)
      .then((r) => { setE(r.data); setPayOpen(false); setPay((p) => ({ ...p, amount: '', utr: '' })); toast.success('Payment recorded'); onChanged && onChanged(); })
      .catch((err) => toast.error(getApiErrorMessage(err)));
  };

  const Row = ({ k, v, tone }) => (
    <div className="flex items-center justify-between py-1.5 text-[13px]">
      <span className="text-slate-500">{k}</span>
      <span className={`tabular-nums font-semibold ${tone || 'text-slate-800'}`}>{v}</span>
    </div>
  );
  const input = 'w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-[13px]';

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-start sm:items-center justify-center p-3 sm:p-6">
      <button aria-label="Close" onClick={onClose} className="absolute inset-0 bg-slate-900/45" />
      <div className="relative w-full max-w-lg max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden animate-[popIn_140ms_ease-out]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <p className="text-[11px] font-bold uppercase tracking-wide text-slate-500">Expense entry</p>
            <h2 className="text-base font-bold text-slate-900 truncate">{e?.entry_no || (loading ? 'Loading…' : 'Entry')}</h2>
          </div>
          <div className="flex items-center gap-1.5">
            {e && <button onClick={() => onOpenFull(e.id)} className="p-1.5 text-slate-400 hover:text-primary-600 rounded" title="Open full"><ExternalLink size={16} /></button>}
            <button onClick={onClose} className="p-1.5 text-slate-400 hover:bg-slate-100 rounded" aria-label="Close"><X size={18} /></button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="flex items-center justify-center py-16 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
          ) : e && (
            <>
              <div>
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <span className="text-[13px] font-bold text-slate-800">{e.ledger_name}</span>
                  <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10.5px] font-semibold ${e.group_type === 'DIRECT' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-violet-50 text-violet-700 border-violet-200'}`}>{e.group_display}</span>
                </div>
                <Row k="Date" v={formatDate(e.expense_date)} />
                {e.company_name && <Row k="Company" v={e.company_name} />}
                <Row k="Payment mode" v={e.mode_display} />
                {e.ref_no && <Row k="Bill / Ref" v={e.ref_no} />}
                {e.narration && <div className="text-[12px] text-slate-500 mt-1">{e.narration}</div>}
              </div>

              <div className="rounded-xl border border-slate-200 p-3">
                <Row k="Amount" v={formatCurrency(e.amount)} />
                <Row k="Paid" v={formatCurrency(e.amount_paid)} tone="text-emerald-600" />
                <div className="border-t border-slate-100 my-1" />
                <Row k="Outstanding" v={Number(e.outstanding) > 0 ? formatCurrency(e.outstanding) : '—'} tone={Number(e.outstanding) > 0 ? 'text-rose-600' : 'text-slate-400'} />
              </div>

              {/* Attachment */}
              {e.attachment && (
                <div>
                  <p className="text-[10px] uppercase tracking-wide text-slate-500 font-bold mb-1.5 flex items-center gap-1.5"><ImageIcon size={12} /> Attachment</p>
                  <a href={e.attachment} target="_blank" rel="noreferrer" className="block w-28 overflow-hidden rounded-lg border border-slate-200 hover:border-primary-400 transition">
                    {/\.(png|jpe?g|gif|webp|bmp)$/i.test(e.attachment)
                      ? <img src={e.attachment} alt="Attachment" className="w-full h-28 object-cover" />
                      : <div className="w-full h-28 flex flex-col items-center justify-center bg-slate-50 text-slate-400 text-[10px] gap-1"><FileText size={20} /> Open file</div>}
                  </a>
                </div>
              )}

              {/* Lifecycle */}
              <div className="flex flex-wrap gap-2">
                {e.ack_status === 'PENDING_ACK' && <button onClick={() => act('acknowledge', 'Acknowledged')} className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-[12px] font-semibold hover:bg-slate-200">Acknowledge</button>}
                {e.ack_status !== 'PENDING_ACK' && e.status !== 'APPROVED' && e.status !== 'REJECTED' && <button onClick={() => act('approve', 'Approved')} className="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12px] font-semibold hover:bg-primary-700">Approve</button>}
                {e.status === 'APPROVED' && <span className="px-3 py-1.5 text-[12px] font-semibold text-emerald-600">✓ Approved</span>}
                {e.status !== 'REJECTED' && e.status !== 'APPROVED' && <button onClick={() => act('reject', 'Rejected')} className="px-3 py-1.5 rounded-lg border border-slate-200 text-slate-500 text-[12px] font-semibold hover:bg-slate-50">Reject</button>}
              </div>

              {/* Settlement */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-[12px] font-bold uppercase tracking-wide text-slate-500">Settlement</h3>
                  {Number(e.outstanding) > 0 && <button onClick={() => setPayOpen((o) => !o)} className="text-[12px] text-primary-600 font-semibold hover:underline">{payOpen ? 'Cancel' : '+ Record payment'}</button>}
                </div>
                {payOpen && (
                  <div className="rounded-xl border border-slate-200 p-3 mb-2 space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <input type="date" className={input} value={pay.payment_date} onChange={(ev) => setPay((p) => ({ ...p, payment_date: ev.target.value }))} />
                      <input type="number" min="0" step="0.01" className={input} placeholder="Amount" value={pay.amount} onChange={(ev) => setPay((p) => ({ ...p, amount: ev.target.value }))} />
                      <select className={input} value={pay.mode} onChange={(ev) => setPay((p) => ({ ...p, mode: ev.target.value }))}>{MODES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
                      <input className={input} placeholder="UTR / ref" value={pay.utr} onChange={(ev) => setPay((p) => ({ ...p, utr: ev.target.value }))} />
                    </div>
                    <button onClick={submitPay} className="w-full py-1.5 rounded-lg bg-primary-600 text-white text-[12.5px] font-semibold hover:bg-primary-700">Save payment</button>
                  </div>
                )}
                {(e.payments || []).length ? (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                    {e.payments.map((p) => (
                      <div key={p.id} className="flex items-center justify-between px-3 py-2 text-[12.5px]">
                        <span className="text-slate-600">{formatDate(p.payment_date)} · {p.mode_display}{p.utr ? ` · ${p.utr}` : ''}</span>
                        <span className="tabular-nums font-semibold text-slate-800">{formatCurrency(p.amount)}</span>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-[12px] text-slate-400">No payments recorded.</p>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
