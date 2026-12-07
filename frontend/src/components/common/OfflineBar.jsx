/**
 * One slim bar at the top of every page (MainLayout) that tells the truth
 * about connectivity and the outbox:
 *
 *   offline              amber  "You're offline. Showing data saved at 10:32. 3 changes waiting."
 *   syncing              blue   "Syncing 3 changes…"
 *   failed / conflicts   red    "2 changes could not sync. Review"
 *   waiting (online)     blue   "3 changes waiting to sync. Sync now"
 *   online, nothing      —      renders nothing at all
 */
import { useSelector } from 'react-redux';
import { Link } from 'react-router-dom';
import { WifiOff, RefreshCw, AlertTriangle, CloudUpload } from 'lucide-react';
import { flushOutbox } from '../../offline/sync.js';

export function formatSavedAt(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return time;
  return `${d.toLocaleDateString([], { day: '2-digit', month: 'short' })} ${time}`;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function OfflineBar() {
  const { online, reason, cacheAsOf, pending = 0, failed = 0, conflicts = 0, syncing } = useSelector((s) => s.offline || {});
  const problems = failed + conflicts;
  if (online && !pending && !problems && !syncing) return null;

  const base = 'flex items-center gap-2 px-3 sm:px-6 py-1.5 text-[12.5px] border-b print:hidden';
  const link = 'ml-auto shrink-0 font-semibold underline underline-offset-2 hover:no-underline';

  if (!online) {
    // 'slow' = connected, but requests time out (a few KB/s): same experience
    // as offline, said honestly.
    const slow = reason === 'slow';
    return (
      <div role="status" className={`${base} bg-amber-50 text-amber-900 border-amber-200`}>
        <WifiOff size={15} className="shrink-0 text-amber-600" />
        <span className="min-w-0 truncate">
          {slow ? 'Connection is too slow.' : "You're offline."}
          {cacheAsOf ? ` Showing data saved at ${formatSavedAt(cacheAsOf)}.` : ' Showing data saved on this device.'}
          {pending > 0 && ` ${plural(pending, 'change')} waiting to sync.`}
        </span>
        <Link to="/outbox" className={link}>{pending > 0 ? 'View' : 'Outbox'}</Link>
      </div>
    );
  }
  if (syncing) {
    return (
      <div role="status" className={`${base} bg-blue-50 text-blue-900 border-blue-200`}>
        <RefreshCw size={15} className="shrink-0 text-blue-600 animate-spin" />
        <span className="min-w-0 truncate">Syncing {plural(pending || 1, 'change')} to the live site…</span>
        <Link to="/outbox" className={link}>View</Link>
      </div>
    );
  }
  if (problems > 0) {
    return (
      <div role="status" className={`${base} bg-red-50 text-red-900 border-red-200`}>
        <AlertTriangle size={15} className="shrink-0 text-red-600" />
        <span className="min-w-0 truncate">
          {plural(problems, 'change')} could not sync and {problems === 1 ? 'needs' : 'need'} your review.
          {pending > 0 && ` ${plural(pending, 'other')} waiting.`}
        </span>
        <Link to="/outbox" className={link}>Review</Link>
      </div>
    );
  }
  return (
    <div role="status" className={`${base} bg-blue-50 text-blue-900 border-blue-200`}>
      <CloudUpload size={15} className="shrink-0 text-blue-600" />
      <span className="min-w-0 truncate">{plural(pending, 'change')} waiting to sync to the live site.</span>
      <button type="button" onClick={() => { flushOutbox(); }} className={link}>Sync now</button>
    </div>
  );
}
