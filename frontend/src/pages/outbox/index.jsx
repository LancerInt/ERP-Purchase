/**
 * Outbox — every change saved on this device while offline, and what became
 * of it. Waiting rows sync automatically when the network is back; failed and
 * conflicted rows wait here for the user to retry or discard.
 */
import { useCallback, useEffect, useState } from 'react';
import { useSelector } from 'react-redux';
import {
  RefreshCw, RotateCcw, Trash2, CloudOff, CheckCircle2, AlertTriangle, Clock, Send, Wifi,
} from 'lucide-react';
import toast from 'react-hot-toast';
import MainLayout from '../../components/layout/MainLayout';
import PageHeader from '../../components/common/PageHeader';
import { confirm } from '../../components/common/confirm';
import { listOutbox, retryOutboxItem, discardOutboxItem, onOutboxChange, OUTBOX_STATUS } from '../../offline/outbox.js';
import { flushOutbox } from '../../offline/sync.js';
import { formatSavedAt } from '../../components/common/OfflineBar.jsx';

const STATUS_CHIP = {
  [OUTBOX_STATUS.waiting]: { label: 'Waiting', cls: 'bg-blue-50 text-blue-800 border-blue-200', Icon: Clock },
  [OUTBOX_STATUS.sending]: { label: 'Sending…', cls: 'bg-blue-50 text-blue-800 border-blue-200', Icon: RefreshCw },
  [OUTBOX_STATUS.failed]: { label: 'Rejected by server', cls: 'bg-red-50 text-red-800 border-red-200', Icon: AlertTriangle },
  [OUTBOX_STATUS.conflict]: { label: 'Changed by someone else', cls: 'bg-amber-50 text-amber-900 border-amber-200', Icon: AlertTriangle },
};

const METHOD_WORD = { POST: 'Create', PATCH: 'Edit', PUT: 'Edit', DELETE: 'Delete' };

function StatusChip({ status }) {
  const s = STATUS_CHIP[status] || STATUS_CHIP.waiting;
  const Icon = s.Icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${s.cls}`}>
      <Icon size={12} className={status === OUTBOX_STATUS.sending ? 'animate-spin' : ''} />
      {s.label}
    </span>
  );
}

export default function OutboxPage() {
  const { online, pending = 0, failed = 0, conflicts = 0, syncing, lastSyncAt } = useSelector((s) => s.offline || {});
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    setRows(await listOutbox());
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();
    return onOutboxChange(() => { reload(); });
  }, [reload]);

  const syncNow = async () => {
    setBusy(true);
    try {
      const { sent, stoppedBy } = await flushOutbox();
      if (sent > 0) toast.success(`${sent} change${sent === 1 ? '' : 's'} reached the live site.`);
      else if (stoppedBy === 'offline') toast.error('Still offline — nothing could be sent.');
      else if (stoppedBy === 'auth') toast.error('Please sign in again, then sync.');
      else if (stoppedBy === 'server') toast.error('The server returned an error. Will retry.');
      else if (!sent) toast('Nothing waiting to sync.');
    } finally {
      setBusy(false);
      reload();
    }
  };

  const retry = async (row) => {
    await retryOutboxItem(row.id);
    toast.success('Queued again.');
    if (online) flushOutbox();
  };

  const discard = async (row) => {
    const ok = await confirm({
      title: 'Discard this change?',
      message: `"${row.label}" will be removed from this device and never sent to the live site.`,
      confirmText: 'Discard',
      danger: true,
    });
    if (!ok) return;
    await discardOutboxItem(row.id);
    toast.success('Discarded.');
  };

  const problems = failed + conflicts;

  return (
    <MainLayout>
      <PageHeader
        title="Outbox"
        subtitle="Changes saved on this device while offline. They sync to the live site automatically when you're back online."
        breadcrumbs={[{ label: 'Outbox' }]}
        hideCompanyFilter
      />

      {/* Status strip */}
      <div className="bg-white rounded-lg border border-slate-200 px-4 py-3 mb-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
        <span className={`inline-flex items-center gap-1.5 font-semibold ${online ? 'text-emerald-700' : 'text-amber-700'}`}>
          {online ? <Wifi size={15} /> : <CloudOff size={15} />}
          {online ? 'Online' : 'Offline'}
        </span>
        <span className="text-slate-600"><b className="text-slate-800">{pending}</b> waiting</span>
        <span className="text-slate-600"><b className={problems ? 'text-red-700' : 'text-slate-800'}>{problems}</b> to review</span>
        <span className="text-slate-500">
          {lastSyncAt ? `Last sync ${formatSavedAt(lastSyncAt)}` : 'No sync yet on this device'}
        </span>
        <button
          type="button"
          onClick={syncNow}
          disabled={!online || busy || syncing}
          className="ml-auto inline-flex items-center gap-1.5 rounded-lg bg-primary-600 px-3 py-1.5 text-white font-semibold hover:bg-primary-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy || syncing ? <RefreshCw size={14} className="animate-spin" /> : <Send size={14} />}
          Sync now
        </button>
      </div>

      <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
        {loading ? (
          <div className="p-6 text-center text-slate-500 text-sm">Loading…</div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center">
            <CheckCircle2 size={28} className="mx-auto text-emerald-500 mb-2" />
            <p className="text-slate-800 font-semibold text-sm">Nothing waiting.</p>
            <p className="text-slate-500 text-[12.5px] mt-1">Everything you did on this device has reached the live site.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12.5px]">
              <thead>
                <tr className="bg-primary-50 text-primary-800 text-left">
                  <th className="px-3 py-2 font-bold">Change</th>
                  <th className="px-3 py-2 font-bold">Saved</th>
                  <th className="px-3 py-2 font-bold">Status</th>
                  <th className="px-3 py-2 font-bold">Details</th>
                  <th className="px-3 py-2 font-bold text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} className="border-t border-slate-100 odd:bg-white even:bg-primary-50/40 hover:bg-primary-50/70">
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-800">{row.label}</div>
                      <div className="text-[11px] text-slate-500">
                        {METHOD_WORD[row.method] || row.method}
                        {row.clientId ? ' · number pending until synced' : ''}
                        {row.attempts > 1 ? ` · ${row.attempts} attempts` : ''}
                      </div>
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap text-slate-700">{formatSavedAt(row.createdAt)}</td>
                    <td className="px-3 py-2"><StatusChip status={row.status} /></td>
                    <td className="px-3 py-2 text-slate-600 max-w-[380px]">
                      {row.lastError
                        ? <span className="break-words">{row.lastError}</span>
                        : <span className="text-slate-400">{row.status === OUTBOX_STATUS.waiting ? (online ? 'Will send on the next sync.' : 'Will send when back online.') : '—'}</span>}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {(row.status === OUTBOX_STATUS.failed || row.status === OUTBOX_STATUS.conflict) && (
                        <button type="button" onClick={() => retry(row)} title="Queue again"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 mr-1.5">
                          <RotateCcw size={13} /> Retry
                        </button>
                      )}
                      {row.status !== OUTBOX_STATUS.sending && (
                        <button type="button" onClick={() => discard(row)} title="Remove from this device"
                          className="inline-flex items-center gap-1 rounded-md border border-red-200 px-2 py-1 text-red-700 hover:bg-red-50">
                          <Trash2 size={13} /> Discard
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </MainLayout>
  );
}
