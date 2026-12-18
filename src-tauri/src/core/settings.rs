//! Persisted user settings.
//!
//! Preferences live in `app_data_dir/settings.json`. Automation approval is
//! keyed by canonical root path rather than the transient root id and defaults
//! to off: a missing, empty, or corrupt file reads as "no root has automation
//! enabled". Every preference has a serde default so a file written by an older
//! or newer version still loads.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// File name under the app data directory.
pub const SETTINGS_FILE: &str = "settings.json";

/// Smallest and largest accepted initial auto-expansion depth.
pub const MIN_DEFAULT_DEPTH: u8 = 1;
pub const MAX_DEFAULT_DEPTH: u8 = 20;

/// Files and folders down to ten levels are loaded when a root opens.
pub const DEFAULT_DEPTH: u8 = 10;

/// Smallest and largest accepted focus depth (levels fitted on open).
pub const MIN_FOCUS_DEPTH: u8 = 1;
pub const MAX_FOCUS_DEPTH: u8 = 20;
pub const DEFAULT_FOCUS_DEPTH: u8 = 4;

/// Smallest and largest accepted "Load more" batch size.
pub const MIN_LOAD_BATCH_SIZE: u8 = 1;
pub const MAX_LOAD_BATCH_SIZE: u8 = 20;
pub const DEFAULT_LOAD_BATCH_SIZE: u8 = 10;

/// Persisted child-order preferences for the graph cards.
pub const SORT_NAME: &str = "name";
pub const SORT_SIZE: &str = "size";
pub const SORT_MODIFIED: &str = "modified";
pub const SORT_KIND: &str = "kind";
pub const SORT_ASC: &str = "asc";
pub const SORT_DESC: &str = "desc";
pub const SORT_FIELDS: &[&str] = &[SORT_NAME, SORT_SIZE, SORT_MODIFIED, SORT_KIND];
pub const SORT_DIRS: &[&str] = &[SORT_ASC, SORT_DESC];

/// Persisted visual density preference (RKS-155).
pub const DENSITY_COMFORTABLE: &str = "comfortable";
pub const DENSITY_COMPACT: &str = "compact";
pub const DENSITIES: &[&str] = &[DENSITY_COMFORTABLE, DENSITY_COMPACT];

fn default_density() -> String {
    DENSITY_COMFORTABLE.to_owned()
}

fn default_sort_by() -> String {
    SORT_NAME.to_owned()
}

fn default_sort_dir() -> String {
    SORT_ASC.to_owned()
}

fn default_depth() -> u8 {
    DEFAULT_DEPTH
}

fn default_focus_depth() -> u8 {
    DEFAULT_FOCUS_DEPTH
}

fn default_load_batch_size() -> u8 {
    DEFAULT_LOAD_BATCH_SIZE
}

fn default_true() -> bool {
    true
}

/// Current settings document version.
///
/// Version 0 means the file predates settings versioning, which is the same as
/// "written before RKS-46 changed the `show_files` default". [`SettingsStore::load`]
/// upgrades such a profile once and stamps this version.
pub const CURRENT_SETTINGS_VERSION: u32 = 1;

/// The on-disk settings document.
///
/// Every field has a serde default so a file written by an older or newer
/// version still loads; adding a preference never breaks an existing file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsData {
    /// Document version; an unversioned file reads as 0 (legacy).
    #[serde(default)]
    pub settings_version: u32,
    #[serde(default)]
    pub automation_roots: Vec<String>,
    #[serde(default = "default_depth")]
    pub default_depth: u8,
    #[serde(default = "default_focus_depth")]
    pub focus_depth: u8,
    #[serde(default = "default_load_batch_size")]
    pub load_batch_size: u8,
    #[serde(default = "default_true")]
    pub show_files: bool,
    #[serde(default)]
    pub show_hidden: bool,
    #[serde(default = "default_true")]
    pub confirm_trash: bool,
    #[serde(default = "default_true")]
    pub animations: bool,
    #[serde(default)]
    pub first_run_complete: bool,
    /// True once the first-run coach tips were completed or skipped.
    #[serde(default)]
    pub tips_complete: bool,
    /// Opt-in launch behaviour: reopen the last root instead of Welcome.
    #[serde(default)]
    pub reopen_last_root: bool,
    /// Tri-state minimap preference: `None` = automatic (on for roots with
    /// more than 20 cards, off for tiny trees), `Some(true/false)` = explicit.
    #[serde(default)]
    pub minimap_visible: Option<bool>,
    /// Child sort key: `name` (default), `size`, `modified`, or `kind`.
    #[serde(default = "default_sort_by")]
    pub sort_by: String,
    /// Child sort direction: `asc` (default) or `desc`.
    #[serde(default = "default_sort_dir")]
    pub sort_dir: String,
    /// Row/card density: `comfortable` (default, 28 px rows) or `compact` (24 px).
    #[serde(default = "default_density")]
    pub density: String,
}

