import { useCallback, useEffect, useRef, useState } from "react";
import { EyeOff, LayoutGrid, Loader2, Mic, Square, X } from "lucide-react";
import {
  PREFERENCES_KEY,
  countWords,
  formatElapsedTimer,
  sanitizePreferences,
  type KaizflowPreferences,
} from "./features";
import {
  LEVEL_GAIN,
  OVERLAY_POSITION_KEY,
  WAVEFORM_STYLE_KEY,
  finishDictation,
  getDictionaryPrompt,
  getSavedMic,
  getSavedPreferences,
  invokeNative,
  isWaveformStyle,
  queryCaptureActive,
  resolveEffectivePillTone,
  type CaptureState,
  type CaptureSummary,
  type LiveSnapshot,
  type PasteResult,
} from "./native";
import { pauseInWindowMedia, playChime } from "./sound";
import WaveformVisualizer from "./WaveformVisualizer";

type Notice = { title: string; detail?: string; isError?: boolean } | null;

const SILENCE_LEVEL_THRESHOLD = 0.06;

export default function App() {
  const [captureState, setCaptureState] = useState<CaptureState>("idle");
  const [hovered, setHovered] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [notice, setNotice] = useState<Notice>(null);
  const [liveText, setLiveText] = useState("");
  const [prefs, setPrefs] = useState<KaizflowPreferences>(getSavedPreferences);
  const [elapsedMs, setElapsedMs] = useState(0);

  const captureStateRef = useRef<CaptureState>("idle");
  const prefsRef = useRef<KaizflowPreferences>(prefs);
  const snapshotRef = useRef<LiveSnapshot | null>(null);
  const snapshotBusyRef = useRef(false);
  const pendingStopRef = useRef(false);
  const pendingCancelRef = useRef(false);
  const hotkeyStartedRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);
  const lastSoundAtRef = useRef(0);
  const resumeMediaRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    captureStateRef.current = captureState;
  }, [captureState]);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  const showNotice = useCallback((title: string, detail?: string, isError = false) => {
    setNotice({ title, detail, isError });
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setNotice(null);
    }, 3500);
  }, []);

  const expanded = hovered || captureState !== "idle";

  useEffect(() => {
    // The live-preview box shares the notice hit-zone: without this bit
    // the native worker passes clicks through the preview (S-11).
    const mode = (expanded ? 1 : 0) | (notice || liveText ? 4 : 0);
    void invokeNative("set_overlay_mode", { mode }).catch((error: unknown) =>
      console.warn("Could not update overlay mode", error),
    );
  }, [expanded, notice, liveText]);

  const resumePausedMedia = useCallback(() => {
    if (resumeMediaRef.current) {
      resumeMediaRef.current();
      resumeMediaRef.current = null;
    }
  }, []);

  const startDictation = useCallback(async () => {
    if (captureStateRef.current !== "idle") return;
    captureStateRef.current = "starting";
    setCaptureState("starting");
    setAudioLevel(0);
    setLiveText("");
    setElapsedMs(0);
    snapshotRef.current = null;
    pendingStopRef.current = false;
    pendingCancelRef.current = false;
    try {
      if (prefsRef.current.autoPauseMedia) {
        resumeMediaRef.current = pauseInWindowMedia();
      }
      const mic = getSavedMic();
      await invokeNative("start_capture", {
        deviceIndex: mic.index,
        expectedDeviceName: mic.name,
      });
      if (pendingCancelRef.current) {
        pendingCancelRef.current = false;
        pendingStopRef.current = false;
        await invokeNative<CaptureSummary>("stop_capture").catch(() => undefined);
        resumePausedMedia();
        captureStateRef.current = "idle";
        setCaptureState("idle");
        if (prefsRef.current.chimesEnabled) {
          playChime("cancel", prefsRef.current.chimeVolume);
        }
        showNotice("Dictation cancelled");
        return;
      }
      lastSoundAtRef.current = Date.now();
      captureStateRef.current = "listening";
      setCaptureState("listening");
      if (prefsRef.current.chimesEnabled) {
        playChime("start", prefsRef.current.chimeVolume);
      }
      if (pendingStopRef.current) {
        pendingStopRef.current = false;
        await stopDictationRef.current?.();
      }
    } catch (err) {
      resumePausedMedia();
      const message = err instanceof Error ? err.message : undefined;
      pendingStopRef.current = false;
      pendingCancelRef.current = false;
      if (await queryCaptureActive()) {
        captureStateRef.current = "listening";
        setCaptureState("listening");
      } else {
        captureStateRef.current = "idle";
        setCaptureState("idle");
        showNotice("Mic unavailable", message, true);
      }
    }
  }, [showNotice, resumePausedMedia]);

  const cancelDictation = useCallback(async () => {
    hotkeyStartedRef.current = false;
    pendingStopRef.current = false;
    if (captureStateRef.current === "starting") {
      pendingCancelRef.current = true;
      return;
    }
    if (captureStateRef.current !== "listening") return;
    captureStateRef.current = "stopping";
    setCaptureState("stopping");
    setAudioLevel(0);
    try {
      await invokeNative<CaptureSummary>("stop_capture").catch(() => undefined);
      if (prefsRef.current.chimesEnabled) {
        playChime("cancel", prefsRef.current.chimeVolume);
      }
      showNotice("Dictation cancelled");
    } finally {
      resumePausedMedia();
      snapshotRef.current = null;
      setLiveText("");
      setElapsedMs(0);
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [showNotice, resumePausedMedia]);

  const stopDictation = useCallback(async () => {
    hotkeyStartedRef.current = false;
    if (captureStateRef.current === "starting") {
      pendingStopRef.current = true;
      return;
    }
    if (captureStateRef.current !== "listening") return;
    captureStateRef.current = "stopping";
    setCaptureState("stopping");
    setAudioLevel(0);
    if (prefsRef.current.chimesEnabled) {
      playChime("stop", prefsRef.current.chimeVolume);
    }
    try {
      const summary = await invokeNative<CaptureSummary>("stop_capture");
      setCaptureState("processing");
      const currentPrefs = prefsRef.current;
      const transcript = await finishDictation(summary, snapshotRef.current, getDictionaryPrompt(), {
        preferences: currentPrefs,
      });
      const paste = await invokeNative<PasteResult>("insert_last_transcript", { id: transcript.id }).catch(
        (error: unknown) => {
          console.warn("Could not insert transcript", error);
          return null;
        },
      );
      if (currentPrefs.incognitoMode) {
        void invokeNative("delete_transcript", { id: transcript.id }).catch((error: unknown) =>
          console.warn("Could not remove incognito transcript", error),
        );
      }
      if (currentPrefs.chimesEnabled) {
        playChime("complete", currentPrefs.chimeVolume);
      }
      const snippet = transcript.text.slice(0, 72) + (transcript.text.length > 72 ? "…" : "");
      if (paste === null) {
        showNotice("Transcribed — could not paste or copy", snippet, true);
      } else {
        const prefix = currentPrefs.incognitoMode ? " (not saved)" : "";
        showNotice((paste.inserted ? "Pasted" : "Copied to clipboard") + prefix, snippet);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      if (await queryCaptureActive()) {
        if (message) showNotice("Transcription failed", message, true);
      } else {
        console.warn("Stop/transcribe failed after capture already ended", err);
      }
    } finally {
      resumePausedMedia();
      snapshotRef.current = null;
      setLiveText("");
      setElapsedMs(0);
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [showNotice, resumePausedMedia]);

  const stopDictationRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/immutability
    stopDictationRef.current = stopDictation;
  }, [stopDictation]);

  const handleToggleDictation = useCallback(async () => {
    if (captureStateRef.current === "idle") {
      await startDictation();
    } else if (captureStateRef.current === "listening") {
      await stopDictation();
    }
  }, [startDictation, stopDictation]);

  // Live timer & optional hands-free silence auto-stop while listening.
  useEffect(() => {
    if (captureState !== "listening") return;
    const startedAt = Date.now();
    lastSoundAtRef.current = startedAt;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setElapsedMs(now - startedAt);
      const timeoutSec = prefsRef.current.silenceTimeoutSec;
      if (timeoutSec > 0 && now - startedAt > 1200 && now - lastSoundAtRef.current >= timeoutSec * 1000) {
        void stopDictationRef.current?.();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [captureState]);

  // Cancel key (Esc) while listening or starting.
  useEffect(() => {
    if (!prefs.cancelKeyEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (captureStateRef.current === "listening" || captureStateRef.current === "starting")) {
        event.preventDefault();
        void cancelDictation();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prefs.cancelKeyEnabled, cancelDictation]);

  // Live preview: transcribe the in-progress recording every few seconds
  // while listening so text appears before the user stops speaking.
  useEffect(() => {
    if (captureState !== "listening") return;
    const timer = window.setInterval(() => {
      if (snapshotBusyRef.current) return;
      snapshotBusyRef.current = true;
      invokeNative<{ text: string; samples: number }>("transcribe_live_snapshot", {
        prompt: getDictionaryPrompt(),
      })
        .then((snapshot) => {
          if (snapshot.text.trim().length > 0) {
            snapshotRef.current = { text: snapshot.text, samples: snapshot.samples, at: Date.now() };
            setLiveText(snapshot.text);
            void import("@tauri-apps/api/event")
              .then(({ emit }) => emit("live-preview", snapshot))
              .catch((error: unknown) => console.warn("Could not broadcast live preview", error));
          }
        })
        .catch((error: unknown) => console.warn("Live snapshot failed", error))
        .finally(() => {
          snapshotBusyRef.current = false;
        });
    }, 2500);
    return () => window.clearInterval(timer);
  }, [captureState]);

  useEffect(() => {
    let unlistenStart: (() => void) | undefined;
    let unlistenStop: (() => void) | undefined;
    let unlistenLevel: (() => void) | undefined;
    let unlistenCaptureStatus: (() => void) | undefined;
    let unlistenWaveformStyle: (() => void) | undefined;
    let unlistenPreferences: (() => void) | undefined;

    const handleStorage = (event: StorageEvent) => {
      if (event.key === PREFERENCES_KEY && event.newValue) {
        try {
          setPrefs(sanitizePreferences(JSON.parse(event.newValue)));
        } catch {
          // Ignore malformed storage payload.
        }
      } else if (event.key === WAVEFORM_STYLE_KEY && isWaveformStyle(event.newValue)) {
        const nextStyle = event.newValue;
        setPrefs((prev) => ({ ...prev, waveformStyle: nextStyle }));
      }
    };
    window.addEventListener("storage", handleStorage);

    const setupListeners = async () => {
      const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
      if (!runtimeWindow.__TAURI_INTERNALS__) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlistenStart = await listen("dictation-start", () => {
          if (prefsRef.current.dictationMode === "toggle") {
            if (captureStateRef.current === "idle") {
              void startDictation();
            } else if (captureStateRef.current === "listening") {
              void stopDictation();
            }
            return;
          }
          // Push-to-talk mode (default).
          if (captureStateRef.current === "idle") {
            hotkeyStartedRef.current = true;
            void startDictation();
          }
        });
        unlistenStop = await listen("dictation-stop", () => {
          if (prefsRef.current.dictationMode === "toggle") return;
          if (hotkeyStartedRef.current) {
            void stopDictation();
          }
        });
        unlistenLevel = await listen<number>("capture-level", (event) => {
          const normalized = Math.min(1, Math.max(0, event.payload * LEVEL_GAIN * prefsRef.current.inputGain));
          setAudioLevel(normalized);
          if (normalized >= SILENCE_LEVEL_THRESHOLD) {
            lastSoundAtRef.current = Date.now();
          }
        });
        unlistenCaptureStatus = await listen<string>("capture-status", (event) => {
          if (event.payload === "listening") {
            setCaptureState((prev) => (prev === "idle" || prev === "starting" ? "listening" : prev));
          } else if (event.payload === "idle") {
            setCaptureState((prev) => (prev === "listening" || prev === "stopping" ? "idle" : prev));
          }
        });
        unlistenWaveformStyle = await listen<string>("waveform-style-changed", (event) => {
          if (isWaveformStyle(event.payload)) {
            const nextStyle = event.payload;
            setPrefs((prev) => ({ ...prev, waveformStyle: nextStyle }));
          }
        });
        unlistenPreferences = await listen<KaizflowPreferences>("preferences-changed", (event) => {
          setPrefs(sanitizePreferences(event.payload));
        });
      } catch (error) {
        console.warn("Could not set up overlay listeners", error);
      }
    };

    void setupListeners();
    return () => {
      window.removeEventListener("storage", handleStorage);
      unlistenStart?.();
      unlistenStop?.();
      unlistenLevel?.();
      unlistenCaptureStatus?.();
      unlistenWaveformStyle?.();
      unlistenPreferences?.();
    };
  }, [startDictation, stopDictation]);

  useEffect(() => {
    let disposed = false;
    let unlistenMoved: (() => void) | undefined;
    let persistTimer: number | undefined;

    const restoreAndTrack = async () => {
      const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
      if (!runtimeWindow.__TAURI_INTERNALS__) return;
      try {
        const { availableMonitors, getCurrentWindow, PhysicalPosition, primaryMonitor } =
          await import("@tauri-apps/api/window");
        const currentWindow = getCurrentWindow();
        unlistenMoved = await currentWindow.onMoved(({ payload }) => {
          window.clearTimeout(persistTimer);
          persistTimer = window.setTimeout(() => {
            try {
              localStorage.setItem(OVERLAY_POSITION_KEY, JSON.stringify(payload));
            } catch {
              // Ignore storage failures.
            }
          }, 350);
        });
        if (disposed) {
          unlistenMoved();
          return;
        }
        const raw = localStorage.getItem(OVERLAY_POSITION_KEY);
        if (!raw) return;
        const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
        const savedX = parsed.x;
        const savedY = parsed.y;
        if (typeof savedX !== "number" || typeof savedY !== "number") return;
        const [monitors, primary, windowSize] = await Promise.all([
          availableMonitors(),
          primaryMonitor(),
          currentWindow.outerSize(),
        ]);
        const monitor =
          monitors.find(
            (m) =>
              savedX >= m.position.x &&
              savedX < m.position.x + m.size.width &&
              savedY >= m.position.y &&
              savedY < m.position.y + m.size.height,
          ) ??
          primary ??
          monitors[0];
        if (!monitor) return;
        const maxX = Math.max(monitor.position.x, monitor.position.x + monitor.size.width - windowSize.width);
        const maxY = Math.max(monitor.position.y, monitor.position.y + monitor.size.height - windowSize.height);
        const x = Math.min(Math.max(savedX, monitor.position.x), maxX);
        const y = Math.min(Math.max(savedY, monitor.position.y), maxY);
        await currentWindow.setPosition(new PhysicalPosition(x, y));
      } catch (error) {
        console.warn("Could not restore overlay position", error);
      }
    };

    void restoreAndTrack();
    return () => {
      disposed = true;
      unlistenMoved?.();
      window.clearTimeout(persistTimer);
    };
  }, []);

  const openDashboard = async () => {
    try {
      const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
      const main = await WebviewWindow.getByLabel("main");
      if (main) {
        await main.show();
        await main.setFocus();
      }
    } catch (error) {
      console.warn("Could not open dashboard window", error);
    }
  };

  const waveTone = resolveEffectivePillTone(prefs.pillTheme);
  const isLightPill = waveTone === "dark";
  const pillSurfaceClass = isLightPill
    ? "border-[#D8D1C4] bg-[#FAF8F5] text-[#1C1B18] shadow-xl"
    : "border-white/15 bg-[#121216] text-zinc-100 shadow-2xl";
  const subtleTextClass = isLightPill ? "text-[#6E6A61]" : "text-zinc-300";
  const iconButtonClass = isLightPill
    ? "text-[#6E6A61] hover:bg-[#ECE7DD] hover:text-[#1C1B18]"
    : "text-zinc-400 hover:bg-white/10 hover:text-zinc-100";

  const expandedSizeClass =
    prefs.pillSize === "compact"
      ? "h-8 px-2 gap-1.5 min-w-[196px]"
      : prefs.pillSize === "spacious"
        ? "h-12 px-3 gap-3 min-w-[276px]"
        : "h-10 px-2.5 gap-2.5 min-w-[236px]";
  const collapsedSizeClass =
    prefs.pillSize === "compact"
      ? "h-6 px-1.5 min-w-[38px]"
      : prefs.pillSize === "spacious"
        ? "h-8 px-2.5 min-w-[50px]"
        : "h-7 px-2 min-w-[44px]";
  const liveWords = countWords(liveText);

  return (
    <div className="relative flex h-screen w-screen flex-col items-center justify-end pb-2 pointer-events-none select-none bg-transparent">
      {/* Floating Notice Toast above Pill */}
      {notice && (
        <div
          style={{ opacity: prefs.pillOpacity }}
          className={`pointer-events-auto mb-2.5 max-w-[340px] rounded-2xl border px-3.5 py-2 text-center ${pillSurfaceClass}`}
        >
          <p
            className={`text-xs font-medium ${
              notice.isError
                ? isLightPill
                  ? "text-rose-700"
                  : "text-rose-400"
                : isLightPill
                  ? "text-emerald-700"
                  : "text-emerald-400"
            }`}
          >
            {notice.title}
          </p>
          {notice.detail && <p className={`mt-0.5 truncate text-[11px] ${subtleTextClass}`}>{notice.detail}</p>}
        </div>
      )}

      {/* Live preview text while speaking */}
      {captureState === "listening" && liveText && !notice && (
        <div
          style={{ opacity: prefs.pillOpacity }}
          className={`pointer-events-auto mb-2.5 flex max-w-[360px] items-center gap-2 rounded-2xl border px-3.5 py-2 ${pillSurfaceClass}`}
        >
          <p className={`truncate text-[11px] ${subtleTextClass}`}>{liveText}</p>
          {prefs.showLiveWordCount && (
            <span className={`shrink-0 text-[10px] font-medium tabular-nums ${subtleTextClass}`}>
              {liveWords}w
            </span>
          )}
        </div>
      )}

      {/* Floating Flow Bar Pill */}
      <div
        data-tauri-drag-region
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        style={{ opacity: prefs.pillOpacity }}
        className={`pointer-events-auto flex items-center justify-between rounded-full border transition-all duration-200 ${pillSurfaceClass} ${
          expanded ? expandedSizeClass : collapsedSizeClass
        }`}
      >
        {!expanded ? (
          <button
            type="button"
            onClick={() => void handleToggleDictation()}
            className={`flex h-full w-full items-center justify-center ${subtleTextClass}`}
            title="Click or press Ctrl+Alt+Space to dictate"
            aria-label="Dictate"
          >
            {prefs.incognitoMode ? <EyeOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={captureState === "starting" || captureState === "stopping" || captureState === "processing"}
              onClick={() => void handleToggleDictation()}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${
                captureState === "listening"
                  ? "bg-rose-500/20 text-rose-500 hover:bg-rose-500/30"
                  : isLightPill
                    ? "bg-[#ECE7DD] text-[#1C1B18] hover:bg-[#E1DACD]"
                    : "bg-white/10 text-zinc-100 hover:bg-white/15"
              }`}
              title={captureState === "listening" ? "Stop dictation" : "Start dictation"}
            >
              {captureState === "starting" || captureState === "stopping" || captureState === "processing" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : captureState === "listening" ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Mic className="h-3.5 w-3.5" />
              )}
            </button>

            <div className="flex flex-1 items-center justify-center gap-2 px-1">
              {captureState === "listening" ? (
                <>
                  <WaveformVisualizer style={prefs.waveformStyle} level={audioLevel} tone={waveTone} />
                  {prefs.showLiveTimer && (
                    <span className={`text-[10px] font-medium tabular-nums ${subtleTextClass}`}>
                      {formatElapsedTimer(elapsedMs)}
                    </span>
                  )}
                </>
              ) : captureState === "processing" ? (
                <span className={`text-xs font-medium ${subtleTextClass}`}>Transcribing…</span>
              ) : (
                <span className={`flex items-center gap-1 text-[11px] font-medium ${subtleTextClass}`}>
                  {prefs.incognitoMode && <EyeOff className="h-3 w-3" />}
                  <span>
                    {prefs.dictationMode === "toggle" ? "Tap Ctrl+Alt+Space" : "Ctrl + Alt + Space"}
                  </span>
                </span>
              )}
            </div>

            {captureState === "listening" ? (
              <button
                type="button"
                onClick={() => void cancelDictation()}
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${iconButtonClass}`}
                title="Cancel dictation (Esc)"
                aria-label="Cancel dictation"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void openDashboard()}
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${iconButtonClass}`}
                title="Open Kaizflow Hub"
                aria-label="Open Kaizflow Hub"
              >
                <LayoutGrid className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
