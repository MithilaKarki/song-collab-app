import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  Copy,
  Edit3,
  Plus,
  Send,
  Trash2,
  UserPlus,
  XCircle,
} from 'lucide-react';
import { StudioTimeline } from '../components/StudioTimeline';
import { useAuth } from '../context/AuthContext';
import { ApiError, apiFetch } from '../lib/api';
import type { Part, SongDetail } from '../types/songsync';

export function SongDetailPage() {
  const { songId } = useParams<{ songId: string }>();
  const { config } = useAuth();

  const [song, setSong] = useState<SongDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');

  const [editingSong, setEditingSong] = useState(false);
  const [title, setTitle] = useState('');
  const [tempo, setTempo] = useState(120);
  const [timeSignature, setTimeSignature] = useState('4/4');
  const [musicalKey, setMusicalKey] = useState('UNSPECIFIED');

  const [newPartName, setNewPartName] = useState('');
  const [newPartAssignee, setNewPartAssignee] = useState('');

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<'COLLABORATOR' | 'LISTENER'>('COLLABORATOR');
  const [inviteSuccess, setInviteSuccess] = useState('');
  const [copiedInviteId, setCopiedInviteId] = useState<string | null>(null);

  const loadSong = useCallback(async () => {
    try {
      const data: SongDetail = await apiFetch(`/songs/${songId}/`);
      setSong(data);
      setTitle(data.title);
      setTempo(data.tempo);
      setTimeSignature(data.time_signature);
      setMusicalKey(data.musical_key);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Song not found.');
    } finally {
      setLoading(false);
    }
  }, [songId]);

  useEffect(() => {
    loadSong();
  }, [loadSong]);

  const isOwner = song?.current_user_role === 'OWNER';
  const maxParts = config?.max_parts_per_song ?? 10;

  async function handleSaveSong(e: React.FormEvent) {
    e.preventDefault();
    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/`, {
        method: 'PATCH',
        body: JSON.stringify({
          title,
          tempo,
          time_signature: timeSignature,
          musical_key: musicalKey,
        }),
      });
      setEditingSong(false);
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to update song.');
    }
  }

  async function handleAddPart(e: React.FormEvent) {
    e.preventDefault();
    if (!newPartName.trim()) return;
    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/parts/`, {
        method: 'POST',
        body: JSON.stringify({
          name: newPartName.trim(),
          assigned_to_id: newPartAssignee || null,
        }),
      });
      setNewPartName('');
      setNewPartAssignee('');
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not add part.');
    }
  }

  async function handleAssignPart(partId: string, userId: string) {
    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/parts/${partId}/`, {
        method: 'PATCH',
        body: JSON.stringify({ assigned_to_id: userId || null }),
      });
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not assign part.');
    }
  }
  async function handleMovePart(index: number, direction: -1 | 1) {
    if (!song) return;
    const target = index + direction;
    if (target < 0 || target >= song.parts.length) return;

    const reordered: Part[] = [...song.parts];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(target, 0, moved);

    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/parts/reorder/`, {
        method: 'POST',
        body: JSON.stringify({ part_ids: reordered.map((p) => p.id) }),
      });
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not reorder parts.');
    }
  }

  async function handleDeletePart(partId: string) {
    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/parts/${partId}/`, { method: 'DELETE' });
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not remove part.');
    }
  }

  async function handleSendInvite(e: React.FormEvent) {
    e.preventDefault();
    setActionError('');
    setInviteSuccess('');
    try {
      await apiFetch(`/songs/${songId}/invitations/`, {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      setInviteSuccess(`Invitation sent to ${inviteEmail}!`);
      setInviteEmail('');
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not send invitation.');
    }
  }

  async function handleCopyInviteLink(inviteId: string, token: string) {
    const inviteUrl = `${window.location.origin}/invite/${token}`;
    await navigator.clipboard.writeText(inviteUrl);
    setCopiedInviteId(inviteId);
    window.setTimeout(() => {
      setCopiedInviteId((prev) => (prev === inviteId ? null : prev));
    }, 2000);
  }


  async function handleRevokeInvite(inviteId: string) {
    setActionError('');
    try {
      await apiFetch(`/songs/${songId}/invitations/${inviteId}/revoke/`, {
        method: 'POST',
      });
      await loadSong();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not revoke invitation.');
    }
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-8 text-sm" style={{ color: 'var(--text-secondary)' }}>
        Loading song workspace...
      </div>
    );
  }

  if (error || !song) {
    return (
      <div className="max-w-5xl mx-auto px-6 py-8">
        <div className="p-6 rounded-xl border bg-red-50 text-red-700 border-red-200">
          <p className="font-semibold">{error || 'Song not found.'}</p>
          <Link to="/dashboard" className="inline-block mt-3 text-sm underline">
            Back to Dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-sm font-medium hover:opacity-80"
        style={{ color: 'var(--text-secondary)' }}
      >
        <ArrowLeft className="w-4 h-4" />
        Back to Studio
      </Link>

      {actionError && (
        <div className="p-3 rounded-lg text-sm bg-red-50 text-red-700 border border-red-200">
          {actionError}
        </div>
      )}

      {/* Song Header Card */}
      <div
        className="rounded-xl border p-6 shadow-sm"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        {!editingSong ? (
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-3">
                <h1 className="text-2xl font-bold">{song.title}</h1>
                <span
                  className="text-xs font-semibold px-2.5 py-0.5 rounded-full"
                  style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--accent-primary)' }}
                >
                  {song.current_user_role}
                </span>
              </div>
              <div className="flex flex-wrap gap-3 text-sm mt-3" style={{ color: 'var(--text-secondary)' }}>
                <span className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                  Tempo: <strong>{song.tempo} BPM</strong>
                </span>
                <span className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                  Time: <strong>{song.time_signature}</strong>
                </span>
                <span className="px-2.5 py-1 rounded border" style={{ borderColor: 'var(--border-subtle)' }}>
                  Key: <strong>{song.musical_key}</strong>
                </span>
              </div>
            </div>

            {isOwner && (
              <button
                onClick={() => setEditingSong(true)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer hover:opacity-80"
                style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
              >
                <Edit3 className="w-3.5 h-3.5" />
                Edit Song
              </button>
            )}
          </div>
        ) : (
          <form onSubmit={handleSaveSong} className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Title</label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Tempo (BPM)</label>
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
                {config?.time_signatures.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium mb-1">Musical Key</label>
              <select
                value={musicalKey}
                onChange={(e) => setMusicalKey(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border text-sm bg-white"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {config?.musical_keys.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="md:col-span-2 flex items-end justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingSong(false)}
                className="px-4 py-2 rounded-lg border text-xs font-medium cursor-pointer"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
              >
                Save Changes
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Multi-Track DAW Timeline & Take Collaboration Workspace */}
      <StudioTimeline song={song} />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div
          className="lg:col-span-2 rounded-xl border p-6 shadow-sm space-y-5"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <h2 className="text-lg font-semibold">
            Instrument & Vocal Parts ({song.parts.length}/{maxParts})
          </h2>

          {isOwner && song.parts.length < maxParts && (
            <form onSubmit={handleAddPart} className="flex flex-wrap gap-2">
              <input
                type="text"
                required
                placeholder="Part name (e.g., Lead Guitar, Drums)"
                value={newPartName}
                onChange={(e) => setNewPartName(e.target.value)}
                className="flex-1 min-w-[180px] px-3 py-2 rounded-lg border text-sm"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <select
                value={newPartAssignee}
                onChange={(e) => setNewPartAssignee(e.target.value)}
                className="px-3 py-2 rounded-lg border text-sm bg-white"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <option value="">Unassigned</option>
                {song.members.map((m) => (
                  <option key={m.user.id} value={m.user.id}>
                    {m.user.full_name || m.user.email}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-semibold cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
              >
                <Plus className="w-4 h-4" />
                Add Part
              </button>
            </form>
          )}
          {song.parts.length === 0 ? (
            <p className="text-sm py-6 text-center" style={{ color: 'var(--text-secondary)' }}>
              No parts defined yet. {isOwner ? 'Add up to 10 parts above.' : ''}
            </p>
          ) : (
            <div className="space-y-2.5">
              {song.parts.map((part, idx) => (
                <div
                  key={part.id}
                  className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border"
                  style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
                >
                  <div className="flex items-center gap-3">
                    <span className="text-xs font-mono opacity-60">#{idx + 1}</span>
                    <span className="font-medium text-sm">{part.name}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    {isOwner ? (
                      <>
                        <select
                          value={part.assigned_to?.id || ''}
                          onChange={(e) => handleAssignPart(part.id, e.target.value)}
                          className="px-2.5 py-1 rounded border text-xs bg-white"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          <option value="">Unassigned</option>
                          {song.members.map((m) => (
                            <option key={m.user.id} value={m.user.id}>
                              {m.user.full_name || m.user.email}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => handleMovePart(idx, -1)}
                          title="Move up"
                          className="p-1.5 rounded border disabled:opacity-30 cursor-pointer hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === song.parts.length - 1}
                          onClick={() => handleMovePart(idx, 1)}
                          title="Move down"
                          className="p-1.5 rounded border disabled:opacity-30 cursor-pointer hover:opacity-80"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePart(part.id)}
                          title="Remove part"
                          className="p-1.5 rounded border text-red-400 cursor-pointer hover:bg-red-950/40"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    ) : (
                      <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                        {part.assigned_to
                          ? `Assigned: ${part.assigned_to.full_name || part.assigned_to.email}`
                          : 'Unassigned'}
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-6">
          <div
            className="rounded-xl border p-5 shadow-sm space-y-4"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <h2 className="text-base font-semibold">Members ({song.members.length})</h2>
            <div className="space-y-2.5">
              {song.members.map((m) => (
                <div key={m.id} className="flex items-center justify-between text-sm">
                  <div className="truncate pr-2">
                    <div className="font-medium truncate">{m.user.full_name || m.user.email}</div>
                    <div className="text-xs truncate" style={{ color: 'var(--text-secondary)' }}>
                      {m.user.email}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="text-xs font-medium px-2 py-0.5 rounded"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    >
                      {m.role}
                    </span>
                    {isOwner && m.role !== 'OWNER' && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Remove ${m.user.full_name || m.user.email} from this song?`)) return;
                          try {
                            await apiFetch(`/songs/${song.id}/members/${m.id}/`, { method: 'DELETE' });
                            await loadSong();
                          } catch (err) {
                            setActionError(err instanceof ApiError ? err.message : 'Could not remove member.');
                          }
                        }}
                        className="text-xs font-medium px-2 py-0.5 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {isOwner && (
            <div
              className="rounded-xl border p-5 shadow-sm space-y-4"
              style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
            >
              <h2 className="text-base font-semibold flex items-center gap-1.5">
                <UserPlus className="w-4 h-4" />
                Invite Collaborator
              </h2>

              {inviteSuccess && (
                <div className="p-2.5 rounded text-xs bg-green-50 text-green-800 border border-green-200">
                  {inviteSuccess}
                </div>
              )}

              <form onSubmit={handleSendInvite} className="space-y-3">
                <input
                  type="email"
                  required
                  placeholder="collaborator@example.com"
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border text-sm"
                  style={{ borderColor: 'var(--border-subtle)' }}
                />
                <div className="flex gap-2">
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as 'COLLABORATOR' | 'LISTENER')}
                    className="flex-1 px-3 py-2 rounded-lg border text-xs bg-white"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <option value="COLLABORATOR">Collaborator</option>
                    <option value="LISTENER">Listener</option>
                  </select>
                  <button
                    type="submit"
                    className="flex items-center gap-1 px-3.5 py-2 rounded-lg text-xs font-semibold cursor-pointer"
                    style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
                  >
                    <Send className="w-3.5 h-3.5" />
                    Invite
                  </button>
                </div>
              </form>

              {song.invitations.length > 0 && (
                <div className="pt-3 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                  <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                    Pending Invitations
                  </div>
                 {song.invitations.map((inv) => (
                    <div
                      key={inv.id}
                      className="flex items-center justify-between gap-2 text-xs p-2 rounded border"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <div className="truncate pr-2">
                        <div className="font-medium truncate">{inv.email}</div>
                        <div style={{ color: 'var(--text-secondary)' }}>{inv.role}</div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleCopyInviteLink(inv.id, inv.token)}
                          title="Copy invite link"
                          className="flex items-center gap-1 px-2 py-1 rounded border hover:opacity-80 cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {copiedInviteId === inv.id ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-400" />
                              <span className="text-emerald-400 font-medium">Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy Link</span>
                            </>
                          )}
                        </button>


                        <button
                          type="button"
                          onClick={() => handleRevokeInvite(inv.id)}
                          title="Revoke invite"
                          className="text-red-600 hover:opacity-80 cursor-pointer p-1"
                        >
                          <XCircle className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
