/**
 * Boot, events, and the explicit render loop.
 *
 * Every filesystem fact comes from a Tauri command. This module decides what
 * to rebuild (structure) and what to update in place (selection, search,
 * pan/zoom), so typing in the search field never loses focus.
 */

import { createGraphView } from "./graph.js";
import { createDragController } from "./drag.js";
import { createOperations } from "./ops.js";
import * as format from "./format.js";
import * as store from "./store.js";
import * as ui from "./ui.js";

const THEME_KEY = "foldgraph.theme";
const THEME_ORDER = ["light", "dark", "system"];
const SEARCH_DEBOUNCE = 120;

/** Auto-expansion safety caps. Shared with the HUD renderer. */
const MAX_LOAD_DEPTH = 20;
const MAX_LOAD_NODES = 10_000;
const DEFAULT_LOAD_DEPTH = 10;
const DEFAULT_FOCUS_DEPTH = 4;
const DEFAULT_LOAD_BATCH_SIZE = 10;

const state = store.state;
const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");

let graph = null;
let drag = null;
let ops = null;
let appVersion = "";
let busy = false;
let detailsToken = 0;
let searchTimer = 0;
let runtimeAvailable = false;
let historyState = { canUndo: false, canRedo: false };
let menuSyncTimer = 0;
let firstRunShown = false;
let watchSignature = "";
let focusTimer = 0;
let lastFocusRescan = 0;
let grantPending = false;

/**
 * Progressive-loading state. Kept apart from the global `busy` flag so
 * selection, pan, and zoom stay live while a batch is being listed.
 */
let loadedDepth = 0;
let loadBusy = false;
let loadWarning = "";
let loadComplete = false;

/** Cross-source de-dupe for a shortcut fired by both the native menu and the webview. */
const shortcutEvents = new Map();

/** Per-directory in-flight refresh plus a one-deep dirty queue. */
const listingInflight = new Map();
const listingDirty = new Set();

/** TCC hint shown for this root, cached to keep focus rescans quiet. */
let permissionHintCache = null;
const permissionNotices = new Set();
const permissionDismissed = new Set();

const FOCUS_RESCAN_THROTTLE = 800;
const FOCUS_RESCAN_DELAY = 150;

function invoke(command, args = {}) {
  const call = window.__TAURI__?.core?.invoke;
  if (typeof call !== "function") {
    return Promise.reject(new Error("Tauri runtime is not available"));
  }
  return call(command, args);
}

function rootId() {
  return state.root?.rootId ?? null;
}

function selectedNode() {
  return state.selected ? store.nodeFor(state.selected) : null;
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  runtimeAvailable = typeof window.__TAURI__?.core?.invoke === "function";
  document.documentElement.dataset.platform = ui.platformKey();
  ui.hydrateIcons();
  ui.renderInspectorActions();
  createGraph();
  createFileManagement();
  wireEvents();
  applyTheme(readTheme(), false);
  await loadSettings();
  applySettings();

  renderChrome();
  renderWelcomeState();
  void listenExternalDrag();
  void listenFsChanges();
  void listenMenuActions();

  try {
    const info = await invoke("app_info");
    appVersion = info?.version ?? "";
  } catch {
    appVersion = "";
  }

  try {
    const [current, recents] = await Promise.all([
      invoke("current_root"),
      invoke("recents"),
    ]);
    store.setRecents(recents ?? []);
    if (current) {
      await activateRoot(current);
    } else {
      renderWelcomeState();
    }
  } catch (error) {
    state.status = "Ready";
    renderWelcomeState();
    if (runtimeAvailable) toastError(error);
  }

  renderChrome();
  maybeShowFirstRun();
  syncMenuState();
}

function createGraph() {
  graph = createGraphView({
    viewport: document.getElementById("viewport"),
    world: document.getElementById("world"),
    edgeLayer: document.getElementById("edge-layer"),
    groupsLayer: document.getElementById("groups-layer"),
    invoke,
    getRootId: rootId,
    onSelect: (path, event) => handleRowSelect(path, event),
    onToggleExpand: (path, expanded) => toggleExpand(path, expanded),
    onToggleFold: (path) => {
      store.toggleFolded(path);
      renderStructure();
      // The toggle rebuilt the tree, so the fold button is detached and focus
      // would fall back to the stale selection. Return it to the group row so
      // the tree keys keep working after a fold/unfold.
      graph?.focusItem(path);
    },
    onRetry: (path) => retryDirectory(path),
    onBackgroundClick: () => {
      if (state.selection.size > 0 || state.selected) clearSelection();
    },
    onRenameRequested: (path) => startRename(path),
    onRenameCommit: (path, value) => commitRename(path, value),
    onRenameCancel: () => cancelEditing(),
    onNewFolderCommit: (dir, value) => commitNewFolder(dir, value),
    onNewFolderCancel: () => cancelEditing(),
    onContextMenu: (path, event) => openContextMenu(path, event),
    onZoomChange: (percent) => ui.renderZoom(percent),
  });
}

function createFileManagement() {
  ops = createOperations({
    invoke,
    getRootId: rootId,
    refreshAfter: (mapping) => refreshAfter(mapping),
    onPlanHighlight: (highlight) => graph?.setPlanHighlight(highlight),
    onHistoryChange: (history) => {
      historyState = history;
      syncMenuState();
    },
  });
  drag = createDragController({
    viewport: document.getElementById("viewport"),
    groupsLayer: document.getElementById("groups-layer"),
    onDrop: ({ sources, destination, copy }) =>
      ops.moveSelection({ sources, destination, copy }),
    onInvalidDrop: ({ sources, destination }) => {
      const folder = sources.some(
        (source) => destination === source || store.isDescendant(destination, source),
      );
      if (folder) {
        ui.showToast(
          "A folder can’t be moved into itself or one of its own folders.",
          null,
          "error",
        );
      }
    },
    onSpringOpen: (path) => springOpen(path),
    onExternalDrop: ({ dropId, paths, destination, copy }) =>
      ops.importBatch({ dropId, paths, destination, copy }),
    onEnsureSelected: (path) => {
      store.selectOnly(path);
      renderSelection();
      loadDetails(path);
    },
  });
  ops.notifyHistory();
}

async function listenExternalDrag() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("external-drag", (event) => {
      drag?.handleExternalEvent(event?.payload);
    });
  } catch {
    // The window simply has no external drop support without the event API.
  }
}

/**
 * Rust emits one coalesced `fs-changed` per changed directory. Re-list only
 * that directory; a root removal routes into the Locate/Close banner through
 * the normal root-failure path.
 */
async function listenFsChanges() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("fs-changed", (event) => {
      handleFsChanged(event?.payload);
    });
  } catch {
    // Without the event API the focus rescan is still available.
  }
}

function handleFsChanged(payload) {
  if (!payload || !state.root || payload.rootId !== state.root.rootId) return;
  const dir = payload.dir;
  if (!dir) return;
  if (dir !== state.root.path && !store.isExpanded(dir)) return;
  if (state.blocked.has(dir)) return;
  void refreshDirectory(dir, { force: true }).then(({ changed }) => {
    if (changed && state.root && state.root.rootId === payload.rootId) {
      loadedDepth = deepestLoadedDepth();
      refreshLoadComplete();
      renderStructure();
      refreshSearchStatus();
      if (state.selected) void loadDetails(state.selected);
    }
  });
}

/* ------------------------------------------------------------- rendering */

/** Rebuild the graph DOM (structure, filters, folded branches changed). */
function renderStructure(options = {}) {
  if (!state.root || !graph) {
    graph?.clear();
    renderChrome();
    return;
  }
  const matches = searchSet();
  const primary = state.selected;
  const tree = store.buildTree();
  graph.render(tree, {
    selection: state.selection,
    primary,
    selectedAncestors: primary
      ? new Set(store.ancestorsOf(primary))
      : new Set(),
    editing: state.editing,
    matches,
    query: state.search,
  });
  if (options.fit) {
    const focusDepth = settingNumber(
      state.settings.focusDepth,
      DEFAULT_FOCUS_DEPTH,
      1,
      MAX_LOAD_DEPTH,
    );
    // Level 1 is the root (layout depth 0), so a focus of 4 fits depths 0–3.
    graph.fit({ maxDepth: focusDepth - 1 });
  }
  renderChrome();
  syncWatches();
}

