/**
 * Graph layout, DOM rendering, edges, and the pan/zoom viewport.
 *
 * Layout is a pure function of the visible tree: post-order measurement,
 * top-down placement, one group card per directory, one row per visible child.
 * Structural changes rebuild the DOM; selection, search, and pan/zoom only
 * touch classes or the single transform on `#world`.
 */

import { fallbackIconUrl, iconSvg } from "./icons.js";
import { formatBytes, friendlyError, isPermissionError } from "./format.js";

export const COLUMN_WIDTH = 204;
export const COLUMN_PITCH = 290;
export const HEADER_HEIGHT = 28;
export const ROW_HEIGHT = 28;
export const GROUP_PADDING = 4;
export const SIBLING_GAP = 12;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
export const OVERVIEW_ZOOM = 0.5;
export const ROW_INSET = 4;

const ICON_CONCURRENCY = 8;

/** Camera ease used by a user-driven expand or collapse. */
export const STRUCTURE_CAMERA_DURATION = 300;

/**
 * Viewport-local box of one layout item. `anchorX`/`anchorY` are the point a
 * camera move keeps stable: a card's header centre or a row's centre.
 * @param {{ x: number, y: number, width: number, height: number, headerHeight: number, anchorY: number }} item
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 */
export function viewportRectForItem(item, pan, scale) {
  const left = pan.x + item.x * scale;
  const top = pan.y + item.y * scale;
  return {
    x: left,
    y: top,
    width: item.width * scale,
    height: item.height * scale,
    anchorX: left + (item.width / 2) * scale,
    anchorY: pan.y + item.anchorY * scale,
  };
}

/**
 * The pan that places an item's anchor at a viewport-local point. The point
 * defaults to the viewport centre, which is what a search reveal uses; a
 * collapse passes the point the closed card occupied.
 * @param {{ x: number, y: number, width: number, anchorY: number }} item
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} scale
 * @param {{ x: number, y: number } | null} [point]
 */
export function cameraPanForItem(item, viewportSize, scale, point = null) {
  const target = point ?? {
    x: viewportSize.width / 2,
    y: viewportSize.height / 2,
  };
  return {
    x: target.x - (item.x + item.width / 2) * scale,
    y: target.y - item.anchorY * scale,
  };
}

/**
 * True when an item's header band is fully inside the viewport. A card can be
 * taller than the viewport, so visibility is judged on its header, not its
 * whole body. Used to decide whether an expand may move the camera at all.
 * @param {{ x: number, y: number, width: number, headerHeight: number }} item
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [margin]
 */
export function itemHeaderVisible(item, pan, scale, viewportSize, margin = 0) {
  const left = pan.x + item.x * scale;
  const top = pan.y + item.y * scale;
  return (
    left >= margin &&
    top >= margin &&
    left + item.width * scale <= viewportSize.width - margin &&
    top + item.headerHeight * scale <= viewportSize.height - margin
  );
}

/**
 * Minimal pan delta that brings `rect` (already in viewport-local coordinates)
 * inside the viewport margins. A box that fits shifts only by the missing
 * edge delta; a box that is larger than the available viewport on an axis
 * keeps its leading edge inside the margin band instead of being recentred.
 * @param {{ x: number, y: number, width: number, height: number }} rect
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [margin]
 * @returns {{ x: number, y: number }}
 */
export function minimalPanDelta(rect, viewportSize, margin = 8) {
  return {
    x: axisPanDelta(rect.x, rect.width, viewportSize.width, margin),
    y: axisPanDelta(rect.y, rect.height, viewportSize.height, margin),
  };
}

function axisPanDelta(start, size, extent, margin) {
  const min = margin;
  const max = Math.max(min, extent - margin);
  if (size > max - min) {
    if (start < min) return min - start;
    if (start > max) return max - start;
    return 0;
  }
  if (start < min) return min - start;
  if (start + size > max) return max - (start + size);
  return 0;
}

/**
 * Convert a world-space box through the camera transform into viewport-local
 * coordinates.
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 */
export function worldBoxToViewport(box, pan, scale) {
  return {
    x: pan.x + box.x * scale,
    y: pan.y + box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
  };
}

/**
 * `minimalPanDelta` for a world-space box and the current camera.
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [margin]
 */
export function minimalPanDeltaForWorldRect(
  box,
  pan,
  scale,
  viewportSize,
  margin = 8,
) {
  return minimalPanDelta(
    worldBoxToViewport(box, pan, scale),
    viewportSize,
    margin,
  );
}

/**
 * The visible tree node shape produced by `store.buildTree`.
 * @typedef {object} GroupModel
 * @property {string} path
 * @property {any} node
 * @property {number} depth
 * @property {{ node: any, expanded: boolean }[]} rows
 * @property {number} rowCount
 * @property {number} moreCount
 * @property {any | null} listing
 * @property {boolean} folded
 * @property {boolean} loading
 * @property {string | null} error
 * @property {number} total
 * @property {boolean} truncated
 * @property {boolean} heavyGuard
 * @property {GroupModel[]} children
 */

/**
 * Measure and place the whole visible tree.
 * @param {GroupModel | null} tree
 * @param {{ kind: "rename" | "new", dir: string, path?: string } | null} [editing]
 */
export function computeLayout(tree, editing = null) {
  if (!tree) {
    return { width: 0, height: 0, groups: [], rows: [], edges: [] };
  }
  const measured = measure(tree, editing);
  const groups = [];
  const rows = [];
  const edges = [];
  place(measured, 0, 0, groups, rows, edges);

  let width = 0;
  let height = 0;
  for (const group of groups) {
    width = Math.max(width, group.x + COLUMN_WIDTH);
    height = Math.max(height, group.y + group.height);
  }
  return { width, height, groups, rows, edges };
}

/**
 * Stabilize a freshly computed layout against the previous one.
 *
 * Existing cards keep their previous world y unless another card in the same
 * column forces them down; the anchor card (when both layouts contain it) is
 * pinned to its previous y. When a previous card disappears, remaining
 * non-anchor cards below the freed interval may compact upward toward their
 * preferred (parent-row aligned, else computed) y without crossing an occupied
 * card or the anchor.
 *
 * Newly added cards then pack into the first free interval of their column
 * starting at the vertical position of their parent row in the reconciled
 * layout (or their computed y when the parent row is missing). They never push
 * settled cards. Rows, edges, and bounds are rebuilt from the reconciled card
 * positions so every endpoint stays attached.
 *
 * @param {{ groups: any[], rows?: any[], edges?: any[], width?: number, height?: number } | null} previous
 * @param {ReturnType<typeof computeLayout>} next
 * @param {{ anchorPath?: string | null }} [options]
 */
