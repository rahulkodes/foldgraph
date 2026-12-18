/**
 * Boot, events, and the explicit render loop.
 *
 * Every filesystem fact comes from a Tauri command. This module decides what
 * to rebuild (structure) and what to update in place (selection, search,
 * pan/zoom), so typing in the search field never loses focus.
 */

import {
  FOCUS_CAMERA_DURATION,
  createGraphView,
  STRUCTURE_CAMERA_DURATION,
} from "./graph.js";
import { createDragController } from "./drag.js";
import { createMinimapController } from "./minimap.js";
import { createOperations } from "./ops.js";
import { createPalette } from "./palette.js";
import * as format from "./format.js";
import * as insight from "./insight.js";
import * as shortcuts from "./shortcuts.js";
import * as store from "./store.js";
import * as ui from "./ui.js";

const THEME_KEY = "foldgraph.theme";
const THEME_ORDER = ["light", "dark", "system"];
const SEARCH_DEBOUNCE = 200;

/** Camera move to a search match. */
const SEARCH_CAMERA_DURATION = 350;
/** Directory listings loaded at once while revealing a match chain. */
const SEARCH_REVEAL_CONCURRENCY = 4;

/** Auto-expansion safety caps. Shared with the HUD renderer. */
const MAX_LOAD_DEPTH = 20;
const MAX_LOAD_NODES = 10_000;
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
let searchGeneration = 0;
let runtimeAvailable = false;
let historyState = { canUndo: false, canRedo: false };
let menuSyncTimer = 0;
/** Fresh profiles show the coach tips once after their first root open. */
let profileFresh = false;
let tipsShownThisSession = false;
let coachTipIndex = 0;
let watchSignature = "";
let focusTimer = 0;
let lastFocusRescan = 0;
let grantPending = false;

/**
 * Preview-owner signature of the structure currently rendered in the DOM.
 * Pointer-down preselect changes the store before `click` runs, so selection
 * disclosure must compare against what was last *rendered*, not against the
 * store's current signature (RKS-157).
 */
let renderedPreviewSignature = "";

/** Dev-only perf HUD (RKS-156): off unless `?perf=1` or toggled in devtools. */
let perfHudEnabled =
  new URLSearchParams(window.location.search).get("perf") === "1";
let perfHudTimer = 0;

function updatePerfHud() {
  if (!perfHudEnabled || !graph) return;
  const stats = graph.getPerfStats?.();
  if (stats) ui.renderPerfHud(stats);
}

/** Enable/disable the dev perf HUD; updates are throttled to ≤ 4 Hz. */
function setPerfHud(enabled) {
  perfHudEnabled = Boolean(enabled);
  if (perfHudEnabled) {
    updatePerfHud();
    if (!perfHudTimer) perfHudTimer = setInterval(updatePerfHud, 250);
  } else {
    if (perfHudTimer) {
      clearInterval(perfHudTimer);
      perfHudTimer = 0;
    }
    ui.removePerfHud();
  }
  return perfHudEnabled;
}

/** Navigation layer: minimap, HUD, command palette. */
let palette = null;
let minimap = null;
let navigationResizeObserver = null;
let lastHudKey = "";
let lastMinimapKey = "";
let paletteIndexCache = { key: "", places: null };
let paletteRootRevision = 0;
const MAX_PALETTE_PLACES_INDEX = 5000;
const MINIMAP_MIN_CANVAS_WIDTH = 640;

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

/** One active renderer size job (folder calculation or largest-items scan). */
let sizeJob = null;
let sizeJobSeq = 0;
let sizeProgress = null;
let sizeError = null;
let largest = createLargestState();

function createLargestState() {
  return {
    open: false,
    status: "idle",
    jobId: null,
    progress: null,
    result: null,
    error: "",
    showAll: false,
  };
}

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

/**
 * Label toolbar controls with their real keyboard shortcuts from the shared
 * registry (`aria-keyshortcuts` uses WAI-ARIA key names: Meta+Z, Control+Z…).
 */
function applyToolbarShortcuts() {
  const registry = shortcuts.getShortcutRegistry();
  if (!registry) return;
  const platform = ui.platformKey();
  const mapping = {
    "btn-open": "file.open",
    "btn-undo": "edit.undo",
    "btn-redo": "edit.redo",
    "btn-settings": "app.settings",
    "search-input": "search.focus",
    "btn-inspector": "view.inspector",
    "btn-files": "view.showFiles",
    "btn-hidden": "view.showHidden",
    "btn-fit": "view.fit",
    "btn-fit-selection": "view.fitSelection",
    "btn-zoom-in": "view.zoomIn",
    "btn-zoom-out": "view.zoomOut",
    "btn-minimap-toggle": "view.toggleMinimap",
    "palette-input": "view.commandPalette",
  };
  for (const [elementId, actionId] of Object.entries(mapping)) {
    const element = document.getElementById(elementId);
    const value = shortcuts.ariaKeyShortcutsForAction(registry, actionId, platform);
    if (element && value) element.setAttribute("aria-keyshortcuts", value);
  }
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  runtimeAvailable = typeof window.__TAURI__?.core?.invoke === "function";
  document.documentElement.dataset.platform = ui.platformKey();
  ui.hydrateIcons();
  ui.renderInspectorActions();
  try {
    await shortcuts.loadShortcutRegistry();
  } catch {
    // The DOM's legacy accelerators still work without the shared registry.
  }
  applyToolbarShortcuts();
  createGraph();
  if (perfHudEnabled) setPerfHud(true);
  createNavigation();
  createFileManagement();
  wireEvents();
  applyTheme(readTheme(), false);
  await loadSettings();
  applySettings();
  profileFresh =
    state.settings.firstRunComplete === false &&
    state.settings.tipsComplete !== true;

  renderChrome();
  renderWelcomeState();
  syncNavigationChrome(true);
  void listenExternalDrag();
  void listenFsChanges();
  void listenSizeProgress();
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
      renderWelcomeState({ focus: true });
    }
  } catch (error) {
    renderWelcomeState({ focus: true });
    if (runtimeAvailable) toastError(error);
  }

  state.status = "Ready";
  renderChrome();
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
    onSelect: (path, event, context) => handleRowSelect(path, event, context),
    onToggleExpand: (path, expanded) => toggleExpand(path, expanded),
    onToggleFold: (path) => {
      if (store.isFolded(path)) {
        finishUnfold(path);
      } else {
        finishCollapse(path, () => store.toggleFolded(path), {
          animate: true,
          anchorPath: path,
        });
      }
      // The toggle rebuilt the tree, so the fold button is detached and focus
      // would fall back to the stale selection. Return it to the group row so
      // the tree keys keep working after a fold/unfold.
      graph?.focusItem(path, { moveCamera: false });
    },
    onRetry: (path) => retryDirectory(path),
    onLoadAll: (path) => loadAllHeavy(path),
    onCalculateSize: (path) => void calculateSize(path),
    onNewFolder: (path) => void startNewFolderIn(path),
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
    onCameraChange: () => syncNavigationChrome(),
    onSceneChange: () => syncNavigationChrome(),
  });
}

/* ---------------------------------------------------------- navigation UI */

function createNavigation() {
  const paletteLayer = document.getElementById("palette-layer");
  const paletteInput = document.getElementById("palette-input");
  const paletteResults = document.getElementById("palette-results");
  if (paletteLayer && paletteInput && paletteResults) {
    palette = createPalette({
      layer: paletteLayer,
      input: paletteInput,
      results: paletteResults,
      onRun: (item) => runPaletteItem(item),
      onClose: () => {
        ui.syncOverlayClass();
        syncMenuState();
      },
    });
  }

  const minimapPanel = document.getElementById("minimap");
  const minimapCanvas = document.getElementById("minimap-canvas");
  if (minimapPanel && minimapCanvas) {
    minimap = createMinimapController({
      panel: minimapPanel,
      canvas: minimapCanvas,
      getSnapshot: () => {
        if (!graph) return null;
        const layout = graph.getLayout();
        const viewport = document.getElementById("viewport");
        const selection = new Set();
        for (const path of state.selection) {
          selection.add(path);
          const owner = ownerCardOf(path);
          if (owner) selection.add(owner);
        }
        const matches = new Set();
        for (const path of state.root ? searchSet() : []) {
          matches.add(path);
          const owner = ownerCardOf(path);
          if (owner) matches.add(owner);
        }
        const current = store.currentSearchMatch()?.path ?? null;
        return {
          bounds: {
            x: layout.minX ?? 0,
            y: layout.minY ?? 0,
            width: layout.width,
            height: layout.height,
          },
          groups: layout.groups,
          selection,
          primary: state.selected,
          matches,
          currentMatch: current ? ownerCardOf(current) : null,
          camera: graph.getCamera(),
          viewport: {
            width: viewport?.clientWidth ?? 0,
            height: viewport?.clientHeight ?? 0,
          },
        };
      },
      onJump: (worldPoint, { animate }) => {
        if (!graph || !state.root) return;
        graph.centerOnWorldPoint(worldPoint, { animate, duration: 200 });
      },
    });
  }

  const viewport = document.getElementById("viewport");
  if (viewport && typeof ResizeObserver === "function") {
    navigationResizeObserver = new ResizeObserver(() => {
      syncNavigationChrome(true);
    });
    navigationResizeObserver.observe(viewport);
  } else {
    window.addEventListener("resize", () => syncNavigationChrome(true));
  }
}