/** Update chrome around the graph without touching graph structure. */
function renderChrome() {
  const root = state.root;
  const node = selectedNode();
  const viewport = document.getElementById("viewport");
  if (viewport) {
    // Empty canvas targets the open root; folder rows, group headers,
    // breadcrumbs, and the sidebar root override this with their own path.
    if (root) viewport.dataset.dropPath = root.path;
    else delete viewport.dataset.dropPath;
  }

  ui.renderToolbar({
    hasRoot: Boolean(root),
    showFiles: state.filters.showFiles,
    showHidden: state.filters.showHidden,
    theme: state.theme,
    inspectorOpen: ui.isInspectorOpen(),
    busy,
    runtimeAvailable,
  });

  const segments = root
    ? format.pathSegments(state.selected ?? root.path, root.path)
    : [];
  ui.renderBreadcrumb(segments, (path) => selectPath(path, { focus: true }));

  ui.renderSidebar({
    root,
    recents: state.recents,
    stats: store.loadedStats(),
    version: appVersion,
    status: state.status,
    onRoot: (path) => selectPath(path, { focus: true }),
    onRecent: (entry) => openRecent(entry),
    onOpen: () => openViaPicker(),
  });

  ui.renderInspector({
    node,
    details: state.details,
    error: state.detailsError,
    loading: state.detailsLoading,
    iconFor: (path, image, isFolder) => graph?.requestIcon(path, image, isFolder),
  });

  ui.renderLoadControl({
    hasRoot: Boolean(root),
    depth: root ? loadedDepth : 0,
    batchSize: settingNumber(
      state.settings.loadBatchSize,
      DEFAULT_LOAD_BATCH_SIZE,
      1,
      MAX_LOAD_DEPTH,
    ),
    maxDepth: MAX_LOAD_DEPTH,
    busy: loadBusy || (Boolean(root) && loadedDepth === 0),
    done: loadComplete || (root ? loadedDepth >= MAX_LOAD_DEPTH : false),
    warning: loadWarning,
  });

  ui.showBanner(state.banner, {
    onLocate: () => openViaPicker(),
    onClose: () => closeCurrentRoot(),
  });
  ui.setView(state.view);
  ui.setDocumentTitle(root?.name ?? null);
  syncMenuState();
}

function renderWelcomeState() {
  state.view = "welcome";
  ui.setView("welcome");
  ui.renderWelcome({
    recents: state.recents,
    onOpen: () => openViaPicker(),
    onRecent: (entry) => openRecent(entry),
    runtimeAvailable,
  });
  ui.showBanner(null, {});
  renderChrome();
}

/* --------------------------------------------------------------- settings */

/** Load persisted preferences before the first scan and graphics render. */
async function loadSettings() {
  if (!runtimeAvailable) return;
  try {
    const settings = await invoke("app_settings");
    if (settings) store.setSettings(settings);
  } catch {
    // Defaults are safe; the Settings sheet will surface a write failure.
  }
}

/** Mirror preferences into filters, motion, and the CSS hooks. */
function applySettings({ rerender = false } = {}) {
  store.setSettings(state.settings);
  document.documentElement.dataset.animations = state.settings.animations
    ? "on"
    : "off";
  if (rerender && state.root) {
    renderStructure();
    refreshSearchStatus();
  }
}

/**
 * Apply a preference change optimistically and persist it. Writes are
 * serialized so two quick toggles cannot land out of order, and only the
 * newest response is applied; a failed newest write rolls back just its own
 * keys so an earlier successful write is never undone.
 */
let settingsWriteChain = Promise.resolve();
let settingsWriteSeq = 0;

async function updateAppSettings(patch, { rerender = false } = {}) {
  const seq = ++settingsWriteSeq;
  const previous = { ...state.settings };
  store.setSettings({ ...state.settings, ...patch });
  applySettings({ rerender });
  renderChrome();

  if (!runtimeAvailable) return true;
  const write = settingsWriteChain.then(() =>
    invoke("update_settings", { patch }),
  );
  settingsWriteChain = write.catch(() => {});
  try {
    const saved = await write;
    if (saved && seq === settingsWriteSeq) {
      store.setSettings(saved);
      applySettings({ rerender });
      renderChrome();
    }
    return true;
  } catch (error) {
    if (seq === settingsWriteSeq) {
      const rollback = { ...state.settings };
      for (const key of Object.keys(patch)) rollback[key] = previous[key];
      store.setSettings(rollback);
      applySettings({ rerender });
      renderChrome();
      toastError(error);
    }
    return false;
  }
}

async function openSettingsSheet() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  const root = state.root;
  let automationEnabled = false;
  if (root) {
    try {
      const rootSettings = await invoke("root_settings", {
        rootId: root.rootId,
      });
      automationEnabled = Boolean(rootSettings?.automationEnabled);
    } catch {
      // Settings still opens; the automation row starts safely off.
    }
  }

  ui.showSettingsSheet({
    settings: state.settings,
    root,
    automationEnabled,
    onChange: (patch) =>
      updateAppSettings(patch, {
        rerender: "showFiles" in patch || "showHidden" in patch,
      }),
    onAutomationChange: async (enabled) => {
      if (!root) return false;
      try {
        await invoke("set_root_automation", {
          rootId: root.rootId,
          enabled,
        });
        ui.announce(
          `Automation ${enabled ? "enabled" : "disabled"} for ${root.name}`,
        );
        return true;
      } catch (error) {
        toastError(error);
        return false;
      }
    },
    onResetRecents: async () => {
      try {
        await invoke("reset_recents");
        store.setRecents([]);
        if (state.view === "welcome") renderWelcomeState();
        else renderChrome();
        ui.showToast("Recent folders were cleared.");
        ui.announce("Recent folders were cleared.");
        return true;
      } catch (error) {
        toastError(error);
        return false;
      }
    },
  });
}

function maybeShowFirstRun() {
  if (!runtimeAvailable || firstRunShown || state.settings.firstRunComplete) {
    return;
  }
  firstRunShown = true;
  ui.showFirstRunSheet({
    onComplete: () => {
      void updateAppSettings({ firstRunComplete: true });
    },
  });
}

/* ------------------------------------------------------------------ menu */

async function listenMenuActions() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("menu-action", (event) => handleMenuAction(event?.payload));
  } catch {
    // Without the event API the DOM shortcuts still work.
  }
}

function handleMenuAction(payload) {
  if (!payload || typeof payload.id !== "string") return;
  if (payload.id.startsWith("go.recent.")) {
    if (payload.path) openRecent({ path: payload.path, name: payload.name ?? "" });
    return;
  }
  dispatchMenuAction(payload.id, "native");
}

/**
 * One dispatcher for native menu accelerators and webview keydown. A single
 * physical shortcut can arrive through both channels on Windows/Linux; the
 * cross-source window collapses that pair without dropping a deliberate repeat.
 */
function dispatchMenuAction(id, source = "native") {
  const now = performance.now();
  const last = shortcutEvents.get(id);
  if (last && last.source !== source && now - last.at < 150) return;
  shortcutEvents.set(id, { source, at: now });
  runMenuAction(id);
}

