//! Synthetic sample workspace generator for first-run onboarding.
//!
//! The sample lives at a single, fixed location under the app data directory:
//! `<app_data_dir>/FoldGraph Sample/`. There is no path argument, no symlink
//! following, and no write outside that directory. Population is deterministic
//! (84 nodes) and capped before the first byte is written. A non-empty sample
//! is never clobbered unless `reset` is explicitly true.

use std::collections::HashSet;
use std::ffi::OsStr;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::errors::describe_io;

/// Directory name created under the app data directory.
pub const SAMPLE_DIR_NAME: &str = "FoldGraph Sample";

/// Hard cap on the number of entries the sample may create.
pub const SAMPLE_NODE_CAP: usize = 90;

/// One planned entry relative to the sample root. Paths are `/`-separated and
/// always relative so they can never escape the sample directory.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SampleEntry {
    pub path: &'static str,
    pub kind: SampleKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SampleKind {
    Dir,
    File(&'static [u8]),
}

/// Sample workspace failures that can be shown to the user.
#[derive(Debug)]
pub enum SampleError {
    Symlink(PathBuf),
    NotADirectory(PathBuf),
    InvalidPlan(&'static str),
    CapExceeded { planned: usize, cap: usize },
    Io { path: PathBuf, source: io::Error },
}

impl fmt::Display for SampleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Symlink(path) => write!(
                formatter,
                "the sample workspace path is a symbolic link: {}",
                path.display()
            ),
            Self::NotADirectory(path) => write!(
                formatter,
                "the sample workspace path is not a folder: {}",
                path.display()
            ),
            Self::InvalidPlan(path) => {
                write!(formatter, "invalid sample entry: {path}")
            }
            Self::CapExceeded { planned, cap } => write!(
                formatter,
                "sample workspace would create {planned} entries, above the {cap}-node cap"
            ),
            Self::Io { path, source } => {
                formatter.write_str(&describe_io("cannot create sample workspace", path, source))
            }
        }
    }
}

impl std::error::Error for SampleError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            _ => None,
        }
    }
}

fn io_error(path: &Path, source: io::Error) -> SampleError {
    SampleError::Io {
        path: path.to_path_buf(),
        source,
    }
}

/// The only directory the sample command ever writes to.
pub fn sample_directory(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(SAMPLE_DIR_NAME)
}

fn dir(entries: &mut Vec<SampleEntry>, path: &'static str) {
    entries.push(SampleEntry {
        path,
        kind: SampleKind::Dir,
    });
}

fn file(entries: &mut Vec<SampleEntry>, path: &'static str, content: &'static [u8]) {
    entries.push(SampleEntry {
        path,
        kind: SampleKind::File(content),
    });
}

