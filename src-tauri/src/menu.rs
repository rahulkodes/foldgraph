//! Native application menu.
//!
//! Tauri's menu API builds the real platform menu bar. Every app item carries a
//! stable id, and `main.rs` forwards a single `menu-action` event to the
//! renderer so the DOM keyboard shortcuts and native accelerators share one
//! dispatcher. Check items and enabled state are updated by `set_menu_state`;
//! the Go → Recents items are rebuilt whenever the recents list changes.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};

use foldgraph::core::roots::RootInfo;
use serde::{Deserialize, Serialize};
use tauri::menu::{
    AboutMetadata, CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
};
use tauri::{AppHandle, Manager, Wry};

pub const FILE_OPEN: &str = "file.open";
pub const FILE_NEW_FOLDER: &str = "file.newFolder";
pub const FILE_CLOSE: &str = "file.close";
pub const APP_SETTINGS: &str = "app.settings";
pub const EDIT_UNDO: &str = "edit.undo";
pub const EDIT_REDO: &str = "edit.redo";
pub const EDIT_RENAME: &str = "edit.rename";
pub const EDIT_TRASH: &str = "edit.trash";
pub const VIEW_ZOOM_IN: &str = "view.zoomIn";
pub const VIEW_ZOOM_OUT: &str = "view.zoomOut";
pub const VIEW_FIT: &str = "view.fit";
pub const VIEW_SHOW_FILES: &str = "view.showFiles";
pub const VIEW_SHOW_HIDDEN: &str = "view.showHidden";
pub const VIEW_INSPECTOR: &str = "view.inspector";
pub const GO_UP: &str = "go.up";
pub const GO_ROOT: &str = "go.root";
pub const GO_RECENTS: &str = "go.recents";

const RECENT_PREFIX: &str = "go.recent.";
const NO_RECENTS_ID: &str = "go.recent.none";

/// Every static menu id, used by the uniqueness test and documentation.
#[cfg(test)]
pub const MENU_IDS: &[&str] = &[
    FILE_OPEN,
    FILE_NEW_FOLDER,
    FILE_CLOSE,
    APP_SETTINGS,
    EDIT_UNDO,
    EDIT_REDO,
    EDIT_RENAME,
    EDIT_TRASH,
    VIEW_ZOOM_IN,
    VIEW_ZOOM_OUT,
    VIEW_FIT,
    VIEW_SHOW_FILES,
    VIEW_SHOW_HIDDEN,
    VIEW_INSPECTOR,
    GO_UP,
    GO_ROOT,
    GO_RECENTS,
];

/// Enabled and checked state pushed by the renderer after every selection,
/// history, filter, inspector, or root change.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MenuState {
    pub has_root: bool,
    pub can_rename: bool,
    pub can_trash: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub show_files: bool,
    pub show_hidden: bool,
    pub inspector_open: bool,
    pub can_go_up: bool,
    pub can_go_root: bool,
}

/// The menu plus the handles needed to keep its dynamic state in sync.
pub struct MenuHandles {
    menu: Menu<Wry>,
    go_menu: Submenu<Wry>,
    /// Every nested item by id. [`Menu::get`] only searches direct children,
    /// so submenu items must be indexed here to receive enable/check updates.
    items: HashMap<String, MenuItemKind<Wry>>,
    recent_items: Mutex<Vec<MenuItem<Wry>>>,
}

