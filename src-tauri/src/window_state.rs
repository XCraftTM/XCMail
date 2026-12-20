//! Persists the main window's position, size and maximized state across restarts and tray hides.
//!
//! Tracks physical outer position and physical inner size (matching Tauri's `set_position` /
//! `set_size` on Windows), ignores minimized/hidden coordinates (Win32 reports `(-32000, -32000)`
//! while minimized), keeps the normal bounds intact while maximized, and clamps restored
//! placements onto currently connected monitors so a disconnected second display never leaves
//! XCMail off-screen.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use tauri::{Monitor, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow, Window};

/// Logical minimum window size configured in `tauri.conf.json`.
const MIN_LOGICAL_WIDTH: u32 = 960;
const MIN_LOGICAL_HEIGHT: u32 = 620;

/// Win32 moves minimized windows to `(-32000, -32000)`. Reject anything near that range even if
/// `is_minimized()` raced with `WM_MOVE`.
const MINIMIZED_COORD_THRESHOLD: i32 = -30_000;

/// Minimum plausible physical dimensions of a real (non-minimized) window.
const MIN_CAPTURED_WIDTH: u32 = 400;
const MIN_CAPTURED_HEIGHT: u32 = 300;

/// Windows 11 invisible resize borders extend ~7 px outside the visible frame, so an edge-snapped
/// window on a monitor starting at `x = 0` legitimately sits at `x = -7`.
const FRAME_SLOP_X: i32 = 16;
const FRAME_SLOP_Y: i32 = 8;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedWindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MonitorRect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    /// `scale_factor * 1000`, e.g. 1000 = 100%, 1250 = 125%, 1500 = 150%.
    pub scale_milli: u32,
}

impl MonitorRect {
    fn from_tauri(mon: &Monitor) -> Self {
        let work = mon.work_area();
        let scale = mon.scale_factor();
        let scale_milli = if scale.is_finite() && scale > 0.25 {
            (scale * 1000.0).round() as u32
        } else {
            1000
        };
        Self {
            x: work.position.x,
            y: work.position.y,
            width: work.size.width,
            height: work.size.height,
            scale_milli,
        }
    }

    fn contains_point(&self, px: i32, py: i32) -> bool {
        let right = i64::from(self.x) + i64::from(self.width);
        let bottom = i64::from(self.y) + i64::from(self.height);
        i64::from(px) >= i64::from(self.x)
            && i64::from(px) < right
            && i64::from(py) >= i64::from(self.y)
            && i64::from(py) < bottom
    }