export function reconcileLayout(previous, next, { anchorPath = null } = {}) {
  if (!next || next.groups.length === 0) {
    return { width: 0, height: 0, groups: [], rows: [], edges: [] };
  }
  const EPSILON = 0.001;
  const previousGroups = new Map(
    (previous?.groups ?? []).map((group) => [group.path, group]),
  );
  const nextByPath = new Map(next.groups.map((group) => [group.path, group]));
  const removedGroups = (previous?.groups ?? []).filter(
    (group) => !nextByPath.has(group.path),
  );
  // Parent row relation for each rendered child card, straight from the
  // layout's edges so a child without an anchor row falls back to its computed y.
  /** @type {Map<string, { parentPath: string, rowIndex: number }>} */
  const parentRows = new Map();
  for (const edge of next.edges ?? []) {
    const parent = nextByPath.get(edge.from);
    if (!parent) continue;
    const rowIndex = parent.rows.findIndex(
      (row) => row.node.path === edge.childPath,
    );
    if (rowIndex >= 0) {
      parentRows.set(edge.childPath, { parentPath: edge.from, rowIndex });
    }
  }

  /** @type {Map<number, any[]>} */
  const columns = new Map();
  for (const group of next.groups) {
    const column = columns.get(group.x) ?? [];
    column.push(group);
    columns.set(group.x, column);
  }
  /** @type {Map<string, number>} */
  const placedY = new Map();
  const byComputedOrder = (left, right) =>
    left.y - right.y || left.path.localeCompare(right.path);
  const belowRemovedInterval = (y) =>
    removedGroups.some(
      (removed) => y >= removed.y + removed.height - EPSILON,
    );
  // Preferred y follows the parent row in the reconciled layout. Columns are
  // processed left to right, so the parent's card is already settled here.
  const preferredY = (group) => {
    let preferred = group.y;
    const relation = parentRows.get(group.path);
    if (relation) {
      const parentY = placedY.get(relation.parentPath);
      if (parentY != null) {
        const rowTop =
          parentY +
          HEADER_HEIGHT +
          GROUP_PADDING +
          relation.rowIndex * ROW_HEIGHT;
        preferred = rowTop + ROW_HEIGHT / 2 - HEADER_HEIGHT / 2;
      }
    }
    return Math.max(0, preferred);
  };

  // Columns left to right: a parent column is settled before its children's
  // column, so a new child can align to its parent row's reconciled y.
  for (const x of [...columns.keys()].sort((left, right) => left - right)) {
    const column = columns.get(x);
    const existing = column
      .filter((group) => previousGroups.has(group.path))
      .sort(byComputedOrder);
    const added = column.filter((group) => !previousGroups.has(group.path));
    const desiredOldY = (group) => previousGroups.get(group.path).y;
    const anchorIndex =
      anchorPath && previousGroups.has(anchorPath)
        ? existing.findIndex((group) => group.path === anchorPath)
        : -1;

    /** @type {{ group: any, y: number }[]} */
    const settled = [];
    if (anchorIndex < 0) {
      let floor = -Infinity;
      for (const group of existing) {
        const y = Math.max(desiredOldY(group), floor);
        settled.push({ group, y });
        floor = y + group.height;
      }
    } else {
      const anchor = existing[anchorIndex];
      const anchorY = desiredOldY(anchor);
      const before = [];
      let floor = -Infinity;
      for (let index = 0; index < anchorIndex; index += 1) {
        const group = existing[index];
        const y = Math.max(desiredOldY(group), floor);
        before.push({ group, y });
        floor = y + group.height;
      }
      // Cards before the anchor in the same column never push the anchor down:
      // if growth makes them collide, pack them back upward out of its way.
      if (before.length > 0 && floor > anchorY) {
        let limit = anchorY;
        for (let index = before.length - 1; index >= 0; index -= 1) {
          const entry = before[index];
          entry.y = Math.min(
            desiredOldY(entry.group),
            limit - entry.group.height,
          );
          limit = entry.y;
        }
        if (before[0].y < 0) {
          let cursor = 0;
          for (const entry of before) {
            entry.y = Math.max(desiredOldY(entry.group), cursor);
            cursor = entry.y + entry.group.height;
          }
        }
      }
      for (const entry of before) settled.push(entry);
      const placedAnchorY = Math.max(
        anchorY,
        before.length > 0
          ? before[before.length - 1].y +
              before[before.length - 1].group.height
          : anchorY,
      );
      settled.push({ group: anchor, y: placedAnchorY });
      let cursor = placedAnchorY + anchor.height;
      for (let index = anchorIndex + 1; index < existing.length; index += 1) {
        const group = existing[index];
        const y = Math.max(desiredOldY(group), cursor);
        settled.push({ group, y });
        cursor = y + group.height;
      }
    }

    // Collapse compaction: only when a previous card actually disappeared,
    // cards under its freed interval may move up toward their preferred y.
    // The anchor never moves, and no card crosses a settled one.
    /** @type {{ group: any, y: number }[]} */
    const compacted = [];
    let topLimit = 0;
    for (const entry of settled) {
      const group = entry.group;
      const isAnchor = anchorIndex >= 0 && group.path === anchorPath;
      let y = entry.y;
      if (
        !isAnchor &&
        removedGroups.length > 0 &&
        belowRemovedInterval(entry.y)
      ) {
        const preferred = preferredY(group);
        if (preferred < entry.y - EPSILON) {
          const candidate = Math.max(topLimit, preferred);
          if (candidate < entry.y) y = candidate;
        }
      }
      compacted.push({ group, y });
      placedY.set(group.path, y);
      topLimit = y + group.height;
    }

    /** @type {{ start: number, end: number }[]} */
    const occupied = compacted
      .map(({ group, y }) => ({ start: y, end: y + group.height }))
      .sort((left, right) => left.start - right.start || left.end - right.end);

    const addedEntries = added
      .map((group) => ({ group, preferred: preferredY(group) }))
      .sort(
        (left, right) =>
          left.preferred - right.preferred ||
          left.group.path.localeCompare(right.group.path),
      );

    for (const { group, preferred } of addedEntries) {
      let y = preferred;
      // Walk down through occupied intervals until this card's full height fits.
      for (;;) {
        let blockerEnd = -Infinity;
        for (const interval of occupied) {
          if (
            interval.start < y + group.height - EPSILON &&
            interval.end > y + EPSILON &&
            interval.end > blockerEnd
          ) {
            blockerEnd = interval.end;
          }
        }
        if (!Number.isFinite(blockerEnd)) break;
        y = blockerEnd;
      }
      placedY.set(group.path, y);
      occupied.push({ start: y, end: y + group.height });
      occupied.sort(
        (left, right) => left.start - right.start || left.end - right.end,
      );
    }
  }

  const groups = next.groups.map((group) => ({
    ...group,
    y: placedY.get(group.path) ?? group.y,
  }));
  const byPath = new Map(groups.map((group) => [group.path, group]));
  const rows = [];
  const edges = [];
  for (const group of groups) {
    if (group.folded) continue;
    group.rows.forEach((row, index) => {
      rows.push({
        node: row.node,
        dir: group.path,
        expanded: row.expanded,
        x: group.x + ROW_INSET,
        y: group.y + HEADER_HEIGHT + GROUP_PADDING + index * ROW_HEIGHT,
        width: COLUMN_WIDTH - ROW_INSET * 2,
        height: ROW_HEIGHT,
      });
    });
  }
  for (const edge of next.edges) {
    const parent = byPath.get(edge.from);
    const child = byPath.get(edge.childPath);
    if (!parent || !child) continue;
    const rowIndex = parent.rows.findIndex(
      (row) => row.node.path === edge.childPath,
    );
    if (rowIndex < 0) continue;
    edges.push({
      from: parent.path,
      childPath: child.path,
      x1: parent.x + COLUMN_WIDTH - ROW_INSET,
      y1:
        parent.y +
        HEADER_HEIGHT +
        GROUP_PADDING +
        rowIndex * ROW_HEIGHT +
        ROW_HEIGHT / 2,
      x2: child.x,
      y2: child.y + HEADER_HEIGHT / 2,
    });
  }
  let width = 0;
  let height = 0;
  for (const group of groups) {
    width = Math.max(width, group.x + COLUMN_WIDTH);
    height = Math.max(height, group.y + group.height);
  }
  return { width, height, groups, rows, edges };
}

