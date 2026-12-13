use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use crossbeam_channel::{bounded, Receiver, Sender};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

use crate::audio::AudioController;

const MODEL_FILE: &str = "ggml-tiny.bin";
const MAX_HISTORY_ITEMS: usize = 100;
const MAX_TRANSCRIPT_CHARS: usize = 100_000;
const WORKER_CHANNEL_CAPACITY: usize = 32;
const TRANSCRIBE_TIMEOUT: Duration = Duration::from_secs(600);
const RELOAD_TIMEOUT: Duration = Duration::from_secs(700);
const EXPECTED_MODEL_BYTES: u64 = 77_691_713; // ggml-tiny.bin (pinned artifact)
static DOWNLOAD_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub struct EngineStatus {
    state: String,
    message: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct Transcript {
    id: i64,
    text: String,
    created_at: i64,
    duration_ms: u64,
}

enum WorkerMessage {
    Transcribe {
        pcm: Vec<f32>,
        duration_ms: u64,
        prompt: Option<String>,
        reply: std::sync::mpsc::Sender<Result<Transcript, String>>,
    },
    /// Transcribes without storing (live preview / tail segment).
    TranscribeLive {
        pcm: Vec<f32>,
        prompt: Option<String>,
        reply: std::sync::mpsc::Sender<Result<String, String>>,
    },
    Reload {
        reply: std::sync::mpsc::Sender<Result<(), String>>,
    },
}

pub struct TranscriptionController {
    worker: Sender<WorkerMessage>,
    database: Arc<Mutex<Connection>>,
    status: Arc<Mutex<EngineStatus>>,
    model_path: PathBuf,
}

impl TranscriptionController {
    pub fn latest_transcript_text(&self) -> Result<Option<String>, String> {
        let connection = self
            .database
            .lock()
            .map_err(|_| "Local transcript history is unavailable".to_owned())?;
        connection
            .query_row(
                "SELECT text FROM transcripts ORDER BY created_at DESC, id DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Could not read the latest transcript: {error}"))
    }

    pub fn transcript_text_by_id(&self, id: i64) -> Result<Option<String>, String> {
        let connection = self
            .database
            .lock()
            .map_err(|_| "Local transcript history is unavailable".to_owned())?;
        connection
            .query_row(
                "SELECT text FROM transcripts WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("Could not read the transcript: {error}"))
    }

    pub fn new(app: AppHandle, app_data_dir: &Path) -> Result<Self, String> {
        let models_dir = app_data_dir.join("models");
        fs::create_dir_all(&models_dir)
            .map_err(|error| format!("Could not create the local models directory: {error}"))?;

        let database_path = app_data_dir.join("kaizflow.sqlite3");
        let connection = Connection::open(&database_path)
            .map_err(|error| format!("Could not open local transcript history: {error}"))?;
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 PRAGMA foreign_keys = ON;
                 CREATE TABLE IF NOT EXISTS transcripts (
                     id INTEGER PRIMARY KEY AUTOINCREMENT,
                     text TEXT NOT NULL,
                     created_at INTEGER NOT NULL,
                     duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0)
                 );",
            )
            .map_err(|error| format!("Could not initialize local transcript history: {error}"))?;

        let database = Arc::new(Mutex::new(connection));
        let status = Arc::new(Mutex::new(EngineStatus {
            state: "loading".to_owned(),
            message: None,
        }));
        let model_path = models_dir.join(MODEL_FILE);
        let (worker, receiver) = bounded(WORKER_CHANNEL_CAPACITY);
        let worker_database = Arc::clone(&database);
        let worker_status = Arc::clone(&status);
        let worker_model_path = model_path.clone();

        thread::Builder::new()
            .name("kaizflow-whisper-worker".to_owned())
            .spawn(move || {
                run_worker(
                    app,
                    worker_model_path,
                    worker_database,
                    worker_status,
                    receiver,
                );
            })
            .map_err(|error| format!("Could not start the local transcription worker: {error}"))?;

        Ok(Self {
            worker,
            database,
            status,
            model_path,
        })
    }
}

