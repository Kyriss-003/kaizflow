use std::sync::{
    atomic::{AtomicU8, Ordering},
    Arc,
};

#[cfg(windows)]
use std::{
    thread,
    time::{Duration, Instant},
};

use tauri::{State, WebviewWindow};

#[cfg(windows)]
use tauri::PhysicalPosition;

#[cfg(windows)]
const MODE_EXPANDED: u8 = 1;
#[cfg(windows)]
const MODE_NOTICE: u8 = 4;
#[cfg(windows)]
const POLL_INTERVAL: Duration = Duration::from_millis(16);
#[cfg(windows)]
const SNAP_DELAY: Duration = Duration::from_millis(250);
#[cfg(windows)]
const SNAP_DISTANCE: f64 = 32.0;
// Hit-test geometry, in logical (pre-scale) pixels, measured from the
// window's bottom-center. The pill DOM lives at the bottom-center of the
// 420x140 overlay window (see src/App.tsx: idle h-7/min-w-44, expanded
// h-10/min-w-232, notice above the pill), so these window-local zones are
// invariant to where the window itself is dragged/snapped on screen.
// Zones are generous supersets of the rendered pill/notice rects.
#[cfg(windows)]
const HIT_PILL_BOTTOM_PX: f64 = 56.0;
#[cfg(windows)]
const HIT_PILL_HALF_IDLE_PX: f64 = 54.0;
#[cfg(windows)]
const HIT_PILL_HALF_EXPANDED_PX: f64 = 130.0;
#[cfg(windows)]
const HIT_NOTICE_TOP_PX: f64 = 136.0;
#[cfg(windows)]
const HIT_NOTICE_BOTTOM_PX: f64 = 52.0;
#[cfg(windows)]
const HIT_NOTICE_HALF_PX: f64 = 180.0;
#[cfg(windows)]
const MAX_CONSECUTIVE_POLL_ERRORS: u32 = 100;

#[derive(Default)]
pub struct OverlayInteraction {
    mode: Arc<AtomicU8>,
}

impl OverlayInteraction {
    pub fn worker_mode(&self) -> Arc<AtomicU8> {
        Arc::clone(&self.mode)
    }
}

#[tauri::command]
pub fn set_overlay_mode(mode: u8, interaction: State<'_, OverlayInteraction>) {
    interaction.mode.store(mode & 0b111, Ordering::Relaxed);
}

#[cfg(windows)]
pub fn start_worker(window: WebviewWindow, mode: Arc<AtomicU8>) -> std::io::Result<()> {
    thread::Builder::new()
        .name("kaizflow-overlay-interaction".to_owned())
        .spawn(move || run_worker(window, mode))
        .map(|_| ())
}

#[cfg(not(windows))]
pub fn start_worker(_window: WebviewWindow, _mode: Arc<AtomicU8>) -> std::io::Result<()> {
    Ok(())
}

#[cfg(windows)]
fn run_worker(window: WebviewWindow, mode: Arc<AtomicU8>) {
    let mut ignoring_cursor = window.set_ignore_cursor_events(true).is_ok();
    let mut last_position = window.outer_position().ok();
    let mut last_move_at = Instant::now();
    let mut snapped_position = last_position;
    let mut poll_errors: u32 = 0;

    loop {
        thread::sleep(POLL_INTERVAL);

        let Ok(position) = window.outer_position() else {
            // A destroyed window errors forever; stop polling instead of
            // spinning on a dead handle for the life of the process.
            poll_errors += 1;
            if poll_errors >= MAX_CONSECUTIVE_POLL_ERRORS {
                break;
            }
            continue;
        };
        poll_errors = 0;
        let Ok(size) = window.outer_size() else {
            poll_errors += 1;
            if poll_errors >= MAX_CONSECUTIVE_POLL_ERRORS {
                break;
            }
            continue;
        };
        let Ok(scale) = window.scale_factor() else {
            poll_errors += 1;
            if poll_errors >= MAX_CONSECUTIVE_POLL_ERRORS {
                break;
            }
            continue;
        };

        if last_position != Some(position) {
            last_position = Some(position);
            last_move_at = Instant::now();
            snapped_position = None;
        }

        if let Some(pointer) = cursor_position() {
            let local_x = pointer.x - position.x;
            let local_y = pointer.y - position.y;
            let width = size.width as i32;
            let height = size.height as i32;
            let center_x = width / 2;
            let mode = mode.load(Ordering::Relaxed);
            // Window-local bottom-center pill/notice zones (see constants above).
            let over_pill = local_y >= height - (HIT_PILL_BOTTOM_PX * scale) as i32
                && local_y <= height
                && (local_x - center_x).abs()
                    <= (if mode & MODE_EXPANDED != 0 {
                        HIT_PILL_HALF_EXPANDED_PX
                    } else {
                        HIT_PILL_HALF_IDLE_PX
                    } * scale) as i32;
            let over_notice = (mode & MODE_NOTICE) != 0
                && local_y >= height - (HIT_NOTICE_TOP_PX * scale) as i32
                && local_y <= height - (HIT_NOTICE_BOTTOM_PX * scale) as i32
                && (local_x - center_x).abs() <= (HIT_NOTICE_HALF_PX * scale) as i32;
            let should_ignore = !(over_pill || over_notice);

            if should_ignore != ignoring_cursor
                && window.set_ignore_cursor_events(should_ignore).is_ok()
            {
                ignoring_cursor = should_ignore;
            }
        }

        if snapped_position != Some(position) && last_move_at.elapsed() >= SNAP_DELAY {
            if let Ok(Some(monitor)) = window.current_monitor() {
                let monitor_position = monitor.position();
                let monitor_size = monitor.size();
                let left = monitor_position.x;
                let right = (left + monitor_size.width as i32 - size.width as i32).max(left);
                let top = monitor_position.y;
                let bottom = (top + monitor_size.height as i32 - size.height as i32).max(top);
                let threshold = (SNAP_DISTANCE * scale) as i32;
                let candidates = [
                    (
                        (position.x - left).abs(),
                        PhysicalPosition::new(left, position.y.clamp(top, bottom)),
                    ),
                    (
                        (right - position.x).abs(),
                        PhysicalPosition::new(right, position.y.clamp(top, bottom)),
                    ),
                    (
                        (position.y - top).abs(),
                        PhysicalPosition::new(position.x.clamp(left, right), top),
                    ),
                    (
                        (bottom - position.y).abs(),
                        PhysicalPosition::new(position.x.clamp(left, right), bottom),
                    ),
                ];
                let target = candidates
                    .into_iter()
                    .filter(|(distance, _)| *distance <= threshold)
                    .min_by_key(|(distance, _)| *distance)
                    .map(|(_, target)| target);

                if let Some(target) = target {
                    snapped_position = Some(target);
                    if target != position {
                        if window.set_position(target).is_ok() {
                            last_position = Some(target);
                            last_move_at = Instant::now();
                        } else {
                            snapped_position = None;
                        }
                    }
                } else {
                    snapped_position = Some(position);
                }
            }
        }
    }
}

#[cfg(windows)]
fn cursor_position() -> Option<PhysicalPosition<i32>> {
    use windows::Win32::{Foundation::POINT, UI::WindowsAndMessaging::GetCursorPos};

    let mut point = POINT { x: 0, y: 0 };
    unsafe { GetCursorPos(&mut point) }
        .ok()
        .map(|()| PhysicalPosition::new(point.x, point.y))
}
