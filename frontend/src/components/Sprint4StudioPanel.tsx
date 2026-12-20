import { useEffect, useState } from 'react';
import { Bookmark, Check, Copy, Disc3, Flag, Globe, Lock, Plus, Sliders, Trash2, UserCheck, X } from 'lucide-react';
import { sprint4Api } from '../lib/api';
import type { PartJoinRequestItem, SectionMarker, SongRelease } from '../types/songsync';

interface Props {
  songId: string;
  songTitle: string;
  isOwner: boolean;
  parts: { id: string; name: string; brief?: string; is_open?: boolean }[];
  guideMixes: { id: string; version_number: number; status: string; audio_url?: string | null }[];
  currentMix?: Record<string, { volume: number; muted: boolean }>;
  onRefresh: () => void;
}

export function Sprint4StudioPanel({ songId, songTitle, isOwner, parts, guideMixes, currentMix, onRefresh }: Props) {
  const [sections, setSections] = useState<SectionMarker[]>([]);
  const [sectionLabel, setSectionLabel] = useState('Verse');
  const [startBar, setStartBar] = useState(1);
  const [endBar, setEndBar] = useState(8);
  const [joinRequests, setJoinRequests] = useState<PartJoinRequestItem[]>([]);
  const [releases, setReleases] = useState<SongRelease[]>([]);
  const [selectedMixId, setSelectedMixId] = useState('');
  const [releaseTitle, setReleaseTitle] = useState(songTitle);
  const [allowDownload, setAllowDownload] = useState(false);
  const [briefDrafts, setBriefDrafts] = useState<Record<string, string>>({});
  const [statusMsg, setStatusMsg] = useState('');
  const [copiedSlug, setCopiedSlug] = useState('');

  const readyMixes = (guideMixes || []).filter((m) => m.status === 'READY');

  async function loadSprint4Data() {
    try {
      const [secRes, relRes] = await Promise.all([
        sprint4Api.listSections(songId),
        sprint4Api.listReleases(songId),
      ]);
      setSections(secRes.sections || []);
      setReleases(relRes.releases || []);
      if (isOwner) {
        const reqRes = await sprint4Api.listJoinRequests(songId);
        setJoinRequests(reqRes.requests || []);
      }
    } catch {}
  }

  useEffect(() => { loadSprint4Data(); }, [songId, isOwner]);

  useEffect(() => {
    const map: Record<string, string> = {};
    parts.forEach((p) => { map[p.id] = p.brief || ''; });
    setBriefDrafts(map);
  }, [parts]);

  useEffect(() => {
    if (!selectedMixId && readyMixes.length > 0) setSelectedMixId(readyMixes[0].id);
  }, [readyMixes, selectedMixId]);

  async function handleSaveMixVersion() {
    setStatusMsg('');
    const payload = currentMix || Object.fromEntries(parts.map((p) => [p.id, { volume: 1, muted: false }]));
    try {
      const res = await sprint4Api.saveMixVersion(songId, payload);
      setStatusMsg(`Saved mix snapshot as Version ${res.version.version_number}!`);
      onRefresh();
    } catch (err: any) { setStatusMsg(err.message || 'Could not save mix version.'); }
  }

  async function handleAddSection(e: React.FormEvent) {
    e.preventDefault();
    try {
      await sprint4Api.createSection(songId, { label: sectionLabel, start_bar: startBar, end_bar: endBar });
      await loadSprint4Data();
    } catch (err: any) { setStatusMsg(err.message || 'Could not add section marker.'); }
  }

  async function handleSavePartBriefAndOpen(partId: string, isOpen: boolean) {
    try {
      await sprint4Api.updatePart(songId, partId, { brief: briefDrafts[partId] ?? '', is_open: isOpen });
      setStatusMsg('Part brief & open-board status updated.');
      onRefresh();
    } catch (err: any) { setStatusMsg(err.message || 'Failed to update part.'); }
  }

  async function handleDecideRequest(reqId: string, decision: 'APPROVED' | 'DECLINED') {
    try {
      await sprint4Api.decideJoinRequest(songId, reqId, decision);
      setStatusMsg(`Request ${decision.toLowerCase()}.`);
      await loadSprint4Data();
      onRefresh();
    } catch (err: any) { setStatusMsg(err.message || 'Failed to process request.'); }
  }

  async function handlePublishRelease(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMixId) { setStatusMsg('Render a mixdown first.'); return; }
    try {
      const credits = parts.map((p) => ({ name: 'Contributor', part: p.name }));
      await sprint4Api.publishRelease(songId, { mixdown_id: selectedMixId, title: releaseTitle || songTitle, credits, allow_download: allowDownload });
      setStatusMsg('Release published!');
      await loadSprint4Data();
    } catch (err: any) { setStatusMsg(err.message || 'Failed to publish release.'); }
  }

  return (
    <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-6 space-y-6 text-zinc-100">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 pb-4">
        <div>
          <h2 className="text-base font-semibold flex items-center gap-2">
            <Sliders className="w-4 h-4 text-amber-400" />
            <span>Sprint 4: Sections, Open Parts & Releases</span>
          </h2>
          <p className="text-xs text-zinc-400">
            {isOwner ? 'Save mix versions, mark sections, list open parts, and publish releases.' : 'Your mix adjustments stay private to you.'}
          </p>
        </div>
        {isOwner && (
          <button type="button" onClick={handleSaveMixVersion} className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 cursor-pointer">
            <Bookmark className="w-3.5 h-3.5" />
            <span>Save Mix as New Version</span>
          </button>
        )}
      </div>

      {statusMsg && <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3.5 py-2 text-xs text-amber-200">{statusMsg}</div>}

      <div className="space-y-3">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Flag className="w-3.5 h-3.5 text-amber-400" />
          <span>Section Markers (Bar Ranges)</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {sections.length === 0 ? <span className="text-xs text-zinc-400">No section markers yet.</span> : sections.map((sec) => (
            <div key={sec.id} className="inline-flex items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs">
              <span className="font-semibold text-amber-300">{sec.label}</span>
              <span className="text-zinc-400">Bars {sec.start_bar}-{sec.end_bar}</span>
              {isOwner && (
                <button type="button" onClick={async () => { await sprint4Api.deleteSection(songId, sec.id); loadSprint4Data(); }} className="text-zinc-400 hover:text-rose-400 cursor-pointer">
                  <Trash2 className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
        {isOwner && (
          <form onSubmit={handleAddSection} className="flex flex-wrap items-center gap-2 pt-1">
            <input type="text" value={sectionLabel} onChange={(e) => setSectionLabel(e.target.value)} placeholder="Intro / Verse / Chorus" className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs w-40" required />
            <input type="number" min={1} value={startBar} onChange={(e) => setStartBar(Number(e.target.value))} className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs w-20" />
            <span className="text-xs text-zinc-400">to</span>
            <input type="number" min={1} value={endBar} onChange={(e) => setEndBar(Number(e.target.value))} className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs w-20" />
            <button type="submit" className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium hover:bg-zinc-700 cursor-pointer">
              <Plus className="w-3 h-3" />
              <span>Add Section</span>
            </button>
          </form>
        )}
      </div>

      <div className="space-y-3 pt-4 border-t border-zinc-800">
        <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">Part Briefs, Lyrics & Open Board Status</div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {parts.map((part) => (
            <div key={part.id} className="rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold">{part.name}</span>
                {isOwner ? (
                  <button type="button" onClick={() => handleSavePartBriefAndOpen(part.id, !part.is_open)} className="inline-flex items-center gap-1 rounded-md bg-zinc-800 px-2 py-0.5 text-xs font-medium text-zinc-200 cursor-pointer">
                    {part.is_open ? <Globe className="w-3 h-3 text-emerald-400" /> : <Lock className="w-3 h-3 text-zinc-400" />}
                    <span>{part.is_open ? 'Open on Board' : 'Private Part'}</span>
                  </button>
                ) : (part.is_open && <span className="text-xs text-emerald-400">Open Part</span>)}
              </div>
              {isOwner ? (
                <div className="space-y-2">
                  <textarea rows={2} value={briefDrafts[part.id] ?? ''} onChange={(e) => setBriefDrafts((prev) => ({ ...prev, [part.id]: e.target.value }))} placeholder="Direction or lyrics..." className="w-full rounded-lg border border-zinc-800 bg-zinc-900 p-2 text-xs text-zinc-100" />
                  <button type="button" onClick={() => handleSavePartBriefAndOpen(part.id, Boolean(part.is_open))} className="rounded-md bg-zinc-800 px-2.5 py-1 text-xs font-medium hover:bg-zinc-700 cursor-pointer">Save Brief</button>
                </div>
              ) : (<p className="text-xs text-zinc-400 whitespace-pre-wrap">{part.brief || 'No brief set.'}</p>)}
            </div>
          ))}
        </div>
      </div>

      {isOwner && joinRequests.length > 0 && (
        <div className="space-y-3 pt-4 border-t border-zinc-800">
          <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <UserCheck className="w-3.5 h-3.5 text-amber-400" />
            <span>Open Part Join Requests</span>
          </div>
          <div className="space-y-2">
            {joinRequests.map((req) => (
              <div key={req.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 text-xs">
                <div>
                  <div className="font-semibold">{req.applicant.full_name || req.applicant.email} <span className="text-amber-400 font-normal">({req.part_name})</span></div>
                  {req.note && <p className="text-zinc-400">{req.note}</p>}
                </div>
                {req.status === 'PENDING' ? (
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => handleDecideRequest(req.id, 'APPROVED')} className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 font-semibold text-zinc-950 cursor-pointer">
                      <Check className="w-3 h-3" /><span>Approve</span>
                    </button>
                    <button type="button" onClick={() => handleDecideRequest(req.id, 'DECLINED')} className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 px-2.5 py-1 text-zinc-300 cursor-pointer">
                      <X className="w-3 h-3" /><span>Decline</span>
                    </button>
                  </div>
                ) : (<span className="text-xs font-medium text-zinc-400">{req.status}</span>)}
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-3 pt-4 border-t border-zinc-800">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Disc3 className="w-3.5 h-3.5 text-amber-400" />
          <span>Public Releases (Shareable Listener Links)</span>
        </div>
        {isOwner && (
          <form onSubmit={handlePublishRelease} className="flex flex-wrap items-center gap-2.5">
            <select value={selectedMixId} onChange={(e) => setSelectedMixId(e.target.value)} className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100">
              {readyMixes.length === 0 ? <option value="">Render a mixdown first...</option> : readyMixes.map((m) => (
                <option key={m.id} value={m.id}>Version {m.version_number} Mixdown</option>
              ))}
            </select>
            <input type="text" value={releaseTitle} onChange={(e) => setReleaseTitle(e.target.value)} placeholder="Release Title" className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100 w-48" />
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300 cursor-pointer">
              <input type="checkbox" checked={allowDownload} onChange={(e) => setAllowDownload(e.target.checked)} />
              <span>Allow download</span>
            </label>
            <button type="submit" className="rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 cursor-pointer">Publish Release</button>
          </form>
        )}
        <div className="space-y-2">
          {releases.map((rel) => {
            const shareUrl = `${window.location.origin}/releases/${rel.slug}`;
            return (
              <div key={rel.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 text-xs">
                <div>
                  <div className="font-semibold">{rel.title} (v{rel.version_number})</div>
                  <a href={`/releases/${rel.slug}`} target="_blank" rel="noreferrer" className="text-xs text-amber-400 underline">{shareUrl}</a>
                </div>
                <button type="button" onClick={() => { navigator.clipboard.writeText(shareUrl); setCopiedSlug(rel.slug); setTimeout(() => setCopiedSlug(''), 2000); }} className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-2.5 py-1.5 text-xs cursor-pointer">
                  <Copy className="w-3 h-3" />
                  <span>{copiedSlug === rel.slug ? 'Copied!' : 'Copy Link'}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
