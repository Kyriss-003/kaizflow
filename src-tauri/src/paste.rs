use serde::Serialize;
use tauri::{async_runtime, command, State};

use crate::transcription::TranscriptionController;

const MAX_INSERT_CHARS: usize = 100_000;

#[derive(Serialize)]
pub struct PasteResult {
    inserted: bool,
    copied_to_clipboard: bool,
    message: String,
}

/// Inserts a transcript at the current cursor position. With `id`, inserts
/// that exact transcript (the one just produced); without it, inserts the
/// latest saved transcript ("paste last" action).
#[command]
pub async fn insert_last_transcript(
    id: Option<i64>,
    transcription: State<'_, TranscriptionController>,
) -> Result<PasteResult, String> {
    let text = match id {
        Some(id) => transcription
            .transcript_text_by_id(id)?
            .ok_or_else(|| "That transcript no longer exists".to_owned())?,
        None => transcription
            .latest_transcript_text()?
            .ok_or_else(|| "There is no saved transcript yet".to_owned())?,
    };
    if text.chars().count() > MAX_INSERT_CHARS {
        return Err("The transcript is unusually long and was not inserted".to_owned());
    }

    async_runtime::spawn_blocking(move || insert_text(&text))
        .await
        .map_err(|error| format!("Could not insert the transcript: {error}"))?
}

#[cfg(windows)]
fn focused_element_is_text_input() -> bool {
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{
        CUIAutomation, IUIAutomation, IUIAutomationValuePattern, UIA_DocumentControlTypeId,
        UIA_EditControlTypeId, UIA_TextPatternId, UIA_ValuePatternId,
    };

    // Balance COM initialization: only uninitialize when this call
    // actually initialized the apartment (S_OK / S_FALSE). On
    // RPC_E_CHANGED_MODE the thread already has an apartment, which
    // UI Automation can still use, so proceed without owning it.
    let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
    let owned_init = hr.0 == 0 || hr.0 == 1;

    let result = (|| -> bool {
        let automation: IUIAutomation =
            match unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL) } {
                Ok(a) => a,
                Err(error) => {
                    eprintln!("[paste] UI Automation unavailable: {error}");
                    return false;
                }
            };
        let element = match unsafe { automation.GetFocusedElement() } {
            Ok(e) => e,
            Err(error) => {
                eprintln!("[paste] Could not get focused element: {error}");
                return false;
            }
        };
        // Never type into a password field.
        let is_password = unsafe { element.CurrentIsPassword() }
            .map(|v| v.as_bool())
            .unwrap_or(false);
        if is_password {
            return false;
        }
        let focusable = unsafe { element.CurrentIsKeyboardFocusable() }
            .map(|v| v.as_bool())
            .unwrap_or(false);
        if let Ok(ct) = unsafe { element.CurrentControlType() } {
            if ct == UIA_EditControlTypeId {
                return true;
            }
            if ct == UIA_DocumentControlTypeId {
                // Documents include read-only browser/PDF surfaces: require
                // focusability, a Text pattern, and a present, non-read-only
                // Value pattern before treating the document as editable.
                // Absence of a Value pattern is not proof of editability
                // (browser documents often lack one), so reject then (Q-02).
                if !focusable {
                    return false;
                }
                match unsafe {
                    element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                } {
                    Ok(value) => {
                        let read_only = unsafe { value.CurrentIsReadOnly() }
                            .map(|v| v.as_bool())
                            .unwrap_or(false);
                        if read_only {
                            return false;
                        }
                    }
                    Err(_) => return false,
                }
                return unsafe { element.GetCurrentPattern(UIA_TextPatternId) }.is_ok();
            }
        }
        // Fallback: custom editors / some browser fields expose the Text
        // pattern. Require keyboard focusability so read-only documents
        // do not receive typed input.
        focusable && unsafe { element.GetCurrentPattern(UIA_TextPatternId) }.is_ok()
    })();

    if owned_init {
        unsafe { CoUninitialize() };
    }
    result
}

