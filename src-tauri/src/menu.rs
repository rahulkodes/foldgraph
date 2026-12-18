//! Native application menu.
//!
//! Tauri's menu API builds the real platform menu bar. Every app item carries a
//! stable id, and `main.rs` forwards a single `menu-action` event to the
//! renderer so the DOM keyboard shortcuts and native accelerators share one
//! dispatcher. Labels and accelerators come from `src/shortcuts.json` — the
//! same registry the renderer uses for the command palette and shortcut sheet —
//! so they cannot drift. Check items and enabled state are updated by
//! `set_menu_state`; the Go → Recents items are rebuilt whenever the recents
//! list changes.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, OnceLock};

use foldgraph::core::roots::RootInfo;
use serde::{Deserialize, Serialize};
use tauri::menu::{
    AboutMetadata, CheckMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu,
};
use tauri::{AppHandle, Manager, Wry};

pub const FILE_OPEN: &str = "file.open";
pub const FILE_RELOAD: &str = "file.reload";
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
pub const VIEW_FIT_SELECTION: &str = "view.fitSelection";
pub const VIEW_SHOW_FILES: &str = "view.showFiles";
pub const VIEW_SHOW_HIDDEN: &str = "view.showHidden";
pub const VIEW_TOGGLE_MINIMAP: &str = "view.toggleMinimap";
pub const VIEW_SORT_NAME: &str = "view.sortName";
pub const VIEW_SORT_SIZE: &str = "view.sortSize";
pub const VIEW_SORT_MODIFIED: &str = "view.sortModified";
pub const VIEW_SORT_KIND: &str = "view.sortKind";
pub const VIEW_SORT_DESCENDING: &str = "view.sortDescending";
pub const VIEW_INSPECTOR: &str = "view.inspector";
pub const VIEW_COMMAND_PALETTE: &str = "view.commandPalette";
pub const GO_UP: &str = "go.up";
pub const GO_ROOT: &str = "go.root";
pub const GO_RECENTS: &str = "go.recents";
pub const HELP_SHORTCUTS: &str = "help.shortcuts";

const RECENT_PREFIX: &str = "go.recent.";
const NO_RECENTS_ID: &str = "go.recent.none";

/// Every static menu id, used by the uniqueness test and documentation.
#[cfg(test)]
pub const MENU_IDS: &[&str] = &[
    FILE_OPEN,
    FILE_RELOAD,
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
    VIEW_FIT_SELECTION,
    VIEW_SHOW_FILES,
    VIEW_SHOW_HIDDEN,
    VIEW_TOGGLE_MINIMAP,
    VIEW_SORT_NAME,
    VIEW_SORT_SIZE,
    VIEW_SORT_MODIFIED,
    VIEW_SORT_KIND,
    VIEW_SORT_DESCENDING,
    VIEW_INSPECTOR,
    VIEW_COMMAND_PALETTE,
    GO_UP,
    GO_ROOT,
    GO_RECENTS,
    HELP_SHORTCUTS,
];

#[derive(Debug, Deserialize)]
struct ShortcutRegistry {
    actions: Vec<ShortcutAction>,
}

#[derive(Debug, Deserialize)]
struct ShortcutAction {
    id: String,
    label: String,
    #[serde(default)]
    accelerator: Option<AcceleratorSpec>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum AcceleratorSpec {
    One(String),
    PerPlatform {
        macos: Option<String>,
        #[serde(rename = "default")]
        fallback: Option<String>,
    },
}

impl ShortcutAction {
    fn accelerator(&self) -> Option<&str> {
        match self.accelerator.as_ref()? {
            AcceleratorSpec::One(value) => {
                if value.is_empty() {
                    None
                } else {
                    Some(value.as_str())
                }
            }
            AcceleratorSpec::PerPlatform { macos, fallback } => {
                let chosen = if cfg!(target_os = "macos") {
                    macos.as_deref().or(fallback.as_deref())
                } else {
                    fallback.as_deref().or(macos.as_deref())
                };
                chosen.filter(|value| !value.is_empty())
            }
        }
    }
}

fn shortcut_registry() -> &'static ShortcutRegistry {
    static REGISTRY: OnceLock<ShortcutRegistry> = OnceLock::new();
    REGISTRY.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/shortcuts.json"))
            .expect("src/shortcuts.json must be valid JSON")
    })
}

fn shortcut_action(id: &str) -> &'static ShortcutAction {
    shortcut_registry()
        .actions
        .iter()
        .find(|action| action.id == id)
        .unwrap_or_else(|| panic!("action id {id} is missing from src/shortcuts.json"))
}

fn action_label(id: &str) -> &'static str {
    &shortcut_action(id).label
}

