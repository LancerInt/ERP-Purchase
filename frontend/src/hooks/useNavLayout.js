// Navigation layout — 'side' (left sidebar, default) or 'top' (launcher + top
// nav + mega). Persisted in localStorage; broadcast so MainLayout re-renders.
import { useState, useEffect, useCallback } from 'react';

const KEY = 'erp.navLayout';
const EVT = 'erp:navLayout';
export const NAV_LAYOUTS = [
  { id: 'side', name: 'Sidebar' },
  { id: 'top', name: 'Top Nav' },
];

export function getNavLayout() {
  try { return localStorage.getItem(KEY) || 'side'; } catch { return 'side'; }
}

export function setNavLayout(id) {
  const v = id === 'top' ? 'top' : 'side';
  try { localStorage.setItem(KEY, v); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent(EVT, { detail: v }));
}

export function useNavLayout() {
  const [layout, setLayoutState] = useState(getNavLayout());
  useEffect(() => {
    const onChange = (e) => setLayoutState(e.detail ?? getNavLayout());
    const onStorage = (e) => { if (e.key === KEY) setLayoutState(e.newValue || 'side'); };
    window.addEventListener(EVT, onChange);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(EVT, onChange); window.removeEventListener('storage', onStorage); };
  }, []);
  const setLayout = useCallback((id) => { setNavLayout(id); setLayoutState(id === 'top' ? 'top' : 'side'); }, []);
  return { layout, setLayout, layouts: NAV_LAYOUTS };
}