    fn overlap_dims(&self, rx: i32, ry: i32, rw: u32, rh: u32) -> (i64, i64) {
        let left = i64::from(self.x).max(i64::from(rx));
        let top = i64::from(self.y).max(i64::from(ry));
        let right = (i64::from(self.x) + i64::from(self.width)).min(i64::from(rx) + i64::from(rw));
        let bottom = (i64::from(self.y) + i64::from(self.height)).min(i64::from(ry) + i64::from(rh));
        ((right - left).max(0), (bottom - top).max(0))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestoredPlacement {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// Validates and fits a saved placement against the currently connected monitors.
/// Returns `None` if no monitors are reported or the saved dimensions are unusable.
pub fn fit_to_monitors(
    saved: &SavedWindowState,
    monitors: &[MonitorRect],
    primary: Option<MonitorRect>,
) -> Option<RestoredPlacement> {
    if saved.width < MIN_CAPTURED_WIDTH || saved.height < MIN_CAPTURED_HEIGHT {
        return None;
    }
    if monitors.is_empty() && primary.is_none() {
        return None;
    }

    let min_overlap_w = i64::from((saved.width / 2).min(120));
    let min_overlap_h = i64::from((saved.height / 2).min(50));

    // Pick the monitor with the largest visible overlap with the saved rectangle.
    let best_overlap = monitors
        .iter()
        .filter_map(|m| {
            let (ow, oh) = m.overlap_dims(saved.x, saved.y, saved.width, saved.height);
            if ow >= min_overlap_w && oh >= min_overlap_h {
                Some((*m, ow * oh))
            } else {
                None
            }
        })
        .max_by_key(|(_, area)| *area)
        .map(|(m, _)| m);

    if let Some(mon) = best_overlap {
        let (w, h) = clamp_size_to_monitor(saved.width, saved.height, mon);
        // Keep the titlebar reachable while leaving normal Windows aero-snap borders untouched.
        let min_x = (i64::from(mon.x) - i64::from(w) + 120).min(i64::from(mon.x - FRAME_SLOP_X));
        let max_x = (i64::from(mon.x) + i64::from(mon.width) - 120).max(i64::from(mon.x - FRAME_SLOP_X));
        let min_y = i64::from(mon.y - FRAME_SLOP_Y);
        let max_y = (i64::from(mon.y) + i64::from(mon.height) - 60).max(min_y);
        let x = i64::from(saved.x).clamp(min_x, max_x) as i32;
        let y = i64::from(saved.y).clamp(min_y, max_y) as i32;
        return Some(RestoredPlacement {
            x,
            y,
            width: w,
            height: h,
            maximized: saved.maximized,
        });
    }

    // Disconnected monitor / completely off-screen: center on the primary (or first) monitor
    // while keeping the user's preferred size and maximized state.
    let fallback = primary.or_else(|| monitors.first().copied())?;
    let (w, h) = clamp_size_to_monitor(saved.width, saved.height, fallback);
    let x = fallback.x + ((fallback.width.saturating_sub(w)) / 2) as i32;
    let y = fallback.y + ((fallback.height.saturating_sub(h)) / 2) as i32;
    Some(RestoredPlacement {
        x,
        y,
        width: w,
        height: h,
        maximized: saved.maximized,
    })
}

fn clamp_size_to_monitor(width: u32, height: u32, mon: MonitorRect) -> (u32, u32) {
    let min_w = ((u64::from(MIN_LOGICAL_WIDTH) * u64::from(mon.scale_milli)) / 1000) as u32;
    let min_h = ((u64::from(MIN_LOGICAL_HEIGHT) * u64::from(mon.scale_milli)) / 1000) as u32;
    let w = width.clamp(min_w.min(mon.width), mon.width.max(MIN_CAPTURED_WIDTH));
    let h = height.clamp(min_h.min(mon.height), mon.height.max(MIN_CAPTURED_HEIGHT));
    (w, h)
}

/// Pure state transition for a move/resize event; returns `true` when the saved state changed.
pub fn update_saved_state(
    slot: &mut Option<SavedWindowState>,
    visible: bool,
    minimized: bool,
    maximized: bool,
    outer_pos: Option<(i32, i32)>,
    inner_size: Option<(u32, u32)>,
    current_monitor: Option<MonitorRect>,
) -> bool {
    if !visible || minimized {
        return false;
    }

    if maximized {
        let mut next = slot.clone().unwrap_or_else(|| {
            if let Some(mon) = current_monitor {
                let (w, h) = clamp_size_to_monitor(1380, 860, mon);
                SavedWindowState {
                    x: mon.x + ((mon.width.saturating_sub(w)) / 2) as i32,
                    y: mon.y + ((mon.height.saturating_sub(h)) / 2) as i32,
                    width: w,
                    height: h,
                    maximized: true,
                }
            } else {
                SavedWindowState {
                    x: 100,
                    y: 100,
                    width: 1380,
                    height: 860,
                    maximized: true,
                }
            }
        });
        next.maximized = true;
        // If a maximized window was moved onto another display (e.g. Win+Shift+Arrow), anchor
        // its restored position onto that display so the next launch maximizes on the same one.
        if let Some(mon) = current_monitor {
            let center_x = next.x.saturating_add((next.width / 2) as i32);
            let center_y = next.y.saturating_add((next.height / 2) as i32);
            if !mon.contains_point(center_x, center_y) {
                let (w, h) = clamp_size_to_monitor(next.width, next.height, mon);
                next.width = w;
                next.height = h;
                next.x = mon.x + ((mon.width.saturating_sub(w)) / 2) as i32;
                next.y = mon.y + ((mon.height.saturating_sub(h)) / 2) as i32;
            }
        }
        if slot.as_ref() != Some(&next) {
            *slot = Some(next);
            return true;
        }
        return false;
    }

    let (Some((x, y)), Some((width, height))) = (outer_pos, inner_size) else {
        return false;
    };
    if x <= MINIMIZED_COORD_THRESHOLD
        || y <= MINIMIZED_COORD_THRESHOLD
        || width < MIN_CAPTURED_WIDTH
        || height < MIN_CAPTURED_HEIGHT
    {
        return false;
    }
    let next = SavedWindowState {
        x,
        y,
        width,
        height,
        maximized: false,
    };
    if slot.as_ref() != Some(&next) {
        *slot = Some(next);
        return true;
    }
    false
}

pub fn read_window_state(path: &Path) -> Option<SavedWindowState> {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
}

pub fn write_window_state(path: &Path, state: &SavedWindowState) -> Result<(), String> {
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    fs::write(&tmp, &json).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

pub struct WindowStateTracker {
    path: PathBuf,
    state: Mutex<Option<SavedWindowState>>,
    ready: AtomicBool,
    pending_maximize: AtomicBool,
    dirty: AtomicBool,
    save_notify: Arc<tokio::sync::Notify>,
}

impl WindowStateTracker {
    pub fn new(path: PathBuf) -> Self {
        let initial = read_window_state(&path);
        Self {
            path,
            state: Mutex::new(initial),
            ready: AtomicBool::new(false),
            pending_maximize: AtomicBool::new(false),
            dirty: AtomicBool::new(false),
            save_notify: Arc::new(tokio::sync::Notify::new()),
        }
    }

    /// Starts the background debounced writer so dragging/resizing doesn't hammer the disk.
    pub fn spawn_saver(self: &Arc<Self>) {
        let tracker = Arc::clone(self);
        tauri::async_runtime::spawn(async move {
            loop {
                tracker.save_notify.notified().await;
                // Wait until moves/resizes settle for 400 ms before persisting.
                loop {
                    tokio::select! {
                        _ = tokio::time::sleep(std::time::Duration::from_millis(400)) => break,
                        _ = tracker.save_notify.notified() => {}
                    }
                }
                let t = Arc::clone(&tracker);
                let _ = tauri::async_runtime::spawn_blocking(move || t.flush()).await;
            }
        });
    }

    /// Applies the saved placement before the window is first shown.
    pub fn restore(&self, window: &WebviewWindow, start_minimized: bool) {
        let saved = self.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(saved) = saved {
            let monitors: Vec<MonitorRect> = window
                .available_monitors()
                .unwrap_or_default()
                .iter()
                .map(MonitorRect::from_tauri)
                .collect();
            let primary = window
                .primary_monitor()
                .ok()
                .flatten()
                .map(|m| MonitorRect::from_tauri(&m));

            if let Some(p) = fit_to_monitors(&saved, &monitors, primary) {
                // Position first so Windows switches DPI to the target monitor, then size, then
                // re-apply position in case WM_DPICHANGED shifted the origin.
                let _ = window.set_position(Position::Physical(PhysicalPosition::new(p.x, p.y)));
                let _ = window.set_size(Size::Physical(PhysicalSize::new(p.width, p.height)));
                let _ = window.set_position(Position::Physical(PhysicalPosition::new(p.x, p.y)));
                if p.maximized {
                    if start_minimized {
                        // Calling maximize() on a hidden Win32 window forces it visible; defer
                        // until the user actually opens the window from the tray.
                        self.pending_maximize.store(true, Ordering::Release);
                    } else {
                        let _ = window.maximize();
                    }
                }
            }
        }
        if !start_minimized {
            let _ = window.show();
            let _ = window.set_focus();
        }
        self.ready.store(true, Ordering::Release);
    }

    /// Captures the current window bounds on move/resize/close (ignores events before restore
    /// finishes or while hidden/minimized).
    pub fn capture_window(&self, window: &Window) {
        if !self.ready.load(Ordering::Acquire) {
            return;
        }
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        let maximized = window.is_maximized().unwrap_or(false);
        let outer_pos = window.outer_position().ok().map(|p| (p.x, p.y));
        let inner_size = window.inner_size().ok().map(|s| (s.width, s.height));
        let current_mon = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| MonitorRect::from_tauri(&m));

        let changed = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            update_saved_state(&mut guard, visible, minimized, maximized, outer_pos, inner_size, current_mon)
        };
        if changed {
            self.dirty.store(true, Ordering::Release);
            self.save_notify.notify_one();
        }
    }

    /// Captures the current bounds from a `WebviewWindow` (e.g. right before tray "Quit").
    pub fn capture_webview(&self, window: &WebviewWindow) {
        if !self.ready.load(Ordering::Acquire) {
            return;
        }
        let visible = window.is_visible().unwrap_or(false);
        let minimized = window.is_minimized().unwrap_or(false);
        let maximized = window.is_maximized().unwrap_or(false);
        let outer_pos = window.outer_position().ok().map(|p| (p.x, p.y));
        let inner_size = window.inner_size().ok().map(|s| (s.width, s.height));
        let current_mon = window
            .current_monitor()
            .ok()
            .flatten()
            .map(|m| MonitorRect::from_tauri(&m));

        let changed = {
            let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
            update_saved_state(&mut guard, visible, minimized, maximized, outer_pos, inner_size, current_mon)
        };
        if changed {
            self.dirty.store(true, Ordering::Release);
        }
    }

    pub fn set_pending_maximize(&self, value: bool) {
        self.pending_maximize.store(value, Ordering::Release);
    }

    pub fn take_pending_maximize(&self) -> bool {
        self.pending_maximize.swap(false, Ordering::AcqRel)
    }

    /// Marks the window tracker inactive while the WebView window is destroyed (sleeping in
    /// the tray) or being recreated, so creation events can't overwrite saved bounds.
    pub fn reset_for_recreate(&self) {
        self.ready.store(false, Ordering::Release);
        self.pending_maximize.store(false, Ordering::Release);
    }

    /// Persists any pending changes immediately (called on close/hide/quit).
    pub fn flush(&self) {
        if !self.dirty.swap(false, Ordering::AcqRel) {
            return;
        }
        let snapshot = self.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
        if let Some(state) = snapshot {
            let _ = write_window_state(&self.path, &state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon(x: i32, y: i32, width: u32, height: u32, scale_milli: u32) -> MonitorRect {
        MonitorRect { x, y, width, height, scale_milli }
    }

    #[test]
    fn restores_exact_position_and_size_including_second_monitor() {
        let m1 = mon(0, 0, 1920, 1040, 1000);
        let m2 = mon(1920, 0, 2560, 1400, 1250);
        let saved = SavedWindowState {
            x: 2100,
            y: 120,
            width: 1600,
            height: 980,
            maximized: false,
        };
        let p = fit_to_monitors(&saved, &[m1, m2], Some(m1)).unwrap();
        assert_eq!(p.x, 2100);
        assert_eq!(p.y, 120);
        assert_eq!(p.width, 1600);
        assert_eq!(p.height, 980);
        assert!(!p.maximized);
    }

    #[test]
    fn preserves_win11_aero_snap_negative_border_offset() {
        let m1 = mon(0, 0, 1920, 1040, 1000);
        let saved = SavedWindowState {
            x: -7,
            y: 0,
            width: 960,
            height: 1040,
            maximized: false,
        };
        let p = fit_to_monitors(&saved, &[m1], Some(m1)).unwrap();
        assert_eq!(p.x, -7);
        assert_eq!(p.y, 0);
    }

    #[test]
    fn disconnected_monitor_falls_back_to_primary_and_keeps_size_and_maximized() {
        let m1 = mon(0, 0, 1920, 1040, 1000);
        let saved = SavedWindowState {
            x: 2400,
            y: 100,
            width: 1400,
            height: 900,
            maximized: true,
        };
        let p = fit_to_monitors(&saved, &[m1], Some(m1)).unwrap();
        assert_eq!(p.width, 1400);
        assert_eq!(p.height, 900);
        assert_eq!(p.x, 260);
        assert_eq!(p.y, 70);
        assert!(p.maximized);
    }

    #[test]
    fn minimized_and_hidden_events_never_overwrite_good_bounds() {
        let mut slot = Some(SavedWindowState {
            x: 150,
            y: 90,
            width: 1400,
            height: 850,
            maximized: false,
        });
        assert!(!update_saved_state(&mut slot, true, true, false, Some((-32000, -32000)), Some((160, 28)), None));
        assert!(!update_saved_state(&mut slot, true, false, false, Some((-32000, -32000)), Some((1400, 850)), None));
        assert!(!update_saved_state(&mut slot, false, false, false, Some((0, 0)), Some((1000, 700)), None));
        assert_eq!(slot.as_ref().unwrap().x, 150);
        assert_eq!(slot.as_ref().unwrap().width, 1400);
    }

    #[test]
    fn maximizing_preserves_normal_size_and_tracks_monitor_switch() {
        let m1 = mon(0, 0, 1920, 1040, 1000);
        let m2 = mon(1920, 0, 2560, 1400, 1000);
        let mut slot = Some(SavedWindowState {
            x: 120,
            y: 80,
            width: 1400,
            height: 860,
            maximized: false,
        });
        // Maximize on same monitor -> keeps normal x/y/width/height
        assert!(update_saved_state(&mut slot, true, false, true, Some((-8, -8)), Some((1920, 1040)), Some(m1)));
        let s = slot.as_ref().unwrap();
        assert!(s.maximized);
        assert_eq!((s.x, s.y, s.width, s.height), (120, 80, 1400, 860));

        // Win+Shift+Right moves maximized window to monitor 2 -> anchors restored pos on monitor 2
        assert!(update_saved_state(&mut slot, true, false, true, Some((1912, -8)), Some((2560, 1400)), Some(m2)));
        let s2 = slot.as_ref().unwrap();
        assert!(s2.maximized);
        assert!(m2.contains_point(s2.x + (s2.width / 2) as i32, s2.y + (s2.height / 2) as i32));
        assert_eq!((s2.width, s2.height), (1400, 860));
    }

    #[test]
    fn window_state_roundtrips_atomically_on_disk() {
        let dir = std::env::temp_dir().join(format!("xcmail-ws-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("window_state.json");
        let saved = SavedWindowState {
            x: 200,
            y: 120,
            width: 1500,
            height: 900,
            maximized: true,
        };
        write_window_state(&path, &saved).unwrap();
        assert_eq!(read_window_state(&path), Some(saved));
        let _ = fs::remove_dir_all(&dir);
    }
}
