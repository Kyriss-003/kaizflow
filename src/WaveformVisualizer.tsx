import { useEffect, useState } from "react";
import { PILL_WAVE_BARS, type WaveformStyle } from "./native";

type WaveformVisualizerProps = {
  style: WaveformStyle;
  level: number;
  tone?: "light" | "dark";
  className?: string;
};

const DOT_WEIGHTS = [0.42, 0.7, 0.92, 1.0, 0.88, 0.65, 0.45];

export default function WaveformVisualizer({
  style,
  level,
  tone = "light",
  className = "",
}: WaveformVisualizerProps) {
  const [phase, setPhase] = useState(0);
  const clamped = Math.min(1, Math.max(0, level));
  const primaryBarClass = tone === "dark" ? "bg-[#1C1B18]" : "bg-white";
  const secondaryBarClass = tone === "dark" ? "bg-[#1C1B18]/45" : "bg-white/60";
  const guideLineClass = tone === "dark" ? "bg-[#1C1B18]/15" : "bg-white/20";
  const strokeColor = tone === "dark" ? "rgba(28,27,24,0.92)" : "rgba(255,255,255,0.95)";

  useEffect(() => {
    if (style !== "wave") return;
    let rafId = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(64, now - last);
      last = now;
      setPhase((p) => (p + dt * 0.011) % (Math.PI * 2));
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [style]);

  if (style === "wave") {
    const width = 92;
    const height = 20;
    const mid = height / 2;
    const amp = 2 + clamped * 6.5;
    const points: string[] = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = t * width;
      const envelope = Math.sin(t * Math.PI);
      const y = mid + Math.sin(t * Math.PI * 3.5 + phase) * amp * envelope;
      points.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`);
    }
    return (
      <svg
        viewBox={`0 0 ${width} ${height}`}
        fill="none"
        className={`h-5 w-[92px] ${className}`}
        aria-hidden="true"
      >
        <path
          d={points.join(" ")}
          stroke={strokeColor}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (style === "mirror") {
    const symmetricWeights = [0.32, 0.55, 0.78, 0.94, 1.0, 0.94, 0.78, 0.55, 0.32];
    return (
      <div className={`relative flex h-5 items-center gap-[3px] ${className}`} aria-hidden="true">
        <span className={`pointer-events-none absolute inset-x-0 top-1/2 h-px -translate-y-1/2 ${guideLineClass}`} />
        {symmetricWeights.map((weight, i) => {
          const halfPct = Math.max(12, Math.min(50, Math.round((0.1 + clamped * 0.42 * weight) * 100)));
          return (
            <span key={i} className="flex h-full w-[3px] flex-col items-center justify-center">
              <span
                style={{ height: `${halfPct}%` }}
                className={`w-full rounded-t-full transition-all duration-75 ${primaryBarClass}`}
              />
              <span
                style={{ height: `${halfPct}%` }}
                className={`w-full rounded-b-full transition-all duration-75 ${secondaryBarClass}`}
              />
            </span>
          );
        })}
      </div>
    );
  }

  if (style === "dots") {
    return (
      <div className={`flex h-5 items-center gap-[5px] ${className}`} aria-hidden="true">
        {DOT_WEIGHTS.map((weight, i) => {
          const sizePx = Math.max(4, Math.min(10, Math.round(4 + clamped * weight * 6.5)));
          const opacity = 0.45 + Math.min(0.55, clamped * weight * 0.7);
          return (
            <span
              key={i}
              style={{
                width: `${Math.min(6, sizePx)}px`,
                height: `${sizePx}px`,
                opacity,
              }}
              className={`rounded-full transition-all duration-75 ${primaryBarClass}`}
            />
          );
        })}
      </div>
    );
  }

  // Default: classic bars (matches original Flow Bar pill appearance)
  return (
    <div className={`flex h-5 items-center gap-[3px] ${className}`} aria-hidden="true">
      {PILL_WAVE_BARS.map((weight, i) => {
        const heightPct = Math.max(22, Math.min(100, Math.round((0.18 + clamped * weight) * 100)));
        return (
          <span
            key={i}
            style={{ height: `${heightPct}%` }}
            className={`w-[2.5px] rounded-full transition-all duration-75 ${primaryBarClass}`}
          />
        );
      })}
    </div>
  );
}