impl Default for SettingsData {
    fn default() -> Self {
        Self {
            settings_version: CURRENT_SETTINGS_VERSION,
            automation_roots: Vec::new(),
            default_depth: DEFAULT_DEPTH,
            focus_depth: DEFAULT_FOCUS_DEPTH,
            load_batch_size: DEFAULT_LOAD_BATCH_SIZE,
            show_files: true,
            show_hidden: false,
            confirm_trash: true,
            animations: true,
            first_run_complete: false,
            tips_complete: false,
            reopen_last_root: false,
            minimap_visible: None,
            sort_by: default_sort_by(),
            sort_dir: default_sort_dir(),
            density: default_density(),
        }
    }
}

impl From<&SettingsData> for AppSettings {
    fn from(data: &SettingsData) -> Self {
        Self {
            default_depth: data.default_depth,
            focus_depth: data.focus_depth,
            load_batch_size: data.load_batch_size,
            show_files: data.show_files,
            show_hidden: data.show_hidden,
            confirm_trash: data.confirm_trash,
            animations: data.animations,
            first_run_complete: data.first_run_complete,
            tips_complete: data.tips_complete,
            reopen_last_root: data.reopen_last_root,
            minimap_visible: data.minimap_visible,
            sort_by: data.sort_by.clone(),
            sort_dir: data.sort_dir.clone(),
            density: data.density.clone(),
        }
    }
}

/// The preferences the renderer reads and writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub default_depth: u8,
    pub focus_depth: u8,
    pub load_batch_size: u8,
    pub show_files: bool,
    pub show_hidden: bool,
    pub confirm_trash: bool,
    pub animations: bool,
    pub first_run_complete: bool,
    #[serde(default)]
    pub tips_complete: bool,
    #[serde(default)]
    pub reopen_last_root: bool,
    #[serde(default)]
    pub minimap_visible: Option<bool>,
    #[serde(default = "default_sort_by")]
    pub sort_by: String,
    #[serde(default = "default_sort_dir")]
    pub sort_dir: String,
    #[serde(default = "default_density")]
    pub density: String,
}

/// A partial update from the Settings sheet. Omitted fields keep their value.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettingsPatch {
    #[serde(default)]
    pub default_depth: Option<u8>,
    #[serde(default)]
    pub focus_depth: Option<u8>,
    #[serde(default)]
    pub load_batch_size: Option<u8>,
    #[serde(default)]
    pub show_files: Option<bool>,
    #[serde(default)]
    pub show_hidden: Option<bool>,
    #[serde(default)]
    pub confirm_trash: Option<bool>,
    #[serde(default)]
    pub animations: Option<bool>,
    #[serde(default)]
    pub first_run_complete: Option<bool>,
    #[serde(default)]
    pub tips_complete: Option<bool>,
    #[serde(default)]
    pub reopen_last_root: Option<bool>,
    #[serde(default)]
    pub minimap_visible: Option<bool>,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub sort_dir: Option<String>,
    #[serde(default)]
    pub density: Option<String>,
}

/// One root's settings as the renderer sees them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootSettings {
    pub root_id: String,
    pub path: String,
    pub automation_enabled: bool,
}

/// A snapshot of the settings ready to be written after the settings lock is
/// released. Writing can block on the filesystem, so the store never holds its
/// mutex across this.
#[derive(Debug)]
pub struct SettingsWrite {
    file: PathBuf,
    data: SettingsData,
}

