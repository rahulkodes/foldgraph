/**
 * Graph layout, DOM rendering, edges, and the pan/zoom viewport.
 *
 * Layout is a pure function of the visible tree: post-order measurement,
 * top-down placement, one group card per directory, one row per visible child.
 * Structural changes rebuild the DOM; selection, search, and pan/zoom only
 * touch classes or the single transform on `#world`.
 */

import { fallbackIconUrl, iconSvg } from "./icons.js";
import {
  formatBytes,
  friendlyError,
  isPermissionError,
  truncateMiddle,
} from "./format.js";
import { formatCardSize, formatCardSizeLabel } from "./insight.js";

/* ---------------------------------------------------------- layout tokens */

export const COLUMN_WIDTH = 204;
export const COLUMN_GAP = 64;
export const COLUMN_PITCH = COLUMN_WIDTH + COLUMN_GAP;
export const HEADER_HEIGHT = 28;
export const ROW_HEIGHT = 28;
export const GROUP_PADDING = 8;
export const SIBLING_GAP = 16;
export const ROW_INSET = 8;
export const MIN_CARD_CLEARANCE = 16;

/**
 * Density preference (RKS-155): Comfortable keeps the 28 px header/row rhythm;
 * Compact tightens both to 24 px. Card width and padding stay untouched so the
 * geometry contract stays predictable.
 */
export const DEFAULT_DENSITY = "comfortable";
export const DENSITIES = Object.freeze(["comfortable", "compact"]);
const COMFORTABLE_METRICS = Object.freeze({
  density: "comfortable",
  headerHeight: HEADER_HEIGHT,
  rowHeight: ROW_HEIGHT,
  cardWidth: COLUMN_WIDTH,
  cardPadding: GROUP_PADDING,
  rowInset: ROW_INSET,
});
const COMPACT_METRICS = Object.freeze({
  density: "compact",
  headerHeight: 24,
  rowHeight: 24,
  cardWidth: COLUMN_WIDTH,
  cardPadding: GROUP_PADDING,
  rowInset: ROW_INSET,
});

/** Coerce a persisted density value to a supported setting. */
export function normalizeDensity(value) {
  return value === "compact" ? "compact" : DEFAULT_DENSITY;
}

/** Pure layout metrics for a density setting. */
export function densityMetrics(density = DEFAULT_DENSITY) {
  return normalizeDensity(density) === "compact" ? COMPACT_METRICS : COMFORTABLE_METRICS;
}

function resolveMetrics(options = {}) {
  if (options.metrics) return options.metrics;
  return densityMetrics(options.density ?? DEFAULT_DENSITY);
}

/**
 * Viewport-shaped flank stacks (Map v2). A flank's vertical stack budget is
 * `clamp(FLANK_BUDGET_MIN, viewportHeight / fitScale, FLANK_BUDGET_MAX)` world
 * pixels; siblings past the budget wrap into an extra column one step further
 * out instead of growing the map indefinitely downward.
 */
export const FLANK_BUDGET_MIN = 560;
export const FLANK_BUDGET_MAX = 1040;
export const DEFAULT_VIEWPORT = { width: 1280, height: 800 };
export const DEFAULT_FIT_SCALE = 1;
export const FOCUS_CAMERA_DURATION = 350;

/* --------------------------------------------------------- camera tokens */

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2;
export const OVERVIEW_ZOOM = 0.5;
export const SAFE_FRAME = 24;
export const FIT_PADDING = 32;
export const FIT_MIN_ZOOM = 0.5;
export const FIT_MAX_ZOOM = 1.5;
export const REVEAL_MIN_ZOOM = 0.5;
export const PAN_MIN_VISIBLE = 160;
export const PAN_MIN_VISIBLE_RATIO = 0.2;

const ICON_CONCURRENCY = 8;

/* -------------------------------------------------- culling + virtualization */

/**
 * Offscreen culling contract (RKS-156). Cards are instantiated only when their
 * world box intersects the viewport expanded by `CULL_OVERSCAN` viewports on
 * every side (a 2× viewport window per axis). Layout stays a pure function of
 * the full tree; this module only decides which DOM nodes exist.
 */
export const CULL_OVERSCAN = 0.5;
export const CULL_CELL_SIZE = 256;
/** Hard caps so an extreme zoom-out (where the viewport sees every card) still
 * bounds DOM size. Pinned paths are always included before the caps apply. */
export const MAX_CARDS = 240;
export const MAX_ROWS = 800;
/** Detached DOM element pools keyed by path; bounded so long pan sessions do
 * not retain one element per node of a 10,000-node tree. */
export const CARD_POOL_LIMIT = 360;
export const ROW_POOL_LIMIT = 1400;
export const EDGE_POOL_LIMIT = 360;
/** Icon data-URL cache bound (LRU) so decoded icons cannot blow the JS heap. */
export const ICON_CACHE_LIMIT = 256;
/** Large expansions are inserted in event-loop-friendly slices. */
export const WINDOW_CHUNK_MS = 6;

/**
 * World-space culling window for a camera: the visible viewport plus
 * `overscan` viewport widths/heights on every side.
 * @param {{ pan?: { x: number, y: number }, scale?: number }} camera
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [overscan]
 */
export function cullWorldWindow(
  camera,
  viewportSize,
  overscan = CULL_OVERSCAN,
) {
  const scale = Number(camera?.scale) > 0 ? Number(camera.scale) : 1;
  const pan = camera?.pan ?? { x: 0, y: 0 };
  const width = Math.max(0, Number(viewportSize?.width) || 0) / scale;
  const height = Math.max(0, Number(viewportSize?.height) || 0) / scale;
  const margin = Math.max(0, Number(overscan) || 0);
  const viewport = {
    x: -pan.x / scale,
    y: -pan.y / scale,
    width,
    height,
  };
  return {
    x: viewport.x - width * margin,
    y: viewport.y - height * margin,
    width: width * (1 + margin * 2),
    height: height * (1 + margin * 2),
    viewport,
    scale,
  };
}

/** True when two axis-aligned boxes overlap with positive area. */
export function boxesIntersect(a, b) {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

/**
 * Uniform-grid spatial index over layout groups. Querying only visits the
 * cells intersecting the viewport window instead of scanning all 10k cards on
 * every pan frame.
 * @param {any[]} groups
 * @param {number} [cellSize]
 */
export function buildCardIndex(groups, cellSize = CULL_CELL_SIZE) {
  const size = Math.max(1, Number(cellSize) || CULL_CELL_SIZE);
  const cells = new Map();
  const list = Array.isArray(groups) ? groups : [];
  for (let index = 0; index < list.length; index += 1) {
    const group = list[index];
    const width = group.width ?? COLUMN_WIDTH;
    const height = Math.max(0, group.height ?? 0);
    const x0 = Math.floor(group.x / size);
    const x1 = Math.floor((group.x + Math.max(width, 0.001) - 0.0001) / size);
    const y0 = Math.floor(group.y / size);
    const y1 = Math.floor((group.y + Math.max(height, 0.001) - 0.0001) / size);
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cy = y0; cy <= y1; cy += 1) {
        const key = `${cx}:${cy}`;
        let bucket = cells.get(key);
        if (!bucket) {
          bucket = [];
          cells.set(key, bucket);
        }
        bucket.push(index);
      }
    }
  }
  return { cellSize: size, cells, groups: list };
}

/**
 * Return the cards stored in `index` whose cells overlap `rect`. Callers
 * deduplicate by path (or use `queryCardIndexUnique`).
 */
export function queryCardIndex(index, rect) {
  if (!index || !rect) return [];
  const size = index.cellSize;
  const x0 = Math.floor(rect.x / size);
  const x1 = Math.floor((rect.x + Math.max(rect.width, 0.0001) - 0.0001) / size);
  const y0 = Math.floor(rect.y / size);
  const y1 = Math.floor((rect.y + Math.max(rect.height, 0.0001) - 0.0001) / size);
  const found = [];
  const seen = new Set();
  for (let cx = x0; cx <= x1; cx += 1) {
    for (let cy = y0; cy <= y1; cy += 1) {
      const bucket = index.cells.get(`${cx}:${cy}`);
      if (!bucket) continue;
      for (const item of bucket) {
        if (seen.has(item)) continue;
        seen.add(item);
        found.push(index.groups[item]);
      }
    }
  }
  return found;
}

function normalizedViewportBox(windowBox) {
  const viewport = windowBox?.viewport;
  if (
    viewport &&
    Number.isFinite(viewport.x) &&
    Number.isFinite(viewport.y) &&
    Number.isFinite(viewport.width) &&
    Number.isFinite(viewport.height)
  ) {
    return viewport;
  }
  return windowBox;
}

function boxCenter(box) {
  return {
    x: box.x + box.width / 2,
    y: box.y + box.height / 2,
  };
}

/**
 * Deterministic priority for a cull candidate: pinned items first, then items
 * nearest the viewport centre, then layout order. Lower sorts first.
 */
export function cullPriority(itemBox, index, viewportBox, pinned) {
  if (pinned) return [0, 0, index];
  const centre = boxCenter(itemBox);
  const target = boxCenter(viewportBox);
  const dx = centre.x - target.x;
  const dy = centre.y - target.y;
  return [1, dx * dx + dy * dy, index];
}

function comparePriority(a, b) {
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return a[index] - b[index];
  }
  return 0;
}

/**
 * Pure card culling selection.
 *
 * Candidates are either `options.candidates` (e.g. a card-index query) or all
 * `groups`. A card is eligible when it intersects `windowBox` or is in
 * `options.pinnedCards`; eligible cards are ranked deterministically (pinned
 * first, then distance from the viewport centre, then layout order) and capped
 * at `maxCards`. The returned array is sorted in layout order so DOM insertion
 * is deterministic.
 *
 * @param {any[]} groups
 * @param {{ x: number, y: number, width: number, height: number, viewport?: any }} windowBox
 * @param {{ pinnedCards?: Iterable<string>, candidates?: any[], maxCards?: number, index?: ReturnType<typeof buildCardIndex> }} [options]
 */
export function selectVisibleCards(groups, windowBox, options = {}) {
  const list = Array.isArray(groups) ? groups : [];
  const pinned = options.pinnedCards instanceof Set
    ? options.pinnedCards
    : new Set(options.pinnedCards ?? []);
  const maxCards = Math.max(1, Number(options.maxCards) || MAX_CARDS);
  const viewportBox = normalizedViewportBox(windowBox);
  const layoutIndex = new Map();
  for (let index = 0; index < list.length; index += 1) {
    layoutIndex.set(list[index].path, index);
  }

  let candidates;
  if (options.index) {
    candidates = queryCardIndex(options.index, windowBox);
  } else if (Array.isArray(options.candidates)) {
    candidates = options.candidates;
  } else {
    candidates = list;
  }

  const chosen = [];
  const chosenPaths = new Set();
  for (const group of candidates) {
    if (!group || chosenPaths.has(group.path)) continue;
    const width = group.width ?? COLUMN_WIDTH;
    const box = {
      x: group.x,
      y: group.y,
      width,
      height: Math.max(0, group.height ?? 0),
    };
    const isPinned = pinned.has(group.path);
    if (!isPinned && !boxesIntersect(box, windowBox)) continue;
    chosenPaths.add(group.path);
    chosen.push({
      group,
      index: layoutIndex.get(group.path) ?? Number.MAX_SAFE_INTEGER,
      priority: cullPriority(box, layoutIndex.get(group.path) ?? 0, viewportBox, isPinned),
    });
  }
  // Pinned cards completely outside the candidate set still belong in the
  // instantiated window (focused/selected offscreen targets stay reachable).
  if (options.index || Array.isArray(options.candidates)) {
    for (const path of pinned) {
      if (chosenPaths.has(path)) continue;
      const group = list.find((entry) => entry.path === path);
      if (!group) continue;
      chosenPaths.add(path);
      const width = group.width ?? COLUMN_WIDTH;
      const index = layoutIndex.get(path) ?? Number.MAX_SAFE_INTEGER;
      chosen.push({
        group,
        index,
        priority: cullPriority(
          { x: group.x, y: group.y, width, height: Math.max(0, group.height ?? 0) },
          index,
          viewportBox,
          true,
        ),
      });
    }
  }
  chosen.sort((a, b) => comparePriority(a.priority, b.priority));
  const selected = chosen.slice(0, maxCards).map((entry) => entry.group);
  selected.sort(
    (a, b) =>
      (layoutIndex.get(a.path) ?? 0) - (layoutIndex.get(b.path) ?? 0),
  );
  return selected;
}

/**
 * Row window for one card in `windowBox`, as sorted row indices into
 * `group.rows`. Pinned rows are always included even when their line is
 * outside the window. When more rows than `maxRows` are visible (extreme
 * zoom-out), the window is centred on the viewport and capped.
 *
 * @param {any} group
 * @param {{ x: number, y: number, width: number, height: number, viewport?: any }} windowBox
 * @param {{ pinnedRows?: Iterable<string>, maxRows?: number, metrics?: any, viewportCentre?: { x: number, y: number } }} [options]
 * @returns {{ indices: number[], total: number, capped: boolean }}
 */
export function rowWindowForCard(group, windowBox, options = {}) {
  const rows = group?.rows ?? [];
  const total = rows.length;
  if (total === 0 || group?.folded) {
    return { indices: [], total, capped: false };
  }
  const metrics = options.metrics ?? densityMetrics();
  const rowHeight = metrics.rowHeight || ROW_HEIGHT;
  const headerHeight = metrics.headerHeight || HEADER_HEIGHT;
  const maxRows = Math.max(1, Number(options.maxRows) || MAX_ROWS);
  const pinned = options.pinnedRows instanceof Set
    ? options.pinnedRows
    : new Set(options.pinnedRows ?? []);
  const base = group.y + headerHeight + GROUP_PADDING;
  const top = windowBox.y;
  const bottom = windowBox.y + windowBox.height;
  let first = 0;
  let last = total - 1;
  if (bottom <= base) {
    first = total;
    last = -1;
  } else if (top >= base + total * rowHeight) {
    first = 0;
    last = -1;
  } else {
    first = Math.max(0, Math.min(total, Math.floor((top - base) / rowHeight)));
    last = Math.max(-1, Math.min(total - 1, Math.ceil((bottom - base) / rowHeight) - 1));
  }
  const indices = [];
  for (let index = first; index <= last; index += 1) indices.push(index);

  if (pinned.size > 0) {
    const present = new Set(indices);
    for (let index = 0; index < total; index += 1) {
      const path = rows[index]?.node?.path;
      if (path && pinned.has(path) && !present.has(path)) {
        indices.push(index);
        present.add(path);
      }
    }
    indices.sort((a, b) => a - b);
  }
  if (indices.length > maxRows) {
    const centreY =
      options.viewportCentre?.y ??
      normalizedViewportBox(windowBox).y +
        normalizedViewportBox(windowBox).height / 2;
    const keep = new Set();
    // Pinned rows win over the distance ranking.
    for (const index of indices) {
      const path = rows[index]?.node?.path;
      if (path && pinned.has(path)) keep.add(index);
    }
    const rest = indices
      .filter((index) => !keep.has(index))
      .map((index) => ({
        index,
        distance: Math.abs(base + (index + 0.5) * rowHeight - centreY),
      }))
      .sort((a, b) => a.distance - b.distance || a.index - b.index);
    for (const entry of rest) {
      if (keep.size >= maxRows) break;
      keep.add(entry.index);
    }
    return {
      indices: [...keep].sort((a, b) => a - b),
      total,
      capped: true,
    };
  }
  return { indices, total, capped: false };
}

