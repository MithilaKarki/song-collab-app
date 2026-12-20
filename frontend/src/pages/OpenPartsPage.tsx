import { useEffect, useState } from 'react';
import { Guitar, Search, Send, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { sprint4Api } from '../lib/api';
import type { OpenPartListing } from '../types/songsync';

export function OpenPartsPage() {
  const { user } = useAuth();
  const [listings, setListings] = useState<OpenPartListing[]>([]);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [instrumentsInput, setInstrumentsInput] = useState((user as any)?.instruments?.join(', ') || '');
  const [savingProfile, setSavingProfile] = useState(false);
  const [activePartId, setActivePartId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [feedback, setFeedback] = useState('');

  async function loadListings(q = '') {
    setLoading(true);
    try {
      const res = await sprint4Api.listOpenParts(q);
      setListings(res.open_parts || []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadListings();
  }, []);

  async function handleSaveInstruments(e: React.FormEvent) {
    e.preventDefault();
    setSavingProfile(true);
    setFeedback('');
    try {
      const list = instrumentsInput
        .split(',')
        .map((s: string) => s.trim())
        .filter(Boolean);
      await sprint4Api.updatePreferences({ instruments: list });
      setFeedback('Profile instruments saved.');
    } catch (err: any) {
      setFeedback(err.message || 'Could not update profile instruments.');
    } finally {
      setSavingProfile(false);
    }
  }

  async function handleApply(partId: string) {
    setFeedback('');
    try {
      await sprint4Api.applyToOpenPart(partId, note);
      setFeedback('Join request sent to the song owner!');
      setActivePartId(null);
      setNote('');
    } catch (err: any) {
      setFeedback(err.message || 'Failed to send join request.');
    }
  }

  return (
    <div className="mx-auto max-w-[1180px] px-6 py-8 space-y-8 text-[#F4F5F7]">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-white/[0.08] pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Open Parts Board</h1>
          <p className="text-xs text-[#8E95A5] mt-1">
            Browse songs looking for collaborators and request to join a part.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            loadListings(filter);
          }}
          className="flex items-center gap-2"
        >
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8E95A5] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by instrument (e.g. Vocals, Bass)"
              className="rounded-lg border border-white/[0.1] bg-white/[0.04] pl-8 pr-3 py-2 text-xs text-[#F4F5F7] placeholder-[#8E95A5] w-64"
            />
          </div>
          <button
            type="submit"
            className="rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-amber-400 cursor-pointer"
          >
            Filter
          </button>
        </form>
      </div>

      {/* Musician Profile Instruments */}
      <form
        onSubmit={handleSaveInstruments}
        className="rounded-xl border border-white/[0.08] bg-white/[0.02] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
      >
        <div className="flex items-center gap-2 text-xs">
          <Guitar className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="font-medium">Your Instruments:</span>
        </div>
        <div className="flex flex-1 max-w-md items-center gap-2">
          <input
            type="text"
            value={instrumentsInput}
            onChange={(e) => setInstrumentsInput(e.target.value)}
            placeholder="e.g. Lead Guitar, Synth, Backing Vocals"
            className="flex-1 rounded-lg border border-white/[0.1] bg-[#0A0B0E] px-3 py-1.5 text-xs text-[#F4F5F7]"
          />
          <button
            type="submit"
            disabled={savingProfile}
            className="rounded-lg border border-white/[0.12] bg-white/[0.06] px-3 py-1.5 text-xs font-medium hover:bg-white/[0.1] cursor-pointer"
          >
            {savingProfile ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>

      {feedback && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-2.5 text-xs text-amber-200">
          {feedback}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-[#8E95A5]">Loading open parts...</p>
      ) : listings.length === 0 ? (
        <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] p-10 text-center space-y-2">
          <Sparkles className="w-5 h-5 text-amber-400 mx-auto" />
          <p className="text-sm font-medium">No open parts right now</p>
          <p className="text-xs text-[#8E95A5]">Try clearing your instrument filter or check back soon.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {listings.map((item) => (
            <div
              key={item.id}
              className="rounded-xl border border-white/[0.08] bg-white/[0.03] p-5 flex flex-col justify-between gap-4"
            >
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center rounded-md bg-amber-400/15 px-2.5 py-0.5 text-xs font-semibold text-amber-300">
                    Looking for: {item.name}
                  </span>
                  <span className="text-[11px] text-[#8E95A5]">
                    {item.tempo} BPM · {item.time_signature} · {item.musical_key}
                  </span>
                </div>
                <h2 className="text-base font-semibold">{item.song_title}</h2>
                <p className="text-xs text-[#D1D5DF] whitespace-pre-wrap">
                  {item.brief || 'No part brief provided.'}
                </p>
              </div>

              {activePartId === item.id ? (
                <div className="space-y-2 pt-2 border-t border-white/[0.07]">
                  <textarea
                    rows={2}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Introduce yourself or share your setup/idea for this part..."
                    className="w-full rounded-lg border border-white/[0.1] bg-[#0A0B0E] p-2.5 text-xs text-[#F4F5F7]"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setActivePartId(null)}
                      className="px-3 py-1.5 text-xs text-[#8E95A5] hover:text-white cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApply(item.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-[#0A0B0E] hover:bg-amber-400 cursor-pointer"
                    >
                      <Send className="w-3 h-3" />
                      <span>Send Request</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between pt-2 border-t border-white/[0.07]">
                  <span className="text-[11px] text-[#8E95A5]">Owner: {item.owner_name || 'Song Owner'}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setActivePartId(item.id);
                      setNote('');
                    }}
                    className="rounded-lg bg-white/[0.08] px-3 py-1.5 text-xs font-medium text-[#F4F5F7] hover:bg-amber-500 hover:text-[#0A0B0E] transition cursor-pointer"
                  >
                    Ask to Join
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