/// The deterministic sample plan. Parents are listed before their children.
pub fn sample_entries() -> Vec<SampleEntry> {
    let mut entries = Vec::new();

    // Projects: nested folders with markdown, JSON, code, and image files.
    dir(&mut entries, "Projects");
    file(
        &mut entries,
        "Projects/README.md",
        b"# Projects\n\nA small sample workspace created by FoldGraph.\n\n- Website: a static landing page\n- Analysis: notes and metrics from a quarterly review\n- Archive: older notes kept for reference\n",
    );
    dir(&mut entries, "Projects/Website");
    file(
        &mut entries,
        "Projects/Website/index.html",
        b"<!doctype html>\n<html lang=\"en\">\n  <head><title>Sample Site</title></head>\n  <body><h1>Hello from the sample workspace</h1></body>\n</html>\n",
    );
    file(
        &mut entries,
        "Projects/Website/styles.css",
        b"body {\n  font-family: -apple-system, sans-serif;\n  margin: 2rem;\n}\n",
    );
    file(
        &mut entries,
        "Projects/Website/app.js",
        b"console.log(\"FoldGraph sample website\");\n",
    );
    dir(&mut entries, "Projects/Website/assets");
    file(
        &mut entries,
        "Projects/Website/assets/logo.svg",
        b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"8\"/></svg>\n",
    );
    file(
        &mut entries,
        "Projects/Website/assets/hero.png",
        b"FoldGraph sample image placeholder\n",
    );
    dir(&mut entries, "Projects/Analysis");
    file(
        &mut entries,
        "Projects/Analysis/report.md",
        b"# Quarterly analysis\n\nRevenue grew steadily across the sample period.\n",
    );
    file(
        &mut entries,
        "Projects/Analysis/metrics.json",
        b"{\n  \"sessions\": 1240,\n  \"conversion\": 0.18,\n  \"churn\": 0.04\n}\n",
    );
    file(
        &mut entries,
        "Projects/Analysis/analyze.py",
        b"def summarize(rows):\n    return sum(rows) / max(len(rows), 1)\n",
    );
    dir(&mut entries, "Projects/Archive");
    file(
        &mut entries,
        "Projects/Archive/notes.md",
        b"# Archive notes\n\nOlder plans and decisions from last year.\n",
    );

    // Documents: reading and invoice folders.
    dir(&mut entries, "Documents");
    file(
        &mut entries,
        "Documents/Meeting Notes.md",
        b"# Meeting notes\n\n- Review the sample workspace\n- Try dragging a row to move it\n- Undo with Cmd/Ctrl+Z\n",
    );
    file(
        &mut entries,
        "Documents/Plan.md",
        b"# Plan\n\n1. Explore the map\n2. Search for a file\n3. Rearrange with undo\n",
    );
    dir(&mut entries, "Documents/Reading");
    file(
        &mut entries,
        "Documents/Reading/Paper.md",
        b"# A short paper on file organization\n\nFolders are easier to understand when their shape is visible.\n",
    );
    file(
        &mut entries,
        "Documents/Reading/Quotes.txt",
        b"\"The map is not the territory, but it helps you find your way.\"\n",
    );
    dir(&mut entries, "Documents/Invoices");
    file(
        &mut entries,
        "Documents/Invoices/2026-01.pdf",
        b"%PDF-1.4\n% FoldGraph sample invoice placeholder\n",
    );
    file(
        &mut entries,
        "Documents/Invoices/budget.csv",
        b"category,amount\nsoftware,42\nhardware,180\ntravel,95\n",
    );

    // Media: images and a video placeholder.
    dir(&mut entries, "Media");
    dir(&mut entries, "Media/Photos");
    file(
        &mut entries,
        "Media/Photos/sunset.jpg",
        b"FoldGraph sample photo placeholder\n",
    );
    file(
        &mut entries,
        "Media/Photos/beach.png",
        b"FoldGraph sample image placeholder\n",
    );
    file(
        &mut entries,
        "Media/Photos/portrait.heic",
        b"FoldGraph sample photo placeholder\n",
    );
    dir(&mut entries, "Media/Video");
    file(
        &mut entries,
        "Media/Video/clip.mp4",
        b"FoldGraph sample video placeholder\n",
    );
    dir(&mut entries, "Media/covers");
    file(
        &mut entries,
        "Media/covers/album.jpg",
        b"FoldGraph sample cover placeholder\n",
    );

    // Downloads: exactly 14 children so the card shows 5 rows + "+9 more".
    dir(&mut entries, "Downloads");
    let downloads: [(&'static str, &'static [u8]); 14] = [
        ("Downloads/report.pdf", b"%PDF-1.4\n% sample report\n"),
        (
            "Downloads/screenshot.png",
            b"FoldGraph sample image placeholder\n",
        ),
        (
            "Downloads/archive.zip",
            b"FoldGraph sample archive placeholder\n",
        ),
        (
            "Downloads/installer.dmg",
            b"FoldGraph sample disk image placeholder\n",
        ),
        ("Downloads/invoice.pdf", b"%PDF-1.4\n% sample invoice\n"),
        ("Downloads/notes.txt", b"Sample download notes.\n"),
        ("Downloads/dataset.csv", b"id,value\n1,10\n2,20\n"),
        (
            "Downloads/logo.svg",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 16 16\"></svg>\n",
        ),
        (
            "Downloads/deck.key",
            b"FoldGraph sample presentation placeholder\n",
        ),
        (
            "Downloads/budget.xlsx",
            b"FoldGraph sample spreadsheet placeholder\n",
        ),
        (
            "Downloads/photo.jpg",
            b"FoldGraph sample photo placeholder\n",
        ),
        (
            "Downloads/song.mp3",
            b"FoldGraph sample audio placeholder\n",
        ),
        (
            "Downloads/backup.tar.gz",
            b"FoldGraph sample backup placeholder\n",
        ),
        (
            "Downloads/README.txt",
            b"Downloads collected from a sample browser.\n",
        ),
    ];
    for (path, content) in downloads {
        file(&mut entries, path, content);
    }

    // node_modules: a heavy folder with 22 direct children (>= 20).
    dir(&mut entries, "node_modules");
    dir(&mut entries, "node_modules/left-pad");
    file(
        &mut entries,
        "node_modules/left-pad/package.json",
        b"{\"name\":\"left-pad\",\"version\":\"1.3.0\"}\n",
    );
    file(
        &mut entries,
        "node_modules/left-pad/index.js",
        b"module.exports = function leftPad(value) { return String(value).padStart(2, \"0\"); };\n",
    );
    dir(&mut entries, "node_modules/tiny-invariant");
    file(
        &mut entries,
        "node_modules/tiny-invariant/package.json",
        b"{\"name\":\"tiny-invariant\",\"version\":\"1.3.3\"}\n",
    );
    file(
        &mut entries,
        "node_modules/tiny-invariant/index.js",
        b"module.exports = function invariant(condition, message) { if (!condition) throw new Error(message); };\n",
    );
    for (path, content) in [
        (
            "node_modules/module-01.js",
            b"export const mod01 = true;\n" as &[u8],
        ),
        ("node_modules/module-02.js", b"export const mod02 = true;\n"),
        ("node_modules/module-03.js", b"export const mod03 = true;\n"),
        ("node_modules/module-04.js", b"export const mod04 = true;\n"),
        ("node_modules/module-05.js", b"export const mod05 = true;\n"),
        ("node_modules/module-06.js", b"export const mod06 = true;\n"),
        ("node_modules/module-07.js", b"export const mod07 = true;\n"),
        ("node_modules/module-08.js", b"export const mod08 = true;\n"),
        ("node_modules/module-09.js", b"export const mod09 = true;\n"),
        ("node_modules/module-10.js", b"export const mod10 = true;\n"),
        ("node_modules/module-11.js", b"export const mod11 = true;\n"),
        ("node_modules/module-12.js", b"export const mod12 = true;\n"),
        ("node_modules/module-13.js", b"export const mod13 = true;\n"),
        ("node_modules/module-14.js", b"export const mod14 = true;\n"),
        ("node_modules/module-15.js", b"export const mod15 = true;\n"),
        ("node_modules/module-16.js", b"export const mod16 = true;\n"),
        ("node_modules/module-17.js", b"export const mod17 = true;\n"),
        ("node_modules/module-18.js", b"export const mod18 = true;\n"),
        ("node_modules/module-19.js", b"export const mod19 = true;\n"),
        ("node_modules/module-20.js", b"export const mod20 = true;\n"),
    ] {
        file(&mut entries, path, content);
    }

    // An empty folder for the calm empty-state note and New Folder action.
    dir(&mut entries, "Empty");

    // A deep chain: six folders below the root, ending in a file.
    dir(&mut entries, "Deep");
    dir(&mut entries, "Deep/Level 2");
    dir(&mut entries, "Deep/Level 2/Level 3");
    dir(&mut entries, "Deep/Level 2/Level 3/Level 4");
    dir(&mut entries, "Deep/Level 2/Level 3/Level 4/Level 5");
    dir(&mut entries, "Deep/Level 2/Level 3/Level 4/Level 5/Level 6");
    file(
        &mut entries,
        "Deep/Level 2/Level 3/Level 4/Level 5/Level 6/treasure.md",
        b"# You found the bottom of the deep chain\n\nFoldGraph loaded each level lazily as you looked.\n",
    );

    file(
        &mut entries,
        "README.md",
        b"# FoldGraph Sample Workspace\n\nA safe, synthetic folder for learning FoldGraph.\n\n- Click a folder row to open it\n- Drag a row to move it; hold Option/Alt to copy\n- Undo with Cmd/Ctrl+Z and search with Cmd/Ctrl+F\n",
    );

    entries
}

