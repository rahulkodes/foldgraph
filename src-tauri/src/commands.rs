//! The Tauri command surface exposed to the renderer.
//!
//! The renderer never receives raw filesystem access: every capability is a
//! named command here. The scaffold exposed app identity; M1 adds the folder
//! picker, root registry, scanning, icons, and the snapshot seam.

use std::path::Path;
use std::sync::Arc;

use foldgraph::core::inspect::NodeDetails;
use foldgraph::core::journal::JournalEntry;
use foldgraph::core::permissions::{self, PermissionHint};
use foldgraph::core::plan::{ApplyResult, ImportItem, Operation, OperationPlan};
use foldgraph::core::roots::RootInfo;
use foldgraph::core::scan::{DirListing, GraphSnapshot};
use foldgraph::core::search::SearchResults;
use foldgraph::core::settings::{AppSettings, RootSettings, SettingsPatch};
use foldgraph::core::sizes::{LargestItemsResult, SizeLimits, TreeSizesResult};
use foldgraph::core::watch::{FsChanged, FsSink};
use foldgraph::core::window_state::WindowGeometry;
use foldgraph::state::AppState;
use serde::Serialize;
use tauri::{Emitter, Manager, State};

use crate::menu::{MenuHandles, MenuState};

/// Rebuild the Go → Recents submenu from the registry after a change.
fn refresh_recents_menu(app: &tauri::AppHandle) {
    let Some(handles) = app.try_state::<MenuHandles>() else {
        return;
    };
    let recents = app.state::<AppState>().recents();
    if let Err(error) = handles.set_recents(&recents) {
        eprintln!("foldgraph menu: could not refresh recents: {error}");
    }
}

/// Application identity returned to the renderer.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    pub name: &'static str,
    pub version: &'static str,
}

/// Return the app name and version for the welcome shell.
#[tauri::command]
pub fn app_info() -> AppInfo {
    AppInfo {
        name: foldgraph::core::APP_NAME,
        version: foldgraph::core::version(),
    }
}

/// Show the native folder picker and open the chosen folder.
#[tauri::command]
pub fn pick_folder(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<RootInfo>, String> {
    match rfd::FileDialog::new()
        .set_title("Open Folder")
        .pick_folder()
    {
        Some(path) => {
            let info = state.open_root(path).map(Some)?;
            refresh_recents_menu(&app);
            Ok(info)
        }
        None => Ok(None),
    }
}

/// Open a folder by path.
#[tauri::command]
pub fn open_root(
    app: tauri::AppHandle,
    path: String,
    state: State<'_, AppState>,
) -> Result<RootInfo, String> {
    if path.trim().is_empty() {
        return Err("open_root: choose a folder first".to_owned());
    }
    let info = state.open_root(Path::new(&path))?;
    refresh_recents_menu(&app);
    Ok(info)
}

/// Close an open root.
#[tauri::command]
pub fn close_root(
    app: tauri::AppHandle,
    root_id: String,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.close_root(&root_id)?;
    refresh_recents_menu(&app);
    Ok(())
}

/// Recent roots, most recently opened first.
#[tauri::command]
pub fn recents(state: State<'_, AppState>) -> Result<Vec<RootInfo>, String> {
    Ok(state.recents())
}

/// Create or reuse the synthetic sample workspace under the app data dir and
/// open it as a root. Takes no path; `reset: true` replaces an existing sample.
#[tauri::command]
pub fn create_sample_workspace(
    app: tauri::AppHandle,
    reset: Option<bool>,
    state: State<'_, AppState>,
) -> Result<RootInfo, String> {
    let info = state.create_sample_workspace(reset.unwrap_or(false))?;
    refresh_recents_menu(&app);
    Ok(info)
}

/// Remove one entry from recents without closing the open root.
#[tauri::command]
pub fn remove_recent(
    app: tauri::AppHandle,
    path: String,
    state: State<'_, AppState>,
) -> Result<Vec<RootInfo>, String> {
    let recents = state.remove_recent(&path)?;
    refresh_recents_menu(&app);
    Ok(recents)
}

/// The root launch should reopen, or `None` after the user closed it.
#[tauri::command]
pub fn current_root(state: State<'_, AppState>) -> Result<Option<RootInfo>, String> {
    Ok(state.current_root())
}

/// List one directory's children. Filesystem scan + sort run on a blocking
/// worker so neither the Tauri main thread nor an async runtime worker stalls.
#[tauri::command]
pub async fn list_children(
    app: tauri::AppHandle,
    root_id: String,
    dir: String,
) -> Result<DirListing, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.list_children(&root_id, &dir)
    })
    .await
    .map_err(|error| format!("list_children: worker failed: {error}"))?
}

