/**
 * The single module-level store: plain state plus selectors.
 * No DOM, no subscriptions, no state library. `app.js` decides when to render.
 *
 * @typedef {object} SizeInfo
 * @property {string} path
 * @property {number} bytes
 * @property {number} files
 * @property {number} folders
 * @property {number} errors
 * @property {boolean} partial
 * @property {boolean} capped
 * @property {boolean} skippedHeavy
 *
 * @typedef {object} NodeDto
 * @property {string} id
 * @property {string | null} parentId
 * @property {string} name
 * @property {string} path
 * @property {"folder" | "file"} kind
 * @property {boolean} isSymlink
 * @property {boolean} isPackage
 * @property {boolean} heavy
 * @property {boolean} isHidden
 * @property {boolean | null} hasChildren
 * @property {number | null} childCount
 * @property {number | null} size
 * @property {number | null} modifiedAt
 * @property {string | null} error
 */

import { compareNodes, normalizeSort, pathsOverlap } from "./insight.js";
import { normalizeDensity } from "./graph.js";

/**
 * @typedef {object} Listing
 * @property {string[]} paths
 * @property {number} total
 * @property {boolean} truncated
 * @property {string | null} error
 * @property {boolean} loaded
 */

export const state = {
  /** @type {"welcome" | "graph"} */
  view: "welcome",
  /** @type {{ rootId: string, path: string, name: string, lastOpenedAt: number } | null} */
  root: null,
  /** @type {{ rootId: string, path: string, name: string, lastOpenedAt: number }[]} */
  recents: [],
  /** @type {Map<string, NodeDto>} */
  nodes: new Map(),
  /** @type {Map<string, Listing>} */
  listings: new Map(),
  /** @type {Set<string>} */
  expanded: new Set(),
  /** Heavy folders the user loaded in full this session (RKS-64). @type {Set<string>} */
  deepLoaded: new Set(),
  /** @type {Set<string>} */
  folded: new Set(),
  /** @type {Set<string>} */
  loading: new Set(),
  /** Primary selection: the row the inspector and breadcrumb follow. */
  /** @type {string | null} */
  selected: null,
  /** @type {Set<string>} */
  selection: new Set(),
  /** Ancestor used for Shift-click ranges. @type {string | null} */
  selectionAnchor: null,
  /** One inline editor at a time: rename or new folder. @type {{ kind: "rename" | "new", path?: string, dir: string, value?: string } | null} */
  editing: null,
  /** @type {{ permissions: string, symlinkTarget: string | null, size: number | null, modifiedAt: number | null } | null} */
  details: null,
  detailsError: null,
  detailsLoading: false,
  /** Session cache of on-demand recursive folder sizes, keyed by path. @type {Map<string, SizeInfo>} */
  sizes: new Map(),
  filters: { showFiles: true, showHidden: false },
  /**
   * Persisted app preferences. `app.js` loads these from Rust before the first
   * scan; the sheet writes them straight back through `update_settings`.
   * @type {{ defaultDepth: number, focusDepth: number, loadBatchSize: number, showFiles: boolean, showHidden: boolean, confirmTrash: boolean, animations: boolean, firstRunComplete: boolean, tipsComplete: boolean, reopenLastRoot: boolean, minimapVisible: boolean | null, sortBy: "name" | "size" | "modified" | "kind", sortDir: "asc" | "desc", density: "comfortable" | "compact" }}
   */
  settings: {
    defaultDepth: 10,
    focusDepth: 4,
    loadBatchSize: 10,
    showFiles: true,
    showHidden: false,
    confirmTrash: true,
    animations: true,
    firstRunComplete: false,
    tipsComplete: false,
    reopenLastRoot: false,
    minimapVisible: null,
    sortBy: "name",
    sortDir: "asc",
    density: "comfortable",
  },
  search: "",
  /** Authoritative backend matches, or the local fallback after a failure. @type {NodeDto[]} */
  searchResults: [],
  /** Match rows merged into groups but never written into a listing. @type {Map<string, NodeDto>} */
  searchExtras: new Map(),
  /** Index into `searchResults` that gets the stronger ring. */
  searchCurrent: -1,
  searchTruncated: false,
  searchSkipped: 0,
  /** True once the backend response replaced local feedback for this query. */
  searchReady: false,
  theme: "system",
  resolvedTheme: "light",
  /** @type {{ kind: "missing" | "permission" | "error", message: string, area?: string, actions?: { label: string, primary?: boolean, onClick: () => void }[] } | null} */
  banner: null,
  /** Inline failure for one recent root on Welcome/sidebar. @type {{ path: string, message: string } | null} */
  recentError: null,
  /** Directories whose automatic refresh is paused after a permission failure. @type {Set<string>} */
  blocked: new Set(),
  status: "Starting…",
  /** @type {{ name: string, version: string } | null} */
  app: null,
};

