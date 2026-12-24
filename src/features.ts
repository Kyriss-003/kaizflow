/**
 * Platform-agnostic Kaizflow feature logic & preference schema.
 *
 * Zero DOM, React, or Tauri dependencies so these exact rules and JSON
 * shapes can be unit-tested in Node and ported 1:1 to Windows Rust or
 * Android Kotlin.
 */

export type WaveformStyle = "bars" | "mirror" | "wave" | "dots";
export type PillTheme = "dark" | "light" | "system";
export type PillSize = "compact" | "standard" | "spacious";
export type DictationMode = "push_to_talk" | "toggle";
export type RetentionDays = 0 | 7 | 30 | 90;

export type Snippet = {
  id: string;
  trigger: string;
  expansion: string;
  enabled: boolean;
};

export type TextCleanupOptions = {
  stripFillers: boolean;
  autoCapitalize: boolean;
  formatLists: boolean;
  smartSpacing: boolean;
};

export type KaizflowPreferences = {
  version: 1;
  waveformStyle: WaveformStyle;
  pillTheme: PillTheme;
  pillSize: PillSize;
  pillOpacity: number; // 0.55 .. 1.0
  showLiveTimer: boolean;
  showLiveWordCount: boolean;
  dictationMode: DictationMode;
  cancelKeyEnabled: boolean;
  chimesEnabled: boolean;
  chimeVolume: number; // 0.0 .. 1.0
  inputGain: number; // 0.5 .. 2.0
  silenceTimeoutSec: number; // 0 = disabled, else seconds
  autoPauseMedia: boolean;
  incognitoMode: boolean;
  retentionDays: RetentionDays;
  cleanup: TextCleanupOptions;
};

export const PREFERENCES_KEY = "kaizflow:preferences";
export const SNIPPETS_KEY = "kaizflow:snippets";
export const TRANSCRIPT_EDITS_KEY = "kaizflow:transcript-edits";

export const DEFAULT_PREFERENCES: KaizflowPreferences = {
  version: 1,
  waveformStyle: "bars",
  pillTheme: "dark",
  pillSize: "standard",
  pillOpacity: 0.95,
  showLiveTimer: true,
  showLiveWordCount: true,
  dictationMode: "push_to_talk",
  cancelKeyEnabled: true,
  chimesEnabled: false,
  chimeVolume: 0.5,
  inputGain: 1.0,
  silenceTimeoutSec: 0,
  autoPauseMedia: false,
  incognitoMode: false,
  retentionDays: 0,
  cleanup: {
    stripFillers: false,
    autoCapitalize: true,
    formatLists: false,
    smartSpacing: true,
  },
};

export function isWaveformStyle(value: unknown): value is WaveformStyle {
  return value === "bars" || value === "mirror" || value === "wave" || value === "dots";
}

function isPillTheme(value: unknown): value is PillTheme {
  return value === "dark" || value === "light" || value === "system";
}

function isPillSize(value: unknown): value is PillSize {
  return value === "compact" || value === "standard" || value === "spacious";
}

function isDictationMode(value: unknown): value is DictationMode {
  return value === "push_to_talk" || value === "toggle";
}

