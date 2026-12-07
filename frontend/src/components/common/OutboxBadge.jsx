/**
 * Small pill for the navigation (Sidebar + TopNav): offline state and how many
 * changes are waiting to sync. Hidden when online with an empty outbox.
 * Tap → /outbox.
 */
import { useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import { CloudOff, CloudUpload, AlertTriangle, RefreshCw } from 'lucide-react';

const TONES = {
  amber: 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100',
  blue: 'bg-blue-50 text-blue-800 border-blue-200 hover:bg-blue-100',
  red: 'bg-red-50 text-red-800 border-red-200 hover:bg-red-100',
};

export default function OutboxBadge({ compact = false, className = '' }) {
  const navigate = useNavigate();
  const { online, reason, pending = 0, failed = 0, conflicts = 0, syncing } = useSelector((s) => s.offline || {});
  const problems = failed + conflicts;
  if (online && !pending && !problems && !syncing) return null;

  let tone; let Icon; let text; let title;
  if (!online) {
    const word = reason === 'slow' ? 'Slow link' : 'Offline';
    tone = 'amber'; Icon = CloudOff;
    text = pending ? `${word} · ${pending}` : word;
    title = pending ? `${word} — ${pending} change(s) waiting to sync` : `${word} — working from data saved on this device`;
  } else if (problems) {
    tone = 'red'; Icon = AlertTriangle;
    text = `${problems} to review`;
    title = `${problems} change(s) could not sync`;
  } else if (syncing) {
    tone = 'blue'; Icon = RefreshCw;
    text = 'Syncing…';
    title = 'Sending saved changes to the live site';
  } else {
    tone = 'blue'; Icon = CloudUpload;
    text = `${pending} waiting`;
    title = `${pending} change(s) waiting to sync`;
  }

  return (
    <button
      type="button"
      onClick={() => navigate('/outbox')}
      title={title}
      aria-label={title}
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[11.5px] font-semibold shrink-0 ${TONES[tone]} ${className}`}
    >
      <Icon size={13} className={syncing && online && !problems ? 'animate-spin' : ''} />
      {!compact && <span className="whitespace-nowrap">{text}</span>}
      {compact && (pending > 0 || problems > 0) && <span>{problems || pending}</span>}
    </button>
  );
}