/** The tri-state minimap preference resolved against the current graph size. */
function effectiveMinimapVisibility() {
  const preference = state.settings.minimapVisible;
  if (preference === true || preference === false) return preference;
  return (graph?.getLayout()?.groups?.length ?? 0) > 20;
}

function minimapCanvasWideEnough() {
  const viewport = document.getElementById("viewport");
  return (viewport?.clientWidth ?? 0) >= MINIMAP_MIN_CANVAS_WIDTH;
}

/**
 * Keep the HUD and minimap chrome in sync with selection, layout, and camera.
 * Cheap on camera frames: DOM state only changes when a signature flips.
 */
function syncNavigationChrome(force = false) {
  const root = state.root;
  const layout = graph?.getLayout?.();
  const hasLayout = Boolean(layout && layout.groups.length > 0);
  const recenterVisible = Boolean(
    root &&
      hasLayout &&
      graph &&
      !graph.isPathInViewport(root.path, { preferGroup: true }),
  );
  const hudKey = `${Boolean(root)}|${state.selection.size > 0}|${recenterVisible}`;
  if (force || hudKey !== lastHudKey) {
    lastHudKey = hudKey;
    ui.renderNavigationHud({
      hasRoot: Boolean(root),
      hasSelection: state.selection.size > 0,
      recenterVisible,
    });
  }
  const shellVisible = Boolean(root) && minimapCanvasWideEnough();
  const panelVisible = shellVisible && effectiveMinimapVisibility();
  const minimapKey = `${shellVisible}|${panelVisible}`;
  if (force || minimapKey !== lastMinimapKey) {
    lastMinimapKey = minimapKey;
    ui.renderMinimap({
      shellVisible,
      panelVisible,
      pressed: panelVisible,
    });
    if (panelVisible) minimap?.invalidate({ immediate: true });
  } else if (panelVisible) {
    minimap?.invalidate();
  }
}

function toggleMinimap() {
  if (!state.root) return;
  void updateAppSettings({ minimapVisible: !effectiveMinimapVisibility() });
}

function openCommandPalette() {
  if (!palette || palette.isOpen()) return;
  palette.open(buildPaletteIndex());
  ui.syncOverlayClass();
}

function openShortcutSheet() {
  const registry = shortcuts.getShortcutRegistry();
  if (!registry) return;
  ui.showShortcutSheet({ registry, platform: ui.platformKey() });
}

function paletteIndexKey() {
  if (!state.root) return "none";
  return [
    state.root.rootId,
    state.root.path,
    paletteRootRevision,
    state.nodes.size,
    state.listings.size,
    state.filters.showFiles ? "f" : "-",
    state.filters.showHidden ? "h" : "-",
  ].join("|");
}

function buildPlaceIndex() {
  if (!state.root) return [];
  const key = paletteIndexKey();
  if (paletteIndexCache.key === key && paletteIndexCache.places) {
    return paletteIndexCache.places;
  }
  const rootPath = state.root.path;
  const places = [];
  const rootNode = store.rootNode();
  if (rootNode) {
    places.push({
      path: rootPath,
      name: rootNode.name,
      pathLabel: rootNode.name,
      kind: "folder",
    });
  }
  store.walkLoaded((node) => {
    if (places.length >= MAX_PALETTE_PLACES_INDEX) return;
    const segments = format.pathSegments(node.path, rootPath);
    const relative = segments
      .slice(1)
      .map((segment) => segment.name)
      .join(" / ");
    places.push({
      path: node.path,
      name: node.name,
      pathLabel: relative || node.path,
      kind: node.kind,
    });
  });
  paletteIndexCache = { key, places };
  return places;
}

function paletteActionAvailability(entry, menuState) {
  const root = state.root;
  const selectedCount = state.selection.size;
  const selectedPaths = store.selectedPaths();
  const node = state.selected ? store.nodeFor(state.selected) : null;
  switch (entry.precondition) {
    case "hasRoot":
      return root
        ? { disabled: false, reason: "" }
        : { disabled: true, reason: "Open a folder first" };
    case "selection":
      if (selectedCount > 0 && root) return { disabled: false, reason: "" };
      return {
        disabled: true,
        reason: root ? "Select an item first" : "Open a folder first",
      };
    case "rename": {
      if (!root) return { disabled: true, reason: "Open a folder first" };
      const isRoot = Boolean(node && node.path === root.path);
      const canRename = Boolean(node && !isRoot && selectedPaths.length === 1);
      return {
        disabled: !canRename,
        reason: canRename
          ? ""
          : isRoot
            ? "The open folder can’t be renamed"
            : selectedPaths.length > 1
              ? "Select one item to rename"
              : "Select a file or folder to rename",
      };
    }
    case "trash": {
      if (!root) return { disabled: true, reason: "Open a folder first" };
      const includesRoot = selectedPaths.includes(root.path);
      const canTrash = selectedCount > 0 && !includesRoot;
      return {
        disabled: !canTrash,
        reason: canTrash
          ? ""
          : includesRoot
            ? "The open folder can’t be moved to Trash"
            : "Select an item to move to Trash",
      };
    }
    case "undo":
      return historyState.canUndo
        ? { disabled: false, reason: "" }
        : { disabled: true, reason: "Nothing to undo" };
    case "redo":
      return historyState.canRedo
        ? { disabled: false, reason: "" }
        : { disabled: true, reason: "Nothing to redo" };
    case "goUp":
      return menuState.canGoUp
        ? { disabled: false, reason: "" }
        : { disabled: true, reason: "Already at the top folder" };
    case "goRoot":
      return menuState.canGoRoot
        ? { disabled: false, reason: "" }
        : { disabled: true, reason: "Already at the root folder" };
    default:
      return { disabled: false, reason: "" };
  }
}

function buildPaletteIndex() {
  const menuState = currentMenuState({ ignoreTyping: true });
  const registry = shortcuts.getShortcutRegistry();
  const platform = ui.platformKey();
  const actions = shortcuts.paletteActions(registry).map((entry) => {
    const availability = paletteActionAvailability(entry, menuState);
    return {
      id: entry.id,
      label: shortcuts.paletteLabel(entry),
      aliases: entry.aliases ?? [],
      shortcut: shortcuts.formatAccelerator(entry.accelerator, platform),
      top: Boolean(entry.paletteTop),
      disabled: availability.disabled,
      reason: availability.reason,
    };
  });
  const recents = state.recents.slice(0, 10).map((entry) => ({
    path: entry.path,
    name: entry.name || format.baseName(entry.path),
    pathLabel: entry.path,
  }));
  return { places: buildPlaceIndex(), actions, recents };
}

function runPaletteItem(item) {
  if (!item) return;
  if (item.type === "action") {
    dispatchMenuAction(item.id, "palette");
    return;
  }
  if (item.type === "place") {
    void revealPalettePlace(item.path);
    return;
  }
  if (item.type === "recent") {
    void openRecent({ path: item.path, name: item.name ?? "" });
  }
}

