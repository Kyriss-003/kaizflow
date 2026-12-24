import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  BookOpen,
  Check,
  Clock,
  Copy,
  CornerDownLeft,
  Download,
  Eye,
  EyeOff,
  Home,
  Keyboard,
  Loader2,
  Mic,
  Plus,
  Search,
  Settings,
  Square,
  Trash2,
  X,
} from "lucide-react";
import {
  DASH_WAVE_BARS,
  DICTIONARY_KEY,
  LEVEL_GAIN,
  finishDictation,
  getSavedDictionary,
  getSavedMic,
  invokeNative,
  queryCaptureActive,
  saveMic,
  type AudioInputDevice,
  type CaptureState,
  type CaptureSummary,
  type EngineStatus,
  type LiveSnapshot,
  type PasteResult,
  type ShortcutStatus,
  type Transcript,
} from "./native";

type TabName = "home" | "dictionary" | "settings";

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function getDateGroupLabel(epochMs: number): string {
  const d = new Date(epochMs);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);

  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function EditorialWaveIllustration() {
  return (
    <svg viewBox="0 0 120 72" fill="none" className="h-14 w-24 shrink-0" aria-hidden="true">
      <rect x="6" y="10" width="108" height="52" rx="14" fill="#EFECE5" stroke="#DDD6C9" strokeWidth="1.5" />
      <path d="M24 42 C32 24, 40 52, 48 34 C56 16, 64 56, 72 32 C80 20, 88 48, 96 36" stroke="#1C1B18" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="96" cy="36" r="3.5" fill="#D97757" />
      <circle cx="24" cy="42" r="2.5" fill="#1C1B18" />
    </svg>
  );
}

function playNewMicChime() {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    [880, 1174.66].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.3);
    });
    void ctx.resume();
    // Release the context once the chime has played (S-16).
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1000);
  } catch {
    // Audio cue is best-effort.
  }
}