/** @param {{ name: string, version: string }} app */
export function setApp(app) {
  state.app = app;
}

/** @param {string} status */
export function setStatus(status) {
  state.status = status;
}

/** @param {any[]} recents */
export function setRecents(recents) {
  state.recents = Array.isArray(recents) ? recents : [];
}

/** @param {{ path: string, message: string } | null} error */
export function setRecentError(error) {
  state.recentError = error?.path ? { path: error.path, message: error.message ?? "" } : null;
}

/**
 * Start a fresh graph for a root. Clears every loaded node and view state.
 * @param {{ rootId: string, path: string, name: string, lastOpenedAt: number }} root
 */
export function setRoot(root) {
  state.root = root;
  state.view = "graph";
  state.nodes = new Map();
  state.listings = new Map();
  state.expanded = new Set();
  state.deepLoaded = new Set();
  state.folded = new Set();
  state.loading = new Set();
  state.selected = null;
  state.selection = new Set();
  state.selectionAnchor = null;
  state.editing = null;
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.sizes = new Map();
  state.search = "";
  state.banner = null;
  state.recentError = null;
  state.blocked = new Set();
  resetSearchState();
  state.nodes.set(root.path, rootNode());
}

/** Drop the open root and show the welcome state. */
export function clearRoot() {
  state.root = null;
  state.view = "welcome";
  state.nodes = new Map();
  state.listings = new Map();
  state.expanded = new Set();
  state.deepLoaded = new Set();
  state.folded = new Set();
  state.loading = new Set();
  state.selected = null;
  state.selection = new Set();
  state.selectionAnchor = null;
  state.editing = null;
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = false;
  state.sizes = new Map();
  state.search = "";
  state.banner = null;
  state.recentError = null;
  state.blocked = new Set();
  resetSearchState();
}

/** @returns {NodeDto | null} */
export function rootNode() {
  if (!state.root) return null;
  return {
    id: state.root.path,
    parentId: null,
    name: state.root.name,
    path: state.root.path,
    kind: "folder",
    isSymlink: false,
    isPackage: false,
    heavy: false,
    isHidden: state.root.name.startsWith("."),
    hasChildren: null,
    childCount: null,
    size: null,
    modifiedAt: null,
    error: null,
  };
}

/**
 * Store one directory listing and index its nodes by path.
 * @param {string} dir
 * @param {{ nodes: NodeDto[], total: number, truncated: boolean }} listing
 */
export function setListing(dir, listing) {
  const paths = [];
  for (const node of listing.nodes ?? []) {
    state.nodes.set(node.path, node);
    paths.push(node.path);
  }
  state.listings.set(dir, {
    paths,
    total: listing.total ?? paths.length,
    truncated: Boolean(listing.truncated),
    error: null,
    loaded: true,
  });
  state.loading.delete(dir);
}

/**
 * Record a listing failure. The group stays visible with a retry state.
 * @param {string} dir
 * @param {string} error
 */
export function setListingError(dir, error) {
  state.listings.set(dir, {
    paths: [],
    total: 0,
    truncated: false,
    error,
    loaded: false,
  });
  state.loading.delete(dir);
}

/** @param {string} dir @param {boolean} loading */
export function setLoading(dir, loading) {
  if (loading) state.loading.add(dir);
  else state.loading.delete(dir);
}

const NODE_FIELDS = [
  "id",
  "parentId",
  "name",
  "path",
  "kind",
  "isSymlink",
  "isPackage",
  "heavy",
  "isHidden",
  "hasChildren",
  "childCount",
  "size",
  "modifiedAt",
  "error",
];

function sameNode(left, right) {
  return NODE_FIELDS.every((field) => left[field] === right[field]);
}

/**
 * Apply a fresh listing to one already-loaded directory without rebuilding the
 * graph. Unchanged node objects are kept; paths that vanished drop their whole
 * loaded subtree, expansion, selection, and details.
 *
 * @param {string} dir
 * @param {{ nodes: NodeDto[], total: number, truncated: boolean }} listing
 * @returns {{ changed: boolean, removed: string[] }} `changed` is true when the
 *   visible structure or a displayed node fact changed.
 */
