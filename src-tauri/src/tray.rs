use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::{Deserialize, Serialize};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager, State, WindowEvent,
};

#[derive(Clone, Serialize, Deserialize)]
struct TraySettingsFile {
    close_to_tray: bool,
}

pub struct TraySettings {
    close_to_tray: Mutex<bool>,
    path: PathBuf,
}

impl TraySettings {
    pub fn load(app_data_dir: &Path) -> Self {
        let path = app_data_dir.join("settings.json");
        let close_to_tray = match fs::read_to_string(&path) {
            Ok(text) => {
                match serde_json::from_str::<TraySettingsFile>(&text) {
                    Ok(settings) => settings.close_to_tray,
                    Err(error) => {
                        eprintln!("[tray] settings file is corrupt ({error}); defaulting close-to-tray on");
                        true
                    }
                }
            }
            Err(_) => true,
        };
        Self {
            close_to_tray: Mutex::new(close_to_tray),
            path,
        }
    }

    pub fn is_close_to_tray(&self) -> bool {
        self.close_to_tray
            .lock()
            .map(|value| *value)
            .unwrap_or_else(|poisoned| *poisoned.into_inner())
    }

    pub fn set_close_to_tray(&self, enabled: bool) -> Result<(), String> {
        // Hold the lock across persist+apply so concurrent toggles cannot
        // leave memory and disk inconsistent (Q-04). Persist first: on
        // write failure the in-memory value stays unchanged.
        let mut value = self
            .close_to_tray
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let payload = TraySettingsFile {
            close_to_tray: enabled,
        };
        let text = serde_json::to_string_pretty(&payload)
            .map_err(|error| format!("Could not serialize tray settings: {error}"))?;
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("Could not create settings directory: {error}"))?;
        }
        fs::write(&self.path, text)
            .map_err(|error| format!("Could not save tray settings: {error}"))?;
        *value = enabled;
        Ok(())
    }
}

#[tauri::command]
pub fn get_close_to_tray(settings: State<'_, TraySettings>) -> bool {
    settings.is_close_to_tray()
}

#[tauri::command]
pub fn set_close_to_tray(settings: State<'_, TraySettings>, enabled: bool) -> Result<(), String> {
    settings.set_close_to_tray(enabled)
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn toggle_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

fn toggle_overlay_window(app: &AppHandle) {
    let (window, recreated) = match app.get_webview_window("overlay") {
        Some(window) => (window, false),
        None => match recreate_overlay(app) {
            Some(window) => (window, true),
            None => return,
        },
    };
    // A recreated window starts hidden (see recreate_overlay); showing it
    // is the intent of the toggle, so do not fall through to hide it (Q-03).
    if recreated {
        let _ = window.show();
        return;
    }
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
    } else {
        let _ = window.show();
    }
}

/// Recreates the overlay window if it was destroyed, mirroring the
/// `tauri.conf.json` overlay config, and restarts its interaction worker.
fn recreate_overlay(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    let window = tauri::webview::WebviewWindowBuilder::new(
        app,
        "overlay",
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Kaizflow Overlay")
    .inner_size(420.0, 140.0)
    .min_inner_size(420.0, 140.0)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .build()
    .ok()?;
    if let Ok(Some(monitor)) = window.current_monitor() {
        let monitor_position = monitor.position();
        let monitor_size = monitor.size();
        if let Ok(window_size) = window.outer_size() {
            let x = monitor_position.x + (monitor_size.width as i32 - window_size.width as i32) / 2;
            let y =
                monitor_position.y + monitor_size.height as i32 - window_size.height as i32 - 18;
            let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
        }
    }
    let mode = app
        .try_state::<crate::interaction::OverlayInteraction>()
        .map(|state| state.worker_mode());
    if let Some(mode) = mode {
        let _ = crate::interaction::start_worker(window.clone(), mode);
    }
    Some(window)
}

/// Toggles overlay visibility (recreating it if destroyed) and returns
/// the resulting visibility. Used by the dashboard Flow Bar button.
#[tauri::command]
pub fn toggle_overlay(app: AppHandle) -> bool {
    toggle_overlay_window(&app);
    app.get_webview_window("overlay")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

/// Reports current Flow Bar visibility so the dashboard can sync its
/// Settings toggle on mount instead of assuming visible (S-09).
#[tauri::command]
pub fn get_overlay_visible(app: AppHandle) -> bool {
    app.get_webview_window("overlay")
        .and_then(|window| window.is_visible().ok())
        .unwrap_or(false)
}

/// Builds the system-tray icon/menu and intercepts closing the main
/// dashboard window so it minimizes to the tray when enabled.
pub fn setup_tray(app: &App) -> Result<(), String> {
    let handle = app.handle().clone();

    // Close-to-tray: hide the dashboard instead of quitting. The overlay
    // pill stays available for dictation; use the tray Quit item to exit.
    if let Some(window) = app.get_webview_window("main") {
        let event_handle = handle.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let enabled = event_handle
                    .try_state::<TraySettings>()
                    .map(|settings| settings.is_close_to_tray())
                    .unwrap_or(true);
                if enabled {
                    api.prevent_close();
                    if let Some(main) = event_handle.get_webview_window("main") {
                        let _ = main.hide();
                    }
                }
            }
        });
    }

    let show_item = MenuItem::with_id(app, "show_dashboard", "Show Kaizflow", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let overlay_item = MenuItem::with_id(
        app,
        "toggle_overlay",
        "Show/Hide Flow Bar",
        true,
        None::<&str>,
    )
    .map_err(|error| error.to_string())?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Kaizflow", true, None::<&str>)
        .map_err(|error| error.to_string())?;
    let menu = Menu::with_items(app, &[&show_item, &overlay_item, &quit_item])
        .map_err(|error| error.to_string())?;

    let icon = match app.default_window_icon() {
        Some(icon) => icon,
        None => return Err("no tray icon available".to_owned()),
    };

    TrayIconBuilder::with_id("main")
        .icon(icon.clone())
        .tooltip("Kaizflow")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show_dashboard" => show_main_window(app),
            "toggle_overlay" => toggle_overlay_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                toggle_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|error| error.to_string())?;

    Ok(())
}