/// Search the whole root by name, bounded to 500 matches and 20 levels. The
/// tree walk runs on a blocking worker (never the main thread).
#[tauri::command]
pub async fn search_tree(
    app: tauri::AppHandle,
    root_id: String,
    query: String,
    show_files: bool,
    show_hidden: bool,
) -> Result<SearchResults, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.search_tree(&root_id, &query, show_files, show_hidden)
    })
    .await
    .map_err(|error| format!("search_tree: worker failed: {error}"))?
}

/// Recursive sizes for one or more folders in the open root. Runs on a worker
/// thread and emits throttled `size-progress` events `{jobId, done, totalBytes}`.
#[tauri::command]
pub async fn tree_sizes(
    app: tauri::AppHandle,
    root_id: String,
    paths: Vec<String>,
    max_nodes: Option<usize>,
    max_depth: Option<u8>,
    include_heavy: Option<bool>,
    job_id: Option<String>,
) -> Result<TreeSizesResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let emitter = app.clone();
        let limits = SizeLimits::resolve(max_nodes, max_depth, include_heavy);
        state.tree_sizes(&root_id, paths, limits, job_id, move |progress| {
            if let Err(error) = emitter.emit("size-progress", &progress) {
                eprintln!("foldgraph size-progress: could not emit: {error}");
            }
        })
    })
    .await
    .map_err(|error| format!("tree_sizes: worker failed: {error}"))?
}

/// Ranked largest items under one folder in the open root. Shares the single
/// active size job with `tree_sizes` and emits `size-progress`.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn largest_items(
    app: tauri::AppHandle,
    root_id: String,
    path: String,
    limit: Option<usize>,
    max_nodes: Option<usize>,
    max_depth: Option<u8>,
    include_heavy: Option<bool>,
    job_id: Option<String>,
) -> Result<LargestItemsResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let emitter = app.clone();
        let limits = SizeLimits::resolve(max_nodes, max_depth, include_heavy);
        state.largest_items(&root_id, &path, limit, limits, job_id, move |progress| {
            if let Err(error) = emitter.emit("size-progress", &progress) {
                eprintln!("foldgraph size-progress: could not emit: {error}");
            }
        })
    })
    .await
    .map_err(|error| format!("largest_items: worker failed: {error}"))?
}

/// Cancel the active size job when `job_id` matches; a stale id is ignored.
#[tauri::command]
pub fn cancel_size_job(job_id: String, state: State<'_, AppState>) -> bool {
    state.cancel_size_job(&job_id)
}

/// Replace the watched directories for one root. Emits `fs-changed` after a
/// 250 ms per-directory debounce; it never lists anything itself. Watch setup
/// runs on a blocking worker.
#[tauri::command]
pub async fn watch_dirs(
    app: tauri::AppHandle,
    root_id: String,
    dirs: Vec<String>,
) -> Result<(), String> {
    let emitter = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let sink: FsSink = Arc::new(move |event: FsChanged| {
            if let Err(error) = emitter.emit("fs-changed", &event) {
                eprintln!("foldgraph fs-changed: could not emit: {error}");
            }
        });
        state.watch_dirs(&root_id, &dirs, sink).map(|_| ())
    })
    .await
    .map_err(|error| format!("watch_dirs: worker failed: {error}"))?
}

/// The macOS Files-and-Folders hint for a root, when it is in a TCC area.
#[tauri::command]
pub fn permission_hint(
    root_id: String,
    state: State<'_, AppState>,
) -> Result<Option<PermissionHint>, String> {
    state.permission_hint(&root_id)
}

/// Open System Settings → Privacy & Security → Files and Folders.
#[tauri::command]
pub async fn open_privacy_settings() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(permissions::open_settings)
        .await
        .map_err(|error| format!("open_privacy_settings: worker failed: {error}"))?
}

/// Return an icon as a PNG or SVG data URL. Icon extraction/decoding runs on
/// a blocking worker; the renderer caps concurrent requests and cancels stale
/// waiters.
#[tauri::command]
pub async fn get_icon(
    app: tauri::AppHandle,
    root_id: String,
    path: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.get_icon(&root_id, &path)
    })
    .await
    .map_err(|error| format!("get_icon: worker failed: {error}"))?
}

/// Inspector details for one node. Stat/read work runs on a blocking worker.
#[tauri::command]
pub async fn node_details(
    app: tauri::AppHandle,
    root_id: String,
    path: String,
) -> Result<NodeDetails, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.node_details(&root_id, &path)
    })
    .await
    .map_err(|error| format!("node_details: worker failed: {error}"))?
}

/// Reveal one node in the OS file manager.
#[tauri::command]
pub async fn reveal(app: tauri::AppHandle, root_id: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.reveal(&root_id, &path)
    })
    .await
    .map_err(|error| format!("reveal: worker failed: {error}"))?
}

/// Open one node with the OS default application.
#[tauri::command]
pub async fn open_path(app: tauri::AppHandle, root_id: String, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.open_path(&root_id, &path)
    })
    .await
    .map_err(|error| format!("open_path: worker failed: {error}"))?
}