// Pinned to an immutable revision so the exact-size validation in
// `validate_model_file` cannot be broken by an upstream re-upload to
// the mutable `main` branch (M-02). Bump both together deliberately.
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-tiny.bin";

fn download_model_file(model_path: &Path) -> Result<(), String> {
    // Serialize downloads: the startup worker and the manual download
    // command can race on the same temp file (F-02). Recover from a
    // poisoned lock instead of bricking downloads for the process life.
    let _guard = DOWNLOAD_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if model_path.is_file() {
        // A present-but-invalid model (truncated/corrupt) must be repaired
        // by re-downloading, not treated as ready (S-02).
        match validate_model_file(model_path) {
            Ok(()) => return Ok(()),
            Err(error) => {
                eprintln!("[model] existing model is invalid ({error}); re-downloading");
                let _ = fs::remove_file(model_path);
            }
        }
    }
    let parent = model_path
        .parent()
        .ok_or_else(|| "Invalid model directory".to_owned())?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("Could not create models directory: {error}"))?;
    // Unique temp name per attempt so a concurrent/stale .part file can
    // never be mistaken for this download.
    let unique = format!(
        "{}.part-{}-{}",
        MODEL_FILE,
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    );
    let temp_path = parent.join(unique);
    let _ = fs::remove_file(&temp_path);

    let output = std::process::Command::new("curl.exe")
        .args([
            "-L",
            "--fail",
            "-sS",
            "--connect-timeout",
            "30",
            "--max-time",
            "900",
            "-o",
            temp_path.to_string_lossy().as_ref(),
            MODEL_URL,
        ])
        .output()
        .map_err(|error| format!("Could not run curl.exe to download Whisper model: {error}"))?;

    if !output.status.success() {
        let _ = fs::remove_file(&temp_path);
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Failed to download Whisper model: {stderr}"));
    }

    // Validate before promoting the temp file: a truncated download must
    // never be renamed into place as if it were a complete model.
    if let Err(error) = validate_model_file(&temp_path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    fs::rename(&temp_path, model_path)
        .map_err(|error| format!("Could not finalize downloaded Whisper model: {error}"))?;
    Ok(())
}

fn validate_model_file(path: &Path) -> Result<(), String> {
    let metadata =
        fs::metadata(path).map_err(|error| format!("Downloaded model is missing: {error}"))?;
    if metadata.len() != EXPECTED_MODEL_BYTES {
        return Err(format!(
            "Downloaded model has an unexpected size ({} bytes, expected {})",
            metadata.len(),
            EXPECTED_MODEL_BYTES
        ));
    }
    let mut header = [0u8; 4];
    let mut file = fs::File::open(path)
        .map_err(|error| format!("Could not open downloaded model: {error}"))?;
    file.read_exact(&mut header)
        .map_err(|error| format!("Could not read downloaded model header: {error}"))?;
    // GGML magic: ASCII "ggml" (little-endian 0x67676d6c).
    if &header != b"ggml" {
        return Err("Downloaded model has an invalid header".to_owned());
    }
    Ok(())
}

fn evaluate_engine(model_path: &Path) -> (Result<WhisperContext, String>, EngineStatus) {
    let engine = load_engine(model_path);
    let current_status = match &engine {
        Ok(_) => EngineStatus {
            state: "ready".to_owned(),
            message: None,
        },
        Err(message) if !model_path.is_file() => EngineStatus {
            state: "missing_model".to_owned(),
            message: Some(message.clone()),
        },
        Err(message) => EngineStatus {
            state: "error".to_owned(),
            message: Some(message.clone()),
        },
    };
    (engine, current_status)
}