export function applyListing(dir, listing) {
  const previous = state.listings.get(dir);
  const nodes = listing.nodes ?? [];
  const nextPaths = nodes.map((node) => node.path);
  const nextSet = new Set(nextPaths);
  const removed = [];

  for (const path of previous?.paths ?? []) {
    if (!nextSet.has(path)) {
      removed.push(path);
      forgetSubtree(path);
    }
  }

  let changed = !previous?.loaded;
  if (
    previous?.paths.length !== nextPaths.length ||
    previous?.paths.some((path, index) => path !== nextPaths[index]) ||
    previous?.total !== (listing.total ?? nextPaths.length) ||
    previous?.truncated !== Boolean(listing.truncated)
  ) {
    changed = true;
  }

  for (const node of nodes) {
    const old = state.nodes.get(node.path);
    if (!old || !sameNode(old, node)) {
      state.nodes.set(node.path, node);
      changed = true;
    }
  }

  state.listings.set(dir, {
    paths: nextPaths,
    total: listing.total ?? nextPaths.length,
    truncated: Boolean(listing.truncated),
    error: null,
    loaded: true,
  });
  state.loading.delete(dir);
  pruneSelection();
  return { changed, removed };
}

/**
 * Drop one path and every loaded descendant from nodes, listings, view state,
 * selection, and details. The parent listing is expected to be refreshed
 * separately; this only removes data.
 * @param {string | null | undefined} path
 */
export function forgetSubtree(path) {
  if (!path) return;

  for (const key of [...state.nodes.keys()]) {
    if (key === path || isDescendant(key, path)) state.nodes.delete(key);
  }
  for (const key of [...state.listings.keys()]) {
    if (key === path || isDescendant(key, path)) state.listings.delete(key);
  }
  for (const set of [
    state.expanded,
    state.folded,
    state.loading,
    state.blocked,
    state.deepLoaded,
  ]) {
    for (const item of [...set]) {
      if (item === path || isDescendant(item, path)) set.delete(item);
    }
  }
  for (const item of [...state.selection]) {
    if (item === path || isDescendant(item, path)) state.selection.delete(item);
  }
  if (state.selected && (state.selected === path || isDescendant(state.selected, path))) {
    state.selected = null;
    state.details = null;
    state.detailsError = null;
    state.detailsLoading = false;
  }
  if (
    state.selectionAnchor &&
    (state.selectionAnchor === path || isDescendant(state.selectionAnchor, path))
  ) {
    state.selectionAnchor = null;
  }
  if (
    state.editing &&
    (state.editing.path === path ||
      state.editing.dir === path ||
      isDescendant(state.editing.dir, path))
  ) {
    state.editing = null;
  }
  for (const key of [...state.sizes.keys()]) {
    if (key === path || isDescendant(key, path)) state.sizes.delete(key);
  }
  for (const key of [...state.searchExtras.keys()]) {
    if (key === path || isDescendant(key, path)) state.searchExtras.delete(key);
  }
  state.searchResults = state.searchResults.filter(
    (node) => node.path !== path && !isDescendant(node.path, path),
  );
  if (state.searchCurrent >= state.searchResults.length) {
    state.searchCurrent = state.searchResults.length > 0 ? 0 : -1;
  }
}

/** @param {string} path */
export function nodeFor(path) {
  return state.nodes.get(path) ?? null;
}

/** @param {string} path */
export function isExpanded(path) {
  return state.expanded.has(path);
}

/** @param {string} path @param {boolean} expanded */
export function setExpanded(path, expanded) {
  if (expanded) state.expanded.add(path);
  else state.expanded.delete(path);
}

/** @param {string} path */
export function isFolded(path) {
  return state.folded.has(path);
}

/** @param {string} path */
export function toggleFolded(path) {
  if (state.folded.has(path)) state.folded.delete(path);
  else state.folded.add(path);
}

/** Whether a row can lazily load children. Symlinks and packages never do. */
export function canExpand(node) {
  return Boolean(node) && node.kind === "folder" && !node.isSymlink && !node.isPackage;
}

/**
 * True when a folder is heavy (generated or vendored: `node_modules`, `.git`,
 * `target`, …) and has not been loaded in full this session. A guarded folder
 * keeps its preview rows even while selected and only lists on **Load all**.
 * @param {string} path
 */
export function isHeavyGuarded(path) {
  const node = state.nodes.get(path);
  return Boolean(node?.heavy) && !state.deepLoaded.has(path);
}

/** Remember that the user loaded a heavy folder in full for this session. */
export function markDeepLoaded(path) {
  state.deepLoaded.add(path);
}

/**
 * Children of a directory that pass the current filters.
 *
 * Rows from a backend search that fall outside the loaded page are merged in
 * from `searchExtras`; they are never written into a listing, so clearing the
 * query or refreshing the directory leaves the real listing untouched.
 *
 * @param {string} dir
 * @returns {NodeDto[]}
 */
