import { apiFetch } from './api';
import type { Take, TakeUploadInitResponse } from '../types/songsync';

/**
 * Computes the exact duration of 1 bar (in seconds) from tempo (BPM) and time signature.
 * Examples:
 * - 120 BPM in 4/4 -> 4 * (60/120) = 2.0s per bar
 * - 120 BPM in 6/8 -> 6 * (60/120 * 0.5) = 1.5s per bar
 */
export function getSecondsPerBar(tempo: number, timeSignature: string): number {
  const [numStr, denStr] = timeSignature.split('/');
  const numerator = Number(numStr) || 4;
  const denominator = Number(denStr) || 4;
  const quarterNoteSeconds = 60 / Math.max(20, tempo);
  const beatSeconds = quarterNoteSeconds * (4 / denominator);
  return numerator * beatSeconds;
}

export function barToSeconds(startBar: number, tempo: number, timeSignature: string): number {
  const zeroIndexedBar = Math.max(0, startBar - 1);
  return zeroIndexedBar * getSecondsPerBar(tempo, timeSignature);
}

export function secondsToBarFloat(seconds: number, tempo: number, timeSignature: string): number {
  const spb = getSecondsPerBar(tempo, timeSignature);
  return 1 + Math.max(0, seconds) / spb;
}

export function formatTimecode(seconds: number): string {
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = Math.floor(clamped % 60);
  const tenths = Math.floor((clamped - Math.floor(clamped)) * 10);
  return `${mins}:${secs.toString().padStart(2, '0')}.${tenths}`;
}

export interface TrackScheduleItem {
  takeId: string;
  partId: string;
  audioUrl: string;
  startBar: number;
  startOffsetMs?: number;
  trimStartMs?: number;
  trimEndMs?: number | null;
  muted: boolean;
}

/**
 * Multi-track sample-accurate Web Audio playback engine.
 * Decodes each track into an AudioBuffer and starts all unmuted tracks
 * against a single shared AudioContext hardware timestamp.
 */
