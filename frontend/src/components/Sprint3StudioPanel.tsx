import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, CornerDownRight, Download, Loader2, MessageSquare, Music, RefreshCw, Send } from 'lucide-react';
import { ApiError, apiFetch } from '../lib/api';
import { formatTimecode } from '../lib/audioEngine';
import type { GuideMixRender, SongDetail, Take, TakeComment } from '../types/songsync';

interface Props { song: SongDetail; takes: Take[]; playheadSec: number; onSeekSec: (sec: number) => void; }

export function Sprint3StudioPanel({ song, takes, playheadSec, onSeekSec }: Props) {
  const [selectedTakeId, setSelectedTakeId] = useState('');
  const [comments, setComments] = useState<TakeComment[]>([]);
  const [loadingComments, setLoadingComments] = useState(false);
  const [commentBody, setCommentBody] = useState('');
  const [usePlayheadTs, setUsePlayheadTs] = useState(true);
  const [replyTargetId, setReplyTargetId] = useState<string | null>(null);
  const [replyBody, setReplyBody] = useState('');
  const [commentError, setCommentError] = useState('');
  const [guideMix, setGuideMix] = useState<GuideMixRender | null>(null);
  const [renderingMix, setRenderingMix] = useState(false);
  const [mixError, setMixError] = useState('');
  useEffect(() => {
    if (!takes.length) { setSelectedTakeId(''); return; }
    if (!takes.some((t) => t.id === selectedTakeId)) {
      const pref = takes.find((t) => t.status === 'PROPOSED' || t.status === 'UNDER_REVIEW') || takes[0];
      setSelectedTakeId(pref.id);
    }
  }, [takes, selectedTakeId]);

  const loadComments = useCallback(async () => {
    if (!selectedTakeId) { setComments([]); return; }
    setLoadingComments(true);
    try {
      const d = await apiFetch<{ comments: TakeComment[] }>(`/songs/${song.id}/takes/${selectedTakeId}/comments/`);
      setComments(d.comments);
    } finally { setLoadingComments(false); }
  }, [song.id, selectedTakeId]);

  const loadGuideMix = useCallback(async () => {
    try {
      const d = await apiFetch<{ guide_mix: GuideMixRender | null }>(`/songs/${song.id}/guide-mix/`);
      setGuideMix(d.guide_mix);
    } catch { /* ignore */ }
  }, [song.id]);

  useEffect(() => { loadComments(); }, [loadComments]);
  useEffect(() => { loadGuideMix(); }, [loadGuideMix]);
  useEffect(() => {
    if (guideMix?.status !== 'PROCESSING') return;
    const id = window.setInterval(loadGuideMix, 3000);
    return () => window.clearInterval(id);
  }, [guideMix?.status, loadGuideMix]);
  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTakeId || !commentBody.trim()) return;
    setCommentError('');
    try {
      const timestamp_ms = usePlayheadTs ? Math.max(0, Math.round(playheadSec * 1000)) : 0;
      await apiFetch(`/songs/${song.id}/takes/${selectedTakeId}/comments/`, { method: 'POST', body: JSON.stringify({ timestamp_ms, body: commentBody.trim() }) });
      setCommentBody('');
      await loadComments();
    } catch (err) { setCommentError(err instanceof ApiError ? err.message : 'Failed to post comment.'); }
  }

  async function handleAddReply(commentId: string) {
    if (!selectedTakeId || !replyBody.trim()) return;
    try {
      await apiFetch(`/songs/${song.id}/takes/${selectedTakeId}/comments/${commentId}/replies/`, { method: 'POST', body: JSON.stringify({ body: replyBody.trim() }) });
      setReplyBody(''); setReplyTargetId(null);
      await loadComments();
    } catch (err) { setCommentError(err instanceof ApiError ? err.message : 'Failed to post reply.'); }
  }

  async function handleToggleResolve(commentId: string) {
    if (!selectedTakeId) return;
    await apiFetch(`/songs/${song.id}/takes/${selectedTakeId}/comments/${commentId}/resolve/`, { method: 'POST' });
    await loadComments();
  }

  async function handleRenderGuideMix() {
    setMixError(''); setRenderingMix(true);
    try {
      const d = await apiFetch<{ guide_mix: GuideMixRender }>(`/songs/${song.id}/guide-mix/`, { method: 'POST' });
      setGuideMix(d.guide_mix);
    } catch (err) { setMixError(err instanceof ApiError ? err.message : 'Could not render guide mix.'); }
    finally { setRenderingMix(false); }
  }
  return (
    <div className="mx-5 mt-5 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
      <div className="p-4 rounded-xl border space-y-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-sm"><MessageSquare className="w-4 h-4 text-amber-400" /><span>Timestamped Take Feedback</span></div>
          <select value={selectedTakeId} onChange={(e) => setSelectedTakeId(e.target.value)} className="px-2.5 py-1.5 rounded border text-xs max-w-[240px]" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
            {takes.length === 0 && <option value="">No takes yet</option>}
            {takes.map((t) => <option key={t.id} value={t.id}>{t.part_name} • {t.author.full_name || t.author.email} ({t.status})</option>)}
          </select>
        </div>
        {commentError && <div className="text-red-400">{commentError}</div>}
        {selectedTakeId && (
          <form onSubmit={handleAddComment} className="space-y-2">
            <div className="flex gap-2">
              <input type="text" placeholder="Add feedback note..." value={commentBody} onChange={(e) => setCommentBody(e.target.value)} className="flex-1 px-3 py-1.5 rounded border text-xs" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
              <button type="submit" className="inline-flex items-center gap-1 px-3 py-1.5 rounded font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}><Send className="w-3 h-3" />Post</button>
            </div>
            <label className="inline-flex items-center gap-1.5 text-[11px] cursor-pointer" style={{ color: 'var(--text-secondary)' }}><input type="checkbox" checked={usePlayheadTs} onChange={(e) => setUsePlayheadTs(e.target.checked)} />Pin to playhead ({formatTimecode(playheadSec)})</label>
          </form>
        )}
        <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
          {loadingComments ? <div className="py-4 text-center" style={{ color: 'var(--text-secondary)' }}>Loading comments...</div> : comments.length === 0 ? <div className="py-4 text-center" style={{ color: 'var(--text-secondary)' }}>No feedback comments on this take yet.</div> : comments.map((c) => (
            <div key={c.id} className={`p-2.5 rounded-lg border space-y-1.5 ${c.is_resolved ? 'opacity-60' : ''}`} style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => onSeekSec(c.timestamp_ms / 1000)} className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-[11px] cursor-pointer">@{formatTimecode(c.timestamp_ms / 1000)}</button>
                  <span className="font-semibold">{c.author.full_name || c.author.email}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => { setReplyTargetId(replyTargetId === c.id ? null : c.id); setReplyBody(''); }} className="text-[11px] hover:underline cursor-pointer" style={{ color: 'var(--text-secondary)' }}>Reply</button>
                  <button type="button" onClick={() => handleToggleResolve(c.id)} className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:underline cursor-pointer"><CheckCircle2 className="w-3 h-3" />{c.is_resolved ? 'Reopen' : 'Resolve'}</button>
                </div>
              </div>
              <p className="leading-relaxed">{c.body}</p>
              {c.replies.map((r) => <div key={r.id} className="pl-3 border-l border-white/15 flex items-start gap-1.5 text-[11px]"><CornerDownRight className="w-3 h-3 mt-0.5 shrink-0 text-amber-400/70" /><div><span className="font-semibold">{r.author.full_name || r.author.email}: </span><span style={{ color: 'var(--text-secondary)' }}>{r.body}</span></div></div>)}
              {replyTargetId === c.id && <div className="pt-1 flex gap-1.5"><input type="text" placeholder="Write a reply..." value={replyBody} onChange={(e) => setReplyBody(e.target.value)} className="flex-1 px-2.5 py-1 rounded border text-[11px]" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} /><button type="button" onClick={() => handleAddReply(c.id)} className="px-2.5 py-1 rounded text-[11px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}>Reply</button></div>}
            </div>
          ))}
        </div>
      </div>
      <div className="p-4 rounded-xl border flex flex-col justify-between gap-3" style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}>
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-sm"><Music className="w-4 h-4 text-amber-400" /><span>Stereo Guide Mix (MP3)</span></div>
            <button type="button" disabled={renderingMix || guideMix?.status === 'PROCESSING' || takes.length === 0} onClick={handleRenderGuideMix} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50" style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}>{renderingMix || guideMix?.status === 'PROCESSING' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}{guideMix?.status === 'PROCESSING' ? 'Rendering...' : 'Render Guide Mix'}</button>
          </div>
          <p style={{ color: 'var(--text-secondary)' }}>Renders a loudness-normalized stereo MP3 bounce of all accepted stems aligned to bar and millisecond offsets.</p>
          {mixError && <div className="text-red-400">{mixError}</div>}
        </div>
        {guideMix ? (
          <div className="p-3 rounded-lg border space-y-2.5" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}>
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold">Mix Snapshot v{guideMix.version_number} <span className="font-normal" style={{ color: 'var(--text-secondary)' }}>• {guideMix.status}{guideMix.status === 'READY' && ` (${guideMix.duration_seconds.toFixed(1)}s)`}</span></div>
              {guideMix.status === 'READY' && guideMix.audio_url && <a href={guideMix.audio_url} download={`${song.title.replace(/\s+/g, '_')}_v${guideMix.version_number}_guide_mix.mp3`} className="inline-flex items-center gap-1 px-2.5 py-1 rounded border text-[11px] font-medium hover:bg-white/10" style={{ borderColor: 'var(--border-subtle)' }}><Download className="w-3 h-3" />Download MP3</a>}
            </div>
            {guideMix.status === 'FAILED' && <div className="text-red-400">{guideMix.failure_reason || 'Guide mix render failed.'}</div>}
            {guideMix.status === 'READY' && guideMix.audio_url && <audio controls src={guideMix.audio_url} className="w-full h-9" />}
          </div>
        ) : <div className="p-4 rounded-lg border text-center" style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>No guide mix rendered yet. Click <strong>Render Guide Mix</strong> to generate a stereo MP3 bounce.</div>}
      </div>
    </div>
  );
}