fn run_worker(
    app: AppHandle,
    model_path: PathBuf,
    database: Arc<Mutex<Connection>>,
    status: Arc<Mutex<EngineStatus>>,
    receiver: Receiver<WorkerMessage>,
) {
    // Download when missing OR invalid, so a corrupt leftover model is
    // repaired on startup instead of wedging the engine in `error` (S-02).
    if validate_model_file(&model_path).is_err() {
        set_status(
            &app,
            &status,
            EngineStatus {
                state: "loading".to_owned(),
                message: Some("Downloading local Whisper model (ggml-tiny.bin)...".to_owned()),
            },
        );
        if let Err(err) = download_model_file(&model_path) {
            eprintln!("{err}");
        }
    }

    let (mut engine, current_status) = evaluate_engine(&model_path);
    set_status(&app, &status, current_status);

    while let Ok(message) = receiver.recv() {
        match message {
            WorkerMessage::Transcribe {
                pcm,
                duration_ms,
                prompt,
                reply,
            } => {
                let result = match &engine {
                    Ok(context) => transcribe_and_store(
                        context,
                        &pcm,
                        duration_ms,
                        prompt.as_deref(),
                        &database,
                    ),
                    Err(message) => Err(message.clone()),
                };
                let _ = reply.send(result);
            }
            WorkerMessage::TranscribeLive { pcm, prompt, reply } => {
                // Drop stale previews when newer work (e.g. the final
                // transcription) is already queued behind this one, so a
                // live snapshot never delays the result the user waits
                // for (S-05).
                let result = if !receiver.is_empty() {
                    Err("Live preview superseded".to_owned())
                } else {
                    match &engine {
                        Ok(context) => transcribe_pcm(context, &pcm, prompt.as_deref()),
                        Err(message) => Err(message.clone()),
                    }
                };
                let _ = reply.send(result);
            }
            WorkerMessage::Reload { reply } => {
                let (next_engine, next_status) = evaluate_engine(&model_path);
                let ok = next_engine.as_ref().map(|_| ()).map_err(|e| e.clone());
                engine = next_engine;
                set_status(&app, &status, next_status);
                let _ = reply.send(ok);
            }
        }
    }
}

fn load_engine(model_path: &Path) -> Result<WhisperContext, String> {
    if !model_path.is_file() {
        return Err(format!(
            "Local Whisper model not found. Place {MODEL_FILE} in {}.",
            model_path.display()
        ));
    }
    let path = model_path
        .to_str()
        .ok_or_else(|| "The model path contains characters Whisper cannot read".to_owned())?;
    WhisperContext::new_with_params(path, WhisperContextParameters::default())
        .map_err(|error| format!("Could not load the local Whisper model: {error}"))
}

fn transcribe_pcm(
    context: &WhisperContext,
    pcm: &[f32],
    prompt: Option<&str>,
) -> Result<String, String> {
    if pcm.is_empty() {
        return Err("The recording was empty; no transcript was created".to_owned());
    }

    let mut whisper_state = context
        .create_state()
        .map_err(|error| format!("Could not initialize Whisper: {error}"))?;
    let mut parameters = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    parameters.set_n_threads(
        thread::available_parallelism()
            .map(|count| count.get().min(8) as i32)
            .unwrap_or(2),
    );
    parameters.set_detect_language(false);
    parameters.set_language(None);
    if let Some(p) = prompt.map(str::trim).filter(|p| !p.is_empty()) {
        parameters.set_initial_prompt(p);
    }
    parameters.set_print_progress(false);
    parameters.set_print_realtime(false);
    parameters.set_print_timestamps(false);
    whisper_state
        .full(parameters, pcm)
        .map_err(|error| format!("Local transcription failed: {error}"))?;

    let segment_count = whisper_state
        .full_n_segments()
        .map_err(|error| format!("Could not read transcription segments: {error}"))?;
    let mut text = String::new();
    for index in 0..segment_count {
        let segment_text = whisper_state
            .full_get_segment_text(index)
            .map_err(|error| format!("Could not decode a transcription segment: {error}"))?;
        text.push_str(&segment_text);
    }
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err("No speech was recognized; no transcript was created".to_owned());
    }
    Ok(text)
}