// Insertion targets the currently focused text field (see below); there
// is no captured-target plumbing anymore.
#[allow(clippy::needless_return)]
fn insert_text(text: &str) -> Result<PasteResult, String> {
    if text.is_empty() {
        return Err("The latest transcript is empty".to_owned());
    }

    // Paste to wherever the cursor is now: if a text field is focused at
    // insertion time, type there (even if focus moved since dictation
    // started). With no text field focused, copy to the clipboard.
    #[cfg(windows)]
    {
        if focused_element_is_text_input() {
            match type_text(text) {
                Ok(()) => {
                    return Ok(PasteResult {
                        inserted: true,
                        copied_to_clipboard: false,
                        message: "Inserted at the cursor.".to_owned(),
                    });
                }
                Err(InjectionError::Rejected) => {
                    copy_to_clipboard(text)?;
                    let pasted = paste_clipboard().is_ok();
                    return Ok(PasteResult {
                        inserted: pasted,
                        copied_to_clipboard: true,
                        message: if pasted {
                            "Direct typing was unavailable; pasted from the clipboard instead."
                                .to_owned()
                        } else {
                            "Direct typing and clipboard paste were unavailable; transcript copied to the clipboard.".to_owned()
                        },
                    });
                }
                Err(error) => {
                    copy_to_clipboard(text)?;
                    return Ok(PasteResult {
                        inserted: false,
                        copied_to_clipboard: true,
                        message: format!(
                            "Text was not fully inserted ({error}); transcript copied to the clipboard without retrying to avoid duplicate text."
                        ),
                    });
                }
            }
        }
        copy_to_clipboard(text)?;
        return Ok(PasteResult {
            inserted: false,
            copied_to_clipboard: true,
            message: "No text field was focused; transcript copied to the clipboard.".to_owned(),
        });
    }

    #[cfg(not(windows))]
    {
        copy_to_clipboard(text)?;
        Ok(PasteResult {
            inserted: false,
            copied_to_clipboard: true,
            message: "No text field was focused; transcript copied to the clipboard. Paste it into the desired app.".to_owned(),
        })
    }
}

fn copy_to_clipboard(text: &str) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|error| format!("Could not access the clipboard: {error}"))?;
    clipboard
        .set_text(text.to_owned())
        .map_err(|error| format!("Could not copy the transcript to the clipboard: {error}"))
}

#[cfg(windows)]
#[derive(Debug)]
enum InjectionError {
    Rejected,
    Partial { sent: u32, total: usize },
}

#[cfg(windows)]
impl std::fmt::Display for InjectionError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Rejected => formatter.write_str("Windows rejected the keyboard input"),
            Self::Partial { sent, total } => {
                write!(formatter, "Windows accepted {sent} of {total} input events")
            }
        }
    }
}

#[cfg(windows)]
fn type_text(text: &str) -> Result<(), InjectionError> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
        VIRTUAL_KEY,
    };

    // Re-check at send time: focus may have moved since the caller's check.
    if !focused_element_is_text_input() {
        return Err(InjectionError::Rejected);
    }
    let mut inputs = Vec::with_capacity(text.encode_utf16().count() * 2);
    for code_unit in text.encode_utf16() {
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: code_unit,
                    dwFlags: KEYEVENTF_UNICODE,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
        inputs.push(INPUT {
            r#type: INPUT_KEYBOARD,
            Anonymous: INPUT_0 {
                ki: KEYBDINPUT {
                    wVk: VIRTUAL_KEY(0),
                    wScan: code_unit,
                    dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                    time: 0,
                    dwExtraInfo: 0,
                },
            },
        });
    }

    let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else if sent == 0 {
        Err(InjectionError::Rejected)
    } else {
        if sent % 2 == 1 {
            // Release the half-typed code unit, but never emit a NUL
            // keystroke if that code unit is unavailable (F-20).
            if let Some(code_unit) = text.encode_utf16().nth((sent / 2) as usize) {
                if code_unit != 0 {
                    let release = INPUT {
                        r#type: INPUT_KEYBOARD,
                        Anonymous: INPUT_0 {
                            ki: KEYBDINPUT {
                                wVk: VIRTUAL_KEY(0),
                                wScan: code_unit,
                                dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP,
                                time: 0,
                                dwExtraInfo: 0,
                            },
                        },
                    };
                    unsafe { SendInput(&[release], size_of::<INPUT>() as i32) };
                }
            }
        }
        Err(InjectionError::Partial {
            sent,
            total: inputs.len(),
        })
    }
}

#[cfg(windows)]
fn paste_clipboard() -> Result<(), String> {
    use std::mem::size_of;
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
        VK_CONTROL, VK_V,
    };

    if !focused_element_is_text_input() {
        return Err("No text field is focused".to_owned());
    }
    let input = |key, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: key,
                wScan: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    };
    let inputs = [
        input(VK_CONTROL, KEYBD_EVENT_FLAGS(0)),
        input(VK_V, KEYBD_EVENT_FLAGS(0)),
        input(VK_V, KEYEVENTF_KEYUP),
        input(VK_CONTROL, KEYEVENTF_KEYUP),
    ];
    let sent = unsafe { SendInput(&inputs, size_of::<INPUT>() as i32) };
    if sent as usize == inputs.len() {
        Ok(())
    } else {
        if sent >= 2 {
            unsafe { SendInput(&inputs[2..3], size_of::<INPUT>() as i32) };
        }
        if sent >= 1 {
            unsafe { SendInput(&inputs[3..4], size_of::<INPUT>() as i32) };
        }
        Err(format!(
            "Windows accepted {sent} of {} paste events",
            inputs.len()
        ))
    }
}