function runMenuAction(id) {
  if (modalOpen()) return;
  if (state.editing) return;

  switch (id) {
    case "file.open":
      void openViaPicker();
      break;
    case "file.newFolder":
      void startNewFolder();
      break;
    case "file.close":
      void closeCurrentRoot();
      break;
    case "app.settings":
      void openSettingsSheet();
      break;
    case "edit.undo":
      void ops?.undo().finally(() => focusGraphSelection());
      break;
    case "edit.redo":
      void ops?.redo().finally(() => focusGraphSelection());
      break;
    case "edit.rename":
      if (state.selected) startRename(state.selected);
      break;
    case "edit.trash":
      void ops?.trashSelection().then((outcome) => {
        if (outcome?.ok) focusGraphSelection();
      });
      break;
    case "view.zoomIn":
      graph?.zoomBy(1.2);
      break;
    case "view.zoomOut":
      graph?.zoomBy(1 / 1.2);
      break;
    case "view.fit":
      if (state.root) graph?.fit();
      break;
    case "view.showFiles":
      void updateAppSettings(
        { showFiles: !state.settings.showFiles },
        { rerender: true },
      );
      break;
    case "view.showHidden":
      void updateAppSettings(
        { showHidden: !state.settings.showHidden },
        { rerender: true },
      );
      break;
    case "view.inspector":
      ui.showInspector(!ui.isInspectorOpen());
      renderChrome();
      break;
    case "go.up":
      goUp();
      break;
    case "go.root":
      if (state.root) {
        selectPath(state.root.path, { focus: true, announce: true });
      }
      break;
    default:
      break;
  }
}

function syncMenuState() {
  if (!runtimeAvailable) return;
  clearTimeout(menuSyncTimer);
  menuSyncTimer = setTimeout(() => {
    invoke("set_menu_state", { state: currentMenuState() }).catch(() => {});
  }, 20);
}

function currentMenuState() {
  const root = state.root;
  const node = selectedNode();
  const paths = store.selectedPaths();
  const includesRoot = Boolean(root && paths.includes(root.path));
  const atRoot = Boolean(node && root && node.path === root.path);
  // While a text field or the inline editor owns the keyboard, app-level
  // Undo/Redo/Rename/Trash must be disabled so the native menu accelerator
  // does not steal Cmd/Ctrl+Z from the field.
  const typing =
    Boolean(state.editing) || isTypingTarget(document.activeElement);
  return {
    hasRoot: Boolean(root),
    canRename: Boolean(
      !typing && node && root && node.path !== root.path && paths.length === 1,
    ),
    canTrash: Boolean(!typing && root && paths.length > 0 && !includesRoot),
    canUndo: Boolean(!typing && historyState.canUndo),
    canRedo: Boolean(!typing && historyState.canRedo),
    showFiles: Boolean(state.filters.showFiles),
    showHidden: Boolean(state.filters.showHidden),
    inspectorOpen: ui.isInspectorOpen(),
    canGoUp: Boolean(node && root && !atRoot),
    canGoRoot: Boolean(root && !atRoot),
  };
}

function modalOpen() {
  return (
    document.getElementById("sheet-layer")?.hidden === false ||
    document.getElementById("progress-layer")?.hidden === false
  );
}

function isTypingTarget(element) {
  return (
    element instanceof HTMLElement &&
    (element.tagName === "INPUT" ||
      element.tagName === "TEXTAREA" ||
      element.tagName === "SELECT" ||
      element.isContentEditable)
  );
}

/* ------------------------------------------------------------ keyboard nav */

function activeTreePath() {
  const focused = document.activeElement;
  const item = focused?.closest?.(".file-row, .dir-group__header");
  if (item?.dataset.path) return item.dataset.path;
  return state.selected ?? store.visibleOrder()[0]?.path ?? null;
}

function focusGraphSelection() {
  const order = store.visibleOrder();
  if (order.length === 0) return;
  const path =
    state.selected && order.some((item) => item.path === state.selected)
      ? state.selected
      : order[0].path;
  graph?.focusItem(path);
}

function moveTreeFocus(delta) {
  const order = store.visibleOrder();
  if (order.length === 0) return;
  const path = activeTreePath();
  const index = order.findIndex((item) => item.path === path);
  const next =
    index === -1
      ? delta > 0
        ? 0
        : order.length - 1
      : Math.max(0, Math.min(order.length - 1, index + delta));
  selectPath(order[next].path, { focus: true, announce: true });
}

function focusTreeBoundary(which) {
  const order = store.visibleOrder();
  if (order.length === 0) return;
  selectPath(
    which === "first" ? order[0].path : order[order.length - 1].path,
    { focus: true, announce: true },
  );
}

function goUp() {
  if (!state.root) return;
  const path = state.selected ?? state.root.path;
  if (path === state.root.path) return;
  const parent = store.parentOf(path) ?? state.root.path;
  selectPath(parent, { focus: true, announce: true });
}

function collapseTreeItem() {
  const order = store.visibleOrder();
  const path = activeTreePath();
  if (!path) return;
  const item = order.find((entry) => entry.path === path);
  if (!item) return;

  if (item.kind === "group") {
    if (item.path === state.root?.path) return;
    if (item.expanded) {
      store.toggleFolded(item.path);
      renderStructure();
      graph?.focusItem(item.path);
      return;
    }
    const parent = store.parentOf(item.path);
    if (parent) selectPath(parent, { focus: true, announce: true });
    return;
  }

  if (item.kind === "folder" && item.expanded) {
    void toggleExpand(item.path, false).then(() => graph?.focusItem(item.path));
    return;
  }

  const parent = store.parentOf(item.path);
  if (parent) selectPath(parent, { focus: true, announce: true });
}

/**
 * The first entry after `index` that sits deeper than `item`: a folder row is
 * followed by its child group header at the same depth, then its rows one
 * level deeper, so depth is the reliable signal, not array adjacency.
 * @param {{ depth: number }[]} order
 * @param {number} index
 * @param {{ depth: number }} item
 */
function firstDeeperEntry(order, index, item) {
  for (let cursor = index + 1; cursor < order.length; cursor += 1) {
    if (order[cursor].depth > item.depth) return order[cursor];
  }
  return null;
}

function expandTreeItem() {
  const order = store.visibleOrder();
  const path = activeTreePath();
  if (!path) return;
  const index = order.findIndex((entry) => entry.path === path);
  const item = order[index];
  if (!item) return;

  if (item.kind === "group") {
    if (!item.expanded) {
      store.toggleFolded(item.path);
      renderStructure();
      graph?.focusItem(item.path);
      return;
    }
    const child = firstDeeperEntry(order, index, item);
    if (child) selectPath(child.path, { focus: true, announce: true });
    return;
  }

  if (item.kind !== "folder") return;
  if (store.isFolded(item.path)) {
    // Folded through the group's fold button: ArrowRight re-expands it.
    store.toggleFolded(item.path);
    renderStructure();
    graph?.focusItem(item.path);
    return;
  }
  if (item.expanded) {
    const child = firstDeeperEntry(order, index, item);
    if (child) selectPath(child.path, { focus: true, announce: true });
    return;
  }
  const node = store.nodeFor(item.path);
  if (!node || !store.canExpand(node)) return;
  void toggleExpand(item.path, true).then(() => graph?.focusItem(item.path));
}

function openInspectorPreview() {
  if (!state.selected) return;
  ui.showInspector(true);
  loadDetails(state.selected);
  renderChrome();
  const node = selectedNode();
  ui.announce(
    node ? `Inspector preview for ${node.name}` : "Inspector opened",
  );
}

function focusDomForPath(path) {
  const element =
    [...document.querySelectorAll(".file-row")].find(
      (candidate) => candidate.dataset.path === path,
    ) ??
    [...document.querySelectorAll(".dir-group")].find(
      (candidate) => candidate.dataset.path === path,
    )?.querySelector(".dir-group__header");
  element?.focus({ preventScroll: true });
  return element ?? null;
}

/* ------------------------------------------------------- selection + edit */

/** Repaint selection without rebuilding the graph. */
function renderSelection() {
  const primary = state.selected;
  graph?.applySelection(
    state.selection,
    primary,
    primary ? new Set(store.ancestorsOf(primary)) : new Set(),
  );
  renderChrome();
}

/** Clear the whole multi-selection. */
function clearSelection() {
  store.clearSelection();
  graph?.applySelection(new Set(), null, new Set());
  renderChrome();
}

/** Click on a row or group header, with Finder-style modifiers. */
function handleRowSelect(path, event = {}) {
  if (!path) {
    clearSelection();
    return;
  }
  const node = store.nodeFor(path);
  if (!node) return;

  if (event.shiftKey) {
    const dir = node.parentId;
    if (
      dir &&
      state.selectionAnchor &&
      store.nodeFor(state.selectionAnchor)?.parentId === dir
    ) {
      store.selectRange(dir, state.selectionAnchor, path);
    } else {
      store.selectOnly(path);
    }
  } else if (event.metaKey || event.ctrlKey) {
    store.toggleSelected(path);
  } else {
    store.selectOnly(path);
  }
  renderSelection();
  if (state.selected) loadDetails(state.selected);
}