impl SettingsWrite {
    /// Write the settings file atomically (temp file + rename).
    pub fn write(self) -> io::Result<()> {
        let bytes = serde_json::to_vec_pretty(&self.data)
            .map_err(|error| io::Error::other(format!("cannot serialize settings: {error}")))?;

        if let Some(parent) = self.file.parent() {
            fs::create_dir_all(parent)?;
        }

        let temporary = self.file.with_extension("json.tmp");
        fs::write(&temporary, bytes)?;

        #[cfg(windows)]
        {
            // `rename` does not replace an existing file on Windows.
            let _ = fs::remove_file(&self.file);
        }

        fs::rename(&temporary, &self.file)
    }
}

/// The in-memory settings plus their persistence target.
pub struct SettingsStore {
    file: PathBuf,
    data: SettingsData,
    roots: BTreeSet<String>,
}

impl SettingsStore {
    /// Load settings, treating a missing or unreadable file as the defaults.
    ///
    /// A profile written before settings were versioned carries the old
    /// `showFiles: false` default rather than a user choice, so it is upgraded
    /// once to show files. The stamped version stops the migration from running
    /// again, which lets a later Show files toggle win.
    pub fn load(app_data_dir: &Path) -> Self {
        let file = app_data_dir.join(SETTINGS_FILE);
        let mut data = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<SettingsData>(&bytes).ok())
            .unwrap_or_default();
        // A hand-edited or older file may carry an out-of-range depth; the UI
        // only offers 1–20, so normalize instead of serving an impossible view.
        data.default_depth = data
            .default_depth
            .clamp(MIN_DEFAULT_DEPTH, MAX_DEFAULT_DEPTH);
        data.focus_depth = data.focus_depth.clamp(MIN_FOCUS_DEPTH, MAX_FOCUS_DEPTH);
        data.load_batch_size = data
            .load_batch_size
            .clamp(MIN_LOAD_BATCH_SIZE, MAX_LOAD_BATCH_SIZE);
        if !SORT_FIELDS.contains(&data.sort_by.as_str()) {
            data.sort_by = default_sort_by();
        }
        if !SORT_DIRS.contains(&data.sort_dir.as_str()) {
            data.sort_dir = default_sort_dir();
        }
        if !DENSITIES.contains(&data.density.as_str()) {
            data.density = default_density();
        }

