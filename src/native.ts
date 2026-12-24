import {
  DEFAULT_PREFERENCES,
  PREFERENCES_KEY,
  SNIPPETS_KEY,
  TRANSCRIPT_EDITS_KEY,
  processTranscriptText,
  sanitizePreferences,
  type KaizflowPreferences,
  type Snippet,
  type WaveformStyle,
} from "./features.ts";

export type { KaizflowPreferences, Snippet, WaveformStyle } from "./features.ts";
export { isWaveformStyle } from "./features.ts";

export type CaptureState = "idle" | "starting" | "listening" | "stopping" | "processing";
export type CaptureSummary = { duration_ms: number; sample_rate: number; sample_count: number };
export type Transcript = { id: number; text: string; created_at: number; duration_ms: number };
export type EngineStatus = { state: "loading" | "ready" | "missing_model" | "error"; message: string | null };
export type ShortcutStatus = { registered: boolean; message: string | null };
export type PasteResult = { inserted: boolean; copied_to_clipboard: boolean; message: string };
export type AudioInputDevice = { index: number; name: string; is_default: boolean };
export type LiveSnapshot = { text: string; samples: number; at: number };

export const MICROPHONE_KEY = "kaizflow:microphone";
export const DICTIONARY_KEY = "kaizflow:dictionary";
export const OVERLAY_POSITION_KEY = "kaizflow:overlay-position";
export const WAVEFORM_STYLE_KEY = "kaizflow:waveform-style";

export const WAVEFORM_STYLES: ReadonlyArray<{ id: WaveformStyle; label: string }> = [
  { id: "bars", label: "Bars" },
  { id: "mirror", label: "Mirror" },
  { id: "wave", label: "Wave" },
  { id: "dots", label: "Dots" },
];
/** RMS level gain applied to `capture-level` events in both windows. */
export const LEVEL_GAIN = 6.5;
/** Waveform bar weights for the overlay pill (9 bars). */
export const PILL_WAVE_BARS = [0.45, 0.72, 1.0, 0.85, 0.65, 0.92, 0.78, 0.55, 0.4];
/** Waveform bar weights for the dashboard hero button (12 bars, first 7 shown). */
export const DASH_WAVE_BARS = [0.35, 0.58, 0.82, 1.0, 0.72, 0.9, 0.95, 0.68, 0.85, 0.6, 0.45, 0.3];

export function getSavedMic(): { index: number | null; name: string | null } {
  try {
    const raw = localStorage.getItem(MICROPHONE_KEY);
    if (!raw) return { index: null, name: null };
    const parsed = JSON.parse(raw) as { index?: unknown; name?: unknown };
    const index = typeof parsed.index === "number" ? parsed.index : null;
    const name = typeof parsed.name === "string" ? parsed.name : null;
    if (index !== null && name !== null) return { index, name };
  } catch {
    // Fallback to system default (storage unavailable in browser preview).
  }
  return { index: null, name: null };
}

export function saveMic(index: number | null, name: string | null): void {
  try {
    if (index === null || name === null) localStorage.removeItem(MICROPHONE_KEY);
    else localStorage.setItem(MICROPHONE_KEY, JSON.stringify({ index, name }));
  } catch {
    // Selection still applies for the current session.
  }
}