/** Open the inline rename editor on one node. */
function startRename(path) {
  const node = store.nodeFor(path);
  if (!node || !state.root || path === state.root.path) return;
  store.revealMatches([node]);
  store.selectOnly(path);
  store.beginEditing({ kind: "rename", path, value: node.name });
  renderStructure();
  loadDetails(path);
}

/** Close the inline editor without doing anything. */
function cancelEditing() {
  store.endEditing();
  renderStructure();
}

/** Commit an inline rename. Invalid names keep the editor open. */
async function commitRename(path, value) {
  const node = store.nodeFor(path);
  const editing = state.editing;
  if (!node || !editing || editing.kind !== "rename") {
    renderStructure();
    return;
  }
  editing.value = value;
  if (value === node.name) {
    cancelEditing();
    return;
  }

  const result = await ops.rename(path, value);
  if (result.ok) {
    store.endEditing();
    renderStructure();
    focusGraphSelection();
    ui.announce(`Renamed to ${value}`);
    return;
  }
  if (result.invalidName) {
    editing.error = result.invalidName;
    ui.showToast(result.invalidName, null, "error");
  }
  renderStructure();
}

/**
 * New Folder targets the selected folder, the selected file's folder, or the
 * root.
 */
async function startNewFolder() {
  if (!state.root) return;
  const node = state.selected ? store.nodeFor(state.selected) : null;
  let dir = state.root.path;
  if (node?.kind === "folder") dir = node.path;
  else if (node?.kind === "file" && node.parentId) dir = node.parentId;

  if (store.isFolded(dir)) store.toggleFolded(dir);
  if (dir !== state.root.path && !store.isExpanded(dir)) {
    await toggleExpand(dir, true);
  }
  store.beginEditing({ kind: "new", dir, value: "" });
  renderStructure();
}

/** Commit the inline new-folder name. */
async function commitNewFolder(dir, value) {
  const editing = state.editing;
  if (!editing || editing.kind !== "new") {
    renderStructure();
    return;
  }
  editing.value = value;
  if (!value.trim()) {
    cancelEditing();
    return;
  }
  const result = await ops.createFolder(dir, value);
  if (result.ok) {
    store.endEditing();
    renderStructure();
    return;
  }
  if (result.invalidName) {
    editing.error = result.invalidName;
    ui.showToast(result.invalidName, null, "error");
  }
  renderStructure();
}

/** Spring-load a collapsed group while a drag hovers over it. */
async function springOpen(path) {
  if (!store.nodeFor(path)) return;
  if (store.isFolded(path)) store.toggleFolded(path);
  if (!store.isExpanded(path)) {
    await toggleExpand(path, true);
  } else {
    renderStructure();
  }
}

/* ---------------------------------------------------------- context menu */

function shortcutLabel(key) {
  return ui.platformKey() === "macos" ? `⌘${key}` : `Ctrl+${key}`;
}

/** Right-click menu with the nine T5 actions. */
function openContextMenu(path, event) {
  const node = store.nodeFor(path);
  if (!node || !state.root) return;
  if (!store.isSelected(path)) store.selectOnly(path);
  else store.setSelection([...state.selection], path);
  renderSelection();
  focusDomForPath(path);

  const isRoot = path === state.root.path;
  const multiple = state.selection.size > 1;
  const selection = store.selectedPaths();
  const includesRoot = isRoot || selection.includes(state.root.path);

  ui.showContextMenu({
    x: event.clientX,
    y: event.clientY,
    items: [
      { label: "Open", action: openSelected },
      { label: "Reveal", action: revealSelected },
      { separator: true },
      {
        label: "Rename",
        shortcut: "⏎",
        action: () => startRename(path),
        disabled: isRoot || multiple,
      },
      {
        label: "New Folder",
        shortcut: shortcutLabel("⇧N"),
        action: () => startNewFolder(),
      },
      {
        label: "Copy",
        action: () => ops.copySelection(),
        disabled: includesRoot,
      },
      {
        label: "Move To…",
        action: () => moveSelectionToDialog(),
        disabled: includesRoot,
      },
      {
        label: "Move to Trash",
        action: () => ops.trashSelection(),
        disabled: includesRoot,
      },
      { separator: true },
      { label: "Copy Path", action: copySelectedPath },
      {
        label: "Get Info",
        shortcut: shortcutLabel("I"),
        action: showInfo,
      },
    ],
  });
}

function showInfo() {
  ui.showInspector(true);
  if (state.selected) loadDetails(state.selected);
  renderChrome();
}

async function moveSelectionToDialog() {
  if (!state.root) return;
  const paths = store.selectedPaths().filter(
    (path) => path !== state.root?.path,
  );
  if (paths.length === 0) return;

  const excluded = new Set();
  for (const path of paths) {
    excluded.add(path);
    for (const other of state.nodes.keys()) {
      if (store.isDescendant(other, path)) excluded.add(other);
    }
  }
  const parents = new Set(paths.map((path) => store.parentOf(path)));
  const currentDir = parents.size === 1 ? [...parents][0] : null;
  const folders = store.knownFolders().filter(
    (folder) => !excluded.has(folder.path),
  );
  const choice = await ui.showMoveToSheet({
    folders,
    exclude: excluded,
    currentDir,
  });
  if (choice) await ops.moveSelectionTo(choice);
}

/* -------------------------------------------------------------- refresh */

/**
 * Re-read the graph after a batch, remapping expanded folders and selection
 * through completed moves. Pan/zoom stay where the user left them.
 * @param {{ moves?: { from: string, to: string }[], remove?: string[] }} mapping
 */
async function refreshAfter({ moves = [], remove = [] } = {}) {
  if (!state.root) return;
  const id = state.root.rootId;
  store.reloadAfter(moves);
  store.forgetPaths(remove);

  await loadListing(state.root.path);
  if (!state.root || state.root.rootId !== id) return;

  const expanded = [...state.expanded].filter(
    (dir) => dir !== state.root.path,
  );
  await mapLimit(expanded, 8, async (dir) => {
    const loaded = (await loadListing(dir)).ok;
    if (!loaded && !state.nodes.has(dir)) {
      store.setExpanded(dir, false);
      store.setLoading(dir, false);
    }
  });

  store.pruneSelection();
  if (state.selected) loadDetails(state.selected);
  loadedDepth = deepestLoadedDepth();
  refreshLoadComplete();
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
}

async function refreshRecents() {
  try {
    const recents = await invoke("recents");
    store.setRecents(recents ?? []);
  } catch {
    // Recents are best-effort; keep whatever we have.
  }
}

/**
 * Load one directory. `patch` refreshes an already-loaded listing in place;
 * `force` bypasses the loaded cache. Returns success and whether the visible
 * graph changed.
 *
 * @param {string} dir
 * @param {{ force?: boolean, patch?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, changed: boolean }>}
 */
async function loadListing(dir, { force = false, patch = false } = {}) {
  const id = rootId();
  if (!id) return { ok: false, changed: false };
  const existing = state.listings.get(dir);
  if (existing?.loaded && !force) return { ok: true, changed: false };

  if (!patch) store.setLoading(dir, true);
  try {
    const listing = await invoke("list_children", { rootId: id, dir });
    if (!state.root || state.root.rootId !== id) return { ok: false, changed: false };
    let changed = true;
    if (patch && state.listings.has(dir)) {
      changed = store.applyListing(dir, listing).changed;
    } else {
      store.setListing(dir, listing);
    }
    if (dir === state.root.path && state.banner?.kind === "missing") {
      state.banner = null;
    }
    return { ok: true, changed };
  } catch (error) {
    if (!state.root || state.root.rootId !== id) return { ok: false, changed: false };
    store.setListingError(dir, String(error));
    if (dir === state.root.path) {
      handleRootError(error);
    } else {
      handleDirectoryError(dir, error);
    }
    return { ok: false, changed: false };
  }
}