export function childrenOf(dir) {
  const listing = state.listings.get(dir);
  const result = [];
  const seen = new Set();
  for (const path of listing?.paths ?? []) {
    seen.add(path);
    const node = state.nodes.get(path);
    if (!node) continue;
    if (passesFilters(node)) result.push(node);
  }

  let mergedExtras = false;
  for (const node of state.searchExtras.values()) {
    if (node.parentId !== dir || seen.has(node.path)) continue;
    if (passesFilters(node)) {
      result.push(node);
      mergedExtras = true;
    }
  }
  const sort = normalizeSort(state.settings);
  // Rust listings are already deterministic name order (lowercase then raw);
  // the default Name ascending pass can keep that order untouched. Extras
  // merged from search beyond the listing page need the explicit comparator.
  if (sort.sortBy === "name" && sort.sortDir === "asc" && !mergedExtras) {
    return result;
  }
  result.sort((left, right) =>
    compareNodes(left, right, {
      sortBy: sort.sortBy,
      sortDir: sort.sortDir,
      sizeFor: (path) => state.sizes.get(path)?.bytes ?? null,
    }),
  );
  return result;
}

/** @param {NodeDto} node */
export function passesFilters(node) {
  if (!state.filters.showHidden && node.isHidden) return false;
  if (!state.filters.showFiles && node.kind === "file") return false;
  return true;
}

/** @param {string} path */
export function select(path) {
  state.selected = path;
  state.selection = path ? new Set([path]) : new Set();
  state.selectionAnchor = path;
  resetDetails();
}

function resetDetails() {
  state.details = null;
  state.detailsError = null;
  state.detailsLoading = Boolean(state.selected);
}

/** True when `path` belongs to the current multi-selection. */
export function isSelected(path) {
  return state.selection.has(path);
}

/** Replace the selection with one row. */
export function selectOnly(path) {
  state.selection = path ? new Set([path]) : new Set();
  state.selected = path ?? null;
  state.selectionAnchor = path ?? null;
  resetDetails();
}

/** Cmd/Ctrl-click: add or remove one row without disturbing the rest. */
export function toggleSelected(path) {
  if (state.selection.has(path)) {
    state.selection.delete(path);
    if (state.selected === path) {
      state.selected = [...state.selection].pop() ?? null;
    }
  } else {
    state.selection.add(path);
    state.selected = path;
  }
  state.selectionAnchor = path;
  resetDetails();
}

/**
 * Shift-click: select every visible sibling between the anchor and `path`.
 * Falls back to a single selection when the anchor is not a sibling.
 */
export function selectRange(dir, anchor, path) {
  const siblings = childrenOf(dir);
  const from = siblings.findIndex((node) => node.path === anchor);
  const to = siblings.findIndex((node) => node.path === path);
  if (from === -1 || to === -1) {
    selectOnly(path);
    return;
  }
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  state.selection = new Set(siblings.slice(start, end + 1).map((node) => node.path));
  state.selected = path;
  state.selectionAnchor = anchor;
  resetDetails();
}

/** Replace the selection with a known set of paths. */
export function setSelection(paths, primary = null) {
  state.selection = new Set(paths ?? []);
  state.selected =
    primary && state.selection.has(primary)
      ? primary
      : ([...state.selection][0] ?? null);
  state.selectionAnchor = state.selected;
  resetDetails();
}

/** Clear every selected row. */
export function clearSelection() {
  state.selection = new Set();
  state.selected = null;
  state.selectionAnchor = null;
  resetDetails();
}

/**
 * The selected paths a batch should act on: existing rows only, with a
 * selected folder's descendants removed so a folder and its child never move
 * twice in one plan.
 */
export function selectedPaths() {
  const paths = [...state.selection].filter(
    (path) => state.nodes.has(path) || path === state.root?.path,
  );
  return paths.filter(
    (path) =>
      !paths.some(
        (other) => other !== path && isDescendant(path, other),
      ),
  );
}

/** Drop selections that no longer exist, and nested duplicates. */
export function pruneSelection() {
  const pruned = new Set(selectedPaths());
  for (const path of [...state.selection]) {
    if (!pruned.has(path)) state.selection.delete(path);
  }
  if (state.selected && !state.selection.has(state.selected)) {
    state.selected = [...state.selection].pop() ?? null;
  }
  if (state.selectionAnchor && !state.nodes.has(state.selectionAnchor)) {
    state.selectionAnchor = state.selected;
  }
}

