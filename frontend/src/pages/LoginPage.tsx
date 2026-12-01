import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export function LoginPage() {
  const { user, login, googleLogin } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const nextPath = searchParams.get('next') || '/dashboard';

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID || '';

  useEffect(() => {
    if (user) {
      navigate(nextPath, { replace: true });
    }
  }, [user, navigate, nextPath]);

  useEffect(() => {
    const hash = window.location.hash.startsWith('#')
      ? window.location.hash.slice(1)
      : '';
    if (!hash) return;

    const params = new URLSearchParams(hash);
    const idToken = params.get('id_token');
    const oauthError = params.get('error');
    const returnedState = params.get('state');

    if (oauthError) {
      setError(`Google sign-in error: ${oauthError}`);
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      return;
    }

    if (idToken) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setSubmitting(true);
      setError('');
      googleLogin(idToken)
        .then(() => {
          const target = returnedState && returnedState.startsWith('/') ? returnedState : '/dashboard';
          navigate(target, { replace: true });
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : 'Google sign-in failed');
        })
        .finally(() => {
          setSubmitting(false);
        });
    }
  }, [googleLogin, navigate]);

  function handleGoogleRedirect() {
    if (!clientId) {
      setError('VITE_GOOGLE_CLIENT_ID is missing in frontend/.env');
      return;
    }
    const redirectUri = `${window.location.origin}/login`;
    const nonce = Math.random().toString(36).substring(2) + Date.now().toString(36);
    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'id_token');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('state', nextPath);
    authUrl.searchParams.set('prompt', 'select_account');

    window.location.href = authUrl.toString();
  }

  async function handleDevLogin(targetEmail: string, targetName: string) {
    setError('');
    setSubmitting(true);
    try {
      await login(targetEmail, targetName);
      navigate(nextPath, { replace: true });
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Sign-in failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div
        className="w-full max-w-md rounded-2xl border p-8 shadow-2xl space-y-6"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="text-center space-y-2">
          <img
            src="/logo.png"
            alt="SongSync"
            className="w-20 h-20 rounded-2xl mx-auto object-cover border"
            style={{ borderColor: 'var(--border-subtle)' }}
          />
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--accent-primary)' }}>
            SongSync
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Collaborative multi-track studio for musicians &amp; producers
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg text-sm bg-red-950/60 text-red-300 border border-red-800">
            {error}
          </div>
        )}

        <div className="space-y-2">
          <button
            type="button"
            disabled={submitting || !clientId}
            onClick={handleGoogleRedirect}
            className="w-full py-3 px-4 rounded-xl bg-white text-gray-900 font-semibold text-sm flex items-center justify-center gap-3 shadow hover:bg-gray-100 transition cursor-pointer disabled:opacity-50"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
              />
              <path
                fill="#34A853"
                d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.23 1.18-3.26 0-6.02-2.2-7-5.16H1.01v3.14C3.05 21.2 7.24 24 12 24Z"
              />
              <path
                fill="#FBBC05"
                d="M5 14.01c-.25-.74-.39-1.54-.39-2.36 0-.82.14-1.62.39-2.36V6.15H1.01C.37 7.43 0 8.87 0 10.39s.37 2.96 1.01 4.24l3.99-3.14Z"
              />
              <path
                fill="#EA4335"
                d="M12 4.75c1.79 0 3.41.62 4.68 1.82l3.5-3.5C18.07 1.19 15.3 0 12 0 7.24 0 3.05 2.8 1.01 6.85l3.99 3.14c.98-2.96 3.74-5.24 7-5.24Z"
              />
            </svg>
            {submitting ? 'Signing in with Google…' : 'Continue with Google'}
          </button>
          {!clientId && (
            <p className="text-xs text-center text-amber-400">
              Set VITE_GOOGLE_CLIENT_ID in frontend/.env to enable Google Sign-In.
            </p>
          )}
        </div>

        <details className="pt-4 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
          <summary className="text-xs cursor-pointer select-none" style={{ color: 'var(--text-secondary)' }}>
            Local Dev Quick-Login Presets
          </summary>
          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-3 gap-2">
              {[
                { label: 'Owner', email: 'owner@songsync.local', name: 'Alex (Owner)' },
                { label: 'Collab 1', email: 'bass@songsync.local', name: 'Sam (Bass)' },
                { label: 'Collab 2', email: 'drums@songsync.local', name: 'Jordan (Drums)' },
              ].map((preset) => (
                <button
                  key={preset.email}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleDevLogin(preset.email, preset.name)}
                  className="px-2.5 py-2 rounded-lg border text-xs font-medium hover:opacity-90 cursor-pointer"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (email.trim()) handleDevLogin(email.trim(), displayName.trim());
              }}
              className="space-y-2"
            >
              <input
                id="dev-email"
                name="email"
                type="email"
                required
                placeholder="Custom test email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-xs"
              />
              <input
                id="dev-display-name"
                name="display_name"
                type="text"
                placeholder="Display name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-xs"
              />
              <button
                type="submit"
                disabled={submitting}
                className="w-full py-2 rounded-lg text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
              >
                Dev Sign In
              </button>
            </form>
          </div>
        </details>
      </div>
    </div>
  );
}