export default function DashboardApp() {
  const [activeTab, setActiveTab] = useState<TabName>("home");
  const [captureState, setCaptureState] = useState<CaptureState>("idle");
  const [audioLevel, setAudioLevel] = useState(0);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({ state: "loading", message: null });
  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus>({ registered: false, message: null });
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMic, setSelectedMic] = useState<{ index: number | null; name: string | null }>(getSavedMic);
  const [dictionaryWords, setDictionaryWords] = useState<string[]>(getSavedDictionary);
  const [newWord, setNewWord] = useState("");
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [closeToTray, setCloseToTray] = useState(true);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [downloadingModel, setDownloadingModel] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  const [newMicPrompt, setNewMicPrompt] = useState<{ index: number; name: string } | null>(null);
  const [promptSecondsLeft, setPromptSecondsLeft] = useState(0);

  const captureStateRef = useRef<CaptureState>("idle");
  const snapshotRef = useRef<LiveSnapshot | null>(null);
  const pendingStopRef = useRef(false);
  useEffect(() => {
    captureStateRef.current = captureState;
  }, [captureState]);
  // NOTE: the dashboard deliberately does NOT listen to `dictation-start`
  // / `dictation-stop`. The overlay pill is the single hotkey owner; if
  // both windows handled the broadcast events, one keypress would toggle
  // twice and race on stop/transcribe (N-01). The dashboard stays in sync
  // via `capture-status` / `transcription-complete` events instead.

  const refreshData = useCallback(async () => {
    try {
      const [engine, shortcut, inputDevices, history] = await Promise.all([
        invokeNative<EngineStatus>("get_transcription_status"),
        invokeNative<ShortcutStatus>("get_shortcut_status"),
        invokeNative<AudioInputDevice[]>("list_input_devices"),
        invokeNative<Transcript[]>("list_transcripts"),
      ]);
      setEngineStatus(engine);
      setShortcutStatus(shortcut);
      setDevices(inputDevices);
      setTranscripts(history);
      // Drop a saved microphone that no longer exists (unplugged since
      // last run) instead of failing later at capture time (S-10).
      setSelectedMic((prev) => {
        if (prev.index === null) return prev;
        const exists = inputDevices.some((d) => d.index === prev.index && d.name === prev.name);
        if (exists) return prev;
        saveMic(null, null);
        return { index: null, name: null };
      });
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Failed to load app status.", isError: true });
    }
  }, []);

  useEffect(() => {
    // Mount-time data fetch from the backend (external system); the
    // set-state-in-effect rule cannot distinguish this from derived state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshData();

    let unlistenStatus: (() => void) | undefined;
    let unlistenComplete: (() => void) | undefined;
    let unlistenLevel: (() => void) | undefined;
    let unlistenCaptureStatus: (() => void) | undefined;
    let unlistenMicAdded: (() => void) | undefined;
    let unlistenLivePreview: (() => void) | undefined;

    const setupEvents = async () => {
      const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
      if (!runtimeWindow.__TAURI_INTERNALS__) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlistenStatus = await listen<EngineStatus>("transcription-status", (event) => {
          setEngineStatus(event.payload);
        });
        unlistenComplete = await listen<Transcript>("transcription-complete", (event) => {
          setTranscripts((prev) => {
            if (prev.some((t) => t.id === event.payload.id)) return prev;
            return [event.payload, ...prev];
          });
        });
        unlistenLevel = await listen<number>("capture-level", (event) => {
          setAudioLevel(Math.min(1, Math.max(0, event.payload * LEVEL_GAIN)));
        });
        unlistenCaptureStatus = await listen<string>("capture-status", (event) => {
          if (event.payload === "listening") {
            setCaptureState((prev) => (prev === "idle" || prev === "starting" ? "listening" : prev));
          } else if (event.payload === "idle") {
            setCaptureState((prev) => (prev === "listening" || prev === "stopping" ? "idle" : prev));
          }
        });
        unlistenMicAdded = await listen<{ index: number; name: string }>("microphone-added", (event) => {
          setNewMicPrompt(event.payload);
          setPromptSecondsLeft(8);
          playNewMicChime();
        });
        // The pill is the single snapshot producer; consume its broadcast
        // preview instead of snapshotting independently (R-01).
        unlistenLivePreview = await listen<{ text: string; samples: number }>("live-preview", (event) => {
          if (event.payload.text.trim().length > 0) {
            snapshotRef.current = {
              text: event.payload.text,
              samples: event.payload.samples,
              at: Date.now(),
            };
            if (captureStateRef.current === "listening") {
              setStatusMessage({ text: event.payload.text.slice(0, 140) });
            }
          }
        });
      } catch (error) {
        console.warn("Could not set up dashboard listeners", error);
      }
    };
    void setupEvents();

    return () => {
      unlistenStatus?.();
      unlistenComplete?.();
      unlistenLevel?.();
      unlistenCaptureStatus?.();
      unlistenMicAdded?.();
      unlistenLivePreview?.();
    };
  }, [refreshData]);

  const handleSelectDevice = useCallback((index: number | null, name: string | null) => {
    setSelectedMic({ index, name });
    saveMic(index, name);
  }, []);

  const switchToNewMic = useCallback(async () => {
    if (!newMicPrompt) return;
    const targetName = newMicPrompt.name;
    setNewMicPrompt(null);
    // Re-resolve by name at switch time: enumeration indices can shift
    // between detection and the (possibly delayed) switch (F-08).
    try {
      const fresh = await invokeNative<AudioInputDevice[]>("list_input_devices");
      setDevices(fresh);
      const match = fresh.find((d) => d.name === targetName);
      if (match) {
        handleSelectDevice(match.index, match.name);
        return;
      }
    } catch (error) {
      console.warn("Could not re-resolve new microphone by name; using detected index", error);
      // Fall through to the detected index/name below.
    }
    handleSelectDevice(newMicPrompt.index, targetName);
  }, [newMicPrompt, handleSelectDevice]);

  const dismissNewMicPrompt = useCallback(() => {
    setNewMicPrompt(null);
  }, []);

  // Call the latest switch function without making the countdown timer
  // depend on callback identity (M-10).
  const switchToNewMicRef = useRef(switchToNewMic);
  useEffect(() => {
    switchToNewMicRef.current = switchToNewMic;
  }, [switchToNewMic]);

  useEffect(() => {
    if (!newMicPrompt) return;
    // Pause the countdown while the dashboard is hidden (e.g. minimized
    // to the tray) so the mic never switches invisibly (S-16).
    if (document.hidden) return;
    if (promptSecondsLeft <= 0) {
      void switchToNewMicRef.current();
      return;
    }
    const t = window.setTimeout(() => setPromptSecondsLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [newMicPrompt, promptSecondsLeft]);

  const handleAddDictionaryWord = () => {
    const trimmed = newWord.trim();
    if (!trimmed) return;
    if (dictionaryWords.some((w) => w.toLowerCase() === trimmed.toLowerCase())) {
      setNewWord("");
      return;
    }
    const updated = [...dictionaryWords, trimmed];
    setDictionaryWords(updated);
    setNewWord("");
    try {
      localStorage.setItem(DICTIONARY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  };

  const handleRemoveDictionaryWord = (word: string) => {
    const updated = dictionaryWords.filter((w) => w !== word);
    setDictionaryWords(updated);
    try {
      localStorage.setItem(DICTIONARY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore
    }
  };

  const handleDownloadModel = async () => {
    setDownloadingModel(true);
    setStatusMessage({ text: "Downloading local Whisper model (~75 MB)..." });
    try {
      const next = await invokeNative<EngineStatus>("download_whisper_model");
      setEngineStatus(next);
      setStatusMessage({
        text: next.state === "ready" ? "Local Whisper model is ready." : next.message ?? "Model unavailable.",
        isError: next.state !== "ready",
      });
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Model download failed.", isError: true });
    } finally {
      setDownloadingModel(false);
    }
  };

  const stopCaptureFlow = useCallback(async () => {
    if (captureStateRef.current === "starting") {
      pendingStopRef.current = true;
      return;
    }
    if (captureStateRef.current !== "listening") return;
    captureStateRef.current = "stopping";
    setCaptureState("stopping");
    setAudioLevel(0);
    try {
      const summary = await invokeNative<CaptureSummary>("stop_capture");
      captureStateRef.current = "processing";
      setCaptureState("processing");
      const prompt = dictionaryWords.length > 0 ? dictionaryWords.join(", ") : null;
      const transcript = await finishDictation(summary, snapshotRef.current, prompt);
      setTranscripts((prev) => (prev.some((t) => t.id === transcript.id) ? prev : [transcript, ...prev]));
      const paste = await invokeNative<PasteResult>("insert_last_transcript", { id: transcript.id }).catch((error: unknown) => {
        console.warn("Could not insert transcript", error);
        return null;
      });
      if (paste === null) {
        setStatusMessage({
          text: "Transcribed, but could not paste or copy it. The transcript is saved in history.",
          isError: true,
        });
      } else {
        setStatusMessage({
          text: paste.inserted ? "Transcribed and pasted at the cursor." : "Transcribed and copied to clipboard.",
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      // Resync from the backend instead of matching error strings.
      if (await queryCaptureActive()) {
        if (message) setStatusMessage({ text: message, isError: true });
      } else {
        console.warn("Stop/transcribe failed after capture already ended", err);
      }
    } finally {
      snapshotRef.current = null;
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [dictionaryWords]);
  const stopCaptureFlowRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    stopCaptureFlowRef.current = stopCaptureFlow;
  }, [stopCaptureFlow]);

  const handleToggleCapture = async () => {
    const state = captureStateRef.current;
    if (state === "starting") {
      pendingStopRef.current = true;
      return;
    }
    if (state === "idle") {
      captureStateRef.current = "starting";
      setCaptureState("starting");
      setAudioLevel(0);
      setStatusMessage(null);
      snapshotRef.current = null;
      pendingStopRef.current = false;
      try {
        await invokeNative("start_capture", {
          deviceIndex: selectedMic.index,
          expectedDeviceName: selectedMic.name,
        });
        captureStateRef.current = "listening";
        setCaptureState("listening");
        if (pendingStopRef.current) {
          pendingStopRef.current = false;
          await stopCaptureFlowRef.current?.();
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
          setStatusMessage({ text: message ?? "Could not start recording.", isError: true });
        }
      }
      return;
    }

    if (state === "listening") {
      await stopCaptureFlow();
    }
  };

  useEffect(() => {
    invokeNative<boolean>("get_close_to_tray")
      .then(setCloseToTray)
      .catch((error: unknown) => console.warn("Could not load close-to-tray setting", error));
    // Sync the Flow Bar toggle with the backend instead of assuming
    // visible (the pill may have been hidden via the tray) (S-09).
    invokeNative<boolean>("get_overlay_visible")
      .then(setOverlayVisible)
      .catch((error: unknown) => console.warn("Could not load Flow Bar visibility", error));
  }, []);

  const handleToggleCloseToTray = async () => {
    const next = !closeToTray;
    try {
      await invokeNative("set_close_to_tray", { enabled: next });
      setCloseToTray(next);
      setStatusMessage({
        text: next ? "Closing the dashboard will minimize to the system tray." : "Closing the dashboard will quit Kaizflow.",
      });
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Could not save tray setting.", isError: true });
    }
  };

  const handleToggleOverlay = async () => {
    try {
      // Backend toggle recreates the overlay window if it was destroyed.
      const visible = await invokeNative<boolean>("toggle_overlay");
      setOverlayVisible(visible);
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Could not toggle Flow Bar.", isError: true });
    }
  };

  const handleCopy = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      setStatusMessage({ text: "Failed to copy to clipboard.", isError: true });
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await invokeNative("delete_transcript", { id });
      setTranscripts((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Could not delete transcript.", isError: true });
    }
  };

  const handlePasteLast = async () => {
    try {
      const res = await invokeNative<PasteResult>("insert_last_transcript");
      setStatusMessage({ text: res.message });
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Paste failed.", isError: true });
    }
  };

  const filteredTranscripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return transcripts;
    return transcripts.filter((t) => t.text.toLowerCase().includes(q));
  }, [transcripts, searchQuery]);

  const groupedTranscripts = useMemo(() => {
    const groups: { label: string; items: Transcript[] }[] = [];
    for (const item of filteredTranscripts) {
      const label = getDateGroupLabel(item.created_at);
      const existing = groups.find((g) => g.label === label);
      if (existing) existing.items.push(item);
      else groups.push({ label, items: [item] });
    }
    return groups;
  }, [filteredTranscripts]);

  const totalWords = useMemo(
    () => transcripts.reduce((sum, item) => sum + countWords(item.text), 0),
    [transcripts],
  );
  const timeSavedMins = Math.max(0, Math.round(totalWords / 40 - totalWords / 150));

  return (
    <div className="flex h-screen w-screen bg-[#FAF8F5] text-[#1C1B18] select-none overflow-hidden">
      {/* Warm Notion/Wispr-style Left Sidebar */}
      <aside className="flex w-60 flex-col justify-between border-r border-[#E7E2D8] bg-[#F3F0EA] p-4">
        <div className="space-y-6">
          <div className="flex items-center gap-2.5 px-2 pt-1">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#1C1B18] text-[#FAF8F5]">
              <AudioLines className="h-4 w-4" />
            </div>
            <div>
              <h1 className="font-serif text-base font-semibold tracking-tight text-[#1C1B18]">Kaizflow</h1>
              <p className="text-[11px] text-[#6E6A61]">Voice-first workspace</p>
            </div>
          </div>

          <nav className="space-y-1">
            {[
              { id: "home" as const, label: "Home", icon: Home },
              { id: "dictionary" as const, label: "Dictionary", icon: BookOpen },
              { id: "settings" as const, label: "Settings", icon: Settings },
            ].map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
                  activeTab === id
                    ? "bg-[#E7E2D8] text-[#1C1B18]"
                    : "text-[#6E6A61] hover:bg-[#EAE5DC] hover:text-[#1C1B18]"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="space-y-2">
          <div className="rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] p-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#6E6A61]">Local Whisper</span>
              <span
                className={`h-2 w-2 rounded-full ${
                  engineStatus.state === "ready"
                    ? "bg-emerald-600"
                    : engineStatus.state === "loading"
                      ? "bg-amber-500 animate-pulse"
                      : "bg-rose-500"
                }`}
              />
            </div>
            <p className="mt-1 text-xs font-medium text-[#1C1B18]">
              {engineStatus.state === "ready"
                ? "ggml-tiny ready"
                : engineStatus.state === "loading"
                  ? "Loading engine..."
                  : engineStatus.state === "error"
                    ? "Model error — re-download to repair"
                    : "Model not downloaded"}
            </p>
            {(engineStatus.state === "missing_model" || engineStatus.state === "error") && (
              <>
                {engineStatus.message && (
                  <p className="mt-1 text-[10px] leading-snug text-[#6E6A61]">{engineStatus.message}</p>
                )}
                <button
                  type="button"
                  disabled={downloadingModel}
                  onClick={() => void handleDownloadModel()}
                  className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#1C1B18] text-[#FAF8F5] px-2.5 py-1.5 text-xs font-medium hover:bg-[#33312B] disabled:opacity-50"
                >
                  {downloadingModel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  {downloadingModel ? "Downloading..." : "Download model (~75 MB)"}
                </button>
              </>
            )}
          </div>

          <div className="flex items-center justify-between rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2">
            <div className="flex items-center gap-2 text-[11px] text-[#6E6A61]">
              <Keyboard className="h-3.5 w-3.5" />
              <span>Ctrl+Alt+Space</span>
            </div>
            <span
              className={`text-[10px] font-semibold ${shortcutStatus.registered ? "text-emerald-700" : "text-rose-600"}`}
              title={shortcutStatus.message ?? "Global shortcut registered (handled by the Flow Bar)"}
            >
              {shortcutStatus.registered ? "Registered" : "Unavailable"}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex flex-1 flex-col overflow-hidden">
        {activeTab === "home" && (
          <div className="flex flex-1 flex-col overflow-hidden px-8 py-6 gap-6">
            {/* Editorial Hero Card */}
            <div className="flex items-center justify-between gap-6 rounded-2xl border border-[#E7E2D8] bg-[#F5F2EB] p-5">
              <div className="flex items-center gap-4">
                <EditorialWaveIllustration />
                <div>
                  <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">
                    Speak naturally, write effortlessly
                  </h2>
                  <p className="mt-1 text-xs text-[#6E6A61]">
                    Press{" "}
                    <kbd className="rounded border border-[#DCD6CA] bg-[#FAF8F5] px-1.5 py-0.5 text-[11px] font-medium text-[#1C1B18]">
                      Ctrl + Alt + Space
                    </kbd>{" "}
                    in any app, or dictate right here.
                  </p>
                </div>
              </div>

              <button
                type="button"
                disabled={captureState === "starting" || captureState === "stopping" || captureState === "processing"}
                onClick={() => void handleToggleCapture()}
                className={`inline-flex shrink-0 items-center gap-2.5 rounded-full px-5 py-2.5 text-xs font-medium transition-all ${
                  captureState === "listening"
                    ? "bg-[#D97757] text-white shadow-sm"
                    : "bg-[#1C1B18] text-[#FAF8F5] hover:bg-[#33312B]"
                } disabled:opacity-50`}
              >
                {captureState === "starting" || captureState === "stopping" || captureState === "processing" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{captureState === "processing" ? "Transcribing..." : "Working..."}</span>
                  </>
                ) : captureState === "listening" ? (
                  <>
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                    <div className="ml-1 flex h-4 items-center gap-[2px]">
                      {DASH_WAVE_BARS.slice(0, 7).map((w, i) => (
                        <span
                          key={i}
                          style={{ height: `${Math.max(25, Math.min(100, Math.round((0.2 + audioLevel * w) * 100)))}%` }}
                          className="w-[2px] rounded-full bg-white transition-all duration-75"
                        />
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <Mic className="h-3.5 w-3.5" />
                    <span>Dictate</span>
                  </>
                )}
              </button>
            </div>

            {statusMessage && (
              <div
                className={`rounded-xl border px-3.5 py-2 text-xs ${
                  statusMessage.isError
                    ? "border-rose-300 bg-rose-50 text-rose-800"
                    : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                {statusMessage.text}
              </div>
            )}

            {/* Stats Row */}
            <div className="grid grid-cols-3 gap-4">
              <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4">
                <span className="text-xs text-[#6E6A61]">Words dictated</span>
                <p className="mt-1 font-serif text-2xl font-medium text-[#1C1B18]">{totalWords.toLocaleString()}</p>
              </div>
              <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4">
                <span className="text-xs text-[#6E6A61]">Total dictations</span>
                <p className="mt-1 font-serif text-2xl font-medium text-[#1C1B18]">{transcripts.length}</p>
              </div>
              <div className="rounded-2xl border border-[#E7E2D8] bg-white p-4">
                <div className="flex items-center gap-1.5 text-xs text-[#6E6A61]">
                  <Clock className="h-3.5 w-3.5" />
                  <span>Est. time saved</span>
                </div>
                <p className="mt-1 font-serif text-2xl font-medium text-[#1C1B18]">{timeSavedMins}m</p>
              </div>
            </div>

            {/* Search & Actions */}
            <div className="flex items-center justify-between gap-3">
              <div className="relative flex-1 max-w-sm">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C877D]" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search notes & dictations..."
                  className="w-full rounded-xl border border-[#E7E2D8] bg-white py-2 pl-9 pr-3 text-xs text-[#1C1B18] placeholder:text-[#8C877D] focus:border-[#1C1B18] focus:outline-none"
                />
              </div>

              {transcripts.length > 0 && (
                <button
                  type="button"
                  onClick={() => void handlePasteLast()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA] transition-colors"
                >
                  <CornerDownLeft className="h-3.5 w-3.5" />
                  Paste Latest
                </button>
              )}
            </div>

            {/* Grouped History Feed */}
            <div className="flex-1 overflow-y-auto space-y-5 pr-1">
              {groupedTranscripts.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center rounded-2xl border border-dashed border-[#DDD6C9] bg-[#F5F2EB]/50 text-center text-sm text-[#6E6A61]">
                  <p className="font-serif text-base text-[#1C1B18]">
                    {searchQuery ? "No matching dictations" : "Your voice notes will appear here"}
                  </p>
                  <p className="mt-1 text-xs text-[#8C877D]">
                    Click Dictate above or use the floating Flow Bar at the bottom of your screen.
                  </p>
                </div>
              ) : (
                groupedTranscripts.map((group) => (
                  <div key={group.label} className="space-y-2">
                    <h3 className="px-1 text-[11px] font-semibold uppercase tracking-wider text-[#8C877D]">
                      {group.label}
                    </h3>
                    <div className="divide-y divide-[#E7E2D8] rounded-2xl border border-[#E7E2D8] bg-white">
                      {group.items.map((item) => (
                        <div key={item.id} className="group flex items-start justify-between gap-4 p-4 hover:bg-[#FAF8F5] transition-colors">
                          <div className="min-w-0 flex-1">
                            <p className="text-[13.5px] leading-relaxed text-[#1C1B18] select-text">{item.text}</p>
                            <p className="mt-1.5 text-[11px] text-[#8C877D]">
                              {formatTime(item.created_at)} · {formatDuration(item.duration_ms)} · {countWords(item.text)} words
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={() => void handleCopy(item.id, item.text)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-[#6E6A61] hover:bg-[#EFECE5] hover:text-[#1C1B18]"
                            >
                              {copiedId === item.id ? (
                                <>
                                  <Check className="h-3.5 w-3.5 text-emerald-700" />
                                  <span className="text-emerald-700">Copied</span>
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" />
                                  <span>Copy</span>
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleDelete(item.id)}
                              className="rounded-lg p-1.5 text-[#8C877D] hover:bg-rose-50 hover:text-rose-600"
                              title="Delete"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === "dictionary" && (
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6 max-w-2xl">
            <div>
              <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">Dictionary</h2>
              <p className="mt-1 text-xs text-[#6E6A61]">
                Add custom names, acronyms, or technical terms so local Whisper recognizes them accurately.
              </p>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={newWord}
                onChange={(e) => setNewWord(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddDictionaryWord();
                }}
                placeholder="e.g. Kaizflow, Tauri, Kubernetes..."
                className="flex-1 rounded-xl border border-[#E7E2D8] bg-white px-3.5 py-2 text-sm text-[#1C1B18] placeholder:text-[#8C877D] focus:border-[#1C1B18] focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddDictionaryWord}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#FAF8F5] hover:bg-[#33312B]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>

            <div className="flex flex-wrap gap-2">
              {dictionaryWords.length === 0 ? (
                <p className="text-xs text-[#8C877D]">No custom words added yet.</p>
              ) : (
                dictionaryWords.map((word) => (
                  <span
                    key={word}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E7E2D8] bg-white px-3 py-1 text-xs text-[#1C1B18]"
                  >
                    {word}
                    <button
                      type="button"
                      onClick={() => handleRemoveDictionaryWord(word)}
                      className="text-[#8C877D] hover:text-rose-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === "settings" && (
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6 max-w-2xl">
            <div>
              <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">Settings</h2>
              <p className="mt-1 text-xs text-[#6E6A61]">Configure microphone, Flow Bar, and local Whisper engine.</p>
            </div>

            <div className="space-y-5 rounded-2xl border border-[#E7E2D8] bg-white p-5">
              <div>
                <label htmlFor="mic-select" className="block text-xs font-medium text-[#1C1B18]">
                  Input Microphone
                </label>
                <select
                  id="mic-select"
                  value={selectedMic.index === null ? "" : String(selectedMic.index)}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "") handleSelectDevice(null, null);
                    else {
                      const idx = Number(val);
                      const dev = devices.find((d) => d.index === idx);
                      handleSelectDevice(idx, dev?.name ?? null);
                    }
                  }}
                  className="mt-2 w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2.5 text-sm text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
                >
                  <option value="">System Default</option>
                  {devices.map((d) => (
                    <option key={d.index} value={d.index}>
                      {d.name} {d.is_default ? "(Default)" : ""}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-center justify-between border-t border-[#E7E2D8] pt-4">
                <div>
                  <p className="text-sm font-medium text-[#1C1B18]">Floating Flow Bar</p>
                  <p className="text-xs text-[#6E6A61]">Always-on-top dictation pill at the bottom of your screen.</p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleOverlay()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                >
                  {overlayVisible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  {overlayVisible ? "Hide Flow Bar" : "Show Flow Bar"}
                </button>
              </div>

              <div className="flex items-center justify-between border-t border-[#E7E2D8] pt-4">
                <div>
                  <p className="text-sm font-medium text-[#1C1B18]">Close to system tray</p>
                  <p className="text-xs text-[#6E6A61]">
                    Minimize to the tray when the dashboard is closed (use tray Quit to exit). The Flow Bar stays available.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleToggleCloseToTray()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                >
                  {closeToTray ? "Enabled" : "Disabled"}
                </button>
              </div>

              <div className="flex items-center justify-between border-t border-[#E7E2D8] pt-4">
                <div>
                  <p className="text-sm font-medium text-[#1C1B18]">Local Whisper Engine</p>
                  <p className="text-xs text-[#6E6A61]">
                    Status: <span className="font-medium text-[#1C1B18]">{engineStatus.state}</span>
                    {engineStatus.message ? ` — ${engineStatus.message}` : ""}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={downloadingModel}
                  onClick={() => void handleDownloadModel()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA] disabled:opacity-50"
                >
                  {downloadingModel ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  {engineStatus.state === "ready" ? "Verify Model" : "Download Model"}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {newMicPrompt && (
        <div className="fixed bottom-4 right-4 z-50 w-80 rounded-2xl border border-[#E7E2D8] bg-white p-4 shadow-2xl">
          <p className="text-sm font-medium text-[#1C1B18]">New microphone detected</p>
          <p className="mt-0.5 text-xs text-[#6E6A61]">{newMicPrompt.name}</p>
          <p className="mt-2 text-[11px] text-[#6E6A61]">Switching in {promptSecondsLeft}s…</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => void switchToNewMic()}
              className="flex-1 rounded-lg bg-[#1C1B18] px-3 py-1.5 text-xs font-medium text-[#FAF8F5] hover:bg-[#33312B]"
            >
              Switch now
            </button>
            <button
              type="button"
              onClick={dismissNewMicPrompt}
              className="flex-1 rounded-lg border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-1.5 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