function measure(group, editing) {
  const rows = group.rows.length;
  const note = noteFor(group);
  const editorSlot = editing?.kind === "new" && editing.dir === group.path;
  const summarySlot = showsMore(group) ? 1 : 0;
  // The heavy warning is two lines: what the folder is and its Load all action.
  const noteSlots = note ? (note.kind === "heavy" ? 2 : 1) : 0;
  const slots = rows + summarySlot + noteSlots + (editorSlot ? 1 : 0);
  const ownHeight = group.folded
    ? HEADER_HEIGHT
    : HEADER_HEIGHT + GROUP_PADDING * 2 + slots * ROW_HEIGHT;

  const children = [];
  if (!group.folded) {
    let cursor = 0;
    for (const child of group.children) {
      const childMeasure = measure(child, editing);
      childMeasure.relTop = cursor;
      cursor += childMeasure.subtreeHeight + SIBLING_GAP;
      children.push(childMeasure);
    }
  }

  // A parent card is centred on the span of its direct children's cards, not
  // anchored to its first row. The span can sit above the subtree origin when
  // children extend further down than up; normalize so every subtree starts
  // at y=0 and the root render needs no negative-coordinate clipping.
  let ownTop = 0;
  if (children.length > 0) {
    const first = children[0];
    const last = children[children.length - 1];
    const spanTop = first.relTop + first.ownTop;
    const spanBottom = last.relTop + last.ownTop + last.ownHeight;
    ownTop = (spanTop + spanBottom) / 2 - HEADER_HEIGHT / 2;
  }
  if (ownTop < 0) {
    const shift = -ownTop;
    ownTop = 0;
    for (const child of children) child.relTop += shift;
  }

  let subtreeHeight = ownTop + ownHeight;
  if (children.length > 0) {
    const last = children[children.length - 1];
    subtreeHeight = Math.max(subtreeHeight, last.relTop + last.subtreeHeight);
  }

  return { group, ownHeight, ownTop, subtreeHeight, children, relTop: 0 };
}

function place(measured, x, y, groups, rows, edges) {
  const group = measured.group;
  const top = y + measured.ownTop;
  groups.push({ ...group, x, y: top, width: COLUMN_WIDTH, height: measured.ownHeight });

  if (group.folded) return;

  group.rows.forEach((row, index) => {
    rows.push({
      node: row.node,
      dir: group.path,
      expanded: row.expanded,
      x: x + ROW_INSET,
      y: top + HEADER_HEIGHT + GROUP_PADDING + index * ROW_HEIGHT,
      width: COLUMN_WIDTH - ROW_INSET * 2,
      height: ROW_HEIGHT,
    });
  });

  for (const child of measured.children) {
    const rowIndex = group.rows.findIndex((row) => row.node.path === child.group.path);
    // Invariant: the store keeps a card full whenever one of its rows owns a
    // rendered child card, so the anchor row always exists. If that ever slips,
    // skip the edge instead of anchoring it to the wrong row.
    if (rowIndex >= 0) {
      const childOrigin = y + child.relTop;
      edges.push({
        from: group.path,
        childPath: child.group.path,
        x1: x + COLUMN_WIDTH - ROW_INSET,
        y1:
          top +
          HEADER_HEIGHT +
          GROUP_PADDING +
          rowIndex * ROW_HEIGHT +
          ROW_HEIGHT / 2,
        x2: x + COLUMN_PITCH,
        y2: childOrigin + child.ownTop + HEADER_HEIGHT / 2,
      });
    }
    place(child, x + COLUMN_PITCH, y + child.relTop, groups, rows, edges);
  }
}

/**
 * True when the card renders the `+N more` summary row. A guarded heavy folder
 * never shows it: its warning carries the total and the Load all action, and
 * the layout must not reserve the pill's slot either.
 * @param {GroupModel} group
 */
export function showsMore(group) {
  return !group.heavyGuard && group.moreCount > 0;
}

/**
 * A one-line state in place of rows: loading, empty, filtered, or an error.
 * @param {GroupModel} group
 */
export function noteFor(group) {
  if (group.error) {
    const friendly = friendlyError(group.error);
    return {
      kind: isPermissionError(group.error) ? "permission" : "error",
      text: isPermissionError(group.error) ? "Permission denied" : friendly.message,
      retry: true,
    };
  }
  if (group.heavyGuard) {
    return {
      kind: "heavy",
      text: "This folder can contain thousands of items.",
      total: group.total,
      loadAll: true,
    };
  }
  if (!group.listing?.loaded) {
    if (group.loading) return { kind: "loading", text: "Loading…", retry: false };
    return { kind: "empty", text: "Not loaded", retry: true };
  }
  if (group.rows.length === 0) {
    if (group.total > 0) {
      return { kind: "filtered", text: "No items match the filters", retry: false };
    }
    return { kind: "empty", text: "Empty folder", retry: false };
  }
  return null;
}

/**
 * Create the graph view on the static shell.
 *
 * @param {object} options
 * @param {HTMLElement} options.viewport
 * @param {HTMLElement} options.world
 * @param {SVGElement} options.edgeLayer
 * @param {HTMLElement} options.groupsLayer
 * @param {(command: string, args?: object) => Promise<any>} options.invoke
 * @param {() => string | null} options.getRootId
 * @param {(path: string, event?: MouseEvent | KeyboardEvent, context?: { header?: boolean }) => void} options.onSelect
 * @param {(path: string, expanded: boolean) => void} options.onToggleExpand
 * @param {(path: string) => void} options.onToggleFold
 * @param {(dir: string) => void} options.onRetry
 * @param {(path: string) => void} [options.onLoadAll]
 * @param {() => void} options.onBackgroundClick
 * @param {(path: string) => void} [options.onRenameRequested]
 * @param {(path: string, value: string) => void} [options.onRenameCommit]
 * @param {() => void} [options.onRenameCancel]
 * @param {(dir: string, value: string) => void} [options.onNewFolderCommit]
 * @param {() => void} [options.onNewFolderCancel]
 * @param {(path: string, event: MouseEvent) => void} [options.onContextMenu]
 * @param {(percent: number) => void} [options.onZoomChange]
 */
