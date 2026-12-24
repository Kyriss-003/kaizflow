import assert from "node:assert/strict";
import {
  DEFAULT_PREFERENCES,
  applySnippets,
  cleanTranscript,
  countWords,
  findExpiredTranscriptIds,
  formatDictionaryExport,
  formatElapsedTimer,
  formatTranscriptsExport,
  parseDictionaryImport,
  processTranscriptText,
  sanitizePreferences,
  suggestDictionaryAdditions,
} from "../src/features.ts";

// Preferences sanitization & legacy waveform migration.
const migrated = sanitizePreferences({ pillOpacity: 0.2, silenceTimeoutSec: 99 }, "wave");
assert.equal(migrated.waveformStyle, "wave");
assert.equal(migrated.pillOpacity, 0.55);
assert.equal(migrated.silenceTimeoutSec, 30);
assert.equal(migrated.cleanup.autoCapitalize, DEFAULT_PREFERENCES.cleanup.autoCapitalize);

// Snippets: longest trigger wins, case-insensitive, whole-phrase boundary.
const snippets = [
  { id: "1", trigger: "my email", expansion: "me@example.com", enabled: true },
  { id: "2", trigger: "my work email", expansion: "work@company.com", enabled: true },
  { id: "3", trigger: "disabled", expansion: "SHOULD_NOT_RUN", enabled: false },
  { id: "4", trigger: "alpha", expansion: "beta $&", enabled: true },
  { id: "5", trigger: "beta", expansion: "CHAINED", enabled: true },
];
assert.equal(
  applySnippets("Send to my work email or my email (disabled).", snippets),
  "Send to work@company.com or me@example.com (disabled).",
);
// Single-pass prevents snippet chaining and preserves "$&" verbatim.
assert.equal(applySnippets("alpha and beta", snippets), "beta $& and CHAINED");
// "i.e." abbreviation stays lowercase while standalone "i" and "i." capitalize.
assert.equal(
  cleanTranscript("i mean, i.e. shipped, said i.", {
    stripFillers: false,
    autoCapitalize: true,
    formatLists: false,
    smartSpacing: true,
  }),
  "I mean, i.e. shipped, said I.",
);

// Smart cleanup: fillers, spacing, capitalization, standalone i.
assert.equal(
  cleanTranscript("um, i think, like, we should ship  this , right ?", {
    stripFillers: true,
    autoCapitalize: true,
    formatLists: false,
    smartSpacing: true,
  }),
  "I think, we should ship this, right?",
);

// Spoken list formatting.
assert.equal(
  cleanTranscript("bullet buy milk bullet walk dog", {
    stripFillers: false,
    autoCapitalize: true,
    formatLists: true,
    smartSpacing: true,
  }),
  "- Buy milk\n- Walk dog",
);
assert.equal(
  cleanTranscript("tasks: first, review PR. second, deploy build.", {
    stripFillers: false,
    autoCapitalize: true,
    formatLists: true,
    smartSpacing: true,
  }),
  "Tasks:\n1. Review PR\n2. Deploy build.",
);

// Combined pipeline cleans speech first, then expands snippets verbatim (preserving emails/URLs).
assert.equal(
  processTranscriptText(
    "um send it to my email",
    { cleanup: { stripFillers: true, autoCapitalize: true, formatLists: false, smartSpacing: true } },
    snippets,
  ),
  "Send it to me@example.com",
);

// Dictionary import/export & deduplication.
const exported = formatDictionaryExport(["Kaizflow", "Tauri"], "json");
assert.deepEqual(parseDictionaryImport(exported, ["kaizflow"]), ["Tauri"]);
assert.deepEqual(parseDictionaryImport("Kubernetes, Whisper\ntauri; Rust", ["Rust"]), [
  "Kubernetes",
  "Whisper",
  "tauri",
]);

// Edit-based dictionary suggestions.
assert.deepEqual(
  suggestDictionaryAdditions("we use case flow today", "we use Kaizflow with Whisper today", ["today"]),
  ["Kaizflow", "Whisper"],
);

// Retention cutoff.
const now = 1_700_000_000_000;
const day = 86_400_000;
assert.deepEqual(
  findExpiredTranscriptIds(
    [
      { id: 1, created_at: now - 10 * day },
      { id: 2, created_at: now - 2 * day },
    ],
    7,
    now,
  ),
  [1],
);
assert.deepEqual(findExpiredTranscriptIds([{ id: 1, created_at: now - 100 * day }], 0, now), []);

// Export formatting & misc helpers.
const md = formatTranscriptsExport(
  [{ id: 1, text: "Hello world", created_at: now, duration_ms: 4000 }],
  "md",
);
assert.ok(md.includes("# Kaizflow Transcript History"));
assert.ok(md.includes("Hello world"));
assert.equal(countWords("  one two  three "), 3);
assert.equal(formatElapsedTimer(65_400), "1:05");

console.log("feature tests passed");
