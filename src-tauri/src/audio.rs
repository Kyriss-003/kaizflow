use std::{
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    Device, SampleFormat, Stream, StreamConfig,
};
use crossbeam_channel::{bounded, Receiver, Sender, TryRecvError};
use rubato::{FftFixedIn, Resampler};
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub const OUTPUT_SAMPLE_RATE: u32 = 16_000;
const RESAMPLER_CHUNK_SIZE: usize = 1024;
const CHANNEL_CAPACITY: usize = 32;
const MAX_CAPTURE_SECONDS: usize = 5 * 60;
const MAX_OUTPUT_SAMPLES: usize = OUTPUT_SAMPLE_RATE as usize * MAX_CAPTURE_SECONDS;
const LEVEL_EVENT_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Default)]
pub struct AudioController {
    active: Mutex<Option<AudioSession>>,
    completed_pcm: Mutex<Option<Vec<f32>>>,
    /// In-progress resampled PCM, appended by the resampler worker so
    /// live snapshot transcription can run while recording continues.
    live_pcm: Arc<Mutex<Vec<f32>>>,
    starting: AtomicBool,
}

struct AudioSession {
    stop: Sender<()>,
    worker: JoinHandle<Result<Vec<f32>, String>>,
    started_at: Instant,
}

struct StartingGuard<'a>(&'a AtomicBool);

impl Drop for StartingGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl AudioController {
    pub fn take_completed_audio(&self) -> Result<Option<Vec<f32>>, String> {
        self.completed_pcm
            .lock()
            .map(|mut audio| audio.take())
            .map_err(|_| "Audio buffer lock was poisoned".to_owned())
    }

    pub fn live_snapshot(&self) -> Result<Vec<f32>, String> {
        self.live_pcm
            .lock()
            .map(|buffer| buffer.clone())
            .map_err(|_| "Live audio buffer lock was poisoned".to_owned())
    }

    pub fn clear_live(&self) {
        if let Ok(mut buffer) = self.live_pcm.lock() {
            buffer.clear();
        }
    }
}

#[derive(Serialize)]
pub struct AudioInputDevice {
    index: usize,
    name: String,
    is_default: bool,
}

#[derive(Serialize)]
pub struct CaptureSummary {
    duration_ms: u64,
    sample_rate: u32,
    sample_count: usize,
}

#[tauri::command]
pub async fn list_input_devices() -> Result<Vec<AudioInputDevice>, String> {
    tauri::async_runtime::spawn_blocking(enumerate_input_devices)
        .await
        .map_err(|error| format!("Could not enumerate microphone devices: {error}"))?
}

fn enumerate_input_devices() -> Result<Vec<AudioInputDevice>, String> {
    let host = cpal::default_host();
    let default_name = host
        .default_input_device()
        .and_then(|device| device.name().ok());
    let devices = host
        .input_devices()
        .map_err(|error| format!("Could not enumerate microphone devices: {error}"))?;

    let mut devices = devices
        .enumerate()
        .map(|(index, device)| AudioInputDevice {
            index,
            name: device
                .name()
                .unwrap_or_else(|_| format!("Input device {}", index + 1)),
            is_default: false,
        })
        .collect::<Vec<_>>();

    if let Some(default_name) = default_name {
        let matching_devices = devices
            .iter()
            .filter(|device| device.name == default_name)
            .count();
        if matching_devices == 1 {
            if let Some(device) = devices
                .iter_mut()
                .find(|device| device.name == default_name)
            {
                device.is_default = true;
            }
        }
    }

    Ok(devices)
}

#[derive(Clone, Serialize)]
pub struct MicrophoneAdded {
    index: usize,
    name: String,
}

fn current_input_devices() -> Option<Vec<(usize, String)>> {
    let host = cpal::default_host();
    match host.input_devices() {
        Ok(devices) => Some(
            devices
                .enumerate()
                .map(|(index, device)| {
                    (
                        index,
                        device
                            .name()
                            .unwrap_or_else(|_| format!("Input device {}", index + 1)),
                    )
                })
                .collect(),
        ),
        Err(_) => None,
    }
}

