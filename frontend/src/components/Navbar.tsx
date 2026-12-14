import { Link, useLocation, useNavigate } from 'react-router-dom';
import { LogOut, Plus } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { NotificationBell } from './NotificationBell';

export function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  if (!user) return null;

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  const navItems = [
    { to: '/dashboard', label: 'Studio' },
    { to: '/audio-test', label: 'Audio Check' },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#0A0B0E]/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-[1380px] items-center justify-between gap-6 px-6">
        <div className="flex items-center gap-8">
          <Link
            to="/dashboard"
            className="font-display flex items-center gap-2.5 text-lg font-semibold tracking-tight text-[#F4F5F7] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 rounded-md px-1 py-0.5"
          >
            <img src="/logo.png" alt="SongSync" className="w-9 h-9 rounded-lg object-cover shrink-0" />
            <span>SONGSYNC</span>
          </Link>

          <nav className="hidden md:flex items-center gap-7" aria-label="Primary navigation">
            {navItems.map((item) => {
              const isActive = location.pathname.startsWith(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`relative py-5 text-sm font-medium transition-colors duration-150 whitespace-nowrap shrink-0 ${
                    isActive ? 'text-[#F4F5F7]' : 'text-[#8E95A5] hover:text-[#D1D5DF]'
                  }`}
                >
                  {item.label}
                  {isActive && (
                    <span className="absolute inset-x-0 -bottom-[1px] h-[2px] bg-amber-400 rounded-full" />
                  )}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <Link
            to="/dashboard?new=1"
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-[#0A0B0E] shadow-sm transition-all duration-150 hover:bg-amber-400 active:scale-[0.98] whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.5]" aria-hidden="true" />
            <span>New Song</span>
          </Link>

          <NotificationBell />

          <div className="hidden sm:block text-right border-l border-white/[0.08] pl-4">
            <div className="text-xs font-medium text-[#F4F5F7]">{user.full_name}</div>
            <div className="text-[11px] text-[#8E95A5]">{user.email}</div>
          </div>

          <button
            type="button"
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-white/[0.04] px-3 py-1.5 text-xs font-medium text-[#D1D5DF] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sign Out</span>
          </button>
        </div>
      </div>

      <nav
        className="flex md:hidden items-center gap-1 overflow-x-auto border-t border-white/[0.06] px-4 py-1.5"
        aria-label="Mobile navigation"
      >
        {navItems.map((item) => {
          const isActive = location.pathname.startsWith(item.to);
          return (
            <Link
              key={item.to}
              to={item.to}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                isActive
                  ? 'bg-white/[0.08] text-[#F4F5F7]'
                  : 'text-[#8E95A5] hover:text-[#F4F5F7]'
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}