/**
 * Keep selection visible when a folder is about to be collapsed. Every selected
 * path inside the disappearing subtree is replaced by the collapsed folder
 * itself (its row stays in the parent card); selections outside the subtree
 * stay put; the primary and the shift anchor follow only when they were inside.
 * The inspector is cleared only when the primary actually moved, so a run that
 * merely drops a non-primary descendant keeps showing the outside row.
 *
 * @param {string} path
 * @returns {boolean} whether any selection or anchor changed
 */
export function remapSelectionAfterCollapse(path) {
  if (!path) return false;
  const inside = (value) =>
    value != null && value !== path && isDescendant(value, path);
  const next = new Set();
  let dropped = false;
  for (const selected of state.selection) {
    if (selected === path) next.add(path);
    else if (inside(selected)) dropped = true;
    else next.add(selected);
  }
  const primaryMoved = inside(state.selected);
  const adoptPrimary = state.selected == null && dropped;
  const anchorMoved = inside(state.selectionAnchor);
  if (!dropped && !primaryMoved && !anchorMoved) return false;

  if (dropped || primaryMoved) next.add(path);
  state.selection = next;
  if (primaryMoved || adoptPrimary) {
    state.selected = path;
    resetDetails();
  }
  if (anchorMoved) state.selectionAnchor = path;
  return true;
}

/** Remove paths that a batch sent to Trash from every view-state set. */
export function forgetPaths(paths) {
  for (const path of paths ?? []) {
    state.selection.delete(path);
    state.expanded.delete(path);
    state.folded.delete(path);
    if (state.selected === path) state.selected = null;
    if (state.selectionAnchor === path) state.selectionAnchor = null;
  }
}

/** @param {string} path @returns {SizeInfo | null} */
export function sizeInfoFor(path) {
  return path ? state.sizes.get(path) ?? null : null;
}

/** Store one calculated folder size in the session cache. */
export function setSizeInfo(path, info) {
  if (!path || !info) return;
  state.sizes.set(path, info);
}

/**
 * Drop cached sizes affected by a change at one or more paths: equal keys,
 * ancestors (whose totals include the change), and descendants.
 * @param {string | string[]} paths
 * @returns {string[]} the dropped cache keys
 */
export function invalidateSizes(paths) {
  const affected = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (affected.length === 0) return [];
  const removed = [];
  for (const key of [...state.sizes.keys()]) {
    if (affected.some((path) => pathsOverlap(key, path))) {
      state.sizes.delete(key);
      removed.push(key);
    }
  }
  return removed;
}

/** @param {any | null} details */
export function setDetails(details) {
  state.details = details;
  state.detailsLoading = false;
  state.detailsError = null;
}

/** @param {string} error */
export function setDetailsError(error) {
  state.details = null;
  state.detailsLoading = false;
  state.detailsError = error;
}

/** @param {boolean} showFiles */
export function setShowFiles(showFiles) {
  state.filters.showFiles = Boolean(showFiles);
}

/** @param {boolean} showHidden */
export function setShowHidden(showHidden) {
  state.filters.showHidden = Boolean(showHidden);
}

/**
 * Replace the app preferences and mirror the two visibility filters. The
 * sheet and the toolbar both go through this so they can never disagree.
 * @param {Partial<typeof state.settings>} settings
 */
export function setSettings(settings) {
  const merged = { ...state.settings, ...(settings ?? {}) };
  const sort = normalizeSort(merged);
  merged.sortBy = sort.sortBy;
  merged.sortDir = sort.sortDir;
  merged.density = normalizeDensity(merged.density);
  state.settings = merged;
  state.filters.showFiles = Boolean(state.settings.showFiles);
  state.filters.showHidden = Boolean(state.settings.showHidden);
}

/** @param {string} query */
export function setSearch(query) {
  state.search = query;
}

/**
 * Start a new query: drop the previous result set and every merged row before
 * local or backend feedback is applied.
 */
export function beginSearch() {
  resetSearchState();
}

/**
 * Replace the authoritative result set. Matches that are not in a loaded
 * listing are merged into `childrenOf` as extras so an unopened branch or a
 * page beyond the 500-entry listing limit still renders its reveal path.
 *
 * @param {{ matches?: object[], truncated?: boolean, skipped?: number }} results
 */
export function setSearchResults(results) {
  clearSearchExtras();
  const matches = Array.isArray(results?.matches) ? results.matches : [];
  state.searchResults = matches.map(normalizeSearchNode);
  state.searchTruncated = Boolean(results?.truncated);
  state.searchSkipped = Number(results?.skipped ?? 0) || 0;
  state.searchCurrent = state.searchResults.length > 0 ? 0 : -1;
  state.searchReady = true;

  for (const node of state.searchResults) {
    if (isListedNode(node)) continue;
    state.searchExtras.set(node.path, node);
    state.nodes.set(node.path, node);
  }
}

