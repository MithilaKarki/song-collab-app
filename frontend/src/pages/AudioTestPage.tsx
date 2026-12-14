import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Mic, ShieldCheck, Square, Volume2 } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function AudioTestPage() {
  const { config } = useAuth();
  const maxSeconds = config?.test_recording_max_seconds ?? 30;

  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState('');
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [error, setError] = useState('');

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);

  async function refreshDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    const all = await navigator.mediaDevices.enumerateDevices();
    const inputs = all.filter((d) => d.kind === 'audioinput' && d.deviceId);
    setDevices(inputs);
    if (inputs.length > 0 && !selectedDeviceId) {
      setSelectedDeviceId(inputs[0].deviceId);
    }
  }

  useEffect(() => {
    refreshDevices().catch(() => {});
    return () => stopEverything();
  }, []);

  function stopEverything() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
    }
    if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
      audioCtxRef.current.close().catch(() => {});
    }
    setRecording(false);
    setLevel(0);
  }

  async function startRecording() {
    setError('');
    setAudioUrl(null);
    setSeconds(0);

    try {
      const audioConstraints: MediaTrackConstraints = {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      };
      if (selectedDeviceId) {
        audioConstraints.deviceId = { ideal: selectedDeviceId };
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      streamRef.current = stream;

      await refreshDevices();

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audioCtx = new AudioCtx();
      await audioCtx.resume();
      audioCtxRef.current = audioCtx;

      const source = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const timeData = new Uint8Array(analyser.fftSize);

      const updateMeter = () => {
        analyser.getByteTimeDomainData(timeData);
        let sumSquares = 0;
        for (let i = 0; i < timeData.length; i++) {
          const normalized = (timeData[i] - 128) / 128;
          sumSquares += normalized * normalized;
        }
        const rms = Math.sqrt(sumSquares / timeData.length);
        setLevel(Math.min(100, Math.round(rms * 350)));
        rafRef.current = requestAnimationFrame(updateMeter);
      };
      updateMeter();

      const chunks: BlobPart[] = [];
      const preferredMime = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4;codecs=mp4a.40.2',
        'audio/mp4',
      ].find((type) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type));

      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        const finalMime = recorder.mimeType || preferredMime || 'audio/mp4';
        const blob = new Blob(chunks, { type: finalMime });
        setAudioUrl(URL.createObjectURL(blob));
      };

      recorder.start();
      setRecording(true);

      timerRef.current = window.setInterval(() => {
        setSeconds((prev) => {
          if (prev + 1 >= maxSeconds) {
            stopEverything();
            return maxSeconds;
          }
          return prev + 1;
        });
      }, 1000);
    } catch {
      setError('Could not access the microphone. Please check browser microphone permissions.');
    }
  }

  return (
    <div className="mx-auto max-w-2xl px-6 py-9 space-y-6">
      <Link
        to="/dashboard"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#8E95A5] hover:text-[#F4F5F7] transition-colors"
      >
        <ArrowLeft className="w-3.5 h-3.5" />
        Back to Studio
      </Link>

      <div className="rounded-xl border border-white/[0.08] bg-[#12141B] p-6 sm:p-7 space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/[0.07] pb-5">
          <div>
            <h1 className="font-display text-2xl font-semibold tracking-tight text-[#F4F5F7] flex items-center gap-2.5">
              <Mic className="w-5 h-5 text-amber-400" />
              <span>Browser Audio &amp; Mic Check</span>
            </h1>
            <p className="text-xs text-[#8E95A5] mt-1.5 max-w-lg">
              Verify your input signal and record a {maxSeconds}-second dry test clip before tracking in a session.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-mono text-[11px] text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5" />
            Raw Capture Mode
          </span>
        </div>

        {error && (
          <div className="rounded-lg border border-red-500/30 bg-red-950/50 p-3 text-xs text-red-200">
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium text-[#D1D5DF] mb-1.5">
            Input Microphone
          </label>
          <select
            value={selectedDeviceId}
            disabled={recording}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="w-full px-3 py-2.5 rounded-lg border text-sm"
          >
            <option value="">System Default Microphone</option>
            {devices.map((d, i) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || `Microphone ${i + 1}`}
              </option>
            ))}
          </select>
        </div>

        {/* Live Input Level Meter */}
        <div className="rounded-xl border border-white/[0.07] bg-[#0B0C11] p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-[#D1D5DF]">
              <Volume2 className="w-3.5 h-3.5 text-amber-400" />
              Live Input Signal
            </span>
            <span className="font-mono text-[#8E95A5] tabular-nums">
              {level}% · {seconds}s / {maxSeconds}s
            </span>
          </div>
          <div className="w-full h-3 rounded-full overflow-hidden bg-white/[0.07]">
            <div
              className="h-full transition-all duration-75 rounded-full"
              style={{
                width: `${level}%`,
                backgroundColor: level > 82 ? '#EF4444' : level > 60 ? '#F59E0B' : '#22C55E',
              }}
            />
          </div>
          <div className="flex flex-wrap gap-3 pt-1 text-[11px] text-[#8E95A5]">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Echo Cancellation: Off
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Noise Suppression: Off
            </span>
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3 text-emerald-400" /> Auto Gain: Off
            </span>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {!recording ? (
            <button
              type="button"
              onClick={startRecording}
              className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-4 py-2.5 text-xs font-semibold text-[#0A0B0E] hover:bg-amber-400 transition-colors cursor-pointer"
            >
              <Mic className="w-4 h-4" />
              Start Test Recording
            </button>
          ) : (
            <button
              type="button"
              onClick={stopEverything}
              className="inline-flex items-center gap-2 rounded-lg bg-red-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-red-500 transition-colors cursor-pointer"
            >
              <Square className="w-4 h-4" />
              Stop Recording ({seconds}s)
            </button>
          )}
        </div>

        {audioUrl && (
          <div className="pt-5 border-t border-white/[0.08] space-y-2.5">
            <div className="text-xs font-semibold text-[#F4F5F7]">Local Test Playback</div>
            <audio controls src={audioUrl} className="w-full" />
          </div>
        )}
      </div>
    </div>
  );
}