/**
 * Refresh one directory, coalescing per-directory requests. A change that
 * arrives while a listing is in flight marks the directory dirty and triggers
 * exactly one follow-up list.
 *
 * @param {string} dir
 * @param {{ force?: boolean }} [options]
 * @returns {Promise<{ ok: boolean, changed: boolean }>} whether the listing
 *   succeeded and whether the visible graph changed
 */
async function refreshDirectory(dir, { force = true } = {}) {
  const pending = listingInflight.get(dir);
  if (pending) {
    if (force) listingDirty.add(dir);
    const outcome = await pending;
    return {
      ok: Boolean(outcome?.ok),
      changed: Boolean(outcome?.changed || !outcome?.ok),
    };
  }

  const task = loadListing(dir, {
    force,
    patch: Boolean(state.listings.get(dir)?.loaded),
  });
  listingInflight.set(dir, task);

  let outcome = { ok: false, changed: false };
  try {
    outcome = await task;
  } finally {
    listingInflight.delete(dir);
  }

  if (listingDirty.delete(dir) && state.root) {
    const again = await refreshDirectory(dir, { force: true });
    outcome = { ok: again.ok, changed: again.changed || outcome.changed };
  }
  // A failed listing still changed what the group should show (its note).
  return { ok: outcome.ok, changed: outcome.changed || !outcome.ok };
}

/**
 * Re-list the root and every expanded, unblocked directory after a focus or
 * visibility fallback. Patches in place: pan, zoom, and selection survive and
 * `reloadAfter` is never called.
 *
 * `retryDirs` are directories the caller just unblocked for a permission
 * retry; when all of them load, the stale permission banner is retired.
 */
async function rescanExpanded({ retryDirs = [] } = {}) {
  if (!state.root || document.hidden) return;
  if (state.banner?.kind === "missing") return;
  if (busy || ops?.isBusy()) return;
  const id = state.root.rootId;
  const dirs = [state.root.path];
  for (const dir of [...state.expanded].sort()) {
    if (dir !== state.root.path && !state.blocked.has(dir)) dirs.push(dir);
  }
  for (const dir of retryDirs) {
    if (!state.blocked.has(dir) && !dirs.includes(dir)) dirs.push(dir);
  }

  let changed = false;
  const failed = new Set();
  await mapLimit(dirs, 6, async (dir) => {
    if (!state.root || state.root.rootId !== id) return;
    if (state.blocked.has(dir)) return;
    const outcome = await refreshDirectory(dir, { force: true });
    changed = outcome.changed || changed;
    if (!outcome.ok) failed.add(dir);
  });

  if (!state.root || state.root.rootId !== id) return;
  if (
    retryDirs.length > 0 &&
    retryDirs.every((dir) => !failed.has(dir)) &&
    state.banner?.kind === "permission"
  ) {
    state.banner = null;
  }
  if (!store.state.blocked.has(state.root.path)) {
    state.status = state.banner ? "Folder unavailable" : "Ready";
  }
  if (changed) {
    renderStructure();
    refreshSearchStatus();
  }
  if (state.selected) void loadDetails(state.selected);
  renderChrome();
}

/** Watch exactly the root plus expanded directories that are not blocked. */
function watchedDirs() {
  if (!state.root) return [];
  const dirs = [state.root.path];
  for (const dir of [...state.expanded].sort()) {
    if (dir !== state.root.path && !state.blocked.has(dir)) dirs.push(dir);
  }
  return dirs;
}

/**
 * Tell Rust the new watch set only when the root + expanded signature changed.
 * A failed update clears the signature so the next structural change retries.
 */
function syncWatches(force = false) {
  if (!state.root || !runtimeAvailable) return;
  const id = state.root.rootId;
  const dirs = watchedDirs();
  const signature = `${id}\n${dirs.join("\n")}`;
  if (!force && signature === watchSignature) return;
  watchSignature = signature;
  invoke("watch_dirs", { rootId: id, dirs }).catch(() => {
    if (watchSignature === signature) watchSignature = "";
  });
}

/** Throttled focus/visibility fallback; coalesces bursts of window events. */
function scheduleFocusRescan() {
  if (!state.root || document.hidden) return;
  const now = Date.now();
  if (now - lastFocusRescan < FOCUS_RESCAN_THROTTLE) return;
  lastFocusRescan = now;
  clearTimeout(focusTimer);
  focusTimer = setTimeout(() => {
    focusTimer = 0;
    void rescanExpanded();
  }, FOCUS_RESCAN_DELAY);
}

function onWindowFocus() {
  if (!state.root) return;
  if (grantPending) {
    // Grant Access + a real focus is the only automatic retry path. Keep the
    // pending grant until the renderer can actually re-list, so the retry is
    // not lost while a plan applies or the document is hidden.
    if (document.hidden || busy || ops?.isBusy()) return;
    grantPending = false;
    const retryDirs = [...state.blocked];
    state.blocked = new Set();
    permissionNotices.clear();
    permissionHintCache = null;
    lastFocusRescan = 0;
    clearTimeout(focusTimer);
    focusTimer = 0;
    void rescanExpanded({ retryDirs });
    return;
  }
  scheduleFocusRescan();
}

/**
 * Clamp a persisted numeric preference into its supported range.
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function settingNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/**
 * Deepest level with a loaded listing, counting the root as level 1. Walks the
 * expanded tree from the root rather than trusting parent ids, so a manually
 * expanded branch keeps the count honest and inconsistent fixture data cannot
 * stall a batch.
 */
function deepestLoadedDepth() {
  if (!state.root || !state.listings.has(state.root.path)) return 0;
  let depth = 1;
  let dirs = [state.root.path];
  while (dirs.length > 0 && depth < MAX_LOAD_DEPTH) {
    const next = [];
    for (const dir of dirs) {
      for (const node of store.expandableChildren(dir)) {
        if (!state.expanded.has(node.path) || !state.listings.has(node.path)) continue;
        next.push(node.path);
      }
    }
    if (next.length === 0) break;
    depth += 1;
    dirs = next;
  }
  return depth;
}

/**
 * Directories at one loaded level (level 1 is the root). Only expanded
 * folders are considered, so the frontier never jumps into an unloaded branch.
 * Blocked and errored directories are skipped so a permission prompt is not
 * re-triggered by an automatic batch.
 * @param {number} level
 * @returns {string[]}
 */
function dirsAtLevel(level) {
  if (!state.root || level <= 0) return [];
  let dirs = [state.root.path];
  for (let current = 1; current < level; current += 1) {
    const next = [];
    for (const dir of dirs) {
      if (dir !== state.root.path && !state.expanded.has(dir)) continue;
      for (const node of store.expandableChildren(dir)) {
        if (state.blocked.has(node.path) || node.error) continue;
        next.push(node.path);
      }
    }
    dirs = next;
  }
  return dirs;
}

/** Folders that would be expanded to load one more level. @returns {string[]} */
function frontierFolders() {
  if (!state.root || loadedDepth <= 0) return [];
  const folders = [];
  for (const dir of dirsAtLevel(loadedDepth)) {
    if (state.blocked.has(dir)) continue;
    for (const node of store.expandableChildren(dir)) {
      if (state.blocked.has(node.path) || node.error) continue;
      folders.push(node.path);
    }
  }
  return folders;
}

/** Recompute whether another batch can still add anything. */
function refreshLoadComplete() {
  loadComplete =
    loadedDepth >= MAX_LOAD_DEPTH || frontierFolders().length === 0;
}

function levelCapMessage() {
  return `Stopped at the ${MAX_LOAD_DEPTH}-level safety cap.`;
}

function nodeCapMessage() {
  return `Stopped at the ${MAX_LOAD_NODES.toLocaleString()}-node safety cap.`;
}

/**
 * Expand and list folders level by level until `targetLevel` is loaded or a
 * safety cap stops the batch. Reuses the bounded `mapLimit(8)` path, renders
 * once per level, and never sets the global `busy` flag, so the graph stays
 * interactive while a batch runs.
 * @param {number} targetLevel
 * @param {{ warnAtCap?: boolean }} [options]
 */
