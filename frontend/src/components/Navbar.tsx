import { Link, useNavigate } from 'react-router-dom';
import { LogOut, Mic } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function Navbar() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  if (!user) return null;

  async function handleLogout() {
    await logout();
    navigate('/login');
  }

  return (
    <header
      className="border-b px-6 py-3 flex items-center justify-between"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div className="flex items-center gap-6">
        <Link to="/dashboard" className="flex items-center gap-2.5 font-bold text-lg tracking-wide">
          <img
            src="/logo.png"
            alt="SongSync"
            className="w-9 h-9 rounded-lg object-cover"
          />
          <span>SONGSYNC</span>
        </Link>

        <nav className="flex items-center gap-4 text-sm font-medium">
          <Link
            to="/dashboard"
            className="hover:opacity-80"
            style={{ color: 'var(--text-secondary)' }}
          >
            Dashboard
          </Link>
          <Link
            to="/audio-test"
            className="flex items-center gap-1 hover:opacity-80"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Mic className="w-4 h-4" />
            Audio Check
          </Link>
        </nav>
      </div>

      <div className="flex items-center gap-4 text-sm">
        <div className="text-right">
          <div className="font-medium">{user.full_name}</div>
          <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {user.email}
          </div>
        </div>
        <button
          onClick={handleLogout}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs font-medium hover:opacity-80 cursor-pointer"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <LogOut className="w-3.5 h-3.5" />
          Sign Out
        </button>
      </div>
    </header>
  );
}