export class MultiTrackAudioEngine {
  private ctx: AudioContext | null = null;
  private bufferCache = new Map<string, AudioBuffer>();
  private trackVolumes = new Map<string, number>();
  private activeNodes: { source: AudioBufferSourceNode; gain: GainNode; partId: string }[] = [];
  private isPlaying = false;
  private startedAtCtxTime = 0;
  private startOffsetSec = 0;
  private tempo = 120;
  private timeSignature = '4/4';
  private loopRangeSec: { startSec: number; endSec: number } | null = null;
  private loopTimerId: number | null = null;
  private endedTimerId: number | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    return this.ctx;
  }

  async loadBuffer(takeId: string, audioUrl: string): Promise<AudioBuffer> {
    const cached = this.bufferCache.get(takeId);
    if (cached) return cached;

    const ctx = this.ensureContext();
    const res = await fetch(audioUrl);
    if (!res.ok) {
      throw new Error(`Failed to fetch audio track (${res.status})`);
    }
    const arrayBuf = await res.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf);
    this.bufferCache.set(takeId, decoded);
    return decoded;
  }

  getCurrentTime(): number {
    if (!this.isPlaying || !this.ctx) {
      return this.startOffsetSec;
    }
    const rawSec = this.startOffsetSec + Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
    if (this.loopRangeSec && this.loopRangeSec.endSec > this.loopRangeSec.startSec) {
      const { startSec, endSec } = this.loopRangeSec;
      const loopLen = endSec - startSec;
      if (rawSec >= startSec) {
        return startSec + ((rawSec - startSec) % loopLen);
      }
    }
    return rawSec;
  }

  getPlaying(): boolean {
    return this.isPlaying;
  }

  isAudioSuspended(): boolean {
    return Boolean(this.ctx && this.ctx.state === 'suspended');
  }

  async unlockAudio(): Promise<boolean> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    return ctx.state === 'running';
  }

  private clearTimers() {
    if (this.loopTimerId !== null) {
      window.clearTimeout(this.loopTimerId);
      this.loopTimerId = null;
    }
    if (this.endedTimerId !== null) {
      window.clearTimeout(this.endedTimerId);
      this.endedTimerId = null;
    }
  }

  stop(resetToSec?: number) {
    this.clearTimers();
    for (const node of this.activeNodes) {
      try {
        node.source.stop();
        node.source.disconnect();
        node.gain.disconnect();
      } catch {
        // Already ended
      }
    }
    this.activeNodes = [];
    if (this.isPlaying) {
      this.startOffsetSec = resetToSec !== undefined ? resetToSec : this.getCurrentTime();
    } else if (resetToSec !== undefined) {
      this.startOffsetSec = resetToSec;
    }
    this.isPlaying = false;
  }

  setTrackVolume(partId: string, volume: number) {
    const clamped = Math.max(0, Math.min(1, volume));
    this.trackVolumes.set(partId, clamped);
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const node of this.activeNodes) {
      if (node.partId === partId) {
        node.gain.gain.setTargetAtTime(clamped, now, 0.015);
      }
    }
  }

  updateMutes(mutedPartIds: Set<string>) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    for (const node of this.activeNodes) {
      const vol = mutedPartIds.has(node.partId) ? 0 : (this.trackVolumes.get(node.partId) ?? 1);
      node.gain.gain.setTargetAtTime(vol, now, 0.015);
    }
  }

  private scheduleSegment(
    ctx: AudioContext,
    loaded: { track: TrackScheduleItem; buffer: AudioBuffer }[],
    anchorCtxTime: number,
    fromTimelineSec: number,
    toTimelineSec?: number
  ): number {
    let maxEndTimelineSec = fromTimelineSec;

    for (const { track, buffer } of loaded) {
      const trimStartSec = Math.max(0, (track.trimStartMs ?? 0) / 1000);
      const rawTrimEndSec = track.trimEndMs != null ? Math.min(buffer.duration, track.trimEndMs / 1000) : buffer.duration;
      const playableDur = Math.max(0.05, rawTrimEndSec - trimStartSec);
      const trackStartSec = Math.max(0, barToSeconds(track.startBar, this.tempo, this.timeSignature) + (track.startOffsetMs ?? 0) / 1000);
      const trackEndSec = trackStartSec + playableDur;
      if (trackEndSec > maxEndTimelineSec) {
        maxEndTimelineSec = trackEndSec;
      }

      if (fromTimelineSec >= trackEndSec) continue;
      if (toTimelineSec !== undefined && toTimelineSec <= trackStartSec) continue;

      const effectiveEndSec =
        toTimelineSec !== undefined ? Math.min(trackEndSec, toTimelineSec) : trackEndSec;
      if (effectiveEndSec <= fromTimelineSec) continue;

      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const gain = ctx.createGain();
      gain.gain.value = track.muted ? 0 : (this.trackVolumes.get(track.partId) ?? 1);

      source.connect(gain);
      gain.connect(ctx.destination);

      if (fromTimelineSec <= trackStartSec) {
        const delay = trackStartSec - fromTimelineSec;
        const playDur = effectiveEndSec - trackStartSec;
        source.start(anchorCtxTime + delay, trimStartSec, playDur);
      } else {
        const bufferOffset = trimStartSec + (fromTimelineSec - trackStartSec);
        const playDur = effectiveEndSec - fromTimelineSec;
        source.start(anchorCtxTime, bufferOffset, playDur);
      }

      source.onended = () => {
        this.activeNodes = this.activeNodes.filter((n) => n.source !== source);
      };

      this.activeNodes.push({ source, gain, partId: track.partId });
    }

    return maxEndTimelineSec;
  }

  async play(
    tracks: TrackScheduleItem[],
    offsetSec: number,
    tempo: number,
    timeSignature: string,
    onEnded?: () => void,
    loopRangeSec: { startSec: number; endSec: number } | null = null
  ) {
    this.stop();
    this.tempo = tempo;
    this.timeSignature = timeSignature;
    this.loopRangeSec =
      loopRangeSec && loopRangeSec.endSec > loopRangeSec.startSec ? loopRangeSec : null;

    const playable = tracks.filter((t) => Boolean(t.audioUrl));
    if (playable.length === 0) {
      this.startOffsetSec = offsetSec;
      return;
    }

    const ctx = this.ensureContext();
    await ctx.resume();

    const loaded = await Promise.all(
      playable.map(async (track) => ({
        track,
        buffer: await this.loadBuffer(track.takeId, track.audioUrl),
      }))
    );

    const scheduleAnchor = ctx.currentTime + 0.05;

    if (this.loopRangeSec) {
      const { startSec: loopStart, endSec: loopEnd } = this.loopRangeSec;
      const loopLen = loopEnd - loopStart;
      const effectiveOffset =
        offsetSec >= loopStart && offsetSec < loopEnd ? offsetSec : loopStart;

      const firstPassDur = loopEnd - effectiveOffset;
      this.scheduleSegment(ctx, loaded, scheduleAnchor, effectiveOffset, loopEnd);

      let nextBoundaryCtxTime = scheduleAnchor + firstPassDur;
      this.scheduleSegment(ctx, loaded, nextBoundaryCtxTime, loopStart, loopEnd);
      nextBoundaryCtxTime += loopLen;

      this.startedAtCtxTime = scheduleAnchor;
      this.startOffsetSec = effectiveOffset;
      this.isPlaying = true;

      const scheduleLookahead = () => {
        if (!this.isPlaying || !this.ctx || !this.loopRangeSec) return;
        while (nextBoundaryCtxTime < this.ctx.currentTime + loopLen + 0.25) {
          this.scheduleSegment(this.ctx, loaded, nextBoundaryCtxTime, loopStart, loopEnd);
          nextBoundaryCtxTime += loopLen;
        }
        const msUntilNextCheck = Math.max(40, Math.min(250, (loopLen * 1000) / 3));
        this.loopTimerId = window.setTimeout(scheduleLookahead, msUntilNextCheck);
      };
      this.loopTimerId = window.setTimeout(
        scheduleLookahead,
        Math.max(40, Math.min(250, (firstPassDur * 1000) / 2))
      );
      return;
    }

    const maxEndTimelineSec = this.scheduleSegment(ctx, loaded, scheduleAnchor, offsetSec);

    this.startedAtCtxTime = scheduleAnchor;
    this.startOffsetSec = offsetSec;
    this.isPlaying = true;

    const totalRemainingMs = Math.max(0, (maxEndTimelineSec - offsetSec) * 1000) + 120;
    this.endedTimerId = window.setTimeout(() => {
      if (this.isPlaying && this.getCurrentTime() >= maxEndTimelineSec - 0.05) {
        this.stop(0);
        onEnded?.();
      }
    }, totalRemainingMs);
  }

  dispose() {
    this.stop(0);
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => {});
    }
  }
}

