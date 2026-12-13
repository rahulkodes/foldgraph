//! Bounded, name-only search across the open root.
//!
//! The renderer's instant feedback searches the nodes it has already loaded.
//! This walker is the authoritative result set: it walks the whole tree from
//! the canonical root, breadth-first and name-sorted, without following
//! symlinks or descending into packages. A directory that cannot be read is
//! counted and skipped; only an unreadable root fails the command.
//!
//! Caps keep a query predictable: at most [`MAX_SEARCH_RESULTS`] matches and
//! at most [`MAX_SEARCH_DEPTH`] levels below the root. Reaching one more match
//! than the cap sets `truncated`, which the status line reports as `500+`.

use std::collections::VecDeque;
use std::ffi::OsStr;
use std::fs::{self, DirEntry};
use std::path::{Path, PathBuf};

use serde::Serialize;

use super::path_safety::RootDir;
use super::scan::{self, NodeKind, ScanError};

/// Most matches a single query returns.
pub const MAX_SEARCH_RESULTS: usize = 500;

/// Deepest level below the root the walker descends to. The root is depth 0,
/// so entries at depth 20 are visited but their folders are not opened.
pub const MAX_SEARCH_DEPTH: u8 = 20;

/// One matching node. Deliberately smaller than a listing node: the renderer
/// only needs enough to draw a row and walk back up to the root.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: NodeKind,
    pub is_symlink: bool,
    pub is_package: bool,
    pub is_hidden: bool,
}

/// A bounded result set plus the signal the status line needs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResults {
    pub matches: Vec<SearchMatch>,
    /// True when at least one more match exists beyond the result cap.
    pub truncated: bool,
    /// Directories that could not be read and were skipped.
    pub skipped: u32,
}

/// Walk the tree under `root`, matching a case-insensitive substring on names.
///
/// A blank query returns an empty result without touching the filesystem.
pub fn search_tree(
    root: &RootDir,
    query: &str,
    show_files: bool,
    show_hidden: bool,
) -> Result<SearchResults, ScanError> {
    let needle = query.trim().to_lowercase();
    let mut results = SearchResults {
        matches: Vec::new(),
        truncated: false,
        skipped: 0,
    };
    if needle.is_empty() {
        return Ok(results);
    }

    let root_path = root.canonical();
    let mut queue: VecDeque<(PathBuf, u8)> = VecDeque::new();
    queue.push_back((root_path.to_path_buf(), 0));

    'walk: while let Some((dir, depth)) = queue.pop_front() {
        let entries = match scan::read_entries(&dir) {
            Ok(entries) => entries,
            Err(error) if dir == root_path => return Err(error),
            Err(_) => {
                results.skipped = results.skipped.saturating_add(1);
                continue;
            }
        };

        for item in entries {
            let name = item.name.to_string_lossy().into_owned();
            let is_hidden = entry_is_hidden(&item.entry, &item.name);
            if is_hidden && !show_hidden {
                continue;
            }

            let file_type = match item.entry.file_type() {
                Ok(file_type) => file_type,
                Err(_) => continue,
            };
            let is_symlink = file_type.is_symlink();
            // A package marker is a directory property, like `scan` applies it;
            // a regular file that happens to end in `.pkg` is not a package.
            let is_package = !is_symlink && file_type.is_dir() && scan::is_package_name(&item.name);
            let kind = kind_of(&dir, &name, file_type.is_dir(), is_symlink);
            let entry_path = dir.join(&name);

            if (show_files || kind == NodeKind::Folder) && name.to_lowercase().contains(&needle) {
                if results.matches.len() >= MAX_SEARCH_RESULTS {
                    results.truncated = true;
                    break 'walk;
                }
                results.matches.push(SearchMatch {
                    path: display_path(&entry_path),
                    parent_id: Some(display_path(&dir)),
                    name,
                    kind,
                    is_symlink,
                    is_package,
                    is_hidden,
                });
            }

            // Never follow symlinks, never descend packages, and stop one
            // level short of the depth cap so a folder at the limit is
            // reported but not opened.
            if kind == NodeKind::Folder
                && !is_symlink
                && !is_package
                && depth < MAX_SEARCH_DEPTH.saturating_sub(1)
            {
                queue.push_back((entry_path, depth + 1));
            }
        }
    }

    Ok(results)
}

fn kind_of(dir: &Path, name: &str, is_dir: bool, is_symlink: bool) -> NodeKind {
    if is_symlink {
        // Classify the target best-effort for the icon, but never descend.
        return match fs::metadata(dir.join(name)) {
            Ok(metadata) if metadata.is_dir() => NodeKind::Folder,
            _ => NodeKind::File,
        };
    }
    if is_dir && !scan::is_package_name(OsStr::new(name)) {
        NodeKind::Folder
    } else {
        NodeKind::File
    }
}

fn entry_is_hidden(entry: &DirEntry, name: &OsStr) -> bool {
    #[cfg(windows)]
    {
        let metadata = entry.metadata().ok();
        scan::is_hidden(name, metadata.as_ref())
    }

    #[cfg(not(windows))]
    {
        let _ = entry;
        scan::is_hidden(name, None)
    }
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}
