# Cross-Platform Feature Contract (Windows & Android)

All 10 features are implemented in the shared frontend/logic layer (`src/features.ts`, `src/sound.ts`, `src/WaveformVisualizer.tsx`) using **zero DOM/Tauri dependencies** inside `src/features.ts`.

> **Note:** Although `agents.md` describes an Android Kotlin build (`android/` + `src-tauri/src/android_jni.rs`), those files were not included in this imported repository snapshot. This document defines the exact contract to mirror them cleanly in your Android codebase.

## Storage Keys (Shared JSON Schema)

| Key | Type | Notes |
|---|---|---|
| `kaizflow:preferences` | `KaizflowPreferences` (`version: 1`) | Persisted in webview `localStorage` on Windows and `SharedPreferences` / DataStore JSON on Android. |
| `kaizflow:snippets` | `Snippet[]` | `{ id, trigger, expansion, enabled }[]` — longest enabled trigger wins, case-insensitive whole-phrase match. |
| `kaizflow:dictionary` | `string[]` | Existing dictionary list; import/export supports JSON `{ version: 1, words }`, CSV, or newline TXT. |
| `kaizflow:transcript-edits` | `Record<string, string>` | Maps `transcript.id` → edited text overlay (no breaking SQLite schema change required). |

## Cross-Window Events (Windows Tauri)

- `preferences-changed` → full `KaizflowPreferences` object
- `waveform-style-changed` → `WaveformStyle` (`"bars" | "mirror" | "wave" | "dots"`)
- `snippets-changed` → `Snippet[]`

Both `storage` events and Tauri events are handled in `src/App.tsx` so the Flow Bar updates live.

## Feature Mapping: Windows vs. Android

| # | Feature | Shared / Windows Implementation | Android Kotlin Port |
|---|---|---|---|
| 1 | Snippets & Voice Shortcuts | `applySnippets()` in `src/features.ts`, run before paste/store in `finishDictation`. | Mirror `applySnippets()` in Kotlin before committing text via `InputConnection` / clipboard. |
| 2 | Smart Text Cleanup | `cleanTranscript()` (`stripFillers`, `autoCapitalize`, `formatLists`, `smartSpacing`). | Mirror exact regex pipeline in `TextCleanup.kt` after `nativeStopCapture` returns text. |
| 3 | Dictionary Import/Export & Suggestions | `parseDictionaryImport()`, `formatDictionaryExport()`, `suggestDictionaryAdditions()`. | Use Android Storage Access Framework (`OpenDocument` / `CreateDocument`) with same JSON/TXT format. |
| 4 | Inline Transcript Editing & Export | Edit overlay persisted in `kaizflow:transcript-edits`; MD/TXT export via `formatTranscriptsExport()`. | Store edits in Room/SQLite (`UPDATE transcripts SET text = ? WHERE id = ?`) or matching JSON map. |
| 5 | Recording Chimes | Synthesized offline Web Audio cues in `src/sound.ts` (`start`, `stop`, `complete`, `cancel`). | Trigger `ToneGenerator` or small synthesized PCM cues via `AudioTrack` respecting `chimeVolume`. |
| 6 | Dictation Modes & Esc Cancel | `dictationMode`: `"push_to_talk"` vs `"toggle"`; `Esc` or `X` discards recording without transcribing. | Map PillService press/tap to same flag; add cancel button on `PillService` overlay. |
| 7 | Live Mic Check & Gain | Web Audio RMS + peak meter in Settings; `inputGain` (`0.5–2.0`) scales visualizer & silence threshold. | Bind meter to `AudioRecord` RMS callback with matching `inputGain` multiplier. |
| 8 | Auto-Pause Media & Silence Timeout | Silence timer runs in both windows; HTML `<audio>/<video>` paused in-window. | Native hook: Windows SMTC (`GlobalSystemMediaTransportControlsSessionManager`) / Android `AudioManager.requestAudioFocus(AUDIOFOCUS_GAIN_TRANSIENT)` when `autoPauseMedia` is true. |
| 9 | Flow Bar Appearance | `waveformStyle`, `pillTheme` (`dark`/`light`/`system`), `pillSize`, `pillOpacity`, `showLiveTimer`, `showLiveWordCount`. | Mirror in `PillService.kt` Compose/View styling and `WaveformView`. |
| 10 | History Retention & Incognito | `findExpiredTranscriptIds()` prunes on load/change; incognito deletes row immediately after paste; two-step clear all. | Native optimization: pass `persist = !incognitoMode` into `transcribe_capture` / JNI and run SQL `DELETE WHERE created_at < cutoff` on startup. |

## Recommended Optional Native Rust Upgrades (Windows)

Once back on Windows with Cargo/libclang installed, these optional commands can replace the zero-Rust frontend workarounds cleanly:
1. `update_transcript(id: i64, text: String)` → `UPDATE transcripts SET text = ?2 WHERE id = ?1` (replaces `kaizflow:transcript-edits`).
2. `clear_transcripts()` → `DELETE FROM transcripts` (replaces looped `delete_transcript`).
3. Pass `persist: bool` to `transcribe_capture` / `store_transcript` to avoid inserting + deleting in incognito mode.
4. Windows SMTC pause/resume hook gated by `autoPauseMedia`.