fn action_accel(id: &str) -> Option<&'static str> {
    shortcut_action(id).accelerator()
}

fn default_sort_by() -> String {
    "name".to_owned()
}

fn default_sort_dir() -> String {
    "asc".to_owned()
}

/// Enabled and checked state pushed by the renderer after every selection,
/// history, filter, inspector, or root change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MenuState {
    pub has_root: bool,
    pub can_rename: bool,
    pub can_trash: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub can_fit_selection: bool,
    pub show_files: bool,
    pub show_hidden: bool,
    pub minimap_visible: bool,
    pub inspector_open: bool,
    pub can_go_up: bool,
    pub can_go_root: bool,
    #[serde(default = "default_sort_by")]
    pub sort_by: String,
    #[serde(default = "default_sort_dir")]
    pub sort_dir: String,
}

impl Default for MenuState {
    fn default() -> Self {
        Self {
            has_root: false,
            can_rename: false,
            can_trash: false,
            can_undo: false,
            can_redo: false,
            can_fit_selection: false,
            show_files: false,
            show_hidden: false,
            minimap_visible: false,
            inspector_open: false,
            can_go_up: false,
            can_go_root: false,
            sort_by: default_sort_by(),
            sort_dir: default_sort_dir(),
        }
    }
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

        let settings = MenuItem::with_id(
            app,
            APP_SETTINGS,
            action_label(APP_SETTINGS),
            true,
            action_accel(APP_SETTINGS),
        )?;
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

        let file_open = MenuItem::with_id(
            app,
            FILE_OPEN,
            action_label(FILE_OPEN),
            true,
            action_accel(FILE_OPEN),
        )?;
        let file_reload = MenuItem::with_id(
            app,
            FILE_RELOAD,
            action_label(FILE_RELOAD),
            false,
            action_accel(FILE_RELOAD),
        )?;
        let file_new_folder = MenuItem::with_id(
            app,
            FILE_NEW_FOLDER,
            action_label(FILE_NEW_FOLDER),
            false,
            action_accel(FILE_NEW_FOLDER),
        )?;
        let file_close = MenuItem::with_id(
            app,
            FILE_CLOSE,
            action_label(FILE_CLOSE),
            false,
            action_accel(FILE_CLOSE),
        )?;
        let file_separator = PredefinedMenuItem::separator(app)?;
        let file_menu = Submenu::with_items(
            app,
            "File",
            true,
            &[
                &file_open,
                &file_reload,
                &file_separator,
                &file_new_folder,
                &file_close,
            ],
        )?;

