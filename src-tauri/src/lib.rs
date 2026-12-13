use tauri::{Manager, PhysicalPosition};

pub mod audio;
pub mod hotkey;
pub mod interaction;
pub mod paste;
pub mod transcription;
pub mod tray;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(audio::AudioController::default())
        .manage(interaction::OverlayInteraction::default())
        .invoke_handler(tauri::generate_handler![
            audio::list_input_devices,
            audio::get_capture_status,
            audio::start_capture,
            audio::stop_capture,
            transcription::get_transcription_status,
            transcription::download_whisper_model,
            transcription::transcribe_capture,
            transcription::transcribe_live_snapshot,
            transcription::transcribe_tail,
            transcription::store_transcript,
            transcription::list_transcripts,
            transcription::delete_transcript,
            hotkey::get_shortcut_status,
            tray::get_close_to_tray,
            tray::set_close_to_tray,
            tray::toggle_overlay,
            tray::get_overlay_visible,
            interaction::set_overlay_mode,
            paste::insert_last_transcript
        ])
        .setup(|app| {
            app.manage(hotkey::register(app));

            let app_data_dir = app.path().app_data_dir()?;
            let transcription =
                transcription::TranscriptionController::new(app.handle().clone(), &app_data_dir)
                    .map_err(std::io::Error::other)?;
            app.manage(transcription);
            app.manage(tray::TraySettings::load(&app_data_dir));
            // The tray is non-essential: log and continue without it
            // rather than failing app startup (P-01).
            if let Err(error) = tray::setup_tray(app) {
                eprintln!("[tray] setup failed, continuing without tray: {error}");
            }
            audio::start_device_watcher(app.handle().clone());

            if let Some(window) = app.get_webview_window("overlay") {
                // Overlay placement/interaction are non-essential: log and
                // continue rather than failing startup (S-13), matching
                // the tray's non-fatal handling above.
                if let Ok(Some(monitor)) = window.current_monitor() {
                    if let Ok(window_size) = window.outer_size() {
                        let monitor_position = monitor.position();
                        let monitor_size = monitor.size();
                        let width = monitor_size.width as i32;
                        let height = monitor_size.height as i32;
                        let window_width = window_size.width as i32;
                        let window_height = window_size.height as i32;
                        let x = monitor_position.x + (width - window_width) / 2;
                        let y = monitor_position.y + height - window_height - 18;

                        if let Err(error) = window.set_position(PhysicalPosition::new(x, y)) {
                            eprintln!("[overlay] initial placement failed: {error}");
                        }
                    }
                }

                let _ = window.show();

                let mode = app.state::<interaction::OverlayInteraction>().worker_mode();
                if let Err(error) = interaction::start_worker(window, mode) {
                    eprintln!("[overlay] interaction worker failed to start: {error}");
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Kaizflow");
}
