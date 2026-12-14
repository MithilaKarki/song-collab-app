import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUpRight,
  FolderPlus,
  Layers,
  Music2,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { WaveformBars } from '../components/WaveformBars';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import type { SongSummary } from '../types/songsync';

type OwnershipFilter = 'all' | 'owned' | 'collaborating';

function generateDeterministicPeaks(seed: string, active: boolean): number[] {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return Array.from({ length: 52 }, (_, idx) => {
    if (!active) return 0.14;
    const wave = Math.abs(Math.sin((idx + (hash % 17)) * 0.37) * Math.cos((idx + 3) * 0.19));
    return Number((0.2 + wave * 0.75).toFixed(2));
  });
}

export function DashboardPage() {
  const { config } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [owned, setOwned] = useState<SongSummary[]>([]);
  const [collaborating, setCollaborating] = useState<SongSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [filter, setFilter] = useState<OwnershipFilter>('all');
  const [query, setQuery] = useState('');

  const [showCreate, setShowCreate] = useState(false);
  const [title, setTitle] = useState('');
  const [tempo, setTempo] = useState(120);
  const [timeSignature, setTimeSignature] = useState('4/4');
  const [musicalKey, setMusicalKey] = useState('UNSPECIFIED');
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  async function handleDeleteSong(e: React.MouseEvent, song: SongSummary) {
    e.preventDefault();
    e.stopPropagation();
    if (!window.confirm(`Delete "${song.title}" permanently?`)) return;
    setDeletingId(song.id);
    try {
      await apiFetch(`/songs/${song.id}/`, { method: 'DELETE' });
      setOwned((prev) => prev.filter((item) => item.id !== song.id));
    } catch (err: unknown) {
      setError(err instanceof ApiError ? err.message : 'Failed to delete song.');
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    if (searchParams.get('new') === '1') {
      setShowCreate(true);
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
  }, [searchParams, setSearchParams]);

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

  const totalSongsCount = owned.length + collaborating.length;

  const matchesQuery = (song: SongSummary) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      song.title.toLowerCase().includes(q) ||
      song.musical_key.toLowerCase().includes(q) ||
      song.time_signature.toLowerCase().includes(q) ||
      String(song.tempo).includes(q)
    );
  };

  const visibleOwned = useMemo(
    () => (filter === 'collaborating' ? [] : owned.filter(matchesQuery)),
    [filter, owned, query]
  );

  const visibleCollab = useMemo(
    () => (filter === 'owned' ? [] : collaborating.filter(matchesQuery)),
    [filter, collaborating, query]
  );

  const jumpToSection = (targetFilter: OwnershipFilter, headingId: string) => {
    setFilter(targetFilter);
    setQuery('');
    window.requestAnimationFrame(() => {
      document.getElementById(headingId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  function renderSongCard(song: SongSummary, roleLabel: 'Owner' | 'Collaborator') {
    const hasParts = song.parts_count > 0;
    const previewPeaks = generateDeterministicPeaks(song.id + song.title, hasParts);

    return (
      <Link
        key={song.id}
        to={`/songs/${song.id}`}
        className="group flex flex-col justify-between rounded-xl border border-white/[0.08] bg-[#12141B] p-5 text-left transition-all duration-150 hover:border-white/[0.18] hover:bg-[#151822] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        <div>
          <div className="flex items-start justify-between gap-3">
            <h3 className="font-display text-lg font-semibold text-[#F4F5F7] group-hover:text-amber-300 transition-colors truncate">
              {song.title}
            </h3>
            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-medium text-[#8E95A5] pt-0.5">{roleLabel}</span>
              {roleLabel === 'Owner' && (
                <button
                  type="button"
                  title="Delete song"
                  aria-label={`Delete ${song.title}`}
                  disabled={deletingId === song.id}
                  onClick={(e) => handleDeleteSong(e, song)}
                  className="p-1 rounded-md text-[#6D7485] hover:text-red-400 hover:bg-red-500/10 transition-colors cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <p className="mt-1.5 font-mono text-xs text-[#8E95A5] tabular-nums">
            {song.tempo} BPM <span className="text-white/20">·</span> {song.time_signature}
            {song.musical_key !== 'UNSPECIFIED' && (
              <>
                {' '}
                <span className="text-white/20">·</span> {song.musical_key}
              </>
            )}
          </p>

          <div className="mt-5 rounded-lg bg-[#0B0C11] px-3 py-2.5 border border-white/[0.05]">
            <WaveformBars
              peaks={previewPeaks}
              height={28}
              barColor={hasParts ? 'rgba(245, 158, 11, 0.48)' : 'rgba(255, 255, 255, 0.1)'}
            />
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-white/[0.06] pt-3.5 text-xs text-[#8E95A5]">
          <div className="flex items-center gap-3 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <Layers className="h-3.5 w-3.5 text-[#6D7485]" aria-hidden="true" />
              {song.parts_count} {song.parts_count === 1 ? 'part' : 'parts'}
            </span>
            <span className="text-white/20">·</span>
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5 text-[#6D7485]" aria-hidden="true" />
              {song.members_count}
            </span>
          </div>

          <span className="inline-flex items-center gap-1 text-[#8E95A5] group-hover:text-[#F4F5F7] transition-colors">
            Open studio
            <ArrowRight
              className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
              aria-hidden="true"
            />
          </span>
        </div>
      </Link>
    );
  }

  return (
    <div className="mx-auto max-w-[1380px] px-6 py-9">
      <div className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight text-[#F4F5F7]">
            Your Studio
          </h1>
          <p className="mt-1.5 text-sm text-[#8E95A5] max-w-xl">
            Manage multi-track songs, review incoming collaborator takes, and bounce finished mixes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/audio-test"
            className="inline-flex items-center gap-2 rounded-lg border border-white/[0.1] bg-[#12141B] px-3.5 py-2 text-xs font-medium text-[#D1D5DF] transition-colors hover:border-white/[0.2] hover:text-white whitespace-nowrap shrink-0"
          >
            <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" aria-hidden="true" />
            <span>Run Audio Check</span>
          </Link>
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2 text-xs font-semibold text-[#0A0B0E] shadow-sm transition-all duration-150 hover:bg-amber-400 active:scale-[0.98] cursor-pointer"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Song</span>
          </button>
        </div>
      </div>

      <nav
        aria-label="Studio quick navigation"
        className="mt-8 grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.07] overflow-hidden rounded-xl border border-white/[0.08] bg-[#101218]"
      >
        <button
          type="button"
          onClick={() => jumpToSection('all', 'owned-heading')}
          className="group px-5 py-4 text-left transition-colors duration-150 hover:bg-[#161923] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[#8E95A5] group-hover:text-[#D1D5DF] transition-colors">
              Total Active Sessions
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#6D7485] opacity-60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-amber-400 group-hover:opacity-100" />
          </div>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#F4F5F7] tabular-nums">
            {totalSongsCount}
          </p>
        </button>

        <button
          type="button"
          onClick={() => jumpToSection('owned', 'owned-heading')}
          className="group px-5 py-4 text-left transition-colors duration-150 hover:bg-[#161923] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[#8E95A5] group-hover:text-[#D1D5DF] transition-colors">
              Songs You Own
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#6D7485] opacity-60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-amber-400 group-hover:opacity-100" />
          </div>
          <p className="mt-1 font-mono text-2xl font-semibold text-[#F4F5F7] tabular-nums">
            {owned.length}
          </p>
        </button>

        <button
          type="button"
          onClick={() => jumpToSection('collaborating', 'collab-heading')}
          className="group px-5 py-4 text-left transition-colors duration-150 hover:bg-[#161923] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-[#8E95A5] group-hover:text-[#D1D5DF] transition-colors">
              Collaborating On
            </span>
            <ArrowUpRight className="h-3.5 w-3.5 text-[#6D7485] opacity-60 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-amber-400 group-hover:opacity-100" />
          </div>
          <p className="mt-1 font-mono text-2xl font-semibold text-amber-400 tabular-nums">
            {collaborating.length}
          </p>
        </button>
      </nav>

      <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div
          role="tablist"
          aria-label="Filter songs by role"
          className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-[#101218] p-1 self-start"
        >
          {(
            [
              { id: 'all', label: `All Songs (${totalSongsCount})` },
              { id: 'owned', label: `Owned (${owned.length})` },
              { id: 'collaborating', label: `Collaborating (${collaborating.length})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(tab.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                  active ? 'bg-white/[0.1] text-[#F4F5F7]' : 'text-[#8E95A5] hover:text-[#D1D5DF]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-72">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6D7485]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by title, key, or BPM..."
            className="w-full rounded-lg border border-white/[0.08] bg-[#101218] py-2 pl-9 pr-3 text-xs text-[#F4F5F7] placeholder:text-[#6D7485] focus:border-amber-500/50 focus:outline-none"
          />
        </div>
      </div>

      {showCreate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="create-song-title"
        >
          <div className="w-full max-w-lg rounded-2xl border border-white/[0.12] bg-[#111319] p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-4 mb-5">
              <div>
                <h2 id="create-song-title" className="font-display text-lg font-semibold text-[#F4F5F7]">
                  Create a New Song
                </h2>
                <p className="text-xs text-[#8E95A5] mt-0.5">
                  Configure your session tempo, meter, and key signature.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCreate(false)}
                className="rounded-lg p-1.5 text-[#8E95A5] hover:bg-white/[0.08] hover:text-white cursor-pointer"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {formError && (
              <div className="mb-4 rounded-lg border border-red-500/30 bg-red-950/50 p-3 text-xs text-red-200">
                {formError}
              </div>
            )}

            <form onSubmit={handleCreateSong} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-[#D1D5DF] mb-1.5">
                  Song Title *
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g., Midnight Echoes"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full rounded-lg border px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-[#D1D5DF] mb-1.5">
                    Tempo ({config?.bpm_min ?? 20}–{config?.bpm_max ?? 300})
                  </label>
                  <input
                    type="number"
                    required
                    min={config?.bpm_min ?? 20}
                    max={config?.bpm_max ?? 300}
                    value={tempo}
                    onChange={(e) => setTempo(Number(e.target.value))}
                    className="w-full rounded-lg border px-3 py-2 text-sm font-mono"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D1D5DF] mb-1.5">
                    Time Signature
                  </label>
                  <select
                    value={timeSignature}
                    onChange={(e) => setTimeSignature(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-sm font-mono"
                  >
                    {(config?.time_signatures || [{ value: '4/4', label: '4/4' }]).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#D1D5DF] mb-1.5">
                    Musical Key
                  </label>
                  <select
                    value={musicalKey}
                    onChange={(e) => setMusicalKey(e.target.value)}
                    className="w-full rounded-lg border px-3 py-2 text-sm"
                  >
                    {(config?.musical_keys || [{ value: 'UNSPECIFIED', label: 'Unspecified' }]).map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="rounded-lg border border-white/[0.1] bg-transparent px-4 py-2 text-xs font-medium text-[#D1D5DF] hover:bg-white/[0.06] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="rounded-lg bg-amber-500 px-5 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-amber-400 cursor-pointer disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Create Session'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {error && (
        <div className="mt-6 rounded-lg border border-red-500/30 bg-red-950/50 p-4 text-xs text-red-200">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-44 rounded-xl border border-white/[0.06] bg-[#12141B] animate-pulse" />
          ))}
        </div>
      ) : (
        <div className="mt-8 space-y-10">
          {filter !== 'collaborating' && (
            <section aria-labelledby="owned-heading">
              <h2 id="owned-heading" className="font-display text-lg font-semibold text-[#F4F5F7] mb-4">
                Songs You Own ({visibleOwned.length})
              </h2>
              {visibleOwned.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#111319] p-10 text-center">
                  <Music2 className="w-8 h-8 mx-auto mb-2.5 text-[#6D7485]" />
                  <p className="text-sm font-medium text-[#F4F5F7]">
                    {query ? 'No owned songs match your search.' : "You haven't created any songs yet."}
                  </p>
                  <p className="text-xs mt-1 text-[#8E95A5]">
                    {query
                      ? 'Try clearing your search filter.'
                      : 'Click "New Song" above to configure your BPM, time signature, and instrument parts.'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {visibleOwned.map((song) => renderSongCard(song, 'Owner'))}
                </div>
              )}
            </section>
          )}

          {filter !== 'owned' && (
            <section aria-labelledby="collab-heading">
              <h2 id="collab-heading" className="font-display text-lg font-semibold text-[#F4F5F7] mb-4">
                Collaborating On ({visibleCollab.length})
              </h2>
              {visibleCollab.length === 0 ? (
                <div className="rounded-xl border border-dashed border-white/[0.1] bg-[#111319] p-10 text-center">
                  <Users className="w-8 h-8 mx-auto mb-2.5 text-[#6D7485]" />
                  <p className="text-sm font-medium text-[#F4F5F7]">
                    {query ? 'No shared songs match your search.' : 'No shared songs yet.'}
                  </p>
                  <p className="text-xs mt-1 text-[#8E95A5]">
                    When another producer invites your email address, their sessions appear here.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {visibleCollab.map((song) => renderSongCard(song, 'Collaborator'))}
                </div>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  );
}
