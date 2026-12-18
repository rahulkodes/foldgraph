//! On-demand recursive folder sizes and largest-item ranking.
//!
//! Both walkers are iterative (explicit stacks, no recursion), resolve every
//! requested path through [`RootDir::resolve_leaf`], never follow symlinks,
//! skip heavy folders unless explicitly included, and cap the work at
//! [`MAX_NODES`] entries and [`MAX_DEPTH`] levels below the requested folder.
//! Per-entry `EACCES`/`ENOENT` failures increment the error count and set
//! `partial` instead of failing the command; an unreadable requested folder
//! returns zero totals plus `partial` and its error count.
//!
//! Cancellation is cooperative through an [`AtomicBool`] flag owned by
//! [`SizeJobs`]. It is checked before directories and entries so a superseded
//! or cancelled walk stops promptly even at the node cap.

use std::cmp::Ordering;
use std::collections::{BinaryHeap, VecDeque};
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::path_safety::{PathSafetyError, RootDir};
use super::scan::{self, NodeKind};

/// Default and hard cap on entries visited for one requested path.
pub const DEFAULT_MAX_NODES: usize = 250_000;
pub const MAX_NODES: usize = 250_000;

/// Default and hard cap on levels descended below one requested folder.
pub const DEFAULT_MAX_DEPTH: u8 = 64;
pub const MAX_DEPTH: u8 = 64;

/// Default and hard cap for the largest-items panel.
pub const DEFAULT_LARGEST_LIMIT: usize = 100;
pub const MAX_LARGEST_LIMIT: usize = 200;

/// Minimum interval between progress callbacks.
pub const PROGRESS_INTERVAL_MS: u64 = 100;

const CANCEL_CHECK_EVERY: usize = 512;

/// Resolved walk limits for one command call.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SizeLimits {
    pub max_nodes: usize,
    pub max_depth: u8,
    pub include_heavy: bool,
}

impl SizeLimits {
    /// Resolve optional command arguments with defaults and hard clamps.
    pub fn resolve(
        max_nodes: Option<usize>,
        max_depth: Option<u8>,
        include_heavy: Option<bool>,
    ) -> Self {
        Self {
            max_nodes: max_nodes.unwrap_or(DEFAULT_MAX_NODES).clamp(1, MAX_NODES),
            max_depth: max_depth.unwrap_or(DEFAULT_MAX_DEPTH).min(MAX_DEPTH),
            include_heavy: include_heavy.unwrap_or(false),
        }
    }
}

/// One requested folder's recursive size result.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeInfo {
    pub path: String,
    pub bytes: u64,
    pub files: u64,
    pub folders: u64,
    pub errors: u64,
    pub partial: bool,
    pub capped: bool,
    pub skipped_heavy: bool,
}

/// Batch result for `tree_sizes`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeSizesResult {
    pub job_id: String,
    pub sizes: Vec<SizeInfo>,
}

/// One ranked item in `largest_items`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargestEntry {
    pub path: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: NodeKind,
    pub bytes: u64,
}

/// Result for `largest_items`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LargestItemsResult {
    pub job_id: String,
    pub path: String,
    pub total_bytes: u64,
    pub files: u64,
    pub folders: u64,
    pub errors: u64,
    pub partial: bool,
    pub capped: bool,
    pub skipped_heavy: bool,
    pub entries: Vec<LargestEntry>,
}

/// Progress payload emitted as `size-progress`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SizeProgress {
    pub job_id: String,
    pub done: u64,
    pub total_bytes: u64,
}

/// Failure that aborts a size job before it returns a result.
#[derive(Debug)]
pub enum SizeError {
    Path(PathSafetyError),
    Cancelled,
}

impl fmt::Display for SizeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Path(error) => write!(formatter, "{error}"),
            Self::Cancelled => formatter.write_str("cancelled"),
        }
    }
}

impl std::error::Error for SizeError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Path(error) => Some(error),
            Self::Cancelled => None,
        }
    }
}

impl From<PathSafetyError> for SizeError {
    fn from(error: PathSafetyError) -> Self {
        Self::Path(error)
    }
}

/// One active size job. Starting a new job cancels and supersedes the
/// previous one; cancellation only applies to the matching job id.
#[derive(Default)]
pub struct SizeJobs {
    active: Option<ActiveJob>,
}

struct ActiveJob {
    id: String,
    cancel: Arc<AtomicBool>,
}

