import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import {
  AudioLines,
  BookOpen,
  Check,
  Clock,
  Copy,
  CornerDownLeft,
  Download,
  EyeOff,
  FileText,
  Home,
  Keyboard,
  Loader2,
  Mic,
  Pencil,
  Plus,
  Search,
  Settings,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
} from "lucide-react";
import {
  PREFERENCES_KEY,
  SNIPPETS_KEY,
  countWords,
  findExpiredTranscriptIds,
  formatDictionaryExport,
  formatElapsedTimer,
  formatTranscriptsExport,
  parseDictionaryImport,
  processTranscriptText,
  sanitizePreferences,
  suggestDictionaryAdditions,
  type KaizflowPreferences,
  type RetentionDays,
  type Snippet,
} from "./features";
import {
  DASH_WAVE_BARS,
  DICTIONARY_KEY,
  LEVEL_GAIN,
  WAVEFORM_STYLE_KEY,
  applyTranscriptEdits,
  clearTranscriptEdits,
  deleteTranscriptEdit,
  finishDictation,
  getSavedDictionary,
  getSavedMic,
  getSavedPreferences,
  getSavedSnippets,
  invokeNative,
  isWaveformStyle,
  queryCaptureActive,
  saveMic,
  savePreferences,
  saveSnippets,
  saveTranscriptEdit,
  type AudioInputDevice,
  type CaptureState,
  type CaptureSummary,
  type EngineStatus,
  type LiveSnapshot,
  type PasteResult,
  type ShortcutStatus,
  type Transcript,
} from "./native";
import { pauseInWindowMedia, playChime } from "./sound";
import SettingsPanel, { ToggleSwitch } from "./SettingsPanel";

type TabName = "home" | "snippets" | "dictionary" | "settings";

const SILENCE_LEVEL_THRESHOLD = 0.06;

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

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
    window.setTimeout(() => void ctx.close().catch(() => undefined), 1000);
  } catch {
    // Audio cue is best-effort.
  }
}