/**
 * Global row window across selected cards, enforcing the shared `MAX_ROWS`
 * hard cap. Returns a Map cardPath -> sorted row indices into `group.rows`.
 *
 * @param {any[]} cards
 * @param {{ x: number, y: number, width: number, height: number, viewport?: any }} windowBox
 * @param {{ pinnedRows?: Iterable<string>, maxRows?: number, metrics?: any, viewportCentre?: { x: number, y: number } }} [options]
 * @returns {Map<string, number[]>}
 */
export function selectVisibleRows(cards, windowBox, options = {}) {
  const list = Array.isArray(cards) ? cards : [];
  const maxRows = Math.max(1, Number(options.maxRows) || MAX_ROWS);
  const metrics = options.metrics ?? densityMetrics();
  const rowHeight = metrics.rowHeight || ROW_HEIGHT;
  const headerHeight = metrics.headerHeight || HEADER_HEIGHT;
  const pinned = options.pinnedRows instanceof Set
    ? options.pinnedRows
    : new Set(options.pinnedRows ?? []);
  const viewportBox = normalizedViewportBox(windowBox);
  const centreY = options.viewportCentre?.y ?? viewportBox.y + viewportBox.height / 2;
  const entries = [];
  for (const card of list) {
    const rows = card?.rows ?? [];
    if (rows.length === 0 || card.folded) continue;
    const base = card.y + headerHeight + GROUP_PADDING;
    const top = windowBox.y;
    const bottom = windowBox.y + windowBox.height;
    let first = 0;
    let last = rows.length - 1;
    if (bottom <= base || top >= base + rows.length * rowHeight) {
      first = 1;
      last = 0;
    } else {
      first = Math.max(0, Math.min(rows.length, Math.floor((top - base) / rowHeight)));
      last = Math.max(
        -1,
        Math.min(rows.length - 1, Math.ceil((bottom - base) / rowHeight) - 1),
      );
    }
    const added = new Set();
    for (let index = first; index <= last; index += 1) {
      if (index < 0 || index >= rows.length || added.has(index)) continue;
      added.add(index);
      const pinnedRow = pinned.has(rows[index]?.node?.path);
      entries.push({
        cardPath: card.path,
        index,
        pinned: pinnedRow,
        distance: pinnedRow ? 0 : Math.abs(base + (index + 0.5) * rowHeight - centreY),
      });
    }
    if (pinned.size > 0) {
      for (let index = 0; index < rows.length; index += 1) {
        const path = rows[index]?.node?.path;
        if (!path || !pinned.has(path) || added.has(index)) continue;
        added.add(index);
        entries.push({
          cardPath: card.path,
          index,
          pinned: true,
          distance: 0,
        });
      }
    }
  }
  let trimmed = entries;
  if (entries.length > maxRows) {
    entries.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.distance !== b.distance) return a.distance - b.distance;
      if (a.cardPath !== b.cardPath) return a.cardPath < b.cardPath ? -1 : 1;
      return a.index - b.index;
    });
    const keep = new Set();
    for (const entry of entries) {
      if (keep.size >= maxRows) break;
      keep.add(entry);
    }
    trimmed = entries.filter((entry) => keep.has(entry));
  }
  const byCard = new Map();
  for (const entry of trimmed) {
    let indices = byCard.get(entry.cardPath);
    if (!indices) {
      indices = [];
      byCard.set(entry.cardPath, indices);
    }
    indices.push(entry.index);
  }
  for (const indices of byCard.values()) indices.sort((a, b) => a - b);
  return byCard;
}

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
 * Pure screen-space safe-frame camera plan for a world-space target box.
 *
 * The safe frame is a screen-pixel inset from every viewport edge, so it
 * scales naturally with zoom. A target that already fits inside the frame
 * returns the current camera unchanged. A target that fits the safe area but
 * sits partly outside translates by only the missing edge delta (never
 * centred). A target larger than the safe area zooms out just enough to fit
 * it, never zooming in and never going below `REVEAL_MIN_ZOOM`, and centres
 * only axes that still overflow at that floor. The full target bounds are
 * used; callers pass cards or rows.
 *
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [safeFrame]
 * @returns {{ pan: { x: number, y: number }, scale: number, moved: boolean, delta: { x: number, y: number } }}
 */
export function planSafeFrameCamera(
  box,
  pan,
  scale,
  viewportSize,
  safeFrame = SAFE_FRAME,
) {
  const safeWidth = Math.max(0, viewportSize.width - safeFrame * 2);
  const safeHeight = Math.max(0, viewportSize.height - safeFrame * 2);
  const current = worldBoxToViewport(box, pan, scale);
  const fitsSafe =
    current.width <= safeWidth + 0.001 &&
    current.height <= safeHeight + 0.001;

  if (fitsSafe) {
    // Pan directly against the safe-frame bounds on both axes. This shares the
    // fitted-axis logic with the zoom-out path, so a target that fits only
    // within float epsilon (size slightly above the safe area) still lands
    // fully inside the frame instead of hitting the oversized edge path.
    const nextPan = {
      x: axisSafeFramePan(
        box.x,
        box.width,
        pan.x,
        scale,
        viewportSize.width,
        safeFrame,
      ),
      y: axisSafeFramePan(
        box.y,
        box.height,
        pan.y,
        scale,
        viewportSize.height,
        safeFrame,
      ),
    };
    const delta = { x: nextPan.x - pan.x, y: nextPan.y - pan.y };
    const moved =
      Math.abs(delta.x) >= 0.5 || Math.abs(delta.y) >= 0.5;
    if (!moved) {
      return { pan: { ...pan }, scale, moved: false, delta: { x: 0, y: 0 } };
    }
    return {
      pan: nextPan,
      scale,
      moved: true,
      delta,
    };
  }

  // The target is larger than the safe area at this zoom: zoom out to fit it,
  // but never below the reveal floor (0.5×) and never zoom in when the user
  // is already below that floor.
  const fitScale = Math.min(
    scale,
    safeWidth / Math.max(box.width, 1e-6),
    safeHeight / Math.max(box.height, 1e-6),
  );
  const nextScale = Math.min(scale, Math.max(REVEAL_MIN_ZOOM, fitScale));
  const nextPan = {
    x: axisSafeFramePan(
      box.x,
      box.width,
      pan.x,
      nextScale,
      viewportSize.width,
      safeFrame,
    ),
    y: axisSafeFramePan(
      box.y,
      box.height,
      pan.y,
      nextScale,
      viewportSize.height,
      safeFrame,
    ),
  };
  const moved =
    Math.abs(nextPan.x - pan.x) >= 0.5 ||
    Math.abs(nextPan.y - pan.y) >= 0.5 ||
    Math.abs(nextScale - scale) >= 0.0005;
  if (!moved) {
    return { pan: { ...pan }, scale, moved: false, delta: { x: 0, y: 0 } };
  }
  return {
    pan: nextPan,
    scale: nextScale,
    moved: true,
    delta: { x: nextPan.x - pan.x, y: nextPan.y - pan.y },
  };
}

function axisSafeFramePan(
  worldStart,
  worldExtent,
  currentPan,
  scale,
  viewportExtent,
  safeFrame,
) {
  const size = worldExtent * scale;
  const available = Math.max(0, viewportExtent - safeFrame * 2);
  if (size > available + 0.001) {
    // Still larger than the safe area at the reveal zoom floor: centre only
    // this overflowing axis rather than pinning the content past an edge.
    return viewportExtent / 2 - (worldStart + worldExtent / 2) * scale;
  }
  // The target fits at this scale (possibly within float epsilon). Pan only by
  // the missing edge delta directly against the safe-frame bounds, so a fitted
  // axis can never fall into the oversized leading-edge path.
  const start = currentPan + worldStart * scale;
  const end = start + size;
  const minStart = safeFrame;
  const maxEnd = viewportExtent - safeFrame;
  if (start < minStart) return currentPan + (minStart - start);
  if (end > maxEnd) return currentPan + (maxEnd - end);
  return currentPan;
}

/**
 * World-pixel stack budget for a flank given the viewport height and the
 * reference fit scale. Pure so layout tests can pin the viewport explicitly.
 * @param {{ height?: number }} [viewport]
 * @param {number} [fitScale]
 */
export function flankHeightBudget(
  viewport = DEFAULT_VIEWPORT,
  fitScale = DEFAULT_FIT_SCALE,
) {
  const height = Number(viewport?.height) || DEFAULT_VIEWPORT.height;
  const scale = Number(fitScale) > 0 ? Number(fitScale) : DEFAULT_FIT_SCALE;
  return Math.min(
    FLANK_BUDGET_MAX,
    Math.max(FLANK_BUDGET_MIN, height / scale),
  );
}

/**
 * Centre a world-space focus card at the viewport's visual centre at the given
 * scale (never zooming in). When the card is larger than the safe frame, zoom
 * out just enough to fit it, down to `minZoom`.
 *
 * @param {{ x: number, y: number, width: number, height: number }} focusBox
 * @param {{ width: number, height: number }} viewportSize
 * @param {number} [scale]
 * @param {{ margin?: number, minZoom?: number }} [options]
 * @returns {{ pan: { x: number, y: number }, scale: number }}
 */
export function planFocusCentreCamera(
  focusBox,
  viewportSize,
  scale = 1,
  { margin = SAFE_FRAME, minZoom = REVEAL_MIN_ZOOM } = {},
) {
  const availableWidth = Math.max(1, viewportSize.width - margin * 2);
  const availableHeight = Math.max(1, viewportSize.height - margin * 2);
  const fitScale = Math.min(
    availableWidth / Math.max(focusBox.width, 1e-6),
    availableHeight / Math.max(focusBox.height, 1e-6),
  );
  const nextScale = Math.min(
    scale,
    Math.max(minZoom, fitScale),
  );
  const centreX = focusBox.x + focusBox.width / 2;
  const centreY = focusBox.y + focusBox.height / 2;
  return {
    pan: {
      x: viewportSize.width / 2 - centreX * nextScale,
      y: viewportSize.height / 2 - centreY * nextScale,
    },
    scale: nextScale,
  };
}

/**
 * Focus-centred Fit camera plan: choose the largest zoom (clamped to
 * `minZoom`–`maxZoom`) that keeps the whole content `bounds` inside the
 * viewport padding while the focus card's centre sits exactly at the viewport
 * centre. Unlike `planFitCamera` (which centres the content bounding box),
 * this keeps the focus card as the visual pivot even when the map is
 * asymmetric around it.
 *
 * @param {{ x: number, y: number, width: number, height: number }} focusBox
 * @param {{ x: number, y: number, width: number, height: number }} bounds
 * @param {{ width: number, height: number }} viewportSize
 * @param {{ padding?: number, minZoom?: number, maxZoom?: number }} [options]
 */
export function planFocusFitCamera(
  focusBox,
  bounds,
  viewportSize,
  {
    padding = FIT_PADDING,
    minZoom = FIT_MIN_ZOOM,
    maxZoom = FIT_MAX_ZOOM,
  } = {},
) {
  const focusCentreX = focusBox.x + focusBox.width / 2;
  const focusCentreY = focusBox.y + focusBox.height / 2;
  const left = Math.max(focusCentreX - bounds.x, 1);
  const right = Math.max(bounds.x + bounds.width - focusCentreX, 1);
  const top = Math.max(focusCentreY - bounds.y, 1);
  const bottom = Math.max(bounds.y + bounds.height - focusCentreY, 1);
  const halfWidth = Math.max(1, viewportSize.width / 2 - padding);
  const halfHeight = Math.max(1, viewportSize.height / 2 - padding);
  const rawScale = Math.min(
    halfWidth / left,
    halfWidth / right,
    halfHeight / top,
    halfHeight / bottom,
  );
  const scale = Math.min(maxZoom, Math.max(minZoom, rawScale));
  return {
    pan: {
      x: viewportSize.width / 2 - focusCentreX * scale,
      y: viewportSize.height / 2 - focusCentreY * scale,
    },
    scale,
  };
}

/**
 * Pure Fit-to-content camera plan: pad content by `FIT_PADDING`, centre it in
 * the viewport, and clamp zoom to `FIT_MIN_ZOOM`–`FIT_MAX_ZOOM`.
 *
 * @param {{ x?: number, y?: number, width: number, height: number }} bounds
 * @param {{ width: number, height: number }} viewportSize
 * @param {{ padding?: number, minZoom?: number, maxZoom?: number }} [options]
 * @returns {{ pan: { x: number, y: number }, scale: number }}
 */
export function planFitCamera(
  bounds,
  viewportSize,
  {
    padding = FIT_PADDING,
    minZoom = FIT_MIN_ZOOM,
    maxZoom = FIT_MAX_ZOOM,
  } = {},
) {
  const width = Math.max(bounds.width, 1);
  const height = Math.max(bounds.height, 1);
  const availableWidth = Math.max(1, viewportSize.width - padding * 2);
  const availableHeight = Math.max(1, viewportSize.height - padding * 2);
  const rawScale = Math.min(availableWidth / width, availableHeight / height);
  const scale = Math.min(maxZoom, Math.max(minZoom, rawScale));
  const pan = {
    x: (viewportSize.width - width * scale) / 2 - (bounds.x ?? 0) * scale,
    y: (viewportSize.height - height * scale) / 2 - (bounds.y ?? 0) * scale,
  };
  return { pan, scale };
}