impl SizeJobs {
    /// Install a new active job and return its cancellation flag.
    pub fn start(&mut self, job_id: impl Into<String>) -> Arc<AtomicBool> {
        if let Some(previous) = self.active.take() {
            previous.cancel.store(true, AtomicOrdering::SeqCst);
        }
        let cancel = Arc::new(AtomicBool::new(false));
        self.active = Some(ActiveJob {
            id: job_id.into(),
            cancel: cancel.clone(),
        });
        cancel
    }

    /// Flag the active job only when `job_id` matches it.
    pub fn cancel(&mut self, job_id: &str) -> bool {
        match &self.active {
            Some(active) if active.id == job_id => {
                active.cancel.store(true, AtomicOrdering::SeqCst);
                true
            }
            _ => false,
        }
    }

    /// Cancel whichever job is active (used by `close_root`).
    pub fn cancel_all(&mut self) {
        if let Some(active) = self.active.take() {
            active.cancel.store(true, AtomicOrdering::SeqCst);
        }
    }

    /// The active job id, for diagnostics and tests.
    pub fn active_id(&self) -> Option<&str> {
        self.active.as_ref().map(|active| active.id.as_str())
    }
}

struct ProgressReporter<'a> {
    job_id: &'a str,
    callback: &'a mut dyn FnMut(SizeProgress),
    last: Option<Instant>,
    interval: Duration,
}

impl<'a> ProgressReporter<'a> {
    fn new(job_id: &'a str, callback: &'a mut dyn FnMut(SizeProgress)) -> Self {
        Self {
            job_id,
            callback,
            last: None,
            interval: Duration::from_millis(PROGRESS_INTERVAL_MS),
        }
    }

    fn tick(&mut self, done: u64, total_bytes: u64, force: bool) {
        let now = Instant::now();
        let due = force
            || self
                .last
                .map(|last| now.duration_since(last) >= self.interval)
                .unwrap_or(true);
        if due {
            self.last = Some(now);
            (self.callback)(SizeProgress {
                job_id: self.job_id.to_owned(),
                done,
                total_bytes,
            });
        }
    }
}

fn display_path(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn cancelled(cancel: &AtomicBool) -> bool {
    cancel.load(AtomicOrdering::SeqCst)
}

fn entry_heavy(name: &std::ffi::OsStr) -> bool {
    scan::is_heavy_dir(name)
}

/// Recursive sizes for each requested path inside `root`.
pub fn tree_sizes(
    root: &RootDir,
    paths: &[String],
    limits: SizeLimits,
    job_id: &str,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(SizeProgress),
) -> Result<Vec<SizeInfo>, SizeError> {
    let mut reporter = ProgressReporter::new(job_id, progress);
    let mut done: u64 = 0;
    let mut bytes_so_far: u64 = 0;
    let mut results = Vec::with_capacity(paths.len());

    for raw in paths {
        if cancelled(cancel) {
            return Err(SizeError::Cancelled);
        }
        let leaf = root.resolve_leaf(Path::new(raw))?;
        let path_text = display_path(&leaf);
        let mut info = SizeInfo {
            path: path_text,
            bytes: 0,
            files: 0,
            folders: 0,
            errors: 0,
            partial: false,
            capped: false,
            skipped_heavy: false,
        };

        let metadata = fs::symlink_metadata(&leaf).map_err(|source| {
            SizeError::Path(PathSafetyError::Io {
                path: leaf.clone(),
                source,
            })
        })?;

        if metadata.file_type().is_symlink() {
            results.push(info);
            continue;
        }

        if metadata.is_file() {
            let len = metadata.len();
            info.bytes = len;
            info.files = 1;
            done = done.saturating_add(1);
            bytes_so_far = bytes_so_far.saturating_add(len);
            reporter.tick(done, bytes_so_far, false);
            results.push(info);
            continue;
        }

        if !metadata.is_dir() {
            results.push(info);
            continue;
        }

        if !limits.include_heavy && leaf.file_name().map(entry_heavy).unwrap_or(false) {
            info.skipped_heavy = true;
            results.push(info);
            continue;
        }

        // Iterative depth-first walk. Each frame is (directory, depth below
        // the requested folder). Children are pushed in reverse name order so
        // the deterministic sorted listing is visited forward.
        let mut stack: Vec<(PathBuf, u8)> = vec![(leaf.clone(), 0)];
        let mut visited: usize = 0;

        'walk: while let Some((dir, depth)) = stack.pop() {
            if cancelled(cancel) {
                return Err(SizeError::Cancelled);
            }
            let entries = match scan::read_entries(&dir) {
                Ok(entries) => entries,
                Err(_) => {
                    info.errors = info.errors.saturating_add(1);
                    info.partial = true;
                    continue;
                }
            };

            let mut pending_dirs: Vec<(PathBuf, u8)> = Vec::new();
            for item in entries {
                if cancelled(cancel) {
                    return Err(SizeError::Cancelled);
                }
                if visited >= limits.max_nodes {
                    info.capped = true;
                    break 'walk;
                }

                let file_type = match item.entry.file_type() {
                    Ok(file_type) => file_type,
                    Err(_) => {
                        info.errors = info.errors.saturating_add(1);
                        info.partial = true;
                        continue;
                    }
                };
                if file_type.is_symlink() {
                    continue;
                }
                let child_path = dir.join(&item.name);

                if file_type.is_dir() {
                    if !limits.include_heavy && entry_heavy(&item.name) {
                        info.skipped_heavy = true;
                        continue;
                    }
                    info.folders = info.folders.saturating_add(1);
                    visited += 1;
                    done = done.saturating_add(1);
                    if depth >= limits.max_depth {
                        info.capped = true;
                    } else {
                        pending_dirs.push((child_path, depth + 1));
                    }
                } else {
                    info.files = info.files.saturating_add(1);
                    visited += 1;
                    done = done.saturating_add(1);
                    match item.entry.metadata() {
                        Ok(metadata) => {
                            let len = metadata.len();
                            info.bytes = info.bytes.saturating_add(len);
                            bytes_so_far = bytes_so_far.saturating_add(len);
                        }
                        Err(_) => {
                            info.errors = info.errors.saturating_add(1);
                            info.partial = true;
                        }
                    }
                }

                if visited.is_multiple_of(CANCEL_CHECK_EVERY) && cancelled(cancel) {
                    return Err(SizeError::Cancelled);
                }
                reporter.tick(done, bytes_so_far, false);
            }

            for pending in pending_dirs.into_iter().rev() {
                stack.push(pending);
            }
        }

        reporter.tick(done, bytes_so_far, true);
        results.push(info);
    }

    Ok(results)
}