async function expandToDepth(targetLevel, { warnAtCap = false } = {}) {
  if (!state.root || loadBusy) return;
  const id = state.root.rootId;
  const requested = Math.max(1, Math.round(Number(targetLevel) || 1));
  const target = Math.min(MAX_LOAD_DEPTH, requested);
  loadWarning = requested > MAX_LOAD_DEPTH ? levelCapMessage() : "";
  if (target <= loadedDepth) {
    if (warnAtCap && loadedDepth >= MAX_LOAD_DEPTH) {
      loadWarning = `Showing the ${MAX_LOAD_DEPTH}-level safety cap.`;
    }
    renderChrome();
    return;
  }

  loadBusy = true;
  renderChrome();
  let nodeCapHit = false;

  try {
    while (state.root && state.root.rootId === id && loadedDepth < target) {
      if (loadedDepth >= MAX_LOAD_DEPTH) {
        loadWarning = levelCapMessage();
        break;
      }
      const folders = [];
      for (const dir of dirsAtLevel(loadedDepth)) {
        if (state.blocked.has(dir)) continue;
        for (const node of store.expandableChildren(dir)) {
          if (state.blocked.has(node.path) || node.error) continue;
          folders.push(node.path);
        }
      }
      if (folders.length === 0) {
        loadComplete = true;
        break;
      }
      if (store.loadedStats().total >= MAX_LOAD_NODES) {
        nodeCapHit = true;
        loadComplete = true;
        break;
      }

      for (const path of folders) {
        store.setExpanded(path, true);
        store.setLoading(path, true);
      }
      state.status = "Scanning…";
      renderStructure();
      await mapLimit(folders, 8, async (path) => {
        if (!state.root || state.root.rootId !== id) return;
        await loadListing(path);
      });
      if (!state.root || state.root.rootId !== id) return;

      loadedDepth = deepestLoadedDepth();
      if (store.loadedStats().total >= MAX_LOAD_NODES) {
        nodeCapHit = true;
        loadComplete = true;
        break;
      }
      state.status = state.banner
        ? "Folder unavailable"
        : loadedDepth < target
          ? "Scanning…"
          : "Ready";
      renderStructure();
    }

    if (state.root && state.root.rootId === id) {
      loadedDepth = deepestLoadedDepth();
      if (nodeCapHit) loadComplete = true;
      else refreshLoadComplete();
      if (nodeCapHit) {
        loadWarning = nodeCapMessage();
      } else if (
        loadedDepth >= MAX_LOAD_DEPTH &&
        (warnAtCap || requested > MAX_LOAD_DEPTH)
      ) {
        loadWarning = warnAtCap
          ? `Showing the ${MAX_LOAD_DEPTH}-level safety cap.`
          : levelCapMessage();
      }
    }
  } finally {
    if (state.root && state.root.rootId === id) {
      loadBusy = false;
      state.status = state.banner ? "Folder unavailable" : "Ready";
      renderStructure();
    }
  }
}

async function loadMoreLevels() {
  if (!state.root || loadBusy || loadedDepth < 1) return;
  const batch = settingNumber(
    state.settings.loadBatchSize,
    DEFAULT_LOAD_BATCH_SIZE,
    1,
    MAX_LOAD_DEPTH,
  );
  await expandToDepth(loadedDepth + batch);
}

async function loadAllLevels() {
  if (!state.root || loadBusy || loadedDepth < 1) return;
  await expandToDepth(MAX_LOAD_DEPTH, { warnAtCap: true });
}

/**
 * Open a root, load its first levels (default 10), and fit the viewport to the
 * focus depth (default levels 1–4).
 * @param {{ rootId: string, path: string, name: string, lastOpenedAt: number }} root
 */
async function activateRoot(root) {
  const previous = state.root;
  // Opening a folder starts a fresh graph: drop any query so the input and
  // match count never describe the previous root.
  if (state.search || document.getElementById("search-input")?.value) {
    clearSearch();
  }
  busy = true;
  ui.setBusy(true);
  state.status = "Loading folder…";
  watchSignature = "";
  permissionHintCache = null;
  permissionNotices.clear();
  permissionDismissed.clear();
  grantPending = false;
  lastFocusRescan = 0;
  clearTimeout(focusTimer);
  focusTimer = 0;
  loadedDepth = 0;
  loadBusy = false;
  loadWarning = "";
  loadComplete = false;
  store.setRoot(root);
  store.setLoading(root.path, true);
  ops?.resetHistory();
  drag?.cancel();
  ui.hideContextMenu();
  graph?.setPlanHighlight(null);
  state.view = "graph";
  ui.setView("graph");
  renderStructure();

  const loaded = (await loadListing(root.path)).ok;
  if (!state.root || state.root.rootId !== root.rootId) {
    busy = false;
    ui.setBusy(false);
    return;
  }
  if (!loaded) {
    state.status = "Folder unavailable";
  } else {
    loadedDepth = 1;
    const depth = settingNumber(
      state.settings.defaultDepth,
      DEFAULT_LOAD_DEPTH,
      1,
      MAX_LOAD_DEPTH,
    );
    state.status = "Scanning…";
    renderStructure();
    await expandToDepth(depth);
  }

  if (!state.root || state.root.rootId !== root.rootId) {
    busy = false;
    ui.setBusy(false);
    return;
  }
  renderStructure({ fit: true });
  busy = false;
  ui.setBusy(false);

  if (previous && previous.rootId !== root.rootId) {
    invoke("close_root", { rootId: previous.rootId }).catch(() => {});
  }
}

async function openViaPicker() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  if (busy) return;
  busy = true;
  ui.setBusy(true);
  try {
    const info = await invoke("pick_folder");
    if (info) {
      await refreshRecents();
      await activateRoot(info);
    }
  } catch (error) {
    toastError(error);
  } finally {
    busy = false;
    ui.setBusy(false);
    renderChrome();
  }
}

/** @param {{ path: string }} entry */
async function openRecent(entry) {
  if (busy) return;
  busy = true;
  ui.setBusy(true);
  try {
    const info = await invoke("open_root", { path: entry.path });
    await refreshRecents();
    await activateRoot(info);
  } catch (error) {
    const friendly = format.friendlyError(error);
    ui.showToast(friendly.message, null, "error");
    await refreshRecents();
    if (state.root) renderChrome();
    else renderWelcomeState();
  } finally {
    busy = false;
    ui.setBusy(false);
    renderChrome();
  }
}

async function closeCurrentRoot() {
  const root = state.root;
  if (!root) return;
  try {
    await invoke("close_root", { rootId: root.rootId });
  } catch {
    // Closing is best-effort; the registry may already be gone.
  }
  store.clearRoot();
  graph?.clear();
  ops?.resetHistory();
  drag?.cancel();
  ui.hideContextMenu();
  graph?.setPlanHighlight(null);
  watchSignature = "";
  permissionHintCache = null;
  permissionNotices.clear();
  permissionDismissed.clear();
  grantPending = false;
  loadedDepth = 0;
  loadBusy = false;
  loadWarning = "";
  loadComplete = false;
  clearTimeout(focusTimer);
  focusTimer = 0;
  state.status = "Ready";
  ui.setSearchStatus("");
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  await refreshRecents();
  renderWelcomeState();
}

/* ------------------------------------------------------------ navigation */

/**
 * Select a row, breadcrumb segment, or nothing.
 * @param {string | null} path
 * @param {{ focus?: boolean, announce?: boolean }} [options]
 */
function selectPath(path, options = {}) {
  if (!path) {
    clearSelection();
    return;
  }

  const node = store.nodeFor(path);
  if (!node) return;

  const unfolded = store.revealMatches([node]);
  store.selectOnly(path);
  if (unfolded) {
    renderStructure();
  } else {
    renderSelection();
  }
  if (options.focus) graph?.focusItem(path);
  if (options.announce) ui.announceSelection(node);
  loadDetails(path);
}

