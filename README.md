# Kaizflow

A Windows-first, local-first voice transcription overlay. It includes the Tauri + React shell, microphone capture/resampling, an offline Whisper transcription worker, local SQLite transcript history, a global dictation shortcut, and Windows text insertion with clipboard fallback. The selected microphone and dragged overlay position are persisted locally in the webview storage. Kaizflow currently targets Windows 10/11 only; macOS, Linux, and mobile are not supported yet (some features silently degrade off-Windows and are not recommended there).

## Development prerequisites

- Windows 10/11 with WebView2 Runtime
- Node.js 18+ and pnpm
- Rust stable toolchain and the Visual Studio C++ build tools
- CMake and official LLVM/Clang for `whisper-rs`. Set `LIBCLANG_PATH` to the
  LLVM `bin` directory containing `libclang.dll` (for example,
  `C:\Program Files\LLVM\bin`). Do not point it at `libclang-cpp.dll`.

## Run

```powershell
pnpm install
pnpm tauri dev
```

### Build the installer (end users)

```powershell
pnpm tauri build
```

This builds the frontend, compiles the Rust app in release mode (with
Tauri’s `custom-protocol` feature so the embedded UI loads), and produces a
self-contained Windows installer plus the standalone `kaizflow.exe` under
`src-tauri/target/release/bundle/`. End users only need the installer —
CMake/Clang/Rust are build-machine prerequisites, not runtime ones.

For the `whisper-rs` build script to find its tools, set these environment
variables before building (adjust paths to your machine):

```powershell
$env:LIBCLANG_PATH = "C:\Program Files\LLVM\bin"   # dir containing libclang.dll
$env:CMAKE = "C:\Program Files\CMake\bin\cmake.exe"
```

> Note: building with a bare `cargo build --release` (without
> `--features custom-protocol`) produces a binary whose UI never loads.
> Always build through `pnpm tauri build`.

The frontend can also be checked independently with `pnpm build`. The overlay
pill starts centered at the bottom of the current monitor; it can be
dragged and snaps to any screen edge, and its position is persisted across
restarts (clamped to a connected monitor when restored). The main
dashboard window opens alongside it, and the selected microphone is stored
locally so it survives restarts. Captured PCM stays in memory and is not sent over
Tauri IPC or saved to disk. Successful transcripts are stored in the local
SQLite database under Tauri's app-data directory.

## Local Whisper model

The transcription worker uses the multilingual Tiny model
(`ggml-tiny.bin`, ~75 MB) stored at `<app-data>/models/ggml-tiny.bin`.
On first run, if the model is missing or invalid, Kaizflow downloads it
automatically from the [whisper.cpp model repository](https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny.bin)
(pinned to an immutable revision; the downloaded file's exact size and
`ggml` header are validated before use, and the **Download Model** button
re-downloads to repair a corrupt file)
using `curl.exe`, and the dashboard shows a downloading state (spinner and
status text; byte-level progress is not reported). You can also
place the file at that path manually, or use the **Download Model** button
in Settings. The dashboard’s “Local Whisper” card shows the engine status
(ready / loading / missing) and offers the download button when the model
is missing. Model loading and inference run on a dedicated Rust worker
thread; Whisper uses at most eight CPU threads. The SQLite transcript
database is initialized locally at startup and stores transcript text,
creation time, and recording duration.

The production Content Security Policy restricts scripts/styles to bundled
assets, Tauri IPC to its local transport, and blocks frames and form submissions.
The development policy permits only the configured loopback Vite server. The
default global shortcut is `Ctrl + Alt + Space`; registration conflicts are
reported in Settings instead of preventing startup. `Ctrl + Win` alone is not a
valid global shortcut, and `Ctrl + Win + Space` conflicts with Windows input
switching.

## Testing

`pnpm lint` and `pnpm test` invoke Cargo and therefore need the same
`LIBCLANG_PATH`/`CMAKE` environment variables as a build (see above);
without them `whisper-rs-sys` fails with “Unable to find libclang”.

```powershell
pnpm build   # typecheck (tsc -b) + frontend production build
cargo test --manifest-path src-tauri/Cargo.toml
```

The Rust suite includes one regression test that transcribes the bundled
speech sample (`src-tauri/tests/fixtures/jfk.wav`) through the real
transcription path. It validates the fixture always, and runs the Whisper
engine when a model is found at `%APPDATA%\com.kaizflow.desktop\models\ggml-tiny.bin`
or at the path given by the `KAIZFLOW_TEST_MODEL_PATH` environment variable;
otherwise the engine portion is skipped with a notice.

## Current scope and next work

- Native pointer pass-through, four-edge snapping, persisted
  microphone/position, global shortcut push-to-talk, active-cursor
  insertion, clipboard fallback, and end-to-end dictation are implemented;
  they still warrant a live Windows session check (pass-through uses a
  polled native hit test).
- Add persisted configurable hotkey/model/language preferences (see
  `FUTURE_UPDATE.md`).

Microphone capture is capped at five minutes per take. Captured audio is
resampled on a worker thread to 16 kHz mono, buffered in memory, and never sent
over Tauri IPC. Device changes are applied to the next recording; the selected
device's name is checked again before capture starts.

The global shortcut starts/stops capture while another app remains foreground.
Completed dictation is typed at the current cursor position: if a text field
is focused when transcription finishes (even if focus moved since dictation
started), the transcript is typed there; password fields are excluded. If no
text field is focused, or input is blocked, the transcript is copied to the
clipboard; when no direct input events were accepted, Kaizflow also attempts
Ctrl+V into the still-focused field. Partial input is not retried to avoid
duplicates. “Paste last transcript” uses the same behavior. Clipboard fallback
replaces the current clipboard contents. Vendor API keys, cloud gateways, and
mobile targets remain out of scope until local transcription is verified.

## System tray

Kaizflow runs a system-tray icon with a menu (**Show Kaizflow**,
**Show/Hide Flow Bar**, **Quit Kaizflow**); left-clicking the tray icon toggles
the dashboard window. By default, closing the dashboard window minimizes it
to the tray instead of quitting (the Flow Bar pill stays available for
dictation) — use the tray **Quit** item to exit fully. This can be turned off
in **Settings → Close to system tray**; the choice persists in
`<app-data>/settings.json`. If tray setup fails, Kaizflow logs the failure and
starts without a tray icon rather than failing to launch.