fn store_transcript_text(
    database: &Mutex<Connection>,
    text: &str,
    duration_ms: u64,
) -> Result<Transcript, String> {
    let text = text.trim().to_owned();
    if text.is_empty() {
        return Err("No speech was recognized; no transcript was created".to_owned());
    }
    if text.chars().count() > MAX_TRANSCRIPT_CHARS {
        return Err("The transcript is too long to save".to_owned());
    }
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64;
    let duration_ms = duration_ms.min(i64::MAX as u64);
    let connection = database
        .lock()
        .map_err(|_| "Local transcript history is unavailable".to_owned())?;
    connection
        .execute(
            "INSERT INTO transcripts (text, created_at, duration_ms) VALUES (?1, ?2, ?3)",
            params![text, created_at, duration_ms as i64],
        )
        .map_err(|error| format!("Could not save the transcript locally: {error}"))?;
    let id = connection.last_insert_rowid();

    Ok(Transcript {
        id,
        text,
        created_at,
        duration_ms,
    })
}

fn transcribe_and_store(
    context: &WhisperContext,
    pcm: &[f32],
    duration_ms: u64,
    prompt: Option<&str>,
    database: &Mutex<Connection>,
) -> Result<Transcript, String> {
    let text = transcribe_pcm(context, pcm, prompt)?;
    store_transcript_text(database, &text, duration_ms)
}

fn set_status(app: &AppHandle, status: &Mutex<EngineStatus>, next: EngineStatus) {
    if let Ok(mut current) = status.lock() {
        *current = next.clone();
    }
    let _ = app.emit("transcription-status", next);
}

#[tauri::command]
pub async fn get_transcription_status(
    controller: State<'_, TranscriptionController>,
) -> Result<EngineStatus, String> {
    controller
        .status
        .lock()
        .map(|status| status.clone())
        .map_err(|_| "Transcription status is unavailable".to_owned())
}

#[tauri::command]
pub async fn transcribe_capture(
    app: AppHandle,
    audio: State<'_, AudioController>,
    controller: State<'_, TranscriptionController>,
    duration_ms: u64,
    prompt: Option<String>,
) -> Result<Transcript, String> {
    let pcm = audio
        .take_completed_audio()?
        .ok_or_else(|| "There is no completed recording to transcribe".to_owned())?;
    let worker = controller.worker.clone();
    let (reply, response) = std::sync::mpsc::channel();

    tauri::async_runtime::spawn_blocking(move || {
        // Single deadline shared by send+recv so the total wait matches
        // TRANSCRIBE_TIMEOUT instead of stacking two full budgets (M-04).
        let deadline = Instant::now() + TRANSCRIBE_TIMEOUT;
        let remaining = || deadline.saturating_duration_since(Instant::now());
        worker
            .send_timeout(
                WorkerMessage::Transcribe {
                    pcm,
                    duration_ms,
                    prompt,
                    reply,
                },
                remaining(),
            )
            .map_err(|error| match error {
                crossbeam_channel::SendTimeoutError::Timeout(_) => {
                    "Timed out queueing local transcription".to_owned()
                }
                crossbeam_channel::SendTimeoutError::Disconnected(_) => {
                    "The local transcription worker is unavailable".to_owned()
                }
            })?;
        response
            .recv_timeout(remaining())
            .map_err(|error| match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    "Local transcription timed out".to_owned()
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "The local transcription worker stopped unexpectedly".to_owned()
                }
            })?
    })
    .await
    .map_err(|error| format!("Could not wait for local transcription: {error}"))?
    .inspect(|transcript| {
        let _ = app.emit("transcription-complete", transcript.clone());
    })
}

#[derive(Clone, Serialize)]
pub struct LiveSnapshot {
    text: String,
    samples: usize,
}

fn live_result_to_snapshot(
    result: Result<String, String>,
    samples: usize,
) -> Result<LiveSnapshot, String> {
    match result {
        Ok(text) => Ok(LiveSnapshot { text, samples }),
        Err(error)
            if error.contains("No speech was recognized")
                || error.contains("Live preview superseded") =>
        {
            Ok(LiveSnapshot {
                text: String::new(),
                samples,
            })
        }
        Err(error) => Err(error),
    }
}

