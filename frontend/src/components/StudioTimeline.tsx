import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  History,
  Loader2,
  Mic,
  Pause,
  Play,
  Repeat,
  Send,
  Square,
  Trash2,
  Upload,
  Volume2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Sprint3StudioPanel } from './Sprint3StudioPanel';
import { ApiError, apiFetch } from '../lib/api';
import {
  MultiTrackAudioEngine,
  barToSeconds,
  formatTimecode,
  getSecondsPerBar,
  secondsToBarFloat,
  uploadTakeFile,
} from '../lib/audioEngine';
import type { Part, SongDetail, SongVersion, SongVersionsResponse, Take } from '../types/songsync';

interface StudioTimelineProps {
  song: SongDetail;
}

const SAMPLE_RATE = 48000;

function getWaveformPeaksForWidth(
  waveformPeaks: Take['waveform_peaks'],
  durationSeconds: number | null | undefined,
  renderedWidthPx: number
): number[] {
  if (Array.isArray(waveformPeaks)) {
    return waveformPeaks;
  }

  const safeWidth = Math.max(1, Math.floor(renderedWidthPx));
  const duration = Math.max(0.1, durationSeconds || 1);
  const samplesPerPixel = (duration * SAMPLE_RATE) / safeWidth;

  let tierPeaks: number[];
  if (samplesPerPixel <= 512) {
    tierPeaks = waveformPeaks['256'] ?? waveformPeaks['1024'] ?? waveformPeaks['4096'] ?? [];
  } else if (samplesPerPixel <= 2048) {
    tierPeaks = waveformPeaks['1024'] ?? waveformPeaks['256'] ?? waveformPeaks['4096'] ?? [];
  } else {
    tierPeaks = waveformPeaks['4096'] ?? waveformPeaks['1024'] ?? waveformPeaks['256'] ?? [];
  }

  if (tierPeaks.length === 0) return [];

  const maxBars = Math.max(16, Math.floor(safeWidth / 2));
  if (tierPeaks.length <= maxBars) {
    return tierPeaks;
  }

  const step = tierPeaks.length / maxBars;
  const downsampled: number[] = [];
  for (let i = 0; i < maxBars; i++) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let maxVal = 0;
    for (let j = start; j < end && j < tierPeaks.length; j++) {
      if (tierPeaks[j] > maxVal) maxVal = tierPeaks[j];
    }
    downsampled.push(maxVal);
  }
  return downsampled;
}

function parseBeatsPerBar(timeSignature: string): { beats: number; beatUnit: number } {
  const parts = (timeSignature || '4/4').split('/');
  const beats = Math.max(1, parseInt(parts[0], 10) || 4);
  const beatUnit = Math.max(1, parseInt(parts[1], 10) || 4);
  return { beats, beatUnit };
}

function playMetronomeClick(ctx: AudioContext, isDownbeat: boolean, when?: number) {
  const startTime = when ?? ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(isDownbeat ? 1046.5 : 784.0, startTime);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(isDownbeat ? 0.35 : 0.22, startTime + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.055);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(startTime);
  osc.stop(startTime + 0.06);
}