/// Build a depth-capped snapshot for the agent seam. The recursive walk runs
/// on a blocking worker.
#[tauri::command]
pub async fn snapshot(
    app: tauri::AppHandle,
    root_id: String,
    depth: u8,
) -> Result<GraphSnapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.snapshot(&root_id, depth)
    })
    .await
    .map_err(|error| format!("snapshot: worker failed: {error}"))?
}

/// Validate operations and return a plan with conflicts and warnings.
#[tauri::command]
pub fn plan_ops(
    root_id: String,
    ops: Vec<Operation>,
    state: State<'_, AppState>,
) -> Result<OperationPlan, String> {
    state.plan_ops(&root_id, ops)
}

/// Plan a move/copy of an OS drop batch into a folder inside the root.
#[tauri::command]
pub fn plan_import(
    root_id: String,
    drop_id: String,
    destination_dir: String,
    mode: String,
    items: Vec<ImportItem>,
    state: State<'_, AppState>,
) -> Result<OperationPlan, String> {
    state.plan_import(&root_id, &drop_id, &destination_dir, &mode, items)
}

/// Suggest the first free Keep Both name in a folder.
#[tauri::command]
pub async fn next_available_name(
    app: tauri::AppHandle,
    root_id: String,
    dir: String,
    name: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.next_available_name(&root_id, &dir, &name)
    })
    .await
    .map_err(|error| format!("next_available_name: worker failed: {error}"))?
}

/// Reveal the platform Trash folder.
#[tauri::command]
pub async fn reveal_trash(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.reveal_trash()
    })
    .await
    .map_err(|error| format!("reveal_trash: worker failed: {error}"))?
}

/// Apply a stored plan. Emits `op-progress` after each attempted step.
#[tauri::command]
pub async fn apply_plan(
    app: tauri::AppHandle,
    root_id: String,
    plan_id: String,
    approval: String,
) -> Result<ApplyResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let emitter = app.clone();
        state.apply_plan(&root_id, &plan_id, &approval, &approval, move |progress| {
            if let Err(error) = emitter.emit("op-progress", &progress) {
                eprintln!("foldgraph op-progress: could not emit: {error}");
            }
        })
    })
    .await
    .map_err(|error| format!("apply_plan: worker failed: {error}"))?
}

/// Reverse a completed batch.
#[tauri::command]
pub async fn undo(app: tauri::AppHandle, root_id: String, token: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        state.undo(&root_id, &token)
    })
    .await
    .map_err(|error| format!("undo: worker failed: {error}"))?
}

/// Newest-first journal entries, capped at 500.
#[tauri::command]
pub fn journal_tail(limit: usize, state: State<'_, AppState>) -> Result<Vec<JournalEntry>, String> {
    Ok(state.journal_tail(limit))
}

/// Automation and other persisted settings for one open root.
#[tauri::command]
pub fn root_settings(root_id: String, state: State<'_, AppState>) -> Result<RootSettings, String> {
    state.root_settings(&root_id)
}

/// Enable or disable automation approval for one root. The setting persists by
/// canonical path and defaults to off; no plan or agent call can enable it.
#[tauri::command]
pub fn set_root_automation(
    root_id: String,
    enabled: bool,
    state: State<'_, AppState>,
) -> Result<RootSettings, String> {
    state.set_root_automation(&root_id, enabled)
}

/// Ask a running batch to stop after the current step.
#[tauri::command]
pub fn stop_plan(plan_id: String, state: State<'_, AppState>) -> Result<(), String> {
    state.stop_plan(&plan_id);
    Ok(())
}

/// App preferences (depth, filters, trash confirmation, animations, first run).
#[tauri::command]
pub fn app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.app_settings())
}

/// Apply a partial preferences update and persist it in app data.
#[tauri::command]
pub fn update_settings(
    patch: SettingsPatch,
    state: State<'_, AppState>,
) -> Result<AppSettings, String> {
    state.update_settings(patch)
}

/// Clear the recent-folder list and launch pointer without closing the root.
#[tauri::command]
pub fn reset_recents(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.reset_recents()?;
    refresh_recents_menu(&app);
    Ok(())
}

/// Saved window geometry, or `null` on a fresh profile.
#[tauri::command]
pub fn window_state(state: State<'_, AppState>) -> Result<Option<WindowGeometry>, String> {
    Ok(state.window_state())
}

/// Persist window geometry in app data.
#[tauri::command]
pub fn save_window_state(
    geometry: WindowGeometry,
    state: State<'_, AppState>,
) -> Result<(), String> {
    state.save_window_state(geometry)
}

/// Update the native menu's enabled and checked state from the renderer.
#[tauri::command]
pub fn set_menu_state(menu: State<'_, MenuHandles>, state: MenuState) -> Result<(), String> {
    menu.set_state(&state)
        .map_err(|error| format!("set_menu_state: {error}"))
}
