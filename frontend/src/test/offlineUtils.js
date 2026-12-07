// Shared helpers for the offline-mode tests (fresh IndexedDB, fake store,
// navigator.onLine switch, axios error factories).
import { vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { AxiosError } from 'axios';
import { _resetDbForTests } from '../offline/db.js';

export function freshIndexedDb() {
  globalThis.indexedDB = new IDBFactory();
  _resetDbForTests();
}

export function setOnLine(value) {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, get: () => value });
}

export function fakeStore(overrides = {}) {
  const state = {
    auth: { token: 'access-1', refreshToken: 'refresh-1', ...(overrides.auth || {}) },
    offline: { online: true, ...(overrides.offline || {}) },
  };
  const dispatch = vi.fn((action) => {
    if (action.type === 'offline/setOnline') state.offline.online = !!action.payload.online;
    if (action.type === 'auth/logout') { state.auth.token = null; state.auth.refreshToken = null; }
  });
  return { getState: () => state, dispatch };
}

export function networkError(config) {
  return new AxiosError('Network Error', 'ERR_NETWORK', config, null, undefined);
}

export function timeoutError(config) {
  return new AxiosError('timeout of 30000ms exceeded', 'ECONNABORTED', config, null, undefined);
}

export function httpError(config, status, data = {}) {
  return new AxiosError(`Request failed with status code ${status}`, 'ERR_BAD_REQUEST', config, {},
    { status, data, headers: {}, config, statusText: '' });
}

export function okResponse(config, data, status = 200) {
  return { data, status, statusText: 'OK', headers: {}, config, request: {} };
}

export function signInAs(email) {
  localStorage.setItem('accessToken', 'access-1');
  localStorage.setItem('refreshToken', 'refresh-1');
  localStorage.setItem('user', JSON.stringify({ email, name: email }));
}