/** Drop the result set, merged rows, and the current-match cursor. */
export function clearSearchResults() {
  resetSearchState();
}

/**
 * Point the stronger ring at one result without touching selection.
 * @param {number} index
 */
export function setSearchCurrent(index) {
  if (state.searchResults.length === 0) {
    state.searchCurrent = -1;
    return;
  }
  state.searchCurrent = Math.min(
    state.searchResults.length - 1,
    Math.max(0, Math.trunc(index)),
  );
}

/** The match the camera follows. @returns {NodeDto | null} */
export function currentSearchMatch() {
  return state.searchResults[state.searchCurrent] ?? null;
}

/** Paths of the authoritative result set. @returns {Set<string>} */
export function searchResultPaths() {
  return new Set(state.searchResults.map((node) => node.path));
}

function resetSearchState() {
  clearSearchExtras();
  state.searchResults = [];
  state.searchCurrent = -1;
  state.searchTruncated = false;
  state.searchSkipped = 0;
  state.searchReady = false;
}

function clearSearchExtras() {
  for (const [path, node] of state.searchExtras) {
    if (!isListedNode(node)) state.nodes.delete(path);
  }
  state.searchExtras.clear();
}

function isListedNode(node) {
  return Boolean(state.listings.get(node.parentId)?.paths.includes(node.path));
}

/**
 * Give a backend match the fields the renderer expects from a listing node.
 * Size, modified time, and errors stay unknown until the inspector asks for
 * them through `node_details`.
 * @param {any} match
 * @returns {NodeDto}
 */
function normalizeSearchNode(match) {
  const kind = match?.kind === "folder" ? "folder" : "file";
  return {
    id: match?.path ?? "",
    parentId: match?.parentId ?? null,
    name: match?.name ?? "",
    path: match?.path ?? "",
    kind,
    isSymlink: Boolean(match?.isSymlink),
    isPackage: Boolean(match?.isPackage),
    heavy: Boolean(match?.heavy),
    isHidden: Boolean(match?.isHidden),
    hasChildren: kind === "folder" ? true : null,
    childCount: null,
    size: null,
    modifiedAt: null,
    error: null,
  };
}

/**
 * Parent directory of a loaded node.
 * @param {string} path
 * @returns {string | null}
 */
export function parentOf(path) {
  if (!state.root) return null;
  if (path === state.root.path) return null;
  return state.nodes.get(path)?.parentId ?? null;
}

/**
 * Folder paths from the root down to `path` (exclusive of `path` when it is a
 * file; inclusive when it is a folder).
 * @param {string} path
 * @returns {string[]}
 */
export function ancestorsOf(path) {
  const chain = [];
  let current = path;
  const guard = new Set();
  while (current && !guard.has(current)) {
    guard.add(current);
    chain.push(current);
    current = parentOf(current);
  }
  return chain.reverse();
}

/** True when `path` is strictly inside the folder `ancestor`. */
export function isDescendant(path, ancestor) {
  if (!path || !ancestor || path === ancestor) return false;
  const separator =
    ancestor.includes("\\") && !ancestor.includes("/") ? "\\" : "/";
  const prefix = ancestor.endsWith(separator) ? ancestor : `${ancestor}${separator}`;
  return path.startsWith(prefix);
}

/** Start an inline rename or new-folder editor. */
export function beginEditing(editing) {
  state.editing = editing;
}

/** Close the inline editor without touching the filesystem. */
export function endEditing() {
  state.editing = null;
}

/** Folders used by Move To…: the root plus every loaded folder. */
export function knownFolders() {
  if (!state.root) return [];
  const folders = [
    { path: state.root.path, name: state.root.name, depth: 0 },
  ];
  for (const [path, node] of state.nodes) {
    if (path === state.root.path || node.kind !== "folder") continue;
    folders.push({ path, name: node.name, depth: ancestorsOf(path).length - 1 });
  }
  folders.sort(
    (left, right) =>
      left.depth - right.depth || left.name.localeCompare(right.name),
  );
  return folders;
}

/**
 * Forget everything read from disk after a batch, remapping the view state
 * through completed moves. Callers re-list the root and expanded folders.
 * @param {{ from: string, to: string }[]} moves
 */