impl MenuHandles {
    /// Build the full menu bar. `recents` seeds the Go → Recents submenu.
    pub fn build(app: &AppHandle, recents: &[RootInfo]) -> tauri::Result<Self> {
        let menu = Menu::new(app)?;

        let settings =
            MenuItem::with_id(app, APP_SETTINGS, "Settings…", true, Some("CmdOrCtrl+,"))?;
        let quit = PredefinedMenuItem::quit(app, Some("Quit FoldGraph"))?;

        #[cfg(target_os = "macos")]
        let app_menu = {
            let about = PredefinedMenuItem::about(
                app,
                Some("About FoldGraph"),
                Some(AboutMetadata {
                    name: Some("FoldGraph".into()),
                    version: Some(foldgraph::core::version().into()),
                    ..Default::default()
                }),
            )?;
            let services = PredefinedMenuItem::services(app, None)?;
            let hide = PredefinedMenuItem::hide(app, None)?;
            let hide_others = PredefinedMenuItem::hide_others(app, None)?;
            let show_all = PredefinedMenuItem::show_all(app, None)?;
            let separator = PredefinedMenuItem::separator(app)?;
            Submenu::with_items(
                app,
                "FoldGraph",
                true,
                &[
                    &about,
                    &separator,
                    &settings,
                    &separator,
                    &services,
                    &separator,
                    &hide,
                    &hide_others,
                    &show_all,
                    &separator,
                    &quit,
                ],
            )?
        };

        #[cfg(not(target_os = "macos"))]
        let app_menu = {
            let separator = PredefinedMenuItem::separator(app)?;
            Submenu::with_items(app, "FoldGraph", true, &[&settings, &separator, &quit])?
        };

        let file_open = MenuItem::with_id(app, FILE_OPEN, "Open…", true, Some("CmdOrCtrl+O"))?;
        let file_new_folder = MenuItem::with_id(
            app,
            FILE_NEW_FOLDER,
            "New Folder",
            false,
            Some("CmdOrCtrl+Shift+N"),
        )?;
        let file_close =
            MenuItem::with_id(app, FILE_CLOSE, "Close Folder", false, Some("CmdOrCtrl+W"))?;
        let file_menu = Submenu::with_items(
            app,
            "File",
            true,
            &[&file_open, &file_new_folder, &file_close],
        )?;

        let edit_undo = MenuItem::with_id(app, EDIT_UNDO, "Undo", false, Some("CmdOrCtrl+Z"))?;
        let edit_redo =
            MenuItem::with_id(app, EDIT_REDO, "Redo", false, Some("CmdOrCtrl+Shift+Z"))?;
        let edit_separator = PredefinedMenuItem::separator(app)?;
        let edit_rename = MenuItem::with_id(app, EDIT_RENAME, "Rename", false, Some("F2"))?;
        let trash_accelerator = if cfg!(target_os = "macos") {
            "CmdOrCtrl+Backspace"
        } else {
            "CmdOrCtrl+Delete"
        };
        let edit_trash = MenuItem::with_id(
            app,
            EDIT_TRASH,
            "Move to Trash",
            false,
            Some(trash_accelerator),
        )?;
        let edit_menu = Submenu::with_items(
            app,
            "Edit",
            true,
            &[
                &edit_undo,
                &edit_redo,
                &edit_separator,
                &edit_rename,
                &edit_trash,
            ],
        )?;

        let view_zoom_in =
            MenuItem::with_id(app, VIEW_ZOOM_IN, "Zoom In", false, Some("CmdOrCtrl+="))?;
        let view_zoom_out =
            MenuItem::with_id(app, VIEW_ZOOM_OUT, "Zoom Out", false, Some("CmdOrCtrl+-"))?;
        let view_fit = MenuItem::with_id(app, VIEW_FIT, "Fit to View", false, Some("CmdOrCtrl+0"))?;
        let view_separator = PredefinedMenuItem::separator(app)?;
        let view_show_files = CheckMenuItem::with_id(
            app,
            VIEW_SHOW_FILES,
            "Show Files",
            false,
            false,
            None::<&str>,
        )?;
        let view_show_hidden = CheckMenuItem::with_id(
            app,
            VIEW_SHOW_HIDDEN,
            "Show Hidden Items",
            false,
            false,
            None::<&str>,
        )?;
        let view_separator_two = PredefinedMenuItem::separator(app)?;
        let view_inspector = CheckMenuItem::with_id(
            app,
            VIEW_INSPECTOR,
            "Inspector",
            false,
            false,
            Some("CmdOrCtrl+I"),
        )?;
        let view_menu = Submenu::with_items(
            app,
            "View",
            true,
            &[
                &view_zoom_in,
                &view_zoom_out,
                &view_fit,
                &view_separator,
                &view_show_files,
                &view_show_hidden,
                &view_separator_two,
                &view_inspector,
            ],
        )?;

        let go_up = MenuItem::with_id(app, GO_UP, "Enclosing Folder", false, Some("CmdOrCtrl+Up"))?;
        let go_root = MenuItem::with_id(
            app,
            GO_ROOT,
            "Root Folder",
            false,
            Some("CmdOrCtrl+Shift+Up"),
        )?;
        let go_separator = PredefinedMenuItem::separator(app)?;
        let recents_menu = Submenu::with_id(app, GO_RECENTS, "Recents", false)?;
        let go_menu = Submenu::with_items(
            app,
            "Go",
            true,
            &[&go_up, &go_root, &go_separator, &recents_menu],
        )?;

        menu.append_items(&[&app_menu, &file_menu, &edit_menu, &view_menu, &go_menu])?;

        let items = index_items(&menu)?;
        let handles = Self {
            menu,
            go_menu: recents_menu,
            items,
            recent_items: Mutex::new(Vec::new()),
        };
        handles.set_recents(recents)?;
        Ok(handles)
    }

    /// Install this menu as the application menu.
    pub fn install(&self) -> tauri::Result<()> {
        self.menu.set_as_app_menu()?;
        Ok(())
    }

