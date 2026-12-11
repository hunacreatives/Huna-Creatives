import { useLayoutEffect, useRef } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/AuthContext';
import { useDemo } from '@/contexts/DemoContext';
import { exitDemo } from '@/lib/demoBooking';
import { useSidebarTip } from './SidebarTip';

// Each page mounts its own AdminLayout, so this component remounts on every
// navigation — keep the nav's scroll position outside the component so the
// sidebar doesn't snap back to the top on each click.
let savedNavScroll = 0;

const navItems = [
  { to: '/hub/admin/dashboard', label: 'Dashboard', icon: 'ri-layout-grid-line' },
  { to: '/hub/admin/projects', label: 'Projects', icon: 'ri-folder-line' },
  { divider: true, label: 'People' },
  { to: '/hub/admin/contractors', label: 'Employees', icon: 'ri-team-line' },
  { to: '/hub/admin/attendance', label: 'Attendance', icon: 'ri-time-line' },
  { to: '/hub/admin/documents', label: 'Contracts', icon: 'ri-file-text-line', ownerOnly: true },
  { to: '/hub/admin/letters', label: 'Letters', icon: 'ri-mail-send-line' },
  { to: '/hub/admin/performance', label: 'Performance', icon: 'ri-medal-line', ownerOnly: true },
  { divider: true, label: 'Approvals' },
  { to: '/hub/admin/requests', label: 'Request Center', icon: 'ri-inbox-line' },
  { to: '/hub/admin/docrequests', label: 'Doc Requests', icon: 'ri-file-list-3-line' },
  { divider: true, label: 'Inbound' },
  { to: '/hub/admin/job-postings', label: 'Job Postings', icon: 'ri-briefcase-4-line', demoHidden: true },
  { to: '/hub/admin/applications', label: 'Applications', icon: 'ri-user-search-line' },
  { to: '/hub/admin/contact', label: 'Contact Inbox', icon: 'ri-mail-line' },
  { to: '/hub/admin/questionnaires', label: 'Questionnaires', icon: 'ri-questionnaire-line', devOnly: true },
  { divider: true, label: 'Finance' },
  { to: '/hub/admin/payroll', label: 'Payroll', icon: 'ri-bar-chart-2-line' },
  { to: '/hub/admin/invoice-log', label: 'Invoice Log', icon: 'ri-bill-line', ownerOnly: true },
  { to: '/hub/admin/revenue', label: 'Revenue', icon: 'ri-line-chart-line', ownerOnly: true },
  { divider: true, label: 'Resources' },
  { to: '/hub/admin/access', label: 'Access', icon: 'ri-lock-2-line' },
  { to: '/hub/admin/sop', label: 'SOP Library', icon: 'ri-book-open-line' },
  { to: '/hub/admin/announcements', label: 'Announcements', icon: 'ri-megaphone-line' },
  { divider: true, label: '' },
  { to: '/hub/admin/auditlog', label: 'Audit Log', icon: 'ri-shield-check-line' },
  { to: '/hub/admin/settings', label: 'Settings', icon: 'ri-settings-3-line' },
];

interface Props {
  collapsed: boolean;
  onToggle: () => void;
}