export function reloadAfter(moves = []) {
  if (!state.root) return;
  const remap = (path) => {
    let next = path;
    for (const move of moves) {
      if (!move?.from || !move?.to || move.from === move.to) continue;
      if (next === move.from) next = move.to;
      else if (isDescendant(next, move.from)) {
        next = `${move.to}${next.slice(move.from.length)}`;
      }
    }
    return next;
  };
  const remapSet = (set) => new Set([...set].map(remap));

  state.expanded = remapSet(state.expanded);
  state.folded = remapSet(state.folded);
  state.deepLoaded = remapSet(state.deepLoaded);
  state.selection = remapSet(state.selection);
  state.selected = state.selected ? remap(state.selected) : null;
  state.selectionAnchor = state.selectionAnchor
    ? remap(state.selectionAnchor)
    : null;
  state.nodes = new Map();
  state.nodes.set(state.root.path, rootNode());
  state.listings = new Map();
  state.loading = new Set();
  state.editing = null;
  resetSearchState();
  resetDetails();
}

/** Child rows a card shows at rest before the `+N more` summary. */
export const MAX_PREVIEW_ROWS = 5;

/**
 * Cards that must render every child row instead of the 5-row preview.
 *
 * Selection owns its own card and the whole path down to it, so the selected
 * row and its connecting edges stay visible. A search keeps the path to every
 * match open, and an inline new-folder editor must not be pushed below the
 * summary. Disclosure follows selection only: an open descendant no longer
 * pins its parent open. `buildGroup` keeps just that child's anchor row in a
 * previewed parent, so the tree stays connected. Folded groups show only their
 * header and are unaffected.
 *
 * @returns {Set<string>}
 */
export function previewOwners() {
  const owners = new Set();
  if (!state.root) return owners;

  const addAncestors = (path, includeSelf = false) => {
    if (!path) return;
    // ancestorsOf returns root…path inclusive; drop the last step unless the
    // path itself is a card (the selected folder's own group).
    const chain = ancestorsOf(path);
    const end = includeSelf ? chain.length : chain.length - 1;
    for (let index = 0; index < end; index += 1) owners.add(chain[index]);
  };

  if (state.selected) {
    const node = nodeFor(state.selected);
    addAncestors(state.selected, node?.kind === "folder");
  }
  if (state.editing?.kind === "new" && state.editing.dir) {
    owners.add(state.editing.dir);
  }
  if (state.search.trim()) {
    const matches = state.searchReady ? state.searchResults : searchMatches();
    for (const match of matches) addAncestors(match.path);
  }
  return owners;
}

/**
 * A stable signature of the preview owners. Selection changes use it to tell
 * whether the card row counts changed and a structural rebuild is required.
 * @returns {string}
 */
export function previewSignature() {
  return JSON.stringify([...previewOwners()].sort());
}

/**
 * Build the visible tree consumed by the layout.
 *
 * Folders contribute a group only when they are expanded and not folded
 * underneath. A folded group contributes its header and nothing else. An
 * unfolded group renders at most `MAX_PREVIEW_ROWS` child rows unless it owns
 * the selection or a search path; the rest are counted by `moreCount` for the
 * `+N more` summary row. A card that does not own the selection still keeps the
 * anchor row of any expanded child so that child's card stays attached, and a
 * heavy folder stays at its preview behind a warning until `Load all`.
 * @returns {any | null}
 */
export function buildTree() {
  if (!state.root) return null;
  const seen = new Set();
  return buildGroup(state.root.path, 0, seen, {
    owners: previewOwners(),
    matches: directMatchPaths(),
  });
}

/** Paths of rows the live query matches directly (never whole subtrees). */
function directMatchPaths() {
  if (!state.search.trim()) return new Set();
  const nodes = state.searchReady ? state.searchResults : searchMatches();
  return new Set(nodes.map((node) => node.path));
}

function buildGroup(dir, depth, seen, context) {
  const node = nodeFor(dir);
  if (!node || seen.has(dir)) return null;
  seen.add(dir);
  const listing = state.listings.get(dir) ?? null;
  const allRows = childrenOf(dir).map((child) => ({
    node: child,
    expanded: canExpand(child) && state.expanded.has(child.path),
  }));
  const heavyGuard = Boolean(node.heavy) && !state.deepLoaded.has(dir);
  const group = {
    path: dir,
    node,
    depth,
    rows: allRows,
    rowCount: allRows.length,
    moreCount: 0,
    listing,
    loading: state.loading.has(dir),
    error: listing?.error ?? null,
    folded: state.folded.has(dir),
    heavyGuard,
    sizeInfo: state.sizes.get(dir) ?? null,
    total: listing?.total ?? node.childCount ?? allRows.length,
    truncated: listing?.truncated ?? false,
    children: [],
  };
  if (group.folded) return group;

  group.children = allRows
    .filter((row) => row.expanded && canExpand(row.node))
    .map((row) => buildGroup(row.node.path, depth + 1, seen, context))
    .filter(Boolean);

  // A rendered child card needs its parent row as the edge anchor, even when
  // that row falls past the preview. A guarded heavy folder also keeps the rows
  // a search matched directly so a reveal is visible.
  const anchored = new Set(group.children.map((child) => child.path));
  const previewNeeded =
    allRows.length > MAX_PREVIEW_ROWS &&
    (heavyGuard || !context.owners.has(dir));
  if (previewNeeded) {
    const lead = new Set(
      allRows.slice(0, MAX_PREVIEW_ROWS).map((row) => row.node.path),
    );
    group.rows = allRows.filter(
      (row) =>
        lead.has(row.node.path) ||
        anchored.has(row.node.path) ||
        (heavyGuard && context.matches.has(row.node.path)),
    );
  }
  // Before a listing exists only merged search rows are known, so the count of
  // hidden children is unknown; the warning shows the parent's total instead.
  group.moreCount =
    previewNeeded && listing?.loaded
      ? allRows.length - group.rows.length
      : 0;
  return group;
}

