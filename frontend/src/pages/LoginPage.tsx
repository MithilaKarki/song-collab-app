import React, { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ApiError } from '../lib/api';

export function LoginPage() {
  const { devLogin } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const redirectTo = (location.state as { from?: string })?.from || '/dashboard';

  const [email, setEmail] = useState('owner@songsync.local');
  const [fullName, setFullName] = useState('Maya (Owner)');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await devLogin(email, fullName);
      navigate(redirectTo, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Login failed.');
    } finally {
      setSubmitting(false);
    }
  }

  function fillPreset(presetEmail: string, presetName: string) {
    setEmail(presetEmail);
    setFullName(presetName);
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <div
        className="w-full max-w-md rounded-xl border p-8 shadow-sm"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex flex-col items-center justify-center mb-3">
          <img
            src="/logo.png"
            alt="SongSync"
            className="w-24 h-24 rounded-2xl object-cover shadow-sm mb-2"
          />
        </div>

        <p className="text-center text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
          Collaborate on multi-track songs from anywhere.
        </p>

        {/* Google OAuth Button (Disabled until Sprint 5 Google Client ID is added) */}
        <button
          type="button"
          disabled
          title="Google OAuth will be activated when client credentials are configured"
          className="w-full py-2.5 px-4 rounded-lg border text-sm font-medium opacity-50 cursor-not-allowed mb-6"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          Continue with Google (Awaiting OAuth Keys)
        </button>

        <div className="relative mb-6">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t" style={{ borderColor: 'var(--border-subtle)' }} />
          </div>
          <div className="relative flex justify-center text-xs uppercase">
            <span
              className="px-2"
              style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--text-secondary)' }}
            >
              Local Dev Sign-In
            </span>
          </div>
        </div>

        {/* Quick-fill Test Accounts */}
        <div className="flex gap-2 mb-4">
          <button
            type="button"
            onClick={() => fillPreset('owner@songsync.local', 'Maya (Owner)')}
            className="flex-1 text-xs py-1.5 px-2 rounded border cursor-pointer hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
          >
            Owner Preset
          </button>
          <button
            type="button"
            onClick={() => fillPreset('alex@songsync.local', 'Alex (Guitar)')}
            className="flex-1 text-xs py-1.5 px-2 rounded border cursor-pointer hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
          >
            Collaborator 1
          </button>
          <button
            type="button"
            onClick={() => fillPreset('sam@songsync.local', 'Sam (Drums)')}
            className="flex-1 text-xs py-1.5 px-2 rounded border cursor-pointer hover:opacity-80"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
          >
            Collaborator 2
          </button>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1">Email Address</label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border text-sm"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">Display Name</label>
            <input
              type="text"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border text-sm"
              style={{ borderColor: 'var(--border-subtle)' }}
            />
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 px-4 rounded-lg text-sm font-semibold cursor-pointer hover:opacity-95 disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
          >
            {submitting ? 'Signing in...' : 'Sign In to Workspace'}
          </button>
        </form>
      </div>
    </div>
  );
}