/**
 * Clamp a manual pan so the graph can never be lost off-screen. On each axis
 * at least `min(contentExtent, max(160 px, 20% of contentExtent))` screen
 * pixels of the content bounding box remain visible inside the viewport.
 *
 * @param {{ x: number, y: number }} pan
 * @param {number} scale
 * @param {{ x?: number, y?: number, width: number, height: number }} bounds
 * @param {{ width: number, height: number }} viewportSize
 * @returns {{ x: number, y: number }}
 */
export function clampPan(pan, scale, bounds, viewportSize) {
  return {
    x: clampPanAxis(
      pan.x,
      bounds.x ?? 0,
      bounds.width ?? 0,
      scale,
      viewportSize.width,
    ),
    y: clampPanAxis(
      pan.y,
      bounds.y ?? 0,
      bounds.height ?? 0,
      scale,
      viewportSize.height,
    ),
  };
}

function clampPanAxis(value, worldStart, worldExtent, scale, viewportExtent) {
  const contentExtent = Math.max(0, worldExtent) * scale;
  if (contentExtent <= 0) return value;
  const wanted = Math.min(
    contentExtent,
    Math.max(PAN_MIN_VISIBLE, PAN_MIN_VISIBLE_RATIO * contentExtent),
  );
  const required = Math.min(wanted, viewportExtent);
  const minPan = required - (worldStart + worldExtent) * scale;
  const maxPan = viewportExtent - required - worldStart * scale;
  if (minPan > maxPan) return (minPan + maxPan) / 2;
  return Math.min(maxPan, Math.max(minPan, value));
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
 * @property {any | null} sizeInfo
 * @property {GroupModel[]} children
 */

/**
 * Measure and place the whole visible tree.
 * @param {GroupModel | null} tree
 * @param {{ kind: "rename" | "new", dir: string, path?: string } | null} [editing]
 */
export function computeLayout(tree, editing = null, options = {}) {
  if (!tree) {
    return {
      width: 0,
      height: 0,
      minX: 0,
      minY: 0,
      groups: [],
      rows: [],
      edges: [],
    };
  }
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const fitScale = options.fitScale ?? DEFAULT_FIT_SCALE;
  const budget = flankHeightBudget(viewport, fitScale);
  const metrics = resolveMetrics(options);
  return layoutTree(tree, editing, budget, metrics);
}

/**
 * Pure clearance invariant for a layout: every pair of cards must have at
 * least `MIN_CARD_CLEARANCE` world pixels of separation on at least one axis.
 * Returns each offending pair with its signed axis gaps (negative gaps overlap);
 * an empty array means the layout is clean.
 *
 * @param {{ groups?: any[] } | null} layout
 * @returns {{ a: string, b: string, xGap: number, yGap: number, overlap: boolean }[]}
 */
export function layoutViolations(layout) {
  const cards = layout?.groups ?? [];
  const violations = [];
  for (let left = 0; left < cards.length; left += 1) {
    const a = cards[left];
    const widthA = a.width ?? COLUMN_WIDTH;
    for (let right = left + 1; right < cards.length; right += 1) {
      const b = cards[right];
      const widthB = b.width ?? COLUMN_WIDTH;
      const xGap = Math.max(
        a.x - (b.x + widthB),
        b.x - (a.x + widthA),
      );
      const yGap = Math.max(
        a.y - (b.y + b.height),
        b.y - (a.y + a.height),
      );
      if (
        xGap < MIN_CARD_CLEARANCE - 0.001 &&
        yGap < MIN_CARD_CLEARANCE - 0.001
      ) {
        violations.push({
          a: a.path,
          b: b.path,
          xGap,
          yGap,
          overlap: xGap < -0.001 && yGap < -0.001,
        });
      }
    }
  }
  return violations;
}

/**
 * Stable anchored repack (Map v2).
 *
 * The fresh `next` layout is translated so the anchor card's centre stays at
 * its previous world position (explicit `anchorPath`, else the root card), then
 * settled cards keep their previous y positions in their columns unless growth
 * forces them down. Cards that disappeared free their interval and cards below
 * it compact toward their computed positions; newly added cards pack into the
 * first free interval of their column. Columns are exact-x groups of the
 * translated layout, so horizontal separation (64 px) always keeps full
 * clearance between columns and only same-column vertical order needs care.
 *
 * @param {{ groups: any[], rows?: any[], edges?: any[], width?: number, height?: number, minX?: number, minY?: number } | null} previous
 * @param {ReturnType<typeof computeLayout>} next
 * @param {{ anchorPath?: string | null }} [options]
 */
export function reconcileLayout(previous, next, { anchorPath = null, density = DEFAULT_DENSITY, metrics = null } = {}) {
  const cardMetrics = metrics ?? densityMetrics(density);
  if (!next || next.groups.length === 0) {
    return {
      width: 0,
      height: 0,
      minX: 0,
      minY: 0,
      groups: [],
      rows: [],
      edges: [],
    };
  }
  const EPSILON = 0.001;
  const GAP = MIN_CARD_CLEARANCE;
  const previousGroups = new Map(
    (previous?.groups ?? []).map((group) => [group.path, group]),
  );
  const nextByPath = new Map(next.groups.map((group) => [group.path, group]));
  if (previousGroups.size === 0) {
    return normalizeReconciled(next.groups, next.edges, cardMetrics);
  }

  let anchorKey = null;
  if (
    anchorPath &&
    previousGroups.has(anchorPath) &&
    nextByPath.has(anchorPath)
  ) {
    anchorKey = anchorPath;
  } else {
    const rootGroup =
      next.groups.find((group) => group.depth === 0) ?? next.groups[0];
    if (rootGroup && previousGroups.has(rootGroup.path)) {
      anchorKey = rootGroup.path;
    }
  }
  let dx = 0;
  let dy = 0;
  if (anchorKey) {
    const previousAnchor = previousGroups.get(anchorKey);
    const nextAnchor = nextByPath.get(anchorKey);
    dx = previousAnchor.x - nextAnchor.x;
    // Keep the anchor card's visual centre stable so a focused card that grows
    // or shrinks stays anchored where the user is looking.
    dy =
      previousAnchor.y +
      (previousAnchor.height ?? 0) / 2 -
      (nextAnchor.y + (nextAnchor.height ?? 0) / 2);
  }
  const translated = next.groups.map((group) =>
    positionedGroup(group, group.x + dx, group.y + dy, group.height),
  );
  const removedGroups = (previous?.groups ?? []).filter(
    (group) => !nextByPath.has(group.path),
  );
  const placedY = new Map();
  const removedInterval = (y) =>
    removedGroups.some(
      (removed) => y >= removed.y + removed.height - EPSILON,
    );

  /** @type {Map<number, any[]>} */
  const columns = new Map();
  for (const group of translated) {
    const column = columns.get(group.x) ?? [];
    column.push(group);
    columns.set(group.x, column);
  }

  const desiredY = (group) =>
    group.path === anchorKey
      ? group.y
      : previousGroups.has(group.path)
        ? previousGroups.get(group.path).y
        : group.y;

  // Process columns in a deterministic order. Columns are horizontally
  // separated by COLUMN_GAP (64 px), so their vertical placements are
  // independent and can be settled in any order.
  for (const x of [...columns.keys()].sort((left, right) => left - right)) {
    const column = columns.get(x);
    const existing = column
      .filter((group) => previousGroups.has(group.path))
      .sort(
        (left, right) =>
          desiredY(left) - desiredY(right) ||
          left.path.localeCompare(right.path),
      );
    const added = column
      .filter((group) => !previousGroups.has(group.path))
      .sort(
        (left, right) => left.y - right.y || left.path.localeCompare(right.path),
      );
    const anchorIndex =
      anchorKey != null
        ? existing.findIndex((group) => group.path === anchorKey)
        : -1;

    /** @type {{ group: any, y: number }[]} */
    const settled = [];
    if (anchorIndex < 0) {
      let floor = -Infinity;
      for (const group of existing) {
        const y = Math.max(desiredY(group), floor);
        settled.push({ group, y });
        floor = y + group.height + GAP;
      }
    } else {
      const anchor = existing[anchorIndex];
      const anchorY = desiredY(anchor);
      const before = [];
      let floor = -Infinity;
      for (let index = 0; index < anchorIndex; index += 1) {
        const group = existing[index];
        const y = Math.max(desiredY(group), floor);
        before.push({ group, y });
        floor = y + group.height + GAP;
      }
      // Cards above the anchor pack upward out of its way instead of pushing
      // the anchor down.
      if (before.length > 0 && floor > anchorY) {
        let limit = anchorY;
        for (let index = before.length - 1; index >= 0; index -= 1) {
          const entry = before[index];
          entry.y = Math.min(
            desiredY(entry.group),
            limit - entry.group.height,
          );
          limit = entry.y - GAP;
        }
      }
      for (const entry of before) settled.push(entry);
      settled.push({ group: anchor, y: anchorY });
      let cursor = anchorY + anchor.height + GAP;
      for (let index = anchorIndex + 1; index < existing.length; index += 1) {
        const group = existing[index];
        const y = Math.max(desiredY(group), cursor);
        settled.push({ group, y });
        cursor = y + group.height + GAP;
      }
    }

    // Compaction: only when a previous card actually disappeared may cards
    // below its freed interval move up toward their computed (pure layout)
    // position. The anchor never moves and no card crosses a settled one.
    /** @type {{ group: any, y: number }[]} */
    const compacted = [];
    let topLimit = -Infinity;
    for (const entry of settled) {
      const group = entry.group;
      const isAnchor = anchorKey != null && group.path === anchorKey;
      let y = entry.y;
      if (
        !isAnchor &&
        removedGroups.length > 0 &&
        removedInterval(entry.y)
      ) {
        const preferred = group.y;
        if (preferred < entry.y - EPSILON) {
          const candidate = Math.max(topLimit, preferred);
          if (candidate < entry.y) y = candidate;
        }
      }
      compacted.push({ group, y });
      placedY.set(group.path, y);
      topLimit = y + group.height + GAP;
    }

    // Intervals inflated by the clearance gap so a packed card lands a full
    // MIN_CARD_CLEARANCE below the card above it.
    /** @type {{ start: number, end: number }[]} */
    const occupied = compacted
      .map(({ group, y }) => ({
        start: y - GAP,
        end: y + group.height + GAP,
      }))
      .sort((left, right) => left.start - right.start || left.end - right.end);

    for (const group of added) {
      let y = group.y;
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
      occupied.push({ start: y - GAP, end: y + group.height + GAP });
      occupied.sort(
        (left, right) => left.start - right.start || left.end - right.end,
      );
    }
  }

  const groups = translated.map((group) =>
    positionedGroup(
      group,
      group.x,
      placedY.get(group.path) ?? group.y,
      group.height,
    ),
  );
  return normalizeReconciled(groups, next.edges, cardMetrics);
}

/**
 * Rebuild rows, flank-side edges, and bounds from reconciled card positions.
 * @param {any[]} groups
 * @param {any[]} [sourceEdges]
 */
function normalizeReconciled(groups, sourceEdges = [], metrics = COMFORTABLE_METRICS) {
  const byPath = new Map(groups.map((group) => [group.path, group]));
  const rows = [];
  for (const group of groups) {
    if (group.folded) continue;
    group.rows.forEach((row, index) => {
      rows.push({
        node: row.node,
        dir: group.path,
        expanded: row.expanded,
        x: group.x + metrics.rowInset,
        y:
          group.y +
          metrics.headerHeight +
          GROUP_PADDING +
          index * metrics.rowHeight,
        width: metrics.cardWidth - metrics.rowInset * 2,
        height: metrics.rowHeight,
      });
    });
  }
  const edges = [];
  for (const source of sourceEdges) {
    const parent = byPath.get(source.from);
    const child = byPath.get(source.childPath);
    if (!parent || !child) continue;
    const rowIndex = parent.rows.findIndex(
      (row) => row.node.path === child.path,
    );
    if (rowIndex < 0) continue;
    const side = child.x < parent.x - 0.001 ? "left" : "right";
    edges.push(
      buildEdge(
        parent.path,
        parent.x,
        parent.y,
        child.path,
        child.x,
        child.y,
        rowIndex,
        side,
        metrics,
      ),
    );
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
  if (groups.length === 0) {
    return {
      width: 0,
      height: 0,
      minX: 0,
      minY: 0,
      groups: [],
      rows: [],
      edges: [],
    };
  }
  return {
    width: maxX - minX,
    height: maxY - minY,
    minX,
    minY,
    groups,
    rows,
    edges,
  };
}

/**
 * Copy a group into a positioned layout card with a fixed shape.
 *
 * Object spread (`{ ...group }`) sends V8 through the generic
 * CopyDataProperties path; profiling the 5,000-card layout showed it costing
 * ~10 ms of a ~14 ms layout plus heavy GC. Explicitly copying the documented
 * `GroupModel` fields keeps the hot loop monomorphic and allocation-light.
 */
function positionedGroup(group, x, y, height) {
  return {
    path: group.path,
    node: group.node,
    depth: group.depth,
    rows: group.rows,
    rowCount: group.rowCount,
    moreCount: group.moreCount,
    listing: group.listing,
    loading: group.loading,
    error: group.error,
    folded: group.folded,
    heavyGuard: group.heavyGuard,
    sizeInfo: group.sizeInfo,
    total: group.total,
    truncated: group.truncated,
    children: group.children,
    x,
    y,
    width: COLUMN_WIDTH,
    height,
  };
}

function buildEdge(
  parentPath,
  parentX,
  parentY,
  childPath,
  childX,
  childY,
  rowIndex,
  side,
  metrics = COMFORTABLE_METRICS,
) {
  const left = side === "left";
  return {
    from: parentPath,
    childPath,
    side,
    x1: parentX + (left ? metrics.rowInset : metrics.cardWidth - metrics.rowInset),
    y1:
      parentY +
      metrics.headerHeight +
      GROUP_PADDING +
      rowIndex * metrics.rowHeight +
      metrics.rowHeight / 2,
    x2: left ? childX + metrics.cardWidth : childX,
    y2: childY + metrics.headerHeight / 2,
  };
}

function cardHeight(group, editing, metrics = COMFORTABLE_METRICS) {
  if (group.folded) return metrics.headerHeight;
  const rows = group.rows.length;
  const note = noteFor(group);
  const editorSlot = editing?.kind === "new" && editing.dir === group.path;
  const summarySlot = showsMore(group) ? 1 : 0;
  // The heavy warning, the empty-folder note and the unloaded retry note are
  // two lines: the copy and its action. Other notes stay one line.
  const noteTwoLines =
    note && (note.kind === "heavy" || note.newFolder || (note.kind === "empty" && note.retry));
  const noteSlots = note ? (noteTwoLines ? 2 : 1) : 0;
  const slots = rows + summarySlot + noteSlots + (editorSlot ? 1 : 0);
  return metrics.headerHeight + GROUP_PADDING * 2 + slots * metrics.rowHeight;
}

/**
 * Pure Map v2 arrangement.
 *
 * Every child subtree is built outward to the right (root card at local
 * (0,0), descendants in columns to its right, flank stacks vertically centred
 * on the root card's midpoint and wrapped into further columns when a stack
 * exceeds `budget`). At the tree root the child subtrees are balanced across a
 * right and a left flank by full subtree height (largest first, sibling order
 * as the deterministic tie-break); left-flank subtrees are mirrored so their
 * descendants continue left. All other parents inherit the direction of the
 * flank they sit on, so every descendant subtree grows outward and never
 * crosses toward the focus.
 */
function layoutTree(tree, editing, budget, metrics = COMFORTABLE_METRICS) {
  const rootHeight = cardHeight(tree, editing, metrics);
  const childLayouts = tree.folded
    ? []
    : tree.children.map((child) => buildOutward(child, editing, budget, metrics));

  // Balance the root's right and left flanks by total subtree height. Ties
  // are resolved right-first; equal-height siblings break by sibling order.
  const ranked = childLayouts
    .map((layout, index) => ({ layout, index }))
    .sort(
      (left, right) =>
        right.layout.height - left.layout.height ||
        left.index - right.index,
    );
  const rightPick = [];
  const leftPick = [];
  let rightSum = 0;
  let leftSum = 0;
  for (const entry of ranked) {
    if (rightSum <= leftSum) {
      rightPick.push(entry);
      rightSum += entry.layout.height;
    } else {
      leftPick.push(entry);
      leftSum += entry.layout.height;
    }
  }
  const right = rightPick
    .sort((left, right) => left.index - right.index)
    .map((entry) => entry.layout);
  const left = leftPick
    .sort((left, right) => left.index - right.index)
    .map((entry) => entry.layout);

  const rightFlank = placeRootFlank(rootHeight, right, "right", budget);
  const leftFlank = placeRootFlank(rootHeight, left, "left", budget);
  const placed = [
    { group: tree, x: 0, y: 0, height: rootHeight },
    ...rightFlank.placed,
    ...leftFlank.placed,
  ];

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const card of placed) {
    minX = Math.min(minX, card.x);
    minY = Math.min(minY, card.y);
    maxX = Math.max(maxX, card.x + COLUMN_WIDTH);
    maxY = Math.max(maxY, card.y + card.height);
  }
  const shiftX = minX === Infinity ? 0 : -minX;
  const shiftY = minY === Infinity ? 0 : -minY;
  const byPath = new Map();
  for (const card of placed) {
    card.x += shiftX;
    card.y += shiftY;
    byPath.set(card.group.path, card);
  }

  const groups = [];
  const rows = [];
  const edges = [];
  const visit = (group, position) => {
    if (!position) return;
    groups.push(positionedGroup(group, position.x, position.y, position.height));
    if (!group.folded) {
      const rowIndexByPath = group.children.length > 0
        ? new Map()
        : null;
      group.rows.forEach((row, index) => {
        if (rowIndexByPath) rowIndexByPath.set(row.node.path, index);
        rows.push({
          node: row.node,
          dir: group.path,
          expanded: row.expanded,
          x: position.x + metrics.rowInset,
          y:
            position.y +
            metrics.headerHeight +
            GROUP_PADDING +
            index * metrics.rowHeight,
          width: metrics.cardWidth - metrics.rowInset * 2,
          height: metrics.rowHeight,
        });
      });
      for (const child of group.children) {
        const childPosition = byPath.get(child.path);
        if (!childPosition) continue;
        const rowIndex = rowIndexByPath
          ? (rowIndexByPath.get(child.path) ?? -1)
          : -1;
        if (rowIndex >= 0) {
          const side =
            childPosition.x < position.x - 0.001 ? "left" : "right";
          edges.push(
            buildEdge(
              group.path,
              position.x,
              position.y,
              child.path,
              childPosition.x,
              childPosition.y,
              rowIndex,
              side,
              metrics,
            ),
          );
        }
        visit(child, childPosition);
      }
    }
  };
  visit(tree, byPath.get(tree.path));

  return {
    width: maxX - minX,
    height: maxY - minY,
    minX: 0,
    minY: 0,
    groups,
    rows,
    edges,
  };
}

/**
 * Build one subtree in its outward (rightward) coordinate frame. The root card
 * occupies (0,0)–(COLUMN_WIDTH, cardHeight); descendants continue to the right
 * in columns. The subtree bounding box is symmetric around the root card's
 * vertical midpoint, and `height` is that full bounding height.
 */
function buildOutward(group, editing, budget, metrics = COMFORTABLE_METRICS) {
  const height = cardHeight(group, editing, metrics);
  const childLayouts = group.folded
    ? []
    : group.children.map((child) => buildOutward(child, editing, budget, metrics));
  const cards = [{ group, x: 0, y: 0, height }];
  let rightExtent = COLUMN_WIDTH;
  let maxStack = 0;
  if (childLayouts.length > 0) {
    const columns = packFlankColumns(childLayouts, budget);
    let cursorRight = COLUMN_WIDTH + COLUMN_GAP;
    for (const column of columns) {
      const stackHeight = columnHeight(column);
      maxStack = Math.max(maxStack, stackHeight);
      let cursorY = height / 2 - stackHeight / 2;
      const x = cursorRight;
      let columnRight = cursorRight;
      for (const layout of column) {
        const ty = cursorY + layout.height / 2 - layout.cardHeight / 2;
        for (const card of layout.cards) {
          card.x += x;
          card.y += ty;
          cards.push(card);
        }
        columnRight = Math.max(columnRight, x + layout.rightExtent);
        cursorY += layout.height + SIBLING_GAP;
      }
      rightExtent = Math.max(rightExtent, columnRight);
      cursorRight = rightExtent + COLUMN_GAP;
    }
  }
  return {
    group,
    cardHeight: height,
    height: Math.max(height, maxStack),
    rightExtent,
    cards,
  };
}

function columnHeight(layouts) {
  let total = 0;
  for (let index = 0; index < layouts.length; index += 1) {
    total += layouts[index].height;
    if (index > 0) total += SIBLING_GAP;
  }
  return total;
}

function packFlankColumns(layouts, budget) {
  const columns = [];
  let current = [];
  let used = 0;
  for (const layout of layouts) {
    const nextUsed =
      current.length === 0
        ? layout.height
        : used + SIBLING_GAP + layout.height;
    if (current.length > 0 && nextUsed > budget) {
      columns.push(current);
      current = [layout];
      used = layout.height;
    } else {
      current.push(layout);
      used = nextUsed;
    }
  }
  if (current.length > 0) columns.push(current);
  return columns;
}

function placeRootFlank(parentHeight, layouts, side, budget) {
  const placed = [];
  if (layouts.length === 0) return { placed, maxStack: 0 };
  const columns = packFlankColumns(layouts, budget);
  let maxStack = 0;
  if (side === "right") {
    let cursorRight = COLUMN_WIDTH + COLUMN_GAP;
    for (const column of columns) {
      const stackHeight = columnHeight(column);
      maxStack = Math.max(maxStack, stackHeight);
      let cursorY = parentHeight / 2 - stackHeight / 2;
      const x = cursorRight;
      let columnRight = cursorRight;
      for (const layout of column) {
        const ty = cursorY + layout.height / 2 - layout.cardHeight / 2;
        for (const card of layout.cards) {
          card.x += x;
          card.y += ty;
          placed.push(card);
        }
        columnRight = Math.max(columnRight, x + layout.rightExtent);
        cursorY += layout.height + SIBLING_GAP;
      }
      cursorRight = columnRight + COLUMN_GAP;
    }
    return { placed, maxStack };
  }
  let cursorLeft = -(COLUMN_WIDTH + COLUMN_GAP);
  for (const column of columns) {
    const stackHeight = columnHeight(column);
    maxStack = Math.max(maxStack, stackHeight);
    let cursorY = parentHeight / 2 - stackHeight / 2;
    const x = cursorLeft;
    let columnLeft = x + COLUMN_WIDTH;
    for (const layout of column) {
      const ty = cursorY + layout.height / 2 - layout.cardHeight / 2;
      for (const card of layout.cards) {
        card.x = x - card.x;
        card.y += ty;
        placed.push(card);
      }
      columnLeft = Math.min(
        columnLeft,
        x - (layout.rightExtent - COLUMN_WIDTH),
      );
      cursorY += layout.height + SIBLING_GAP;
    }
    cursorLeft = columnLeft - COLUMN_GAP - COLUMN_WIDTH;
  }
  return { placed, maxStack };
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
    return {
      kind: "empty",
      text: "This folder is empty",
      retry: false,
      newFolder: true,
    };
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
 * @param {(path: string) => void} [options.onNewFolder]
 * @param {(path: string) => void} [options.onLoadAll]
 * @param {(path: string) => void} [options.onCalculateSize]
 * @param {() => void} options.onBackgroundClick
 * @param {(path: string) => void} [options.onRenameRequested]
 * @param {(path: string, value: string) => void} [options.onRenameCommit]
 * @param {() => void} [options.onRenameCancel]
 * @param {(dir: string, value: string) => void} [options.onNewFolderCommit]
 * @param {() => void} [options.onNewFolderCancel]
 * @param {(path: string, event: MouseEvent) => void} [options.onContextMenu]
 * @param {(percent: number) => void} [options.onZoomChange]
 * @param {(camera: { pan: { x: number, y: number }, scale: number }) => void} [options.onCameraChange]
 * @param {() => void} [options.onSceneChange]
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
    onNewFolder,
    onLoadAll,
    onCalculateSize,
    onBackgroundClick,
    onRenameRequested,
    onRenameCommit,
    onRenameCancel,
    onNewFolderCommit,
    onNewFolderCancel,
    onContextMenu,
    onZoomChange,
    onCameraChange,
    onSceneChange,
  } = options;

  let layout = {
    width: 0,
    height: 0,
    minX: 0,
    minY: 0,
    groups: [],
    rows: [],
    edges: [],
  };
  let scale = 1;
  let pan = { x: 44, y: 40 };
  let isPanning = false;
  let panStart = { x: 0, y: 0 };
  let moved = false;
  let cameraFrame = 0;
  let cameraApplyFrame = 0;
  let windowSyncFrame = 0;
  /** @type {Set<{ frame: number }>} */
  const edgeTweens = new Set();

  /** @type {Map<string, HTMLElement>} instantiated rows only (culled DOM) */
  const rowElements = new Map();
  /** @type {Map<string, HTMLElement>} instantiated cards only (culled DOM) */
  const groupElements = new Map();
  /** Keyed element pools: path -> { element, signature, ... }. */
  const cardPool = new Map();
  const rowPool = new Map();
  const edgePool = new Map();
  /** Active edge entries, ordered by insertion; applySelection animates these. */
  let edgeElements = [];
  /** @type {Map<string, any>} active edge key -> entry */
  const activeEdges = new Map();
  let cardIndex = null;
  /** @type {Map<string, any>} */
  let groupByPath = new Map();
  /** @type {Map<string, any>} */
  let rowByPath = new Map();
  /** @type {Map<string, string>} row path -> owner card path */
  let rowOwnerByPath = new Map();
  /** @type {Map<string, any>} child card path -> layout edge */
  let edgeByChildPath = new Map();
  /** Cached viewport box; refreshed on render, resize, and window sync. */
  let viewportBox = { width: DEFAULT_VIEWPORT.width, height: DEFAULT_VIEWPORT.height };
  let viewportObserver = null;

  const perfStats = {
    layoutMs: 0,
    renderMs: 0,
    frameMs: 0,
    windowSyncMs: 0,
    lastRenderAt: 0,
    lastSyncAt: 0,
    instantiatedCards: 0,
    totalCards: 0,
    instantiatedRows: 0,
    totalRows: 0,
    instantiatedEdges: 0,
    totalEdges: 0,
  };
  /** Pending chunked insertion across frames; cancelled by the next sync. */
  let pendingWindow = null;
  let pendingWindowFrame = 0;
  let windowSyncGeneration = 0;
  let viewportResizeObserver = null;

  let selectedPath = null;
  let selectedPaths = new Set();
  let selectedAncestors = new Set();
  let tabStop = null;
  let editing = null;
  let matchPaths = new Set();
  let searchQuery = "";
  let currentMatchPath = null;
  let sortBy = "name";
  let density = DEFAULT_DENSITY;
  let planSources = new Set();
  let planDestinations = new Set();
  const extraPins = new Set();
  let focusedPath = null;
  let dragState = { sources: new Set(), target: null, invalid: null };

  // Icon loading: bounded LRU cache, bounded concurrency, cancellable waiters.
  const iconCache = new Map();
  const iconFailed = new Set();
  /** @type {Map<string, Set<HTMLImageElement>>} */
  const iconWaiters = new Map();
  const iconQueue = [];
  const iconQueued = new Set();
  const iconInflight = new Set();
  /** @type {WeakMap<HTMLImageElement, string>} */
  const iconOwned = new WeakMap();
  let iconActive = 0;

  function iconCacheGet(path) {
    if (!iconCache.has(path)) return null;
    const value = iconCache.get(path);
    iconCache.delete(path);
    iconCache.set(path, value);
    return value;
  }

  function iconCacheSet(path, value) {
    if (iconCache.has(path)) iconCache.delete(path);
    iconCache.set(path, value);
    while (iconCache.size > ICON_CACHE_LIMIT) {
      const oldest = iconCache.keys().next().value;
      iconCache.delete(oldest);
    }
  }

  function requestIcon(path, image, isFolder) {
    const cached = iconCacheGet(path);
    if (cached) {
      image.src = cached;
      return;
    }
    image.src = fallbackIconUrl(isFolder);
    if (iconFailed.has(path)) return;
    iconOwned.set(image, path);
    let waiters = iconWaiters.get(path);
    if (!waiters) {
      waiters = new Set();
      iconWaiters.set(path, waiters);
    }
    waiters.add(image);
    if (!iconQueued.has(path) && !iconInflight.has(path)) {
      iconQueued.add(path);
      iconQueue.push(path);
      pumpIcons();
    }
  }

  /** Drop an element's pending icon interest when it leaves the window. */
  function releaseIconOwner(element) {
    if (!element) return;
    const images = element.matches?.("img.node-icon")
      ? [element]
      : element.querySelectorAll
        ? element.querySelectorAll("img.node-icon")
        : [];
    for (const image of images) {
      const path = iconOwned.get(image);
      if (!path) continue;
      iconOwned.delete(image);
      const waiters = iconWaiters.get(path);
      if (!waiters) continue;
      waiters.delete(image);
      if (waiters.size === 0) iconWaiters.delete(path);
    }
  }

  function pumpIcons() {
    while (iconActive < ICON_CONCURRENCY && iconQueue.length > 0) {
      const path = iconQueue.shift();
      iconQueued.delete(path);
      if (iconInflight.has(path)) continue;
      const waiters = iconWaiters.get(path);
      // A queued request whose elements left the window is dropped.
      if (!waiters || waiters.size === 0) continue;
      const rootId = getRootId();
      if (!rootId) continue;
      iconInflight.add(path);
      iconActive += 1;
      const ownedWaiters = waiters;
      const rootAtStart = rootId;
      invoke("get_icon", { rootId, path })
        .then((url) => {
          if (typeof url !== "string" || !url.startsWith("data:")) return;
          if (getRootId() !== rootAtStart) return;
          iconCacheSet(path, url);
          // Apply only to images still waiting for this path.
          for (const image of iconWaiters.get(path) ?? []) {
            if (iconOwned.get(image) === path) image.src = url;
          }
        })
        .catch(() => {
          // Keep the inline fallback and remember the failure so a structural
          // rebuild does not queue the same doomed request again.
          iconFailed.add(path);
        })
        .finally(() => {
          iconInflight.delete(path);
          if (iconWaiters.get(path) === ownedWaiters) {
            iconWaiters.delete(path);
          }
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

  function refreshViewportBox() {
    if (viewport.scrollLeft) viewport.scrollLeft = 0;
    if (viewport.scrollTop) viewport.scrollTop = 0;
    const rect = viewport.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      viewportBox = {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    }
    return viewportBox;
  }

  function measureViewport() {
    if (
      !(viewportBox.width > 0) ||
      !(viewportBox.height > 0) ||
      viewportBox.left == null
    ) {
      refreshViewportBox();
    }
    return viewportBox;
  }

  function cancelCameraApply() {
    if (cameraApplyFrame) {
      cancelAnimationFrame(cameraApplyFrame);
      cameraApplyFrame = 0;
    }
  }

  function scheduleCameraApply() {
    // The transform is immediate so getCamera()/gesture contracts stay
    // synchronous; the DOM culling window is coalesced to one rAF.
    applyTransformNow();
    if (windowSyncFrame) return;
    windowSyncFrame = requestAnimationFrame(() => {
      windowSyncFrame = 0;
      const started = performance.now();
      syncWindowNow({ structural: false });
      perfStats.frameMs = Number((performance.now() - started).toFixed(2));
    });
  }

  function applyTransformNow() {
    world.style.transform = `translate(${pan.x}px, ${pan.y}px) scale(${scale})`;
    world.classList.toggle("is-overview", scale < OVERVIEW_ZOOM);
    onZoomChange?.(Math.round(scale * 100));
    onCameraChange?.({ pan: { ...pan }, scale });
  }

  /**
   * Apply a non-animated camera jump with the stylesheet transition disabled,
   * flush the style, then restore normal transition rules for later gestures.
   */
  function applyTransformInstantly() {
    world.classList.add("is-camera-instant");
    applyTransformNow();
    // Reading layout flushes the computed transform while transition: none is
    // active, so restoring the class cannot tween from the previous camera.
    void world.offsetWidth;
    world.classList.remove("is-camera-instant");
  }

  /**
   * Update the world transform and the culling window together inside one
   * rAF (camera moves coalesce pointer/wheel/tween frames). `getCamera()`
   * stays immediate; only the DOM paint waits for the frame.
   */
  function commitCameraFrame({ instant = false } = {}) {
    const started = performance.now();
    if (instant) applyTransformInstantly();
    else applyTransformNow();
    if (layout.groups.length > 0) syncWindowNow({ structural: false });
    perfStats.frameMs = Number((performance.now() - started).toFixed(2));
  }

  function onPointerMove(event) {
    if (!isPanning) return;
    const rawX = event.clientX - panStart.x;
    const rawY = event.clientY - panStart.y;
    if (Math.abs(rawX - pan.x) > 2 || Math.abs(rawY - pan.y) > 2) moved = true;
    pan = clampManualPan({ x: rawX, y: rawY });
    scheduleCameraApply();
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
    pan = clampManualPan({
      x: pan.x - event.deltaX,
      y: pan.y - event.deltaY,
    });
    scheduleCameraApply();
  }

  function zoomAt(clientX, clientY, factor) {
    const box = measureViewport();
    const pointX = clientX - (box.left ?? 0);
    const pointY = clientY - (box.top ?? 0);
    const next = clampScale(scale * factor);
    if (next === scale) return;
    pan = {
      x: pointX - ((pointX - pan.x) * next) / scale,
      y: pointY - ((pointY - pan.y) * next) / scale,
    };
    scale = next;
    scheduleCameraApply();
  }

  function clampScale(value) {
    return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, value));
  }

  function layoutBounds() {
    return {
      x: layout.minX ?? 0,
      y: layout.minY ?? 0,
      width: layout.width,
      height: layout.height,
    };
  }

  /** Keep manual pans/scrolls anchored to the rendered graph's bounding box. */
  function clampManualPan(nextPan) {
    const box = measureViewport();
    return clampPan(
      nextPan,
      scale,
      layoutBounds(),
      { width: box.width, height: box.height },
    );
  }

  /**
   * Fit the viewport: pad content by `FIT_PADDING`, centre it, and clamp zoom
   * to `FIT_MIN_ZOOM`–`FIT_MAX_ZOOM`. Pass `maxDepth` to frame only group
   * cards at or above that layout depth (0 is the root); the Fit button and
   * Cmd/Ctrl+0 fit the whole loaded tree. The move tweens like every other
   * programmatic camera change (and jumps when motion is disabled).
   * @param {{ maxDepth?: number | null, animate?: boolean, duration?: number }} [options]
   */
  function fit(
    { maxDepth = null, animate = true, duration = STRUCTURE_CAMERA_DURATION } = {},
  ) {
    const box = measureViewport();
    const plan = planFitCamera(fitBounds(maxDepth), {
      width: box.width,
      height: box.height,
    });
    moveCameraTo(
      { x: plan.pan.x, y: plan.pan.y, scale: plan.scale },
      { animate, duration },
    );
  }

  /** Bounding box of all cards, or just the shallow ones for a focus fit. */
  function fitBounds(maxDepth) {
    const groups =
      maxDepth == null
        ? layout.groups
        : layout.groups.filter((group) => group.depth <= maxDepth);
    if (groups.length === 0) {
      return layoutBounds();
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
    const box = measureViewport();
    zoomAt(
      (box.left ?? 0) + box.width / 2,
      (box.top ?? 0) + box.height / 2,
      factor,
    );
  }

  /**
   * Frame the union of the selected rows/cards with Fit padding (32 px) and
   * the 0.5×–1.5× fit zoom range, animating there through the one camera path.
   * @param {string[]} paths
   * @param {{ animate?: boolean, duration?: number }} [options]
   */
  function fitSelection(
    paths,
    { animate = true, duration = STRUCTURE_CAMERA_DURATION } = {},
  ) {
    const list = Array.isArray(paths) ? paths : paths ? [paths] : [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = 0;
    for (const path of list) {
      const item = layoutItem(path, { preferGroup: false });
      if (!item) continue;
      minX = Math.min(minX, item.x);
      minY = Math.min(minY, item.y);
      maxX = Math.max(maxX, item.x + item.width);
      maxY = Math.max(maxY, item.y + item.height);
      found += 1;
    }
    if (found === 0) return false;
    const box = measureViewport();
    const plan = planFitCamera(
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      { width: box.width, height: box.height },
    );
    moveCameraTo(
      { pan: plan.pan, scale: plan.scale },
      { animate, duration },
    );
    return true;
  }

  /**
   * The card the Map v2 camera treats as its focus: the selected card when
   * there is a selection (a selected folder's own expanded card, or the parent
   * card owning the selected row), otherwise the open root card.
   */
  function currentFocusPath() {
    if (selectedPath) {
      if (groupByPath.has(selectedPath)) return selectedPath;
      const owner = rowOwnerByPath.get(selectedPath);
      if (owner) return owner;
    }
    const rootGroup =
      layout.groups.find((group) => group.depth === 0) ?? layout.groups[0];
    return rootGroup?.path ?? null;
  }

  /**
   * Map v2 focus camera. `fit: true` frames content at or above `maxDepth`
   * around the focus card; otherwise the focus card is centred at the current
   * zoom (zooming out only when the card itself is larger than the safe frame).
   * Both paths move through the one ease-in-out camera tween.
   * @param {{ fit?: boolean, maxDepth?: number | null, animate?: boolean, duration?: number, margin?: number }} [options]
   */
  function focusCamera(
    {
      fit: fitContent = false,
      maxDepth = null,
      animate = true,
      duration = FOCUS_CAMERA_DURATION,
      margin = SAFE_FRAME,
    } = {},
  ) {
    const path = currentFocusPath();
    const group = path ? groupByPath.get(path) : null;
    if (!group) return false;
    const box = measureViewport();
    const size = {
      width: box.width || DEFAULT_VIEWPORT.width,
      height: box.height || DEFAULT_VIEWPORT.height,
    };
    const focusBox = {
      x: group.x,
      y: group.y,
      width: COLUMN_WIDTH,
      height: group.height,
    };
    if (fitContent) {
      const plan = planFocusFitCamera(focusBox, fitBounds(maxDepth), size);
      moveCameraTo(
        { pan: plan.pan, scale: plan.scale },
        { animate, duration },
      );
    } else {
      const plan = planFocusCentreCamera(focusBox, size, scale, { margin });
      moveCameraTo(
        { pan: plan.pan, scale: plan.scale },
        { animate, duration },
      );
    }
    return true;
  }

  /**
   * Centre the camera on a world-space point (used by minimap clicks and
   * drags). The pan is clamped so the graph can never be lost off-screen;
   * click jumps animate 200 ms, drags pass `animate: false`.
   * @param {{ x: number, y: number }} point
   * @param {{ animate?: boolean, duration?: number }} [options]
   */
  function centerOnWorldPoint(
    point,
    { animate = true, duration = 200 } = {},
  ) {
    if (!point) return false;
    const box = measureViewport();
    const size = { width: box.width, height: box.height };
    const rawPan = {
      x: size.width / 2 - point.x * scale,
      y: size.height / 2 - point.y * scale,
    };
    const targetPan = clampPan(
      rawPan,
      scale,
      layoutBounds(),
      size,
    );
    moveCameraTo(
      { pan: targetPan, scale },
      { animate, duration },
    );
    return true;
  }

  /**
   * Whether any part of a path's card/row currently intersects the viewport.
   * Used for the "Recentre on root" HUD control and navigation checks.
   * @param {string} path
   * @param {{ preferGroup?: boolean }} [options]
   */
  function isPathInViewport(path, { preferGroup = false } = {}) {
    const item = layoutItem(path, { preferGroup });
    if (!item) return false;
    const box = measureViewport();
    const screen = worldBoxToViewport(
      { x: item.x, y: item.y, width: item.width, height: item.height },
      pan,
      scale,
    );
    return (
      screen.x < box.width &&
      screen.x + screen.width > 0 &&
      screen.y < box.height &&
      screen.y + screen.height > 0
    );
  }

  /**
   * Reveal a node (row-first, matching the original search target shape) with
   * the minimum safe-frame camera move; never unconditionally centres. Returns
   * true when the path is rendered, whether or not the camera needed to move.
   * @param {string} path
   * @param {{ animate?: boolean, duration?: number, safeFrame?: number }} [options]
   */
  function focusPath(
    path,
    { animate = true, duration = 350, safeFrame = SAFE_FRAME } = {},
  ) {
    const item = layoutItem(path);
    if (!item) return false;
    revealBox(
      { x: item.x, y: item.y, width: item.width, height: item.height },
      { animate, duration, safeFrame },
    );
    return true;
  }

  /**
   * Reveal any world-space box through the safe-frame camera contract. This
   * is the shared entry point for future navigation surfaces (minimap jumps,
   * fit-to-selection) as well as card/row reveals.
   * @param {{ x: number, y: number, width: number, height: number }} box
   * @param {{ animate?: boolean, duration?: number, safeFrame?: number }} [options]
   */
  function revealBox(
    box,
    {
      animate = true,
      duration = STRUCTURE_CAMERA_DURATION,
      safeFrame = SAFE_FRAME,
    } = {},
  ) {
    const viewBox = measureViewport();
    const plan = planSafeFrameCamera(
      box,
      pan,
      scale,
      { width: viewBox.width, height: viewBox.height },
      safeFrame,
    );
    if (!plan.moved) return false;
    moveCameraTo(
      { x: plan.pan.x, y: plan.pan.y, scale: plan.scale },
      { animate, duration },
    );
    return true;
  }

  /**
   * The layout entry for a path. `preferGroup` picks the expanded card over the
   * folder's row in its parent, which is what expand/collapse tracking wants;
   * the default is row-first, matching the search reveal target shape.
   * @param {string} path
   * @param {{ preferGroup?: boolean }} [options]
   */
  function layoutItem(path, { preferGroup = false } = {}) {
    const group = groupByPath.get(path);
    const row = rowByPath.get(path);
    if (group && (preferGroup || !row)) return groupItem(group);
    if (row) return rowItem(row);
    return null;
  }

  function groupItem(group) {
    const headerHeight = densityMetrics(density).headerHeight;
    return {
      kind: "group",
      x: group.x,
      y: group.y,
      width: COLUMN_WIDTH,
      height: group.height,
      headerHeight,
      anchorY: group.y + headerHeight / 2,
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
   * One camera path for every move, tweening pan and zoom together with a
   * single ease-in-out rAF move. `animate` defaults to false for callers that
   * want an immediate transform; programmatic reveals/fit pass true. When the
   * animations setting is off or reduced motion is requested, the final
   * transform applies immediately. Every caller cancels any prior move first,
   * so Fit, zoom, and manual pan always win.
   * @param {{ x?: number, y?: number, scale?: number, pan?: { x: number, y: number } }} target
   * @param {{ animate?: boolean, duration?: number }} [options]
   */
  function moveCameraTo(
    target,
    { animate = false, duration = STRUCTURE_CAMERA_DURATION } = {},
  ) {
    cancelCamera();
    const targetPan = {
      x: target.pan?.x ?? target.x ?? pan.x,
      y: target.pan?.y ?? target.y ?? pan.y,
    };
    const targetScale = target.scale ?? scale;
    // A camera move to where the camera already sits is not a move: collapsing
    // the root card, or expanding a visible row, must leave the transform alone.
    if (
      Math.abs(targetPan.x - pan.x) < 0.5 &&
      Math.abs(targetPan.y - pan.y) < 0.5 &&
      Math.abs(targetScale - scale) < 0.0005
    ) {
      return;
    }
    if (!animate || !animationsEnabled()) {
      pan = { ...targetPan };
      scale = targetScale;
      commitCameraFrame({ instant: true });
      return;
    }

    const start = { x: pan.x, y: pan.y, scale };
    const startTime = performance.now();
    const durationMs = Math.max(
      1,
      Number(duration) || STRUCTURE_CAMERA_DURATION,
    );
    world.classList.add("is-camera-animating");
    const step = (now) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      // ease-in-out cubic.
      const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
      if (t >= 1) {
        pan = { ...targetPan };
        scale = targetScale;
        commitCameraFrame();
        // Drop the animation class one frame after the final transform so the
        // stylesheet's manual 100 ms transform transition never re-fires from
        // the last tween frame and extends a 300 ms move to ~400 ms.
        cameraFrame = requestAnimationFrame(() => {
          cameraFrame = 0;
          world.classList.remove("is-camera-animating");
        });
        return;
      }
      pan = {
        x: start.x + (targetPan.x - start.x) * eased,
        y: start.y + (targetPan.y - start.y) * eased,
      };
      scale = start.scale + (targetScale - start.scale) * eased;
      commitCameraFrame();
      cameraFrame = requestAnimationFrame(step);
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
    const box = measureViewport();
    const geometry = viewportRectForItem(item, pan, scale);
    return {
      ...geometry,
      kind: item.kind,
      headerHeight: item.headerHeight * scale,
      visible:
        geometry.anchorX >= 0 &&
        geometry.anchorX <= box.width &&
        geometry.anchorY >= 0 &&
        geometry.anchorY <= box.height,
    };
  }

  /**
   * Bring one or more rows/cards into view by the safe-frame minimum. Resolves
   * each target row-first unless `preferGroup` is set (for card reveals), takes
   * their union in world space, and asks `planSafeFrameCamera` for the smallest
   * move that puts every full bound inside the 24 px screen-space frame. No
   * target changes when everything already fits; no centred fallback unless a
   * target is larger than the safe area (then it zooms out down to 0.5×).
   * @param {(string | { path: string, preferGroup?: boolean })[] | string | { path: string, preferGroup?: boolean }} targets
   * @param {{ animate?: boolean, duration?: number, safeFrame?: number }} [options]
   */
  function revealPathsMinimally(
    targets,
    {
      animate = true,
      duration = STRUCTURE_CAMERA_DURATION,
      safeFrame = SAFE_FRAME,
    } = {},
  ) {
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
      minX = Math.min(minX, item.x);
      minY = Math.min(minY, item.y);
      maxX = Math.max(maxX, item.x + item.width);
      maxY = Math.max(maxY, item.y + item.height);
      found += 1;
    }
    if (found === 0) return false;
    return revealBox(
      { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
      { animate, duration, safeFrame },
    );
  }

  function cancelCamera() {
    cancelCameraApply();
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
   * the camera only by the minimal reveal delta, never by centring. With
   * culling, the target is pinned and materialized synchronously even when it
   * is outside the current window (RKS-156).
   * @param {string} path
   * @param {{ moveCamera?: boolean }} [options]
   */
  function focusItem(path, { moveCamera = true } = {}) {
    if (!path) return false;
    if (!groupByPath.has(path) && !rowOwnerByPath.has(path)) return false;
    focusedPath = path;
    setTabStop(path);
    let element = elementFor(path);
    if (!element) {
      syncWindowNow({ structural: false });
      element = elementFor(path);
    }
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

  /* ------------------------------------------------- virtualization window */

  function edgeKeyOf(edge) {
    return `${edge.from}\u0000${edge.childPath}`;
  }

  function edgeSignature(edge) {
    return `${edge.x1},${edge.y1},${edge.x2},${edge.y2}`;
  }

  function matchesDragInfo(info, path, kind) {
    if (!info) return false;
    if (typeof info === "string") return info === path;
    return info.path === path && (!info.kind || info.kind === kind);
  }

  function refreshEdgeElements() {
    edgeElements = [...activeEdges.values()];
  }

  function trimPool(pool, limit, activePaths) {
    if (pool.size <= limit) return;
    for (const key of [...pool.keys()]) {
      if (pool.size <= limit) break;
      if (activePaths?.has(key)) continue;
      pool.delete(key);
    }
  }

  function applyEdgeState(entry) {
    const active =
      Boolean(selectedPath) && selectedAncestors.has(entry.childPath);
    entry.path.classList.toggle("is-active", active);
    entry.dot.classList.toggle("is-active", active);
  }

  function ensureEdgeEntry(edge, structural = false) {
    const key = edgeKeyOf(edge);
    let entry = edgePool.get(key);
    const signature = edgeSignature(edge);
    if (!entry) {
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
      entry = {
        key,
        path,
        dot,
        from: edge.from,
        childPath: edge.childPath,
        edge: { ...edge },
        signature,
      };
      edgePool.set(key, entry);
      edgeLayer.append(path, dot);
      activeEdges.set(key, entry);
      refreshEdgeElements();
      applyEdgeState(entry);
      return entry;
    }
    const active = activeEdges.has(key);
    if (!active) {
      edgeLayer.append(entry.path, entry.dot);
      activeEdges.set(key, entry);
      refreshEdgeElements();
      applyEdgeState(entry);
    }
    if (structural || entry.signature !== signature) {
      entry.edge = { ...edge };
      entry.signature = signature;
      applyEdgeGeometry(entry.path, entry.dot, edge);
    }
    return entry;
  }

  function deactivateEdge(key) {
    const entry = activeEdges.get(key);
    if (!entry) return;
    entry.path.remove();
    entry.dot.remove();
    activeEdges.delete(key);
    refreshEdgeElements();
    trimPool(edgePool, EDGE_POOL_LIMIT, activeEdges);
  }

  function computePins() {
    const cards = new Set();
    const rows = new Set();
    const addPath = (path) => {
      if (!path) return;
      if (groupByPath.has(path)) cards.add(path);
      const owner = rowOwnerByPath.get(path);
      if (owner) {
        rows.add(path);
        cards.add(owner);
      }
    };
    for (const path of extraPins) addPath(path);
    for (const path of transientPins) addPath(path);
    for (const path of selectedPaths) addPath(path);
    addPath(selectedPath);
    addPath(tabStop);
    addPath(focusedPath);
    addPath(currentMatchPath);
    if (editing) {
      if (editing.kind === "rename") addPath(editing.path);
      else if (editing.kind === "new" && groupByPath.has(editing.dir)) {
        cards.add(editing.dir);
      }
    }
    for (const path of dragState.sources) addPath(path);
    if (dragState.target)
      addPath(
        typeof dragState.target === "string"
          ? dragState.target
          : dragState.target.path,
      );
    if (dragState.invalid)
      addPath(
        typeof dragState.invalid === "string"
          ? dragState.invalid
          : dragState.invalid.path,
      );
    return { cards, rows };
  }

  function cancelPendingWindowWork() {
    windowSyncGeneration += 1;
    if (pendingWindowFrame) {
      cancelAnimationFrame(pendingWindowFrame);
      pendingWindowFrame = 0;
    }
    pendingWindow = null;
    if (windowSyncFrame) {
      cancelAnimationFrame(windowSyncFrame);
      windowSyncFrame = 0;
    }
  }

  function updatePerfCounts() {
    perfStats.instantiatedCards = groupElements.size;
    perfStats.instantiatedRows = rowElements.size;
    perfStats.instantiatedEdges = edgeElements.length;
    perfStats.totalCards = layout.groups.length;
    perfStats.totalRows = layout.rows.length;
    perfStats.totalEdges = layout.edges.length;
  }

  function updateCardPosition(entry, group) {
    const style = entry.element.style;
    style.left = `${group.x}px`;
    style.top = `${group.y}px`;
    style.width = `${COLUMN_WIDTH}px`;
    style.height = `${group.height}px`;
  }

  function cardSignatureOf(group) {
    const note = noteFor(group);
    let editingPart = "";
    if (editing?.kind === "new" && editing.dir === group.path) {
      editingPart = `new:${editing.value ?? ""}:${editing.error ?? ""}`;
    } else if (
      editing?.kind === "rename" &&
      rowOwnerByPath.get(editing.path) === group.path
    ) {
      editingPart = `rename:${editing.path}:${editing.value ?? ""}:${editing.error ?? ""}`;
    }
    return [
      group.path,
      group.node?.name ?? "",
      group.node?.kind ?? "",
      group.depth,
      group.folded ? 1 : 0,
      group.total,
      group.loading ? 1 : 0,
      group.truncated ? 1 : 0,
      group.heavyGuard ? 1 : 0,
      group.moreCount,
      group.rowCount,
      density,
      sortBy,
      group.sizeInfo ? JSON.stringify(group.sizeInfo) : "",
      showsMore(group) ? 1 : 0,
      note
        ? `${note.kind}|${note.text}|${note.total ?? ""}|${note.retry ? 1 : 0}|${note.loadAll ? 1 : 0}|${note.newFolder ? 1 : 0}`
        : "",
      editingPart,
      group.rows.map((row) => rowSignatureOf(row, group)).join("\u0001"),
    ].join("\u0002");
  }

  function rowSignatureOf(row, group) {
    const node = row.node;
    const editingPart =
      editing?.kind === "rename" && editing.path === node.path
        ? `e:${editing.value ?? ""}:${editing.error ?? ""}`
        : "";
    return [
      node.path,
      node.name,
      node.kind,
      node.isSymlink ? 1 : 0,
      node.isPackage ? 1 : 0,
      node.isHidden ? 1 : 0,
      isPermissionError(node.error) ? 1 : 0,
      node.name.endsWith(".icloud") ? 1 : 0,
      row.expanded ? 1 : 0,
      group.depth,
      editingPart,
    ].join("\u0003");
  }

  function applyRowStateClasses(element, row) {
    const path = row.node.path;
    const selected = selectedPaths.has(path);
    element.classList.toggle("is-selected", selected);
    element.classList.toggle("is-primary", path === selectedPath);
    element.setAttribute("aria-selected", String(selected));
    element.classList.toggle("is-expanded", Boolean(row.expanded));
    element.classList.toggle("is-match", matchPaths.has(path));
    element.classList.toggle(
      "is-search-current",
      Boolean(currentMatchPath) && path === currentMatchPath,
    );
    element.classList.toggle(
      "is-dimmed",
      Boolean(searchQuery) && !matchPaths.has(path),
    );
    element.classList.toggle("is-plan-source", planSources.has(path));
    element.classList.toggle("is-plan-destination", planDestinations.has(path));
    element.classList.toggle("is-dragging", dragState.sources.has(path));
    element.classList.toggle(
      "is-drop-target",
      matchesDragInfo(dragState.target, path, "row"),
    );
    element.classList.toggle(
      "is-drop-invalid",
      matchesDragInfo(dragState.invalid, path, "row"),
    );
    element.tabIndex = path === tabStop ? 0 : -1;
  }

  function applyCardStateClasses(entry, group) {
    const path = group.path;
    const section = entry.element;
    const selected = selectedPaths.has(path);
    section.classList.toggle("is-selected", selected);
    section.classList.toggle("is-primary", path === selectedPath);
    section.classList.toggle("is-plan-source", planSources.has(path));
    section.classList.toggle("is-plan-destination", planDestinations.has(path));
    section.classList.toggle("is-dragging", dragState.sources.has(path));
    section.classList.toggle(
      "is-drop-target",
      matchesDragInfo(dragState.target, path, "group"),
    );
    section.classList.toggle(
      "is-drop-invalid",
      matchesDragInfo(dragState.invalid, path, "group"),
    );
    if (entry.header) {
      entry.header.setAttribute("aria-selected", String(selected));
      entry.header.tabIndex = path === tabStop ? 0 : -1;
    }
  }

  function getRowElement(row, group) {
    const node = row.node;
    const path = node.path;
    const signature = rowSignatureOf(row, group);
    let poolEntry = rowPool.get(path);
    let element;
    if (poolEntry && poolEntry.signature === signature) {
      element = poolEntry.element;
    } else {
      if (poolEntry?.element) releaseIconOwner(poolEntry.element);
      element = createRowElement(row, group);
      poolEntry = { element, signature };
      rowPool.set(path, poolEntry);
    }
    const wasActive = rowElements.get(path) === element;
    rowElements.set(path, element);
    applyRowStateClasses(element, row);
    if (!wasActive) {
      const image = element.querySelector(".node-icon");
      if (image) requestIcon(path, image, node.kind === "folder");
    }
    trimPool(rowPool, ROW_POOL_LIMIT, rowElements);
    return element;
  }

  function syncCardRegion(entry, group, rowIndices) {
    const count = group.folded ? 0 : group.rows.length;
    const allRowsVisible = !group.folded && rowIndices.length === count;
    const regionKey = allRowsVisible
      ? `all|${density}|${count}`
      : `${density}|${count}|${rowIndices.join(",")}`;
    if (entry.regionSignature === regionKey) return;

    // Build the desired row/spacer sequence without touching the DOM first.
    // Existing row elements that stay in the window are kept in place: moving
    // or detaching them would blur the focused row and interrupt a drag.
    const desired = [];
    const desiredPaths = new Set();
    const metrics = densityMetrics(density);
    const rowHeight = metrics.rowHeight || ROW_HEIGHT;
    if (!group.folded) {
      let cursor = 0;
      for (const index of rowIndices) {
        if (index < 0 || index >= group.rows.length) continue;
        const row = group.rows[index];
        const path = row.node.path;
        if (desiredPaths.has(path)) {
          cursor = Math.max(cursor, index + 1);
          continue;
        }
        if (index > cursor) {
          desired.push({ type: "spacer", height: (index - cursor) * rowHeight });
        }
        desired.push({ type: "row", path, index });
        desiredPaths.add(path);
        cursor = index + 1;
      }
      if (cursor < group.rows.length) {
        desired.push({
          type: "spacer",
          height: (group.rows.length - cursor) * rowHeight,
        });
      }
    }

    const currentRowElements = new Map();
    for (const node of entry.regionNodes) {
      if (node.classList?.contains("file-row") && node.dataset?.path) {
        currentRowElements.set(node.dataset.path, node);
      }
    }

    // Remove leaving rows and old spacers. Rows that remain in the desired
    // window stay attached in their current order.
    for (const node of entry.regionNodes) {
      const path = node.dataset?.path;
      if (path && desiredPaths.has(path)) continue;
      if (path) {
        if (rowElements.get(path) === node) rowElements.delete(path);
        releaseIconOwner(node);
      }
      node.remove();
    }

    const resolved = [];
    for (const item of desired) {
      if (item.type === "spacer") {
        const spacer = document.createElement("div");
        spacer.className = "row-spacer";
        spacer.setAttribute("aria-hidden", "true");
        spacer.style.height = `${item.height}px`;
        resolved.push({ element: spacer, keep: false });
        continue;
      }
      const row = group.rows[item.index];
      const element = getRowElement(row, group);
      const previous = currentRowElements.get(item.path);
      if (previous && previous !== element) {
        // Same path but a changed row signature: retire the old element.
        if (rowElements.get(item.path) === element) releaseIconOwner(previous);
        previous.remove();
      }
      resolved.push({
        element,
        keep: previous === element,
      });
    }

    // Insert only the entering rows and spacers, working backwards from the
    // trailing slot so kept row elements are never moved or detached.
    const anchor = entry.trailing[0] ?? null;
    let next = anchor;
    for (let index = resolved.length - 1; index >= 0; index -= 1) {
      const { element, keep } = resolved[index];
      if (!keep) entry.body.insertBefore(element, next);
      next = element;
    }

    entry.regionNodes = resolved.map((item) => item.element);
    entry.rowPaths = desiredPaths;
    entry.regionSignature = regionKey;
  }

  function createCardEntry(group) {
    const section = document.createElement("section");
    section.className = "dir-group";
    section.setAttribute("role", "group");
    section.setAttribute(
      "aria-label",
      `${group.node.name}, ${group.total} ${group.total === 1 ? "item" : "items"}`,
    );
    if (group.folded) section.classList.add("is-folded");
    section.dataset.path = group.path;
    section.dataset.dropPath = group.path;
    section.style.width = `${COLUMN_WIDTH}px`;
    section.addEventListener("contextmenu", (event) => {
      if (event.target.closest(".file-row")) return;
      event.preventDefault();
      event.stopPropagation();
      onContextMenu?.(group.path, event);
    });
    const header = buildCardHeader(group);
    const body = document.createElement("div");
    body.className = "dir-group__body";
    body.setAttribute("role", "group");
    section.append(header, body);
    const trailing = [];
    if (showsMore(group)) trailing.push(buildMoreElement(group));
    if (editing?.kind === "new" && editing.dir === group.path) {
      trailing.push(buildNewFolderRow(group));
    }
    const note = noteFor(group);
    if (note) trailing.push(buildNoteElement(note, group));
    for (const element of trailing) body.appendChild(element);
    const entry = {
      element: section,
      header,
      body,
      trailing,
      regionNodes: [],
      rowPaths: new Set(),
      regionSignature: "",
      signature: cardSignatureOf(group),
    };
    return entry;
  }

  function ensureCard(group, structural) {
    const path = group.path;
    const signature = cardSignatureOf(group);
    let entry = cardPool.get(path);
    const active = Boolean(entry && groupElements.get(path) === entry.element);
    if (entry && entry.signature === signature) {
      if (!active) {
        groupElements.set(path, entry.element);
        groupsLayer.appendChild(entry.element);
        applyCardStateClasses(entry, group);
        const image = entry.header?.querySelector(".node-icon");
        if (image) requestIcon(path, image, true);
        entry.regionSignature = "";
        updateCardPosition(entry, group);
      } else if (structural) {
        updateCardPosition(entry, group);
      }
      return entry;
    }
    if (entry) {
      if (active) deactivateCard(path);
      else releaseIconOwner(entry.element);
      if (cardPool.get(path) === entry) cardPool.delete(path);
    }
    entry = createCardEntry(group);
    cardPool.set(path, entry);
    groupElements.set(path, entry.element);
    groupsLayer.appendChild(entry.element);
    applyCardStateClasses(entry, group);
    updateCardPosition(entry, group);
    const image = entry.header?.querySelector(".node-icon");
    if (image) requestIcon(path, image, true);
    trimPool(cardPool, CARD_POOL_LIMIT, groupElements);
    return entry;
  }

  function deactivateCard(path) {
    const entry = cardPool.get(path);
    if (!entry) {
      groupElements.delete(path);
      return;
    }
    if (entry.element.isConnected) entry.element.remove();
    for (const node of entry.regionNodes) {
      if (node.dataset?.path) {
        if (rowElements.get(node.dataset.path) === node) {
          rowElements.delete(node.dataset.path);
        }
        releaseIconOwner(node);
      }
      node.remove();
    }
    entry.regionNodes = [];
    entry.rowPaths = new Set();
    entry.regionSignature = "";
    releaseIconOwner(entry.header ?? entry.element);
    if (groupElements.get(path) === entry.element) groupElements.delete(path);
    trimPool(cardPool, CARD_POOL_LIMIT, groupElements);
  }

  function materializeCard(group, rowIndices, structural) {
    const entry = ensureCard(group, structural);
    if (!entry) return;
    syncCardRegion(entry, group, rowIndices);
    const edge = edgeByChildPath.get(group.path);
    if (edge) ensureEdgeEntry(edge, structural);
  }

  function processPendingWindowChunk(pending) {
    if (!pending || pending.generation !== windowSyncGeneration) return;
    pendingWindowFrame = 0;
    const started = performance.now();
    while (
      pending.index < pending.groups.length &&
      performance.now() - started < WINDOW_CHUNK_MS
    ) {
      const group = pending.groups[pending.index];
      pending.index += 1;
      const indices = pending.visibleRows.get(group.path) ?? [];
      materializeCard(group, indices, pending.structural);
    }
    updatePerfCounts();
    if (pending.index < pending.groups.length) {
      pendingWindowFrame = requestAnimationFrame(() => {
        processPendingWindowChunk(pending);
      });
    } else if (pendingWindow === pending) {
      pendingWindow = null;
    }
  }

  /**
   * Synchronize the instantiated DOM window with the current camera, layout,
   * and pinned state. Structural renders pass `structural: true` so card
   * signatures/positions and edge geometry are revalidated; camera frames pass
   * `false` and only instantiate/cull around the new viewport window.
   */
  function syncWindowNow({ structural = false } = {}) {
    const started = performance.now();
    cancelPendingWindowWork();
    if (layout.groups.length === 0) {
      for (const path of [...groupElements.keys()]) deactivateCard(path);
      for (const key of [...activeEdges.keys()]) deactivateEdge(key);
      updatePerfCounts();
      perfStats.windowSyncMs = Number((performance.now() - started).toFixed(2));
      perfStats.lastSyncAt = performance.now();
      return;
    }
    const box = measureViewport();
    const windowBox = cullWorldWindow({ pan, scale }, box, CULL_OVERSCAN);
    const pins = computePins();
    const metrics = densityMetrics(density);
    const candidates = cardIndex
      ? queryCardIndex(cardIndex, windowBox)
      : layout.groups;
    const visibleCards = selectVisibleCards(layout.groups, windowBox, {
      pinnedCards: pins.cards,
      maxCards: MAX_CARDS,
      candidates,
    });
    const visibleRows = selectVisibleRows(visibleCards, windowBox, {
      pinnedRows: pins.rows,
      maxRows: MAX_ROWS,
      metrics,
    });
    const desiredGroups = new Map(visibleCards.map((group) => [group.path, group]));

    // Cull cards that left the window (including their rows) and edges whose
    // child card is no longer instantiated.
    for (const path of [...groupElements.keys()]) {
      if (!desiredGroups.has(path)) deactivateCard(path);
    }
    for (const key of [...activeEdges.keys()]) {
      const entry = activeEdges.get(key);
      if (!entry || !desiredGroups.has(entry.childPath)) deactivateEdge(key);
    }

    // Existing active cards: revalidate content/positions on structural
    // renders; on camera frames only sync the row window of tall cards.
    if (structural) {
      for (const group of visibleCards) {
        if (!groupElements.has(group.path)) continue;
        materializeCard(group, visibleRows.get(group.path) ?? [], true);
      }
    } else {
      for (const group of visibleCards) {
        const entry = cardPool.get(group.path);
        if (!entry || groupElements.get(group.path) !== entry.element) continue;
        syncCardRegion(entry, group, visibleRows.get(group.path) ?? []);
      }
    }

    // New cards: pinned targets first, then the rest in layout order. Small
    // windows materialize synchronously; large ones are chunked across frames.
    const newGroups = [];
    const pinnedNew = [];
    for (const group of visibleCards) {
      if (groupElements.has(group.path)) continue;
      if (pins.cards.has(group.path)) pinnedNew.push(group);
      else newGroups.push(group);
    }
    const queue = [...pinnedNew, ...newGroups];
    const generation = windowSyncGeneration;
    if (queue.length <= 32) {
      for (const group of queue) {
        materializeCard(group, visibleRows.get(group.path) ?? [], structural);
      }
    } else {
      // Materialize every pinned card synchronously so focus/selection/search
      // targets exist before this call returns; then slice the rest.
      for (const group of pinnedNew) {
        materializeCard(group, visibleRows.get(group.path) ?? [], structural);
      }
      const pending = {
        generation,
        structural,
        groups: newGroups,
        visibleRows,
        index: 0,
      };
      pendingWindow = pending;
      const sliceStart = performance.now();
      while (
        pending.index < pending.groups.length &&
        performance.now() - sliceStart < WINDOW_CHUNK_MS
      ) {
        const group = pending.groups[pending.index];
        pending.index += 1;
        materializeCard(group, visibleRows.get(group.path) ?? [], structural);
      }
      if (pending.index < pending.groups.length) {
        pendingWindowFrame = requestAnimationFrame(() => {
          processPendingWindowChunk(pending);
        });
      } else {
        pendingWindow = null;
      }
    }
    updatePerfCounts();
    perfStats.windowSyncMs = Math.round((performance.now() - started) * 100) / 100;
    perfStats.lastSyncAt = performance.now();
  }

  function render(tree, renderOptions = {}) {
    const renderStart = performance.now();
    cancelEdgeAnimations();
    if (renderOptions.anchorPath || renderOptions.animate === true) {
      cancelCamera();
    }
    refreshViewportBox();
    const previousLayout = layout;
    density = normalizeDensity(renderOptions.density ?? density);
    const layoutStart = performance.now();
    const computed = computeLayout(tree, renderOptions.editing ?? null, {
      viewport: {
        width: viewportBox.width || DEFAULT_VIEWPORT.width,
        height: viewportBox.height || DEFAULT_VIEWPORT.height,
      },
      density,
    });
    const nextLayout = reconcileLayout(previousLayout, computed, {
      anchorPath: renderOptions.anchorPath ?? null,
      density,
    });
    perfStats.layoutMs = Number((performance.now() - layoutStart).toFixed(2));
    const previousPaths = new Set(
      previousLayout.groups.map((group) => group.path),
    );
    const addedGroupPaths = nextLayout.groups
      .filter((group) => !previousPaths.has(group.path))
      .map((group) => group.path);
    layout = nextLayout;
    groupByPath = new Map(nextLayout.groups.map((group) => [group.path, group]));
    rowByPath = new Map();
    rowOwnerByPath = new Map();
    for (const row of nextLayout.rows) {
      rowByPath.set(row.node.path, row);
      rowOwnerByPath.set(row.node.path, row.dir);
    }
    edgeByChildPath = new Map(nextLayout.edges.map((edge) => [edge.childPath, edge]));
    cardIndex = buildCardIndex(nextLayout.groups);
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
    sortBy = renderOptions.sortBy ?? sortBy;
    if (renderOptions.currentMatch !== undefined) {
      currentMatchPath = renderOptions.currentMatch;
    }
    tabStop = renderOptions.tabStop ?? tabStop;
    if (Array.isArray(renderOptions.pins)) {
      extraPins.clear();
      for (const path of renderOptions.pins) if (path) extraPins.add(path);
    } else if (renderOptions.pins instanceof Set) {
      extraPins.clear();
      for (const path of renderOptions.pins) if (path) extraPins.add(path);
    }

    const layoutMinX = layout.minX ?? 0;
    const layoutMinY = layout.minY ?? 0;
    const layoutWidth = Math.max(layout.width, 1);
    const layoutHeight = Math.max(layout.height, 1);
    world.style.width = `${layoutWidth}px`;
    world.style.height = `${layoutHeight}px`;
    edgeLayer.style.left = `${layoutMinX}px`;
    edgeLayer.style.top = `${layoutMinY}px`;
    edgeLayer.setAttribute("width", String(layoutWidth));
    edgeLayer.setAttribute("height", String(layoutHeight));
    edgeLayer.setAttribute(
      "viewBox",
      `${layoutMinX} ${layoutMinY} ${layoutWidth} ${layoutHeight}`,
    );

    const persistedCardPaths = new Set(groupElements.keys());
    const persistedEdgeKeys = new Set(activeEdges.keys());
    syncWindowNow({ structural: true });
    applySelection(selectedPaths, selectedPath, selectedAncestors);
    applySearch(searchQuery, matchPaths, currentMatchPath);
    applyPlanHighlight();
    applyTabStop();
    applyTransformNow();
    updatePerfCounts();
    if (renderOptions.animate === true) {
      animateGroups(previousLayout, persistedCardPaths);
      animateEdges(previousLayout, persistedEdgeKeys);
    }
    onSceneChange?.();
    perfStats.renderMs = Number((performance.now() - renderStart).toFixed(2));
    perfStats.lastRenderAt = performance.now();
    return { addedGroupPaths };
  }

  /**
   * Reflow existing cards from their previous position and fade new cards in.
   * Only user-driven expand/collapse passes `animate: true`; initial loads,
   * watcher patches, fit, and search-chain loads stay instant.
   * @param {{ groups: any[] }} previousLayout
   */
  function animateGroups(previousLayout, persistedCardPaths = null) {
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
      if (persistedCardPaths && !persistedCardPaths.has(group.path)) continue;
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
  function animateEdges(previousLayout, persistedEdgeKeys = null) {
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
      if (persistedEdgeKeys && !persistedEdgeKeys.has(key)) continue;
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

  function buildCardHeader(group) {
    const header = document.createElement("header");
    header.className = "dir-group__header";
    header.dataset.path = group.path;
    header.tabIndex = group.path === tabStop ? 0 : -1;
    header.setAttribute("role", "treeitem");
    header.setAttribute("aria-level", String(group.depth + 1));
    header.setAttribute("aria-expanded", String(!group.folded));
    header.setAttribute("aria-selected", String(selectedPaths.has(group.path)));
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
    // Rename is edited on the folder's row (see buildRowElement); a group
    // header editor here would put a second input on the same path and the
    // pair would cancel each other through their blur handlers.
    const name = document.createElement("span");
    name.className = "dir-group__name";
    name.textContent = truncateMiddle(group.node.name, 26);
    name.title = group.path;
    title.append(icon, name);

    const meta = document.createElement("div");
    meta.className = "dir-group__meta";
    const count = document.createElement("span");
    count.className = "dir-group__count";
    count.textContent = group.loading && !group.listing?.loaded ? "…" : String(group.total);
    count.title = `${group.total} items`;
    if (group.truncated) count.classList.add("is-truncated");

    let sizeMeta = null;
    if (group.sizeInfo) {
      sizeMeta = document.createElement("span");
      sizeMeta.className = "dir-group__size";
      sizeMeta.textContent = `· ${formatCardSize(group.sizeInfo)}`;
      sizeMeta.title = formatCardSizeLabel(group.sizeInfo);
      sizeMeta.setAttribute("aria-label", formatCardSizeLabel(group.sizeInfo));
    } else if (sortBy === "size" && group.node.kind === "folder" && !group.node.isSymlink) {
      sizeMeta = document.createElement("span");
      sizeMeta.className = "dir-group__size-unknown";
      sizeMeta.textContent = "?";
      sizeMeta.title = "Size not calculated";
      sizeMeta.setAttribute("role", "img");
      sizeMeta.setAttribute("aria-label", "size not calculated");
    }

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
    meta.append(count);
    if (sizeMeta) meta.append(sizeMeta);
    meta.append(fold);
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
    return header;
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
    image.width = 14;
    image.height = 14;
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

  function createRowElement(row, group) {
    const node = row.node;
    const element = document.createElement("div");
    element.className = "file-row";
    element.dataset.path = node.path;
    element.tabIndex = node.path === tabStop ? 0 : -1;
    element.setAttribute("role", "treeitem");
    element.setAttribute("aria-level", String(group.depth + 2));
    element.setAttribute("aria-selected", String(selectedPaths.has(node.path)));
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
    image.width = 14;
    image.height = 14;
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
      name.textContent = truncateMiddle(node.name, 34);
      name.title = node.path;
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
      const calculate = document.createElement("button");
      calculate.type = "button";
      calculate.className = "group-note__action group-note__calc";
      calculate.textContent = "Calculate size";
      calculate.title = `Calculate size of ${group.node.name}`;
      calculate.setAttribute(
        "aria-label",
        `Calculate size of ${group.node.name}`,
      );
      calculate.addEventListener("click", (event) => {
        event.stopPropagation();
        onCalculateSize?.(group.path);
      });
      foot.append(count, loadAll, calculate);
      element.append(head, foot);
      return element;
    }

    const text = document.createElement("span");
    text.className = "group-note__text";
    text.textContent = note.text;
    text.title = note.kind === "error" || note.kind === "permission" ? group.error ?? note.text : note.text;

    if (note.newFolder) {
      // The empty-folder note keeps both the full "This folder is empty" copy
      // and the New Folder action readable in one row.
      element.classList.add("group-note--new-folder");
      element.append(text);
    } else {
      const glyph = document.createElement("span");
      glyph.className = "group-note__icon";
      glyph.innerHTML = iconSvg(
        note.kind === "permission" ? "lock" : note.kind === "loading" ? "spinner" : "folder-open",
        13,
      );
      if (note.kind === "loading") glyph.classList.add("is-spinning");
      element.append(glyph, text);
    }

    if (note.retry) {
      element.classList.add("group-note--retry");
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "group-note__action group-note__retry";
      retry.textContent = "Retry";
      retry.setAttribute("aria-label", `Retry loading ${group.node.name}`);
      retry.title = "Retry";
      retry.addEventListener("click", (event) => {
        event.stopPropagation();
        onRetry(group.path);
      });
      element.appendChild(retry);
    }

    if (note.newFolder) {
      const foot = document.createElement("div");
      foot.className = "group-note__foot";
      const newFolder = document.createElement("button");
      newFolder.type = "button";
      newFolder.className = "group-note__action group-note__new-folder";
      newFolder.textContent = "New Folder";
      newFolder.setAttribute("aria-label", `New folder in ${group.node.name}`);
      newFolder.title = `New folder in ${group.node.name}`;
      newFolder.addEventListener("click", (event) => {
        event.stopPropagation();
        onNewFolder?.(group.path);
      });
      foot.appendChild(newFolder);
      element.appendChild(foot);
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
    if (group.sizeInfo) parts.push(formatCardSizeLabel(group.sizeInfo));
    else if (sortBy === "size" && group.node.kind === "folder" && !group.node.isSymlink) {
      parts.push("size not calculated");
    }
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
    const inLayout = (path) =>
      Boolean(
        path && (groupByPath.has(path) || rowOwnerByPath.has(path)),
      );
    if (!tabStop || !inLayout(tabStop)) {
      tabStop =
        selectedPath && inLayout(selectedPath)
          ? selectedPath
          : layout.groups[0]?.path ?? layout.rows[0]?.node.path ?? null;
    }
    for (const [path, element] of rowElements) {
      element.tabIndex = path === tabStop ? 0 : -1;
    }
    for (const [path, element] of groupElements) {
      const header =
        element.querySelector(".dir-group__header") ?? element.firstElementChild;
      if (header) header.tabIndex = path === tabStop ? 0 : -1;
    }
  }

  function setTabStop(path) {
    if (!path) return;
    if (!groupByPath.has(path) && !rowOwnerByPath.has(path)) return;
    tabStop = path;
    applyTabStop();
    if (!rowElements.has(path) && !groupElements.has(path)) {
      // A keyboard stop outside the current culling window must still be
      // focusable: instantiate it synchronously (pinned by tabStop).
      syncWindowNow({ structural: false });
      applyTabStop();
    }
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
    for (const element of rowElements.values()) {
      const row = rowByPath.get(element.dataset.path);
      if (row) applyRowStateClasses(element, row);
    }
    for (const [groupPath, element] of groupElements) {
      const entry = cardPool.get(groupPath);
      const group = groupByPath.get(groupPath);
      if (entry && group) applyCardStateClasses(entry, group);
      else {
        const selected = selectedPaths.has(groupPath);
        element.classList.toggle("is-selected", selected);
        element.classList.toggle("is-primary", groupPath === selectedPath);
        element
          .querySelector(".dir-group__header")
          ?.setAttribute("aria-selected", String(selected));
      }
    }
    for (const edge of edgeElements) {
      applyEdgeState(edge);
    }
    const pins = computePins();
    let needsSync = false;
    for (const cardPath of pins.cards) {
      if (!groupElements.has(cardPath)) {
        needsSync = true;
        break;
      }
    }
    if (!needsSync) {
      for (const rowPath of pins.rows) {
        if (!rowElements.has(rowPath)) {
          needsSync = true;
          break;
        }
      }
    }
    if (needsSync && layout.groups.length > 0) {
      syncWindowNow({ structural: false });
    }
    onSceneChange?.();
  }

  function applySearch(query, matches = new Set(), current = currentMatchPath) {
    searchQuery = query ?? "";
    matchPaths = matches instanceof Set ? matches : new Set(matches ?? []);
    currentMatchPath = current ?? null;
    world.classList.toggle("is-searching", Boolean(searchQuery));
    for (const [path, element] of rowElements) {
      element.classList.toggle("is-match", matchPaths.has(path));
      element.classList.toggle(
        "is-search-current",
        Boolean(currentMatchPath) && path === currentMatchPath,
      );
      element.classList.toggle("is-dimmed", Boolean(searchQuery) && !matchPaths.has(path));
    }
    onSceneChange?.();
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

  /**
   * Reapply internal drag source/target classes after window churn (RKS-156).
   * `state.target` / `state.invalid` are `{ path, kind }` so a folder's row and
   * its card (which share a path) can be styled independently.
   */
  function setDragState(state) {
    dragState = {
      sources: new Set(state?.sources ?? []),
      target: state?.target ?? null,
      invalid: state?.invalid ?? null,
    };
    for (const [path, element] of rowElements) {
      const row = rowByPath.get(path);
      if (row) applyRowStateClasses(element, row);
      else {
        element.classList.toggle("is-dragging", dragState.sources.has(path));
        element.classList.toggle(
          "is-drop-target",
          matchesDragInfo(dragState.target, path, "row"),
        );
        element.classList.toggle(
          "is-drop-invalid",
          matchesDragInfo(dragState.invalid, path, "row"),
        );
      }
    }
    for (const [path, entry] of cardPool) {
      if (!groupElements.has(path)) continue;
      const group = groupByPath.get(path);
      if (group) applyCardStateClasses(entry, group);
    }
    // Newly pinned drag source/target rows are materialized on the next sync;
    // when idle, ensure the source row stays instantiated while dragging.
    const pins = computePins();
    let needsSync = false;
    for (const path of pins.cards) {
      if (!groupElements.has(path)) {
        needsSync = true;
        break;
      }
    }
    if (!needsSync) {
      for (const path of pins.rows) {
        if (!rowElements.has(path)) {
          needsSync = true;
          break;
        }
      }
    }
    if (needsSync && layout.groups.length > 0) {
      syncWindowNow({ structural: false });
    }
  }

  const transientPins = new Set();

  /**
   * Make one layout path's DOM element active on demand (used by focus helpers
   * and the context menu) even when it is outside the culling window.
   */
  function ensureElement(path) {
    if (!path) return null;
    if (!groupByPath.has(path) && !rowOwnerByPath.has(path)) return null;
    if (!elementFor(path)) {
      transientPins.add(path);
      try {
        syncWindowNow({ structural: false });
      } finally {
        transientPins.delete(path);
      }
    }
    return elementFor(path);
  }

  function clear() {
    cancelCamera();
    cancelEdgeAnimations();
    cancelPendingWindowWork();
    const activeCards = [...groupElements.keys()];
    for (const path of activeCards) deactivateCard(path);
    for (const key of [...activeEdges.keys()]) deactivateEdge(key);
    cardPool.clear();
    rowPool.clear();
    edgePool.clear();
    rowElements.clear();
    groupElements.clear();
    activeEdges.clear();
    edgeElements = [];
    layout = {
      width: 0,
      height: 0,
      minX: 0,
      minY: 0,
      groups: [],
      rows: [],
      edges: [],
    };
    groupByPath = new Map();
    rowByPath = new Map();
    rowOwnerByPath = new Map();
    edgeByChildPath = new Map();
    cardIndex = null;
    matchPaths = new Set();
    searchQuery = "";
    currentMatchPath = null;
    planSources = new Set();
    planDestinations = new Set();
    extraPins.clear();
    transientPins.clear();
    focusedPath = null;
    dragState = { sources: new Set(), target: null, invalid: null };
    groupsLayer.replaceChildren();
    edgeLayer.replaceChildren();
    updatePerfCounts();
    onSceneChange?.();
  }

  function onGroupsFocusIn(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const item = target.closest(
      ".file-row, .dir-group__header, .group-more, .dir-group__fold, .group-note__action",
    );
    if (!item || !groupsLayer.contains(item)) return;
    const group = item.closest(".dir-group");
    const path =
      item.dataset?.path ??
      (item.classList.contains("file-row")
        ? item.dataset.path
        : group?.dataset.path);
    if (path) focusedPath = path;
  }

  function onGroupsFocusOut() {
    setTimeout(() => {
      if (groupsLayer.contains(document.activeElement) || !focusedPath) return;
      focusedPath = null;
      // Drop the former focus pin right away so an offscreen card does not
      // linger in the DOM until the next camera or structural sync.
      if (layout.groups.length > 0) syncWindowNow({ structural: false });
    }, 0);
  }

  viewport.addEventListener("pointerdown", onPointerDown);
  viewport.addEventListener("pointermove", onPointerMove);
  viewport.addEventListener("pointerup", onPointerUp);
  viewport.addEventListener("pointercancel", onPointerUp);
  viewport.addEventListener("wheel", onWheel, { passive: false });
  groupsLayer.addEventListener("focusin", onGroupsFocusIn);
  groupsLayer.addEventListener("focusout", onGroupsFocusOut);
  refreshViewportBox();
  if (typeof ResizeObserver === "function") {
    viewportResizeObserver = new ResizeObserver(() => {
      refreshViewportBox();
      if (layout.groups.length > 0) {
        scheduleCameraApply();
      }
    });
    viewportResizeObserver.observe(viewport);
  }

  return {
    render,
    clear,
    fit,
    zoomBy,
    focusCamera,
    focusCardPath: currentFocusPath,
    focusPath,
    focusItem,
    revealBox,
    revealPathsMinimally,
    fitSelection,
    centerOnWorldPoint,
    isPathInViewport,
    getLayout: () => layout,
    viewportRectOf,
    setTabStop,
    getTabStop: () => tabStop,
    applySelection,
    applySearch,
    setPlanHighlight,
    setDragState,
    ensureElement,
    setPins(paths) {
      extraPins.clear();
      for (const path of paths ?? []) if (path) extraPins.add(path);
      if (layout.groups.length > 0) syncWindowNow({ structural: false });
    },
    getPerfStats: () => ({
      ...perfStats,
      pendingCards: pendingWindow
        ? Math.max(0, pendingWindow.groups.length - pendingWindow.index)
        : 0,
    }),
    requestIcon,
    getZoom: () => scale,
    getCamera: () => ({ pan: { ...pan }, scale }),
    getBounds: () => layoutBounds(),
    hasPath: (path) =>
      groupByPath.has(path) || rowOwnerByPath.has(path),
    destroy() {
      cancelCamera();
      cancelEdgeAnimations();
      cancelPendingWindowWork();
      viewportResizeObserver?.disconnect();
      viewportResizeObserver = null;
      viewport.removeEventListener("pointerdown", onPointerDown);
      viewport.removeEventListener("pointermove", onPointerMove);
      viewport.removeEventListener("pointerup", onPointerUp);
      viewport.removeEventListener("pointercancel", onPointerUp);
      viewport.removeEventListener("wheel", onWheel);
      groupsLayer.removeEventListener("focusin", onGroupsFocusIn);
      groupsLayer.removeEventListener("focusout", onGroupsFocusOut);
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
