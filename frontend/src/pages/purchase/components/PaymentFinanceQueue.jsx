/**
 * PaymentFinanceQueue — the finance action queue on the Payments hub.
 *
 * Every payment moves through PENDING_ACK -> ACKNOWLEDGED -> ENTERED_IN_TALLY
 * -> RECONCILED. This panel surfaces the two finance actions:
 *   • Acknowledge     (PENDING_ACK  -> ACKNOWLEDGED)
 *   • Mark in Tally   (ACKNOWLEDGED -> ENTERED_IN_TALLY)
 * Both are gated to Finance Manager + Admin on the server.
 *
 * Hidden when the queue is empty or the user can't act.
 */
import { useState, useEffect, useCallback } from 'react';
import { CheckCircle2, Loader2, ShieldCheck, FileText } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import usePermissions from '../../../hooks/usePermissions.js';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/formatters';

const CAT = {
  rm: 'bg-emerald-50 text-emerald-700', fr: 'bg-teal-50 text-teal-700',
  ex: 'bg-amber-50 text-amber-700',
};
function catOf(p) {
  if (p.freight) return ['fr', 'Freight'];
  const b = (p.bill_category || p.vendor_category || '').toUpperCase();
  if (b.includes('EXPENSE')) return ['ex', 'Expense'];
  return ['rm', 'RM'];
}

export default function PaymentFinanceQueue({ onChange }) {
  const { isAdmin, isSuperuser, role } = usePermissions();
  const roleName = (role?.role_name || role?.name || '').trim().toLowerCase();
  const canAct = isAdmin || isSuperuser || roleName === 'finance manager';

  const [pending, setPending] = useState([]);   // to acknowledge
  const [toTally, setToTally] = useState([]);    // acknowledged, not in Tally
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    Promise.all([
      apiClient.get('/api/purchase/payments-made/?slim=1&ack=pending').then((r) => r.data?.results || r.data || []).catch(() => []),
      apiClient.get('/api/purchase/payments-made/?slim=1&ack=to_tally').then((r) => r.data?.results || r.data || []).catch(() => []),
    ]).then(([p, t]) => { setPending(p); setToTally(t); });
  }, []);
  useEffect(() => { load(); }, [load]);

  const act = async (p, kind) => {
    setBusy(p.id);
    const url = kind === 'ack'
      ? `/api/purchase/payments-made/${p.id}/acknowledge/`
      : `/api/purchase/payments-made/${p.id}/mark-entered/`;
    try {
      await apiClient.post(url);
      toast.success(kind === 'ack' ? `Acknowledged ${p.tally_voucher_no || p.payment_no}` : `Marked in Tally ${p.tally_voucher_no || p.payment_no}`);
      load();
      onChange?.();
    } catch (e) {
      toast.error(e.response?.data?.error || 'Action failed.');
    } finally {
      setBusy('');
    }
  };

  if (!pending.length && !toTally.length) return null;

  const Row = ({ p, kind }) => {
    const [ck, cl] = catOf(p);
    return (
      <div className="flex flex-wrap items-center gap-3 px-4 py-2.5 border-t border-amber-100 text-[12.5px] bg-white first:border-t-0">
        <span className={`px-2 py-0.5 rounded text-[9.5px] font-extrabold uppercase ${CAT[ck]}`}>{cl}</span>
        <span className="font-bold text-indigo-600 tabular-nums">{p.tally_voucher_no || p.payment_no}</span>
        <span className="font-semibold text-slate-700">{p.payee_name || p.transporter_name || p.vendor_name}</span>
        <span className="text-[11px] text-slate-400 tabular-nums">UTR {p.utr || p.reference_no || '—'}</span>
        <span className="ml-auto font-bold tabular-nums text-slate-800">{formatCurrency(p.amount)}</span>
        {canAct ? (
          <button onClick={() => act(p, kind)} disabled={busy === p.id}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-extrabold text-white disabled:opacity-50 ${kind === 'ack' ? 'bg-sky-600 hover:bg-sky-700' : 'bg-violet-600 hover:bg-violet-700'}`}>
            {busy === p.id ? <Loader2 size={13} className="animate-spin" />
              : kind === 'ack' ? <CheckCircle2 size={13} /> : <FileText size={13} />}
            {kind === 'ack' ? 'Acknowledge' : 'Mark in Tally'}
          </button>
        ) : <span className="text-[11px] font-semibold text-amber-700">Awaiting Finance Manager</span>}
      </div>
    );
  };

  return (
    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-amber-200 bg-amber-50">
        <ShieldCheck size={17} className="text-amber-700" />
        <span className="font-semibold text-amber-800 text-sm">Finance queue</span>
        <span className="ml-auto text-[11px] text-amber-700">
          {pending.length} to acknowledge · {toTally.length} to key into Tally
        </span>
      </div>
      {pending.map((p) => <Row key={p.id} p={p} kind="ack" />)}
      {toTally.map((p) => <Row key={p.id} p={p} kind="tally" />)}
    </div>
  );
}
