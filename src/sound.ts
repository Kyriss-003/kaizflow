export type ChimeKind = "start" | "stop" | "complete" | "cancel";

/**
 * Plays a short, soft Web Audio API cue with zero external asset files.
 * Works offline in Tauri WebView2 and standard browsers; maps directly to
 * native ToneGenerator / AudioTrack cues on Android.
 */
export function playChime(kind: ChimeKind, volume: number): void {
  const safeVolume = Math.min(1, Math.max(0, volume));
  if (safeVolume <= 0.001) return;

  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;

    const ctx = new Ctx();
    const peak = 0.11 * safeVolume;

    const notes: Array<{ freq: number; delay: number; dur: number; type?: OscillatorType }> =
      kind === "start"
        ? [{ freq: 523.25, delay: 0, dur: 0.11 }, { freq: 659.25, delay: 0.055, dur: 0.13 }]
        : kind === "stop"
          ? [{ freq: 587.33, delay: 0, dur: 0.1 }, { freq: 440, delay: 0.055, dur: 0.13 }]
          : kind === "cancel"
            ? [{ freq: 311.13, delay: 0, dur: 0.12, type: "triangle" }]
            : [
                { freq: 659.25, delay: 0, dur: 0.09 },
                { freq: 880, delay: 0.07, dur: 0.15 },
              ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type ?? "sine";
      osc.frequency.value = note.freq;
      const start = ctx.currentTime + note.delay;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(peak, start + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + note.dur);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + note.dur + 0.02);
    }

    void ctx.resume();
    window.setTimeout(() => void ctx.close().catch(() => undefined), 650);
  } catch {
    // Audio cues are best-effort.
  }
}

/**
 * Best-effort pause of HTML media elements in the current webview window.
 * On native Windows/Android hosts, the same `autoPauseMedia` preference
 * flag drives SMTC / AudioManager focus handling.
 */
export function pauseInWindowMedia(): () => void {
  const paused: HTMLMediaElement[] = [];
  try {
    const media = document.querySelectorAll("audio, video");
    media.forEach((el) => {
      const m = el as HTMLMediaElement;
      if (!m.paused && !m.ended) {
        m.pause();
        paused.push(m);
      }
    });
  } catch {
    // Best-effort only.
  }
  return () => {
    for (const m of paused) {
      void m.play().catch(() => undefined);
    }
  };
}
