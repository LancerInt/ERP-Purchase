/**
 * Boots offline mode once at app start (main.jsx):
 *   - mirrors the browser's online/offline events into the store;
 *   - starts the outbox sync loop and toasts each change that lands;
 *   - registers the service worker (offline shell + update prompt);
 *   - prefetches the offline data set after sign-in / reconnect;
 *   - prunes the read cache so it stays bounded.
 */
import toast from 'react-hot-toast';
import store from '../store/index.js';
import { setOnline } from '../store/slices/offlineSlice.js';
import { startSyncLoop, flushIfPending, onSynced } from './sync.js';
import { onOutboxChange } from './outbox.js';
import { registerServiceWorker, requestBackgroundSync } from './swRegister.jsx';
import { startPrefetch } from './prefetch.js';
import { pruneCache } from './readCache.js';

const DOC_NO_FIELDS = ['request_no', 'pr_no', 'receipt_no', 'grn_no', 'po_no', 'bill_no', 'payment_no', 'batch_no'];

export function syncedMessage(item, response) {
  const data = response?.data || {};
  const no = DOC_NO_FIELDS.map((f) => data[f]).find(Boolean)
    || (data.batch && data.batch.id ? 'scan batch' : null);
  return no ? `${item.label} synced: ${no}` : `${item.label} synced to the live site.`;
}

let started = false;

export function initOffline() {
  if (started || typeof window === 'undefined') return;
  started = true;

  const mirror = (online) => store.dispatch(setOnline({ online, reason: online ? null : 'browser' }));
  window.addEventListener('online', () => mirror(true));
  window.addEventListener('offline', () => mirror(false));
  if (navigator.onLine === false) mirror(false);

  startSyncLoop();
  onSynced(({ item, response }) => toast.success(syncedMessage(item, response), { duration: 6000 }));
  // Arm Background Sync only when something NEW is queued. Reacting to every
  // change looped: a sync pass updates the rows it tries, which re-armed the
  // sync, which woke the pass again — hundreds of attempts a minute.
  onOutboxChange((type) => { if (type === 'enqueue') requestBackgroundSync(); });

  registerServiceWorker({ onFlushRequest: () => flushIfPending().catch(() => {}) });
  startPrefetch(store);
  pruneCache().catch(() => {});
}