#[derive(Debug, Clone, Eq, PartialEq)]
struct Candidate {
    path: String,
    parent_id: Option<String>,
    name: String,
    kind: NodeKind,
    bytes: u64,
}

impl Ord for Candidate {
    /// `Greater` means "better": more bytes, then smaller path.
    fn cmp(&self, other: &Self) -> Ordering {
        self.bytes
            .cmp(&other.bytes)
            .then_with(|| other.path.cmp(&self.path))
    }
}

impl PartialOrd for Candidate {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

struct LargestFrame {
    path: PathBuf,
    parent_id: Option<String>,
    name: String,
    depth: u8,
    is_root: bool,
    bytes: u64,
    entries: VecDeque<scan::EntryItem>,
}

/// One bounded post-order walk that returns the top `limit` descendants by
/// recursive bytes (folders include their subtree; files use their own size).
pub fn largest_items(
    root: &RootDir,
    path: &str,
    limit: Option<usize>,
    limits: SizeLimits,
    job_id: &str,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(SizeProgress),
) -> Result<LargestItemsResult, SizeError> {
    let limit = limit
        .unwrap_or(DEFAULT_LARGEST_LIMIT)
        .clamp(1, MAX_LARGEST_LIMIT);
    let leaf = root.resolve_leaf(Path::new(path))?;
    let path_text = display_path(&leaf);
    let root_name = leaf
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| path_text.clone());

    let metadata = fs::symlink_metadata(&leaf).map_err(|source| {
        SizeError::Path(PathSafetyError::Io {
            path: leaf.clone(),
            source,
        })
    })?;

    let mut result = LargestItemsResult {
        job_id: job_id.to_owned(),
        path: path_text,
        total_bytes: 0,
        files: 0,
        folders: 0,
        errors: 0,
        partial: false,
        capped: false,
        skipped_heavy: false,
        entries: Vec::new(),
    };

    if metadata.file_type().is_symlink() {
        return Ok(result);
    }
    if !metadata.is_dir() {
        return Err(SizeError::Path(PathSafetyError::NotADirectory(leaf)));
    }

    if !limits.include_heavy && leaf.file_name().map(entry_heavy).unwrap_or(false) {
        result.skipped_heavy = true;
        return Ok(result);
    }

    let root_entries = match scan::read_entries(&leaf) {
        Ok(entries) => entries,
        Err(_) => {
            result.errors = 1;
            result.partial = true;
            return Ok(result);
        }
    };

    let mut stack: Vec<LargestFrame> = vec![LargestFrame {
        path: leaf,
        parent_id: None,
        name: root_name,
        depth: 0,
        is_root: true,
        bytes: 0,
        entries: root_entries.into(),
    }];
    let mut heap: BinaryHeap<std::cmp::Reverse<Candidate>> = BinaryHeap::new();
    let mut visited: usize = 0;
    let mut running_bytes: u64 = 0;
    let mut reporter = ProgressReporter::new(job_id, progress);

