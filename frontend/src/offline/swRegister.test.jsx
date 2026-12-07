/**
 * Service-worker registration: the first time the worker finishes precaching
 * the app, the user is told the device can now open the ERP offline; a new
 * build shows the Reload prompt instead of swapping code under them.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const captured = {};
vi.mock('virtual:pwa-register', () => ({
  registerSW: (opts) => { Object.assign(captured, opts); return vi.fn(); },
}));
vi.mock('react-hot-toast', () => {
  const t = vi.fn();
  t.success = vi.fn();
  t.dismiss = vi.fn();
  return { default: t };
});

import toast from 'react-hot-toast';
import { registerServiceWorker, OFFLINE_READY_MESSAGE } from './swRegister.jsx';

beforeEach(() => {
  vi.clearAllMocks();
  Object.keys(captured).forEach((k) => delete captured[k]);
  Object.defineProperty(window.navigator, 'serviceWorker', {
    configurable: true,
    value: { addEventListener: vi.fn(), ready: Promise.resolve({}) },
  });
});

describe('registerServiceWorker', () => {
  it('registers immediately and announces when the offline copy is ready', async () => {
    registerServiceWorker();
    await new Promise((r) => setTimeout(r, 0));   // dynamic import tick
    expect(captured.immediate).toBe(true);
    expect(typeof captured.onOfflineReady).toBe('function');
    captured.onOfflineReady();
    expect(toast.success).toHaveBeenCalledWith(OFFLINE_READY_MESSAGE, expect.objectContaining({ id: 'sw-offline-ready' }));
  });

  it('shows the Reload prompt (not an automatic swap) when a new build is waiting', async () => {
    registerServiceWorker();
    await new Promise((r) => setTimeout(r, 0));
    captured.onNeedRefresh();
    expect(toast).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ id: 'sw-update-ready', duration: Infinity }));
  });

  it('relays the worker\'s FLUSH_OUTBOX message to the app', () => {
    const onFlushRequest = vi.fn();
    registerServiceWorker({ onFlushRequest });
    const [[event, handler]] = window.navigator.serviceWorker.addEventListener.mock.calls;
    expect(event).toBe('message');
    handler({ data: { type: 'FLUSH_OUTBOX' } });
    expect(onFlushRequest).toHaveBeenCalledTimes(1);
  });
});