async fn run_live_transcription(
    controller: &TranscriptionController,
    pcm: Vec<f32>,
    prompt: Option<String>,
) -> Result<String, String> {
    let worker = controller.worker.clone();
    let (reply, response) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn_blocking(move || {
        let deadline = Instant::now() + TRANSCRIBE_TIMEOUT;
        let remaining = || deadline.saturating_duration_since(Instant::now());
        worker
            .send_timeout(
                WorkerMessage::TranscribeLive { pcm, prompt, reply },
                remaining(),
            )
            .map_err(|error| match error {
                crossbeam_channel::SendTimeoutError::Timeout(_) => {
                    "Timed out queueing live transcription".to_owned()
                }
                crossbeam_channel::SendTimeoutError::Disconnected(_) => {
                    "The local transcription worker is unavailable".to_owned()
                }
            })?;
        response
            .recv_timeout(remaining())
            .map_err(|error| match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    "Live transcription timed out".to_owned()
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "The local transcription worker stopped unexpectedly".to_owned()
                }
            })?
    })
    .await
    .map_err(|error| format!("Could not wait for live transcription: {error}"))?
}

/// Transcribes the in-progress recording without storing it (live preview
/// while speaking). Returns empty text when no speech is recognized yet.
#[tauri::command]
pub async fn transcribe_live_snapshot(
    audio: State<'_, AudioController>,
    controller: State<'_, TranscriptionController>,
    prompt: Option<String>,
) -> Result<LiveSnapshot, String> {
    let pcm = audio.live_snapshot()?;
    let samples = pcm.len();
    if samples < 16_000 {
        return Ok(LiveSnapshot {
            text: String::new(),
            samples,
        });
    }
    let result = run_live_transcription(&controller, pcm, prompt).await;
    live_result_to_snapshot(result, samples)
}

/// Transcribes only the audio at/after `from_sample` in the live buffer
/// (used to finish quickly after a live snapshot; see frontend merge).
#[tauri::command]
pub async fn transcribe_tail(
    audio: State<'_, AudioController>,
    controller: State<'_, TranscriptionController>,
    from_sample: usize,
    prompt: Option<String>,
) -> Result<String, String> {
    let mut pcm = audio.live_snapshot()?;
    if from_sample >= pcm.len() {
        return Ok(String::new());
    }
    pcm.drain(..from_sample);
    if pcm.len() < 4_000 {
        return Ok(String::new());
    }
    match run_live_transcription(&controller, pcm, prompt).await {
        Ok(text) => Ok(text),
        Err(error) if error.contains("No speech was recognized") => Ok(String::new()),
        Err(error) => Err(error),
    }
}

/// Stores already-transcribed text (e.g. merged live snapshot + tail)
/// as a transcript without re-running Whisper over the full recording.
#[tauri::command]
pub async fn store_transcript(
    app: AppHandle,
    controller: State<'_, TranscriptionController>,
    text: String,
    duration_ms: u64,
) -> Result<Transcript, String> {
    let database = Arc::clone(&controller.database);
    let transcript = tauri::async_runtime::spawn_blocking(move || {
        store_transcript_text(&database, &text, duration_ms)
    })
    .await
    .map_err(|error| format!("Could not save the transcript locally: {error}"))??;
    let _ = app.emit("transcription-complete", transcript.clone());
    Ok(transcript)
}

