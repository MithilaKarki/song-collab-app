interface WaveformBarsProps {
  peaks: number[];
  height?: number;
  barColor?: string;
}

export function WaveformBars({
  peaks,
  height = 28,
  barColor = 'rgba(245, 158, 11, 0.45)',
}: WaveformBarsProps) {
  const normalized = peaks.length > 0 ? peaks : Array.from({ length: 48 }, () => 0.14);

  return (
    <div
      className="flex items-center gap-[2px] w-full overflow-hidden"
      style={{ height: `${height}px` }}
      aria-hidden="true"
    >
      {normalized.map((peak, idx) => {
        const clamped = Math.max(0.1, Math.min(1, peak));
        return (
          <span
            key={idx}
            className="flex-1 rounded-full transition-all duration-150"
            style={{
              height: `${Math.round(clamped * 100)}%`,
              backgroundColor: barColor,
              minWidth: '2px',
            }}
          />
        );
      })}
    </div>
  );
}