/// Polls for newly connected microphones and emits `microphone-added`.
/// Runs for the lifetime of the app; there is no shutdown signal because
/// the watcher is tied to the process (started once from `setup`).
pub fn start_device_watcher(app: AppHandle) {
    if let Err(error) = thread::Builder::new()
        .name("kaizflow-device-watcher".to_owned())
        .spawn(move || {
            // Count per name so a second identical device still prompts.
            // Seed only from a successful enumeration: a failed poll must
            // never overwrite the known set with "empty", or the next
            // successful poll would re-report every device as new (M-03).
            let mut known_counts: Option<std::collections::HashMap<String, usize>> = None;
            loop {
                thread::sleep(Duration::from_secs(2));
                let Some(current) = current_input_devices() else {
                    continue;
                };
                let mut next_counts: std::collections::HashMap<String, usize> =
                    std::collections::HashMap::new();
                for (index, name) in &current {
                    let seen = {
                        let count = next_counts.entry(name.clone()).or_insert(0);
                        *count += 1;
                        *count
                    };
                    let previously_known = known_counts
                        .as_ref()
                        .and_then(|known| known.get(name).copied())
                        .unwrap_or(0);
                    if known_counts.is_some() && seen > previously_known {
                        let _ = app.emit(
                            "microphone-added",
                            MicrophoneAdded {
                                index: *index,
                                name: name.clone(),
                            },
                        );
                    }
                }
                known_counts = Some(next_counts);
            }
        })
    {
        eprintln!("Could not start microphone watcher: {error}");
    }
}

/// Returns `"listening"` while a capture session is active or starting,
/// else `"idle"`. Frontends use this to resync after a failed start/stop
/// instead of matching on backend error strings (F-05). Reporting
/// "starting" as active closes the startup race where the session is
/// not stored yet but capture is already in flight (N-13).
#[tauri::command]
pub fn get_capture_status(controller: State<'_, AudioController>) -> Result<String, String> {
    let active = controller
        .active
        .lock()
        .map_err(|_| "Audio session lock was poisoned".to_owned())?
        .is_some();
    let starting = controller.starting.load(Ordering::Acquire);
    Ok(if active || starting {
        "listening"
    } else {
        "idle"
    }
    .to_owned())
}

#[tauri::command]
pub async fn start_capture(
    app: AppHandle,
    controller: State<'_, AudioController>,
    device_index: Option<usize>,
    expected_device_name: Option<String>,
) -> Result<(), String> {
    if controller.starting.swap(true, Ordering::AcqRel) {
        return Err("Microphone capture is already starting".to_owned());
    }
    let _starting_guard = StartingGuard(&controller.starting);

    if controller
        .active
        .lock()
        .map_err(|_| "Audio session lock was poisoned".to_owned())?
        .is_some()
    {
        return Err("Microphone capture is already active".to_owned());
    }

    controller.clear_live();
    let live_pcm = Arc::clone(&controller.live_pcm);
    let app_for_worker = app.clone();
    let session = tauri::async_runtime::spawn_blocking(move || {
        create_session(app_for_worker, device_index, expected_device_name, live_pcm)
    })
    .await
    .map_err(|error| format!("Could not start the audio worker: {error}"))??;

    *controller
        .completed_pcm
        .lock()
        .map_err(|_| "Audio buffer lock was poisoned".to_owned())? = None;
    *controller
        .active
        .lock()
        .map_err(|_| "Audio session lock was poisoned".to_owned())? = Some(session);

    let _ = app.emit("capture-status", "listening");
    Ok(())
}

