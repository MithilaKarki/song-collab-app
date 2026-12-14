import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Bell, CheckCheck, Mail } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import type { NotificationItem, User } from '../types/songsync';

export function NotificationBell() {
  const { user } = useAuth();
  const [emailPref, setEmailPref] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [savingPref, setSavingPref] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiFetch<{ unread_count: number; notifications: NotificationItem[] }>('/notifications/');
      setUnreadCount(data.unread_count);
      setItems(data.notifications);
    } catch {
      // ignore transient network errors
    }
  }, []);

  useEffect(() => {
    loadNotifications();
    const id = window.setInterval(loadNotifications, 15000);
    return () => window.clearInterval(id);
  }, [loadNotifications]);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  async function handleMarkAllRead() {
    await apiFetch('/notifications/mark-read/', { method: 'POST', body: JSON.stringify({}) });
    setUnreadCount(0);
    setItems((prev) => prev.map((n) => ({ ...n, is_read: true })));
  }

  async function handleMarkOneRead(id: string) {
    await apiFetch('/notifications/mark-read/', {
      method: 'POST',
      body: JSON.stringify({ notification_id: id }),
    });
    setItems((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
    setUnreadCount((prev) => Math.max(0, prev - 1));
    setOpen(false);
  }

  async function handleToggleEmail() {
    if (!user || savingPref) return;
    const prevVal = emailEnabled;
    const nextVal = !prevVal;
    setEmailPref(nextVal);
    setSavingPref(true);
    try {
      const res = await apiFetch<{ user: User }>('/auth/preferences/', {
        method: 'PATCH',
        body: JSON.stringify({ email_notifications_enabled: nextVal }),
      });
      setEmailPref(res.user.email_notifications_enabled ?? nextVal);
    } catch {
      setEmailPref(prevVal);
    } finally {
      setSavingPref(false);
    }
  }

  const emailEnabled = emailPref ?? user?.email_notifications_enabled ?? true;

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) loadNotifications();
        }}
        aria-label="Notifications"
        className="relative inline-flex items-center justify-center rounded-lg border border-white/[0.08] bg-white/[0.04] p-2 text-[#D1D5DF] hover:bg-white/[0.08] hover:text-white transition-colors cursor-pointer"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-500 text-[#0A0B0E] text-[10px] font-bold flex items-center justify-center">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 rounded-xl border border-white/[0.1] bg-[#12141B] shadow-2xl z-50 overflow-hidden text-xs">
          <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between gap-2">
            <span className="font-semibold text-[#F4F5F7]">Notifications</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={savingPref}
                onClick={handleToggleEmail}
                title="Toggle email alerts"
                className={`inline-flex items-center gap-1 px-2 py-1 rounded border text-[11px] cursor-pointer ${
                  emailEnabled
                    ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                    : 'border-white/10 bg-white/5 text-[#8E95A5]'
                }`}
              >
                <Mail className="w-3 h-3" />
                Email: {emailEnabled ? 'On' : 'Off'}
              </button>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={handleMarkAllRead}
                  className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:underline cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" />
                  Mark all
                </button>
              )}
            </div>
          </div>

          <div className="max-h-80 overflow-y-auto divide-y divide-white/[0.06]">
            {items.length === 0 ? (
              <div className="p-6 text-center text-[#8E95A5]">No notifications yet.</div>
            ) : (
              items.map((n) => (
                <div
                  key={n.id}
                  className={`p-3.5 transition-colors ${
                    n.is_read ? 'bg-transparent text-[#9BA3B4]' : 'bg-amber-500/[0.07] text-[#F4F5F7]'
                  }`}
                >
                  <div className="font-medium leading-snug">{n.title}</div>
                  {n.body && <p className="mt-1 text-[11px] text-[#8E95A5] line-clamp-2">{n.body}</p>}
                  <div className="mt-2 flex items-center justify-between text-[10px] text-[#7D8596]">
                    <span>{new Date(n.created_at).toLocaleString()}</span>
                    {(n as NotificationItem & { invite_token?: string }).invite_token ? (
                      <Link
                        to={`/invite/${(n as NotificationItem & { invite_token?: string }).invite_token}`}
                        onClick={() => setOpen(false)}
                        className="text-amber-400 font-semibold hover:underline"
                      >
                        Accept Invite →
                      </Link>
                    ) : n.song_id ? (
                      <Link
                        to={`/songs/${n.song_id}`}
                        onClick={() => handleMarkOneRead(n.id)}
                        className="text-amber-400 font-semibold hover:underline"
                      >
                        Open Song →
                      </Link>
                    ) : null}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