async function loadDetails(path) {
  const token = ++detailsToken;
  if (!state.root) return;
  state.detailsLoading = true;
  renderChrome();

  try {
    const details = await invoke("node_details", {
      rootId: state.root.rootId,
      path,
    });
    if (token !== detailsToken || state.selected !== path) return;
    store.setDetails(details);
  } catch (error) {
    if (token !== detailsToken || state.selected !== path) return;
    store.setDetailsError(format.friendlyError(error).message);
  }
  renderChrome();
}

async function toggleExpand(path, expanded) {
  const node = store.nodeFor(path);
  if (!node || !store.canExpand(node)) return;

  if (!expanded) {
    store.setExpanded(path, false);
    renderStructure();
    return;
  }

  store.setExpanded(path, true);
  const recordLoadedDepth = () => {
    loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
    refreshLoadComplete();
  };
  if (state.listings.get(path)?.loaded) {
    recordLoadedDepth();
    renderStructure();
    return;
  }

  store.setLoading(path, true);
  state.status = "Scanning…";
  renderStructure();
  await loadListing(path);
  recordLoadedDepth();
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
}

async function retryDirectory(path) {
  // An explicit retry is allowed even for a blocked (permission) directory.
  state.blocked.delete(path);
  store.setLoading(path, true);
  renderStructure();
  await loadListing(path, { force: true });
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure();
  if (state.selected) loadDetails(state.selected);
}

/* --------------------------------------------------------------- search */

function searchSet() {
  return new Set(store.searchMatches().map((node) => node.path));
}

function scheduleSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, SEARCH_DEBOUNCE);
}

function applySearch() {
  if (!state.root) return;
  const input = document.getElementById("search-input");
  const query = input?.value.trim() ?? "";
  store.setSearch(query);

  if (!query) {
    ui.setSearchStatus("");
    renderStructure();
    return;
  }

  store.revealMatches(store.searchMatches());
  renderStructure();

  const matches = store.searchMatches();
  if (matches.length > 0) {
    ui.setSearchStatus(String(matches.length));
    graph?.focusPath(matches[0].path);
    selectPath(matches[0].path);
  } else {
    ui.setSearchStatus("0");
  }
}

function refreshSearchStatus() {
  if (!state.search) {
    ui.setSearchStatus("");
    return;
  }
  const matches = store.searchMatches();
  ui.setSearchStatus(matches.length > 0 ? String(matches.length) : "0");
}

function clearSearch() {
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  store.setSearch("");
  ui.setSearchStatus("");
  renderStructure();
}

/* --------------------------------------------------------------- actions */

async function revealSelected() {
  const node = selectedNode();
  if (!node || !state.root) return;
  try {
    await invoke("reveal", { rootId: state.root.rootId, path: node.path });
  } catch (error) {
    toastError(error);
  }
}

async function openSelected() {
  const node = selectedNode();
  if (!node || !state.root) return;
  try {
    await invoke("open_path", { rootId: state.root.rootId, path: node.path });
  } catch (error) {
    toastError(error);
  }
}

async function copySelectedPath() {
  const paths = store.selectedPaths();
  if (paths.length === 0) return;
  const text = paths.join("\n");
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    copyFallback(text);
  }
  ui.showToast(
    paths.length === 1
      ? "Path copied to the clipboard."
      : `${paths.length} paths copied to the clipboard.`,
  );
  ui.announce(
    paths.length === 1
      ? "Path copied to the clipboard"
      : `${paths.length} paths copied to the clipboard`,
  );
}

function copyFallback(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.top = "-1000px";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand("copy");
  } catch {
    // Nothing else to try without the clipboard permission.
  }
  area.remove();
}

/* ----------------------------------------------------------------- theme */

function readTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (THEME_ORDER.includes(stored)) return stored;
  } catch {
    // Storage can be unavailable in a hardened webview.
  }
  return "system";
}

function resolveTheme(theme) {
  if (theme === "system") return themeMedia.matches ? "dark" : "light";
  return theme;
}

function applyTheme(theme, persist = true) {
  state.theme = THEME_ORDER.includes(theme) ? theme : "system";
  state.resolvedTheme = resolveTheme(state.theme);
  document.documentElement.dataset.theme = state.resolvedTheme;
  document.documentElement.classList.toggle("theme-dark", state.resolvedTheme === "dark");
  if (persist) {
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch {
      // Non-fatal: the theme still applies for this session.
    }
  }
  renderChrome();
}

function cycleTheme() {
  const index = THEME_ORDER.indexOf(state.theme);
  applyTheme(THEME_ORDER[(index + 1) % THEME_ORDER.length]);
}

/* --------------------------------------------------------------- errors */

function handleRootError(error) {
  const friendly = format.friendlyError(error);
  if (!state.root) return;
  if (friendly.kind === "permission") {
    ui.announce(friendly.message, { assertive: true });
    state.blocked.add(state.root.path);
    syncWatches();
    state.status = "Folder unavailable";
    void offerPermissionHint(state.root.path, friendly.message);
    return;
  }
  if (
    friendly.kind === "unknown-root" ||
    friendly.kind === "missing" ||
    friendly.kind === "outside"
  ) {
    state.banner = {
      kind: "missing",
      message:
        "This folder is no longer available. Locate it again, or close it to pick another.",
    };
    state.status = "Folder unavailable";
    ui.showBanner(state.banner, {
      onLocate: () => openViaPicker(),
      onClose: () => closeCurrentRoot(),
    });
    renderChrome();
    ui.announce(state.banner.message, { assertive: true });
    return;
  }
  ui.showToast(friendly.message, null, "error");
  ui.announce(friendly.message, { assertive: true });
}

/** A non-root directory failed; pause automatic rescans and offer TCC help. */
function handleDirectoryError(dir, error) {
  const friendly = format.friendlyError(error);
  if (friendly.kind !== "permission" || !state.root) return;
  state.blocked.add(dir);
  syncWatches();
  void offerPermissionHint(dir, friendly.message);
}

async function requestPermissionHint() {
  const id = rootId();
  if (!id) return null;
  if (permissionHintCache && permissionHintCache.rootId === id) {
    return permissionHintCache.hint;
  }
  try {
    const hint = await invoke("permission_hint", { rootId: id });
    permissionHintCache = { rootId: id, hint: hint ?? null };
    return hint ?? null;
  } catch {
    return null;
  }
}

/**
 * Show the macOS Files-and-Folders hint once per area. Non-TCC permission
 * failures keep the existing toast.
 */
async function offerPermissionHint(dir, fallbackMessage) {
  const hint = await requestPermissionHint();
  if (!hint) {
    ui.showToast(fallbackMessage, null, "error");
    return;
  }
  if (permissionDismissed.has(hint.area) || permissionNotices.has(hint.area)) {
    return;
  }
  permissionNotices.add(hint.area);
  state.banner = {
    kind: "permission",
    area: hint.area,
    message: hint.message,
    actions: [
      {
        label: "Grant Access",
        primary: true,
        onClick: () => grantAccess(hint),
      },
      { label: "Dismiss", onClick: () => dismissPermission(hint) },
    ],
  };
  state.status = "Folder unavailable";
  renderChrome();
}

async function grantAccess(hint) {
  try {
    await invoke("open_privacy_settings");
  } catch (error) {
    toastError(error);
    return;
  }
  grantPending = true;
  state.banner = {
    kind: "permission",
    area: hint.area,
    message:
      "Grant FoldGraph access in System Settings, then click back into this window. FoldGraph retries once.",
    actions: [
      {
        label: "Dismiss",
        onClick: () => {
          state.banner = null;
          renderChrome();
        },
      },
    ],
  };
  renderChrome();
}

function dismissPermission(hint) {
  if (hint?.area) permissionDismissed.add(hint.area);
  state.banner = null;
  renderChrome();
}

function toastError(error) {
  const friendly = format.friendlyError(error);
  if (
    state.root &&
    (friendly.kind === "unknown-root" ||
      (friendly.kind === "missing" && state.selected === state.root.path))
  ) {
    handleRootError(error);
    return;
  }
  ui.showToast(friendly.message, null, "error");
  ui.announce(friendly.message, { assertive: true });
}

/** Open the read-only journal sheet for the whole app. */
function openJournal() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  ui.showJournalSheet({ load: () => ops.journal() });
}