export default function AdminSidebar({ collapsed, onToggle }: Props) {
  const { hubUser, signOut } = useAuth();
  const { isDemo, demoUser } = useDemo();
  const navigate = useNavigate();
  const { bind: tipFor, tipEl, clearTip } = useSidebarTip(collapsed);
  const navScrollRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (navScrollRef.current) navScrollRef.current.scrollTop = savedNavScroll;
  }, []);
  const activeUser = isDemo ? demoUser : hubUser;
  const visibleNavItems = navItems
    .filter((item) => !(item as { devOnly?: boolean }).devOnly || hubUser?.is_developer)
    // Hide demo-excluded items (e.g. Event RSVPs) when previewing the demo.
    .filter((item) => !(isDemo && (item as { demoHidden?: boolean }).demoHidden))
    // Invoice Log / Revenue are financial data restricted to the owner role.
    .filter((item) => !(item as { ownerOnly?: boolean }).ownerOnly || activeUser?.role === 'owner');

  const handleSignOut = async () => {
    if (isDemo) {
      exitDemo();
      return;
    }
    await signOut();
    navigate('/hub/login');
  };

  return (
    <aside
      className={`h-full lg:h-screen lg:px-4 lg:py-5 bg-transparent flex flex-col transition-all duration-300 ease-in-out flex-shrink-0 ${
        collapsed ? 'w-[92px]' : 'w-full lg:w-[260px]'
      }`}
    >
      <div
        className="flex flex-col flex-1 min-h-0 lg:rounded-[30px] overflow-hidden"
        style={{
          background: 'rgba(255,255,255,0.55)',
          backdropFilter: 'blur(24px)',
          WebkitBackdropFilter: 'blur(24px)',
          boxShadow: '0 8px 32px rgba(99,120,200,0.10), inset 0 1px 0 rgba(255,255,255,0.8)',
          border: '1px solid rgba(255,255,255,0.75)',
        }}
      >

        {/* Logo */}
        <div className={`flex items-center gap-2.5 px-4 h-[66px] border-b border-white/60 ${collapsed ? 'justify-center px-0' : ''}`}>
          <div
            onClick={collapsed ? () => { clearTip(); onToggle(); } : undefined}
            {...(collapsed ? tipFor('Expand sidebar') : {})}
            className={`w-10 h-10 rounded-2xl bg-[#FF6B35] text-white flex items-center justify-center shadow-sm flex-shrink-0 ${collapsed ? 'cursor-pointer hover:bg-[#e55a27] transition-colors' : ''}`}
          >
            <img src="/s-logo.png" alt="S" className="w-6 h-6 object-contain" style={{ filter: 'invert(1)' }} />
          </div>
          {!collapsed && (
            <>
              <div className="min-w-0">
                <p className="text-[10px] uppercase tracking-widest text-gray-400 font-semibold truncate">Huna Ops</p>
                <p className="text-[16px] font-semibold text-gray-800 leading-none">Sentro</p>
              </div>
              <button
                onClick={onToggle}
                className="ml-auto w-8 h-8 rounded-full border border-gray-200/60 text-gray-400 hover:text-gray-700 cursor-pointer transition-colors flex-shrink-0 bg-white/40"
              >
                <i className="ri-menu-fold-line text-sm"></i>
              </button>
            </>
          )}
        </div>

        {/* Nav */}
        <nav ref={navScrollRef} onScroll={e => { savedNavScroll = e.currentTarget.scrollTop; clearTip(); }}
          className={`flex-1 min-h-0 overflow-y-auto pt-4 pb-3 ${collapsed ? 'px-2' : 'px-3'}`}>
          {visibleNavItems.map((item, idx) => {
            if ((item as any).divider) {
              return !collapsed ? (
                <div key={idx} className={`px-3 ${item.label ? 'pt-4 pb-2' : 'pt-3'}`}>
                  {item.label
                    ? <p className="text-[10px] font-semibold uppercase tracking-widest text-gray-400/70">{item.label}</p>
                    : <div className="border-t border-gray-200/50" />}
                </div>
              ) : <div key={idx} className="mx-3 my-3 border-t border-gray-200/50"></div>;
            }
            return (
              <NavLink
                key={item.to}
                to={item.to!}
                className={({ isActive }) =>
                  `group flex items-center gap-3 px-3 py-2 rounded-2xl text-[13px] transition-all cursor-pointer ${
                    isActive
                      ? 'bg-white/70 text-[#FF6B35] shadow-sm shadow-orange-100/60'
                      : 'text-gray-500 hover:bg-white/50 hover:text-gray-800'
                  } ${collapsed ? 'justify-center px-2' : ''}`
                }
                {...tipFor(item.label)}
              >
                <div className="w-5 h-5 flex items-center justify-center flex-shrink-0">
                  <i className={`${item.icon} text-[16px]`}></i>
                </div>
                {!collapsed && (
                  <span className="truncate min-w-0 transition-transform duration-300 group-hover:translate-x-0.5">
                    {item.label}
                  </span>
                )}
              </NavLink>
            );
          })}
        </nav>

        {/* Bottom: user + sign out */}
        <div className={`border-t border-white/60 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] ${collapsed ? 'px-2' : ''}`}>
          {!collapsed && activeUser ? (
            <div className="flex items-center gap-2.5 px-2 py-1 min-w-0">
              {activeUser.avatar_url ? (
                <img src={activeUser.avatar_url} alt={activeUser.full_name} className="w-7 h-7 rounded-full object-cover object-top flex-shrink-0" />
              ) : (
                <div className="w-7 h-7 rounded-full bg-[#FF6B35] flex items-center justify-center flex-shrink-0">
                  <span className="text-xs font-bold text-white">{activeUser.full_name.charAt(0)}</span>
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-gray-800 truncate leading-tight">{activeUser.full_name}</p>
                <p className="text-[11px] text-gray-400 capitalize truncate">{activeUser.role}</p>
              </div>
              <button onClick={handleSignOut} title="Sign out"
                className="w-8 h-8 flex items-center justify-center rounded-xl text-gray-400 hover:text-red-500 hover:bg-white/50 transition-colors cursor-pointer flex-shrink-0">
                <i className="ri-logout-box-r-line text-[18px]"></i>
              </button>
            </div>
          ) : collapsed ? (
            <button onClick={handleSignOut} {...tipFor('Sign out')}
              className="flex items-center justify-center text-gray-400 hover:text-red-500 transition-colors cursor-pointer w-full rounded-2xl px-0 py-2 hover:bg-white/50">
              <i className="ri-logout-box-r-line text-[18px]"></i>
            </button>
          ) : null}
        </div>
      </div>
      {tipEl}
    </aside>
  );
}
