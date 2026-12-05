// Global company switcher — pick a company and it sticks across the whole app.
// Place in a page header; it reads/writes the shared global company filter.
//
// Styled to match the Purchase/Expense/Freight WORKSPACE top-bar switcher:
// a gradient avatar with the company initials + the name and a dropdown that
// lists "All Companies" and every company (a check marks the active one),
// instead of a row of per-company chips. One component, so every page that
// renders it through PageHeader changes together.
import { useState, useRef, useEffect } from 'react';
import { ChevronDown, Check, Building2 } from 'lucide-react';
import { useGlobalCompany } from '../../hooks/useGlobalCompany.js';

// Short label for a company (trade name if set, else a tidy legal name).
const shortName = (c) => c.trade_name || c.legal_name || c.company_code || '—';

// Two-letter initials from a company name (e.g. "SS Biochem" -> "SB").
const initialsOf = (name) => {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '—';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
};

export default function CompanyFilter({ className = '', onDark = false }) {
  const { company, setCompany, companies } = useGlobalCompany();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);

  useEffect(() => {
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, []);

  if (!companies || companies.length < 2) return null;  // nothing to switch

  const active = (companies || []).find((c) => String(c.id) === String(company || ''));
  const label = active ? shortName(active) : 'All Companies';
  const initials = active ? initialsOf(shortName(active)) : 'AC';

  // Button colours invert on a dark/teal band so the switcher stays legible.
  const btnCls = onDark
    ? 'bg-white/10 text-white border-white/40 hover:bg-white/20'
    : 'bg-white text-slate-800 border-slate-200 hover:border-primary-300';

  return (
    <div ref={rootRef} className={`relative inline-flex ${className}`}>
      <button type="button" onClick={() => setOpen((o) => !o)}
        title="Company — applies across every page"
        className={`flex items-center gap-2 rounded-lg border px-2 py-1 transition ${btnCls}`}>
        <span className="w-7 h-7 rounded-lg bg-gradient-to-br from-primary-500 to-violet-500 text-white flex items-center justify-center font-extrabold text-[11px] flex-shrink-0">{initials}</span>
        <span className={`text-[13px] font-bold truncate max-w-[160px] ${onDark ? 'text-white' : 'text-slate-900'}`}>{label}</span>
        <ChevronDown size={13} className={`transition-transform ${onDark ? 'text-white/80' : 'text-slate-400'} ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-[60]" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-full mt-1.5 z-[61] w-60 bg-white border border-slate-200 rounded-xl shadow-xl py-1.5">
            <div className="px-3 py-1 text-[9px] font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5"><Building2 size={11} /> Company</div>
            {[{ id: '', _all: true }, ...companies].map((c) => {
              const cid = String(c.id || '');
              const isActive = cid === String(company || '');
              const nm = c._all ? 'All Companies' : shortName(c);
              return (
                <button key={cid || 'all'} type="button"
                  onClick={() => { setCompany(cid); setOpen(false); }}
                  title={c._all ? 'All companies' : c.legal_name}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-left hover:bg-primary-50 ${isActive ? 'text-primary-700 font-semibold bg-primary-50/60' : 'text-slate-700'}`}>
                  <span className="truncate">{nm}</span>
                  {isActive && <Check size={14} className="text-primary-600 flex-shrink-0" />}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
