import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { FolderPlus, Layers, Music2, Users } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import type { SongSummary } from '../types/songsync';

export function DashboardPage() {
  const { config } = useAuth();
  const navigate = useNavigate();

  const [owned, setOwned] = useState<SongSummary[]>([]);
  const [collaborating, setCollaborating] = useState<SongSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Create Song form state
  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [tempo, setTempo] = useState(120);
  const [timeSignature, setTimeSignature] = useState('4/4');
  const [musicalKey, setMusicalKey] = useState('UNSPECIFIED');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    async function loadSongs() {
      try {
        const data = await apiFetch<{ owned: SongSummary[]; collaborating: SongSummary[] }>('/songs/');
        setOwned(data.owned);
        setCollaborating(data.collaborating);
      } catch (err) {
        setError(err instanceof ApiError ? err.message : 'Failed to load songs.');
      } finally {
        setLoading(false);
      }
    }
    loadSongs();
  }, []);

  async function handleCreateSong(e: React.FormEvent) {
    e.preventDefault();
    setFormError('');
    setCreating(true);
    try {
      const created = await apiFetch<{ id: string }>('/songs/', {
        method: 'POST',
        body: JSON.stringify({
          title,
          tempo,
          time_signature: timeSignature,
          musical_key: musicalKey,
        }),
      });
      navigate(`/songs/${created.id}`);
    } catch (err) {
      setFormError(err instanceof ApiError ? err.message : 'Could not create song.');
    } finally {
      setCreating(false);
    }
  }

    function renderSongCard(song: SongSummary, badge: string) {
    return (
      <Link
        key={song.id}
        to={`/songs/${song.id}`}
        className="block rounded-xl border p-5 transition hover:shadow-sm"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-start justify-between gap-2 mb-3">
          <h3 className="font-semibold text-base truncate">{song.title}</h3>
          <span
            className="text-xs font-medium px-2 py-0.5 rounded-full shrink-0"
            style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-secondary)' }}
          >
            {badge}
          </span>
        </div>

        <div className="flex flex-wrap gap-2 text-xs mb-4" style={{ color: 'var(--text-secondary)' }}>
          <span className="px-2 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
            {song.tempo} BPM
          </span>
          <span className="px-2 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
            {song.time_signature}
          </span>
          {song.musical_key !== 'UNSPECIFIED' && (
            <span className="px-2 py-0.5 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
              {song.musical_key}
            </span>
          )}
        </div>

        <div
          className="flex items-center justify-between text-xs pt-3 border-t"
          style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
        >
          <span className="flex items-center gap-1">
            <Layers className="w-3.5 h-3.5" />
            {song.parts_count} {song.parts_count === 1 ? 'part' : 'parts'}
          </span>
          <span className="flex items-center gap-1">
            <Users className="w-3.5 h-3.5" />
            {song.members_count} {song.members_count === 1 ? 'member' : 'members'}
          </span>
        </div>
      </Link>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-6 py-8">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold">Your Studio</h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            Manage your songs, parts, and invited collaborators.
          </p>
        </div>

        <button
          onClick={() => setShowCreate(!showCreate)}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold cursor-pointer hover:opacity-95"
          style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
        >
          <FolderPlus className="w-4 h-4" />
          New Song
        </button>
      </div>

      {showCreate && (
        <div
          className="mb-8 rounded-xl border p-6 shadow-sm"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="font-semibold text-lg mb-4">Create a New Song</h2>

          {formError && (
            <div className="mb-4 p-3 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
              {formError}
            </div>
          )}

          <form onSubmit={handleCreateSong} className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Song Title *</label>
              <input
                type="text"
                required
                placeholder="e.g., Midnight Echoes"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">
                Tempo ({config?.bpm_min ?? 20}–{config?.bpm_max ?? 300} BPM)
              </label>
              <input
                type="number"
                required
                min={config?.bpm_min ?? 20}
                max={config?.bpm_max ?? 300}
                value={tempo}
                onChange={(e) => setTempo(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border text-sm"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            </div>

            <div>
              <label className="block text-xs font-medium mb-1">Time Signature</label>
              <select
                value={timeSignature}
                onChange={(e) => setTimeSignature(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm bg-white"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {(config?.time_signatures || [{ value: '4/4', label: '4/4' }]).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Musical Key (Optional)</label>
              <select
                value={musicalKey}
                onChange={(e) => setMusicalKey(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm bg-white"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {(config?.musical_keys || [{ value: 'UNSPECIFIED', label: 'Unspecified' }]).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-2 flex items-end justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="px-4 py-2 rounded-lg border text-sm font-medium cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="px-5 py-2 rounded-lg text-sm font-semibold cursor-pointer disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
              >
                {creating ? 'Creating...' : 'Create Song'}
              </button>
            </div>
          </form>
        </div>
      )}

      {error && (
        <div className="mb-6 p-4 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
          Loading your songs...
        </p>
      ) : (
        <div className="space-y-10">
          <section>
            <h2 className="text-lg font-semibold mb-4">Songs You Own ({owned.length})</h2>
            {owned.length === 0 ? (
              <div
                className="rounded-xl border border-dashed p-8 text-center"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
              >
                <Music2 className="w-8 h-8 mx-auto mb-2 opacity-40" />
                <p className="text-sm font-medium">You haven't created any songs yet.</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                  Click "New Song" above to set your BPM, time signature, and instrument parts.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {owned.map((song) => renderSongCard(song, 'Owner'))}
              </div>
            )}
          </section>

          <section>
            <h2 className="text-lg font-semibold mb-4">
              Collaborating On ({collaborating.length})
            </h2>
            {collaborating.length === 0 ? (
              <div
                className="rounded-xl border border-dashed p-8 text-center"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-surface)' }}
              >
                <Users className="w-8 h-8 mx-auto mb-2 opacity-40" />
                <p className="text-sm font-medium">No shared songs yet.</p>
                <p className="text-xs mt-1" style={{ color: 'var(--text-secondary)' }}>
                  When another producer invites your email address, those songs will appear here.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {collaborating.map((song) =>
                  renderSongCard(song, `By ${song.owner.full_name || song.owner.email}`)
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