/* ----------------------------------------------------------------- events */

function wireEvents() {
  document.getElementById("btn-sidebar")?.addEventListener("click", () => {
    const app = document.getElementById("app");
    const hidden = app.dataset.sidebar === "hidden";
    app.dataset.sidebar = hidden ? "visible" : "hidden";
  });

  document.getElementById("btn-open")?.addEventListener("click", openViaPicker);
  document
    .getElementById("btn-open-welcome")
    ?.addEventListener("click", openViaPicker);

  document.getElementById("btn-files")?.addEventListener("click", () => {
    void updateAppSettings(
      { showFiles: !state.settings.showFiles },
      { rerender: true },
    );
  });

  document.getElementById("btn-hidden")?.addEventListener("click", () => {
    void updateAppSettings(
      { showHidden: !state.settings.showHidden },
      { rerender: true },
    );
  });

  document
    .getElementById("btn-settings")
    ?.addEventListener("click", () => void openSettingsSheet());

  document.getElementById("btn-theme")?.addEventListener("click", cycleTheme);

  document.getElementById("btn-inspector")?.addEventListener("click", () => {
    ui.showInspector(!ui.isInspectorOpen());
    renderChrome();
  });
  document
    .getElementById("btn-close-inspector")
    ?.addEventListener("click", () => {
      ui.showInspector(false);
      renderChrome();
    });

  document.getElementById("search-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
  });
  document
    .getElementById("search-input")
    ?.addEventListener("input", scheduleSearch);

  document
    .getElementById("btn-zoom-in")
    ?.addEventListener("click", () => graph?.zoomBy(1.2));
  document
    .getElementById("btn-zoom-out")
    ?.addEventListener("click", () => graph?.zoomBy(1 / 1.2));
  document.getElementById("btn-fit")?.addEventListener("click", () => graph?.fit());
  document
    .getElementById("btn-load-more")
    ?.addEventListener("click", () => void loadMoreLevels());
  document
    .getElementById("btn-load-all")
    ?.addEventListener("click", () => void loadAllLevels());

  document.getElementById("btn-reveal")?.addEventListener("click", revealSelected);
  document
    .getElementById("btn-open-item")
    ?.addEventListener("click", openSelected);
  document.getElementById("btn-copy")?.addEventListener("click", copySelectedPath);
  document.getElementById("btn-undo")?.addEventListener("click", () => ops?.undo());
  document.getElementById("btn-redo")?.addEventListener("click", () => ops?.redo());
  document
    .getElementById("btn-journal")
    ?.addEventListener("click", () => openJournal());

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("focus", onWindowFocus);
  document.addEventListener("focusin", syncMenuState);
  document.addEventListener("focusout", () => setTimeout(syncMenuState, 0));
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) onWindowFocus();
  });
  window.addEventListener("unhandledrejection", (event) => {
    event.preventDefault();
    toastError(event.reason);
  });
  themeMedia.addEventListener("change", () => {
    if (state.theme === "system") applyTheme("system", false);
  });
}

function onKeyDown(event) {
  const meta = event.metaKey || event.ctrlKey;
  const target = event.target;
  const typing = isTypingTarget(target);
  const onGraphFold =
    target instanceof HTMLElement &&
    Boolean(target.closest(".dir-group__fold"));
  const onControl =
    target instanceof HTMLElement &&
    Boolean(target.closest("button, a, input, select, textarea"));
  const key = event.key.toLowerCase();

  if (event.key === "Escape") {
    if (modalOpen() || state.editing) return;
    if (document.getElementById("context-menu")?.hidden === false) {
      ui.hideContextMenu();
      return;
    }
    if (typing) return;
    if (state.search) {
      clearSearch();
      document.getElementById("search-input")?.blur();
      return;
    }
    if (ui.isInspectorOpen()) {
      ui.showInspector(false);
      renderChrome();
      return;
    }
    if (state.selection.size > 0 || state.selected) clearSelection();
    return;
  }

  if (modalOpen() || typing || state.editing) return;
  if (document.getElementById("context-menu")?.hidden === false) return;

  if (event.key === "F10" && event.shiftKey) {
    event.preventDefault();
    const path = activeTreePath() ?? state.selected;
    if (!path) return;
    const element = focusDomForPath(path);
    const rect = element?.getBoundingClientRect?.() ?? {
      left: window.innerWidth / 2,
      top: window.innerHeight / 2,
      bottom: window.innerHeight / 2,
    };
    openContextMenu(path, {
      clientX: rect.left + 16,
      clientY: rect.bottom,
    });
    return;
  }

  // Menu accelerator equivalents. The native menu still owns the label and
  // fires these too; dispatchMenuAction collapses the pair.
  if (meta && !event.shiftKey && key === "z") {
    event.preventDefault();
    dispatchMenuAction("edit.undo", "keyboard");
    return;
  }
  if (
    (meta && event.shiftKey && key === "z") ||
    (event.ctrlKey && !event.metaKey && !event.shiftKey && key === "y")
  ) {
    event.preventDefault();
    dispatchMenuAction("edit.redo", "keyboard");
    return;
  }
  if (meta && event.shiftKey && key === "n") {
    event.preventDefault();
    dispatchMenuAction("file.newFolder", "keyboard");
    return;
  }
  if (meta && event.key === "0") {
    event.preventDefault();
    dispatchMenuAction("view.fit", "keyboard");
    return;
  }
  if (meta && key === "o") {
    event.preventDefault();
    dispatchMenuAction("file.open", "keyboard");
    return;
  }
  if (meta && key === ",") {
    event.preventDefault();
    dispatchMenuAction("app.settings", "keyboard");
    return;
  }
  if (meta && key === "f") {
    event.preventDefault();
    document.getElementById("search-input")?.focus();
    return;
  }
  if (meta && key === "i") {
    event.preventDefault();
    dispatchMenuAction("view.inspector", "keyboard");
    return;
  }
  if (meta && (event.key === "Backspace" || event.key === "Delete")) {
    event.preventDefault();
    dispatchMenuAction("edit.trash", "keyboard");
    return;
  }
  if (meta && event.key === "ArrowUp") {
    event.preventDefault();
    dispatchMenuAction(event.shiftKey ? "go.root" : "go.up", "keyboard");
    return;
  }
  if (meta && event.key === "ArrowDown") {
    event.preventDefault();
    if (state.selected) void openSelected();
    return;
  }
  if (event.key === "F2") {
    event.preventDefault();
    dispatchMenuAction("edit.rename", "keyboard");
    return;
  }

  // A focused toolbar control owns Enter and Space; only the graph rows and
  // the background use navigation keys. Accelerators above still apply. A
  // graph fold button is part of the tree, so arrow keys navigate from its
  // group row even while the button itself holds focus.
  if (onControl && !(onGraphFold && event.key.startsWith("Arrow"))) return;

  if (event.key === "Enter") {
    if (event.location === 3 || meta) {
      event.preventDefault();
      if (state.selected) void openSelected();
      return;
    }
    if (state.selected) {
      event.preventDefault();
      startRename(activeTreePath() ?? state.selected);
    }
    return;
  }

  if (event.key === " ") {
    event.preventDefault();
    openInspectorPreview();
    return;
  }

  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveTreeFocus(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveTreeFocus(-1);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    collapseTreeItem();
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    expandTreeItem();
    return;
  }
  if (event.key === "Home") {
    event.preventDefault();
    focusTreeBoundary("first");
    return;
  }
  if (event.key === "End") {
    event.preventDefault();
    focusTreeBoundary("last");
  }
}

/* --------------------------------------------------------------- helpers */

/**
 * Run an async task over items with bounded concurrency.
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {(item: T) => Promise<void>} task
 */
async function mapLimit(items, limit, task) {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        await task(items[index]);
      }
    },
  );
  await Promise.all(workers);
}

/*
 * Console helper: the pure layout function and the live store are inspectable
 * from the webview devtools without adding a second data path.
 */
window.foldgraph = {
  state,
  store,
  get graph() {
    return graph;
  },
  tree: () => store.buildTree(),
};

boot();