#[tauri::command]
pub async fn stop_capture(
    app: AppHandle,
    controller: State<'_, AudioController>,
) -> Result<CaptureSummary, String> {
    let session = controller
        .active
        .lock()
        .map_err(|_| "Audio session lock was poisoned".to_owned())?
        .take()
        .ok_or_else(|| "No microphone capture is active".to_owned())?;
    let duration_ms = session.started_at.elapsed().as_millis() as u64;

    let pcm = tauri::async_runtime::spawn_blocking(move || {
        let _ = session.stop.send(());
        session
            .worker
            .join()
            .map_err(|_| "The audio processing worker stopped unexpectedly".to_owned())?
    })
    .await
    .map_err(|error| format!("Could not stop the audio worker: {error}"))??;

    let sample_count = pcm.len();
    *controller
        .completed_pcm
        .lock()
        .map_err(|_| "Audio buffer lock was poisoned".to_owned())? = Some(pcm);

    let summary = CaptureSummary {
        duration_ms,
        sample_rate: OUTPUT_SAMPLE_RATE,
        sample_count,
    };
    let _ = app.emit("capture-status", "idle");
    Ok(summary)
}

fn create_session(
    app: AppHandle,
    device_index: Option<usize>,
    expected_device_name: Option<String>,
    live_pcm: Arc<Mutex<Vec<f32>>>,
) -> Result<AudioSession, String> {
    let host = cpal::default_host();
    let device = match device_index {
        Some(index) => {
            let device = host
                .input_devices()
                .map_err(|error| format!("Could not enumerate microphone devices: {error}"))?
                .nth(index)
                .ok_or_else(|| "The selected microphone is no longer available".to_owned())?;
            let expected_name = expected_device_name
                .as_deref()
                .ok_or_else(|| "The selected microphone identity is missing".to_owned())?;
            let actual_name = device
                .name()
                .map_err(|error| format!("Could not verify the selected microphone: {error}"))?;
            if actual_name != expected_name {
                return Err(
                    "The microphone list changed; reopen the device menu and select it again"
                        .to_owned(),
                );
            }
            device
        }
        None if expected_device_name.is_none() => host
            .default_input_device()
            .ok_or_else(|| "No default microphone is available".to_owned())?,
        None => return Err("A microphone name was provided without a device selection".to_owned()),
    };

    let supported_config = device
        .default_input_config()
        .map_err(|error| format!("Could not open the microphone configuration: {error}"))?;
    let sample_rate = supported_config.sample_rate().0;
    let channels = supported_config.channels() as usize;
    if channels == 0 || sample_rate == 0 {
        return Err("The microphone reported an invalid audio format".to_owned());
    }

    let sample_format = supported_config.sample_format();
    let stream_config: StreamConfig = supported_config.into();
    let (samples_tx, samples_rx) = bounded::<Vec<f32>>(CHANNEL_CAPACITY);
    let (stop_tx, stop_rx) = bounded::<()>(1);
    let dropped_chunks = Arc::new(AtomicUsize::new(0));
    let (ready_tx, ready_rx) = bounded::<Result<(), String>>(1);
    let worker_app = app.clone();

    let worker = thread::Builder::new()
        .name("kaizflow-audio-resampler".to_owned())
        .spawn(move || {
            let stream = match build_input_stream(
                &device,
                &stream_config,
                sample_format,
                samples_tx,
                dropped_chunks.clone(),
                worker_app.clone(),
            ) {
                Ok(stream) => stream,
                Err(error) => {
                    let _ = ready_tx.send(Err(error.clone()));
                    return Err(error);
                }
            };
            if let Err(error) = stream.play() {
                let message = format!("Could not start microphone capture: {error}");
                let _ = ready_tx.send(Err(message.clone()));
                return Err(message);
            }
            let _ = ready_tx.send(Ok(()));

            let result = resample_audio(
                &worker_app,
                samples_rx,
                stop_rx,
                dropped_chunks,
                sample_rate,
                channels,
                &stream,
                &live_pcm,
            );
            if let Err(error) = &result {
                let _ = worker_app.emit("capture-error", error.clone());
            }
            let _ = stream.pause();
            result
        })
        .map_err(|error| format!("Could not create the audio worker: {error}"))?;

    match ready_rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(())) => Ok(AudioSession {
            stop: stop_tx,
            worker,
            started_at: Instant::now(),
        }),
        Ok(Err(error)) => {
            let _ = worker.join();
            Err(error)
        }
        Err(error) => {
            let _ = stop_tx.send(());
            let _ = worker.join();
            Err(format!("Microphone startup timed out: {error}"))
        }
    }
}