        let edit_undo = MenuItem::with_id(
            app,
            EDIT_UNDO,
            action_label(EDIT_UNDO),
            false,
            action_accel(EDIT_UNDO),
        )?;
        let edit_redo = MenuItem::with_id(
            app,
            EDIT_REDO,
            action_label(EDIT_REDO),
            false,
            action_accel(EDIT_REDO),
        )?;
        let edit_separator = PredefinedMenuItem::separator(app)?;
        let edit_rename = MenuItem::with_id(
            app,
            EDIT_RENAME,
            action_label(EDIT_RENAME),
            false,
            action_accel(EDIT_RENAME),
        )?;
        let edit_trash = MenuItem::with_id(
            app,
            EDIT_TRASH,
            action_label(EDIT_TRASH),
            false,
            action_accel(EDIT_TRASH),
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

        let view_zoom_in = MenuItem::with_id(
            app,
            VIEW_ZOOM_IN,
            action_label(VIEW_ZOOM_IN),
            false,
            action_accel(VIEW_ZOOM_IN),
        )?;
        let view_zoom_out = MenuItem::with_id(
            app,
            VIEW_ZOOM_OUT,
            action_label(VIEW_ZOOM_OUT),
            false,
            action_accel(VIEW_ZOOM_OUT),
        )?;
        let view_fit = MenuItem::with_id(
            app,
            VIEW_FIT,
            action_label(VIEW_FIT),
            false,
            action_accel(VIEW_FIT),
        )?;
        let view_fit_selection = MenuItem::with_id(
            app,
            VIEW_FIT_SELECTION,
            action_label(VIEW_FIT_SELECTION),
            false,
            action_accel(VIEW_FIT_SELECTION),
        )?;
        let view_separator = PredefinedMenuItem::separator(app)?;
        let view_show_files = CheckMenuItem::with_id(
            app,
            VIEW_SHOW_FILES,
            action_label(VIEW_SHOW_FILES),
            false,
            false,
            action_accel(VIEW_SHOW_FILES),
        )?;
        let view_show_hidden = CheckMenuItem::with_id(
            app,
            VIEW_SHOW_HIDDEN,
            action_label(VIEW_SHOW_HIDDEN),
            false,
            false,
            action_accel(VIEW_SHOW_HIDDEN),
        )?;
        let view_toggle_minimap = CheckMenuItem::with_id(
            app,
            VIEW_TOGGLE_MINIMAP,
            action_label(VIEW_TOGGLE_MINIMAP),
            false,
            false,
            action_accel(VIEW_TOGGLE_MINIMAP),
        )?;
        let view_sort_name = CheckMenuItem::with_id(
            app,
            VIEW_SORT_NAME,
            action_label(VIEW_SORT_NAME),
            false,
            false,
            action_accel(VIEW_SORT_NAME),
        )?;
        let view_sort_size = CheckMenuItem::with_id(
            app,
            VIEW_SORT_SIZE,
            action_label(VIEW_SORT_SIZE),
            false,
            false,
            action_accel(VIEW_SORT_SIZE),
        )?;
        let view_sort_modified = CheckMenuItem::with_id(
            app,
            VIEW_SORT_MODIFIED,
            action_label(VIEW_SORT_MODIFIED),
            false,
            false,
            action_accel(VIEW_SORT_MODIFIED),
        )?;
        let view_sort_kind = CheckMenuItem::with_id(
            app,
            VIEW_SORT_KIND,
            action_label(VIEW_SORT_KIND),
            false,
            false,
            action_accel(VIEW_SORT_KIND),
        )?;
        let view_sort_separator = PredefinedMenuItem::separator(app)?;
        let view_sort_descending = CheckMenuItem::with_id(
            app,
            VIEW_SORT_DESCENDING,
            action_label(VIEW_SORT_DESCENDING),
            false,
            false,
            action_accel(VIEW_SORT_DESCENDING),
        )?;
        let view_sort_menu = Submenu::with_items(
            app,
            "Sort By",
            true,
            &[
                &view_sort_name,
                &view_sort_size,
                &view_sort_modified,
                &view_sort_kind,
                &view_sort_separator,
                &view_sort_descending,
            ],
        )?;
        let view_separator_two = PredefinedMenuItem::separator(app)?;
        let view_inspector = CheckMenuItem::with_id(
            app,
            VIEW_INSPECTOR,
            action_label(VIEW_INSPECTOR),
            false,
            false,
            action_accel(VIEW_INSPECTOR),
        )?;
        let view_command_palette = MenuItem::with_id(
            app,
            VIEW_COMMAND_PALETTE,
            action_label(VIEW_COMMAND_PALETTE),
            true,
            action_accel(VIEW_COMMAND_PALETTE),
        )?;
        let view_menu = Submenu::with_items(
            app,
            "View",
            true,
            &[
                &view_zoom_in,
                &view_zoom_out,
                &view_fit,
                &view_fit_selection,
                &view_separator,
                &view_show_files,
                &view_show_hidden,
                &view_toggle_minimap,
                &view_separator_two,
                &view_sort_menu,
                &view_inspector,
                &view_command_palette,
            ],
        )?;

        let go_up = MenuItem::with_id(app, GO_UP, action_label(GO_UP), false, action_accel(GO_UP))?;
        let go_root = MenuItem::with_id(
            app,
            GO_ROOT,
            action_label(GO_ROOT),
            false,
            action_accel(GO_ROOT),
        )?;
        let go_separator = PredefinedMenuItem::separator(app)?;
        let recents_menu = Submenu::with_id(app, GO_RECENTS, "Recents", false)?;
        let go_menu = Submenu::with_items(
            app,
            "Go",
            true,
            &[&go_up, &go_root, &go_separator, &recents_menu],
        )?;

        let help_shortcuts = MenuItem::with_id(
            app,
            HELP_SHORTCUTS,
            action_label(HELP_SHORTCUTS),
            true,
            action_accel(HELP_SHORTCUTS),
        )?;
        let help_menu = Submenu::with_items(app, "Help", true, &[&help_shortcuts])?;

        menu.append_items(&[
            &app_menu, &file_menu, &edit_menu, &view_menu, &go_menu, &help_menu,
        ])?;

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
        self.set_enabled(FILE_RELOAD, state.has_root)?;
        self.set_enabled(FILE_CLOSE, state.has_root)?;
        self.set_enabled(FILE_NEW_FOLDER, state.has_root)?;
        self.set_enabled(EDIT_UNDO, state.can_undo)?;
        self.set_enabled(EDIT_REDO, state.can_redo)?;
        self.set_enabled(EDIT_RENAME, state.can_rename)?;
        self.set_enabled(EDIT_TRASH, state.can_trash)?;
        self.set_enabled(VIEW_ZOOM_IN, state.has_root)?;
        self.set_enabled(VIEW_ZOOM_OUT, state.has_root)?;
        self.set_enabled(VIEW_FIT, state.has_root)?;
        self.set_enabled(VIEW_FIT_SELECTION, state.can_fit_selection)?;
        self.set_enabled(VIEW_SHOW_FILES, state.has_root)?;
        self.set_enabled(VIEW_SHOW_HIDDEN, state.has_root)?;
        self.set_enabled(VIEW_TOGGLE_MINIMAP, state.has_root)?;
        for id in [
            VIEW_SORT_NAME,
            VIEW_SORT_SIZE,
            VIEW_SORT_MODIFIED,
            VIEW_SORT_KIND,
            VIEW_SORT_DESCENDING,
        ] {
            self.set_enabled(id, state.has_root)?;
        }
        self.set_enabled(VIEW_INSPECTOR, state.has_root)?;
        self.set_enabled(GO_UP, state.can_go_up)?;
        self.set_enabled(GO_ROOT, state.can_go_root)?;
        self.set_checked(VIEW_SHOW_FILES, state.show_files)?;
        self.set_checked(VIEW_SHOW_HIDDEN, state.show_hidden)?;
        self.set_checked(VIEW_TOGGLE_MINIMAP, state.minimap_visible)?;
        self.set_checked(VIEW_SORT_NAME, state.sort_by == "name")?;
        self.set_checked(VIEW_SORT_SIZE, state.sort_by == "size")?;
        self.set_checked(VIEW_SORT_MODIFIED, state.sort_by == "modified")?;
        self.set_checked(VIEW_SORT_KIND, state.sort_by == "kind")?;
        self.set_checked(VIEW_SORT_DESCENDING, state.sort_dir == "desc")?;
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

    #[test]
    fn every_menu_action_exists_in_the_shortcut_registry() {
        let ids: HashSet<&str> = shortcut_registry()
            .actions
            .iter()
            .map(|action| action.id.as_str())
            .collect();
        for id in MENU_IDS {
            if *id == GO_RECENTS || *id == NO_RECENTS_ID {
                // Submenu headings are structural, not actions.
                continue;
            }
            assert!(
                ids.contains(*id),
                "menu action {id} is missing from src/shortcuts.json"
            );
            assert!(
                !shortcut_action(id).label.is_empty(),
                "menu action {id} has an empty label"
            );
        }
    }

    #[test]
    fn shortcut_registry_ids_are_unique() {
        let mut seen = HashSet::new();
        for action in &shortcut_registry().actions {
            assert!(seen.insert(action.id.as_str()), "duplicate {}", action.id);
        }
    }

    #[test]
    fn existing_menu_labels_are_preserved() {
        assert_eq!(action_label(FILE_OPEN), "Open…");
        assert_eq!(action_label(APP_SETTINGS), "Settings…");
        assert_eq!(action_label(VIEW_FIT), "Fit to View");
        assert_eq!(action_label(VIEW_FIT_SELECTION), "Fit to Selection");
        assert_eq!(action_label(VIEW_TOGGLE_MINIMAP), "Toggle Minimap");
        assert_eq!(action_label(VIEW_COMMAND_PALETTE), "Command Palette…");
        assert_eq!(action_label(HELP_SHORTCUTS), "Keyboard Shortcuts…");
    }

    #[test]
    fn menu_state_defaults_are_backward_compatible() {
        let parsed: MenuState = serde_json::from_str(r#"{"hasRoot":true}"#).expect("old payload");
        assert!(parsed.has_root);
        assert!(!parsed.can_fit_selection);
        assert!(!parsed.minimap_visible);
        assert_eq!(parsed.sort_by, "name");
        assert_eq!(parsed.sort_dir, "asc");
        assert_eq!(MenuState::default().sort_by, "name");
        assert_eq!(MenuState::default().sort_dir, "asc");
    }

    #[test]
    fn sort_menu_items_use_the_shared_registry_labels() {
        assert_eq!(action_label(VIEW_SORT_NAME), "Sort by Name");
        assert_eq!(action_label(VIEW_SORT_SIZE), "Sort by Size");
        assert_eq!(action_label(VIEW_SORT_MODIFIED), "Sort by Modified");
        assert_eq!(action_label(VIEW_SORT_KIND), "Sort by Kind");
        assert_eq!(action_label(VIEW_SORT_DESCENDING), "Sort Descending");
        assert!(action_accel(VIEW_SORT_NAME).is_none());
        assert!(action_accel(VIEW_SORT_DESCENDING).is_none());
    }
}