/**
 * Depth-first walk over every loaded, filter-visible node. Order is stable:
 * Rust returns siblings sorted by name, and loaded subtrees are visited in
 * that order even while folded.
 * @param {(node: NodeDto) => void} visit
 */
export function walkLoaded(visit) {
  if (!state.root) return;
  const seen = new Set();
  const walk = (dir) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    for (const child of childrenOf(dir)) {
      visit(child);
      if (child.kind === "folder" && canExpand(child) && state.listings.has(child.path)) {
        walk(child.path);
      }
    }
  };
  walk(state.root.path);
}

/**
 * Loaded names matching the search query, in tree order.
 * @returns {NodeDto[]}
 */
export function searchMatches() {
  const query = state.search.trim().toLowerCase();
  if (!query) return [];
  const matches = [];
  walkLoaded((node) => {
    if (node.name.toLowerCase().includes(query)) matches.push(node);
  });
  return matches;
}

/**
 * Unfold and expand every ancestor of each match so the match becomes visible.
 * @param {NodeDto[]} matches
 * @returns {boolean} true when the structure changed
 */
export function revealMatches(matches) {
  let changed = false;
  for (const match of matches) {
    let dir = parentOf(match.path);
    const guard = new Set();
    while (dir && !guard.has(dir)) {
      guard.add(dir);
      if (state.folded.has(dir)) {
        state.folded.delete(dir);
        changed = true;
      }
      if (dir !== state.root?.path && !state.expanded.has(dir)) {
        state.expanded.add(dir);
        changed = true;
      }
      dir = parentOf(dir);
    }
  }
  return changed;
}

/** Loaded node/folder/file totals, excluding the synthetic root node. */
export function loadedStats() {
  let files = 0;
  let folders = 0;
  for (const [path, node] of state.nodes) {
    if (path === state.root?.path) continue;
    // Matches merged into unopened branches are not loaded rows yet.
    if (state.searchExtras.has(path)) continue;
    if (node.kind === "folder") folders += 1;
    else files += 1;
  }
  return { total: files + folders, files, folders };
}

/**
 * The visible tree in reading order: each row followed by the expanded child
 * group anchored on it. The root group header is included because it has no
 * row of its own; other group headers duplicate a folder row, so leaving them
 * out keeps one arrow-key stop per item. Arrow-key navigation and the roving
 * tab stop both consume this plain array.
 * @returns {{ path: string, kind: "group" | "folder" | "file", depth: number, expanded: boolean }[]}
 */
export function visibleOrder() {
  const order = [];
  const tree = buildTree();
  if (!tree) return order;
  const rootPath = state.root?.path ?? null;
  const visit = (group) => {
    const children = new Map();
    for (const child of group.children) children.set(child.path, child);
    if (group.path === rootPath) {
      order.push({
        path: group.path,
        kind: "group",
        depth: group.depth,
        expanded: !group.folded,
      });
    }
    if (group.folded) return;
    for (const row of group.rows) {
      order.push({
        path: row.node.path,
        kind: row.node.kind,
        depth: group.depth + 1,
        expanded: Boolean(row.expanded),
      });
      const child = children.get(row.node.path);
      if (child) visit(child);
    }
  };
  visit(tree);
  return order;
}

/**
 * Loaded folders that should be auto-expanded for the initial depth setting.
 * Depth 1 shows the root only, depth 2 expands the root's folders, and so on.
 * @param {string} dir
 * @returns {NodeDto[]}
 */
export function expandableChildren(dir) {
  return childrenOf(dir).filter(
    (node) => canExpand(node) && node.hasChildren !== false,
  );
}
