/**
 * NavLayoutSwitcher — pick the navigation layout (Sidebar / Top Nav).
 * A compact segmented control; sits next to the ThemeSwitcher.
 */
import { PanelLeft, PanelTop } from 'lucide-react';
import { useNavLayout } from '../../hooks/useNavLayout.js';

export default function NavLayoutSwitcher({ className = '' }) {
  const { layout, setLayout } = useNavLayout();
  const Opt = ({ id, label, Icon }) => (
    <button type="button" onClick={() => setLayout(id)} title={label}
      className={`inline-flex items-center justify-center gap-1 px-2 py-1 text-[11px] font-semibold transition
        ${layout === id ? 'bg-primary-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
      <Icon size={13} /> <span className="hidden sm:inline">{label}</span>
    </button>
  );
  return (
    <div className={`inline-flex overflow-hidden rounded-lg border border-slate-300 ${className}`}>
      <Opt id="side" label="Sidebar" Icon={PanelLeft} />
      <Opt id="top" label="Top Nav" Icon={PanelTop} />
    </div>
  );
}