    loop {
        if cancelled(cancel) {
            return Err(SizeError::Cancelled);
        }
        let (dir_path, depth) = {
            let Some(top) = stack.last() else {
                break;
            };
            (top.path.clone(), top.depth)
        };

        let next_entry = stack.last_mut().and_then(|top| top.entries.pop_front());
        let Some(item) = next_entry else {
            // Directory complete: roll its bytes into its parent and record
            // the candidate unless this is the requested root.
            let Some(frame) = stack.pop() else {
                break;
            };
            if frame.is_root {
                result.total_bytes = frame.bytes;
                break;
            }
            if let Some(parent) = stack.last_mut() {
                parent.bytes = parent.bytes.saturating_add(frame.bytes);
            }
            let candidate = Candidate {
                path: display_path(&frame.path),
                parent_id: frame.parent_id,
                name: frame.name,
                kind: NodeKind::Folder,
                bytes: frame.bytes,
            };
            heap.push(std::cmp::Reverse(candidate));
            if heap.len() > limit {
                heap.pop();
            }
            continue;
        };

        let file_type = match item.entry.file_type() {
            Ok(file_type) => file_type,
            Err(_) => {
                result.errors = result.errors.saturating_add(1);
                result.partial = true;
                continue;
            }
        };
        if file_type.is_symlink() {
            continue;
        }
        if file_type.is_dir() && !limits.include_heavy && entry_heavy(&item.name) {
            result.skipped_heavy = true;
            continue;
        }

        if visited >= limits.max_nodes {
            result.capped = true;
            for frame in stack.iter_mut() {
                frame.entries.clear();
            }
            continue;
        }
        visited += 1;

        let name = item.name.to_string_lossy().into_owned();
        let child_path = dir_path.join(&item.name);
        let parent_id = Some(display_path(&dir_path));

        if file_type.is_dir() {
            result.folders = result.folders.saturating_add(1);
            let child_depth = depth.saturating_add(1);
            if depth >= limits.max_depth {
                result.capped = true;
                stack.push(LargestFrame {
                    path: child_path,
                    parent_id,
                    name,
                    depth: child_depth,
                    is_root: false,
                    bytes: 0,
                    entries: VecDeque::new(),
                });
            } else {
                match scan::read_entries(&child_path) {
                    Ok(entries) => {
                        stack.push(LargestFrame {
                            path: child_path,
                            parent_id,
                            name,
                            depth: child_depth,
                            is_root: false,
                            bytes: 0,
                            entries: entries.into(),
                        });
                    }
                    Err(_) => {
                        result.errors = result.errors.saturating_add(1);
                        result.partial = true;
                        stack.push(LargestFrame {
                            path: child_path,
                            parent_id,
                            name,
                            depth: child_depth,
                            is_root: false,
                            bytes: 0,
                            entries: VecDeque::new(),
                        });
                    }
                }
            }
        } else {
            result.files = result.files.saturating_add(1);
            let len = match item.entry.metadata() {
                Ok(metadata) => metadata.len(),
                Err(_) => {
                    result.errors = result.errors.saturating_add(1);
                    result.partial = true;
                    0
                }
            };
            if let Some(parent) = stack.last_mut() {
                parent.bytes = parent.bytes.saturating_add(len);
            }
            running_bytes = running_bytes.saturating_add(len);
            let candidate = Candidate {
                path: display_path(&child_path),
                parent_id,
                name,
                kind: NodeKind::File,
                bytes: len,
            };
            heap.push(std::cmp::Reverse(candidate));
            if heap.len() > limit {
                heap.pop();
            }
        }

        if visited.is_multiple_of(CANCEL_CHECK_EVERY) && cancelled(cancel) {
            return Err(SizeError::Cancelled);
        }
        reporter.tick(visited as u64, running_bytes, false);
    }

    reporter.tick(visited as u64, running_bytes, true);

    let mut entries: Vec<Candidate> = heap
        .into_iter()
        .map(|std::cmp::Reverse(candidate)| candidate)
        .collect();
    entries.sort_by(|left, right| {
        right
            .bytes
            .cmp(&left.bytes)
            .then_with(|| left.path.cmp(&right.path))
    });
    result.entries = entries
        .into_iter()
        .map(|candidate| LargestEntry {
            path: candidate.path,
            parent_id: candidate.parent_id,
            name: candidate.name,
            kind: candidate.kind,
            bytes: candidate.bytes,
        })
        .collect();
    Ok(result)
}
