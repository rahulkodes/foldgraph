//! Persisted window geometry.
//!
//! The window's outer position and size are stored in
//! `app_data_dir/window-state.json` in physical pixels. Restoring clamps the
//! saved rectangle into a monitor that still exists, enforces the 800×560
//! minimum, and pushes a partially off-screen window fully into the target's
//! work area, so unplugging a monitor never strands the window.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// File name under the app data directory.
pub const WINDOW_STATE_FILE: &str = "window-state.json";

/// Matches the minimum size in `tauri.conf.json`.
pub const MIN_WIDTH: u32 = 800;
pub const MIN_HEIGHT: u32 = 560;

/// Saved outer geometry in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowGeometry {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl WindowGeometry {
    /// Fit this rectangle into the most relevant monitor work area.
    ///
    /// With no known monitor the position is kept and only the minimum size is
    /// enforced. Otherwise the window is clamped to the monitor it overlaps
    /// most (falling back to the monitor under its center, then the first one),
    /// never shrinks below the minimum, and never grows past that work area.
    pub fn clamped(self, monitors: &[WindowArea]) -> Self {
        let Some(area) = pick_area(self, monitors) else {
            return Self {
                width: self.width.max(MIN_WIDTH),
                height: self.height.max(MIN_HEIGHT),
                ..self
            };
        };

        let width = self.width.clamp(MIN_WIDTH, area.width.max(MIN_WIDTH));
        let height = self.height.clamp(MIN_HEIGHT, area.height.max(MIN_HEIGHT));
        let max_x = area
            .x
            .saturating_add(area.width.saturating_sub(width) as i32);
        let max_y = area
            .y
            .saturating_add(area.height.saturating_sub(height) as i32);

        Self {
            x: self.x.clamp(area.x, max_x),
            y: self.y.clamp(area.y, max_y),
            width,
            height,
        }
    }
}

/// A monitor work area in physical pixels, excluding the menu bar and dock.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl WindowArea {
    fn overlap(&self, geometry: &WindowGeometry) -> u64 {
        let left = i64::from(self.x).max(i64::from(geometry.x));
        let top = i64::from(self.y).max(i64::from(geometry.y));
        let right = (i64::from(self.x) + i64::from(self.width))
            .min(i64::from(geometry.x) + i64::from(geometry.width));
        let bottom = (i64::from(self.y) + i64::from(self.height))
            .min(i64::from(geometry.y) + i64::from(geometry.height));
        let width = (right - left).max(0) as u64;
        let height = (bottom - top).max(0) as u64;
        width * height
    }

    fn contains_center(&self, geometry: &WindowGeometry) -> bool {
        let center_x = i64::from(geometry.x) + i64::from(geometry.width) / 2;
        let center_y = i64::from(geometry.y) + i64::from(geometry.height) / 2;
        center_x >= i64::from(self.x)
            && center_x <= i64::from(self.x) + i64::from(self.width)
            && center_y >= i64::from(self.y)
            && center_y <= i64::from(self.y) + i64::from(self.height)
    }

    /// Squared distance from the window center to this area, used only when
    /// the window overlaps no monitor at all.
    fn center_distance(&self, geometry: &WindowGeometry) -> u64 {
        let center_x = i64::from(geometry.x) + i64::from(geometry.width) / 2;
        let center_y = i64::from(geometry.y) + i64::from(geometry.height) / 2;
        let left = i64::from(self.x);
        let top = i64::from(self.y);
        let right = left + i64::from(self.width);
        let bottom = top + i64::from(self.height);
        let dx = (left - center_x).max(center_x - right).max(0) as u64;
        let dy = (top - center_y).max(center_y - bottom).max(0) as u64;
        dx * dx + dy * dy
    }
}

fn pick_area(geometry: WindowGeometry, monitors: &[WindowArea]) -> Option<&WindowArea> {
    let mut best: Option<(&WindowArea, u64)> = None;
    for area in monitors {
        let overlap = area.overlap(&geometry);
        if overlap > 0 && best.is_none_or(|(_, best_overlap)| overlap > best_overlap) {
            best = Some((area, overlap));
        }
    }
    if let Some((area, _)) = best {
        return Some(area);
    }
    monitors
        .iter()
        .find(|area| area.contains_center(&geometry))
        .or_else(|| {
            monitors
                .iter()
                .min_by_key(|area| area.center_distance(&geometry))
        })
}

/// Load saved geometry. A missing or corrupt file means "use the defaults".
pub fn load(app_data_dir: &Path) -> Option<WindowGeometry> {
    let bytes = fs::read(app_data_dir.join(WINDOW_STATE_FILE)).ok()?;
    serde_json::from_slice(&bytes).ok()
}

/// Save geometry atomically (temp file + rename).
pub fn save(app_data_dir: &Path, geometry: &WindowGeometry) -> io::Result<()> {
    let bytes = serde_json::to_vec_pretty(geometry)
        .map_err(|error| io::Error::other(format!("cannot serialize window state: {error}")))?;
    fs::create_dir_all(app_data_dir)?;

    let file: PathBuf = app_data_dir.join(WINDOW_STATE_FILE);
    let temporary = file.with_extension("json.tmp");
    fs::write(&temporary, bytes)?;

    #[cfg(windows)]
    {
        // `rename` does not replace an existing file on Windows.
        let _ = fs::remove_file(&file);
    }

    fs::rename(&temporary, &file)
}
