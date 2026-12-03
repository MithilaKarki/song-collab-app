import { useEffect, useRef, useState } from 'react';
import { Mic, Square, Volume2 } from 'lucide-react';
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

      // Request mic inside user click gesture (required by Safari)
      const stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      streamRef.current = stream;

      // Refresh device labels now that permission has been granted
      await refreshDevices();

      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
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

      // Start without timeslice for maximum Safari compatibility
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
    <div className="max-w-xl mx-auto px-6 py-10">
      <div
        className="rounded-xl border p-6 shadow-sm space-y-6"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
      >
        <div>
          <h1 className="text-xl font-bold flex items-center gap-2">
            <Mic className="w-5 h-5" style={{ color: 'var(--accent-primary)' }} />
            Browser Audio &amp; Mic Check
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--text-secondary)' }}>
            Test your microphone input level and record a {maxSeconds}-second raw clip before
            joining a session.
          </p>
        </div>

        {error && (
          <div className="p-3 rounded-lg text-sm bg-red-950/60 text-red-300 border border-red-800">
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-medium mb-1">Input Microphone</label>
          <select
            value={selectedDeviceId}
            disabled={recording}
            onChange={(e) => setSelectedDeviceId(e.target.value)}
            className="w-full px-3 py-2 rounded-lg border text-sm"
            style={{ borderColor: 'var(--border-subtle)' }}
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
        <div className="space-y-1.5">
          <div className="flex justify-between text-xs" style={{ color: 'var(--text-secondary)' }}>
            <span className="flex items-center gap-1">
              <Volume2 className="w-3.5 h-3.5" /> Live Input Level
            </span>
            <span>
              {seconds}s / {maxSeconds}s
            </span>
          </div>
          <div
            className="w-full h-3 rounded-full overflow-hidden"
            style={{ backgroundColor: 'var(--bg-subtle)' }}
          >
            <div
              className="h-full transition-all duration-75"
              style={{
                width: `${level}%`,
                backgroundColor: level > 80 ? 'var(--danger)' : 'var(--success)',
              }}
            />
          </div>
        </div>

        <div className="flex gap-3">
          {!recording ? (
            <button
              type="button"
              onClick={startRecording}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold cursor-pointer"
              style={{ backgroundColor: 'var(--accent-primary)', color: 'var(--accent-text)' }}
            >
              <Mic className="w-4 h-4" />
              Start Test Recording
            </button>
          ) : (
            <button
              type="button"
              onClick={stopEverything}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-semibold bg-red-600 text-white cursor-pointer"
            >
              <Square className="w-4 h-4" />
              Stop Recording
            </button>
          )}
        </div>

        {audioUrl && (
          <div className="pt-4 border-t space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
            <div className="text-xs font-semibold">Local Test Playback</div>
            <audio controls src={audioUrl} className="w-full" />
          </div>
        )}
      </div>
    </div>
  );
}