async function revealPalettePlace(path) {
  const root = state.root;
  if (!root) return;
  const id = root.rootId;
  if (!store.nodeFor(path)) return;
  const chain = format
    .pathSegments(path, root.path)
    .slice(0, -1)
    .map((segment) => segment.path);
  for (const dir of chain) {
    if (!state.root || state.root.rootId !== id) return;
    if (state.listings.get(dir)?.loaded) continue;
    const outcome = await loadListing(dir);
    if (!outcome.ok) return;
  }
  if (!state.root || state.root.rootId !== id) return;
  loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
  refreshLoadComplete();
  selectPath(path, { focus: true, announce: true });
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
    onDragStateChange: (dragState) => graph?.setDragState?.(dragState),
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
  if (store.isHeavyGuarded(dir)) return;
  const removedSizes = invalidateSizesFor(dir);
  void refreshDirectory(dir, { force: true }).then(({ changed }) => {
    if (!state.root || state.root.rootId !== payload.rootId) return;
    if (changed) {
      loadedDepth = deepestLoadedDepth();
      refreshLoadComplete();
      renderStructure();
      refreshSearchStatus();
      if (state.selected) void loadDetails(state.selected);
    } else if (removedSizes.length > 0) {
      renderStructure();
      if (state.selected) void loadDetails(state.selected);
    }
  });
}

/* -------------------------------------------------------------- sizes/insight */

async function listenSizeProgress() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;
  try {
    await listen("size-progress", (event) => {
      handleSizeProgress(event?.payload);
    });
  } catch {
    // Progress is best-effort; the final result still lands when the job ends.
  }
}

function handleSizeProgress(payload) {
  if (!payload || !sizeJob) return;
  if (payload.jobId !== sizeJob.jobId) return;
  if (!state.root || state.root.rootId !== sizeJob.rootId) return;
  sizeProgress = {
    done: Number(payload.done) || 0,
    totalBytes: Number(payload.totalBytes) || 0,
  };
  if (sizeJob.kind === "largest") {
    largest.progress = sizeProgress;
  }
  // Update only the progress line so the Cancel control keeps its DOM
  // identity, keyboard focus, and pointer target while events stream in.
  ui.renderSizeProgress({
    kind: sizeJob.kind,
    jobId: sizeJob.jobId,
    progress: sizeProgress,
  });
}

function nextSizeJobId() {
  sizeJobSeq += 1;
  return `size-${sizeJobSeq}-${Date.now()}`;
}

function cancelBackendSizeJob(jobId) {
  if (!jobId || !runtimeAvailable) return;
  invoke("cancel_size_job", { jobId }).catch(() => {});
}

/** Cancel whatever size job is active, clearing local progress and errors. */
function supersedeSizeJob() {
  const active = sizeJob;
  if (!active) return;
  sizeJob = null;
  sizeProgress = null;
  sizeError = null;
  cancelBackendSizeJob(active.jobId);
  if (active.kind === "largest" && largest.open) {
    largest.status = "cancelled";
    largest.jobId = null;
    largest.progress = null;
  }
}

/** Drop cached sizes affected by a change, cancelling jobs that would stale. */
function invalidateSizesFor(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (list.length === 0) return [];
  const removed = store.invalidateSizes(list);
  if (sizeJob) {
    const activePath = sizeJob.kind === "largest" ? state.root?.path : sizeJob.path;
    if (activePath && list.some((path) => insight.pathsOverlap(activePath, path))) {
      const active = sizeJob;
      sizeJob = null;
      sizeProgress = null;
      cancelBackendSizeJob(active.jobId);
      if (active.kind === "largest" && largest.open) {
        largest.status = "cancelled";
        largest.jobId = null;
        largest.progress = null;
      }
    }
  }
  if (sizeError && list.some((path) => insight.pathsOverlap(sizeError.path, path))) {
    sizeError = null;
  }
  if (
    largest.open &&
    state.root &&
    list.some((path) => insight.pathsOverlap(state.root.path, path))
  ) {
    Object.assign(largest, createLargestState(), { open: true, status: "idle" });
  }
  return removed;
}

/** Cancel the active job from an explicit Cancel button (inspector or panel). */
function cancelActiveSizeJob() {
  if (!sizeJob) return;
  const active = sizeJob;
  sizeJob = null;
  sizeProgress = null;
  cancelBackendSizeJob(active.jobId);
  if (active.kind === "largest" && largest.open) {
    largest.status = "cancelled";
    largest.jobId = null;
    largest.progress = null;
  }
  renderChrome();
  ui.announce("Size calculation cancelled");
}

function resetInsightState() {
  if (sizeJob) {
    cancelBackendSizeJob(sizeJob.jobId);
    sizeJob = null;
  }
  sizeProgress = null;
  sizeError = null;
  largest = createLargestState();
}

async function calculateSize(path) {
  const root = state.root;
  const node = path ? store.nodeFor(path) : null;
  if (!root || !node || node.kind !== "folder") return;
  const rootId = root.rootId;
  const includeHeavy = Boolean(node.heavy);
  supersedeSizeJob();
  const jobId = nextSizeJobId();
  sizeJob = { jobId, kind: "folder", path, rootId, includeHeavy };
  sizeProgress = { done: 0, totalBytes: 0 };
  sizeError = null;
  renderChrome();

  try {
    const result = await invoke("tree_sizes", {
      rootId,
      paths: [path],
      maxNodes: insight.SIZE_MAX_NODES,
      maxDepth: insight.SIZE_MAX_DEPTH,
      includeHeavy,
      jobId,
    });
    if (!sizeJob || sizeJob.jobId !== jobId || state.root?.rootId !== rootId) return;
    const sizes = Array.isArray(result?.sizes) ? result.sizes : [];
    const info = sizes.find((entry) => entry.path === path) ?? sizes[0] ?? null;
    if (info) {
      store.setSizeInfo(path, { ...info, path });
    }
    sizeJob = null;
    sizeProgress = null;
    renderStructure();
  } catch (error) {
    if (!sizeJob || sizeJob.jobId !== jobId) return;
    const message = String(error?.message ?? error ?? "");
    sizeJob = null;
    sizeProgress = null;
    if (/cancelled/i.test(message)) {
      ui.announce("Size calculation cancelled");
      renderChrome();
      return;
    }
    sizeError = { path, message: format.friendlyError(error).message };
    renderChrome();
  }
}

function toggleLargestPanel() {
  if (!state.root) return;
  if (largest.open) closeLargestPanel();
  else openLargestPanel();
}

function openLargestPanel() {
  if (!state.root) return;
  largest.open = true;
  void startLargestScan();
}

function closeLargestPanel() {
  if (sizeJob?.kind === "largest") {
    const active = sizeJob;
    sizeJob = null;
    sizeProgress = null;
    cancelBackendSizeJob(active.jobId);
  }
  largest = createLargestState();
  renderChrome();
}

async function startLargestScan() {
  const root = state.root;
  if (!root) return;
  const rootId = root.rootId;
  const path = root.path;
  supersedeSizeJob();
  const jobId = nextSizeJobId();
  sizeJob = { jobId, kind: "largest", path, rootId };
  sizeProgress = { done: 0, totalBytes: 0 };
  sizeError = null;
  largest = {
    ...createLargestState(),
    open: true,
    status: "running",
    jobId,
    progress: { done: 0, totalBytes: 0 },
  };
  renderChrome();

  try {
    const result = await invoke("largest_items", {
      rootId,
      path,
      limit: insight.LARGEST_LIMIT,
      maxNodes: insight.SIZE_MAX_NODES,
      maxDepth: insight.SIZE_MAX_DEPTH,
      includeHeavy: false,
      jobId,
    });
    if (!sizeJob || sizeJob.jobId !== jobId || state.root?.rootId !== rootId) return;
    store.setSizeInfo(path, {
      path,
      bytes: Number(result?.totalBytes) || 0,
      files: Number(result?.files) || 0,
      folders: Number(result?.folders) || 0,
      errors: Number(result?.errors) || 0,
      partial: Boolean(result?.partial),
      capped: Boolean(result?.capped),
      skippedHeavy: Boolean(result?.skippedHeavy),
    });
    sizeJob = null;
    sizeProgress = null;
    largest.status = "done";
    largest.jobId = null;
    largest.progress = null;
    largest.result = result ?? {
      path,
      totalBytes: 0,
      files: 0,
      folders: 0,
      errors: 0,
      partial: false,
      capped: false,
      skippedHeavy: false,
      entries: [],
    };
    renderStructure();
  } catch (error) {
    if (!sizeJob || sizeJob.jobId !== jobId) return;
    const message = String(error?.message ?? error ?? "");
    sizeJob = null;
    sizeProgress = null;
    if (/cancelled/i.test(message)) {
      if (largest.open) {
        largest.status = "cancelled";
        largest.jobId = null;
        largest.progress = null;
      }
      renderChrome();
      return;
    }
    if (largest.open) {
      largest.status = "error";
      largest.error = format.friendlyError(error).message;
      largest.jobId = null;
      largest.progress = null;
    }
    renderChrome();
  }
}

