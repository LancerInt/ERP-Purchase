/**
 * ThemeSwitcher — pick the app accent theme (Teal / Lagoon / Rosewood).
 * Small palette button + popover; sets data-theme on <html> via useTheme.
 */
import { useState, useRef, useEffect } from 'react';
import { Palette, Check } from 'lucide-react';
import { useTheme } from '../../hooks/useTheme.js';

export default function ThemeSwitcher({ className = '' }) {
  const { theme, setTheme, themes } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const active = themes.find((t) => t.id === theme) || themes[0];

  return (
    <div ref={ref} className={`relative ${className}`}>
      <button type="button" onClick={() => setOpen((v) => !v)} title="Theme"
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:border-primary-300">
        <span className="h-3 w-3 rounded-full border border-black/10" style={{ background: active.swatch }} />
        <Palette size={14} className="text-slate-400" />
      </button>
      {open && (
        <div className="absolute right-0 z-[200] mt-1 w-44 rounded-lg border border-slate-200 bg-white py-1 shadow-xl">
          <div className="px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Theme</div>
          {themes.map((t) => (
            <button key={t.id || 'teal'} type="button"
              onClick={() => { setTheme(t.id); setOpen(false); }}
              className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-slate-50">
              <span className="h-4 w-4 rounded-full border border-black/10" style={{ background: t.swatch }} />
              <span className="flex-1 text-slate-700">{t.name}</span>
              {theme === t.id && <Check size={14} className="text-primary-600" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