    /// Apply the renderer's enabled/checked snapshot.
    pub fn set_state(&self, state: &MenuState) -> tauri::Result<()> {
        self.set_enabled(FILE_CLOSE, state.has_root)?;
        self.set_enabled(FILE_NEW_FOLDER, state.has_root)?;
        self.set_enabled(EDIT_UNDO, state.can_undo)?;
        self.set_enabled(EDIT_REDO, state.can_redo)?;
        self.set_enabled(EDIT_RENAME, state.can_rename)?;
        self.set_enabled(EDIT_TRASH, state.can_trash)?;
        self.set_enabled(VIEW_ZOOM_IN, state.has_root)?;
        self.set_enabled(VIEW_ZOOM_OUT, state.has_root)?;
        self.set_enabled(VIEW_FIT, state.has_root)?;
        self.set_enabled(VIEW_SHOW_FILES, state.has_root)?;
        self.set_enabled(VIEW_SHOW_HIDDEN, state.has_root)?;
        self.set_enabled(VIEW_INSPECTOR, state.has_root)?;
        self.set_enabled(GO_UP, state.can_go_up)?;
        self.set_enabled(GO_ROOT, state.can_go_root)?;
        self.set_checked(VIEW_SHOW_FILES, state.show_files)?;
        self.set_checked(VIEW_SHOW_HIDDEN, state.show_hidden)?;
        self.set_checked(VIEW_INSPECTOR, state.inspector_open)?;
        Ok(())
    }

    /// Replace the Go → Recents entries. Roots keep their visible name; the
    /// action payload carries the path so the renderer never invents one.
    pub fn set_recents(&self, recents: &[RootInfo]) -> tauri::Result<()> {
        self.go_menu.set_enabled(!recents.is_empty())?;
        let mut current = self.recent_items();
        for item in current.drain(..) {
            let _ = self.go_menu.remove(&item);
        }

        if recents.is_empty() {
            let empty = MenuItem::with_id(
                self.go_menu.app_handle(),
                NO_RECENTS_ID,
                "No Recent Folders",
                false,
                None::<&str>,
            )?;
            self.go_menu.append(&empty)?;
            current.push(empty);
            return Ok(());
        }

        for (index, info) in recents.iter().take(10).enumerate() {
            let item = MenuItem::with_id(
                self.go_menu.app_handle(),
                format!("{RECENT_PREFIX}{index}"),
                &info.name,
                true,
                None::<&str>,
            )?;
            self.go_menu.append(&item)?;
            current.push(item);
        }
        Ok(())
    }

    fn recent_items(&self) -> MutexGuard<'_, Vec<MenuItem<Wry>>> {
        self.recent_items
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn set_enabled(&self, id: &str, enabled: bool) -> tauri::Result<()> {
        match self.items.get(id) {
            Some(MenuItemKind::MenuItem(item)) => item.set_enabled(enabled),
            Some(MenuItemKind::Check(item)) => item.set_enabled(enabled),
            _ => Ok(()),
        }
    }

    fn set_checked(&self, id: &str, checked: bool) -> tauri::Result<()> {
        match self.items.get(id) {
            Some(MenuItemKind::Check(item)) => item.set_checked(checked),
            _ => Ok(()),
        }
    }
}

/// Index every nested item so state updates can find items inside submenus.
fn index_items(menu: &Menu<Wry>) -> tauri::Result<HashMap<String, MenuItemKind<Wry>>> {
    let mut items = HashMap::new();
    for item in menu.items()? {
        index_kind(item, &mut items)?;
    }
    Ok(items)
}

fn index_kind(
    kind: MenuItemKind<Wry>,
    items: &mut HashMap<String, MenuItemKind<Wry>>,
) -> tauri::Result<()> {
    if let MenuItemKind::Submenu(submenu) = &kind {
        for child in submenu.items()? {
            index_kind(child, items)?;
        }
    }
    items.insert(kind.id().0.clone(), kind);
    Ok(())
}

/// The payload emitted to the renderer for one menu action.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuAction {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

impl MenuAction {
    /// Resolve a menu id to an action. Recent entries add the saved path.
    pub fn for_id(app: &AppHandle, id: &str) -> Self {
        if let Some(index) = recent_index(id) {
            let recents = app.state::<foldgraph::state::AppState>().recents();
            if let Some(info) = recents.get(index) {
                return Self {
                    id: id.to_owned(),
                    path: Some(info.path.clone()),
                    name: Some(info.name.clone()),
                };
            }
        }
        Self {
            id: id.to_owned(),
            path: None,
            name: None,
        }
    }
}

fn recent_index(id: &str) -> Option<usize> {
    id.strip_prefix(RECENT_PREFIX)?.parse::<usize>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn static_menu_ids_are_unique() {
        let unique: HashSet<&&str> = MENU_IDS.iter().collect();
        assert_eq!(unique.len(), MENU_IDS.len());
    }

    #[test]
    fn recent_ids_map_to_slots() {
        assert_eq!(recent_index("go.recent.0"), Some(0));
        assert_eq!(recent_index("go.recent.9"), Some(9));
        assert_eq!(recent_index("go.recent.none"), None);
        assert_eq!(recent_index("go.up"), None);
    }
}
