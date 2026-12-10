/**
 * TopNav — the alternative navigation layout (chosen via NavLayoutSwitcher).
 *
 * Replaces the left sidebar with: an ⊞ launcher (all modules, as a grid),
 * the active module's pages across a top bar, and mega dropdowns for a page's
 * sub-items. Uses the SAME NAV_SECTIONS + role/permission filtering the Sidebar
 * uses, so both layouts show the same thing.
 */
import { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { LayoutGrid, ChevronDown, ChevronLeft, ChevronRight, LogOut, Bell } from 'lucide-react';
import { NAV_SECTIONS, getRoleNavOrder, getRoleMenu, getAdminNavOrder } from '../../constants/navigation.js';
import usePermissions from '../../hooks/usePermissions.js';
import { useDispatch, useSelector } from 'react-redux';
import { signOut } from '../../store/slices/authSlice.js';
import ThemeSwitcher from '../common/ThemeSwitcher.jsx';
import NavLayoutSwitcher from '../common/NavLayoutSwitcher.jsx';
import OutboxBadge from '../common/OutboxBadge.jsx';

// Resolve the sections/items the current user may see — mirrors Sidebar.
function useVisibleSections() {
  const { canView, isAdmin, isSuperuser, role, isLoading: permsLoading } = usePermissions();
  return useMemo(() => {
    const roleMenu = getRoleMenu(role);
    const base = roleMenu || NAV_SECTIONS;
    const acc = base.map((section) => {
      if (section.adminOnly && !isAdmin && !isSuperuser && !permsLoading) return null;
      const items = section.items.filter((item) => {
        if (item.superuserOnly && !isSuperuser) return false;
        if (!item.module) return true;
        if (permsLoading) return true;
        return canView(item.module);
      });
      if (items.length === 0) return null;
      return { ...section, items };
    }).filter(Boolean);
    if (!roleMenu) {
      const order = (isAdmin || isSuperuser) ? getAdminNavOrder() : getRoleNavOrder(role);
      const rank = (id) => { const i = order.indexOf(id); return i === -1 ? 999 : i; };
      acc.sort((a, b) => rank(a.id) - rank(b.id));
    }
    return acc;
  }, [canView, isAdmin, isSuperuser, role, permsLoading]);
}

export default function TopNav() {
  const navigate = useNavigate();
  const location = useLocation();
  const dispatch = useDispatch();
  // The logged-in user comes from the auth store — the SAME source the
  // Sidebar's user block reads. usePermissions() carries role/flags only (no
  // `user`), so reading it from there left the name as a permanent "User".
  const user = useSelector((state) => state.auth?.user);
  // Unread bell count — the same store slice the Sidebar's pinned bell and the
  // mobile bottom nav read (MainLayout keeps it polled).
  const unreadCount = useSelector((state) => state.notifications?.unreadCount ?? 0);
  const { isAdmin, isSuperuser, role } = usePermissions();
  const sections = useVisibleSections();

  const isActivePath = (path) => path && (location.pathname === path || location.pathname.startsWith(path + '/'));

  // Which module (section) is active — the one holding the current route, else first.
  const activeSection = useMemo(() => {
    const hit = sections.find((s) => s.items.some((i) => isActivePath(i.path)));
    return hit || sections[0] || null;
  }, [sections, location.pathname]);

  const [launcherOpen, setLauncherOpen] = useState(false);
  const [megaFor, setMegaFor] = useState(null); // item.name whose mega is open
  const rootRef = useRef(null);

  // Module tabs can outnumber the width — show scroll arrows + edge fades only
  // when they actually overflow, and only on the side there's more to see.
  const navRef = useRef(null);
  const [canLeft, setCanLeft] = useState(false);
  const [canRight, setCanRight] = useState(false);
  const updateScroll = useCallback(() => {
    const el = navRef.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    setCanLeft(el.scrollLeft > 1);
    setCanRight(el.scrollLeft < max - 1);
  }, []);
  const scrollBy = (dir) => {
    const el = navRef.current;
    if (el) el.scrollBy({ left: dir * Math.max(160, el.clientWidth * 0.7), behavior: 'smooth' });
  };

  useEffect(() => {
    updateScroll();
    const el = navRef.current;
    if (!el) return undefined;
    el.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('resize', updateScroll);
    return () => { el.removeEventListener('scroll', updateScroll); window.removeEventListener('resize', updateScroll); };
  }, [updateScroll, activeSection]);

  useEffect(() => {
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) { setLauncherOpen(false); setMegaFor(null); } };
    const onKey = (e) => { if (e.key === 'Escape') { setLauncherOpen(false); setMegaFor(null); } };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, []);

  const go = (path) => { if (path) navigate(path); setLauncherOpen(false); setMegaFor(null); };
  const SectionIcon = activeSection?.groupIcon;

  // Some "pages" are full-screen portals that hide the top nav entirely (the
  // Purchase/Freight analytics workspaces). Landing the launcher on one traps
  // the user — its only exit is its own ✕. So when opening a module from the
  // launcher, skip to the first NORMAL page; fall back to the first item.
  const PORTAL_PATHS = ['/purchase/analytics', '/freight/dashboard', '/freight/workspace', '/expenses/workspace'];
  const sectionLanding = (s) => {
    const items = s?.items || [];
    const normal = items.find((i) => i.path && !PORTAL_PATHS.includes(i.path));
    return (normal || items[0])?.path;
  };

  return (
    <div ref={rootRef} className="relative z-[55] shrink-0 border-b border-slate-200 bg-white">
      <div className="flex items-center gap-2 px-3 py-2">
        {/* Launcher */}
        <button onClick={() => { setLauncherOpen((v) => !v); setMegaFor(null); }} title="All modules"
          className="w-9 h-9 grid place-items-center rounded-lg border border-slate-200 bg-slate-50 text-primary-700 hover:bg-primary-50 shrink-0">
          <LayoutGrid size={18} />
        </button>
        <div className="w-8 h-8 rounded-lg bg-primary-600 grid place-items-center text-white font-bold shrink-0">L</div>
        {activeSection && (
          <div className="flex items-center gap-1.5 shrink min-w-0 max-w-[9rem] sm:max-w-none">
            {SectionIcon && <SectionIcon size={15} className="text-slate-400 shrink-0" />}
            {/* Truncates on phones ("EXPENSES" → "EXPEN…") instead of
                shoving the page tabs and the right-hand cluster off-screen. */}
            <span className="font-bold text-slate-800 text-sm whitespace-nowrap truncate">{activeSection.label}</span>
          </div>
        )}

        {/* Active module's pages — horizontally scrollable with arrows + edge
            fades that appear only when the tabs overflow. */}
        <div className="relative flex-1 min-w-0 ml-2">
          {/* Left arrow + fade */}
          {canLeft && (
            <>
              <div className="pointer-events-none absolute left-0 top-0 bottom-0 w-8 bg-gradient-to-r from-white to-transparent z-10" />
              <button type="button" onClick={() => scrollBy(-1)} aria-label="Scroll left"
                className="absolute left-0 top-1/2 -translate-y-1/2 z-20 w-6 h-6 grid place-items-center rounded-full bg-white border border-slate-200 shadow-sm text-slate-500 hover:text-primary-700 hover:border-primary-300">
                <ChevronLeft size={15} />
              </button>
            </>
          )}
          <nav ref={navRef} className="flex gap-0.5 overflow-x-auto no-scrollbar scroll-smooth">
            {(activeSection?.items || []).map((it) => {
              const ItIcon = it.icon;
              const on = isActivePath(it.path);
              return (
                <button key={it.path || it.name} onClick={() => go(it.path)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[13px] font-semibold whitespace-nowrap transition
                    ${on ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50'}`}>
                  {ItIcon && <ItIcon size={14} className={on ? 'text-primary-600' : 'text-slate-400'} />}
                  {it.name}
                </button>
              );
            })}
          </nav>
          {/* Right arrow + fade */}
          {canRight && (
            <>
              <div className="pointer-events-none absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-l from-white to-transparent z-10" />
              <button type="button" onClick={() => scrollBy(1)} aria-label="Scroll right"
                className="absolute right-0 top-1/2 -translate-y-1/2 z-20 w-6 h-6 grid place-items-center rounded-full bg-white border border-slate-200 shadow-sm text-slate-500 hover:text-primary-700 hover:border-primary-300">
                <ChevronRight size={15} />
              </button>
            </>
          )}
        </div>

        <div className="flex-1" />
        {/* Appearance switchers + the logged-in user + logout (no sidebar in
            this mode, so the user block the sidebar shows at its foot lives
            here instead — same name + role, click to open the profile). */}
        {/* Notifications bell — the Sidebar pins it at the top of its rail; in
            this layout it lives in the right cluster, so it is on every page
            here too. Red badge = unread count, like the Sidebar's. */}
        <button
          type="button"
          onClick={() => navigate('/notifications')}
          title={unreadCount > 0 ? `Notifications (${unreadCount})` : 'Notifications'}
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          className={`relative w-9 h-9 grid place-items-center rounded-lg shrink-0 transition
            ${isActivePath('/notifications') ? 'bg-primary-50 text-primary-700' : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900'}`}
        >
          <Bell size={18} strokeWidth={isActivePath('/notifications') ? 2 : 1.6} />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 flex items-center justify-center text-[9.5px] font-bold text-white bg-red-500 rounded-full">
              {unreadCount > 99 ? '99+' : unreadCount}
            </span>
          )}
        </button>
        {/* Offline / outbox state — hidden when online with nothing waiting. */}
        <OutboxBadge />
        {/* Appearance controls are desktop affordances; on a phone the row
            needs the width for the bell, the user and the logout. */}
        <div className="hidden sm:contents">
          <ThemeSwitcher />
        </div>
        <NavLayoutSwitcher className="hidden sm:inline-flex" />
        <button onClick={() => navigate('/profile')} title={`${user?.name || 'User'} — view profile`}
          className="flex items-center gap-2 pl-1 pr-2 py-1 rounded-lg hover:bg-slate-50 shrink-0 max-w-[200px]">
          <span className="w-8 h-8 rounded-full bg-gradient-to-br from-primary-500 to-primary-700 grid place-items-center text-white text-xs font-semibold shrink-0 shadow-sm">
            {(user?.name || user?.username || 'U').charAt(0).toUpperCase()}
          </span>
          <span className="hidden md:block min-w-0 text-left">
            <span className="block text-[13px] font-semibold text-slate-800 truncate leading-tight">{user?.name || user?.username || 'User'}</span>
            <span className="block text-[11px] text-slate-400 truncate leading-tight">
              {(typeof role === 'string' ? role : role?.name)
                || (isSuperuser ? 'Superuser' : isAdmin ? 'Administrator' : 'Member')}
            </span>
          </span>
        </button>
        <button onClick={() => { dispatch(signOut()); navigate('/login'); }} title="Logout"
          className="w-9 h-9 grid place-items-center rounded-lg text-red-600 hover:bg-red-50 shrink-0">
          <LogOut size={18} strokeWidth={1.6} />
        </button>
      </div>

      {/* Launcher grid — all modules */}
      {launcherOpen && (
        <div className="absolute left-3 top-full mt-1 w-[640px] max-w-[calc(100vw-24px)] rounded-2xl border border-slate-200 bg-white shadow-2xl p-4 z-40">
          <h3 className="font-bold text-slate-800 text-sm font-[Space_Grotesk]">All modules</h3>
          <p className="text-[12px] text-slate-500 mb-3">Pick a module — its pages fill the top nav.</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5">
            {sections.map((s) => {
              const Ic = s.groupIcon;
              const on = s.id === activeSection?.id;
              const first = sectionLanding(s);
              return (
                <button key={s.id} onClick={() => go(first)}
                  className={`rounded-xl border p-3 text-center transition ${on ? 'border-primary-500 bg-primary-50' : 'border-slate-200 hover:border-primary-300 hover:shadow-md'}`}>
                  <div className="w-10 h-10 rounded-xl bg-primary-50 text-primary-700 grid place-items-center mx-auto mb-1.5">{Ic && <Ic size={18} />}</div>
                  <div className="text-[12px] font-semibold text-slate-800 leading-tight">{s.label}</div>
                  <div className="text-[10px] text-slate-400 truncate">{s.items.length} page{s.items.length !== 1 ? 's' : ''}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
