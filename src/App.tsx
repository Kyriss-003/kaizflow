import { useCallback, useEffect, useRef, useState } from "react";
import { LayoutGrid, Loader2, Mic, Square } from "lucide-react";
import {
  LEVEL_GAIN,
  OVERLAY_POSITION_KEY,
  PILL_WAVE_BARS,
  finishDictation,
  getDictionaryPrompt,
  getSavedMic,
  invokeNative,
  queryCaptureActive,
  type CaptureState,
  type CaptureSummary,
  type LiveSnapshot,
  type PasteResult,
} from "./native";

type Notice = { title: string; detail?: string; isError?: boolean } | null;

export default function App() {
  const [captureState, setCaptureState] = useState<CaptureState>("idle");
  const [hovered, setHovered] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [notice, setNotice] = useState<Notice>(null);
  const [liveText, setLiveText] = useState("");

  const captureStateRef = useRef<CaptureState>("idle");
  const snapshotRef = useRef<LiveSnapshot | null>(null);
  const snapshotBusyRef = useRef(false);
  const pendingStopRef = useRef(false);
  const hotkeyStartedRef = useRef(false);
  const noticeTimerRef = useRef<number | null>(null);
  useEffect(() => {
    captureStateRef.current = captureState;
  }, [captureState]);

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

  const startDictation = useCallback(async () => {
    if (captureStateRef.current !== "idle") return;
    captureStateRef.current = "starting";
    setCaptureState("starting");
    setAudioLevel(0);
    setLiveText("");
    snapshotRef.current = null;
    pendingStopRef.current = false;
    try {
      const mic = getSavedMic();
      await invokeNative("start_capture", {
        deviceIndex: mic.index,
        expectedDeviceName: mic.name,
      });
      captureStateRef.current = "listening";
      setCaptureState("listening");
      // A stop requested during startup (quick push-to-talk tap) is
      // queued in pendingStopRef; honor it now that we are listening.
      if (pendingStopRef.current) {
        pendingStopRef.current = false;
        await stopDictationRef.current?.();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      pendingStopRef.current = false;
      if (await queryCaptureActive()) {
        captureStateRef.current = "listening";
        setCaptureState("listening");
      } else {
        captureStateRef.current = "idle";
        setCaptureState("idle");
        showNotice("Mic unavailable", message, true);
      }
    }
  }, [showNotice]);

  const stopDictation = useCallback(async () => {
    hotkeyStartedRef.current = false;
    if (captureStateRef.current === "starting") {
      // Startup still in flight: queue the stop instead of dropping it,
      // otherwise a quick push-to-talk tap orphans the recording (R-02).
      pendingStopRef.current = true;
      return;
    }
    if (captureStateRef.current !== "listening") return;
    captureStateRef.current = "stopping";
    setCaptureState("stopping");
    setAudioLevel(0);
    try {
      const summary = await invokeNative<CaptureSummary>("stop_capture");
      setCaptureState("processing");
      const transcript = await finishDictation(summary, snapshotRef.current, getDictionaryPrompt());
      const paste = await invokeNative<PasteResult>("insert_last_transcript", { id: transcript.id }).catch((error: unknown) => {
        console.warn("Could not insert transcript", error);
        return null;
      });
      if (paste === null) {
        showNotice(
          "Transcribed — could not paste or copy",
          transcript.text.slice(0, 72) + (transcript.text.length > 72 ? "…" : ""),
          true,
        );
      } else {
        showNotice(
          paste.inserted ? "Pasted" : "Copied to clipboard",
          transcript.text.slice(0, 72) + (transcript.text.length > 72 ? "…" : ""),
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      // Resync from the backend instead of matching error strings:
      // if capture is no longer active, another window already stopped
      // it — settle to idle without an error toast. Otherwise surface it.
      if (await queryCaptureActive()) {
        if (message) showNotice("Transcription failed", message, true);
      } else {
        console.warn("Stop/transcribe failed after capture already ended", err);
      }
    } finally {
      snapshotRef.current = null;
      setLiveText("");
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [showNotice]);

  const stopDictationRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    // Latest-callback ref: startDictation (defined earlier) must invoke the
    // current stopDictation without a render-time ref write.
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
            // Single snapshot owner: broadcast so the dashboard preview
            // and finish path share this snapshot instead of snapshotting
            // independently (R-01).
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

    const setupListeners = async () => {
      const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
      if (!runtimeWindow.__TAURI_INTERNALS__) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        // Push-to-talk: the pill is the single hotkey owner. Press starts,
        // release stops (and finishes via the fast snapshot+tail path).
        // Only a hotkey-started dictation is hotkey-stopped; click-started
        // dictation ignores the release (R-04).
        unlistenStart = await listen("dictation-start", () => {
          if (captureStateRef.current === "idle") {
            hotkeyStartedRef.current = true;
            void startDictation();
          }
        });
        unlistenStop = await listen("dictation-stop", () => {
          if (hotkeyStartedRef.current) {
            void stopDictation();
          }
        });
        unlistenLevel = await listen<number>("capture-level", (event) => {
          const normalized = Math.min(1, Math.max(0, event.payload * LEVEL_GAIN));
          setAudioLevel(normalized);
        });
        unlistenCaptureStatus = await listen<string>("capture-status", (event) => {
          if (event.payload === "listening") {
            setCaptureState((prev) => (prev === "idle" || prev === "starting" ? "listening" : prev));
          } else if (event.payload === "idle") {
            setCaptureState((prev) => (prev === "listening" || prev === "stopping" ? "idle" : prev));
          }
        });
      } catch (error) {
        console.warn("Could not set up overlay listeners", error);
      }
    };

    void setupListeners();
    return () => {
      unlistenStart?.();
      unlistenStop?.();
      unlistenLevel?.();
      unlistenCaptureStatus?.();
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

  return (
    <div className="relative flex h-screen w-screen flex-col items-center justify-end pb-2 pointer-events-none select-none bg-transparent">
      {/* Floating Notice Toast above Pill */}
      {notice && (
        <div className="pointer-events-auto mb-2.5 max-w-[340px] rounded-2xl border border-white/10 bg-[#121216]/95 px-3.5 py-2 text-center shadow-2xl">
          <p className={`text-xs font-medium ${notice.isError ? "text-rose-400" : "text-emerald-400"}`}>
            {notice.title}
          </p>
          {notice.detail && <p className="mt-0.5 truncate text-[11px] text-zinc-300">{notice.detail}</p>}
        </div>
      )}

      {/* Live preview text while speaking (streaming snapshot) */}
      {captureState === "listening" && liveText && !notice && (
        <div className="pointer-events-auto mb-2.5 max-w-[340px] rounded-2xl border border-white/10 bg-[#121216]/95 px-3.5 py-2 text-center shadow-2xl">
          <p className="truncate text-[11px] text-zinc-200">{liveText}</p>
        </div>
      )}

      {/* Wispr Flow-style Bottom Pill */}
      <div
        data-tauri-drag-region
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className={`pointer-events-auto flex items-center justify-between rounded-full border border-white/15 bg-[#121216]/95 transition-all duration-200 ${
          expanded ? "h-10 px-2.5 gap-2.5 min-w-[232px]" : "h-7 px-2 min-w-[44px]"
        }`}
      >
        {!expanded ? (
          <button
            type="button"
            onClick={() => void handleToggleDictation()}
            className="flex h-full w-full items-center justify-center text-zinc-300"
            title="Click or press Ctrl+Alt+Space to dictate"
            aria-label="Dictate"
          >
            <Mic className="h-3.5 w-3.5" />
          </button>
        ) : (
          <>
            <button
              type="button"
              disabled={captureState === "starting" || captureState === "stopping" || captureState === "processing"}
              onClick={() => void handleToggleDictation()}
              className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors ${
                captureState === "listening"
                  ? "bg-rose-500/20 text-rose-400 hover:bg-rose-500/30"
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

            <div className="flex flex-1 items-center justify-center px-1">
              {captureState === "listening" ? (
                <div className="flex h-5 items-center gap-[3px]">
                  {PILL_WAVE_BARS.map((weight, i) => {
                    const heightPct = Math.max(22, Math.min(100, Math.round((0.18 + audioLevel * weight) * 100)));
                    return (
                      <span
                        key={i}
                        style={{ height: `${heightPct}%` }}
                        className="w-[2.5px] rounded-full bg-white transition-all duration-75"
                      />
                    );
                  })}
                </div>
              ) : captureState === "processing" ? (
                <span className="text-xs font-medium text-zinc-300">Transcribing…</span>
              ) : (
                <span className="text-[11px] font-medium text-zinc-300">Ctrl + Alt + Space</span>
              )}
            </div>

            <button
              type="button"
              onClick={() => void openDashboard()}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-zinc-100 transition-colors"
              title="Open Kaizflow Hub"
            >
              <LayoutGrid className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>
    </div>
  );
}