export function getSavedDictionary(): string[] {
  try {
    const raw = localStorage.getItem(DICTIONARY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((w): w is string => typeof w === "string") : [];
  } catch {
    return [];
  }
}

export function getDictionaryPrompt(): string | null {
  const words = getSavedDictionary().filter((w) => w.trim().length > 0);
  return words.length > 0 ? words.join(", ") : null;
}

export function getSavedPreferences(): KaizflowPreferences {
  try {
    const raw = localStorage.getItem(PREFERENCES_KEY);
    const legacyWaveform = localStorage.getItem(WAVEFORM_STYLE_KEY);
    if (!raw) return sanitizePreferences(null, legacyWaveform);
    return sanitizePreferences(JSON.parse(raw), legacyWaveform);
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function savePreferences(prefs: KaizflowPreferences): void {
  try {
    localStorage.setItem(PREFERENCES_KEY, JSON.stringify(prefs));
    localStorage.setItem(WAVEFORM_STYLE_KEY, prefs.waveformStyle);
  } catch {
    // Selection still applies for the current session.
  }
  emitCrossWindow("preferences-changed", prefs);
  emitCrossWindow("waveform-style-changed", prefs.waveformStyle);
}

export function getSavedWaveformStyle(): WaveformStyle {
  return getSavedPreferences().waveformStyle;
}

export function saveWaveformStyle(style: WaveformStyle): void {
  const current = getSavedPreferences();
  savePreferences({ ...current, waveformStyle: style });
}

export function getSavedSnippets(): Snippet[] {
  try {
    const raw = localStorage.getItem(SNIPPETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is Snippet =>
        typeof item === "object" &&
        item !== null &&
        typeof (item as Snippet).id === "string" &&
        typeof (item as Snippet).trigger === "string" &&
        typeof (item as Snippet).expansion === "string" &&
        typeof (item as Snippet).enabled === "boolean",
    );
  } catch {
    return [];
  }
}

export function saveSnippets(snippets: Snippet[]): void {
  try {
    localStorage.setItem(SNIPPETS_KEY, JSON.stringify(snippets));
  } catch {
    // Keep session usable if storage is unavailable.
  }
  emitCrossWindow("snippets-changed", snippets);
}

export function getTranscriptEdits(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TRANSCRIPT_EDITS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveTranscriptEdit(id: number, text: string): void {
  try {
    const edits = getTranscriptEdits();
    edits[String(id)] = text;
    localStorage.setItem(TRANSCRIPT_EDITS_KEY, JSON.stringify(edits));
  } catch {
    // Best-effort persistence overlay until native update_transcript is added.
  }
}

export function deleteTranscriptEdit(id: number): void {
  try {
    const edits = getTranscriptEdits();
    if (!(String(id) in edits)) return;
    delete edits[String(id)];
    localStorage.setItem(TRANSCRIPT_EDITS_KEY, JSON.stringify(edits));
  } catch {
    // Ignore storage failures.
  }
}

export function clearTranscriptEdits(): void {
  try {
    localStorage.removeItem(TRANSCRIPT_EDITS_KEY);
  } catch {
    // Ignore storage failures.
  }
}

export function applyTranscriptEdits(items: Transcript[]): Transcript[] {
  const edits = getTranscriptEdits();
  return items.map((item) => {
    const override = edits[String(item.id)];
    return typeof override === "string" ? { ...item, text: override } : item;
  });
}

export function emitCrossWindow(event: string, payload: unknown): void {
  const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
  if (!runtimeWindow.__TAURI_INTERNALS__) return;
  void import("@tauri-apps/api/event")
    .then(({ emit }) => emit(event, payload))
    .catch((error: unknown) => console.warn(`Could not emit ${event}`, error));
}

export function resolveEffectivePillTone(theme: KaizflowPreferences["pillTheme"]): "light" | "dark" {
  // Returns waveform tone: "light" ink for dark pill, "dark" ink for light pill.
  if (theme === "light") return "dark";
  if (theme === "dark") return "light";
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "dark";
  }
  return "light";
}

export function isTauriRuntime(): boolean {
  return Boolean((window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

const browserPreviewState: {
  capturing: boolean;
  captureStartedAt: number;
  closeToTray: boolean;
  overlayVisible: boolean;
  nextTranscriptId: number;
  transcripts: Transcript[];
} = {
  capturing: false,
  captureStartedAt: 0,
  closeToTray: true,
  overlayVisible: true,
  nextTranscriptId: 1,
  transcripts: [],
};

async function invokeBrowserStub<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  switch (command) {
    case "get_transcription_status":
      return { state: "ready", message: "Browser preview mode" } satisfies EngineStatus as T;
    case "get_shortcut_status":
      return { registered: false, message: "Global shortcuts require the desktop app." } satisfies ShortcutStatus as T;
    case "list_input_devices":
      return [{ index: 0, name: "Default Microphone", is_default: true }] satisfies AudioInputDevice[] as T;
    case "list_transcripts":
      return [...browserPreviewState.transcripts] as T;
    case "get_capture_status":
      return (browserPreviewState.capturing ? "listening" : "idle") as T;
    case "start_capture":
      browserPreviewState.capturing = true;
      browserPreviewState.captureStartedAt = Date.now();
      return undefined as T;
    case "stop_capture": {
      const durationMs = browserPreviewState.captureStartedAt
        ? Math.max(0, Date.now() - browserPreviewState.captureStartedAt)
        : 0;
      browserPreviewState.capturing = false;
      browserPreviewState.captureStartedAt = 0;
      const sampleCount = Math.round((durationMs / 1000) * 16_000);
      return { duration_ms: durationMs, sample_rate: 16_000, sample_count: sampleCount } satisfies CaptureSummary as T;
    }
    case "transcribe_live_snapshot":
      return { text: "", samples: 0 } as T;
    case "transcribe_tail":
      return "" as T;
    case "store_transcript": {
      const text = typeof args?.text === "string" ? args.text : "";
      const durationMs = typeof args?.durationMs === "number" ? args.durationMs : 0;
      const entry: Transcript = {
        id: browserPreviewState.nextTranscriptId++,
        text,
        created_at: Date.now(),
        duration_ms: durationMs,
      };
      browserPreviewState.transcripts = [entry, ...browserPreviewState.transcripts];
      return entry as T;
    }
    case "transcribe_capture": {
      const durationMs = typeof args?.durationMs === "number" ? args.durationMs : 0;
      const entry: Transcript = {
        id: browserPreviewState.nextTranscriptId++,
        text: "Local Whisper transcription requires the Tauri desktop app.",
        created_at: Date.now(),
        duration_ms: durationMs,
      };
      browserPreviewState.transcripts = [entry, ...browserPreviewState.transcripts];
      return entry as T;
    }
    case "delete_transcript": {
      const id = typeof args?.id === "number" ? args.id : null;
      if (id !== null) {
        browserPreviewState.transcripts = browserPreviewState.transcripts.filter((t) => t.id !== id);
      }
      return undefined as T;
    }
    case "insert_last_transcript": {
      const targetId = typeof args?.id === "number" ? args.id : null;
      const target =
        targetId !== null
          ? browserPreviewState.transcripts.find((t) => t.id === targetId)
          : browserPreviewState.transcripts[0];
      let copied = false;
      if (target && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(target.text);
          copied = true;
        } catch {
          copied = false;
        }
      }
      return {
        inserted: false,
        copied_to_clipboard: copied,
        message: copied
          ? "Copied latest transcript to clipboard (auto-paste requires the desktop app)."
          : "Auto-paste requires the desktop app.",
      } satisfies PasteResult as T;
    }
    case "get_close_to_tray":
      return browserPreviewState.closeToTray as T;
    case "set_close_to_tray":
      browserPreviewState.closeToTray = Boolean(args?.enabled);
      return undefined as T;
    case "get_overlay_visible":
      return browserPreviewState.overlayVisible as T;
    case "toggle_overlay":
      browserPreviewState.overlayVisible = !browserPreviewState.overlayVisible;
      return browserPreviewState.overlayVisible as T;
    case "set_overlay_mode":
      return undefined as T;
    case "download_whisper_model":
      return { state: "ready", message: "Browser preview mode — no model download required." } satisfies EngineStatus as T;
    default:
      throw new Error(`Unsupported command in browser preview: ${command}`);
  }
}

export async function invokeNative<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const runtimeWindow = window as Window & { __TAURI_INTERNALS__?: unknown };
  if (!runtimeWindow.__TAURI_INTERNALS__) {
    return invokeBrowserStub<T>(command, args);
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(command, args);
}

/**
 * Ask the backend whether capture is currently active. Frontends use this
 * to resync after a failed start/stop instead of matching error strings.
 */
export async function queryCaptureActive(): Promise<boolean> {
  try {
    const status = await invokeNative<string>("get_capture_status");
    return status === "listening";
  } catch (error) {
    console.warn("Could not query capture status; assuming idle", error);
    return false;
  }
}

function normalizeWord(word: string): string {
  return word.toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, "");
}

/** Longest normalized-word overlap (≤12) between base suffix and tail prefix. */
export function findWordOverlap(baseWords: string[], tailWords: string[]): number {
  const maxOverlap = Math.min(12, baseWords.length, tailWords.length);
  for (let k = maxOverlap; k > 0; k--) {
    const baseSuffix = baseWords.slice(-k).map(normalizeWord);
    const tailPrefix = tailWords.slice(0, k).map(normalizeWord);
    if (baseSuffix.every((w, i) => w.length > 0 && w === tailPrefix[i])) {
      return k;
    }
  }
  return 0;
}

/**
 * Merges a live snapshot transcript with the tail transcript (which
 * overlaps the snapshot by ~2s of audio). Drops the longest word overlap
 * between the snapshot suffix and tail prefix.
 */
export function mergeTranscripts(snapshotText: string, tailText: string): string {
  const base = snapshotText.trim();
  const tail = tailText.trim();
  if (!base) return tail;
  if (!tail) return base;
  const baseWords = base.split(/\s+/);
  const tailWords = tail.split(/\s+/);
  const overlap = findWordOverlap(baseWords, tailWords);
  return [...baseWords, ...tailWords.slice(overlap)].join(" ");
}

/**
 * Finishes a dictation after stop_capture: reuses a fresh live snapshot
 * plus a short tail transcription when available (fast path), otherwise
 * transcribes the full recording. Returns the stored transcript.
 */
export async function finishDictation(
  summary: CaptureSummary,
  snapshot: LiveSnapshot | null,
  prompt: string | null,
  options?: { preferences?: KaizflowPreferences; snippets?: Snippet[] },
): Promise<Transcript> {
  const prefs = options?.preferences ?? getSavedPreferences();
  const snippets = options?.snippets ?? getSavedSnippets();
  const postProcess = (raw: string) => processTranscriptText(raw, prefs, snippets);

  // The snapshot's sample count lags real time by however long its
  // transcription took, so allow up to ~10s of uncovered audio: the tail
  // transcription below covers that gap (still far cheaper than a full
  // re-transcription on long recordings) (S-05).
  const fresh =
    snapshot !== null &&
    snapshot.text.trim().length > 0 &&
    snapshot.samples >= 16_000 &&
    Date.now() - snapshot.at < 15_000 &&
    snapshot.samples >= summary.sample_count - 160_000;
  if (fresh && snapshot) {
    const fromSample = Math.max(0, snapshot.samples - 32_000);
    const tailText = await invokeNative<string>("transcribe_tail", {
      fromSample,
      prompt,
    });
    const tail = tailText.trim();
    if (tail.length === 0) {
      // Only trust the snapshot alone when it covers essentially all of
      // the audio; otherwise speech after the snapshot would be lost
      // silently, so fall through to a full transcription (S-15).
      if (snapshot.samples >= summary.sample_count - 8_000) {
        return invokeNative<Transcript>("store_transcript", {
          text: postProcess(snapshot.text),
          durationMs: summary.duration_ms,
        });
      }
    }
    const overlap = findWordOverlap(snapshot.text.trim().split(/\s+/), tail.split(/\s+/));
    if (overlap > 0) {
      const merged = mergeTranscripts(snapshot.text, tail);
      return invokeNative<Transcript>("store_transcript", {
        text: postProcess(merged),
        durationMs: summary.duration_ms,
      });
    }
    // No confident overlap: the tail wording differs from the snapshot, so
    // merging could duplicate speech. Fall through to a full transcription.
  }
  const raw = await invokeNative<Transcript>("transcribe_capture", {
    durationMs: summary.duration_ms,
    prompt,
  });
  const processed = postProcess(raw.text);
  if (processed !== raw.text && processed.trim().length > 0) {
    // Store the cleaned/snippet-expanded version so insert_last_transcript
    // pastes the exact transformed text on Windows without requiring a Rust change.
    const stored = await invokeNative<Transcript>("store_transcript", {
      text: processed,
      durationMs: summary.duration_ms,
    });
    await invokeNative("delete_transcript", { id: raw.id }).catch((error: unknown) =>
      console.warn("Could not remove uncleaned raw transcript", error),
    );
    emitCrossWindow("transcript-deleted", raw.id);
    return stored;
  }
  return raw;
}