#[tauri::command]
pub async fn list_transcripts(
    controller: State<'_, TranscriptionController>,
) -> Result<Vec<Transcript>, String> {
    let database = Arc::clone(&controller.database);
    tauri::async_runtime::spawn_blocking(move || {
        let connection = database
            .lock()
            .map_err(|_| "Local transcript history is unavailable".to_owned())?;
        let mut statement = connection
            .prepare(
                "SELECT id, text, created_at, duration_ms
                 FROM transcripts ORDER BY created_at DESC, id DESC LIMIT ?1",
            )
            .map_err(|error| format!("Could not read transcript history: {error}"))?;
        let rows = statement
            .query_map([MAX_HISTORY_ITEMS as i64], |row| {
                Ok(Transcript {
                    id: row.get(0)?,
                    text: row.get(1)?,
                    created_at: row.get(2)?,
                    duration_ms: row.get::<_, i64>(3)?.max(0) as u64,
                })
            })
            .map_err(|error| format!("Could not read transcript history: {error}"))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("Could not read transcript history: {error}"))
    })
    .await
    .map_err(|error| format!("Could not read local transcript history: {error}"))?
}

#[tauri::command]
pub async fn download_whisper_model(
    app: AppHandle,
    controller: State<'_, TranscriptionController>,
) -> Result<EngineStatus, String> {
    let model_path = controller.model_path.clone();
    let status = Arc::clone(&controller.status);
    let worker = controller.worker.clone();

    set_status(
        &app,
        &status,
        EngineStatus {
            state: "loading".to_owned(),
            message: Some("Downloading local Whisper model (ggml-tiny.bin)...".to_owned()),
        },
    );

    let model_path_for_download = model_path.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        download_model_file(&model_path_for_download)?;
        let (reply, response) = std::sync::mpsc::channel();
        let deadline = Instant::now() + RELOAD_TIMEOUT;
        let remaining = || deadline.saturating_duration_since(Instant::now());
        worker
            .send_timeout(WorkerMessage::Reload { reply }, remaining())
            .map_err(|error| match error {
                crossbeam_channel::SendTimeoutError::Timeout(_) => {
                    "Timed out queueing model reload".to_owned()
                }
                crossbeam_channel::SendTimeoutError::Disconnected(_) => {
                    "The local transcription worker is unavailable".to_owned()
                }
            })?;
        response
            .recv_timeout(remaining())
            .map_err(|error| match error {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    "Timed out reloading the local Whisper model".to_owned()
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => {
                    "The local transcription worker stopped unexpectedly".to_owned()
                }
            })?
    })
    .await
    .map_err(|error| format!("Could not download model: {error}"))?;
    // On failure, reset the broadcast status out of `loading` so the UI
    // does not spin forever and the download button stays available (S-01).
    if let Err(error) = outcome {
        set_status(
            &app,
            &status,
            EngineStatus {
                state: if model_path.is_file() {
                    "error"
                } else {
                    "missing_model"
                }
                .to_owned(),
                message: Some(error.clone()),
            },
        );
        return Err(error);
    }

    controller
        .status
        .lock()
        .map(|s| s.clone())
        .map_err(|_| "Transcription status is unavailable".to_owned())
}

