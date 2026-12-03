/**
 * NavLayoutSwitcher — pick the navigation layout (Sidebar / Top Nav).
 * A compact segmented control. In `fitSidebar` mode it fills its container as
 * two equal halves with labels always shown, so it fits the slim sidebar
 * without overflowing; otherwise it's inline (labels hidden below sm).
 */
import { PanelLeft, PanelTop } from 'lucide-react';
import { useNavLayout } from '../../hooks/useNavLayout.js';

export default function NavLayoutSwitcher({ className = '', fitSidebar = false }) {
  const { layout, setLayout } = useNavLayout();
  const Opt = ({ id, label, Icon }) => (
    <button type="button" onClick={() => setLayout(id)} title={label}
      className={`inline-flex items-center justify-center gap-1 py-1 text-[11px] font-semibold transition
        ${fitSidebar ? 'flex-1 px-1.5' : 'px-2'}
        ${layout === id ? 'bg-primary-600 text-white' : 'bg-white text-slate-500 hover:bg-slate-50'}`}>
      <Icon size={13} className="shrink-0" />
      <span className={fitSidebar ? 'truncate' : 'hidden sm:inline'}>{label}</span>
    </button>
  );
  return (
    <div className={`inline-flex overflow-hidden rounded-lg border border-slate-300 ${fitSidebar ? 'w-full' : ''} ${className}`}>
      <Opt id="side" label="Sidebar" Icon={PanelLeft} />
      <Opt id="top" label="Top Nav" Icon={PanelTop} />
    </div>
  );
}
