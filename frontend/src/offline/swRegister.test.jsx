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
import { registerServiceWorker, watchForUpdates, OFFLINE_READY_MESSAGE } from './swRegister.jsx';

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

  it('checks for a new build hourly and when the user returns to the tab', async () => {
    registerServiceWorker();
    await new Promise((r) => setTimeout(r, 0));
    expect(typeof captured.onRegisteredSW).toBe('function');

    vi.useFakeTimers();
    try {
      const registration = { update: vi.fn(() => Promise.resolve()) };
      const stop = watchForUpdates(registration, { intervalMs: 1000, minGapMs: 500 });
      vi.advanceTimersByTime(1000);
      expect(registration.update).toHaveBeenCalledTimes(1);          // the hourly check
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
      expect(registration.update).toHaveBeenCalledTimes(1);          // too soon after the last check
      vi.advanceTimersByTime(600);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(registration.update).toHaveBeenCalledTimes(2);          // back to the tab → check
      stop();
      vi.advanceTimersByTime(5000);
      expect(registration.update).toHaveBeenCalledTimes(2);          // stopped
    } finally {
      vi.useRealTimers();
    }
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