fn validate_plan(entries: &[SampleEntry]) -> Result<(), SampleError> {
    let mut seen = HashSet::new();
    for entry in entries {
        let safe = !entry.path.is_empty()
            && !entry.path.starts_with('/')
            && !entry.path.contains('\\')
            && entry
                .path
                .split('/')
                .all(|part| !part.is_empty() && part != "." && part != "..");
        if !safe || !seen.insert(entry.path) {
            return Err(SampleError::InvalidPlan(entry.path));
        }
    }
    Ok(())
}

fn populate(root: &Path, entries: &[SampleEntry]) -> Result<(), SampleError> {
    for entry in entries {
        let relative = Path::new(entry.path);
        for component in relative.components() {
            if !matches!(component, std::path::Component::Normal(_)) {
                return Err(SampleError::InvalidPlan(entry.path));
            }
        }
        let target = root.join(relative);
        match entry.kind {
            SampleKind::Dir => {
                fs::create_dir_all(&target).map_err(|source| io_error(&target, source))?;
            }
            SampleKind::File(content) => {
                if let Some(parent) = target.parent() {
                    fs::create_dir_all(parent).map_err(|source| io_error(parent, source))?;
                }
                fs::write(&target, content).map_err(|source| io_error(&target, source))?;
            }
        }
    }
    Ok(())
}