#[tauri::command]
pub async fn delete_transcript(
    id: i64,
    controller: State<'_, TranscriptionController>,
) -> Result<(), String> {
    let database = Arc::clone(&controller.database);
    tauri::async_runtime::spawn_blocking(move || {
        let connection = database
            .lock()
            .map_err(|_| "Local transcript history is unavailable".to_owned())?;
        connection
            .execute("DELETE FROM transcripts WHERE id = ?1", params![id])
            .map_err(|error| format!("Could not delete transcript: {error}"))?;
        Ok(())
    })
    .await
    .map_err(|error| format!("Could not delete transcript: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read_wav_pcm16_f32(path: &Path) -> Vec<f32> {
        let bytes = std::fs::read(path).expect("read wav fixture");
        let mut i = 12usize;
        let mut data_start = None;
        let mut data_len = 0usize;
        while i + 8 <= bytes.len() {
            let id = &bytes[i..i + 4];
            let size = u32::from_le_bytes([bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]])
                as usize;
            if id == b"data" {
                data_start = Some(i + 8);
                data_len = size;
                break;
            }
            i += 8 + size + (size % 2);
        }
        let start = data_start.expect("wav data chunk");
        let end = (start + data_len).min(bytes.len());
        let mut out = Vec::new();
        let mut j = start;
        while j + 1 < end {
            let s = i16::from_le_bytes([bytes[j], bytes[j + 1]]);
            out.push(s as f32 / 32768.0);
            j += 2;
        }
        out
    }

    fn test_model_path() -> Option<PathBuf> {
        if let Ok(p) = std::env::var("KAIZFLOW_TEST_MODEL_PATH") {
            let path = PathBuf::from(p);
            if path.is_file() {
                return Some(path);
            }
        }
        if let Ok(appdata) = std::env::var("APPDATA") {
            let path = PathBuf::from(appdata)
                .join("com.kaizflow.desktop")
                .join("models")
                .join(MODEL_FILE);
            if path.is_file() {
                return Some(path);
            }
        }
        None
    }

    /// Regression test: the bundled JFK speech sample must transcribe to
    /// non-empty text through the real `transcribe_and_store` path. Guards
    /// against the `set_detect_language(true)` regression (0 segments).
    /// The fixture is always validated; the engine portion is skipped
    /// (with a notice) when the Whisper model is not installed, so CI
    /// without a model still exercises the WAV reader but cannot pass
    /// vacuously on the transcription assertion. Set
    /// `KAIZFLOW_TEST_MODEL_PATH` to a ggml model to force the engine path.
    #[test]
    fn transcribe_bundled_speech_sample() {
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests")
            .join("fixtures")
            .join("jfk.wav");
        let pcm = read_wav_pcm16_f32(&fixture);
        assert!(!pcm.is_empty(), "fixture WAV should contain samples");
        let max_amp = pcm.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(max_amp > 0.1, "fixture WAV should contain audible speech");

        let Some(model_path) = test_model_path() else {
            eprintln!(
                "skipping engine portion: Whisper model not found (set KAIZFLOW_TEST_MODEL_PATH)"
            );
            return;
        };

        let context = load_engine(&model_path).expect("model should load");
        let connection = Connection::open_in_memory().expect("in-memory db");
        connection
            .execute_batch(
                "CREATE TABLE transcripts (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    text TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    duration_ms INTEGER NOT NULL
                );",
            )
            .expect("create transcripts table");
        let database = Mutex::new(connection);

        let transcript = transcribe_and_store(&context, &pcm, 11_000, None, &database)
            .expect("transcription should succeed");
        assert!(
            !transcript.text.trim().is_empty(),
            "expected non-empty transcript for bundled speech sample"
        );
    }

    fn write_fake_model(path: &Path, header: &[u8; 4], len: u64) {
        let mut file = std::fs::File::create(path).expect("create fake model");
        use std::io::Write;
        file.write_all(header).expect("write header");
        file.set_len(len).expect("set fake model length");
    }

    fn fake_model_path(tag: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "kaizflow-validate-{tag}-{}-{}.bin",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
        ))
    }

    #[test]
    fn validate_model_accepts_pinned_tiny_shape() {
        let path = fake_model_path("ok");
        write_fake_model(&path, b"ggml", EXPECTED_MODEL_BYTES);
        let result = validate_model_file(&path);
        let _ = std::fs::remove_file(&path);
        assert!(result.is_ok(), "expected valid fake model: {result:?}");
    }

    #[test]
    fn validate_model_rejects_wrong_size() {
        let path = fake_model_path("size");
        write_fake_model(&path, b"ggml", EXPECTED_MODEL_BYTES - 1);
        let result = validate_model_file(&path);
        let _ = std::fs::remove_file(&path);
        assert!(result.is_err(), "expected wrong-size model to be rejected");
    }

    #[test]
    fn validate_model_rejects_bad_header() {
        let path = fake_model_path("header");
        write_fake_model(&path, b"nope", EXPECTED_MODEL_BYTES);
        let result = validate_model_file(&path);
        let _ = std::fs::remove_file(&path);
        assert!(result.is_err(), "expected bad-header model to be rejected");
    }
}