fn build_input_stream(
    device: &Device,
    config: &StreamConfig,
    sample_format: SampleFormat,
    samples_tx: Sender<Vec<f32>>,
    dropped_chunks: Arc<AtomicUsize>,
    app: AppHandle,
) -> Result<Stream, String> {
    match sample_format {
        SampleFormat::F32 => build_typed_stream::<f32, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| {
                if sample.is_finite() {
                    sample.clamp(-1.0, 1.0)
                } else {
                    0.0
                }
            },
        ),
        SampleFormat::F64 => build_typed_stream::<f64, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| {
                if sample.is_finite() {
                    sample.clamp(-1.0, 1.0) as f32
                } else {
                    0.0
                }
            },
        ),
        SampleFormat::I8 => {
            build_typed_stream::<i8, _>(device, config, samples_tx, dropped_chunks, app, |sample| {
                sample as f32 / 128.0
            })
        }
        SampleFormat::I16 => build_typed_stream::<i16, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| sample as f32 / 32_768.0,
        ),
        SampleFormat::I32 => build_typed_stream::<i32, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| (sample as f64 / 2_147_483_648.0) as f32,
        ),
        SampleFormat::I64 => build_typed_stream::<i64, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| (sample as f64 / 9_223_372_036_854_775_808.0) as f32,
        ),
        SampleFormat::U8 => {
            build_typed_stream::<u8, _>(device, config, samples_tx, dropped_chunks, app, |sample| {
                sample as f32 / 128.0 - 1.0
            })
        }
        SampleFormat::U16 => build_typed_stream::<u16, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| sample as f32 / 32_768.0 - 1.0,
        ),
        SampleFormat::U32 => build_typed_stream::<u32, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| (sample as f64 / 2_147_483_648.0 - 1.0) as f32,
        ),
        SampleFormat::U64 => build_typed_stream::<u64, _>(
            device,
            config,
            samples_tx,
            dropped_chunks,
            app,
            |sample| (sample as f64 / 9_223_372_036_854_775_808.0 - 1.0) as f32,
        ),
        format => Err(format!("Unsupported microphone sample format: {format:?}")),
    }
}

fn build_typed_stream<T, F>(
    device: &Device,
    config: &StreamConfig,
    samples_tx: Sender<Vec<f32>>,
    dropped_chunks: Arc<AtomicUsize>,
    app: AppHandle,
    convert: F,
) -> Result<Stream, String>
where
    T: cpal::SizedSample + Copy + Send + 'static,
    F: Fn(T) -> f32 + Send + 'static,
{
    let error_app = app;
    device
        .build_input_stream(
            config,
            move |data: &[T], _| {
                let samples = data.iter().copied().map(&convert).collect();
                if samples_tx.try_send(samples).is_err() {
                    dropped_chunks.fetch_add(1, Ordering::Relaxed);
                }
            },
            move |error| {
                let _ =
                    error_app.emit("capture-error", format!("Microphone stream error: {error}"));
            },
            None,
        )
        .map_err(|error| format!("Could not create the microphone stream: {error}"))
}

