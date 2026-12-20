import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Download, Disc3, Music2, Users } from 'lucide-react';
import { sprint4Api } from '../lib/api';
import type { SongRelease } from '../types/songsync';

export function PublicReleasePage() {
  const { slug } = useParams<{ slug: string }>();
  const [release, setRelease] = useState<SongRelease | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    sprint4Api
      .getPublicRelease(slug)
      .then((res) => setRelease(res.release))
      .catch((err) => setError(err.message || 'Release not found or unpublished.'))
      .finally(() => setLoading(false));
  }, [slug]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#0A0B0E] text-[#F4F5F7] flex items-center justify-center text-sm">
        Loading release...
      </div>
    );
  }

  if (error || !release) {
    return (
      <div className="min-h-screen bg-[#0A0B0E] text-[#F4F5F7] flex flex-col items-center justify-center gap-4 px-6">
        <p className="text-sm text-rose-400">{error || 'Release unavailable.'}</p>
        <Link to="/login" className="text-xs text-amber-400 underline">
          Go to SongSync
        </Link>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0A0B0E] text-[#F4F5F7] flex flex-col justify-between">
      <header className="border-b border-white/[0.07] px-6 py-4 flex items-center justify-between max-w-4xl w-full mx-auto">
        <Link to="/dashboard" className="flex items-center gap-2 font-semibold tracking-tight text-sm">
          <img src="/logo.png" alt="SongSync" className="w-7 h-7 rounded-md" />
          <span>SONGSYNC RELEASE</span>
        </Link>
        <span className="text-xs text-[#8E95A5]">No sign-in required</span>
      </header>

      <main className="max-w-2xl w-full mx-auto px-6 py-12 space-y-8">
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] p-8 space-y-6 shadow-xl">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-400">
                <Disc3 className="w-4 h-4" />
                <span>Version {release.version_number} Release</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{release.title}</h1>
              <p className="text-xs text-[#8E95A5]">
                {release.tempo} BPM · {release.time_signature} · {release.musical_key}
              </p>
            </div>

            {release.download_allowed && release.audio_url && (
              <a
                href={release.audio_url}
                download={`${release.slug}.mp3`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-[#0A0B0E] hover:bg-amber-400 transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
            )}
          </div>

          {release.audio_url ? (
            <div className="rounded-xl border border-white/[0.08] bg-[#0A0B0E] p-4">
              <audio controls src={release.audio_url} className="w-full" preload="metadata" />
            </div>
          ) : (
            <div className="rounded-xl border border-white/[0.08] bg-[#0A0B0E] p-4 text-xs text-[#8E95A5]">
              Audio stream unavailable for this release.
            </div>
          )}

          <div className="space-y-3 pt-2 border-t border-white/[0.07]">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#8E95A5]">
              <Users className="w-3.5 h-3.5 text-amber-400" />
              <span>Credits</span>
            </div>
            {release.credits && release.credits.length > 0 ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {release.credits.map((c, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-white/[0.02] px-3.5 py-2.5 text-xs"
                  >
                    <span className="font-medium text-[#F4F5F7]">{c.name}</span>
                    <span className="inline-flex items-center gap-1 text-[#8E95A5]">
                      <Music2 className="w-3 h-3 text-amber-400/80" />
                      {c.part}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-[#8E95A5]">No credits listed.</p>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-white/[0.06] py-5 text-center text-xs text-[#8E95A5]">
        Built together on SongSync
      </footer>
    </div>
  );
}