export function createGraphView(options) {
  const {
    viewport,
    world,
    edgeLayer,
    groupsLayer,
    invoke,
    getRootId,
    onSelect,
    onToggleExpand,
    onToggleFold,
    onRetry,
    onLoadAll,
    onBackgroundClick,
    onRenameRequested,
    onRenameCommit,
    onRenameCancel,
    onNewFolderCommit,
    onNewFolderCancel,
    onContextMenu,
    onZoomChange,
  } = options;

  let layout = { width: 0, height: 0, groups: [], rows: [], edges: [] };
  let scale = 1;
  let pan = { x: 44, y: 40 };
  let isPanning = false;
  let panStart = { x: 0, y: 0 };
  let moved = false;
  let cameraFrame = 0;
  /** @type {Set<{ frame: number }>} */
  const edgeTweens = new Set();

  /** @type {Map<string, HTMLElement>} */
  const rowElements = new Map();
  /** @type {Map<string, HTMLElement>} */
  const groupElements = new Map();
  /** @type {{ path: SVGPathElement, dot: SVGCircleElement, childPath: string }[]} */
  let edgeElements = [];
  let selectedPath = null;
  let selectedPaths = new Set();
  let selectedAncestors = new Set();
  let tabStop = null;
  let editing = null;
  let matchPaths = new Set();
  let searchQuery = "";
  let currentMatchPath = null;
  let planSources = new Set();
  let planDestinations = new Set();

  // Icon loading: bounded concurrency, one cache, fallbacks never break a row.
  const iconCache = new Map();
  const iconFailed = new Set();
  /** @type {Map<string, Set<HTMLImageElement>>} */
  const iconWaiters = new Map();
  const iconQueue = [];
  const iconQueued = new Set();
  let iconActive = 0;

  function requestIcon(path, image, isFolder) {
    const cached = iconCache.get(path);
    if (cached) {
      image.src = cached;
      return;
    }
    image.src = fallbackIconUrl(isFolder);
    if (iconFailed.has(path)) return;
    let waiters = iconWaiters.get(path);
    if (!waiters) {
      waiters = new Set();
      iconWaiters.set(path, waiters);
    }
    waiters.add(image);
    if (!iconQueued.has(path)) {
      iconQueued.add(path);
      iconQueue.push(path);
      pumpIcons();
    }
  }

  function pumpIcons() {
    while (iconActive < ICON_CONCURRENCY && iconQueue.length > 0) {
      const path = iconQueue.shift();
      iconQueued.delete(path);
      const rootId = getRootId();
      if (!rootId) continue;
      iconActive += 1;
      invoke("get_icon", { rootId, path })
        .then((url) => {
          if (typeof url !== "string" || !url.startsWith("data:")) return;
          iconCache.set(path, url);
          for (const image of iconWaiters.get(path) ?? []) image.src = url;
        })
        .catch(() => {
          // Keep the inline fallback and remember the failure so a structural
          // rebuild does not queue the same doomed request again.
          iconFailed.add(path);
        })
        .finally(() => {
          iconWaiters.delete(path);
          iconActive -= 1;
          pumpIcons();
        });
    }
  }

  function onPointerDown(event) {
    if (event.button !== 0) return;
    if (event.target.closest(".dir-group, button, a, input, .welcome, .banner")) return;
    cancelCamera();
    isPanning = true;
    moved = false;
    panStart = { x: event.clientX - pan.x, y: event.clientY - pan.y };
    viewport.classList.add("is-panning");
    try {
      viewport.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointers and some webviews refuse capture; panning still works.
    }
  }

  function onPointerMove(event) {
    if (!isPanning) return;
    const nextX = event.clientX - panStart.x;
    const nextY = event.clientY - panStart.y;
    if (Math.abs(nextX - pan.x) > 2 || Math.abs(nextY - pan.y) > 2) moved = true;
    pan = { x: nextX, y: nextY };
    applyTransform();
  }

  function onPointerUp(event) {
    if (!isPanning) return;
    isPanning = false;
    viewport.classList.remove("is-panning");
    try {
      viewport.releasePointerCapture?.(event.pointerId);
    } catch {
      // Capture is released implicitly after pointerup in most engines.
    }
    if (!moved) onBackgroundClick();
  }

  function onWheel(event) {
    cancelCamera();
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.0025);
      zoomAt(event.clientX, event.clientY, factor);
      return;
    }
    event.preventDefault();
    pan = { x: pan.x - event.deltaX, y: pan.y - event.deltaY };
    applyTransform();
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = viewport.getBoundingClientRect();
    const pointX = clientX - rect.left;
    const pointY = clientY - rect.top;
    const next = clampScale(scale * factor);
    if (next === scale) return;
    pan = {
      x: pointX - ((pointX - pan.x) * next) / scale,
      y: pointY - ((pointY - pan.y) * next) / scale,
    };
    scale = next;
    applyTransform();
  }

  function clampScale(value) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  }

  function applyTransform() {
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    world.classList.toggle("is-overview", scale < OVERVIEW_ZOOM);
    onZoomChange?.(Math.round(scale * 100));
  }

  /**
   * Fit the viewport. Pass `maxDepth` to frame only group cards at or above
   * that layout depth (0 is the root); the Fit button and Cmd/Ctrl+0 fit the
   * whole loaded tree.
   * @param {{ maxDepth?: number | null }} [options]
   */
  function fit({ maxDepth = null } = {}) {
    cancelCamera();
    const rect = viewport.getBoundingClientRect();
    const bounds = fitBounds(maxDepth);
    const width = Math.max(bounds.width, 1);
    const height = Math.max(bounds.height, 1);
    const padding = 56;
    const fitScale = Math.min(
      1,
      (rect.width - padding * 2) / width,
      (rect.height - padding * 2) / height,
    );
    scale = clampScale(fitScale);
    pan = {
      x: (rect.width - width * scale) / 2 - bounds.x * scale,
      y: (rect.height - height * scale) / 2 - bounds.y * scale,
    };
    applyTransform();
  }

  /** Bounding box of all cards, or just the shallow ones for a focus fit. */
  function fitBounds(maxDepth) {
    const groups =
      maxDepth == null
        ? layout.groups
        : layout.groups.filter((group) => group.depth <= maxDepth);
    if (groups.length === 0) {
      return { x: 0, y: 0, width: layout.width, height: layout.height };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const group of groups) {
      minX = Math.min(minX, group.x);
      minY = Math.min(minY, group.y);
      maxX = Math.max(maxX, group.x + COLUMN_WIDTH);
      maxY = Math.max(maxY, group.y + group.height);
    }
    return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
  }

  function zoomBy(factor) {
    cancelCamera();
    const rect = viewport.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  /**
   * Center a node. `animate` runs a ~350 ms ease-in-out camera move instead of
   * the `.world` CSS transition; the rAF path disables that transition first.
   * Search reveals keep this row-first, centred behaviour.
   * @param {string} path
   * @param {{ animate?: boolean, duration?: number }} [options]
   */
  function focusPath(path, { animate = false, duration = 350 } = {}) {
    const item = layoutItem(path);
    if (!item) return false;
    const rect = viewport.getBoundingClientRect();
    moveCameraTo(cameraPanForItem(item, rect, scale), { animate, duration });
    return true;
  }

  /**
   * The layout entry for a path. `preferGroup` picks the expanded card over the
   * folder's row in its parent, which is what expand/collapse tracking wants;
   * the default matches `focusPath` (row first) so search stays unchanged.
   * @param {string} path
   * @param {{ preferGroup?: boolean }} [options]
   */
  function layoutItem(path, { preferGroup = false } = {}) {
    const group = layout.groups.find((entry) => entry.path === path);
    const row = layout.rows.find((entry) => entry.node.path === path);
    if (group && (preferGroup || !row)) return groupItem(group);
    if (row) return rowItem(row);
    return null;
  }

  function groupItem(group) {
    return {
      kind: "group",
      x: group.x,
      y: group.y,
      width: COLUMN_WIDTH,
      height: group.height,
      headerHeight: HEADER_HEIGHT,
      anchorY: group.y + HEADER_HEIGHT / 2,
    };
  }

  function rowItem(row) {
    return {
      kind: "row",
      x: row.x,
      y: row.y,
      width: row.width,
      height: row.height,
      headerHeight: row.height,
      anchorY: row.y + row.height / 2,
    };
  }

  /**
   * One camera path for every move. `animate` runs the single ease-in-out rAF
   * tween; otherwise the final position applies immediately. Every caller goes
   * through `cancelCamera()` first, so Fit, zoom, and pan always win.
   * @param {{ x: number, y: number }} target
   * @param {{ animate?: boolean, duration?: number }} [options]
   */
  function moveCameraTo(target, { animate = false, duration = 350 } = {}) {
    cancelCamera();
    // A camera move to where the camera already sits is not a move: collapsing
    // the root card, or expanding a visible row, must leave the transform alone.
    if (Math.abs(target.x - pan.x) < 0.5 && Math.abs(target.y - pan.y) < 0.5) {
      return;
    }
    if (!animate || !animationsEnabled()) {
      pan = target;
      applyTransform();
      return;
    }

    const start = { ...pan };
    const startTime = performance.now();
    const durationMs = Math.max(1, Number(duration) || 350);
    world.classList.add("is-camera-animating");
    const step = (now) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      // ease-in-out cubic.
      const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      pan = {
        x: start.x + (target.x - start.x) * eased,
        y: start.y + (target.y - start.y) * eased,
      };
      applyTransform();
      if (t < 1) {
        cameraFrame = requestAnimationFrame(step);
      } else {
        cameraFrame = 0;
        world.classList.remove("is-camera-animating");
      }
    };
    cameraFrame = requestAnimationFrame(step);
  }

  /**
   * The card's (or row's) viewport-local box and anchor. Cards win over rows so
   * expand and collapse track the card a user just closed, not the row inside
   * its parent. Returns null when the path is not rendered.
   * @param {string} path
   */
  function viewportRectOf(path) {
    const item = layoutItem(path, { preferGroup: true });
    if (!item) return null;
    const rect = viewport.getBoundingClientRect();
    const geometry = viewportRectForItem(item, pan, scale);
    return {
      ...geometry,
      kind: item.kind,
      headerHeight: item.headerHeight * scale,
      visible:
        geometry.anchorX >= 0 &&
        geometry.anchorX <= rect.width &&
        geometry.anchorY >= 0 &&
        geometry.anchorY <= rect.height,
    };
  }

  /**
   * Bring one or more rows/cards into view by only the missing delta. Resolves
   * each target row-first unless `preferGroup` is set (for card reveals), then
   * computes the union viewport box and pans minimally. No target changes when
   * everything already fits; no centred fallback or Fit is ever used.
   * @param {(string | { path: string, preferGroup?: boolean })[] | string | { path: string, preferGroup?: boolean }} targets
   * @param {{ animate?: boolean, duration?: number, margin?: number }} [options]
   */
  function revealPathsMinimally(
    targets,
    { animate = true, duration = STRUCTURE_CAMERA_DURATION, margin = 8 } = {},
  ) {
    cancelCamera();
    const list = Array.isArray(targets) ? targets : targets ? [targets] : [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = 0;
    for (const target of list) {
      const descriptor = typeof target === "string" ? { path: target } : target;
      if (!descriptor?.path) continue;
      const item = layoutItem(descriptor.path, {
        preferGroup: descriptor.preferGroup === true,
      });
      if (!item) continue;
      const box = viewportRectForItem(item, pan, scale);
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
      found += 1;
    }
    if (found === 0) return false;
    const rect = viewport.getBoundingClientRect();
    const delta = minimalPanDelta(
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      { width: rect.width, height: rect.height },
      margin,
    );
    if (Math.abs(delta.x) < 0.5 && Math.abs(delta.y) < 0.5) return false;
    moveCameraTo(
      { x: pan.x + delta.x, y: pan.y + delta.y },
      { animate, duration },
    );
    return true;
  }

  function cancelCamera() {
    if (cameraFrame) {
      cancelAnimationFrame(cameraFrame);
      cameraFrame = 0;
    }
    world.classList.remove("is-camera-animating");
  }

  /**
   * Center a node and move DOM focus to its row or group header.
   * `moveCamera: false` leaves the camera alone, for callers that already ran
   * exactly one camera move (keyboard collapse/expand). Keyboard focus moves
   * the camera only by the minimal reveal delta, never by centring.
   * @param {string} path
   * @param {{ moveCamera?: boolean }} [options]
   */
  function focusItem(path, { moveCamera = true } = {}) {
    const element = elementFor(path);
    if (!element) return false;
    if (moveCamera) {
      revealPathsMinimally([{ path, preferGroup: false }], {
        animate: true,
        duration: STRUCTURE_CAMERA_DURATION,
      });
    }
    setTabStop(path);
    element.focus({ preventScroll: true });
    return true;
  }

  function edgePathData(edge) {
    const control = (edge.x2 - edge.x1) * 0.5;
    return `M ${edge.x1} ${edge.y1} C ${edge.x1 + control} ${edge.y1}, ${edge.x2 - control} ${edge.y2}, ${edge.x2} ${edge.y2}`;
  }

  function applyEdgeGeometry(pathElement, dot, edge) {
    pathElement.setAttribute("d", edgePathData(edge));
    dot.setAttribute("cx", String(edge.x1));
    dot.setAttribute("cy", String(edge.y1));
  }

  function render(tree, renderOptions = {}) {
    cancelEdgeAnimations();
    if (renderOptions.anchorPath || renderOptions.animate === true) {
      cancelCamera();
    }
    const previousLayout = layout;
    const computed = computeLayout(tree, renderOptions.editing ?? null);
    const nextLayout = reconcileLayout(previousLayout, computed, {
      anchorPath: renderOptions.anchorPath ?? null,
    });
    const previousPaths = new Set(
      previousLayout.groups.map((group) => group.path),
    );
    const addedGroupPaths = nextLayout.groups
      .filter((group) => !previousPaths.has(group.path))
      .map((group) => group.path);
    layout = nextLayout;
    // A structural rerender replaces any inline editor; mark the old input so
    // its blur handler does not turn the rebuild into an accidental commit.
    for (const input of groupsLayer.querySelectorAll(".inline-editor")) {
      input.dataset.detached = "true";
    }
    selectedPaths =
      renderOptions.selection instanceof Set
        ? new Set(renderOptions.selection)
        : new Set(renderOptions.selection ?? []);
    selectedPath =
      renderOptions.primary !== undefined
        ? renderOptions.primary
        : selectedPath;
    selectedAncestors = renderOptions.selectedAncestors ?? selectedAncestors;
    editing = renderOptions.editing ?? null;
    matchPaths = renderOptions.matches ?? matchPaths;
    searchQuery = renderOptions.query ?? searchQuery;
    if (renderOptions.currentMatch !== undefined) {
      currentMatchPath = renderOptions.currentMatch;
    }
    tabStop = renderOptions.tabStop ?? tabStop;

    world.style.width = `${Math.max(layout.width, 1)}px`;
    world.style.height = `${Math.max(layout.height, 1)}px`;
    edgeLayer.setAttribute("width", String(Math.max(layout.width, 1)));
    edgeLayer.setAttribute("height", String(Math.max(layout.height, 1)));
    edgeLayer.setAttribute("viewBox", `0 0 ${Math.max(layout.width, 1)} ${Math.max(layout.height, 1)}`);

    rowElements.clear();
    groupElements.clear();

    const groupFragment = document.createDocumentFragment();
    for (const group of layout.groups) {
      const element = buildGroupElement(group);
      groupElements.set(group.path, element);
      groupFragment.appendChild(element);
    }
    groupsLayer.replaceChildren(groupFragment);

    const edgeFragment = document.createDocumentFragment();
    edgeElements = [];
    for (const edge of layout.edges) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", edgePathData(edge));
      path.setAttribute("class", "edge");
      path.dataset.childPath = edge.childPath;
      path.dataset.fromPath = edge.from;

      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", String(edge.x1));
      dot.setAttribute("cy", String(edge.y1));
      dot.setAttribute("r", "2.2");
      dot.setAttribute("class", "edge-dot");
      dot.dataset.childPath = edge.childPath;

      edgeFragment.appendChild(path);
      edgeFragment.appendChild(dot);
      edgeElements.push({
        path,
        dot,
        from: edge.from,
        childPath: edge.childPath,
        edge: { ...edge },
      });
    }
    edgeLayer.replaceChildren(edgeFragment);

    applySelection(selectedPaths, selectedPath, selectedAncestors);
    applySearch(searchQuery, matchPaths, currentMatchPath);
    applyPlanHighlight();
    applyTabStop();
    applyTransform();
    if (renderOptions.animate === true) {
      animateGroups(previousLayout);
      animateEdges(previousLayout);
    }
    return { addedGroupPaths };
  }

  /**
   * Reflow existing cards from their previous position and fade new cards in.
   * Only user-driven expand/collapse passes `animate: true`; initial loads,
   * watcher patches, fit, and search-chain loads stay instant.
   * @param {{ groups: any[] }} previousLayout
   */
  function animateGroups(previousLayout) {
    const previous = new Map(
      (previousLayout?.groups ?? []).map((group) => [group.path, group]),
    );
    if (previous.size === 0 || !animationsEnabled()) return;
    const duration = 180;
    const easing = "cubic-bezier(0.2, 0.65, 0.3, 1)";
    for (const group of layout.groups) {
      const element = groupElements.get(group.path);
      if (!element) continue;
      const old = previous.get(group.path);
      if (!old) {
        element.animate(
          [
            { opacity: 0, transform: "translateY(-4px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 160, easing: "ease-out", fill: "none" },
        );
        continue;
      }
      const dx = old.x - group.x;
      const dy = old.y - group.y;
      const heightChanged = Math.abs((old.height ?? 0) - group.height) > 0.5;
      if (dx === 0 && dy === 0 && !heightChanged) continue;
      const from = {};
      const to = {};
      if (dx !== 0 || dy !== 0) {
        from.transform = `translate(${dx}px, ${dy}px)`;
        to.transform = "translate(0px, 0px)";
      }
      if (heightChanged) {
        from.height = `${old.height}px`;
        to.height = `${group.height}px`;
      }
      element.animate([from, to], { duration, easing, fill: "none" });
    }
  }

  /**
   * Tween edge paths and their source dots between the previous and reconciled
   * endpoints so they stay attached to cards during the FLIP reflow. New edges
   * fade in with their cards; reduced motion leaves them at final coordinates.
   * @param {{ edges?: any[] }} previousLayout
   */
  function animateEdges(previousLayout) {
    if (!animationsEnabled()) return;
    if ((previousLayout?.groups?.length ?? 0) === 0) return;
    const previousEdges = new Map(
      (previousLayout?.edges ?? []).map((edge) => [
        `${edge.from}\u0000${edge.childPath}`,
        edge,
      ]),
    );
    const duration = 180;
    const easing = cubicBezierEasing(0.2, 0.65, 0.3, 1);
    for (const entry of edgeElements) {
      const key = `${entry.from}\u0000${entry.childPath}`;
      const old = previousEdges.get(key);
      if (!old) {
        entry.path.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: 160, easing: "ease-out", fill: "none" },
        );
        entry.dot.animate(
          [{ opacity: 0 }, { opacity: 1 }],
          { duration: 160, easing: "ease-out", fill: "none" },
        );
        continue;
      }
      const target = entry.edge;
      if (
        Math.abs(old.x1 - target.x1) < 0.5 &&
        Math.abs(old.y1 - target.y1) < 0.5 &&
        Math.abs(old.x2 - target.x2) < 0.5 &&
        Math.abs(old.y2 - target.y2) < 0.5
      ) {
        continue;
      }
      applyEdgeGeometry(entry.path, entry.dot, old);
      const startTime = performance.now();
      const tween = { frame: 0 };
      const step = (now) => {
        const t = Math.min(1, (now - startTime) / duration);
        const eased = easing(t);
        applyEdgeGeometry(entry.path, entry.dot, {
          x1: old.x1 + (target.x1 - old.x1) * eased,
          y1: old.y1 + (target.y1 - old.y1) * eased,
          x2: old.x2 + (target.x2 - old.x2) * eased,
          y2: old.y2 + (target.y2 - old.y2) * eased,
        });
        if (t < 1) {
          tween.frame = requestAnimationFrame(step);
        } else {
          tween.frame = 0;
          edgeTweens.delete(tween);
        }
      };
      tween.frame = requestAnimationFrame(step);
      edgeTweens.add(tween);
    }
  }

  function cancelEdgeAnimations() {
    for (const tween of edgeTweens) {
      if (tween.frame) cancelAnimationFrame(tween.frame);
    }
    edgeTweens.clear();
  }

  function cubicBezierEasing(x1, y1, x2, y2) {
    const factor = (a1, a2) => 1 - 3 * a2 + 3 * a1;
    const split = (a1, a2) => 3 * a2 - 6 * a1;
    const slopeBase = (a1) => 3 * a1;
    const sample = (t, a1, a2) =>
      ((factor(a1, a2) * t + split(a1, a2)) * t + slopeBase(a1)) * t;
    const slope = (t, a1, a2) =>
      3 * factor(a1, a2) * t * t + 2 * split(a1, a2) * t + slopeBase(a1);
    return (t) => {
      if (t <= 0) return 0;
      if (t >= 1) return 1;
      let u = t;
      for (let index = 0; index < 6; index += 1) {
        const offset = sample(u, x1, x2) - t;
        if (Math.abs(offset) < 1e-5) break;
        const derivative = slope(u, x1, x2);
        if (Math.abs(derivative) < 1e-6) break;
        u -= offset / derivative;
      }
      u = Math.min(1, Math.max(0, u));
      return sample(u, y1, y2);
    };
  }

  function animationsEnabled() {
    if (document.documentElement.dataset.animations === "off") return false;
    return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function buildGroupElement(group) {
    const section = document.createElement("section");
    section.className = "dir-group";
    section.setAttribute("role", "none");
    if (group.folded) section.classList.add("is-folded");
    section.dataset.path = group.path;
    section.dataset.dropPath = group.path;
    section.style.left = `${group.x}px`;
    section.style.top = `${group.y}px`;
    section.style.width = `${COLUMN_WIDTH}px`;

    const header = document.createElement("header");
    header.className = "dir-group__header";
    header.dataset.path = group.path;
    header.tabIndex = group.path === tabStop ? 0 : -1;
    header.setAttribute("role", "treeitem");
    header.setAttribute("aria-level", String(group.depth + 1));
    header.setAttribute("aria-expanded", String(!group.folded));
    header.setAttribute("aria-describedby", "graph-help");
    header.setAttribute(
      "aria-label",
      groupAccessibleName(group),
    );
    header.addEventListener("focus", () => setTabStop(group.path));

    const title = document.createElement("div");
    title.className = "dir-group__title";
    const icon = document.createElement("img");
    icon.className = "node-icon";
    icon.alt = "";
    icon.draggable = false;
    icon.width = 14;
    icon.height = 14;
    requestIcon(group.path, icon, true);
    // Rename is edited on the folder's row (see buildRowElement); a group
    // header editor here would put a second input on the same path and the
    // pair would cancel each other through their blur handlers.
    const name = document.createElement("span");
    name.className = "dir-group__name";
    name.textContent = group.node.name;
    name.title = group.path;
    title.append(icon, name);

    const meta = document.createElement("div");
    meta.className = "dir-group__meta";
    const count = document.createElement("span");
    count.className = "dir-group__count";
    count.textContent = group.loading && !group.listing?.loaded ? "…" : String(group.total);
    count.title = `${group.total} items`;
    if (group.truncated) count.classList.add("is-truncated");

    const fold = document.createElement("button");
    fold.type = "button";
    fold.className = "icon-button icon-button--tiny dir-group__fold";
    fold.setAttribute("aria-label", group.folded ? `Expand ${group.node.name}` : `Minimize ${group.node.name}`);
    fold.title = group.folded ? "Expand group" : "Minimize group";
    fold.innerHTML = iconSvg(group.folded ? "unfold-more" : "minus", 14);
    fold.addEventListener("click", (event) => {
      event.stopPropagation();
      onToggleFold(group.path);
    });
    meta.append(count, fold);
    header.append(title, meta);

    header.addEventListener("click", (event) => {
      if (event.target.closest("button, input")) return;
      onSelect(group.path, event, { header: true });
    });
    header.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(group.path, event);
    });
    section.addEventListener("contextmenu", (event) => {
      if (event.target.closest(".file-row")) return;
      event.preventDefault();
      onContextMenu?.(group.path, event);
    });

    section.appendChild(header);

    const body = document.createElement("div");
    body.className = "dir-group__body";
    body.setAttribute("role", "group");
    for (const row of group.rows) body.appendChild(buildRowElement(row, group));
    if (showsMore(group)) body.appendChild(buildMoreElement(group));
    if (editing?.kind === "new" && editing.dir === group.path) {
      body.appendChild(buildNewFolderRow(group));
    }
    const note = noteFor(group);
    if (note) body.appendChild(buildNoteElement(note, group));
    section.appendChild(body);

    if (selectedPaths.has(group.path)) section.classList.add("is-selected");
    if (group.path === selectedPath) section.classList.add("is-primary");
    return section;
  }

  /**
   * A row-shaped inline editor for rename and new folder. The input lives in
   * the rebuilt DOM; a structural rerender recreates and refocuses it.
   */
  function buildEditor({ kind, value, error, onCommit, onCancel }) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-editor";
    input.value = value ?? "";
    input.spellcheck = false;
    input.autocomplete = "off";
    if (error) {
      input.classList.add("is-invalid");
      input.title = error;
    }
    input.setAttribute("aria-label", kind === "new" ? "New folder name" : "Name");
    let finished = false;

    const finish = (commit) => {
      if (finished) return;
      finished = true;
      if (input.dataset.detached === "true") return;
      const next = input.value;
      if (commit && next !== value) onCommit(next);
      else if (commit) onCancel();
      else onCancel();
    };

    input.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.key === "Enter") {
        event.preventDefault();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
    input.addEventListener("pointerdown", (event) => event.stopPropagation());
    input.addEventListener("click", (event) => event.stopPropagation());
    input.addEventListener("dblclick", (event) => event.stopPropagation());

    requestAnimationFrame(() => {
      if (!input.isConnected) return;
      input.focus();
      input.select();
    });
    return input;
  }

  /**
   * The `+N more` pill: the last row of a previewed card. Activating it selects
   * the card's folder, which makes the card the expansion owner and rebuilds it
   * with every child row. It stays a plain button (no row path) so drops fall
   * through to the card and the row machinery ignores it.
   * @param {GroupModel} group
   */
  function buildMoreElement(group) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "group-more";
    button.textContent = `+${group.moreCount} more`;
    const total = group.rowCount;
    button.title = `${group.moreCount} more items — show all ${total}`;
    button.setAttribute(
      "aria-label",
      `Show all ${total} items in ${group.node.name}`,
    );
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      onSelect(group.path, event, { header: true });
    });
    return button;
  }

  function buildNewFolderRow(group) {
    const row = document.createElement("div");
    row.className = "file-row file-row--editor";
    const image = document.createElement("img");
    image.className = "node-icon";
    image.alt = "";
    image.draggable = false;
    image.width = 15;
    image.height = 15;
    image.src = fallbackIconUrl(true);
    const input = buildEditor({
      kind: "new",
      value: editing?.value ?? "",
      onCommit: (value) => onNewFolderCommit?.(group.path, value),
      onCancel: () => onNewFolderCancel?.(),
    });
    row.append(image, input);
    return row;
  }

  function buildRowElement(row, group) {
    const node = row.node;
    const element = document.createElement("div");
    element.className = "file-row";
    element.dataset.path = node.path;
    element.tabIndex = node.path === tabStop ? 0 : -1;
    element.setAttribute("role", "treeitem");
    element.setAttribute("aria-level", String(group.depth + 2));
    element.setAttribute("aria-label", rowAccessibleName(node, row.expanded));
    element.setAttribute("aria-describedby", "graph-help");
    if (node.kind === "folder") {
      element.setAttribute("aria-expanded", String(Boolean(row.expanded)));
      element.classList.add("is-folder");
      element.dataset.dropPath = node.path;
    }
    if (row.expanded) element.classList.add("is-expanded");
    element.addEventListener("focus", () => setTabStop(node.path));

    const lead = document.createElement("div");
    lead.className = "file-row__lead";
    const image = document.createElement("img");
    image.className = "node-icon";
    image.alt = "";
    image.draggable = false;
    image.width = 15;
    image.height = 15;
    requestIcon(node.path, image, node.kind === "folder");
    if (editing?.kind === "rename" && editing.path === node.path) {
      lead.append(
        image,
        buildEditor({
          kind: "rename",
          value: editing.value ?? node.name,
          error: editing.error,
          onCommit: (value) => onRenameCommit?.(node.path, value),
          onCancel: () => onRenameCancel?.(),
        }),
      );
    } else {
      const name = document.createElement("span");
      name.className = "file-row__name";
      name.textContent = node.name;
      name.title = `${node.name}\n${node.path}`;
      lead.append(image, name);
    }

    const tail = document.createElement("div");
    tail.className = "file-row__tail";
    const badges = document.createElement("div");
    badges.className = "file-row__badges";
    addBadges(badges, node);
    tail.appendChild(badges);

    if (node.kind === "folder" && !node.isSymlink && !node.isPackage) {
      const chevron = document.createElement("button");
      chevron.type = "button";
      chevron.className = "icon-button icon-button--tiny file-row__chevron";
      chevron.setAttribute(
        "aria-label",
        row.expanded ? `Collapse ${node.name}` : `Expand ${node.name}`,
      );
      chevron.title = row.expanded ? "Collapse" : "Expand";
      chevron.innerHTML = iconSvg("chevron-right", 14);
      chevron.addEventListener("click", (event) => {
        event.stopPropagation();
        onToggleExpand(node.path, !row.expanded);
      });
      tail.appendChild(chevron);
    }

    element.append(lead, tail);
    element.addEventListener("click", (event) => {
      if (event.target.closest("button, input")) return;
      onSelect(node.path, event);
    });
    element.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(node.path, event);
    });

    rowElements.set(node.path, element);
    if (selectedPaths.has(node.path)) element.classList.add("is-selected");
    if (node.path === selectedPath) element.classList.add("is-primary");
    return element;
  }

  function buildNoteElement(note, group) {
    const element = document.createElement("div");
    element.className = `group-note group-note--${note.kind}`;
    element.setAttribute("role", "note");

    if (note.kind === "heavy") {
      const head = document.createElement("div");
      head.className = "group-note__head";
      const glyph = document.createElement("span");
      glyph.className = "group-note__icon";
      glyph.innerHTML = iconSvg("alert", 13);
      const text = document.createElement("span");
      text.className = "group-note__text";
      text.textContent = note.text;
      head.append(glyph, text);

      const foot = document.createElement("div");
      foot.className = "group-note__foot";
      const count = document.createElement("span");
      count.className = "group-note__count";
      count.textContent = `${note.total} ${note.total === 1 ? "item" : "items"}`;
      const loadAll = document.createElement("button");
      loadAll.type = "button";
      loadAll.className = "group-note__action";
      loadAll.textContent = "Load all";
      loadAll.title = `List every item in ${group.node.name}`;
      loadAll.setAttribute(
        "aria-label",
        `Load all ${note.total} items in ${group.node.name}`,
      );
      loadAll.addEventListener("click", (event) => {
        event.stopPropagation();
        onLoadAll?.(group.path);
      });
      foot.append(count, loadAll);
      element.append(head, foot);
      return element;
    }

    const glyph = document.createElement("span");
    glyph.className = "group-note__icon";
    glyph.innerHTML = iconSvg(
      note.kind === "permission" ? "lock" : note.kind === "loading" ? "spinner" : "folder-open",
      13,
    );
    if (note.kind === "loading") glyph.classList.add("is-spinning");

    const text = document.createElement("span");
    text.className = "group-note__text";
    text.textContent = note.text;
    text.title = note.kind === "error" || note.kind === "permission" ? group.error ?? note.text : note.text;

    element.append(glyph, text);

    if (note.retry) {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "icon-button icon-button--tiny group-note__retry";
      retry.setAttribute("aria-label", `Retry loading ${group.node.name}`);
      retry.title = "Retry";
      retry.innerHTML = iconSvg("refresh", 13);
      retry.addEventListener("click", (event) => {
        event.stopPropagation();
        onRetry(group.path);
      });
      element.appendChild(retry);
    }

    return element;
  }

  function addBadges(container, node) {
    const add = (name, label) => {
      const badge = document.createElement("span");
      badge.className = `badge badge--${name}`;
      badge.title = label;
      badge.setAttribute("aria-label", label);
      badge.innerHTML = iconSvg(name === "symlink" ? "link" : name, 12);
      container.appendChild(badge);
    };

    if (node.isSymlink) add("symlink", "Symbolic link");
    if (node.isPackage) add("package", "Package");
    if (node.isHidden) add("hidden", "Hidden");
    if (isPermissionError(node.error)) add("lock", "Permission denied");
    if (node.name.endsWith(".icloud")) add("cloud", "Cloud placeholder");
  }

  function groupAccessibleName(group) {
    const parts = [group.node.name, "folder"];
    if (group.folded) parts.push("minimized");
    else if (group.rows.length > 0) parts.push("expanded");
    if (group.total > 0) parts.push(`${group.total} items`);
    if (group.truncated) parts.push("list truncated");
    return parts.join(", ");
  }

  function rowAccessibleName(node, expanded) {
    const parts = [node.name];
    parts.push(node.isPackage ? "package" : node.kind);
    if (node.kind === "folder") parts.push(expanded ? "expanded" : "collapsed");
    if (node.isSymlink) parts.push("symbolic link");
    if (node.isHidden) parts.push("hidden");
    if (isPermissionError(node.error)) parts.push("permission denied");
    if (node.name.endsWith(".icloud")) parts.push("cloud placeholder");
    return parts.join(", ");
  }

  /**
   * Keep exactly one visible tree item in the Tab order. If the saved stop is
   * no longer visible (a folder was collapsed, an item moved), the primary
   * selection or the root header takes over.
   */
  function applyTabStop() {
    if (!tabStop || (!rowElements.has(tabStop) && !groupElements.has(tabStop))) {
      tabStop = selectedPath && rowElements.has(selectedPath)
        ? selectedPath
        : groupElements.keys().next().value ?? rowElements.keys().next().value ?? null;
    }
    for (const [path, element] of rowElements) {
      element.tabIndex = path === tabStop ? 0 : -1;
    }
    for (const [path, element] of groupElements) {
      const header = element.querySelector(".dir-group__header");
      if (header) header.tabIndex = path === tabStop ? 0 : -1;
    }
  }

  function setTabStop(path) {
    if (!path) return;
    if (!rowElements.has(path) && !groupElements.has(path)) return;
    tabStop = path;
    applyTabStop();
  }

  function elementFor(path) {
    const row = rowElements.get(path);
    if (row) return row;
    return groupElements.get(path)?.querySelector(".dir-group__header") ?? null;
  }

  function applySelection(
    paths,
    primary = selectedPath,
    ancestors = selectedPath ? selectedAncestors : new Set(),
  ) {
    selectedPaths =
      paths instanceof Set ? new Set(paths) : new Set(paths ?? []);
    selectedPath = primary ?? null;
    selectedAncestors = ancestors instanceof Set ? ancestors : new Set(ancestors ?? []);
    for (const [rowPath, element] of rowElements) {
      const selected = selectedPaths.has(rowPath);
      element.classList.toggle("is-selected", selected);
      element.classList.toggle("is-primary", rowPath === selectedPath);
      element.setAttribute("aria-selected", String(selected));
    }
    for (const [groupPath, element] of groupElements) {
      const selected = selectedPaths.has(groupPath);
      element.classList.toggle("is-selected", selected);
      element.classList.toggle("is-primary", groupPath === selectedPath);
      element
        .querySelector(".dir-group__header")
        ?.setAttribute("aria-selected", String(selected));
    }
    for (const edge of edgeElements) {
      const active = Boolean(selectedPath) && selectedAncestors.has(edge.childPath);
      edge.path.classList.toggle("is-active", active);
      edge.dot.classList.toggle("is-active", active);
    }
  }

  function applySearch(query, matches = new Set(), current = currentMatchPath) {
    searchQuery = query ?? "";
    matchPaths = matches instanceof Set ? matches : new Set(matches ?? []);
    currentMatchPath = current ?? null;
    for (const [path, element] of rowElements) {
      element.classList.toggle("is-match", matchPaths.has(path));
      element.classList.toggle(
        "is-search-current",
        Boolean(currentMatchPath) && path === currentMatchPath,
      );
      element.classList.toggle("is-dimmed", Boolean(searchQuery) && !matchPaths.has(path));
    }
  }

  /**
   * Ring the source and destination nodes of one Plan Sheet row. Only visible
   * nodes are marked, and a structural render reapplies the same sets; nothing
   * here changes selection, folding, or expansion.
   * @param {{ sources?: string[], destinations?: string[] } | null} highlight
   */
  function setPlanHighlight(highlight) {
    planSources = new Set(highlight?.sources ?? []);
    planDestinations = new Set(highlight?.destinations ?? []);
    applyPlanHighlight();
  }

  function applyPlanHighlight() {
    for (const [path, element] of rowElements) {
      element.classList.toggle("is-plan-source", planSources.has(path));
      element.classList.toggle("is-plan-destination", planDestinations.has(path));
    }
    for (const [path, element] of groupElements) {
      element.classList.toggle("is-plan-source", planSources.has(path));
      element.classList.toggle("is-plan-destination", planDestinations.has(path));
    }
  }

  function clear() {
    cancelCamera();
    cancelEdgeAnimations();
    layout = { width: 0, height: 0, groups: [], rows: [], edges: [] };
    rowElements.clear();
    groupElements.clear();
    edgeElements = [];
    matchPaths = new Set();
    searchQuery = "";
    currentMatchPath = null;
    planSources = new Set();
    planDestinations = new Set();
    groupsLayer.replaceChildren();
    edgeLayer.replaceChildren();
  }

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });

  return {
    render,
    clear,
    fit,
    zoomBy,
    focusPath,
    focusItem,
    revealPathsMinimally,
    viewportRectOf,
    setTabStop,
    getTabStop: () => tabStop,
    applySelection,
    applySearch,
    setPlanHighlight,
    requestIcon,
    getZoom: () => scale,
    getBounds: () => ({ width: layout.width, height: layout.height }),
    hasPath: (path) => rowElements.has(path) || groupElements.has(path),
    destroy() {
      cancelCamera();
      cancelEdgeAnimations();
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("pointermove", onPointerMove);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("pointercancel", onPointerUp);
      viewport.removeEventListener("wheel", onWheel);
    },
  };
}

/**
 * A short, inspectable description of a node row. Used by the console helper
 * and as a sanity check that layout input stays plain data.
 * @param {any} row
 */
export function rowSummary(row) {
  const size = row.node.size == null ? "" : ` · ${formatBytes(row.node.size)}`;
  return `${row.node.name}${size}`;
}
