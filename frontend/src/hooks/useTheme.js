// App accent theme — switchable at runtime. Sets data-theme on <html>, which
// re-tints the primary/indigo Tailwind ramps (they resolve to CSS variables
// defined per theme in globals.css). Persisted in localStorage.
import { useState, useEffect, useCallback } from 'react';

const KEY = 'erp.theme';
export const THEMES = [
  { id: '', name: 'Teal', swatch: '#1d6b5c' },
  { id: 'lagoon', name: 'Lagoon', swatch: '#025f67' },
  { id: 'rosewood', name: 'Rosewood', swatch: '#702b40' },
];

export function getTheme() {
  try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
}

export function applyTheme(id) {
  const root = document.documentElement;
  if (id) root.setAttribute('data-theme', id);
  else root.removeAttribute('data-theme');
  try { localStorage.setItem(KEY, id || ''); } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('erp:theme', { detail: id || '' }));
}

export function useTheme() {
  const [theme, setThemeState] = useState(getTheme());
  useEffect(() => {
    const onChange = (e) => setThemeState(e.detail ?? getTheme());
    window.addEventListener('erp:theme', onChange);
    return () => window.removeEventListener('erp:theme', onChange);
  }, []);
  const setTheme = useCallback((id) => { applyTheme(id); setThemeState(id || ''); }, []);
  return { theme, setTheme, themes: THEMES };
}
