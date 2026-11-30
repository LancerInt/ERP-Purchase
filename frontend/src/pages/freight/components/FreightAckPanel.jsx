/**
 * FreightAckPanel — Finance-manager acknowledgement of freight payments.
 *
 * Lists hub freight payments in PENDING_ACK and lets a Finance Manager / Admin
 * acknowledge each one. Only an acknowledged payment is cleared to be keyed into
 * Tally. Hidden entirely when there's nothing pending or the user can't ack.
 *
 * Acknowledge calls POST /api/purchase/freight/{freight}/acknowledge-payment/
 * with { payment_id }, which the backend gates to Finance Manager + Admin.
 */
import { useState, useEffect, useCallback } from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import apiClient from '../../../utils/api.js';
import usePermissions from '../../../hooks/usePermissions.js';
import toast from 'react-hot-toast';
import { formatCurrency } from '@/utils/formatters';

export default function FreightAckPanel({ onChange }) {
  const { isAdmin, isSuperuser, role } = usePermissions();
  const roleName = (role?.role_name || role?.name || '').trim().toLowerCase();
  const canAck = isAdmin || isSuperuser || roleName === 'finance manager';

  const [rows, setRows] = useState([]);
  const [busy, setBusy] = useState('');

  const load = useCallback(() => {
    // Hub freight payments awaiting acknowledgement.
    apiClient.get('/api/purchase/payments-made/?slim=1&ack=pending')
      .then((r) => {
        const list = r.data?.results || r.data || [];
        setRows(list.filter((p) => p.freight && p.ack_status === 'PENDING_ACK'));
      })
      .catch(() => setRows([]));
  }, []);

  useEffect(() => { load(); }, [load]);

  const acknowledge = async (p) => {
    setBusy(p.id);
    try {
      await apiClient.post(`/api/purchase/freight/${p.freight}/acknowledge-payment/`, { payment_id: p.id });
      toast.success(`Acknowledged ${p.tally_voucher_no} · ready for Tally`);
      load();
      onChange?.();
    } catch (e) {
      toast.error(e.response?.data?.error || 'Failed to acknowledge.');
    } finally {
      setBusy('');
    }
  };

  if (!rows.length) return null;

  return (
    <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50/60 overflow-hidden">
      <div className="flex items-center gap-2 px-4 py-3 border-b border-amber-200 bg-amber-50">
        <ShieldCheck size={17} className="text-amber-700" />
        <span className="font-semibold text-amber-800 text-sm">Pending finance acknowledgement</span>
        <span className="ml-auto text-[11px] text-amber-700">{rows.length} payment{rows.length > 1 ? 's' : ''} · acknowledge before keying into Tally</span>
      </div>
      <div className="divide-y divide-amber-100">
        {rows.map((p) => (
          <div key={p.id} className="flex items-center gap-3 px-4 py-2.5 text-[12.5px]">
            <span className="font-bold text-teal-700 tabular-nums">{p.tally_voucher_no}</span>
            <span className="text-slate-700">{p.payee_name || p.transporter_name}</span>
            <span className="text-slate-400">·</span>
            <span className="text-slate-500">{p.freight_no}</span>
            <span className="text-slate-400 tabular-nums">UTR {p.utr || '—'}</span>
            <span className="ml-auto font-bold tabular-nums text-slate-800">{formatCurrency(p.amount)}</span>
            {canAck ? (
              <button onClick={() => acknowledge(p)} disabled={busy === p.id}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-[11.5px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50">
                {busy === p.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />} Acknowledge
              </button>
            ) : (
              <span className="text-[11px] font-semibold text-amber-700">Awaiting Finance Manager</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