/**
 * Reveal one largest-items entry by loading its ancestor chain, expanding and
 * unfolding as needed, then selecting it. A leaf hidden past the 500-entry
 * listing page falls back to the deepest loaded ancestor with a toast.
 */
async function revealInsightItem(path) {
  const root = state.root;
  if (!root || !path) return;
  const id = root.rootId;
  const segments = format.pathSegments(path, root.path);
  if (!segments.some((segment) => segment.path === path)) return;
  const chain = segments.slice(0, -1).map((segment) => segment.path);
  for (const dir of chain) {
    if (!state.root || state.root.rootId !== id) return;
    if (store.isFolded(dir)) store.toggleFolded(dir);
    if (dir !== root.path) store.setExpanded(dir, true);
    if (state.listings.get(dir)?.loaded) continue;
    const outcome = await loadListing(dir);
    if (!outcome.ok) break;
  }
  if (!state.root || state.root.rootId !== id) return;
  let target = path;
  if (!store.nodeFor(target)) {
    target =
      [...chain].reverse().find((dir) => store.nodeFor(dir)) ?? root.path;
    if (target !== path) {
      ui.showToast(
        `Selected ${format.baseName(target)} — ${format.baseName(path)} is beyond the first 500 items.`,
      );
    }
  }
  loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
  refreshLoadComplete();
  renderStructure();
  selectPath(target, { focus: true, announce: true });
}

/* ------------------------------------------------------------- rendering */

/**
 * The card Map v2 treats as the camera anchor/focus: the selected card when
 * there is a selection (the selected folder's own expanded card, else the card
 * owning the selected row), otherwise the open root card.
 * @returns {string | null}
 */
function focusAnchorPath() {
  if (!state.root) return null;
  if (!state.selected || state.selected === state.root.path) {
    return state.root.path;
  }
  const node = store.nodeFor(state.selected);
  if (
    node?.kind === "folder" &&
    store.canExpand(node) &&
    store.isExpanded(state.selected)
  ) {
    return state.selected;
  }
  return store.parentOf(state.selected) ?? state.root.path;
}

