import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Mail } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';

interface InviteDetails {
  id: string;
  song_id: string;
  song_title: string;
  invited_by: { email: string; full_name: string };
  invited_email: string;
  current_user_email: string;
  email_matches: boolean;
  role: string;
  status: string;
  is_expired: boolean;
  expires_at: string;
}

export function InviteAcceptPage() {
  const { token } = useParams<{ token: string }>();
  const { logout } = useAuth();
  const navigate = useNavigate();

  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [accepting, setAccepting] = useState(false);

  useEffect(() => {
    async function loadInvite() {
      try {
        const data = await apiFetch<InviteDetails>(`/invitations/${token}/`);
        setInvite(data);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Invitation not found.');
      } finally {
        setLoading(false);
      }
    }
    loadInvite();
  }, [token]);

  async function handleAccept() {
    setAccepting(true);
    setError('');
    try {
      const res = await apiFetch<{ song_id: string }>(`/invitations/${token}/`, {
        method: 'POST',
      });
      navigate(`/songs/${res.song_id}`, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not accept invitation.');
      setAccepting(false);
    }
  }

  async function handleSwitchAccount() {
    await logout();
    navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`);
  }

  return (
    <div className="max-w-lg mx-auto px-6 py-12">
      <div
        className="rounded-xl border p-8 shadow-sm"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        {loading ? (
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Checking invitation link...
          </p>
        ) : error && !invite ? (
          <div className="text-center space-y-3">
            <AlertTriangle className="w-10 h-10 mx-auto text-red-600" />
            <h1 className="text-lg font-bold">Invalid Invitation</h1>
            <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
              {error}
            </p>
          </div>
        ) : invite ? (
          <div className="space-y-5">
            <div className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--accent-primary)' }}>
              <Mail className="w-4 h-4" />
              SongSync Collaboration Invite
            </div>

            <div>
              <h1 className="text-2xl font-bold">{invite.song_title}</h1>
              <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
                Invited by <strong>{invite.invited_by.full_name || invite.invited_by.email}</strong> as{' '}
                <span className="font-semibold">{invite.role}</span>
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
                {error}
              </div>
            )}

            {invite.status !== 'PENDING' ? (
              <div className="p-4 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-sm">
                This invitation has already been <strong>{invite.status.toLowerCase()}</strong>.
              </div>
            ) : invite.is_expired ? (
              <div className="p-4 rounded-lg bg-red-50 text-red-700 border border-red-200 text-sm">
                This invitation link has expired. Ask the song owner to send a fresh invite.
              </div>
            ) : !invite.email_matches ? (
              <div className="p-4 rounded-lg bg-amber-50 text-amber-900 border border-amber-200 space-y-3 text-sm">
                <p>
                  This invite was sent to <strong>{invite.invited_email}</strong>, but you are currently
                  signed in as <strong>{invite.current_user_email}</strong>.
                </p>
                <button
                  onClick={handleSwitchAccount}
                  className="px-4 py-2 rounded-lg text-xs font-semibold bg-amber-800 text-white cursor-pointer"
                >
                  Sign Out & Switch to {invite.invited_email}
                </button>
              </div>
            ) : (
              <button
                onClick={handleAccept}
                disabled={accepting}
                className="w-full py-2.5 px-4 rounded-lg text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
              >
                <CheckCircle2 className="w-4 h-4" />
                {accepting ? 'Joining Song...' : 'Accept Invitation & Open Song'}
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}