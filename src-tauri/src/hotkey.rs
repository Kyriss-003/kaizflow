use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{App, Emitter, Runtime, State};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

pub const ACCELERATOR: &str = "Ctrl + Alt + Space";

#[derive(Clone, Serialize)]
pub struct ShortcutStatus {
    pub registered: bool,
    pub message: Option<String>,
}

pub fn register<R: Runtime>(app: &App<R>) -> ShortcutStatus {
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::Space);
    // Push-to-talk: Pressed starts dictation, Released stops it. Ignore
    // key-repeat Pressed events while already started; only emit stop if
    // a start was emitted. A fresh press after release always emits
    // immediately, so rapid tap-then-hold dictation is never swallowed
    // by a time-based debounce (S-04).
    let started = Arc::new(Mutex::new(false));
    match app
        .global_shortcut()
        .on_shortcut(shortcut, move |app, _, event| match event.state {
            ShortcutState::Pressed => {
                let mut should_emit = true;
                if let Ok(mut flag) = started.lock() {
                    if *flag {
                        // Key-repeat while held: already dictating.
                        should_emit = false;
                    } else {
                        *flag = true;
                    }
                }
                if should_emit {
                    let _ = app.emit("dictation-start", ());
                }
            }
            ShortcutState::Released => {
                let was_started = match started.lock() {
                    Ok(mut flag) => {
                        let was = *flag;
                        *flag = false;
                        was
                    }
                    Err(_) => false,
                };
                if was_started {
                    let _ = app.emit("dictation-stop", ());
                }
            }
        }) {
        Ok(()) => ShortcutStatus {
            registered: true,
            message: None,
        },
        Err(error) => {
            let message = format!("Could not register {ACCELERATOR}: {error}");
            eprintln!("{message}");
            ShortcutStatus {
                registered: false,
                message: Some(message),
            }
        }
    }
}

#[tauri::command]
pub fn get_shortcut_status(status: State<'_, ShortcutStatus>) -> ShortcutStatus {
    status.inner().clone()
}