fn is_empty_dir(path: &Path) -> Result<bool, SampleError> {
    let mut entries = fs::read_dir(path).map_err(|source| io_error(path, source))?;
    match entries.next() {
        None => Ok(true),
        Some(Ok(_)) => Ok(false),
        Some(Err(source)) => Err(io_error(path, source)),
    }
}

/// Create (or reuse) the synthetic sample workspace under `app_data_dir`.
///
/// With `reset == false` a missing or empty target is populated and a
/// non-empty target is returned untouched (never clobbered). With
/// `reset == true` an existing real sample directory is removed and recreated.
/// A symlink or non-directory at the target path is always refused.
pub fn create_sample_workspace(app_data_dir: &Path, reset: bool) -> Result<PathBuf, SampleError> {
    let entries = sample_entries();
    if entries.len() > SAMPLE_NODE_CAP {
        return Err(SampleError::CapExceeded {
            planned: entries.len(),
            cap: SAMPLE_NODE_CAP,
        });
    }
    validate_plan(&entries)?;

    let target = sample_directory(app_data_dir);
    debug_assert!(target.starts_with(app_data_dir));
    debug_assert_eq!(target.file_name(), Some(OsStr::new(SAMPLE_DIR_NAME)));

    match fs::symlink_metadata(&target) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(SampleError::Symlink(target)),
        Ok(metadata) if !metadata.is_dir() => Err(SampleError::NotADirectory(target)),
        Ok(_) if reset => {
            // The target is the verified, non-symlink sample directory built
            // from the app data dir; remove only that directory.
            fs::remove_dir_all(&target).map_err(|source| io_error(&target, source))?;
            fs::create_dir_all(&target).map_err(|source| io_error(&target, source))?;
            populate(&target, &entries)?;
            Ok(target)
        }
        Ok(_) => {
            if is_empty_dir(&target)? {
                populate(&target, &entries)?;
            }
            Ok(target)
        }
        Err(source) if source.kind() == io::ErrorKind::NotFound => {
            fs::create_dir_all(&target).map_err(|source| io_error(&target, source))?;
            populate(&target, &entries)?;
            Ok(target)
        }
        Err(source) => Err(io_error(&target, source)),
    }
}