/** Rebuild the graph DOM (structure, filters, folded branches changed). */
function renderStructure(options = {}) {
  if (!state.root || !graph) {
    renderedPreviewSignature = store.previewSignature();
    graph?.clear();
    renderChrome();
    return;
  }
  paletteRootRevision += 1;
  const matches = searchSet();
  const primary = state.selected;
  const tree = store.buildTree();
  const rendered = graph.render(tree, {
    selection: state.selection,
    primary,
    selectedAncestors: primary
      ? new Set(store.ancestorsOf(primary))
      : new Set(),
    editing: state.editing,
    matches,
    query: state.search,
    sortBy: state.settings.sortBy,
    density: state.settings.density,
    currentMatch: store.currentSearchMatch()?.path ?? null,
    animate: options.animate === true,
    anchorPath: options.anchorPath ?? focusAnchorPath(),
  });
  renderedPreviewSignature = store.previewSignature();
  const revealTargets = [];
  const seenReveal = new Set();
  const addReveal = (target) => {
    if (!target) return;
    const descriptor =
      typeof target === "string" ? { path: target, preferGroup: false } : target;
    if (!descriptor.path) return;
    const key = `${descriptor.path}\u0000${descriptor.preferGroup === true ? 1 : 0}`;
    if (seenReveal.has(key)) return;
    seenReveal.add(key);
    revealTargets.push(descriptor);
  };
  for (const target of options.revealPaths ?? []) addReveal(target);
  if (options.revealNewGroups) {
    for (const path of rendered?.addedGroupPaths ?? []) {
      addReveal({ path, preferGroup: true });
    }
  }
  if (revealTargets.length > 0) {
    graph.revealPathsMinimally(revealTargets, {
      animate: options.animate !== false,
      duration: STRUCTURE_CAMERA_DURATION,
    });
  }
  if (options.centreFocus === true) {
    graph.focusCamera({
      animate: options.animate !== false,
      duration: FOCUS_CAMERA_DURATION,
    });
  } else if (options.fit) {
    const focusDepth = settingNumber(
      state.settings.focusDepth,
      DEFAULT_FOCUS_DEPTH,
      1,
      MAX_LOAD_DEPTH,
    );
    // Map v2: opening a root centres the root card and frames the focus
    // depth around it with one 350 ms ease-in-out camera move.
    graph.focusCamera({
      fit: true,
      maxDepth: focusDepth - 1,
      animate: options.animate !== false,
      duration: FOCUS_CAMERA_DURATION,
    });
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
    sortBy: state.settings.sortBy,
    sortDir: state.settings.sortDir,
    largestOpen: largest.open,
  });

  const segments = root
    ? format.pathSegments(state.selected ?? root.path, root.path)
    : [];
  ui.renderBreadcrumb(segments, (path) => selectPath(path, { focus: true }));

  ui.renderSidebar({
    root,
    recents: state.recents,
    stats: store.loadedStats(),
    rootSize: root ? store.sizeInfoFor(root.path) : null,
    version: appVersion,
    status: state.status,
    onRoot: (path) => selectPath(path, { focus: true }),
    onRecent: (entry) => openRecent(entry),
    onOpen: () => openViaPicker(),
    recentError: state.recentError,
    onRemoveRecent: (path) => void removeRecent(path),
  });

  const folderSizeJob =
    sizeJob && sizeJob.kind === "folder" && sizeJob.path === state.selected
      ? sizeJob
      : null;
  ui.renderInspector({
    node,
    details: state.details,
    error: state.detailsError,
    loading: state.detailsLoading,
    iconFor: (path, image, isFolder) => graph?.requestIcon(path, image, isFolder),
    sizeInfo: node?.kind === "folder" ? store.sizeInfoFor(node.path) : null,
    sizeJob: folderSizeJob,
    sizeProgress,
    sizeError:
      sizeError && node && sizeError.path === node.path ? sizeError.message : null,
    onCalculateSize: (path) => void calculateSize(path),
    onCancelSize: () => cancelActiveSizeJob(),
  });

  ui.renderLargestPanel({
    open: largest.open && Boolean(root),
    root,
    state: largest,
    onClose: () => closeLargestPanel(),
    onCancel: () => cancelActiveSizeJob(),
    onScanAgain: () => void startLargestScan(),
    onReveal: (path) => void revealInsightItem(path),
    onToggleAll: () => {
      largest.showAll = !largest.showAll;
      renderChrome();
    },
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
  syncNavigationChrome();
  syncMenuState();
}

function renderWelcomeState({ focus = false } = {}) {
  state.view = "welcome";
  hideCoachTips();
  ui.setView("welcome");
  ui.renderWelcome({
    recents: state.recents,
    onOpen: () => openViaPicker(),
    onRecent: (entry) => openRecent(entry),
    onRemoveRecent: (path) => void removeRecent(path),
    recentError: state.recentError,
    runtimeAvailable,
    busy,
  });
  ui.showBanner(null, {});
  renderChrome();
  if (focus) focusWelcome();
}

/** Focus the primary action on a fresh Welcome, or the first recent for a returning profile. */
function focusWelcome() {
  if (state.view !== "welcome") return;
  const firstRecent = state.recents.length
    ? document.querySelector("#welcome-recents .welcome-recent")
    : null;
  const target =
    firstRecent ??
    document.getElementById("btn-open-welcome") ??
    document.getElementById("btn-sample-welcome");
  if (target && !target.disabled) target.focus({ preventScroll: true });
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
  document.documentElement.dataset.density =
    state.settings.density === "compact" ? "compact" : "comfortable";
  if (rerender && state.root) {
    // Visibility filters change the authoritative result set, not just the
    // local rows, so an active query is re-run against the backend.
    if (state.search) applySearch();
    else renderStructure();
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
        rerender:
          "showFiles" in patch ||
          "showHidden" in patch ||
          "density" in patch,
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
        store.setRecentError(null);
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

/* -------------------------------------------------------------- coach tips */

/**
 * Show the three-tip orientation strip once per fresh profile, on the first
 * successful root open of a desktop session (picker, sample, or recent).
 */
function maybeShowCoachTips() {
  if (!runtimeAvailable || !profileFresh || tipsShownThisSession) return;
  if (!state.root || state.view !== "graph") return;
  tipsShownThisSession = true;
  coachTipIndex = 0;
  ui.renderCoachTips({ index: coachTipIndex });
}

function hideCoachTips() {
  ui.renderCoachTips({ hidden: true });
}

function advanceCoachTips() {
  if (coachTipIndex >= ui.COACH_TIPS.length - 1) {
    void completeCoachTips();
    return;
  }
  coachTipIndex += 1;
  ui.renderCoachTips({ index: coachTipIndex });
}

/** Done, Skip, close, or Esc on the strip: hide and persist completion once. */
async function completeCoachTips() {
  hideCoachTips();
  if (!profileFresh) return;
  profileFresh = false;
  await updateAppSettings({ tipsComplete: true, firstRunComplete: true });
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
    case "file.reload":
      void reloadCurrentRoot();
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
    case "view.fitSelection":
      if (state.root) {
        graph?.fitSelection(store.selectedPaths(), {
          animate: true,
          duration: STRUCTURE_CAMERA_DURATION,
        });
      }
      break;
    case "view.toggleMinimap":
      toggleMinimap();
      break;
    case "view.sortName":
      void setSort({ sortBy: "name" });
      break;
    case "view.sortSize":
      void setSort({ sortBy: "size" });
      break;
    case "view.sortModified":
      void setSort({ sortBy: "modified" });
      break;
    case "view.sortKind":
      void setSort({ sortBy: "kind" });
      break;
    case "view.sortDescending":
      void setSort({
        sortDir: state.settings.sortDir === "desc" ? "asc" : "desc",
      });
      break;
    case "view.commandPalette":
      openCommandPalette();
      break;
    case "help.shortcuts":
      openShortcutSheet();
      break;
    case "search.focus": {
      const input = document.getElementById("search-input");
      input?.focus();
      input?.select?.();
      break;
    }
    case "journal.open":
      openJournal();
      break;
    case "edit.copyPath":
      void copySelectedPath();
      break;
    case "edit.reveal":
      void revealSelected();
      break;
    case "app.toggleTheme":
      cycleTheme();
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

function currentMenuState({ ignoreTyping = false } = {}) {
  const root = state.root;
  const node = selectedNode();
  const paths = store.selectedPaths();
  const includesRoot = Boolean(root && paths.includes(root.path));
  const atRoot = Boolean(node && root && node.path === root.path);
  // While a text field or the inline editor owns the keyboard, app-level
  // Undo/Redo/Rename/Trash must be disabled so the native menu accelerator
  // does not steal Cmd/Ctrl+Z from the field. The command palette asks for the
  // state behind its own input, so it opts out of the typing guard.
  const typing = ignoreTyping
    ? Boolean(state.editing)
    : Boolean(state.editing) || isTypingTarget(document.activeElement);
  return {
    hasRoot: Boolean(root),
    canRename: Boolean(
      !typing && node && root && node.path !== root.path && paths.length === 1,
    ),
    canTrash: Boolean(!typing && root && paths.length > 0 && !includesRoot),
    canUndo: Boolean(!typing && historyState.canUndo),
    canRedo: Boolean(!typing && historyState.canRedo),
    canFitSelection: Boolean(root && paths.length > 0),
    showFiles: Boolean(state.filters.showFiles),
    showHidden: Boolean(state.filters.showHidden),
    minimapVisible: Boolean(effectiveMinimapVisibility()),
    inspectorOpen: ui.isInspectorOpen(),
    canGoUp: Boolean(node && root && !atRoot),
    canGoRoot: Boolean(root && !atRoot),
    sortBy: insight.normalizeSortBy(state.settings.sortBy),
    sortDir: insight.normalizeSortDir(state.settings.sortDir),
  };
}

/** One sort entry point for the toolbar, select, and View menu. */
function setSort(patch) {
  const current = insight.normalizeSort(state.settings);
  const next = {
    sortBy: insight.normalizeSortBy(patch.sortBy ?? current.sortBy),
    sortDir: insight.normalizeSortDir(patch.sortDir ?? current.sortDir),
  };
  if (next.sortBy === current.sortBy && next.sortDir === current.sortDir) {
    return Promise.resolve(true);
  }
  return updateAppSettings(next, { rerender: true });
}

function modalOpen() {
  return (
    document.getElementById("sheet-layer")?.hidden === false ||
    document.getElementById("progress-layer")?.hidden === false ||
    document.getElementById("palette-layer")?.hidden === false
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
  const more = focused?.closest?.(".group-more");
  if (more) {
    const group = more.closest(".dir-group");
    if (group?.dataset.path) return group.dataset.path;
  }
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
      finishCollapse(item.path, () => store.toggleFolded(item.path), {
        anchorPath: item.path,
      });
      graph?.focusItem(item.path, { moveCamera: false });
      return;
    }
    const parent = store.parentOf(item.path);
    if (parent) selectPath(parent, { focus: true, announce: true });
    return;
  }

  if (item.kind === "folder" && item.expanded) {
    void toggleExpand(item.path, false).then(() =>
      graph?.focusItem(item.path, { moveCamera: false }),
    );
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
      finishUnfold(item.path);
      graph?.focusItem(item.path, { moveCamera: false });
      return;
    }
    const child = firstDeeperEntry(order, index, item);
    if (child) selectPath(child.path, { focus: true, announce: true });
    return;
  }

  if (item.kind !== "folder") return;
  if (store.isFolded(item.path)) {
    // Folded through the group's fold button: ArrowRight re-expands it.
    finishUnfold(item.path);
    graph?.focusItem(item.path, { moveCamera: false });
    return;
  }
  if (item.expanded) {
    const child = firstDeeperEntry(order, index, item);
    if (child) selectPath(child.path, { focus: true, announce: true });
    return;
  }
  const node = store.nodeFor(item.path);
  if (!node || !store.canExpand(node)) return;
  void toggleExpand(item.path, true).then(() =>
    graph?.focusItem(item.path, { moveCamera: false }),
  );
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
    graph?.ensureElement?.(path) ??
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

/**
 * The card that owns a row: its parent group's card. Root paths and explicit
 * `card: true` callers refer to the group card itself.
 * @param {string | null} path
 * @param {{ card?: boolean }} [options]
 */
function ownerCardOf(path, { card = false } = {}) {
  if (!path) return null;
  if (card) return path;
  if (!state.root || path === state.root.path) return path;
  return store.parentOf(path) ?? path;
}

/**
 * Apply a selection mutation, then rebuild only when the set of cards that must
 * show every child row changed; otherwise repaint selection in place. This is
 * what expands a card on select and restores its 5-row preview when selection
 * leaves, keeping the cheap selection path for ordinary moves.
 * @param {() => void} mutate
 * @param {{ anchorPath?: string | null, revealPaths?: any[] }} [options]
 */
function applySelectionChange(mutate, options = {}) {
  const before = renderedPreviewSignature;
  mutate();
  if (store.previewSignature() === before) renderSelection();
  else {
    renderStructure({
      animate: true,
      anchorPath: focusAnchorPath(),
    });
  }
  graph?.focusCamera({
    animate: options.animate !== false,
    duration: FOCUS_CAMERA_DURATION,
  });
}

/** Clear the whole multi-selection. */
function clearSelection() {
  applySelectionChange(() => store.clearSelection());
}

/**
 * Click on a row or group header, with Finder-style modifiers. A plain click
 * on a folder row opens or closes it; a plain click on a folded group header
 * unfolds the branch. Modifier clicks only change selection.
 * @param {string} path
 * @param {MouseEvent | KeyboardEvent | undefined} event
 * @param {{ header?: boolean }} [context]
 */
function handleRowSelect(path, event = {}, { header = false } = {}) {
  if (!path) {
    clearSelection();
    return;
  }
  const node = store.nodeFor(path);
  if (!node) return;

  const plain =
    !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey;

  // Compare the post-mutation owners against the last rendered DOM structure:
  // pointerdown preselect may already have updated the store (RKS-157).
  const before = renderedPreviewSignature;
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
  const ownersChanged = store.previewSignature() !== before;
  const centreFocus = () =>
    graph?.focusCamera({
      animate: true,
      duration: FOCUS_CAMERA_DURATION,
    });

  if (plain && header) {
    if (store.isFolded(path)) {
      finishUnfold(path);
      centreFocus();
      loadDetails(path);
      return;
    }
  } else if (plain && node.kind === "folder" && store.canExpand(node)) {
    const wasExpanded = store.isExpanded(path);
    void toggleExpand(path, !wasExpanded, { animate: true });
    centreFocus();
    loadDetails(path);
    return;
  }

  if (ownersChanged) {
    renderStructure({
      animate: true,
      anchorPath: focusAnchorPath(),
    });
  } else renderSelection();
  centreFocus();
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
  await startNewFolderIn(dir);
}

/**
 * Begin inline new-folder editing inside a specific folder (used by the empty
 * folder note's New Folder action as well as the menu shortcut).
 * @param {string} dir
 */
async function startNewFolderIn(dir) {
  if (!state.root || !dir) return;
  if (dir !== state.root.path && !store.nodeFor(dir)) return;
  if (store.isFolded(dir)) store.toggleFolded(dir);
  if (dir !== state.root.path && !store.isExpanded(dir)) {
    await toggleExpand(dir, true, { animate: false });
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
    await toggleExpand(path, true, { animate: false });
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
  const affected = [...remove];
  for (const move of moves) {
    if (move?.from) affected.push(move.from);
    if (move?.to) {
      affected.push(move.to);
      const parent = format.parentPath(move.to);
      if (parent) affected.push(parent);
    }
  }
  invalidateSizesFor(affected);
  store.reloadAfter(moves);
  store.forgetPaths(remove);

  await loadListing(state.root.path);
  if (!state.root || state.root.rootId !== id) return;

  const expanded = [...state.expanded].filter(
    (dir) => dir !== state.root.path && !store.isHeavyGuarded(dir),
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
  if (state.search) applySearch();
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
    if (
      dir !== state.root.path &&
      !state.blocked.has(dir) &&
      !store.isHeavyGuarded(dir)
    ) {
      dirs.push(dir);
    }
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
    if (
      dir !== state.root.path &&
      !state.blocked.has(dir) &&
      !store.isHeavyGuarded(dir)
    ) {
      dirs.push(dir);
    }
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
      if (
        dir !== state.root.path &&
        (!state.expanded.has(dir) || store.isHeavyGuarded(dir))
      ) {
        continue;
      }
      for (const node of store.expandableChildren(dir)) {
        if (state.blocked.has(node.path) || node.error) continue;
        if (store.isHeavyGuarded(node.path)) continue;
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
      if (store.isHeavyGuarded(node.path)) continue;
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
          if (store.isHeavyGuarded(node.path)) continue;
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
 * Open a root, load only its immediate children (depth 1), and fit the
 * viewport to the focus depth (default levels 1–4). Nothing below the root is
 * read until the user opens a folder.
 * @param {{ rootId: string, path: string, name: string, lastOpenedAt: number }} root
 */
async function activateRoot(root) {
  const previous = state.root;
  resetInsightState();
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
  store.setRecentError(null);
  store.setRoot(root);
  paletteIndexCache = { key: "", places: null };
  store.setLoading(root.path, true);
  ops?.resetHistory();
  drag?.cancel();
  ui.hideContextMenu();
  graph?.setPlanHighlight(null);
  if (!previous || previous.rootId !== root.rootId) graph?.clear();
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
    refreshLoadComplete();
    state.status = "Ready";
    renderStructure();
  }

  if (!state.root || state.root.rootId !== root.rootId) {
    busy = false;
    ui.setBusy(false);
    return;
  }
  renderStructure({ fit: true });
  busy = false;
  ui.setBusy(false);
  maybeShowCoachTips();

  if (previous && previous.rootId !== root.rootId) {
    invoke("close_root", { rootId: previous.rootId }).catch(() => {});
  }
}

async function reloadCurrentRoot() {
  if (!state.root || busy) return;
  const id = state.root.rootId;
  invalidateSizesFor([state.root.path]);
  busy = true;
  ui.setBusy(true);
  state.status = "Reloading…";
  renderChrome();
  try {
    await loadListing(state.root.path, { force: true });
    if (!state.root || state.root.rootId !== id) return;
    const expanded = [...state.expanded].filter(
      (dir) => dir !== state.root.path && !store.isHeavyGuarded(dir),
    );
    await mapLimit(expanded, 8, async (dir) => {
      const outcome = await loadListing(dir, { force: true });
      if (!outcome.ok && !state.nodes.has(dir)) {
        store.setExpanded(dir, false);
        store.setLoading(dir, false);
      }
    });
    if (!state.root || state.root.rootId !== id) return;
    store.pruneSelection();
    loadedDepth = deepestLoadedDepth();
    refreshLoadComplete();
    state.status = state.banner ? "Folder unavailable" : "Ready";
    renderStructure();
    if (state.search) applySearch();
    if (state.selected) void loadDetails(state.selected);
    ui.announce("Reloaded folder");
  } catch (error) {
    toastError(error);
  } finally {
    busy = false;
    ui.setBusy(false);
    renderChrome();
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
  renderChrome();
  try {
    const info = await invoke("pick_folder");
    if (info) {
      store.setRecentError(null);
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

/** Create/reuse the synthetic sample workspace under app data and open it. */
async function openSampleWorkspace() {
  if (!runtimeAvailable) {
    ui.showToast("The Tauri runtime is not available.", null, "error");
    return;
  }
  if (busy) return;
  busy = true;
  ui.setBusy(true);
  renderChrome();
  try {
    const info = await invoke("create_sample_workspace", { reset: false });
    if (!info) return;
    store.setRecentError(null);
    await refreshRecents();
    await activateRoot(info);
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
  renderChrome();
  try {
    const info = await invoke("open_root", { path: entry.path });
    store.setRecentError(null);
    await refreshRecents();
    await activateRoot(info);
  } catch (error) {
    const friendly = format.friendlyError(error);
    store.setRecentError({ path: entry.path, message: friendly.message });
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

/** Remove one recent entry (and its inline error) without closing the root. */
async function removeRecent(path) {
  if (!path) return;
  try {
    const recents = await invoke("remove_recent", { path });
    if (Array.isArray(recents)) store.setRecents(recents);
    else await refreshRecents();
  } catch (error) {
    toastError(error);
    return;
  }
  if (state.recentError?.path === path) store.setRecentError(null);
  if (state.view === "welcome") renderWelcomeState({ focus: false });
  else renderChrome();
  ui.announce("Removed from recents");
}

async function closeCurrentRoot() {
  const root = state.root;
  if (!root) return;
  resetInsightState();
  searchGeneration += 1;
  clearTimeout(searchTimer);
  searchTimer = 0;
  try {
    await invoke("close_root", { rootId: root.rootId });
  } catch {
    // Closing is best-effort; the registry may already be gone.
  }
  store.clearRoot();
  paletteIndexCache = { key: "", places: null };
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
  hideCoachTips();
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  await refreshRecents();
  renderWelcomeState({ focus: true });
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

  const before = renderedPreviewSignature;
  const unfolded = store.revealMatches([node]);
  store.selectOnly(path);
  const ownersChanged = store.previewSignature() !== before;
  const structureChanged = unfolded || ownersChanged;
  if (structureChanged) {
    renderStructure({
      animate: true,
      anchorPath: focusAnchorPath(),
    });
  } else {
    renderSelection();
  }
  graph?.focusCamera({
    animate: true,
    duration: FOCUS_CAMERA_DURATION,
  });
  if (options.focus) graph?.focusItem(path, { moveCamera: false });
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

/**
 * Rebuild after a user-driven expansion. The owning card is anchored where it
 * is; the newly opened card and any newly revealed child cards are brought
 * inside the viewport only by the missing delta.
 * @param {string} path
 * @param {{ animate?: boolean, anchorPath?: string | null }} [options]
 */
function renderExpandedCard(path, { animate = true } = {}) {
  renderStructure({
    animate,
    anchorPath: focusAnchorPath(),
  });
}

/**
 * Unfold a group card in place: the focused card stays anchored while newly
 * uncovered descendant cards reflow around it.
 * @param {string} path
 */
function finishUnfold(path) {
  store.toggleFolded(path);
  renderExpandedCard(path, { animate: true });
}

/**
 * Finish a user-driven collapse. The anchored card stays at its current
 * position (a row collapse anchors its parent card; folding a group anchors the
 * group card itself), the closed child card simply drops out, and no camera
 * move or Fit is involved. Any selection inside the subtree moves to the
 * collapsed folder, outside selections stay put, and the inspector follows the
 * primary.
 *
 * @param {string} path
 * @param {() => void} mutate state change that collapses `path`
 * @param {{ animate?: boolean, anchorPath?: string | null }} [options]
 * @returns {boolean} whether the selection moved
 */
function finishCollapse(
  path,
  mutate,
  { animate = true } = {},
) {
  const primaryBefore = state.selected;
  const selectionMoved = store.remapSelectionAfterCollapse(path);
  mutate();
  renderStructure({
    animate,
    anchorPath: focusAnchorPath(),
  });
  // remapSelectionAfterCollapse already reset the details when the primary
  // moved, so this request owns the newest details token.
  if (state.selected && state.selected !== primaryBefore) {
    void loadDetails(state.selected);
  }
  return selectionMoved;
}

/**
 * Expand or collapse one folder. User-driven calls animate the reflow and keep
 * the owning card anchored, revealing the changed card only when it overflows;
 * search reveals, spring-loads, and new-folder setup pass `animate: false` and
 * apply the final state without motion.
 * @param {string} path
 * @param {boolean} expanded
 * @param {{ animate?: boolean }} [options]
 */
async function toggleExpand(path, expanded, { animate = true } = {}) {
  const node = store.nodeFor(path);
  if (!node || !store.canExpand(node)) return;

  if (!expanded) {
    if (!store.isExpanded(path)) return;
    finishCollapse(path, () => store.setExpanded(path, false), {
      animate,
    });
    return;
  }

  store.setExpanded(path, true);
  // A heavy folder never lists on select, expand, spring-load, or focus: it
  // paints its warning and waits for the explicit Load all (RKS-64).
  if (store.isHeavyGuarded(path)) {
    renderExpandedCard(path, { animate });
    return;
  }
  const recordLoadedDepth = () => {
    loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
    refreshLoadComplete();
  };
  if (state.listings.get(path)?.loaded) {
    recordLoadedDepth();
    renderExpandedCard(path, { animate });
    return;
  }

  store.setLoading(path, true);
  state.status = "Scanning…";
  renderExpandedCard(path, { animate });
  await loadListing(path);
  recordLoadedDepth();
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderExpandedCard(path, { animate });
  // The selected card grew from its loading placeholder to all of its rows:
  // re-settle the focus camera so the full card fits the viewport.
  if (state.selected === path) {
    graph?.focusCamera({ animate, duration: FOCUS_CAMERA_DURATION });
  }
}

/**
 * **Load all** on a heavy folder: the only path that lists one. The session
 * marks the folder deep-loaded so it renders as a normal card from now on; the
 * existing entry and node/level caps still bound the listing.
 * @param {string} path
 */
async function loadAllHeavy(path) {
  const id = rootId();
  const node = store.nodeFor(path);
  if (!id || !node) return;
  const revealOptions = {
    animate: true,
    anchorPath: focusAnchorPath(),
  };
  store.markDeepLoaded(path);
  store.setExpanded(path, true);
  if (state.listings.get(path)?.loaded) {
    loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
    refreshLoadComplete();
    renderStructure(revealOptions);
    return;
  }
  store.setLoading(path, true);
  state.status = "Scanning…";
  renderStructure(revealOptions);
  await loadListing(path);
  if (!state.root || state.root.rootId !== id) return;
  loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
  refreshLoadComplete();
  state.status = state.banner ? "Folder unavailable" : "Ready";
  renderStructure(revealOptions);
  if (state.selected) void loadDetails(state.selected);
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

/** Highlighted paths: authoritative when ready, local while the walk runs. */
function searchSet() {
  if (store.state.searchReady) return store.searchResultPaths();
  return new Set(store.searchMatches().map((node) => node.path));
}

function scheduleSearch() {
  // A keystroke invalidates any response still walking for the old text.
  searchGeneration += 1;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(applySearch, SEARCH_DEBOUNCE);
}

function searchStatusText() {
  if (!store.state.searchReady) {
    const local = store.searchMatches().length;
    return local > 0 ? String(local) : "…";
  }
  const count = store.state.searchResults.length;
  if (count === 0) return "0";
  return store.state.searchTruncated ? `${count}+` : String(count);
}

function searchStatusTitle() {
  const parts = [];
  if (store.state.searchTruncated) {
    parts.push(
      `Showing the first ${store.state.searchResults.length} matches of a larger set.`,
    );
  }
  if (store.state.searchSkipped > 0) {
    parts.push(
      `${store.state.searchSkipped} folder${store.state.searchSkipped === 1 ? "" : "s"} could not be read.`,
    );
  }
  if (!store.state.searchReady) parts.push("Searching the whole folder…");
  return parts.join(" ");
}

/**
 * Run one query. Loaded nodes render immediately for feedback; the backend
 * walk then becomes authoritative and stale generations are dropped.
 */
function applySearch() {
  if (!state.root) return;
  const input = document.getElementById("search-input");
  const query = input?.value.trim() ?? "";
  const id = state.root.rootId;
  const generation = ++searchGeneration;

  store.setSearch(query);
  store.beginSearch();

  if (!query) {
    ui.setSearchStatus("");
    renderStructure();
    return;
  }

  // Instant feedback from already-loaded rows while the tree walk runs.
  ui.setSearchStatus(searchStatusText(), searchStatusTitle());
  renderStructure();

  invoke("search_tree", {
    rootId: id,
    query,
    showFiles: state.filters.showFiles,
    showHidden: state.filters.showHidden,
  })
    .then((result) => {
      if (generation !== searchGeneration) return;
      if (!state.root || state.root.rootId !== id) return;
      store.setSearchResults(result);
      ui.setSearchStatus(searchStatusText(), searchStatusTitle());
      renderStructure();
      if (store.state.searchResults.length > 0) {
        void revealSearchMatches(generation);
      }
    })
    .catch(() => {
      if (generation !== searchGeneration) return;
      if (!state.root || state.root.rootId !== id) return;
      // Without the backend, keep the loaded-node result set usable.
      store.setSearchResults({
        matches: store.searchMatches(),
        truncated: false,
        skipped: 0,
      });
      ui.setSearchStatus(searchStatusText(), searchStatusTitle());
      renderStructure();
    });
}

function refreshSearchStatus() {
  if (!state.search) {
    ui.setSearchStatus("");
    return;
  }
  ui.setSearchStatus(searchStatusText(), searchStatusTitle());
}

/**
 * Directory chain from the root (inclusive) to a match's parent.
 * @param {{ path: string }} match
 * @param {string} rootPath
 * @returns {string[]}
 */
function matchAncestorChain(match, rootPath) {
  return format
    .pathSegments(match.path, rootPath)
    .slice(0, -1)
    .map((segment) => segment.path);
}

/**
 * Load each ancestor chain, unfold it, and focus the first match. The first
 * chain reveals synchronously so the camera can move once; the rest fill in
 * behind it without moving the camera.
 * @param {number} generation
 */
async function revealSearchMatches(generation) {
  const root = state.root;
  if (!root) return;
  const id = root.rootId;
  const matches = store.state.searchResults;
  const chains = [];
  const seenChains = new Set();
  for (const match of matches) {
    const chain = matchAncestorChain(match, root.path);
    const key = chain.join("\n");
    if (seenChains.has(key)) continue;
    seenChains.add(key);
    chains.push(chain);
  }
  if (chains.length === 0) return;

  const fresh = () =>
    generation === searchGeneration && state.root?.rootId === id;
  const attempts = new Map();
  const loadDir = (dir) => {
    if (!attempts.has(dir)) {
      attempts.set(dir, loadListing(dir).then((outcome) => outcome.ok));
    }
    return attempts.get(dir);
  };

  const revealChain = async (chain) => {
    for (const dir of chain) {
      if (!fresh()) return false;
      // The root is foldable like any other group, and a folded root renders no
      // descendants at all, so unfold it before walking below it.
      if (store.isFolded(dir)) store.toggleFolded(dir);
      if (dir !== root.path) store.setExpanded(dir, true);
      if (state.listings.get(dir)?.loaded) continue;
      const loaded = await loadDir(dir);
      if (!fresh()) return false;
      if (!loaded) return false;
    }
    return true;
  };

  await revealChain(chains[0]);
  if (!fresh()) return;
  // Revealing loads listings behind the batch path's back; keep the depth HUD,
  // load-complete flag, and frontier honest before painting the reveal.
  loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
  refreshLoadComplete();
  renderStructure();
  focusSearchMatch({ animate: true });

  const rest = chains.slice(1);
  if (rest.length === 0) return;
  void (async () => {
    await mapLimit(rest, SEARCH_REVEAL_CONCURRENCY, async (chain) => {
      if (!fresh()) return;
      await revealChain(chain);
    });
    if (!fresh()) return;
    loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
    refreshLoadComplete();
    renderStructure();
  })();
}

/**
 * Reveal one match on demand when the background fill has not reached it yet.
 * @param {{ path: string }} match
 */
async function revealSearchMatch(match) {
  const root = state.root;
  if (!root) return;
  const generation = searchGeneration;
  const id = root.rootId;
  const chain = matchAncestorChain(match, root.path);
  for (const dir of chain) {
    if (generation !== searchGeneration || state.root?.rootId !== id) return;
    if (store.isFolded(dir)) store.toggleFolded(dir);
    if (dir !== root.path) store.setExpanded(dir, true);
    if (state.listings.get(dir)?.loaded) continue;
    const outcome = await loadListing(dir);
    if (!outcome.ok) return;
  }
  if (generation !== searchGeneration) return;
  loadedDepth = Math.max(loadedDepth, deepestLoadedDepth());
  refreshLoadComplete();
  renderStructure();
  focusSearchMatch({ animate: true });
}

function focusSearchMatch({ animate = true } = {}) {
  const match = store.currentSearchMatch();
  if (!match) return false;
  return Boolean(
    graph?.focusPath(match.path, {
      animate,
      duration: SEARCH_CAMERA_DURATION,
    }),
  );
}

/**
 * Enter / Shift+Enter: move the stronger ring and the camera through results.
 * Selection is deliberately untouched.
 * @param {number} delta
 */
function cycleSearchMatch(delta) {
  const matches = store.state.searchResults;
  if (matches.length === 0) return false;
  const next =
    (store.state.searchCurrent + delta + matches.length) % matches.length;
  store.setSearchCurrent(next);
  const match = matches[next];
  graph?.applySearch(state.search, searchSet(), match.path);
  if (!focusSearchMatch({ animate: true })) {
    void revealSearchMatch(match);
  }
  ui.setSearchStatus(searchStatusText(), searchStatusTitle());
  ui.announce(
    `Match ${next + 1} of ${matches.length}${store.state.searchTruncated ? ", first 500" : ""}: ${match.name}`,
  );
  return true;
}

function clearSearch() {
  searchGeneration += 1;
  clearTimeout(searchTimer);
  searchTimer = 0;
  const input = document.getElementById("search-input");
  if (input) input.value = "";
  store.setSearch("");
  store.beginSearch();
  store.pruneSelection();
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
  document
    .getElementById("btn-sample-welcome")
    ?.addEventListener("click", () => void openSampleWorkspace());

  document
    .getElementById("btn-coach-next")
    ?.addEventListener("click", () => advanceCoachTips());
  document
    .getElementById("btn-coach-skip")
    ?.addEventListener("click", () => void completeCoachTips());
  document
    .getElementById("btn-coach-close")
    ?.addEventListener("click", () => void completeCoachTips());
  const coachStrip = document.getElementById("coach-tips");
  coachStrip?.addEventListener("click", (event) => event.stopPropagation());
  coachStrip?.addEventListener("pointerdown", (event) => event.stopPropagation());
  coachStrip?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      void completeCoachTips();
    }
  });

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

  document.getElementById("sort-field")?.addEventListener("change", (event) => {
    void setSort({ sortBy: event.target.value });
  });
  document.getElementById("btn-sort-dir")?.addEventListener("click", () => {
    void setSort({
      sortDir: state.settings.sortDir === "desc" ? "asc" : "desc",
    });
  });
  document
    .getElementById("btn-largest")
    ?.addEventListener("click", () => toggleLargestPanel());

  const largestPanel = document.getElementById("largest-panel");
  if (largestPanel) {
    for (const type of ["pointerdown", "click", "wheel", "keydown"]) {
      largestPanel.addEventListener(type, (event) => event.stopPropagation());
    }
  }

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
  const searchInput = document.getElementById("search-input");
  searchInput?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      clearSearch();
      searchInput.blur();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      cycleSearchMatch(event.shiftKey ? -1 : 1);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      cycleSearchMatch(event.key === "ArrowDown" ? 1 : -1);
    }
  });

  document
    .getElementById("btn-zoom-in")
    ?.addEventListener("click", () => graph?.zoomBy(1.2));
  document
    .getElementById("btn-zoom-out")
    ?.addEventListener("click", () => graph?.zoomBy(1 / 1.2));
  document.getElementById("btn-fit")?.addEventListener("click", () => graph?.fit());
  document.getElementById("btn-fit-selection")?.addEventListener("click", () => {
    dispatchMenuAction("view.fitSelection", "ui");
  });
  document.getElementById("btn-recenter-root")?.addEventListener("click", () => {
    if (!state.root) return;
    graph?.revealPathsMinimally(
      [{ path: state.root.path, preferGroup: true }],
      { animate: true, duration: STRUCTURE_CAMERA_DURATION },
    );
  });
  document
    .getElementById("btn-minimap-toggle")
    ?.addEventListener("click", () => toggleMinimap());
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
    Boolean(target.closest(".dir-group__fold, .group-more"));
  const onControl =
    target instanceof HTMLElement &&
    Boolean(target.closest("button, a, input, select, textarea"));
  const key = event.key.toLowerCase();

  if (event.key === "Escape") {
    if (modalOpen() || state.editing) return;
    if (
      target instanceof HTMLElement &&
      target.closest("#coach-tips") &&
      document.getElementById("coach-tips")?.hidden === false
    ) {
      event.preventDefault();
      void completeCoachTips();
      return;
    }
    if (state.view === "welcome") return;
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

  // Registry-driven accelerators. Labels, menu accelerators, the palette, and
  // the shortcut sheet all read src/shortcuts.json, so one match covers every
  // listed shortcut. The legacy branch below remains as a fallback when the
  // registry could not load.
  const registryAction = shortcuts.resolveActionForKey(
    shortcuts.getShortcutRegistry(),
    event,
    ui.platformKey(),
  );
  if (registryAction) {
    event.preventDefault();
    dispatchMenuAction(registryAction, "keyboard");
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
    // Cmd/Ctrl+Enter and the numpad Enter keep their "open the selection"
    // meaning even while a query has results; plain Enter cycles matches.
    if (event.location === 3 || meta) {
      event.preventDefault();
      if (state.selected) void openSelected();
      return;
    }
    if (state.search && store.state.searchResults.length > 0) {
      event.preventDefault();
      cycleSearchMatch(event.shiftKey ? -1 : 1);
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
  if (event.key === "ArrowLeft" || event.key === "Backspace") {
    // Plain Backspace aliases Left. Cmd/Ctrl+Backspace (Trash) is handled
    // above, and typing/editing already returned before this point.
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
  ui,
  get graph() {
    return graph;
  },
  get minimap() {
    return minimap;
  },
  get palette() {
    return palette;
  },
  perf: {
    toggle(force) {
      return setPerfHud(
        force === undefined ? !perfHudEnabled : Boolean(force),
      );
    },
    enable() {
      return setPerfHud(true);
    },
    disable() {
      return setPerfHud(false);
    },
    enabled: () => perfHudEnabled,
    stats: () => graph?.getPerfStats?.() ?? null,
  },
  tree: () => store.buildTree(),
};

boot();