        let migrated = data.settings_version < CURRENT_SETTINGS_VERSION;
        if migrated {
            data.show_files = true;
            data.settings_version = CURRENT_SETTINGS_VERSION;
        }
        let roots = roots_from(&data);
        let store = Self { file, data, roots };
        if migrated {
            // Best effort: memory is migrated either way, so a failed write only
            // means the upgrade is retried on the next launch.
            if let Ok(write) = store.write_snapshot() {
                let _ = write.write();
            }
        }
        store
    }

    /// Canonical-path keys of the roots with automation enabled.
    pub fn automation_roots(&self) -> Vec<String> {
        self.roots.iter().cloned().collect()
    }

    /// Automation is off for every root until the user enables it explicitly.
    pub fn is_automation_enabled(&self, root: &Path) -> bool {
        self.roots.contains(&canonical_key(root))
    }

    /// Set one root's automation opt-in in memory. Call [`Self::write_snapshot`]
    /// to persist it after the settings lock is released.
    pub fn set_automation(&mut self, root: &Path, enabled: bool) {
        let key = canonical_key(root);
        if enabled {
            self.roots.insert(key);
        } else {
            self.roots.remove(&key);
        }
        self.data.automation_roots = self.roots.iter().cloned().collect();
    }

    /// The app preferences as the renderer sees them.
    pub fn app_settings(&self) -> AppSettings {
        AppSettings::from(&self.data)
    }

    /// Apply a partial update in memory. Invalid values are rejected before
    /// anything changes, so a bad patch can never leave half-applied settings.
    /// Call [`Self::write_snapshot`] to persist the result after the settings
    /// lock is released.
    pub fn update(&mut self, patch: &SettingsPatch) -> Result<(), String> {
        if let Some(depth) = patch.default_depth {
            if !(MIN_DEFAULT_DEPTH..=MAX_DEFAULT_DEPTH).contains(&depth) {
                return Err(format!(
                    "default depth must be between {MIN_DEFAULT_DEPTH} and {MAX_DEFAULT_DEPTH}"
                ));
            }
        }
        if let Some(depth) = patch.focus_depth {
            if !(MIN_FOCUS_DEPTH..=MAX_FOCUS_DEPTH).contains(&depth) {
                return Err(format!(
                    "focus depth must be between {MIN_FOCUS_DEPTH} and {MAX_FOCUS_DEPTH}"
                ));
            }
        }
        if let Some(size) = patch.load_batch_size {
            if !(MIN_LOAD_BATCH_SIZE..=MAX_LOAD_BATCH_SIZE).contains(&size) {
                return Err(format!(
                    "load batch size must be between {MIN_LOAD_BATCH_SIZE} and {MAX_LOAD_BATCH_SIZE}"
                ));
            }
        }
        if let Some(sort_by) = &patch.sort_by {
            if !SORT_FIELDS.contains(&sort_by.as_str()) {
                return Err(format!("sortBy must be one of: {}", SORT_FIELDS.join(", ")));
            }
        }
        if let Some(sort_dir) = &patch.sort_dir {
            if !SORT_DIRS.contains(&sort_dir.as_str()) {
                return Err(format!("sortDir must be one of: {}", SORT_DIRS.join(", ")));
            }
        }
        if let Some(density) = &patch.density {
            if !DENSITIES.contains(&density.as_str()) {
                return Err(format!("density must be one of: {}", DENSITIES.join(", ")));
            }
        }

        let mut next = self.data.clone();
        if let Some(depth) = patch.default_depth {
            next.default_depth = depth;
        }
        if let Some(depth) = patch.focus_depth {
            next.focus_depth = depth;
        }
        if let Some(size) = patch.load_batch_size {
            next.load_batch_size = size;
        }
        if let Some(show_files) = patch.show_files {
            next.show_files = show_files;
        }
        if let Some(show_hidden) = patch.show_hidden {
            next.show_hidden = show_hidden;
        }
        if let Some(confirm_trash) = patch.confirm_trash {
            next.confirm_trash = confirm_trash;
        }
        if let Some(animations) = patch.animations {
            next.animations = animations;
        }
        if let Some(first_run_complete) = patch.first_run_complete {
            next.first_run_complete = first_run_complete;
        }
        if let Some(tips_complete) = patch.tips_complete {
            next.tips_complete = tips_complete;
        }
        if let Some(reopen_last_root) = patch.reopen_last_root {
            next.reopen_last_root = reopen_last_root;
        }
        if let Some(minimap_visible) = patch.minimap_visible {
            next.minimap_visible = Some(minimap_visible);
        }
        if let Some(sort_by) = &patch.sort_by {
            next.sort_by = sort_by.clone();
        }
        if let Some(sort_dir) = &patch.sort_dir {
            next.sort_dir = sort_dir.clone();
        }
        if let Some(density) = &patch.density {
            next.density = density.clone();
        }
        self.data = next;
        Ok(())
    }

    /// A copy of the persisted document, used to roll back a failed write.
    pub fn data(&self) -> &SettingsData {
        &self.data
    }

    /// Restore a document after a failed write so memory matches the file.
    pub fn restore(&mut self, data: SettingsData) {
        self.roots = roots_from(&data);
        self.data = data;
    }

    /// Snapshot the settings file. The returned write must be performed after
    /// the settings lock is released, so filesystem I/O never runs under the
    /// mutex.
    pub fn write_snapshot(&self) -> io::Result<SettingsWrite> {
        Ok(SettingsWrite {
            file: self.file.clone(),
            data: self.data.clone(),
        })
    }
}

fn roots_from(data: &SettingsData) -> BTreeSet<String> {
    data.automation_roots
        .iter()
        .map(|path| canonical_key(Path::new(path)))
        .collect()
}

/// Key roots by canonical path: a root id can take a `-2` suffix when two
/// paths collide, so it is not a stable settings key.
fn canonical_key(path: &Path) -> String {
    fs::canonicalize(path)
        .unwrap_or_else(|_| path.to_path_buf())
        .to_string_lossy()
        .into_owned()
}