function isRetentionDays(value: unknown): value is RetentionDays {
  return value === 0 || value === 7 || value === 30 || value === 90;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function sanitizePreferences(raw: unknown, legacyWaveform?: unknown): KaizflowPreferences {
  const input = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const rawCleanup =
    typeof input.cleanup === "object" && input.cleanup !== null
      ? (input.cleanup as Record<string, unknown>)
      : {};

  const waveformStyle = isWaveformStyle(input.waveformStyle)
    ? input.waveformStyle
    : isWaveformStyle(legacyWaveform)
      ? legacyWaveform
      : DEFAULT_PREFERENCES.waveformStyle;

  return {
    version: 1,
    waveformStyle,
    pillTheme: isPillTheme(input.pillTheme) ? input.pillTheme : DEFAULT_PREFERENCES.pillTheme,
    pillSize: isPillSize(input.pillSize) ? input.pillSize : DEFAULT_PREFERENCES.pillSize,
    pillOpacity:
      typeof input.pillOpacity === "number" && Number.isFinite(input.pillOpacity)
        ? clamp(input.pillOpacity, 0.55, 1)
        : DEFAULT_PREFERENCES.pillOpacity,
    showLiveTimer:
      typeof input.showLiveTimer === "boolean" ? input.showLiveTimer : DEFAULT_PREFERENCES.showLiveTimer,
    showLiveWordCount:
      typeof input.showLiveWordCount === "boolean"
        ? input.showLiveWordCount
        : DEFAULT_PREFERENCES.showLiveWordCount,
    dictationMode: isDictationMode(input.dictationMode)
      ? input.dictationMode
      : DEFAULT_PREFERENCES.dictationMode,
    cancelKeyEnabled:
      typeof input.cancelKeyEnabled === "boolean"
        ? input.cancelKeyEnabled
        : DEFAULT_PREFERENCES.cancelKeyEnabled,
    chimesEnabled:
      typeof input.chimesEnabled === "boolean" ? input.chimesEnabled : DEFAULT_PREFERENCES.chimesEnabled,
    chimeVolume:
      typeof input.chimeVolume === "number" && Number.isFinite(input.chimeVolume)
        ? clamp(input.chimeVolume, 0, 1)
        : DEFAULT_PREFERENCES.chimeVolume,
    inputGain:
      typeof input.inputGain === "number" && Number.isFinite(input.inputGain)
        ? clamp(input.inputGain, 0.5, 2)
        : DEFAULT_PREFERENCES.inputGain,
    silenceTimeoutSec:
      typeof input.silenceTimeoutSec === "number" && Number.isFinite(input.silenceTimeoutSec)
        ? clamp(Math.round(input.silenceTimeoutSec), 0, 30)
        : DEFAULT_PREFERENCES.silenceTimeoutSec,
    autoPauseMedia:
      typeof input.autoPauseMedia === "boolean"
        ? input.autoPauseMedia
        : DEFAULT_PREFERENCES.autoPauseMedia,
    incognitoMode:
      typeof input.incognitoMode === "boolean" ? input.incognitoMode : DEFAULT_PREFERENCES.incognitoMode,
    retentionDays: isRetentionDays(input.retentionDays)
      ? input.retentionDays
      : DEFAULT_PREFERENCES.retentionDays,
    cleanup: {
      stripFillers:
        typeof rawCleanup.stripFillers === "boolean"
          ? rawCleanup.stripFillers
          : DEFAULT_PREFERENCES.cleanup.stripFillers,
      autoCapitalize:
        typeof rawCleanup.autoCapitalize === "boolean"
          ? rawCleanup.autoCapitalize
          : DEFAULT_PREFERENCES.cleanup.autoCapitalize,
      formatLists:
        typeof rawCleanup.formatLists === "boolean"
          ? rawCleanup.formatLists
          : DEFAULT_PREFERENCES.cleanup.formatLists,
      smartSpacing:
        typeof rawCleanup.smartSpacing === "boolean"
          ? rawCleanup.smartSpacing
          : DEFAULT_PREFERENCES.cleanup.smartSpacing,
    },
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Expands enabled voice snippets in a single pass using case-insensitive
 * whole-phrase matching. Longer triggers take precedence, and expansions
 * are never re-scanned (prevents accidental chaining or infinite loops).
 */
export function applySnippets(text: string, snippets: ReadonlyArray<Snippet>): string {
  if (!text.trim() || snippets.length === 0) return text;
  const active = snippets
    .filter((s) => s.enabled && s.trigger.trim().length > 0 && s.expansion.length > 0)
    .sort((a, b) => b.trigger.trim().length - a.trigger.trim().length);
  if (active.length === 0) return text;

  const lookup = new Map<string, string>();
  const alts: string[] = [];
  for (const snippet of active) {
    const trigger = snippet.trigger.trim();
    const key = trigger.toLowerCase();
    if (lookup.has(key)) continue;
    lookup.set(key, snippet.expansion);
    alts.push(escapeRegExp(trigger));
  }
  const combined = new RegExp(`(?<![A-Za-z0-9'])(?:${alts.join("|")})(?![A-Za-z0-9'])`, "gi");
  return text.replace(combined, (matched) => lookup.get(matched.toLowerCase()) ?? matched);
}

const STANDALONE_FILLER_RE = /(?<![A-Za-z0-9'])(?:um+|uh+|er+|ah+|hmm+)(?![A-Za-z0-9'])\s*,?\s*/gi;
const COMMA_LIKE_RE = /,\s*like\s*,/gi;

/**
 * Applies optional post-transcription cleanup rules in deterministic order.
 */
export function cleanTranscript(text: string, options: TextCleanupOptions): string {
  let out = text;

  if (options.stripFillers) {
    out = out.replace(COMMA_LIKE_RE, ",");
    out = out.replace(STANDALONE_FILLER_RE, "");
    // Clean orphaned leading commas or double commas introduced by stripping fillers.
    out = out.replace(/,\s*,+/g, ",").replace(/(^|[.!?]\s*),\s*/g, "$1");
  }

  if (options.formatLists) {
    out = formatSpokenLists(out);
  }

  const preserved: string[] = [];
  if (options.smartSpacing || options.autoCapitalize) {
    out = out.replace(/(?<![A-Za-z0-9'])(?:i\.e\.|e\.g\.|a\.m\.|p\.m\.)(?![A-Za-z0-9'])/gi, (match) => {
      const token = `@@KZABBR${preserved.length}@@`;
      preserved.push(match);
      return token;
    });
  }

  if (options.smartSpacing) {
    out = out
      .split("\n")
      .map((line) =>
        line
          .replace(/[ \t]{2,}/g, " ")
          .replace(/\s+([,.;:!?])/g, "$1")
          .replace(/([,.;:!?])([^\s\d"'”’)\]])/g, "$1 $2")
          .trim(),
      )
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  if (options.autoCapitalize) {
    // Capitalize standalone lowercase "i" and contractions ("i'm", "i'll", "i've", "i'd").
    out = out.replace(/(?<![A-Za-z0-9'])i(?=(?:'[a-z]+)?(?![A-Za-z0-9']))/g, "I");
    // Capitalize the first letter of the transcript, after sentence terminators, or after list prefixes.
    out = out.replace(/(^|[.!?]\s+|^\s*(?:[-*]|\d+\.)\s+)([a-z])/gm, (_, prefix: string, ch: string) => {
      return prefix + ch.toUpperCase();
    });
  }

  if (preserved.length > 0) {
    out = out.replace(/@@KZABBR(\d+)@@/g, (_, idx: string) => preserved[Number(idx)] ?? "");
  }

  return out;
}

function formatSpokenLists(text: string): string {
  // Handle explicit spoken bullet cues ("bullet foo bullet bar").
  if (/(?<![A-Za-z0-9'])(?:bullet point|bullet|next item)(?![A-Za-z0-9'])/i.test(text)) {
    const parts = text
      .split(/\s*,?\s*(?<![A-Za-z0-9'])(?:bullet point|bullet|next item)(?![A-Za-z0-9'])\s*[:,]?\s*/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 0);
    if (parts.length >= 2) {
      const hasLeadIn = !/^\s*(?:bullet point|bullet|next item)/i.test(text);
      if (hasLeadIn && parts.length >= 3) {
        return `${parts[0]}\n${parts
          .slice(1)
          .map((p) => `- ${p}`)
          .join("\n")}`;
      }
      if (!hasLeadIn) {
        return parts.map((p) => `- ${p}`).join("\n");
      }
    }
  }

  // Handle ordinal cues ("first, ... second, ... third, ...").
  const hasFirst = /(?<![A-Za-z0-9'])first(?:ly)?\s*[,:]/i.test(text);
  const hasSecond = /(?<![A-Za-z0-9'])second(?:ly)?\s*[,:]/i.test(text);
  if (hasFirst && hasSecond) {
    const ordinalSplit = text.split(
      /\s*(?:[,;.]\s*)?(?<![A-Za-z0-9'])(?:first|second|third|fourth|fifth)(?:ly)?(?:\s*[,:])\s*/i,
    );
    const cleaned = ordinalSplit.map((p) => p.trim()).filter((p) => p.length > 0);
    if (cleaned.length >= 2) {
      const startsWithFirst = /^\s*first(?:ly)?\s*[,:]/i.test(text);
      if (startsWithFirst) {
        return cleaned.map((p, i) => `${i + 1}. ${p}`).join("\n");
      }
      if (cleaned.length >= 3) {
        return `${cleaned[0]}\n${cleaned
          .slice(1)
          .map((p, i) => `${i + 1}. ${p}`)
          .join("\n")}`;
      }
    }
  }

  return text;
}

/**
 * Full post-transcription pipeline run after Whisper produces raw text.
 */
export function processTranscriptText(
  rawText: string,
  preferences: Pick<KaizflowPreferences, "cleanup">,
  snippets: ReadonlyArray<Snippet>,
): string {
  const cleaned = cleanTranscript(rawText, preferences.cleanup);
  return applySnippets(cleaned, snippets);
}

/**
 * Parses JSON, CSV, or newline-delimited dictionary import payloads and
 * deduplicates against existing words (case-insensitive).
 */
export function parseDictionaryImport(raw: string, existing: ReadonlyArray<string> = []): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  let candidates: string[] = [];
  if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        candidates = parsed.filter((x): x is string => typeof x === "string");
      } else if (
        typeof parsed === "object" &&
        parsed !== null &&
        Array.isArray((parsed as { words?: unknown }).words)
      ) {
        candidates = (parsed as { words: unknown[] }).words.filter(
          (x): x is string => typeof x === "string",
        );
      }
    } catch {
      candidates = trimmed.split(/[\r\n,;]+/);
    }
  } else {
    candidates = trimmed.split(/[\r\n,;]+/);
  }

  const seen = new Set(existing.map((w) => w.trim().toLowerCase()));
  const added: string[] = [];
  for (const item of candidates) {
    const clean = item.trim().replace(/^["']+|["']+$/g, "");
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(clean);
  }
  return added;
}

export function formatDictionaryExport(words: ReadonlyArray<string>, format: "json" | "txt"): string {
  if (format === "txt") {
    return words.join("\n");
  }
  return JSON.stringify({ version: 1, words }, null, 2);
}

const COMMON_STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "has", "had",
  "was", "were", "are", "but", "not", "you", "your", "our", "their", "they",
  "will", "would", "could", "should", "can", "into", "onto", "about", "just",
  "more", "some", "also", "very", "here", "there", "when", "what", "which",
  "then", "than", "been", "being", "over", "under", "after", "before",
]);

/**
 * Compares original and edited transcripts to suggest newly corrected
 * words/names (length >= 3) for one-click addition to the custom dictionary.
 */
export function suggestDictionaryAdditions(
  originalText: string,
  editedText: string,
  existingWords: ReadonlyArray<string>,
): string[] {
  const existing = new Set(existingWords.map((w) => w.trim().toLowerCase()));
  const extract = (text: string) =>
    text
      .split(/[\s,.;:!?()[\]{}"“”]+/)
      .map((w) => w.replace(/^'+|'+$/g, "").trim())
      .filter((w) => w.length >= 3 && /[A-Za-z]/.test(w));

  const originalSet = new Set(extract(originalText).map((w) => w.toLowerCase()));
  const suggestions: string[] = [];
  const seen = new Set<string>();

  for (const word of extract(editedText)) {
    const key = word.toLowerCase();
    if (
      COMMON_STOPWORDS.has(key) ||
      originalSet.has(key) ||
      existing.has(key) ||
      seen.has(key)
    ) {
      continue;
    }
    seen.add(key);
    suggestions.push(word);
  }
  return suggestions.slice(0, 6);
}

export type ExportableTranscript = {
  id: number;
  text: string;
  created_at: number;
  duration_ms: number;
};

export function formatTranscriptsExport(
  transcripts: ReadonlyArray<ExportableTranscript>,
  format: "md" | "txt",
): string {
  if (format === "md") {
    const lines = ["# Kaizflow Transcript History", ""];
    for (const t of transcripts) {
      const stamp = new Date(t.created_at).toLocaleString();
      const secs = Math.max(0, Math.round(t.duration_ms / 1000));
      lines.push(`## ${stamp} (${secs}s)`);
      lines.push("");
      lines.push(t.text);
      lines.push("");
    }
    return lines.join("\n").trimEnd() + "\n";
  }

  return (
    transcripts
      .map((t) => `[${new Date(t.created_at).toLocaleString()}] ${t.text}`)
      .join("\n\n") + "\n"
  );
}

export function findExpiredTranscriptIds(
  transcripts: ReadonlyArray<Pick<ExportableTranscript, "id" | "created_at">>,
  retentionDays: RetentionDays,
  nowMs: number = Date.now(),
): number[] {
  if (retentionDays <= 0) return [];
  const cutoff = nowMs - retentionDays * 24 * 60 * 60 * 1000;
  return transcripts.filter((t) => t.created_at < cutoff).map((t) => t.id);
}

export function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

export function formatElapsedTimer(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}
