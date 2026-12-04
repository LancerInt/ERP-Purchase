/** Full-page detail for one ExpenseEntry: summary, attachment, lifecycle,
 * settlement list + record-payment. */
import { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import MainLayout from '../../../components/layout/MainLayout';
import PageHeader from '../../../components/common/PageHeader';
import { Loader2, FileText } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import { formatCurrency, formatDate } from '@/utils/formatters';
import { getApiErrorMessage } from '../../../utils/formHelpers.js';
import toast from 'react-hot-toast';

const MODES = [['BANK', 'Bank'], ['CASH', 'Cash'], ['UPI', 'UPI'], ['CREDIT', 'Credit']];

export default function ExpenseEntryDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [e, setE] = useState(null);
  const [loading, setLoading] = useState(true);
  const [pay, setPay] = useState({ payment_date: new Date().toISOString().slice(0, 10), amount: '', mode: 'BANK', utr: '' });

  const load = useCallback(() => {
    setLoading(true);
    apiClient.get(`/api/purchase/expense-entries/${id}/`).then((r) => { setE(r.data); setLoading(false); }).catch(() => setLoading(false));
  }, [id]);
  useEffect(load, [load]);

  const act = (path, label) => apiClient.post(`/api/purchase/expense-entries/${id}/${path}/`)
    .then((r) => { setE(r.data); toast.success(label); }).catch((err) => toast.error(getApiErrorMessage(err)));

  const submitPay = () => {
    if (!(parseFloat(pay.amount) > 0)) { toast.error('Enter an amount'); return; }
    apiClient.post(`/api/purchase/expense-entries/${id}/pay/`, pay)
      .then((r) => { setE(r.data); setPay((p) => ({ ...p, amount: '', utr: '' })); toast.success('Payment recorded'); })
      .catch((err) => toast.error(getApiErrorMessage(err)));
  };

  const input = 'w-full px-3 py-2 border border-slate-300 rounded-lg text-[13px]';
  const Row = ({ k, v, tone }) => (
    <div className="flex items-center justify-between py-2 text-[13.5px] border-b border-slate-100 last:border-0">
      <span className="text-slate-500">{k}</span><span className={`tabular-nums font-semibold ${tone || 'text-slate-800'}`}>{v}</span>
    </div>
  );

  return (
    <MainLayout>
      <PageHeader
        title={e?.entry_no || 'Expense'}
        subtitle={e?.ledger_name}
        breadcrumbs={[{ label: 'Expenses' }, { label: 'Expense Entries', href: '/expenses/entries' }, { label: e?.entry_no || '' }]}
        onBack={() => navigate('/expenses/entries')}
      />
      {loading ? (
        <div className="flex items-center justify-center py-20 text-slate-400"><Loader2 className="animate-spin mr-2" size={18} /> Loading…</div>
      ) : !e ? (
        <div className="text-slate-400 p-8">Entry not found.</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-4">
          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <div className="flex items-center gap-2 flex-wrap mb-3">
                <span className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-semibold ${e.group_type === 'DIRECT' ? 'bg-amber-50 text-amber-700 border-amber-200' : 'bg-violet-50 text-violet-700 border-violet-200'}`}>{e.group_display}</span>
                <span className="inline-flex items-center rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-600">{e.status_display}</span>
              </div>
              <Row k="Ledger" v={e.ledger_name} />
              {e.sub_category && <Row k="Sub-category" v={e.sub_category} />}
              <Row k="Date" v={formatDate(e.expense_date)} />
              {e.company_name && <Row k="Company" v={e.company_name} />}
              <Row k="Payment mode" v={e.mode_display} />
              {e.ref_no && <Row k="Bill / Ref" v={e.ref_no} />}
              {e.narration && <div className="text-[13px] text-slate-500 pt-2">{e.narration}</div>}
            </div>
            {e.attachment && (
              <a href={e.attachment} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-[13px] text-primary-600 font-semibold hover:underline">
                <FileText size={15} /> View attachment
              </a>
            )}
          </div>

          <div className="space-y-4">
            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h3 className="text-[12px] font-bold uppercase tracking-wide text-slate-500 mb-2">Amount</h3>
              <Row k="Amount" v={formatCurrency(e.amount)} />
              <Row k="Paid" v={formatCurrency(e.amount_paid)} tone="text-emerald-600" />
              <Row k="Outstanding" v={Number(e.outstanding) > 0 ? formatCurrency(e.outstanding) : '—'} tone={Number(e.outstanding) > 0 ? 'text-rose-600' : 'text-slate-400'} />
              <div className="flex flex-wrap gap-2 mt-3">
                {e.ack_status === 'PENDING_ACK' && <button onClick={() => act('acknowledge', 'Acknowledged')} className="px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-[12px] font-semibold hover:bg-slate-200">Acknowledge</button>}
                {e.ack_status !== 'PENDING_ACK' && e.status !== 'APPROVED' && e.status !== 'REJECTED' && <button onClick={() => act('approve', 'Approved')} className="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-[12px] font-semibold hover:bg-primary-700">Approve</button>}
                {e.status === 'APPROVED' && <span className="px-3 py-1.5 text-[12px] font-semibold text-emerald-600">✓ Approved</span>}
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-2xl p-5">
              <h3 className="text-[12px] font-bold uppercase tracking-wide text-slate-500 mb-2">Settlement</h3>
              {(e.payments || []).length ? (
                <div className="divide-y divide-slate-100 mb-3">
                  {e.payments.map((p) => (
                    <div key={p.id} className="flex items-center justify-between py-1.5 text-[12.5px]">
                      <span className="text-slate-600">{formatDate(p.payment_date)} · {p.mode_display}{p.utr ? ` · ${p.utr}` : ''}</span>
                      <span className="tabular-nums font-semibold">{formatCurrency(p.amount)}</span>
                    </div>
                  ))}
                </div>
              ) : <p className="text-[12.5px] text-slate-400 mb-3">No payments recorded.</p>}
              {Number(e.outstanding) > 0 && (
                <div className="rounded-xl border border-slate-200 p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <input type="date" className={input} value={pay.payment_date} onChange={(ev) => setPay((p) => ({ ...p, payment_date: ev.target.value }))} />
                    <input type="number" min="0" step="0.01" className={input} placeholder="Amount" value={pay.amount} onChange={(ev) => setPay((p) => ({ ...p, amount: ev.target.value }))} />
                    <select className={input} value={pay.mode} onChange={(ev) => setPay((p) => ({ ...p, mode: ev.target.value }))}>{MODES.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select>
                    <input className={input} placeholder="UTR / ref" value={pay.utr} onChange={(ev) => setPay((p) => ({ ...p, utr: ev.target.value }))} />
                  </div>
                  <button onClick={submitPay} className="w-full py-1.5 rounded-lg bg-primary-600 text-white text-[12.5px] font-semibold hover:bg-primary-700">Record payment</button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </MainLayout>
  );
}