#[allow(clippy::too_many_arguments)]
fn resample_audio(
    app: &AppHandle,
    samples_rx: Receiver<Vec<f32>>,
    stop_rx: Receiver<()>,
    dropped_chunks: Arc<AtomicUsize>,
    input_rate: u32,
    channels: usize,
    stream: &Stream,
    live_pcm: &Arc<Mutex<Vec<f32>>>,
) -> Result<Vec<f32>, String> {
    let mut resampler = FftFixedIn::<f32>::new(
        input_rate as usize,
        OUTPUT_SAMPLE_RATE as usize,
        RESAMPLER_CHUNK_SIZE,
        2,
        1,
    )
    .map_err(|error| format!("Could not initialize audio resampling: {error}"))?;
    let mut pending = Vec::<f32>::new();
    let mut pcm = Vec::<f32>::new();
    let mut stopping = false;
    let mut limit_reached = false;
    let mut warned_about_drops = false;
    let mut last_level_event = Instant::now();

    loop {
        if !stopping {
            match stop_rx.try_recv() {
                Ok(()) | Err(TryRecvError::Disconnected) => {
                    let _ = stream.pause();
                    stopping = true;
                }
                Err(TryRecvError::Empty) => {}
            }
        }

        if !warned_about_drops && dropped_chunks.load(Ordering::Relaxed) > 0 {
            warned_about_drops = true;
            let _ = app.emit(
                "capture-warning",
                "Audio processing fell behind; a small amount of microphone audio may be missing.",
            );
        }

        enum ReceiveResult {
            Chunk(Vec<f32>),
            Timeout,
            Empty,
            Disconnected,
        }
        let receive_result = if stopping {
            match samples_rx.try_recv() {
                Ok(chunk) => ReceiveResult::Chunk(chunk),
                Err(TryRecvError::Empty) => ReceiveResult::Empty,
                Err(TryRecvError::Disconnected) => ReceiveResult::Disconnected,
            }
        } else {
            match samples_rx.recv_timeout(Duration::from_millis(20)) {
                Ok(chunk) => ReceiveResult::Chunk(chunk),
                Err(crossbeam_channel::RecvTimeoutError::Timeout) => ReceiveResult::Timeout,
                Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                    ReceiveResult::Disconnected
                }
            }
        };

        let interleaved = match receive_result {
            ReceiveResult::Chunk(chunk) => chunk,
            ReceiveResult::Timeout => {
                emit_level(app, 0.0, &mut last_level_event);
                continue;
            }
            ReceiveResult::Empty if stopping => break,
            ReceiveResult::Empty => continue,
            ReceiveResult::Disconnected => break,
        };

        let mono = interleaved
            .chunks_exact(channels)
            .map(|frame| frame.iter().copied().sum::<f32>() / channels as f32)
            .collect::<Vec<_>>();
        let rms = if mono.is_empty() {
            0.0
        } else {
            (mono.iter().map(|sample| sample * sample).sum::<f32>() / mono.len() as f32).sqrt()
        };
        emit_level(app, rms, &mut last_level_event);
        pending.extend(mono);

        while pending.len() >= resampler.input_frames_next() {
            let frame_count = resampler.input_frames_next();
            let input = vec![pending.drain(..frame_count).collect::<Vec<_>>()];
            let output = resampler
                .process(&input, None)
                .map_err(|error| format!("Audio resampling failed: {error}"))?;
            if let Some(channel) = output.first() {
                pcm.extend_from_slice(channel);
                if let Ok(mut live) = live_pcm.lock() {
                    live.extend_from_slice(channel);
                }
            }
            if pcm.len() >= MAX_OUTPUT_SAMPLES {
                pcm.truncate(MAX_OUTPUT_SAMPLES);
                if let Ok(mut live) = live_pcm.lock() {
                    live.truncate(MAX_OUTPUT_SAMPLES);
                }
                limit_reached = true;
                break;
            }
        }

        if limit_reached {
            break;
        }
    }

    if !pending.is_empty() && !limit_reached {
        let frame_count = resampler.input_frames_next();
        pending.resize(frame_count, 0.0);
        let output = resampler
            .process(&[pending], None)
            .map_err(|error| format!("Could not flush the final audio samples: {error}"))?;
        if let Some(channel) = output.first() {
            pcm.extend_from_slice(channel);
            if let Ok(mut live) = live_pcm.lock() {
                live.extend_from_slice(channel);
            }
        }
        pcm.truncate(MAX_OUTPUT_SAMPLES);
        if let Ok(mut live) = live_pcm.lock() {
            live.truncate(MAX_OUTPUT_SAMPLES);
        }
    }

    emit_level(app, 0.0, &mut last_level_event);
    if limit_reached {
        let _ = app.emit(
            "capture-error",
            format!(
                "Capture reached the {} minute safety limit and was stopped.",
                MAX_CAPTURE_SECONDS / 60
            ),
        );
    }
    Ok(pcm)
}

fn emit_level(app: &AppHandle, level: f32, last_event: &mut Instant) {
    if last_event.elapsed() >= LEVEL_EVENT_INTERVAL {
        let _ = app.emit("capture-level", level.clamp(0.0, 1.0));
        *last_event = Instant::now();
    }
}