export default function DashboardApp() {
  const [activeTab, setActiveTab] = useState<TabName>("home");
  const [captureState, setCaptureState] = useState<CaptureState>("idle");
  const [audioLevel, setAudioLevel] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>({ state: "loading", message: null });
  const [shortcutStatus, setShortcutStatus] = useState<ShortcutStatus>({ registered: false, message: null });
  const [devices, setDevices] = useState<AudioInputDevice[]>([]);
  const [selectedMic, setSelectedMic] = useState<{ index: number | null; name: string | null }>(getSavedMic);
  const [dictionaryWords, setDictionaryWords] = useState<string[]>(getSavedDictionary);
  const [suggestedWords, setSuggestedWords] = useState<string[]>([]);
  const [newWord, setNewWord] = useState("");
  const [snippets, setSnippets] = useState<Snippet[]>(getSavedSnippets);
  const [newTrigger, setNewTrigger] = useState("");
  const [newExpansion, setNewExpansion] = useState("");
  const [snippetTestInput, setSnippetTestInput] = useState("Please send the deck to my email.");
  const [cleanupSample, setCleanupSample] = useState(
    "um, i think, like, we should cover: first, roadmap. second, launch date.",
  );
  const [transcripts, setTranscripts] = useState<Transcript[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [closeToTray, setCloseToTray] = useState(true);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [downloadingModel, setDownloadingModel] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ text: string; isError?: boolean } | null>(null);
  const [newMicPrompt, setNewMicPrompt] = useState<{ index: number; name: string } | null>(null);
  const [promptSecondsLeft, setPromptSecondsLeft] = useState(0);
  const [prefs, setPrefs] = useState<KaizflowPreferences>(getSavedPreferences);
  const [previewLevel, setPreviewLevel] = useState(0.55);

  // Live microphone check state (Settings → Diagnostics & Engine)
  const [micTestActive, setMicTestActive] = useState(false);
  const [micTestLevel, setMicTestLevel] = useState(0);
  const [micTestPeak, setMicTestPeak] = useState(0);
  const [micTestError, setMicTestError] = useState<string | null>(null);
  const micTestCleanupRef = useRef<(() => void) | null>(null);

  const captureStateRef = useRef<CaptureState>("idle");
  const prefsRef = useRef<KaizflowPreferences>(prefs);
  const snippetsRef = useRef<Snippet[]>(snippets);
  const snapshotRef = useRef<LiveSnapshot | null>(null);
  const pendingStopRef = useRef(false);
  const pendingCancelRef = useRef(false);
  const lastSoundAtRef = useRef(0);
  const resumeMediaRef = useRef<(() => void) | null>(null);
  const dictFileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    captureStateRef.current = captureState;
  }, [captureState]);

  useEffect(() => {
    prefsRef.current = prefs;
  }, [prefs]);

  useEffect(() => {
    snippetsRef.current = snippets;
  }, [snippets]);

  const updatePrefs = useCallback((patch: Partial<KaizflowPreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePreferences(next);
      return next;
    });
  }, []);

  const updateCleanup = useCallback((patch: Partial<KaizflowPreferences["cleanup"]>) => {
    setPrefs((prev) => {
      const next = { ...prev, cleanup: { ...prev.cleanup, ...patch } };
      savePreferences(next);
      return next;
    });
  }, []);

  const persistDictionary = useCallback((updated: string[]) => {
    setDictionaryWords(updated);
    try {
      localStorage.setItem(DICTIONARY_KEY, JSON.stringify(updated));
    } catch {
      // Ignore storage failures.
    }
  }, []);

  const persistSnippets = useCallback((updated: Snippet[]) => {
    setSnippets(updated);
    saveSnippets(updated);
  }, []);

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

      const editedHistory = applyTranscriptEdits(history);
      const expiredIds = findExpiredTranscriptIds(editedHistory, prefsRef.current.retentionDays);
      if (expiredIds.length > 0) {
        const expiredSet = new Set(expiredIds);
        setTranscripts(editedHistory.filter((t) => !expiredSet.has(t.id)));
        for (const id of expiredIds) {
          deleteTranscriptEdit(id);
          void invokeNative("delete_transcript", { id }).catch(() => undefined);
        }
      } else {
        setTranscripts(editedHistory);
      }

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
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshData();

    let unlistenStatus: (() => void) | undefined;
    let unlistenComplete: (() => void) | undefined;
    let unlistenLevel: (() => void) | undefined;
    let unlistenCaptureStatus: (() => void) | undefined;
    let unlistenMicAdded: (() => void) | undefined;
    let unlistenLivePreview: (() => void) | undefined;
    let unlistenPreferences: (() => void) | undefined;
    let unlistenSnippets: (() => void) | undefined;
    let unlistenTranscriptDeleted: (() => void) | undefined;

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
      } else if (event.key === SNIPPETS_KEY) {
        setSnippets(getSavedSnippets());
      }
    };
    window.addEventListener("storage", handleStorage);

    const setupEvents = async () => {
      const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
      if (!runtimeWindow.__TAURI_INTERNALS__) return;
      try {
        const { listen } = await import("@tauri-apps/api/event");
        unlistenStatus = await listen<EngineStatus>("transcription-status", (event) => {
          setEngineStatus(event.payload);
        });
        unlistenComplete = await listen<Transcript>("transcription-complete", (event) => {
          if (prefsRef.current.incognitoMode) return;
          const [withEdit] = applyTranscriptEdits([event.payload]);
          setTranscripts((prev) => {
            if (prev.some((t) => t.id === withEdit.id)) return prev;
            return [withEdit, ...prev];
          });
        });
        unlistenTranscriptDeleted = await listen<number>("transcript-deleted", (event) => {
          deleteTranscriptEdit(event.payload);
          setTranscripts((prev) => prev.filter((t) => t.id !== event.payload));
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
        unlistenMicAdded = await listen<{ index: number; name: string }>("microphone-added", (event) => {
          setNewMicPrompt(event.payload);
          setPromptSecondsLeft(8);
          playNewMicChime();
        });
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
        unlistenPreferences = await listen<KaizflowPreferences>("preferences-changed", (event) => {
          setPrefs(sanitizePreferences(event.payload));
        });
        unlistenSnippets = await listen<Snippet[]>("snippets-changed", (event) => {
          if (Array.isArray(event.payload)) {
            setSnippets(event.payload);
          }
        });
      } catch (error) {
        console.warn("Could not set up dashboard listeners", error);
      }
    };
    void setupEvents();

    return () => {
      window.removeEventListener("storage", handleStorage);
      unlistenStatus?.();
      unlistenComplete?.();
      unlistenTranscriptDeleted?.();
      unlistenLevel?.();
      unlistenCaptureStatus?.();
      unlistenMicAdded?.();
      unlistenLivePreview?.();
      unlistenPreferences?.();
      unlistenSnippets?.();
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
    }
    handleSelectDevice(newMicPrompt.index, targetName);
  }, [newMicPrompt, handleSelectDevice]);

  const dismissNewMicPrompt = useCallback(() => {
    setNewMicPrompt(null);
  }, []);

  const switchToNewMicRef = useRef(switchToNewMic);
  useEffect(() => {
    switchToNewMicRef.current = switchToNewMic;
  }, [switchToNewMic]);

  useEffect(() => {
    if (!newMicPrompt) return;
    if (document.hidden) return;
    if (promptSecondsLeft <= 0) {
      void switchToNewMicRef.current();
      return;
    }
    const t = window.setTimeout(() => setPromptSecondsLeft((s) => s - 1), 1000);
    return () => window.clearTimeout(t);
  }, [newMicPrompt, promptSecondsLeft]);

  const resumePausedMedia = useCallback(() => {
    if (resumeMediaRef.current) {
      resumeMediaRef.current();
      resumeMediaRef.current = null;
    }
  }, []);

  const stopCaptureFlow = useCallback(async () => {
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
      captureStateRef.current = "processing";
      setCaptureState("processing");
      const prompt = dictionaryWords.length > 0 ? dictionaryWords.join(", ") : null;
      const currentPrefs = prefsRef.current;
      const transcript = await finishDictation(summary, snapshotRef.current, prompt, {
        preferences: currentPrefs,
        snippets: snippetsRef.current,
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
      } else {
        setTranscripts((prev) => (prev.some((t) => t.id === transcript.id) ? prev : [transcript, ...prev]));
      }

      if (currentPrefs.chimesEnabled) {
        playChime("complete", currentPrefs.chimeVolume);
      }

      if (paste === null) {
        setStatusMessage({
          text: currentPrefs.incognitoMode
            ? "Transcribed in incognito mode (not saved), but could not paste or copy it."
            : "Transcribed, but could not paste or copy it. The transcript is saved in history.",
          isError: true,
        });
      } else {
        const suffix = currentPrefs.incognitoMode ? " (Incognito — not saved to history.)" : "";
        setStatusMessage({
          text:
            (paste.inserted
              ? "Transcribed and pasted at the cursor."
              : "Transcribed and copied to clipboard.") + suffix,
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : undefined;
      if (await queryCaptureActive()) {
        if (message) setStatusMessage({ text: message, isError: true });
      } else {
        console.warn("Stop/transcribe failed after capture already ended", err);
      }
    } finally {
      resumePausedMedia();
      snapshotRef.current = null;
      setElapsedMs(0);
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [dictionaryWords, resumePausedMedia]);

  const cancelCaptureFlow = useCallback(async () => {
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
      setStatusMessage({ text: "Dictation cancelled." });
    } finally {
      resumePausedMedia();
      snapshotRef.current = null;
      setElapsedMs(0);
      captureStateRef.current = "idle";
      setCaptureState("idle");
    }
  }, [resumePausedMedia]);

  const stopCaptureFlowRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    stopCaptureFlowRef.current = stopCaptureFlow;
  }, [stopCaptureFlow]);

  // Live timer & optional silence auto-stop while listening in dashboard.
  useEffect(() => {
    if (captureState !== "listening") return;
    const startedAt = Date.now();
    lastSoundAtRef.current = startedAt;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setElapsedMs(now - startedAt);
      const timeoutSec = prefsRef.current.silenceTimeoutSec;
      if (timeoutSec > 0 && now - startedAt > 1200 && now - lastSoundAtRef.current >= timeoutSec * 1000) {
        void stopCaptureFlowRef.current?.();
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [captureState]);

  // Cancel dictation with Esc when enabled.
  useEffect(() => {
    if (!prefs.cancelKeyEnabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        editingId === null &&
        (captureStateRef.current === "listening" || captureStateRef.current === "starting")
      ) {
        event.preventDefault();
        void cancelCaptureFlow();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [prefs.cancelKeyEnabled, editingId, cancelCaptureFlow]);

  const handleToggleCapture = async () => {
    const state = captureStateRef.current;
    if (state === "starting") {
      pendingStopRef.current = true;
      return;
    }
    if (state === "idle") {
      if (micTestCleanupRef.current) {
        micTestCleanupRef.current();
        micTestCleanupRef.current = null;
        setMicTestActive(false);
        setMicTestLevel(0);
        setMicTestPeak(0);
      }
      captureStateRef.current = "starting";
      setCaptureState("starting");
      setAudioLevel(0);
      setElapsedMs(0);
      setStatusMessage(null);
      snapshotRef.current = null;
      pendingStopRef.current = false;
      pendingCancelRef.current = false;
      try {
        if (prefsRef.current.autoPauseMedia) {
          resumeMediaRef.current = pauseInWindowMedia();
        }
        await invokeNative("start_capture", {
          deviceIndex: selectedMic.index,
          expectedDeviceName: selectedMic.name,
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
          setStatusMessage({ text: "Dictation cancelled." });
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
          await stopCaptureFlowRef.current?.();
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
          setStatusMessage({ text: message ?? "Could not start recording.", isError: true });
        }
      }
      return;
    }

    if (state === "listening") {
      await stopCaptureFlow();
    }
  };

  // Dictionary handlers
  const handleAddDictionaryWord = (wordInput?: string) => {
    const trimmed = (wordInput ?? newWord).trim();
    if (!trimmed) return;
    if (dictionaryWords.some((w) => w.toLowerCase() === trimmed.toLowerCase())) {
      if (!wordInput) setNewWord("");
      return;
    }
    persistDictionary([...dictionaryWords, trimmed]);
    if (!wordInput) setNewWord("");
    setSuggestedWords((prev) => prev.filter((w) => w.toLowerCase() !== trimmed.toLowerCase()));
  };

  const handleRemoveDictionaryWord = (word: string) => {
    persistDictionary(dictionaryWords.filter((w) => w !== word));
  };

  const handleExportDictionary = (format: "json" | "txt") => {
    const content = formatDictionaryExport(dictionaryWords, format);
    downloadTextFile(
      `kaizflow-dictionary.${format}`,
      content,
      format === "json" ? "application/json" : "text/plain;charset=utf-8",
    );
    setStatusMessage({ text: `Exported ${dictionaryWords.length} dictionary words as .${format}.` });
  };

  const handleImportDictionaryFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const raw = await file.text();
      const added = parseDictionaryImport(raw, dictionaryWords);
      if (added.length === 0) {
        setStatusMessage({ text: "No new dictionary words found in file." });
        return;
      }
      persistDictionary([...dictionaryWords, ...added]);
      setStatusMessage({ text: `Imported ${added.length} new dictionary word${added.length === 1 ? "" : "s"}.` });
    } catch {
      setStatusMessage({ text: "Could not read dictionary file.", isError: true });
    }
  };

  // Snippet handlers
  const handleAddSnippet = () => {
    const trigger = newTrigger.trim();
    const expansion = newExpansion.trim();
    if (!trigger || !expansion) return;
    const item: Snippet = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      trigger,
      expansion,
      enabled: true,
    };
    persistSnippets([item, ...snippets]);
    setNewTrigger("");
    setNewExpansion("");
  };

  const handleToggleSnippet = (id: string) => {
    persistSnippets(snippets.map((s) => (s.id === id ? { ...s, enabled: !s.enabled } : s)));
  };

  const handleDeleteSnippet = (id: string) => {
    persistSnippets(snippets.filter((s) => s.id !== id));
  };

  // Live model & tray settings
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

  useEffect(() => {
    invokeNative<boolean>("get_close_to_tray")
      .then(setCloseToTray)
      .catch((error: unknown) => console.warn("Could not load close-to-tray setting", error));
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
      const visible = await invokeNative<boolean>("toggle_overlay");
      setOverlayVisible(visible);
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Could not toggle Flow Bar.", isError: true });
    }
  };

  // Settings preview waveform animation
  useEffect(() => {
    if (activeTab !== "settings") return;
    let rafId = 0;
    const start = performance.now();
    const animate = (now: number) => {
      const t = (now - start) / 1000;
      const synthetic = 0.28 + 0.34 * (0.5 + 0.5 * Math.sin(t * 3.1)) + 0.22 * (0.5 + 0.5 * Math.sin(t * 6.7));
      setPreviewLevel(Math.min(1, Math.max(0.12, synthetic)));
      rafId = window.requestAnimationFrame(animate);
    };
    rafId = window.requestAnimationFrame(animate);
    return () => window.cancelAnimationFrame(rafId);
  }, [activeTab]);

  // Live microphone test meter (Settings)
  const stopMicTest = useCallback(() => {
    if (micTestCleanupRef.current) {
      micTestCleanupRef.current();
      micTestCleanupRef.current = null;
    }
    setMicTestActive(false);
    setMicTestLevel(0);
    setMicTestPeak(0);
  }, []);

  const handleToggleMicTest = async () => {
    if (micTestActive) {
      stopMicTest();
      return;
    }
    setMicTestError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setMicTestError("Microphone testing is unavailable in this environment.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const Ctx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) {
        stream.getTracks().forEach((t) => t.stop());
        setMicTestError("Web Audio API is unavailable.");
        return;
      }
      const ctx = new Ctx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      let rafId = 0;
      let peak = 0;

      const loop = () => {
        analyser.getFloatTimeDomainData(buffer);
        let sum = 0;
        for (let i = 0; i < buffer.length; i++) {
          sum += buffer[i] * buffer[i];
        }
        const rms = Math.sqrt(sum / buffer.length);
        const scaled = Math.min(1, rms * LEVEL_GAIN * prefsRef.current.inputGain);
        peak = Math.max(scaled, peak * 0.985);
        setMicTestLevel(scaled);
        setMicTestPeak(peak);
        rafId = window.requestAnimationFrame(loop);
      };
      rafId = window.requestAnimationFrame(loop);
      setMicTestActive(true);

      micTestCleanupRef.current = () => {
        window.cancelAnimationFrame(rafId);
        source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => undefined);
      };
    } catch {
      setMicTestError("Could not access microphone. Check browser/system mic permissions.");
    }
  };

  useEffect(() => () => stopMicTest(), [stopMicTest]);

  const filteredTranscripts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return transcripts;
    return transcripts.filter((t) => t.text.toLowerCase().includes(q));
  }, [transcripts, searchQuery]);

  // History actions
  const handleCopy = async (id: number, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      setStatusMessage({ text: "Failed to copy to clipboard.", isError: true });
    }
  };

  const handleCopyAll = async () => {
    if (filteredTranscripts.length === 0) return;
    try {
      const text = filteredTranscripts.map((t) => t.text).join("\n\n");
      await navigator.clipboard.writeText(text);
      setCopiedAll(true);
      setTimeout(() => setCopiedAll(false), 1500);
    } catch {
      setStatusMessage({ text: "Failed to copy transcripts.", isError: true });
    }
  };

  const handleExportHistory = (format: "md" | "txt") => {
    if (filteredTranscripts.length === 0) return;
    const content = formatTranscriptsExport(filteredTranscripts, format);
    downloadTextFile(
      `kaizflow-history.${format}`,
      content,
      format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8",
    );
    setStatusMessage({ text: `Exported ${filteredTranscripts.length} transcripts as .${format}.` });
  };

  const handleStartEdit = (item: Transcript) => {
    setEditingId(item.id);
    setEditingText(item.text);
  };

  const handleSaveEdit = (item: Transcript) => {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    if (trimmed !== item.text) {
      const suggestions = suggestDictionaryAdditions(item.text, trimmed, dictionaryWords);
      if (suggestions.length > 0) {
        setSuggestedWords((prev) => {
          const seen = new Set(prev.map((w) => w.toLowerCase()));
          const merged = [...prev];
          for (const word of suggestions) {
            if (!seen.has(word.toLowerCase())) {
              seen.add(word.toLowerCase());
              merged.push(word);
            }
          }
          return merged.slice(0, 12);
        });
      }
      saveTranscriptEdit(item.id, trimmed);
      setTranscripts((prev) => prev.map((t) => (t.id === item.id ? { ...t, text: trimmed } : t)));
      setStatusMessage({
        text:
          suggestions.length > 0
            ? `Transcript updated — ${suggestions.length} new word${suggestions.length === 1 ? "" : "s"} suggested for Dictionary.`
            : "Transcript updated.",
      });
    }
    setEditingId(null);
    setEditingText("");
  };

  const handleDelete = async (id: number) => {
    try {
      await invokeNative("delete_transcript", { id });
      deleteTranscriptEdit(id);
      if (editingId === id) {
        setEditingId(null);
        setEditingText("");
      }
      setTranscripts((prev) => prev.filter((item) => item.id !== id));
    } catch (err) {
      setStatusMessage({ text: err instanceof Error ? err.message : "Could not delete transcript.", isError: true });
    }
  };

  const handleClearAllHistory = async () => {
    const ids = transcripts.map((t) => t.id);
    setEditingId(null);
    setEditingText("");
    setTranscripts([]);
    clearTranscriptEdits();
    await Promise.all(ids.map((id) => invokeNative("delete_transcript", { id }).catch(() => undefined)));
    setStatusMessage({ text: "History cleared." });
  };

  const handleRetentionChange = async (days: RetentionDays) => {
    updatePrefs({ retentionDays: days });
    if (days > 0) {
      const expired = findExpiredTranscriptIds(transcripts, days);
      if (expired.length > 0) {
        const expiredSet = new Set(expired);
        setTranscripts((prev) => prev.filter((t) => !expiredSet.has(t.id)));
        for (const id of expired) {
          deleteTranscriptEdit(id);
          void invokeNative("delete_transcript", { id }).catch(() => undefined);
        }
        setStatusMessage({ text: `Pruned ${expired.length} expired transcript${expired.length === 1 ? "" : "s"}.` });
      }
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

  const cleanupPreviewOutput = useMemo(
    () => processTranscriptText(cleanupSample, prefs, snippets),
    [cleanupSample, prefs, snippets],
  );
  const snippetPreviewOutput = useMemo(
    () => processTranscriptText(snippetTestInput, prefs, snippets),
    [snippetTestInput, prefs, snippets],
  );

  const statusBanner = statusMessage ? (
    <div
      className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2 text-xs ${
        statusMessage.isError
          ? "border-rose-300 bg-rose-50 text-rose-800"
          : "border-emerald-300 bg-emerald-50 text-emerald-800"
      }`}
    >
      <span className="min-w-0 truncate">{statusMessage.text}</span>
      <button
        type="button"
        onClick={() => setStatusMessage(null)}
        className="shrink-0 opacity-70 hover:opacity-100"
        aria-label="Dismiss message"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  ) : null;

  return (
    <div className="flex h-screen w-screen bg-[#FAF8F5] text-[#1C1B18] select-none overflow-hidden">
      {/* Left Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col justify-between border-r border-[#E7E2D8] bg-[#F3F0EA] p-4">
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
              { id: "snippets" as const, label: "Snippets", icon: Zap },
              { id: "dictionary" as const, label: "Dictionary", icon: BookOpen },
              { id: "settings" as const, label: "Settings", icon: Settings },
            ].map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id !== "settings" && micTestActive) stopMicTest();
                  setActiveTab(id);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
                  activeTab === id
                    ? "bg-[#E7E2D8] text-[#1C1B18]"
                    : "text-[#6E6A61] hover:bg-[#EAE5DC] hover:text-[#1C1B18]"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  {label}
                </span>
                {id === "dictionary" && suggestedWords.length > 0 && (
                  <span className="text-[10px] font-semibold text-[#D97757]">{suggestedWords.length}</span>
                )}
              </button>
            ))}
          </nav>
        </div>

        <div className="space-y-2">
          {prefs.incognitoMode && (
            <div className="flex items-center gap-2 rounded-xl border border-[#DDD6C9] bg-[#FAF8F5] px-3 py-2 text-[11px] font-medium text-[#1C1B18]">
              <EyeOff className="h-3.5 w-3.5 text-[#D97757]" />
              <span>Incognito mode active</span>
            </div>
          )}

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
          <div className="flex flex-1 flex-col overflow-hidden px-8 py-6 gap-5">
            {/* Editorial Hero Card */}
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#E7E2D8] bg-[#F5F2EB] p-5">
              <div className="flex items-center gap-4">
                <EditorialWaveIllustration />
                <div>
                  <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">
                    Speak naturally, write effortlessly
                  </h2>
                  <p className="mt-1 text-xs text-[#6E6A61]">
                    {prefs.dictationMode === "toggle" ? "Tap " : "Hold "}
                    <kbd className="rounded border border-[#DCD6CA] bg-[#FAF8F5] px-1.5 py-0.5 text-[11px] font-medium text-[#1C1B18]">
                      Ctrl + Alt + Space
                    </kbd>{" "}
                    in any app, or dictate right here.
                    {prefs.incognitoMode && " History saving is paused."}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {captureState === "listening" && (
                  <button
                    type="button"
                    onClick={() => void cancelCaptureFlow()}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#DCD6CA] bg-white px-3.5 py-2.5 text-xs font-medium text-[#6E6A61] hover:bg-[#EFECE5] hover:text-[#1C1B18]"
                    title="Discard recording (Esc)"
                  >
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                )}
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
                      {prefs.showLiveTimer && (
                        <span className="tabular-nums opacity-90">{formatElapsedTimer(elapsedMs)}</span>
                      )}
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
            </div>

            {statusBanner}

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

            {/* Dictionary suggestions banner from inline edits */}
            {suggestedWords.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E7E2D8] bg-[#F5F2EB] px-3.5 py-2">
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6E6A61]">
                  <span className="font-medium text-[#1C1B18]">Add to dictionary?</span>
                  {suggestedWords.map((word) => (
                    <button
                      key={word}
                      type="button"
                      onClick={() => handleAddDictionaryWord(word)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#DCD6CA] bg-white px-2 py-0.5 text-xs text-[#1C1B18] hover:border-[#1C1B18]"
                    >
                      <Plus className="h-3 w-3 text-[#D97757]" />
                      {word}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setSuggestedWords([])}
                  className="text-[11px] text-[#8C877D] hover:text-[#1C1B18]"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Search & Export Toolbar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[200px] max-w-sm">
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
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyAll()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                  >
                    {copiedAll ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                    {copiedAll ? "Copied All" : "Copy All"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportHistory("md")}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                    title="Export as Markdown"
                  >
                    <FileText className="h-3.5 w-3.5" />
                    .md
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportHistory("txt")}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                    title="Export as plain text"
                  >
                    <Download className="h-3.5 w-3.5" />
                    .txt
                  </button>
                  <button
                    type="button"
                    onClick={() => void handlePasteLast()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                  >
                    <CornerDownLeft className="h-3.5 w-3.5" />
                    Paste Latest
                  </button>
                </div>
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
                      {group.items.map((item) => {
                        const isEditing = editingId === item.id;
                        return (
                          <div
                            key={item.id}
                            className="group flex items-start justify-between gap-4 p-4 hover:bg-[#FAF8F5] transition-colors"
                          >
                            <div className="min-w-0 flex-1">
                              {isEditing ? (
                                <div className="space-y-2">
                                  <textarea
                                    autoFocus
                                    value={editingText}
                                    onChange={(e) => setEditingText(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Escape") {
                                        setEditingId(null);
                                        setEditingText("");
                                      } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                                        handleSaveEdit(item);
                                      }
                                    }}
                                    rows={3}
                                    className="w-full rounded-xl border border-[#1C1B18] bg-white px-3 py-2 text-[13.5px] leading-relaxed text-[#1C1B18] focus:outline-none select-text"
                                  />
                                  <div className="flex items-center gap-2">
                                    <button
                                      type="button"
                                      onClick={() => handleSaveEdit(item)}
                                      className="rounded-lg bg-[#1C1B18] px-3 py-1 text-xs font-medium text-[#FAF8F5] hover:bg-[#33312B]"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingId(null);
                                        setEditingText("");
                                      }}
                                      className="rounded-lg border border-[#E7E2D8] bg-white px-3 py-1 text-xs text-[#6E6A61] hover:bg-[#F3F0EA]"
                                    >
                                      Cancel
                                    </button>
                                    <span className="text-[11px] text-[#8C877D]">Ctrl+Enter to save</span>
                                  </div>
                                </div>
                              ) : (
                                <p
                                  onDoubleClick={() => handleStartEdit(item)}
                                  className="text-[13.5px] leading-relaxed text-[#1C1B18] whitespace-pre-wrap select-text"
                                  title="Double-click to edit"
                                >
                                  {item.text}
                                </p>
                              )}
                              <p className="mt-1.5 text-[11px] text-[#8C877D]">
                                {formatTime(item.created_at)} · {formatDuration(item.duration_ms)} · {countWords(item.text)} words
                              </p>
                            </div>
                            {!isEditing && (
                              <div className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                <button
                                  type="button"
                                  onClick={() => handleStartEdit(item)}
                                  className="rounded-lg p-1.5 text-[#6E6A61] hover:bg-[#EFECE5] hover:text-[#1C1B18]"
                                  title="Edit transcript"
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </button>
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
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {activeTab === "snippets" && (
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6 max-w-2xl">
            <div>
              <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">Snippets</h2>
              <p className="mt-1 text-xs text-[#6E6A61]">
                Define spoken trigger phrases that expand automatically into full text when pasted or saved.
              </p>
            </div>

            <div className="space-y-3 rounded-2xl border border-[#E7E2D8] bg-white p-5">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="snippet-trigger" className="block text-xs font-medium text-[#1C1B18]">
                    Trigger Phrase
                  </label>
                  <input
                    id="snippet-trigger"
                    type="text"
                    value={newTrigger}
                    onChange={(e) => setNewTrigger(e.target.value)}
                    placeholder="e.g. my email"
                    className="mt-1.5 w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2 text-sm text-[#1C1B18] placeholder:text-[#8C877D] focus:border-[#1C1B18] focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="snippet-expansion" className="block text-xs font-medium text-[#1C1B18]">
                    Expands To
                  </label>
                  <input
                    id="snippet-expansion"
                    type="text"
                    value={newExpansion}
                    onChange={(e) => setNewExpansion(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleAddSnippet();
                    }}
                    placeholder="e.g. alex@company.com"
                    className="mt-1.5 w-full rounded-xl border border-[#E7E2D8] bg-[#FAF8F5] px-3 py-2 text-sm text-[#1C1B18] placeholder:text-[#8C877D] focus:border-[#1C1B18] focus:outline-none"
                  />
                </div>
              </div>
              <button
                type="button"
                onClick={handleAddSnippet}
                disabled={!newTrigger.trim() || !newExpansion.trim()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#FAF8F5] hover:bg-[#33312B] disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Snippet
              </button>
            </div>

            <div className="space-y-2">
              {snippets.length === 0 ? (
                <p className="text-xs text-[#8C877D]">No snippets yet. Add a phrase above to speed up repeated typing.</p>
              ) : (
                <div className="divide-y divide-[#E7E2D8] rounded-2xl border border-[#E7E2D8] bg-white">
                  {snippets.map((snippet) => (
                    <div key={snippet.id} className="flex items-center justify-between gap-4 p-4">
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-[#1C1B18]">“{snippet.trigger}”</p>
                        <p className="mt-0.5 truncate text-xs text-[#6E6A61] select-text">{snippet.expansion}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <ToggleSwitch
                          checked={snippet.enabled}
                          onToggle={() => handleToggleSnippet(snippet.id)}
                          label={`Toggle snippet ${snippet.trigger}`}
                        />
                        <button
                          type="button"
                          onClick={() => handleDeleteSnippet(snippet.id)}
                          className="rounded-lg p-1.5 text-[#8C877D] hover:bg-rose-50 hover:text-rose-600"
                          title="Delete snippet"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2 rounded-2xl border border-[#E7E2D8] bg-[#F5F2EB] p-4">
              <label htmlFor="snippet-test" className="block text-xs font-medium text-[#1C1B18]">
                Live Preview
              </label>
              <input
                id="snippet-test"
                type="text"
                value={snippetTestInput}
                onChange={(e) => setSnippetTestInput(e.target.value)}
                className="w-full rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs text-[#1C1B18] focus:border-[#1C1B18] focus:outline-none"
              />
              <p className="text-xs text-[#6E6A61]">
                Output: <span className="font-medium text-[#1C1B18] select-text">{snippetPreviewOutput}</span>
              </p>
            </div>
          </div>
        )}

        {activeTab === "dictionary" && (
          <div className="flex-1 overflow-y-auto px-8 py-6 space-y-6 max-w-2xl">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="font-serif text-2xl font-medium tracking-tight text-[#1C1B18]">Dictionary</h2>
                <p className="mt-1 text-xs text-[#6E6A61]">
                  Add custom names, acronyms, or technical terms so local Whisper recognizes them accurately.
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={dictFileInputRef}
                  type="file"
                  accept=".json,.txt,.csv"
                  onChange={(e) => void handleImportDictionaryFile(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => dictFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA]"
                >
                  <Upload className="h-3.5 w-3.5" />
                  Import
                </button>
                <button
                  type="button"
                  disabled={dictionaryWords.length === 0}
                  onClick={() => handleExportDictionary("json")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA] disabled:opacity-40"
                >
                  <Download className="h-3.5 w-3.5" />
                  JSON
                </button>
                <button
                  type="button"
                  disabled={dictionaryWords.length === 0}
                  onClick={() => handleExportDictionary("txt")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#E7E2D8] bg-white px-3 py-2 text-xs font-medium text-[#1C1B18] hover:bg-[#F3F0EA] disabled:opacity-40"
                >
                  <FileText className="h-3.5 w-3.5" />
                  TXT
                </button>
              </div>
            </div>

            {statusBanner}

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
                onClick={() => handleAddDictionaryWord()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B18] px-4 py-2 text-xs font-medium text-[#FAF8F5] hover:bg-[#33312B]"
              >
                <Plus className="h-3.5 w-3.5" />
                Add
              </button>
            </div>

            {suggestedWords.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-[#E7E2D8] bg-[#F5F2EB] p-4">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-[#1C1B18]">Suggested from your recent edits</p>
                  <button
                    type="button"
                    onClick={() => setSuggestedWords([])}
                    className="text-[11px] text-[#8C877D] hover:text-[#1C1B18]"
                  >
                    Clear
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  {suggestedWords.map((word) => (
                    <button
                      key={word}
                      type="button"
                      onClick={() => handleAddDictionaryWord(word)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#DCD6CA] bg-white px-2.5 py-1 text-xs text-[#1C1B18] hover:border-[#1C1B18]"
                    >
                      <Plus className="h-3 w-3 text-[#D97757]" />
                      {word}
                    </button>
                  ))}
                </div>
              </div>
            )}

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
          <SettingsPanel
            prefs={prefs}
            updatePrefs={updatePrefs}
            updateCleanup={updateCleanup}
            devices={devices}
            selectedMic={selectedMic}
            onSelectDevice={handleSelectDevice}
            micTestActive={micTestActive}
            micTestLevel={micTestLevel}
            micTestPeak={micTestPeak}
            micTestError={micTestError}
            onToggleMicTest={() => void handleToggleMicTest()}
            overlayVisible={overlayVisible}
            onToggleOverlay={() => void handleToggleOverlay()}
            closeToTray={closeToTray}
            onToggleCloseToTray={() => void handleToggleCloseToTray()}
            engineStatus={engineStatus}
            downloadingModel={downloadingModel}
            onDownloadModel={() => void handleDownloadModel()}
            previewLevel={previewLevel}
            cleanupSample={cleanupSample}
            onCleanupSampleChange={setCleanupSample}
            cleanupPreviewOutput={cleanupPreviewOutput}
            transcriptCount={transcripts.length}
            onRetentionChange={(days) => void handleRetentionChange(days)}
            onClearAllHistory={() => void handleClearAllHistory()}
            statusBanner={statusBanner}
          />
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