/**
 * Uploads an audio Blob or File directly to MinIO/SeaweedFS via presigned S3 PUT URL,
 * then triggers backend Celery transcoding + waveform peak extraction.
 */
export async function uploadTakeFile(
  songId: string,
  partId: string,
  fileOrBlob: File | Blob,
  filename: string,
  startBar: number,
  onProgress?: (pct: number) => void,
  startOffsetMs: number = 0
): Promise<Take> {
  const contentType = fileOrBlob.type || 'application/octet-stream';

  const initAndPut = async (): Promise<TakeUploadInitResponse> => {
    onProgress?.(10);
    const init = await apiFetch<TakeUploadInitResponse>(
      `/songs/${songId}/parts/${partId}/takes/upload-init/`,
      {
        method: 'POST',
        body: JSON.stringify({
          filename,
          content_type: contentType,
          file_size_bytes: fileOrBlob.size,
          start_bar: Math.max(1, Math.floor(startBar)),
          start_offset_ms: Math.round(startOffsetMs / 10) * 10,
        }),
      }
    );

    onProgress?.(35);
    const s3Response = await fetch(init.upload_url, {
      method: 'PUT',
      headers: {
        'Content-Type': contentType,
        ...(init.required_headers || {}),
      },
      body: fileOrBlob,
    });

    if (!s3Response.ok) {
      const err = new Error(`Direct audio storage upload failed (${s3Response.status}).`) as Error & { status?: number };
      err.status = s3Response.status;
      throw err;
    }

    onProgress?.(85);
    return init;
  };

  let init: TakeUploadInitResponse;
  try {
    init = await initAndPut();
  } catch (err) {
    if ((err as { status?: number })?.status === 403) {
      init = await initAndPut();
    } else {
      throw err;
    }
  }

  const completed = await apiFetch<{ take: Take }>(
    `/songs/${songId}/takes/${init.take.id}/upload-complete/`,
    { method: 'POST' }
  );

  return completed.take;
}