export function StudioTimeline({ song }: StudioTimelineProps) {
  const { user } = useAuth();
  const isOwner = song.current_user_role === 'OWNER';
  const isListener = song.current_user_role === 'LISTENER';

  const [takes, setTakes] = useState<Take[]>([]);
  const [versions, setVersions] = useState<SongVersion[]>([]);
  const [currentVersionNum, setCurrentVersionNum] = useState(0);
  const [showVersions, setShowVersions] = useState(false);

  const [loading, setLoading] = useState(true);
  const [studioError, setStudioError] = useState('');

  const engineRef = useRef<MultiTrackAudioEngine | null>(null);
  const rafRef = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [playheadSec, setPlayheadSec] = useState(0);

  const [mutedParts, setMutedParts] = useState<Set<string>>(new Set());
  const [soloPartId, setSoloPartId] = useState<string | null>(null);
  const [previewTakeByPart, setPreviewTakeByPart] = useState<Record<string, string>>({});
  const [activePartId, setActivePartId] = useState<string | null>(null);
  const [pixelsPerBar, setPixelsPerBar] = useState<number>(42);
  const PIXELS_PER_BAR = pixelsPerBar;
  const [captureOffsetMs, setCaptureOffsetMs] = useState<number>(0);
  const [audioNeedsUnlock, setAudioNeedsUnlock] = useState<boolean>(false);
  const [captureStartBar, setCaptureStartBar] = useState(1);
  const [loopEnabled, setLoopEnabled] = useState(false);
  const [loopStartBar, setLoopStartBar] = useState(1);
  const [loopEndBar, setLoopEndBar] = useState(4);
  const [monitorBacking, setMonitorBacking] = useState(false);
  const [metronomeEnabled, setMetronomeEnabled] = useState(false);
  const [countInEnabled, setCountInEnabled] = useState(true);
  const [countInBeat, setCountInBeat] = useState<number | null>(null);
  const countInTimersRef = useRef<number[]>([]);
  const metronomeCtxRef = useRef<AudioContext | null>(null);
  const lastMetronomeBeatIdxRef = useRef<number | null>(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [liveRecordElapsedSec, setLiveRecordElapsedSec] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [liveWaveformPeaks, setLiveWaveformPeaks] = useState<number[]>([]);
  const [uploadingPartId, setUploadingPartId] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number>(0);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const recordTimerRef = useRef<number | null>(null);

  const [proposingTakeId, setProposingTakeId] = useState<string | null>(null);
  const [proposalNote, setProposalNote] = useState('');
  const [rejectingTakeId, setRejectingTakeId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState('');
  const [submittingAction, setSubmittingAction] = useState(false);

  const loadStudioData = useCallback(async () => {
    try {
      const [takesRes, versionsRes] = await Promise.all([
        apiFetch<{ takes: Take[] }>(`/songs/${song.id}/takes/`),
        apiFetch<SongVersionsResponse>(`/songs/${song.id}/versions/`),
      ]);
      setTakes(takesRes.takes);
      setVersions(versionsRes.versions);
      setCurrentVersionNum(versionsRes.current_version_number);
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : 'Failed to load studio tracks.');
    } finally {
      setLoading(false);
    }
  }, [song.id]);

  useEffect(() => {
    loadStudioData();
  }, [loadStudioData]);

  useEffect(() => {
    const hasProcessing = takes.some((t) => t.status === 'PROCESSING');
    if (!hasProcessing) return;
    const interval = window.setInterval(() => {
      loadStudioData();
    }, 2500);
    return () => clearInterval(interval);
  }, [takes, loadStudioData]);

  useEffect(() => {
    const engine = new MultiTrackAudioEngine();
    engineRef.current = engine;
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      engine.dispose();
    };
  }, []);
  const secondsPerBar = useMemo(
    () => getSecondsPerBar(song.tempo, song.time_signature),
    [song.tempo, song.time_signature]
  );

  const activeTakeForPart = useCallback(
    (partId: string): Take | undefined => {
      const partTakes = takes.filter((t) => t.part_id === partId);
      const previewId = previewTakeByPart[partId];
      if (previewId) {
        const found = partTakes.find((t) => t.id === previewId);
        if (found) return found;
      }
      const accepted = partTakes.find((t) => t.status === 'ACCEPTED');
      if (accepted) return accepted;
      return [...partTakes].reverse().find((t) => t.audio_url);
    },
    [takes, previewTakeByPart]
  );

  const effectiveMutedSet = useMemo(() => {
    const set = new Set<string>();
    for (const p of song.parts) {
      if (soloPartId) {
        if (p.id !== soloPartId) set.add(p.id);
      } else if (mutedParts.has(p.id)) {
        set.add(p.id);
      }
    }
    return set;
  }, [song.parts, mutedParts, soloPartId]);

  useEffect(() => {
    engineRef.current?.updateMutes(effectiveMutedSet);
  }, [effectiveMutedSet]);

  const totalBars = useMemo(() => {
    let maxEndSec = 32 * secondsPerBar;
    for (const p of song.parts) {
      const t = activeTakeForPart(p.id);
      if (t) {
        const endSec = barToSeconds(t.start_bar, song.tempo, song.time_signature) + t.duration_seconds;
        if (endSec + 4 * secondsPerBar > maxEndSec) {
          maxEndSec = endSec + 4 * secondsPerBar;
        }
      }
    }
    return Math.max(32, Math.ceil(maxEndSec / secondsPerBar));
  }, [song.parts, song.tempo, song.time_signature, secondsPerBar, activeTakeForPart]);

  const startPlayheadLoop = useCallback(() => {
    const tick = () => {
      if (!engineRef.current || !engineRef.current.getPlaying()) return;
      setPlayheadSec(engineRef.current.getCurrentTime());
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, []);
  async function handlePlayPause(overrideOffsetSec?: number) {
    const engine = engineRef.current;
    if (!engine) return;

    if (isPlaying && overrideOffsetSec === undefined) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      engine.stop();
      setPlayheadSec(engine.getCurrentTime());
      setIsPlaying(false);
      return;
    }

    const normalizedStart = Math.max(1, Math.min(loopStartBar, loopEndBar));
    const normalizedEnd = Math.max(normalizedStart, loopEndBar);
    const activeLoopSec = loopEnabled
      ? {
          startSec: barToSeconds(normalizedStart, song.tempo, song.time_signature),
          endSec: barToSeconds(normalizedEnd + 1, song.tempo, song.time_signature),
        }
      : null;

    let offset = overrideOffsetSec !== undefined ? overrideOffsetSec : playheadSec;
    if (activeLoopSec && (offset < activeLoopSec.startSec || offset >= activeLoopSec.endSec)) {
      offset = activeLoopSec.startSec;
      setPlayheadSec(offset);
    }
    const scheduleItems = song.parts
      .map((part) => {
        const take = activeTakeForPart(part.id);
        if (!take || !take.audio_url) return null;
        return {
          takeId: take.id,
          partId: part.id,
          audioUrl: take.audio_url,
          startBar: take.start_bar,
          startOffsetMs: take.start_offset_ms ?? 0,
          trimStartMs: take.trim_start_ms ?? 0,
          trimEndMs: take.trim_end_ms ?? null,
          muted: effectiveMutedSet.has(part.id),
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    if (scheduleItems.length === 0) return;

    setStudioError('');
    setIsBuffering(true);
    try {
      await engine.play(
        scheduleItems,
        offset,
        song.tempo,
        song.time_signature,
        () => {
          if (rafRef.current) cancelAnimationFrame(rafRef.current);
          setIsPlaying(false);
          setPlayheadSec(0);
        },
        activeLoopSec
      );
      setIsPlaying(true);
      startPlayheadLoop();
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Audio playback error.');
      setIsPlaying(false);
    } finally {
      setIsBuffering(false);
    }
  }

  function handleStop() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    engineRef.current?.stop(0);
    setIsPlaying(false);
    setPlayheadSec(0);
  }

  function updateLoopBars(nextStart: number, nextEnd: number) {
    const clampedStart = Math.max(1, Math.min(999, Math.floor(nextStart)));
    const clampedEnd = Math.max(clampedStart, Math.min(999, Math.floor(nextEnd)));
    setLoopStartBar(clampedStart);
    setLoopEndBar(clampedEnd);
    if (isPlaying && loopEnabled) {
      const startSec = barToSeconds(clampedStart, song.tempo, song.time_signature);
      setPlayheadSec(startSec);
      handlePlayPause(startSec);
    }
  }

  function handleToggleLoop() {
    const nextEnabled = !loopEnabled;
    setLoopEnabled(nextEnabled);
    if (isPlaying) {
      const sBar = Math.max(1, Math.min(loopStartBar, loopEndBar));
      const eBar = Math.max(loopStartBar, loopEndBar);
      const startSec = barToSeconds(sBar, song.tempo, song.time_signature);
      const endSec = barToSeconds(eBar + 1, song.tempo, song.time_signature);
      const target =
        nextEnabled && (playheadSec < startSec || playheadSec >= endSec) ? startSec : playheadSec;
      handlePlayPause(target);
    }
  }

  function handleRulerClick(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect();
    const clickX = Math.max(0, e.clientX - rect.left);
    const clickedBar = clickX / PIXELS_PER_BAR;
    const wholeBar = Math.max(1, Math.floor(clickedBar) + 1);

    if (e.shiftKey) {
      setLoopEnabled(true);
      if (wholeBar <= loopStartBar) {
        updateLoopBars(wholeBar, Math.max(wholeBar, loopEndBar));
      } else {
        updateLoopBars(loopStartBar, wholeBar);
      }
      return;
    }

    const targetSec = clickedBar * secondsPerBar;
    setPlayheadSec(targetSec);
    if (isPlaying) {
      handlePlayPause(targetSec);
    } else {
      engineRef.current?.stop(targetSec);
    }
  }

  function toggleMute(partId: string) {
    setMutedParts((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  }

  const [trackVolumes, setTrackVolumes] = useState<Record<string, number>>({});

  function getTrackVolume(partId: string): number {
    return trackVolumes[partId] ?? 1;
  }

  function handleVolumeChange(partId: string, value: number) {
    const clamped = Math.max(0, Math.min(1, value));
    setTrackVolumes((prev) => ({ ...prev, [partId]: clamped }));
    engineRef.current?.setTrackVolume?.(partId, effectiveMutedSet.has(partId) ? 0 : clamped);
  }

  useEffect(() => {
    song.parts.forEach((part) => {
      const vol = effectiveMutedSet.has(part.id) ? 0 : getTrackVolume(part.id);
      engineRef.current?.setTrackVolume?.(part.id, vol);
    });
  }, [effectiveMutedSet, trackVolumes, song.parts]);


  function canRecordPart(part: Part): boolean {
    if (isListener) return false;
    if (isOwner) return true;
    return part.assigned_to?.id === user?.id;
  }

  useEffect(() => {
    if (!isPlaying || !metronomeEnabled) {
      lastMetronomeBeatIdxRef.current = null;
      return;
    }
    const { beats, beatUnit } = parseBeatsPerBar(song.time_signature);
    const secPerBeat = (60 / Math.max(20, song.tempo || 120)) * (4 / beatUnit);
    const beatIdx = Math.floor(playheadSec / secPerBeat);
    if (beatIdx !== lastMetronomeBeatIdxRef.current) {
      lastMetronomeBeatIdxRef.current = beatIdx;
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!metronomeCtxRef.current || metronomeCtxRef.current.state === 'closed') {
        metronomeCtxRef.current = new AudioCtx();
      }
      const ctx = metronomeCtxRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }
      playMetronomeClick(ctx, beatIdx % beats === 0);
    }
  }, [isPlaying, metronomeEnabled, playheadSec, song.tempo, song.time_signature]);

  function clearCountInTimers() {
    countInTimersRef.current.forEach((id) => window.clearTimeout(id));
    countInTimersRef.current = [];
    setCountInBeat(null);
  }

  function cleanupMic() {
    clearCountInTimers();
    if (meterRafRef.current) cancelAnimationFrame(meterRafRef.current);
    if (recordTimerRef.current) clearInterval(recordTimerRef.current);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (meterCtxRef.current && meterCtxRef.current.state !== 'closed') {
      meterCtxRef.current.close().catch(() => {});
      meterCtxRef.current = null;
    }
    setIsRecording(false);
    setMicLevel(0);
    setLiveRecordElapsedSec(0);
    setLiveWaveformPeaks([]);
  }
  async function startPartRecording(part: Part) {
    setStudioError('');
    setRecordSeconds(0);
    setLiveRecordElapsedSec(0);
    setLiveWaveformPeaks([]);
    const startSec = barToSeconds(captureStartBar, song.tempo, song.time_signature);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
      streamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const meterCtx = new AudioCtx();
      await meterCtx.resume();
      meterCtxRef.current = meterCtx;

      const src = meterCtx.createMediaStreamSource(stream);
      const analyser = meterCtx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);

      const recStartedAt = performance.now();
      let lastBucketAt = recStartedAt;
      let bucketPeak = 0;

      const updateMeter = () => {
        const now = performance.now();
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        let framePeak = 0;
        for (let i = 0; i < buf.length; i++) {
          const v = (buf[i] - 128) / 128;
          sum += v * v;
          const absV = Math.abs(v);
          if (absV > framePeak) framePeak = absV;
        }
        setMicLevel(Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 350)));
        setLiveRecordElapsedSec((now - recStartedAt) / 1000);

        if (framePeak > bucketPeak) bucketPeak = framePeak;
        if (now - lastBucketAt >= 50) {
          const normalized = Math.min(1, Number((bucketPeak * 1.6).toFixed(4)));
          setLiveWaveformPeaks((prev) => [...prev, normalized]);
          bucketPeak = 0;
          lastBucketAt = now;
        }
        meterRafRef.current = requestAnimationFrame(updateMeter);
      };
      updateMeter();

      const chunks: BlobPart[] = [];
      const preferredMime = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
      ].find((t) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t));

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };

      recorder.onstop = async () => {
        const finalMime = recorder.mimeType || preferredMime || 'audio/mp4';
        const ext = finalMime.includes('webm') ? '.webm' : '.m4a';
        const blob = new Blob(chunks, { type: finalMime });
        cleanupMic();

        if (blob.size === 0) return;
        setUploadingPartId(part.id);
        setUploadProgress(0);
        try {
          const created = await uploadTakeFile(
            song.id,
            part.id,
            blob,
            `${part.name.toLowerCase().replace(/\s+/g, '_')}_take${ext}`,
            captureStartBar,
            setUploadProgress
          );
          setPreviewTakeByPart((prev) => ({ ...prev, [part.id]: created.id }));
          await loadStudioData();
        } catch (err) {
          setStudioError(err instanceof Error ? err.message : 'Failed to upload recorded take.');
        } finally {
          setUploadingPartId(null);
        }
      };

      const beginCapture = async () => {
        if (monitorBacking) {
          await handlePlayPause(startSec);
        }
        recorder.start();
        setIsRecording(true);
        recordTimerRef.current = window.setInterval(() => {
          setRecordSeconds((s) => s + 1);
        }, 1000);
      };

      if (countInEnabled) {
        const { beats, beatUnit } = parseBeatsPerBar(song.time_signature);
        const secPerBeat = (60 / Math.max(20, song.tempo || 120)) * (4 / beatUnit);
        setCountInBeat(1);
        playMetronomeClick(meterCtx, true);

        for (let b = 1; b < beats; b++) {
          const timerId = window.setTimeout(() => {
            setCountInBeat(b + 1);
            if (meterCtxRef.current && meterCtxRef.current.state === 'running') {
              playMetronomeClick(meterCtxRef.current, false);
            }
          }, Math.round(b * secPerBeat * 1000));
          countInTimersRef.current.push(timerId);
        }

        const startTimerId = window.setTimeout(() => {
          clearCountInTimers();
          void beginCapture();
        }, Math.round(beats * secPerBeat * 1000));
        countInTimersRef.current.push(startTimerId);
      } else {
        await beginCapture();
      }
    } catch {
      cleanupMic();
      setStudioError('Microphone access denied. Check your browser audio permissions.');
    }
  }

  function stopPartRecording() {
    if (countInBeat !== null) {
      cleanupMic();
      return;
    }
    if (isPlaying) handleStop();
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    } else {
      cleanupMic();
    }
  }
  async function handleUnlockAudio() {
    if (!engineRef.current) return;
    const ok = await engineRef.current.unlockAudio();
    if (ok) {
      setAudioNeedsUnlock(false);
    }
  }

  async function handleNudgeTake(take: Take, deltaMs: number) {
    const nextMs = Math.max(-5000, Math.min(5000, (take.start_offset_ms ?? 0) + deltaMs));
    try {
      const res = await apiFetch<{ take: Take }>(`/songs/${song.id}/takes/${take.id}/`, {
        method: "PATCH",
        body: JSON.stringify({ start_offset_ms: nextMs }),
      });
      setTakes((prev) => prev.map((t) => (t.id === take.id ? res.take : t)));
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : "Failed to nudge take timing");
    }
  }

  async function handleTrimTake(take: Take, edge: 'start' | 'end', deltaMs: number) {
    const maxMs = Math.round((take.duration_seconds || 0) * 1000);
    const curStart = take.trim_start_ms ?? 0;
    const curEnd = take.trim_end_ms ?? maxMs;
    const nextStart = edge === 'start' ? Math.max(0, Math.min(curEnd - 150, curStart + deltaMs)) : curStart;
    const nextEnd = edge === 'end' ? Math.max(curStart + 150, Math.min(maxMs, curEnd + deltaMs)) : curEnd;
    try {
      const res = await apiFetch<{ take: Take }>(`/songs/${song.id}/takes/${take.id}/trim/`, {
        method: 'PATCH',
        body: JSON.stringify({ trim_start_ms: nextStart, trim_end_ms: nextEnd }),
      });
      setTakes((prev) => prev.map((t) => (t.id === take.id ? res.take : t)));
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to trim take');
    }
  }

  async function handleSplitTakeAtPlayhead(take: Take) {
    const maxMs = Math.round((take.duration_seconds || 0) * 1000);
    const curStart = take.trim_start_ms ?? 0;
    const curEnd = take.trim_end_ms ?? maxMs;
    const takeStartSec = barToSeconds(take.start_bar, song.tempo, song.time_signature) + (take.start_offset_ms ?? 0) / 1000;
    const splitAtMs = Math.round(curStart + (playheadSec - takeStartSec) * 1000);
    if (splitAtMs <= curStart + 150 || splitAtMs >= curEnd - 150) {
      setStudioError('Place the playhead inside the clip (at least 0.15s from edges) to split.');
      return;
    }
    try {
      const res = await apiFetch<{ first_take: Take; second_take: Take }>(`/songs/${song.id}/takes/${take.id}/split/`, {
        method: 'POST',
        body: JSON.stringify({ split_at_ms: splitAtMs }),
      });
      setTakes((prev) => [res.second_take, ...prev.map((t) => (t.id === take.id ? res.first_take : t))]);
      setStudioError('');
    } catch (err) {
      setStudioError(err instanceof Error ? err.message : 'Failed to split take');
    }
  }

  async function handleFileSelect(part: Part, e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setStudioError('');
    setUploadingPartId(part.id);
    setUploadProgress(0);
    try {
      const created = await uploadTakeFile(song.id, part.id, file, file.name, captureStartBar, setUploadProgress);
      setPreviewTakeByPart((prev) => ({ ...prev, [part.id]: created.id }));
      await loadStudioData();
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploadingPartId(null);
    }
  }

  async function handleProposeTake(takeId: string) {
    setSubmittingAction(true);
    setStudioError('');
    try {
      await apiFetch(`/songs/${song.id}/takes/${takeId}/propose/`, {
        method: 'POST',
        body: JSON.stringify({ proposal_note: proposalNote }),
      });
      setProposingTakeId(null);
      setProposalNote('');
      await loadStudioData();
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : 'Could not propose take.');
    } finally {
      setSubmittingAction(false);
    }
  }

  async function handleMarkUnderReview(take: Take) {
    setSubmittingAction(true); setStudioError('');
    try { await apiFetch(`/songs/${song.id}/takes/${take.id}/under-review/`, { method: 'POST' }); await loadStudioData(); }
    catch (err) { setStudioError(err instanceof ApiError ? err.message : 'Failed to mark under review.'); }
    finally { setSubmittingAction(false); }
  }
  async function handleRestoreVersion(versionId: string, verNum: number) {
    setSubmittingAction(true); setStudioError('');
    try { await apiFetch(`/songs/${song.id}/versions/${versionId}/restore/`, { method: 'POST' }); await loadStudioData(); alert(`Restored v${verNum} as active mix!`); }
    catch (err) { setStudioError(err instanceof ApiError ? err.message : 'Failed to restore version.'); }
    finally { setSubmittingAction(false); }
  }
  async function handleAcceptTake(take: Take) {
    setSubmittingAction(true);
    setStudioError('');
    try {
      await apiFetch(`/songs/${song.id}/takes/${take.id}/accept/`, { method: 'POST' });
      setPreviewTakeByPart((prev) => {
        const copy = { ...prev };
        delete copy[take.part_id];
        return copy;
      });
      await loadStudioData();
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : 'Could not accept take.');
    } finally {
      setSubmittingAction(false);
    }
  }

  async function handleRejectTake(takeId: string) {
    if (!rejectionReason.trim()) return;
    setSubmittingAction(true);
    setStudioError('');
    try {
      await apiFetch(`/songs/${song.id}/takes/${takeId}/reject/`, {
        method: 'POST',
        body: JSON.stringify({ rejection_reason: rejectionReason.trim() }),
      });
      setRejectingTakeId(null);
      setRejectionReason('');
      await loadStudioData();
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : 'Could not reject take.');
    } finally {
      setSubmittingAction(false);
    }
  }

  async function handleDeleteTake(takeId: string) {
    setStudioError('');
    try {
      await apiFetch(`/songs/${song.id}/takes/${takeId}/`, { method: 'DELETE' });
      setPreviewTakeByPart((prev) => {
        const copy = { ...prev };
        for (const [partId, previewId] of Object.entries(copy)) {
          if (previewId === takeId) delete copy[partId];
        }
        return copy;
      });
      await loadStudioData();
    } catch (err) {
      setStudioError(err instanceof ApiError ? err.message : 'Could not delete take.');
    }
  }

  const proposedQueue = useMemo(() => takes.filter((t) => t.status === 'PROPOSED' || t.status === 'UNDER_REVIEW'), [takes]);
  const playheadBarFloat = secondsToBarFloat(playheadSec, song.tempo, song.time_signature);
  const playheadLeftPx = Math.max(0, (playheadBarFloat - 1) * PIXELS_PER_BAR);
  return (
    <div
      className="rounded-xl border shadow-sm overflow-hidden"
      style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
    >
      <div
        className="px-5 py-3.5 border-b flex flex-wrap items-center justify-between gap-4"
        style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            disabled={isBuffering}
            onClick={() => handlePlayPause()}
            className="flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
          >
            {isBuffering ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : isPlaying ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4" />
            )}
            {isPlaying ? 'Pause' : 'Play Mix'}
          </button>

          <button
            type="button"
            onClick={handleStop}
            className="p-2 rounded-lg border hover:opacity-80 cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
            title="Stop & return to Bar 1"
          >
            <Square className="w-4 h-4" />
          </button>

          <div
            className="px-3 py-1.5 rounded-lg border font-mono text-xs flex items-center gap-3"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <span>
              Bar <strong>{playheadBarFloat.toFixed(1)}</strong>
            </span>
            <span className="opacity-40">|</span>
            <span>{formatTimecode(playheadSec)}</span>
          </div>

          <div
            className="flex items-center gap-2 px-2.5 py-1 rounded-lg border text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: loopEnabled ? '#f59e0b' : 'var(--border-subtle)',
              color: 'var(--text-primary)',
            }}
          >
            <button
              type="button"
              onClick={handleToggleLoop}
              title="Toggle bar-accurate loop playback (or Shift+Click ruler bars)"
              className={`flex items-center gap-1 px-2 py-1 rounded font-semibold cursor-pointer ${
                loopEnabled ? 'bg-amber-500 text-black' : 'hover:opacity-80'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              Loop
            </button>
            <span className="opacity-60 text-[11px]">Bars</span>
            <input
              type="number"
              min={1}
              max={999}
              value={loopStartBar}
              onChange={(e) => updateLoopBars(Number(e.target.value) || 1, loopEndBar)}
              aria-label="Loop start bar"
              className="w-12 px-1.5 py-0.5 rounded border text-center font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <span className="opacity-50">-</span>
            <input
              type="number"
              min={loopStartBar}
              max={999}
              value={loopEndBar}
              onChange={(e) => updateLoopBars(loopStartBar, Number(e.target.value) || loopStartBar)}
              aria-label="Loop end bar"
              className="w-12 px-1.5 py-0.5 rounded border text-center font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <button
          type="button"
          onClick={() => setMetronomeEnabled((m) => !m)}
          title="Toggle audible metronome click during playback"
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
            metronomeEnabled ? 'bg-sky-500 text-black border-sky-400' : 'hover:opacity-80'
          }`}
          style={
            metronomeEnabled
              ? undefined
              : {
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--text-primary)',
                }
          }
        >
          <Volume2 className="w-3.5 h-3.5" />
          Click {metronomeEnabled ? 'On' : 'Off'}
        </button>

        <div className="flex items-center gap-1 px-2 py-1 rounded-lg border text-xs" style={{ backgroundColor: "var(--bg-surface)", borderColor: "var(--border-subtle)" }}>
          <button
            type="button"
            onClick={() => setPixelsPerBar((p) => Math.max(14, Math.round(p * 0.7)))}
            title="Zoom out waveform"
            className="px-1.5 py-0.5 rounded hover:bg-white/10 font-mono font-bold cursor-pointer"
          >
            -
          </button>
          <span className="font-mono text-[11px] opacity-80 px-1" title="Active waveform peak resolution">
            {`${PIXELS_PER_BAR >= 96 ? 256 : PIXELS_PER_BAR >= 36 ? 1024 : 4096} smp/px`}
          </span>
          <button
            type="button"
            onClick={() => setPixelsPerBar((p) => Math.min(180, Math.round(p * 1.4)))}
            title="Zoom in waveform"
            className="px-1.5 py-0.5 rounded hover:bg-white/10 font-mono font-bold cursor-pointer"
          >
            +
          </button>
        </div>

        <button
          type="button"
          onClick={() => setShowVersions((v) => !v)}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:opacity-80"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--text-primary)',
          }}
        >
          <History className="w-3.5 h-3.5" />
          Version {currentVersionNum > 0 ? `v${currentVersionNum}` : 'Draft (0)'}
        </button>
      </div>

      {audioNeedsUnlock && (
        <div className="px-5 py-2.5 bg-amber-500/15 border-b border-amber-500/40 flex items-center justify-between gap-3 text-xs">
          <span className="text-amber-200 font-medium">
            Browser audio output is suspended (Safari autoplay policy).
          </span>
          <button
            type="button"
            onClick={handleUnlockAudio}
            className="px-3 py-1.5 rounded-lg bg-amber-500 text-black font-semibold hover:bg-amber-400 cursor-pointer"
          >
            Tap to enable audio
          </button>
        </div>
      )}

      {showVersions && (
        <div
          className="px-5 py-3 border-b text-xs space-y-2"
          style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="font-semibold">Immutable Song Version History</div>
          {versions.length === 0 ? (
            <p style={{ color: 'var(--text-secondary)' }}>
              No versions yet. Accepting a take creates Version 1 automatically.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-40 overflow-y-auto">
              {versions.map((v) => (
                <div
                  key={v.id}
                  className="flex items-center justify-between px-3 py-1.5 rounded border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div>
                    <span className="font-bold">v{v.version_number}</span>{' '}{v.restored_from_version && <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] mr-1">restored from v{v.restored_from_version}</span>}
                    <span style={{ color: 'var(--text-secondary)' }}>
                      • {Object.keys(v.part_takes).length} active part(s) • approved by{' '}
                      {v.created_by?.full_name || v.created_by?.email || 'Owner'}
                    </span>
                  </div>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {new Date(v.created_at).toLocaleString()}</span>{isOwner && v.version_number !== currentVersionNum && <button type="button" disabled={submittingAction} onClick={() => handleRestoreVersion(v.id, v.version_number)} className="ml-2 px-2 py-0.5 rounded border text-[11px] hover:bg-white/10 cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>Restore</button>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {studioError && (
        <div className="mx-5 mt-4 p-3 rounded-lg text-xs bg-red-950/60 text-red-200 border border-red-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{studioError}</span>
        </div>
      )}

      {isOwner && proposedQueue.length > 0 && (
        <div className="mx-5 mt-4 p-4 rounded-xl border border-amber-700/60 bg-amber-950/30 space-y-3">
          <div className="text-xs font-bold uppercase tracking-wide text-amber-300">
            Pending Review Queue ({proposedQueue.length} Proposed Take{proposedQueue.length > 1 ? 's' : ''})
          </div>
          <div className="space-y-2.5">
            {proposedQueue.map((take) => (
              <div
                key={take.id}
                className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <div className="space-y-0.5 text-xs">
                  <div className="font-semibold">
                    {take.part_name}{' '}
                    <span className="font-normal" style={{ color: 'var(--text-secondary)' }}>
                      by {take.author.full_name || take.author.email} • Starts at Bar {take.start_bar} (
                      {take.duration_seconds.toFixed(1)}s)
                    </span>
                  </div>
                  {take.proposal_note && (
                    <p className="italic" style={{ color: 'var(--text-secondary)' }}>
                      “{take.proposal_note}”
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewTakeByPart((prev) => ({ ...prev, [take.part_id]: take.id }));
                      handlePlayPause(barToSeconds(take.start_bar, song.tempo, song.time_signature));
                    }}
                    className="px-2.5 py-1.5 rounded border text-xs font-medium cursor-pointer hover:opacity-80"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    Audition in Mix
                  </button>
                  {take.status === 'PROPOSED' ? <button type="button" disabled={submittingAction} onClick={() => handleMarkUnderReview(take)} className="px-2.5 py-1.5 rounded border border-amber-500/60 text-amber-300 text-xs font-medium cursor-pointer">Mark Under Review</button> : <span className="px-2 py-1 rounded bg-amber-500/20 text-amber-300 text-[11px] font-semibold">Under Review</span>}
                  <button type="button" disabled={submittingAction} onClick={() => handleAcceptTake(take)}
                    className="flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 text-white text-xs font-semibold cursor-pointer hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Accept &amp; Publish
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setRejectingTakeId(take.id);
                      setRejectionReason('');
                    }}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded border border-red-700/70 text-red-400 text-xs font-medium cursor-pointer hover:bg-red-950/40"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Reject
                  </button>
                </div>

                {rejectingTakeId === take.id && (
                  <div className="w-full pt-2 border-t flex gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <input
                      type="text"
                      placeholder="Required note for collaborator..."
                      value={rejectionReason}
                      onChange={(e) => setRejectionReason(e.target.value)}
                      className="flex-1 px-3 py-1.5 rounded border text-xs"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    />
                    <button
                      type="button"
                      disabled={submittingAction || !rejectionReason.trim()}
                      onClick={() => handleRejectTake(take.id)}
                      className="px-3 py-1.5 rounded bg-red-600 text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
                    >
                      Confirm Reject
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      {loading ? (
        <div className="p-8 text-center text-xs" style={{ color: 'var(--text-secondary)' }}>
          Loading multi-track studio...
        </div>
      ) : song.parts.length === 0 ? (
        <div className="p-8 text-center text-sm" style={{ color: 'var(--text-secondary)' }}>
          Add instrument or vocal parts below to start recording and layering tracks.
        </div>
      ) : (
        <div className="flex overflow-x-auto">
          <div
            className="w-64 shrink-0 border-r z-10"
            style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
          >
            <div
              className="h-8 px-3 border-b flex items-center text-[11px] font-semibold uppercase tracking-wider"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--text-secondary)',
              }}
            >
              Tracks ({song.parts.length})
            </div>

            {song.parts.map((part) => {
              const displayedTake = activeTakeForPart(part.id);
              const partTakes = takes.filter((t) => t.part_id === part.id);
              const isMuted = effectiveMutedSet.has(part.id);
              const isSolo = soloPartId === part.id;
              const allowedToRecord = canRecordPart(part);
              const volume = getTrackVolume(part.id);
              const isAccepted = displayedTake?.status === 'ACCEPTED';

              return (
                <div
                  key={part.id}
                  className="h-28 px-3.5 py-2.5 border-b flex flex-col justify-between"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm truncate">{part.name}</span>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleMute(part.id)}
                          title="Mute track"
                          className={`w-6 h-6 rounded text-[11px] font-bold border cursor-pointer ${
                            isMuted ? 'bg-red-600 text-white border-red-600' : ''
                          }`}
                          style={
                            !isMuted
                              ? {
                                  backgroundColor: 'var(--bg-subtle)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }
                              : undefined
                          }
                        >
                          M
                        </button>
                        <button
                          type="button"
                          onClick={() => setSoloPartId(isSolo ? null : part.id)}
                          title="Solo track"
                          className={`w-6 h-6 rounded text-[11px] font-bold border cursor-pointer ${
                            isSolo ? 'bg-amber-500 text-black border-amber-500' : ''
                          }`}
                          style={
                            !isSolo
                              ? {
                                  backgroundColor: 'var(--bg-subtle)',
                                  borderColor: 'var(--border-subtle)',
                                  color: 'var(--text-primary)',
                                }
                              : undefined
                          }
                        >
                          S
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                        {part.assigned_to ? part.assigned_to.full_name || part.assigned_to.email : 'Unassigned'}
                      </span>
                      <label className="flex items-center gap-1 shrink-0" title={`Volume: ${Math.round(volume * 100)}%`}>
                        <span className="text-[10px] font-mono opacity-70 w-7 text-right">
                          {isMuted ? '0%' : `${Math.round(volume * 100)}%`}
                        </span>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.01}
                          value={isMuted ? 0 : volume}
                          aria-label={`${part.name} volume`}
                          onChange={(e) => handleVolumeChange(part.id, parseFloat(e.target.value))}
                          className="w-14 studio-fader"
                        />
                      </label>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-1.5">
                    {partTakes.length > 0 ? (
                      <div className="flex items-center gap-1 flex-1 min-w-0">
                        <span
                          data-testid={`take-status-badge-${part.id}`}
                          className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${
                            isAccepted
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/40'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          }`}
                        >
                          {isAccepted ? 'Accepted' : 'Preview'}
                        </span>
                        <select
                          value={displayedTake?.id || ''}
                          onChange={(e) =>
                            setPreviewTakeByPart((prev) => ({ ...prev, [part.id]: e.target.value }))
                          }
                          className={`flex-1 min-w-0 px-1.5 py-1 rounded border text-[11px] ${
                            isAccepted ? 'border-emerald-500/50' : 'border-amber-500/50 border-dashed'
                          }`}
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        >
                          {partTakes.map((t, i) => (
                            <option key={t.id} value={t.id}>
                              Take #{i + 1} · {t.status === 'ACCEPTED' ? '✓ Accepted' : `◌ ${t.status}`}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : (
                      <span className="text-[11px] italic" style={{ color: 'var(--text-secondary)' }}>
                        Empty lane
                      </span>
                    )}

                    {allowedToRecord && (
                      <button
                        type="button"
                        onClick={() => {
                          setActivePartId(activePartId === part.id ? null : part.id);
                          setCaptureStartBar(Math.max(1, Math.floor(playheadBarFloat)));
                        }}
                        className="px-2 py-1 rounded text-[11px] font-semibold cursor-pointer shrink-0"
                        style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
                      >
                        + Take
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="relative flex-1 overflow-x-auto studio-scroll">
            <div style={{ width: `${totalBars * PIXELS_PER_BAR}px` }} className="relative">
              <div
                onClick={handleRulerClick}
                className="h-8 border-b flex cursor-pointer select-none"
                style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
              >
                {Array.from({ length: totalBars }).map((_, idx) => (
                  <div
                    key={idx}
                    style={{ width: `${PIXELS_PER_BAR}px`, borderColor: 'var(--border-subtle)' }}
                    className="shrink-0 border-r px-1.5 flex items-center text-[10px] font-mono opacity-75"
                  >
                    {idx + 1}
                  </div>
                ))}
              </div>

              {loopEnabled && (
                <div
                  style={{
                    left: `${(Math.max(1, Math.min(loopStartBar, loopEndBar)) - 1) * PIXELS_PER_BAR}px`,
                    width: `${
                      (Math.max(loopStartBar, loopEndBar) -
                        Math.max(1, Math.min(loopStartBar, loopEndBar)) +
                        1) *
                      PIXELS_PER_BAR
                    }px`,
                  }}
                  className="absolute top-0 bottom-0 bg-amber-400/10 border-x-2 border-amber-400/70 z-10 pointer-events-none"
                >
                  <div className="px-1.5 py-0.5 text-[9px] font-bold uppercase text-amber-300 bg-amber-950/80 inline-block rounded-br">
                    LOOP {Math.min(loopStartBar, loopEndBar)}-{Math.max(loopStartBar, loopEndBar)}
                  </div>
                </div>
              )}

              <div
                style={{ left: `${playheadLeftPx}px` }}
                className="absolute top-0 bottom-0 w-0.5 bg-red-500 z-20 pointer-events-none"
              />

              {song.parts.map((part) => {
                const isPartRecording = isRecording && activePartId === part.id;
                const take = activeTakeForPart(part.id);
                const leftPx = take ? Math.max(0, (take.start_bar - 1) * PIXELS_PER_BAR + (((take.start_offset_ms ?? 0) / 1000) / secondsPerBar) * PIXELS_PER_BAR) : 0;
                const widthPx = take
                  ? Math.max(36, (take.duration_seconds / secondsPerBar) * PIXELS_PER_BAR)
                  : 0;
                const liveLeftPx = (captureStartBar - 1) * PIXELS_PER_BAR;
                const liveWidthPx = Math.max(
                  36,
                  (liveRecordElapsedSec / secondsPerBar) * PIXELS_PER_BAR
                );
                const maxLiveBars = Math.max(16, Math.floor(liveWidthPx / 2));
                const visibleLivePeaks =
                  liveWaveformPeaks.length <= maxLiveBars
                    ? liveWaveformPeaks
                    : liveWaveformPeaks.slice(-maxLiveBars);

                return (
                  <div
                    key={part.id}
                    className="h-28 border-b relative flex items-center"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      backgroundImage: `repeating-linear-gradient(to right, transparent 0px, transparent ${
                        PIXELS_PER_BAR - 1
                      }px, rgba(255,255,255,0.06) ${PIXELS_PER_BAR}px)`,
                    }}
                  >
                    {isPartRecording ? (
                      <div
                        style={{ left: `${liveLeftPx}px`, width: `${liveWidthPx}px` }}
                        className="relative h-22 rounded-lg border border-rose-500 bg-rose-950/85 text-rose-100 px-2.5 py-1.5 flex flex-col justify-between overflow-hidden shadow-lg shadow-rose-950/40"
                      >
                        <div className="flex items-center justify-between gap-2 text-[10px] font-semibold truncate">
                          <span className="flex items-center gap-1.5 truncate">
                            <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping shrink-0" />
                            Bar {captureStartBar} • Live Recording
                          </span>
                          <span className="font-mono shrink-0">{recordSeconds}s</span>
                        </div>
                        <svg
                          viewBox={'0 0 ' + Math.max(1, visibleLivePeaks.length) + ' 100'}
                          preserveAspectRatio="none"
                          className="w-full h-11"
                        >
                          {visibleLivePeaks.map((peak, idx) => {
                            const barH = Math.max(4, Math.min(96, peak * 96));
                            const y = (100 - barH) / 2;
                            return (
                              <rect
                                key={idx}
                                x={idx}
                                y={y}
                                width={0.72}
                                height={barH}
                                rx={0.2}
                                fill="#fb7185"
                              />
                            );
                          })}
                        </svg>
                      </div>
                    ) : take && (
                      <div
                        style={{ left: `${leftPx}px`, width: `${widthPx}px` }}
                        className={`relative h-22 rounded-lg border px-2.5 py-1.5 flex flex-col justify-between overflow-hidden ${
                          take.status === 'ACCEPTED'
                            ? 'bg-emerald-950/80 border-emerald-500 text-emerald-100'
                            : take.status === 'PROPOSED'
                            ? 'bg-amber-950/80 border-amber-500 text-amber-100'
                            : take.status === 'REJECTED' || take.status === 'PROCESSING_FAILED'
                            ? 'bg-red-950/80 border-red-500 text-red-100'
                            : 'bg-indigo-950/80 border-indigo-400 text-indigo-100'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5 text-[10px] font-semibold truncate">
                          <span className="truncate">
                            Bar {take.start_bar}{take.start_offset_ms ? ` (${take.start_offset_ms > 0 ? "+" : ""}${take.start_offset_ms}ms)` : ""} • {take.author.full_name || take.author.email}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <span className="uppercase">{take.status}</span>
                            {take.status !== 'ACCEPTED' && (isOwner || take.author.id === user?.id) && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleDeleteTake(take.id);
                                }}
                                title="Delete this unaccepted take"
                                className="p-0.5 rounded hover:bg-red-500/30 text-red-300 hover:text-white cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                              </button>
                            )}
                          </div>
                        </div>

                        {take.status === 'PROCESSING' ? (
                          <div className="flex items-center gap-1.5 text-xs text-indigo-300 my-auto">
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            <span>Transcoding &amp; generating waveform...</span>
                          </div>
                        ) : take.status === 'PROCESSING_FAILED' ? (
                          <div className="text-[11px] text-red-300 truncate my-auto">
                            {take.failure_reason || 'Audio processing failed.'}
                          </div>
                        ) : (() => {
                          const displayPeaks = getWaveformPeaksForWidth(
                            take.waveform_peaks,
                            take.duration_seconds,
                            widthPx
                          );
                          return (
                            <svg
                              viewBox={'0 0 ' + Math.max(1, displayPeaks.length) + ' 100'}
                              preserveAspectRatio="none"
                              className="w-full h-11"
                            >
                              {displayPeaks.map((peak, idx) => {
                                const barH = Math.max(4, Math.min(96, peak * 96));
                                const y = (100 - barH) / 2;
                                const barFill =
                                  take.status === 'ACCEPTED'
                                    ? '#34d399'
                                    : take.status === 'PROPOSED'
                                    ? '#fbbf24'
                                    : '#818cf8';
                                return (
                                  <rect
                                    key={idx}
                                    x={idx}
                                    y={y}
                                    width={0.72}
                                    height={barH}
                                    rx={0.2}
                                    fill={barFill}
                                  />
                                );
                              })}
                            </svg>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
      {activePartId && (() => {
        const part = song.parts.find((p) => p.id === activePartId);
        if (!part) return null;
        const myDraftTakes = takes.filter(
          (t) => t.part_id === part.id && t.author.id === user?.id && t.status !== 'ACCEPTED'
        );

        return (
          <div
            className="p-5 border-t space-y-4"
            style={{ backgroundColor: 'var(--bg-subtle)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold">Record or Upload Take — {part.name}</h3>
                <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                  Choose the starting bar, then record live or upload an audio file (max 100 MB, 10 min).
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  if (isRecording || countInBeat !== null) stopPartRecording();
                  setActivePartId(null);
                }}
                className="text-xs underline cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
              >
                Close
              </button>
            </div>

            <div
              className="flex flex-wrap items-center gap-4 p-3.5 rounded-lg border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-subtle)',
              }}
            >
              <div>
                <label className="block text-[11px] font-semibold mb-1">Start Bar</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  disabled={isRecording}
                  value={captureStartBar}
                  onChange={(e) => setCaptureStartBar(Math.max(1, Number(e.target.value)))}
                  className="w-24 px-2.5 py-1.5 rounded border text-xs"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold mb-1">Fine Offset (10ms)</label>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => setCaptureOffsetMs((m) => Math.max(-5000, m - 10))}
                    className="px-2 py-1.5 rounded border text-xs font-mono hover:bg-white/10 cursor-pointer"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    -10ms
                  </button>
                  <span className="w-16 text-center font-mono text-xs">
                    {captureOffsetMs > 0 ? `+${captureOffsetMs}` : captureOffsetMs}ms
                  </span>
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => setCaptureOffsetMs((m) => Math.min(5000, m + 10))}
                    className="px-2 py-1.5 rounded border text-xs font-mono hover:bg-white/10 cursor-pointer"
                    style={{ borderColor: "var(--border-subtle)" }}
                  >
                    +10ms
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs cursor-pointer pt-4">
                <input
                  type="checkbox"
                  disabled={isRecording || countInBeat !== null}
                  checked={monitorBacking}
                  onChange={(e) => setMonitorBacking(e.target.checked)}
                />
                Play existing mix while recording
              </label>

              <label className="flex items-center gap-2 text-xs cursor-pointer pt-4">
                <input
                  type="checkbox"
                  disabled={isRecording || countInBeat !== null}
                  checked={countInEnabled}
                  onChange={(e) => setCountInEnabled(e.target.checked)}
                />
                1-Bar Count-in
              </label>

              <div className="flex items-center gap-2 pt-3 ml-auto">
                {countInBeat !== null ? (
                  <div className="flex items-center gap-2">
                    <span className="px-3 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400 text-amber-300 font-mono text-xs font-bold animate-pulse">
                      Count-in: {countInBeat} / {parseBeatsPerBar(song.time_signature).beats}
                    </span>
                    <button
                      type="button"
                      onClick={stopPartRecording}
                      className="px-2.5 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:opacity-80"
                      style={{
                        backgroundColor: 'var(--bg-subtle)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                ) : !isRecording ? (
                  <button
                    type="button"
                    disabled={uploadingPartId === part.id}
                    onClick={() => startPartRecording(part)}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-red-600 text-white text-xs font-semibold cursor-pointer hover:bg-red-500 disabled:opacity-50"
                  >
                    <Mic className="w-3.5 h-3.5" />
                    Record Mic
                  </button>
                ) : (
                  <div className="flex items-center gap-3">
                    <div className="w-40 h-9 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2 py-1 flex items-center overflow-hidden">
                      <svg
                        viewBox={'0 0 ' + Math.max(1, Math.min(64, liveWaveformPeaks.length)) + ' 100'}
                        preserveAspectRatio="none"
                        className="w-full h-full"
                      >
                        {liveWaveformPeaks.slice(-64).map((peak, idx) => {
                          const barH = Math.max(6, Math.min(96, peak * 96));
                          const y = (100 - barH) / 2;
                          return (
                            <rect
                              key={idx}
                              x={idx}
                              y={y}
                              width={0.72}
                              height={barH}
                              rx={0.2}
                              fill="#fb7185"
                            />
                          );
                        })}
                      </svg>
                    </div>
                    <button
                      type="button"
                      onClick={stopPartRecording}
                      className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 text-black text-xs font-semibold cursor-pointer hover:bg-amber-400"
                    >
                      <Square className="w-3.5 h-3.5" />
                      Stop ({recordSeconds}s) • Level {micLevel}%
                    </button>
                  </div>
                )}

                <label
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-semibold cursor-pointer hover:opacity-80"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                >
                  {uploadingPartId === part.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  {uploadingPartId === part.id ? (
                    <span className="flex items-center gap-2">
                      <span>Uploading... {uploadProgress}%</span>
                      <span
                        role="progressbar"
                        aria-valuenow={uploadProgress}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="w-16 h-1.5 rounded-full bg-black/20 overflow-hidden inline-block"
                      >
                        <span
                          className="block h-full bg-amber-400 transition-all duration-150"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </span>
                    </span>
                  ) : (
                    'Upload Audio File'
                  )}
                  <input
                    type="file"
                    accept="audio/*"
                    disabled={isRecording || uploadingPartId === part.id}
                    onChange={(e) => handleFileSelect(part, e)}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {myDraftTakes.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-semibold">Your Draft &amp; Submitted Takes on {part.name}</div>
                {myDraftTakes.map((t) => (
                  <div
                    key={t.id}
                    className="p-3 rounded-lg border flex flex-wrap items-center justify-between gap-3 text-xs"
                    style={{
                      backgroundColor: 'var(--bg-surface)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="space-y-0.5">
                      <div className="font-semibold flex items-center gap-2">
                        <span>
                          Bar {t.start_bar} ({(t.start_offset_ms ?? 0) > 0 ? `+${t.start_offset_ms}` : (t.start_offset_ms ?? 0)}ms) • {t.duration_seconds.toFixed(1)}s
                        </span>
                        <span
                          className="px-2 py-0.5 rounded text-[10px] uppercase border"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {t.status}
                        </span>
                      </div>
                      {t.rejection_reason && <div className="text-red-400">Owner feedback: {t.rejection_reason}</div>}
                      {t.failure_reason && <div className="text-red-400">{t.failure_reason}</div>}
                    </div>

                    <div className="flex items-center gap-2">
                      <div className="flex items-center gap-1 mr-1">
                        <button
                          type="button"
                          onClick={() => handleNudgeTake(t, -10)}
                          title="Nudge take 10ms earlier"
                          className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          -10ms
                        </button>
                        <button
                          type="button"
                          onClick={() => handleNudgeTake(t, 10)}
                          title="Nudge take 10ms later"
                          className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer"
                          style={{ borderColor: "var(--border-subtle)" }}
                        >
                          +10ms
                        </button>
                        <button type="button" onClick={() => handleTrimTake(t, 'start', 250)} className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer" style={{ borderColor: "var(--border-subtle)" }}>
                          In +0.25s
                        </button>
                        <button type="button" onClick={() => handleTrimTake(t, 'end', -250)} className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer" style={{ borderColor: "var(--border-subtle)" }}>
                          Out -0.25s
                        </button>
                        {(t.trim_start_ms || t.trim_end_ms) ? (
                          <button type="button" onClick={async () => {
                            const res = await apiFetch<{ take: Take }>(`/songs/${song.id}/takes/${t.id}/trim/`, { method: 'PATCH', body: JSON.stringify({ trim_start_ms: 0, trim_end_ms: null }) });
                            setTakes((prev) => prev.map((x) => (x.id === t.id ? res.take : x)));
                          }} className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer" style={{ borderColor: "var(--border-subtle)" }}>
                            Reset Trim
                          </button>
                        ) : null}
                        <button type="button" onClick={() => handleSplitTakeAtPlayhead(t)} className="px-2 py-1 rounded border font-mono text-[11px] hover:bg-white/10 cursor-pointer" style={{ borderColor: "var(--border-subtle)" }}>
                          Split @ Playhead
                        </button>
                      </div>
                      {t.status === 'RECORDED' && !isOwner && (
                        <button
                          type="button"
                          onClick={() => {
                            setProposingTakeId(t.id);
                            setProposalNote('');
                          }}
                          className="flex items-center gap-1 px-3 py-1.5 rounded text-xs font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
                        >
                          <Send className="w-3 h-3" />
                          Propose to Owner
                        </button>
                      )}

                      {t.status === 'RECORDED' && isOwner && (
                        <button
                          type="button"
                          disabled={submittingAction}
                          onClick={() => handleAcceptTake(t)}
                          className="flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-600 text-white text-xs font-semibold cursor-pointer hover:bg-emerald-500"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Publish to Song
                        </button>
                      )}

                      {t.status === 'PROPOSED' && (
                        <span className="flex items-center gap-1 text-amber-400 font-medium">
                          <Clock className="w-3.5 h-3.5" />
                          Awaiting Owner Review
                        </span>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeleteTake(t.id)}
                        title="Discard take"
                        className="p-1.5 rounded border text-red-400 hover:bg-red-950/40 cursor-pointer"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {proposingTakeId === t.id && (
                      <div className="w-full pt-2 border-t flex gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
                        <input
                          type="text"
                          placeholder="Optional note for the song owner..."
                          value={proposalNote}
                          onChange={(e) => setProposalNote(e.target.value)}
                          className="flex-1 px-3 py-1.5 rounded border text-xs"
                          style={{
                            backgroundColor: 'var(--bg-subtle)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--text-primary)',
                          }}
                        />
                        <button
                          type="button"
                          disabled={submittingAction}
                          onClick={() => handleProposeTake(t.id)}
                          className="px-3 py-1.5 rounded text-xs font-semibold cursor-pointer"
                          style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
                        >
                          Submit Proposal
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })()}
      <Sprint3StudioPanel song={song} takes={takes} playheadSec={playheadSec} onSeekSec={(sec) => { setPlayheadSec(sec); if (engineRef.current && isPlaying) { engineRef.current.stop(); setIsPlaying(false); } }} />
    </div>
  );
}
                      


