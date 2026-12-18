/**
 * Pure layout regression test.
 *
 * Runs the real `computeLayout` with a synthetic tree and asserts the geometry
 * contract the renderer relies on: parents are centred on their direct
 * children, sibling cards never overlap, rows stay inside their card, and
 * edges land on the child header centre.
 *
 *   node --test scripts/layout-test.mjs
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  COLUMN_GAP,
  COLUMN_PITCH,
  COLUMN_WIDTH,
  DEFAULT_VIEWPORT,
  FIT_MAX_ZOOM,
  FIT_MIN_ZOOM,
  FIT_PADDING,
  FLANK_BUDGET_MAX,
  FLANK_BUDGET_MIN,
  FOCUS_CAMERA_DURATION,
  GROUP_PADDING,
  HEADER_HEIGHT,
  MIN_CARD_CLEARANCE,
  PAN_MIN_VISIBLE,
  PAN_MIN_VISIBLE_RATIO,
  ROW_HEIGHT,
  ROW_INSET,
  SAFE_FRAME,
  SIBLING_GAP,
  cameraPanForItem,
  clampPan,
  computeLayout,
  flankHeightBudget,
  itemHeaderVisible,
  layoutViolations,
  minimalPanDelta,
  minimalPanDeltaForWorldRect,
  noteFor,
  planFitCamera,
  planFocusCentreCamera,
  planFocusFitCamera,
  planSafeFrameCamera,
  reconcileLayout,
  showsMore,
  viewportRectForItem,
  worldBoxToViewport,
} from "../src/graph.js";
import { formatRelativeTime } from "../src/format.js";
import * as store from "../src/store.js";

function node(path, kind = "folder", name = null, extra = {}) {
  return {
    id: path,
    parentId: path.slice(0, path.lastIndexOf("/")) || null,
    name: name ?? path.slice(path.lastIndexOf("/") + 1),
    path,
    kind,
    isSymlink: false,
    isPackage: false,
    heavy: false,
    isHidden: false,
    hasChildren: kind === "folder" ? true : null,
    childCount: null,
    size: kind === "file" ? 12 : null,
    modifiedAt: null,
    error: null,
    ...extra,
  };
}

function row(path, kind = "folder", expanded = false) {
  return { node: node(path, kind), expanded };
}

function group(path, depth, rows, children = []) {
  return {
    path,
    node: node(path),
    depth,
    rows,
    rowCount: rows.length,
    moreCount: 0,
    listing: { loaded: true, error: null },
    loading: false,
    error: null,
    folded: false,
    total: rows.length,
    truncated: false,
    children,
  };
}

/**
 * Root
 * ├─ A
 * │  ├─ A1
 * │  └─ A2 (file)
 * ├─ B
 * │  └─ B1
 * └─ root.txt (file)
 */
function fixtureTree() {
  const a1 = group("/A/A1", 2, [row("/A/A1/one.txt", "file"), row("/A/A1/two.txt", "file")]);
  const a2 = group("/A/A2.txt", 2, []);
  const a = group(
    "/A",
    1,
    [
      row("/A/A1", "folder", true),
      row("/A/A2.txt", "file"),
      row("/A/readme.md", "file"),
    ],
    [a1, a2],
  );
  const b1 = group("/B/B1", 2, [row("/B/B1/deep.txt", "file")]);
  const b = group(
    "/B",
    1,
    [row("/B/B1", "folder", true), row("/B/notes.txt", "file")],
    [b1],
  );
  return group(
    "/root",
    0,
    [
      row("/A", "folder", true),
      row("/B", "folder", true),
      row("/root.txt", "file"),
    ],
    [a, b],
  );
}

const TEST_VIEWPORT = { width: 1280, height: 800 };

function findTreeGroup(tree, path) {
  if (!tree) return null;
  if (tree.path === path) return tree;
  for (const child of tree.children ?? []) {
    const found = findTreeGroup(child, path);
    if (found) return found;
  }
  return null;
}

/** Documents fixture mirroring the owner's real folder repro. */
function documentsTree() {
  const expanded = ["Adobe", "ChatGPT", "Codex", "Obsidian Vault", "TeamsFinalShots"];
  const children = expanded.map((name) => {
    const dir = `/Documents/${name}`;
    const library = `${dir}/Library`;
    return group(
      dir,
      1,
      [
        row(library, "folder", true),
        ...Array.from({ length: 4 }, (_, index) =>
          row(`${dir}/photo-${index + 1}.jpg`, "file"),
        ),
      ],
      [
        group(library, 2, [
          row(`${library}/asset-1.png`, "file"),
          row(`${library}/asset-2.png`, "file"),
        ]),
      ],
    );
  });
  const rootRows = expanded.map((name) =>
    row(`/Documents/${name}`, "folder", true),
  );
  return group("/Documents", 0, rootRows, children);
}

/** A 54-child folder used for wrap and aspect-ratio bounds. */
function bigFolderTree() {
  const children = Array.from({ length: 54 }, (_, index) => {
    const name = `Folder-${String(index + 1).padStart(2, "0")}`;
    const dir = `/Big/${name}`;
    return group(dir, 1, [row(`${dir}/note.txt`, "file")]);
  });
  const allRows = children.map((child) =>
    row(child.path, "folder", true),
  );
  const root = group("/Big", 0, allRows.slice(0, 5), children);
  root.rowCount = 54;
  root.moreCount = 49;
  root.total = 54;
  return root;
}

function groupsByPath(layout) {
  return new Map(layout.groups.map((entry) => [entry.path, entry]));
}

function directChildren(parentPath) {
  const tree = fixtureTree();
  const visit = (current) => {
    if (current.path === parentPath) return current.children;
    for (const child of current.children) {
      const found = visit(child);
      if (found) return found;
    }
    return null;
  };
  return (visit(tree) ?? []).map((child) => child.path);
}

function close(actual, expected, message, epsilon = 0.001) {
  assert.ok(
    Math.abs(actual - expected) <= epsilon,
    `${message}: expected ${expected}, got ${actual}`,
  );
}

/** Direct child group cards of a parent in a computed layout, grouped by side. */
function layoutFlanks(layout, tree, parentPath) {
  const groups = groupsByPath(layout);
  const parent = groups.get(parentPath);
  const treeParent = findTreeGroup(tree, parentPath);
  const children = (treeParent?.children ?? [])
    .map((child) => groups.get(child.path))
    .filter(Boolean);
  const left = children.filter((child) => child.x < parent.x);
  const right = children.filter((child) => child.x > parent.x);
  return { parent, left, right, children };
}

/** Vertical bounding extent of a card subtree from the computed layout. */
function subtreeHeight(layout, path) {
  const groups = groupsByPath(layout);
  const childMap = new Map();
  for (const edge of layout.edges) {
    const list = childMap.get(edge.from) ?? [];
    list.push(edge.childPath);
    childMap.set(edge.from, list);
  }
  let minY = Infinity;
  let maxY = -Infinity;
  const visit = (current) => {
    const group = groups.get(current);
    if (!group) return;
    minY = Math.min(minY, group.y);
    maxY = Math.max(maxY, group.y + group.height);
    for (const child of childMap.get(current) ?? []) visit(child);
  };
  visit(path);
  return maxY - minY;
}

test("each parent flank is vertically centred on the parent card midpoint", () => {
  const trees = [fixtureTree(), documentsTree(), bigFolderTree()];
  for (const tree of trees) {
    const layout = computeLayout(tree, null, { viewport: TEST_VIEWPORT });
    for (const parent of layout.groups) {
      const { left, right } = layoutFlanks(layout, tree, parent.path);
      for (const flank of [left, right]) {
        if (flank.length === 0) continue;
        const top = Math.min(...flank.map((child) => child.y));
        const bottom = Math.max(
          ...flank.map((child) => child.y + child.height),
        );
        const parentMidpoint = parent.y + parent.height / 2;
        close(
          (top + bottom) / 2,
          parentMidpoint,
          `${parent.path} flank centre`,
          8,
        );
      }
    }
  }
});

test("root flanks balance by subtree height and descendants grow outward", () => {
  const trees = [fixtureTree(), documentsTree(), bigFolderTree()];
  for (const tree of trees) {
    const layout = computeLayout(tree, null, { viewport: TEST_VIEWPORT });
    const root = layout.groups.find((group) => group.depth === 0);
    const { left, right } = layoutFlanks(layout, tree, root.path);
    if (left.length || right.length) {
      const leftHeight = left.reduce(
        (sum, child) => sum + subtreeHeight(layout, child.path),
        0,
      );
      const rightHeight = right.reduce(
        (sum, child) => sum + subtreeHeight(layout, child.path),
        0,
      );
      const tallest = Math.max(
        0,
        ...[...left, ...right].map((child) =>
          subtreeHeight(layout, child.path),
        ),
      );
      assert.ok(
        Math.abs(rightHeight - leftHeight) <= tallest + 0.001,
        `${root.path} flanks balanced: right ${rightHeight}, left ${leftHeight}, tallest ${tallest}`,
      );
    }
    // Every non-root card shares its side of the tree with its parent: a
    // right-flank subtree never crosses back left of its parent and vice versa.
    for (const edge of layout.edges) {
      const parent = layout.groups.find((group) => group.path === edge.from);
      const child = layout.groups.find(
        (group) => group.path === edge.childPath,
      );
      if (!parent || !child || parent.depth === 0) continue;
      if (edge.side === "right") {
        assert.ok(
          child.x > parent.x,
          `${child.path} continues right of ${parent.path}`,
        );
      } else {
        assert.ok(
          child.x < parent.x,
          `${child.path} continues left of ${parent.path}`,
        );
      }
    }
  }
});

test("nested parents and shallow leaves all stay inside positive coordinates", () => {
  const layout = computeLayout(fixtureTree());
  for (const entry of layout.groups) {
    assert.ok(entry.y >= 0, `${entry.path} must not render above y=0`);
    assert.ok(entry.x >= 0, `${entry.path} must not render left of x=0`);
  }
  assert.ok(layout.height >= HEADER_HEIGHT);
  assert.ok(layout.width > COLUMN_WIDTH);
});

test("sibling cards do not overlap and keep full clearance", () => {
  for (const tree of [fixtureTree(), documentsTree(), bigFolderTree()]) {
    const layout = computeLayout(tree, null, { viewport: TEST_VIEWPORT });
    assert.deepEqual(layoutViolations(layout), []);
    const groups = groupsByPath(layout);
    for (const parent of layout.groups) {
      const children = layout.edges
        .filter((edge) => edge.from === parent.path)
        .map((edge) => groups.get(edge.childPath))
        .filter(Boolean);
      for (const side of ["left", "right"]) {
        const flank = children
          .filter((child) =>
            side === "left" ? child.x < parent.x : child.x > parent.x,
          )
          .sort((left, right) => left.x - right.x || left.y - right.y);
        for (let index = 1; index < flank.length; index += 1) {
          const previous = flank[index - 1];
          const current = flank[index];
          if (Math.abs(current.x - previous.x) > 0.001) continue;
          assert.ok(
            current.y >= previous.y + previous.height + MIN_CARD_CLEARANCE - 0.001,
            `${previous.path} and ${current.path} overlap`,
          );
        }
      }
    }
  }
});

test("cards in one column never overlap, even across branches", () => {
  const layout = computeLayout(fixtureTree());
  const byColumn = new Map();
  for (const entry of layout.groups) {
    const column = byColumn.get(entry.x) ?? [];
    column.push(entry);
    byColumn.set(entry.x, column);
  }
  for (const column of byColumn.values()) {
    column.sort((left, right) => left.y - right.y);
    for (let index = 1; index < column.length; index += 1) {
      const previous = column[index - 1];
      const current = column[index];
      assert.ok(
        current.y >= previous.y + previous.height - 0.001,
        `${previous.path} and ${current.path} overlap in column ${previous.x}`,
      );
    }
  }
});

test("every row sits inside its own card", () => {
  const layout = computeLayout(fixtureTree());
  const groups = groupsByPath(layout);
  assert.equal(layout.rows.length, 11);

  for (const entry of layout.rows) {
    const parent = groups.get(entry.dir);
    assert.ok(parent, `missing group for ${entry.dir}`);
    assert.ok(
      entry.y >= parent.y + HEADER_HEIGHT + GROUP_PADDING - 0.001,
      `${entry.node.path} starts above its card body`,
    );
    assert.ok(
      entry.y + entry.height <= parent.y + parent.height - GROUP_PADDING + 0.001,
      `${entry.node.path} runs past its card body`,
    );
    close(entry.height, ROW_HEIGHT, `${entry.node.path} row height`);
  }
});

test("edges attach to the flank side of the parent row and the child's near header", () => {
  for (const tree of [fixtureTree(), documentsTree(), bigFolderTree()]) {
    const layout = computeLayout(tree, null, { viewport: TEST_VIEWPORT });
    const groups = groupsByPath(layout);
    for (const edge of layout.edges) {
      const parent = groups.get(edge.from);
      const child = groups.get(edge.childPath);
      assert.ok(parent, `missing parent group for ${edge.from}`);
      assert.ok(child, `missing child group for ${edge.childPath}`);
      const left = child.x < parent.x;
      assert.equal(edge.side, left ? "left" : "right");
      close(
        edge.y2,
        child.y + HEADER_HEIGHT / 2,
        `${edge.childPath} header centre`,
      );
      close(
        edge.x2,
        left ? child.x + COLUMN_WIDTH : child.x,
        `${edge.childPath} near edge`,
      );
      close(
        edge.x1,
        parent.x + (left ? ROW_INSET : COLUMN_WIDTH - ROW_INSET),
        `${edge.childPath} parent flank edge`,
      );
      assert.ok(edge.y1 >= parent.y && edge.y1 <= parent.y + parent.height);
    }
  }
});

test("a folded group keeps only its header and contributes no child cards", () => {
  const tree = fixtureTree();
  tree.children = [];
  tree.rows = [row("/A", "folder", false), row("/root.txt", "file")];
  const layout = computeLayout(tree);
  assert.equal(layout.groups.length, 1);
  assert.equal(layout.rows.length, 2);
  assert.equal(layout.edges.length, 0);
  assert.equal(layout.groups[0].height, HEADER_HEIGHT + GROUP_PADDING * 2 + 2 * ROW_HEIGHT);
});

test("an empty tree is a zero-size layout", () => {
  assert.deepEqual(computeLayout(null), {
    width: 0,
    height: 0,
    minX: 0,
    minY: 0,
    groups: [],
    rows: [],
    edges: [],
  });
});

test("a previewed card reserves one slot for its +N summary row", () => {
  const parent = group(
    "/P",
    0,
    [row("/P/A", "folder", true), row("/P/b.txt", "file")],
    [group("/P/A", 1, [row("/P/A/x.txt", "file")])],
  );
  parent.rowCount = 56;
  parent.moreCount = 54;
  const layout = computeLayout(parent);
  close(
    layout.groups[0].height,
    HEADER_HEIGHT + GROUP_PADDING * 2 + (2 + 1) * ROW_HEIGHT,
    "card height includes the summary slot",
  );
});

test("a child card without its anchor row draws no fallback edge", () => {
  const parent = group("/P", 0, [row("/P/other.txt", "file")], [
    group("/P/C", 1, []),
  ]);
  const layout = computeLayout(parent);
  assert.equal(layout.edges.length, 0);
});

/* ------------------------------------------------------ camera target math */

function cameraItem(overrides = {}) {
  return {
    x: 580,
    y: 240,
    width: COLUMN_WIDTH,
    height: 300,
    headerHeight: HEADER_HEIGHT,
    anchorY: 240 + HEADER_HEIGHT / 2,
    ...overrides,
  };
}

test("a camera target centres an item when no point is given", () => {
  const item = cameraItem();
  const viewportSize = { width: 1200, height: 800 };
  const pan = cameraPanForItem(item, viewportSize, 1);
  close(
    pan.x + item.x + item.width / 2,
    viewportSize.width / 2,
    "anchor x",
  );
  close(pan.y + item.anchorY, viewportSize.height / 2, "anchor y");
});

test("a camera target anchors a card header at a captured point at any scale", () => {
  const item = cameraItem();
  const point = { x: 412.5, y: 287.25 };
  for (const scale of [1, 1.5, 2]) {
    const pan = cameraPanForItem(
      item,
      { width: 1400, height: 900 },
      scale,
      point,
    );
    const rect = viewportRectForItem(item, pan, scale);
    close(rect.anchorX, point.x, `anchor x at scale ${scale}`);
    close(rect.anchorY, point.y, `anchor y at scale ${scale}`);
    close(rect.width, item.width * scale, `width at scale ${scale}`);
    close(rect.height, item.height * scale, `height at scale ${scale}`);
  }
});

test("visibility is judged on the header band, with an optional margin", () => {
  const item = cameraItem({
    y: 100,
    anchorY: 100 + HEADER_HEIGHT / 2,
    height: 2000,
  });
  const viewportSize = { width: 1200, height: 800 };
  assert.equal(itemHeaderVisible(item, { x: 20, y: 20 }, 1, viewportSize), true);
  // A card whose header sits past the right edge is not visible.
  assert.equal(
    itemHeaderVisible(item, { x: 1100, y: 20 }, 1, viewportSize),
    false,
  );
  // The margin keeps a header flush with the edge out of "already visible".
  assert.equal(
    itemHeaderVisible(item, { x: 4 - item.x, y: 20 }, 1, viewportSize, 8),
    false,
  );
});

/* ------------------------------------------------ minimal pan + reconciliation */

test("minimal pan delta is zero when the box already fits the margins", () => {
  const viewportSize = { width: 1200, height: 800 };
  assert.deepEqual(
    minimalPanDelta({ x: 8, y: 8, width: 1184, height: 784 }, viewportSize),
    { x: 0, y: 0 },
  );
  assert.deepEqual(
    minimalPanDelta(
      { x: 20, y: 30, width: 200, height: 100 },
      viewportSize,
      8,
    ),
    { x: 0, y: 0 },
  );
});

test("minimal pan delta shifts only by the missing edge delta", () => {
  const viewportSize = { width: 1200, height: 800 };
  // Overflows the right and bottom edges by 58 and 288 at margin 8.
  assert.deepEqual(
    minimalPanDelta(
      { x: 950, y: 780, width: 300, height: 300 },
      viewportSize,
      8,
    ),
    { x: -58, y: -288 },
  );
  // Overflows the left and top edges; the right/bottom stay untouched.
  assert.deepEqual(
    minimalPanDelta(
      { x: -20, y: 4, width: 100, height: 50 },
      viewportSize,
      8,
    ),
    { x: 28, y: 4 },
  );
  // A custom margin is applied consistently.
  assert.deepEqual(
    minimalPanDelta(
      { x: 1100, y: 10, width: 100, height: 100 },
      viewportSize,
      20,
    ),
    { x: -20, y: 10 },
  );
});

test("minimal pan delta aligns the leading edge of an oversized box without oscillating", () => {
  const viewportSize = { width: 1200, height: 800 };
  const widerThanViewport = { x: -100, y: 100, width: 1500, height: 100 };
  const first = minimalPanDelta(widerThanViewport, viewportSize, 8);
  assert.deepEqual(first, { x: 108, y: 0 });
  // Once the leading edge is inside the margin band it settles.
  const settled = {
    ...widerThanViewport,
    x: widerThanViewport.x + first.x,
    y: widerThanViewport.y + first.y,
  };
  assert.deepEqual(minimalPanDelta(settled, viewportSize, 8), {
    x: 0,
    y: 0,
  });
  // A box taller than the viewport only moves when its leading edge is out.
  assert.deepEqual(
    minimalPanDelta(
      { x: 100, y: 1100, width: 200, height: 1600 },
      viewportSize,
      8,
    ),
    { x: 0, y: -308 },
  );
});

test("minimal pan delta converts world boxes through the camera scale", () => {
  const box = { x: 500, y: 300, width: 204, height: 100 };
  const pan = { x: -50, y: -20 };
  const scale = 2;
  const viewport = worldBoxToViewport(box, pan, scale);
  assert.deepEqual(viewport, { x: 950, y: 580, width: 408, height: 200 });
  const expected = minimalPanDelta(viewport, { width: 1200, height: 800 });
  assert.deepEqual(
    minimalPanDeltaForWorldRect(
      box,
      pan,
      scale,
      { width: 1200, height: 800 },
    ),
    expected,
  );
  assert.deepEqual(expected, { x: -166, y: 0 });
});

/* ------------------------------------------- RKS-150 spacing + camera contract */

test("RKS-150 layout tokens keep an 8-point rhythm and fit four columns at 1440", () => {
  assert.equal(COLUMN_WIDTH, 204);
  assert.equal(COLUMN_GAP, 64);
  assert.equal(COLUMN_PITCH, COLUMN_WIDTH + COLUMN_GAP);
  assert.equal(MIN_CARD_CLEARANCE, 16);
  assert.equal(SIBLING_GAP, 16);
  assert.equal(GROUP_PADDING, 8);
  assert.equal(ROW_INSET, 8);
  assert.equal(HEADER_HEIGHT, 28);
  assert.equal(ROW_HEIGHT, 28);
  assert.equal(SAFE_FRAME, 24);
  assert.equal(FIT_PADDING, 32);
  assert.equal(FIT_MIN_ZOOM, 0.5);
  assert.equal(FIT_MAX_ZOOM, 1.5);
  assert.equal(PAN_MIN_VISIBLE, 160);
  assert.equal(PAN_MIN_VISIBLE_RATIO, 0.2);
  assert.ok(COLUMN_GAP >= 56 && COLUMN_GAP <= 64);

  const fourColumns = 3 * COLUMN_PITCH + COLUMN_WIDTH;
  const fit = planFitCamera(
    { x: 0, y: 0, width: fourColumns, height: 600 },
    { width: 1440, height: 900 },
  );
  assert.ok(fit.scale >= 1, "four columns fit at >= 1× inside 1440 px");
  assert.ok(fourColumns * fit.scale + FIT_PADDING * 2 <= 1440.001);
});

test("RKS-150 every layout pair keeps at least 16 px clearance across shapes", () => {
  const trees = [];
  trees.push(fixtureTree());
  const collapsed = fixtureTree();
  for (const child of collapsed.children) child.folded = true;
  trees.push(collapsed);
  const withNotes = fixtureTree();
  withNotes.children[0].heavyGuard = true;
  withNotes.children[0].total = 900;
  trees.push(withNotes);
  for (const tree of trees) {
    const layout = computeLayout(tree);
    assert.deepEqual(layoutViolations(layout), []);
  }
  const editing = computeLayout(fixtureTree(), { kind: "new", dir: "/A" });
  assert.deepEqual(layoutViolations(editing), []);
});

test("RKS-150 layoutViolations flags overlaps and sub-16 px clearance", () => {
  const card = (path, y) => ({
    path,
    x: 0,
    y,
    width: COLUMN_WIDTH,
    height: 100,
  });
  assert.deepEqual(
    layoutViolations({ groups: [card("/a", 0), card("/b", 116)] }),
    [],
  );
  const close = layoutViolations({ groups: [card("/a", 0), card("/b", 115)] });
  assert.equal(close.length, 1);
  assert.equal(close[0].a, "/a");
  assert.equal(close[0].b, "/b");
  assert.equal(close[0].yGap, 15);
  assert.equal(close[0].overlap, false);

  const overlap = layoutViolations({ groups: [card("/a", 0), card("/b", 80)] });
  assert.equal(overlap.length, 1);
  assert.equal(overlap[0].yGap, -20);
  assert.equal(overlap[0].overlap, true);

  // A second column 64 px away is clear regardless of vertical alignment.
  const twoColumns = layoutViolations({
    groups: [
      card("/a", 0),
      { path: "/b", x: COLUMN_PITCH, y: 0, width: COLUMN_WIDTH, height: 100 },
    ],
  });
  assert.deepEqual(twoColumns, []);
});

test("RKS-150 RKS-144 packed new cards keep full 16 px vertical clearance", () => {
  const initial = computeLayout(pTree({ expanded: [] }));
  const packedTree = pTree({ expanded: ["/A", "/B", "/C"] });
  const packed = reconcileLayout(initial, computeLayout(packedTree), {
    anchorPath: "/root",
  });
  assert.deepEqual(layoutViolations(packed), []);
  const cards = groupsByPath(packed);
  const ordered = ["/A", "/B", "/C"].map((path) => cards.get(path));
  for (let index = 1; index < ordered.length; index += 1) {
    assert.equal(ordered[index].x, ordered[0].x, "siblings share the flank column");
    assert.ok(
      ordered[index].y >=
        ordered[index - 1].y +
          ordered[index - 1].height +
          MIN_CARD_CLEARANCE -
          0.001,
    );
  }
});

test("RKS-157 flank budget follows the viewport with documented clamps", () => {
  assert.equal(FLANK_BUDGET_MIN, 560);
  assert.equal(FLANK_BUDGET_MAX, 1040);
  assert.equal(FOCUS_CAMERA_DURATION, 350);
  assert.equal(flankHeightBudget({ height: 400 }, 1), 560);
  assert.equal(flankHeightBudget({ height: 800 }, 1), 800);
  assert.equal(flankHeightBudget({ height: 800 }, 0.5), 1040);
  assert.equal(flankHeightBudget({ height: 1200 }, 1), 1040);
  assert.equal(DEFAULT_VIEWPORT.width / DEFAULT_VIEWPORT.height, 1.6);
});

/* ------------------------------------------- RKS-157 Map v2 layout contract */

function focusCameraPlan(layout, focusPath, options = {}) {
  const focus = layout.groups.find((group) => group.path === focusPath);
  assert.ok(focus, `missing focus card ${focusPath}`);
  const box = {
    x: focus.x,
    y: focus.y,
    width: COLUMN_WIDTH,
    height: focus.height,
  };
  return options.fit
    ? planFocusFitCamera(box, boundsOf(layout), TEST_VIEWPORT)
    : planFocusCentreCamera(box, TEST_VIEWPORT, options.scale ?? 1);
}

function boundsOf(layout) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const group of layout.groups) {
    minX = Math.min(minX, group.x);
    minY = Math.min(minY, group.y);
    maxX = Math.max(maxX, group.x + group.width);
    maxY = Math.max(maxY, group.y + group.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function focusCentreInViewport(layout, focusPath, plan) {
  const focus = layout.groups.find((group) => group.path === focusPath);
  const centreX = focus.x + COLUMN_WIDTH / 2;
  const centreY = focus.y + focus.height / 2;
  return {
    x: plan.pan.x + centreX * plan.scale,
    y: plan.pan.y + centreY * plan.scale,
  };
}

test("RKS-157 focus camera keeps the focus card centre at the viewport visual centre", () => {
  const viewport = TEST_VIEWPORT;
  for (const [tree, focusPath] of [
    [documentsTree(), "/Documents"],
    [bigFolderTree(), "/Big"],
    [fixtureTree(), "/root"],
  ]) {
    const layout = computeLayout(tree, null, { viewport });
    const centred = focusCameraPlan(layout, focusPath);
    const point = focusCentreInViewport(layout, focusPath, centred);
    assert.ok(
      Math.abs(point.x - viewport.width / 2) <= 8,
      `${focusPath} centred x (${point.x})`,
    );
    assert.ok(
      Math.abs(point.y - viewport.height / 2) <= 8,
      `${focusPath} centred y (${point.y})`,
    );
    const fitted = focusCameraPlan(layout, focusPath, { fit: true });
    const fitPoint = focusCentreInViewport(layout, focusPath, fitted);
    assert.ok(
      Math.abs(fitPoint.x - viewport.width / 2) <= 8,
      `${focusPath} fit-centred x (${fitPoint.x})`,
    );
    assert.ok(
      Math.abs(fitPoint.y - viewport.height / 2) <= 8,
      `${focusPath} fit-centred y (${fitPoint.y})`,
    );
    assert.ok(fitted.scale >= FIT_MIN_ZOOM - 0.001);
    assert.ok(fitted.scale <= FIT_MAX_ZOOM + 0.001);
  }
});

test("RKS-157 Documents and 54-child layouts stay landscape and readable at 16:10", () => {
  const viewport = TEST_VIEWPORT;
  const viewportAspect = viewport.width / viewport.height;
  for (const [name, tree] of [
    ["Documents", documentsTree()],
    ["54-child", bigFolderTree()],
  ]) {
    const layout = computeLayout(tree, null, { viewport });
    const bounds = boundsOf(layout);
    const aspect = bounds.width / bounds.height;
    assert.ok(
      aspect >= 0.7 * viewportAspect && aspect <= 1.8 * viewportAspect,
      `${name} aspect ${aspect.toFixed(3)} should sit within 0.7–1.8× of ${viewportAspect}`,
    );
    const fit = planFitCamera(bounds, viewport);
    assert.ok(
      fit.scale >= 0.6,
      `${name} should fit 16:10 at >= 0.6× (got ${fit.scale.toFixed(3)})`,
    );
    assert.ok(
      bounds.height < 2000,
      `${name} must not need a 3,000 px-tall canvas (height ${bounds.height})`,
    );
  }
});

test("RKS-157 children stay within one viewport of their parent when space exists", () => {
  const viewport = TEST_VIEWPORT;
  for (const [name, tree] of [
    ["Documents", documentsTree()],
    ["54-child", bigFolderTree()],
  ]) {
    const layout = computeLayout(tree, null, { viewport });
    const groups = groupsByPath(layout);
    const failures = [];
    const visit = (node) => {
      const parent = groups.get(node.path);
      for (const childNode of node.children ?? []) {
        const child = groups.get(childNode.path);
        if (parent && child) {
          const dx = Math.abs(
            child.x + COLUMN_WIDTH / 2 - (parent.x + COLUMN_WIDTH / 2),
          );
          const dy = Math.abs(
            child.y + child.height / 2 - (parent.y + parent.height / 2),
          );
          if (dx > viewport.width || dy > viewport.height) {
            failures.push({
              name,
              parent: parent.path,
              child: child.path,
              dx,
              dy,
            });
          }
        }
        visit(childNode);
      }
    };
    visit(tree);
    assert.deepEqual(failures, []);
  }
});

test("RKS-157 wrapping preserves sibling order and only adds columns when a flank is full", () => {
  const viewport = TEST_VIEWPORT;
  const budget = flankHeightBudget(viewport, 1);
  const tree = bigFolderTree();
  const layout = computeLayout(tree, null, { viewport });
  const root = layout.groups.find((group) => group.path === "/Big");
  const groups = groupsByPath(layout);
  const siblings = root.children.map((child) => child.path);
  for (const side of ["left", "right"]) {
    const cards = siblings
      .map((path) => groups.get(path))
      .filter((card) => (side === "left" ? card.x < root.x : card.x > root.x));
    assert.ok(cards.length > 0, `${side} flank has cards`);
    const columnOrder = [...new Set(cards.map((card) => card.x))].sort(
      (left, right) =>
        side === "left" ? right - left : left - right,
    );
    assert.ok(
      columnOrder.length > 1,
      `${side} flank wraps into multiple columns for 54 children`,
    );
    const ordered = [];
    for (const x of columnOrder) {
      const column = cards
        .filter((card) => card.x === x)
        .sort((left, right) => left.y - right.y);
      ordered.push(...column.map((card) => card.path));
      const used =
        column.reduce((sum, card) => sum + card.height, 0) +
        (column.length - 1) * SIBLING_GAP;
      assert.ok(
        used <= budget + 0.001,
        `${side} column at x=${x} stays within the ${budget}px budget (${used})`,
      );
    }
    const expected = siblings.filter((path) => {
      const card = groups.get(path);
      return side === "left" ? card.x < root.x : card.x > root.x;
    });
    assert.deepEqual(
      ordered,
      expected,
      `${side} flank preserves sibling order across wrapped columns`,
    );
  }
  // A flank only wraps when the next sibling would exceed the budget.
  const rightCards = siblings
    .map((path) => groups.get(path))
    .filter((card) => card.x > root.x);
  const columns = [...new Set(rightCards.map((card) => card.x))].sort(
    (left, right) => left - right,
  );
  const firstColumn = rightCards
    .filter((card) => card.x === columns[0])
    .sort((left, right) => left.y - right.y);
  assert.ok(firstColumn.length > 0);
  const nextCard = rightCards
    .filter((card) => card.x === columns[1])
    .sort((left, right) => left.y - right.y)[0];
  const nextHeight =
    firstColumn.reduce((sum, card) => sum + card.height, 0) +
    firstColumn.length * SIBLING_GAP +
    nextCard.height;
  assert.ok(
    nextHeight > budget,
    "the wrapped card could not fit in the first column",
  );
});

test("RKS-157 layout is deterministic and keeps clearance across shapes", () => {
  const viewport = TEST_VIEWPORT;
  for (const tree of [
    fixtureTree(),
    documentsTree(),
    bigFolderTree(),
  ]) {
    const first = computeLayout(tree, null, { viewport });
    const second = computeLayout(tree, null, { viewport });
    assert.deepEqual(second, first, "pure layout output is deterministic");
    assert.deepEqual(layoutViolations(first), []);
  }
  const withNotes = documentsTree();
  withNotes.children[0].heavyGuard = true;
  withNotes.children[0].total = 900;
  assert.deepEqual(
    layoutViolations(computeLayout(withNotes, null, { viewport })),
    [],
  );
  const editing = computeLayout(documentsTree(), { kind: "new", dir: "/Documents/Adobe" }, { viewport });
  assert.deepEqual(layoutViolations(editing), []);
});

// RKS-157 layout performance budget (docs/decisions/0003 §7). 16 ms is the
// design target for 5,000 cards on a local Apple-silicon machine. Shared macOS
// CI runners are 2–3× slower and can be busy with other jobs, so CI=true uses
// a documented 3× tolerant ceiling that still catches real algorithmic
// regressions; local runs keep the strict 16 ms budget.
const LAYOUT_BUDGET_MS = 16;
const CI_LAYOUT_BUDGET_MS = 50;
const LAYOUT_WARMUP_RUNS = 3;
const LAYOUT_SAMPLE_RUNS = 9;

test("RKS-157 computeLayout meets the 5,000-card layout budget", () => {
  const rootChildren = [];
  const rootRows = [];
  for (let index = 0; index < 50; index += 1) {
    const childPath = `/perf/c${index}`;
    const leafCount = index < 49 ? 100 : 49;
    const leafGroups = [];
    const leafRows = [];
    for (let leaf = 0; leaf < leafCount; leaf += 1) {
      const leafPath = `${childPath}/l${leaf}`;
      leafGroups.push(
        group(leafPath, 2, [row(`${leafPath}/note.txt`, "file")]),
      );
      leafRows.push(row(leafPath, "folder", true));
    }
    rootChildren.push(group(childPath, 1, leafRows, leafGroups));
    rootRows.push(row(childPath, "folder", true));
  }
  const perfTree = group("/perf", 0, rootRows, rootChildren);
  for (let warmup = 0; warmup < LAYOUT_WARMUP_RUNS; warmup += 1) {
    computeLayout(perfTree, null, { viewport: TEST_VIEWPORT });
  }
  // Take the median of several steady-state runs so one scheduler hiccup on a
  // shared runner cannot fail the check, while a regression still moves the
  // median.
  const samples = [];
  let layout;
  for (let attempt = 0; attempt < LAYOUT_SAMPLE_RUNS; attempt += 1) {
    const start = performance.now();
    layout = computeLayout(perfTree, null, { viewport: TEST_VIEWPORT });
    samples.push(performance.now() - start);
  }
  samples.sort((left, right) => left - right);
  const median = samples[Math.floor(samples.length / 2)];
  const ci = Boolean(process.env.CI);
  const budget = ci ? CI_LAYOUT_BUDGET_MS : LAYOUT_BUDGET_MS;
  assert.equal(layout.groups.length, 5000);
  assert.ok(
    median < budget,
    `median layout of 5,000 cards took ${median.toFixed(2)} ms ` +
      `(budget ${budget} ms, ${ci ? "CI-tolerant" : "local"}); ` +
      `samples: ${samples.map((sample) => sample.toFixed(2)).join(", ")}`,
  );
});

test("RKS-150 safe frame returns no move when the target already fits", () => {
  const box = { x: 580, y: 240, width: COLUMN_WIDTH, height: 120 };
  const pan = { x: 100, y: 80 };
  const viewport = { width: 1200, height: 800 };
  const plan = planSafeFrameCamera(box, pan, 1, viewport);
  assert.equal(plan.moved, false);
  assert.deepEqual(plan.pan, pan);
  assert.equal(plan.scale, 1);
  assert.deepEqual(plan.delta, { x: 0, y: 0 });

  // Exactly inside the 24 px safe frame is also a no-op.
  const edge = planSafeFrameCamera(
    { x: SAFE_FRAME, y: SAFE_FRAME, width: 200, height: 100 },
    { x: 0, y: 0 },
    1,
    viewport,
  );
  assert.equal(edge.moved, false);
});

test("RKS-150 safe frame pans only the exact missing edge delta", () => {
  const viewport = { width: 1200, height: 800 };
  // Viewport rect starts at (1100, 20): overflows right by 128, top by 4.
  const box = { x: 1100, y: 20, width: 204, height: 100 };
  const plan = planSafeFrameCamera(box, { x: 0, y: 0 }, 1, viewport);
  assert.equal(plan.moved, true);
  assert.equal(plan.scale, 1);
  assert.equal(plan.delta.x, -128);
  assert.equal(plan.delta.y, 4);
  assert.deepEqual(plan.pan, { x: -128, y: 4 });
  // After the move every edge sits inside the 24 px frame.
  assert.ok(-128 + 1100 >= SAFE_FRAME);
  assert.ok(-128 + 1100 + 204 <= viewport.width - SAFE_FRAME);
  assert.ok(4 + 20 >= SAFE_FRAME);
});

test("RKS-150 oversized target zooms out to fit and centres only overflow axes", () => {
  const viewport = { width: 1200, height: 800 };
  const tall = { x: 0, y: 0, width: COLUMN_WIDTH, height: 1000 };
  const plan = planSafeFrameCamera(tall, { x: 0, y: 0 }, 2, viewport);
  assert.equal(plan.moved, true);
  assert.ok(plan.scale < 2 && plan.scale >= 0.5);
  close(plan.scale, (viewport.height - SAFE_FRAME * 2) / 1000, "fit-out scale");
  const scaled = worldBoxToViewport(tall, plan.pan, plan.scale);
  assert.ok(scaled.x >= SAFE_FRAME - 0.001);
  assert.ok(scaled.y >= SAFE_FRAME - 0.001);
  assert.ok(scaled.x + scaled.width <= viewport.width - SAFE_FRAME + 0.001);
  assert.ok(scaled.y + scaled.height <= viewport.height - SAFE_FRAME + 0.001);

  // Even at the 0.5× floor a huge target still overflows; that axis centres.
  const huge = { x: 0, y: 0, width: 204, height: 5000 };
  const floored = planSafeFrameCamera(huge, { x: 0, y: 0 }, 1, viewport);
  assert.equal(floored.scale, 0.5);
  const centred = worldBoxToViewport(huge, floored.pan, floored.scale);
  close(centred.y + centred.height / 2, viewport.height / 2, "centred y");
});

test("RKS-150 oversized reveal never zooms in below the 0.5× floor", () => {
  const viewport = { width: 1200, height: 800 };
  const huge = { x: 0, y: 0, width: COLUMN_WIDTH, height: 5000 };
  const plan = planSafeFrameCamera(huge, { x: 0, y: 0 }, 0.25, viewport);
  assert.equal(plan.moved, true);
  assert.equal(plan.scale, 0.25, "keeps the user's 0.25× zoom");
  const scaled = worldBoxToViewport(huge, plan.pan, plan.scale);
  close(scaled.y + scaled.height / 2, viewport.height / 2, "centred y");
  assert.ok(scaled.x >= SAFE_FRAME - 0.001);
  assert.ok(scaled.x + scaled.width <= viewport.width - SAFE_FRAME + 0.001);
});

test("RKS-150 oversized zoom-out aligns a fitted axis inside the safe frame", () => {
  const viewport = { width: 1200, height: 603 };
  const box = { x: 100, y: 100, width: 204, height: 1082 };
  const pan = { x: 100, y: 400 };
  const plan = planSafeFrameCamera(box, pan, 2, viewport);
  assert.equal(plan.moved, true);
  close(
    plan.scale,
    (viewport.height - SAFE_FRAME * 2) / box.height,
    "fit-out scale",
  );
  const scaled = worldBoxToViewport(box, plan.pan, plan.scale);
  assert.ok(scaled.x >= SAFE_FRAME - 0.001);
  assert.ok(scaled.x + scaled.width <= viewport.width - SAFE_FRAME + 0.001);
  assert.ok(scaled.y >= SAFE_FRAME - 0.001);
  assert.ok(scaled.y + scaled.height <= viewport.height - SAFE_FRAME + 0.001);
  assert.equal(plan.pan.x, pan.x, "already-inside x axis does not move");
  close(scaled.y, SAFE_FRAME, "top edge aligns to the safe frame");
});

test("RKS-150 exact-fit target outside the safe frame still pans inside it", () => {
  const viewport = { width: 1200, height: 603 };
  const box = { x: 100, y: 100, width: 204, height: 1082 };
  const scale = (viewport.height - SAFE_FRAME * 2) / box.height;
  const pan = { x: 100, y: 400 };
  const plan = planSafeFrameCamera(box, pan, scale, viewport);
  assert.equal(plan.moved, true);
  assert.equal(plan.scale, scale, "fitsSafe path keeps the current scale");
  const scaled = worldBoxToViewport(box, plan.pan, plan.scale);
  assert.ok(scaled.x >= SAFE_FRAME - 0.001);
  assert.ok(scaled.x + scaled.width <= viewport.width - SAFE_FRAME + 0.001);
  assert.ok(scaled.y >= SAFE_FRAME - 0.001);
  assert.ok(scaled.y + scaled.height <= viewport.height - SAFE_FRAME + 0.001);
  assert.equal(plan.pan.x, pan.x, "already-inside x axis does not move");
  close(scaled.y, SAFE_FRAME, "top edge aligns to the safe frame");
});

test("RKS-150 clampPan keeps the graph visible at any content size", () => {
  const viewport = { width: 1200, height: 800 };
  const bounds = { x: 0, y: 0, width: 2000, height: 1200 };
  // Required visible on x: max(160, 20% of 2000) = 400; y: 240.
  const farLeft = clampPan({ x: -5000, y: -5000 }, 1, bounds, viewport);
  assert.equal(farLeft.x, 400 - 2000);
  assert.equal(farLeft.y, 240 - 1200);
  const farRight = clampPan({ x: 5000, y: 5000 }, 1, bounds, viewport);
  assert.equal(farRight.x, 1200 - 400);
  assert.equal(farRight.y, 800 - 240);

  // Small content stays fully inside the viewport (required = content size).
  const small = clampPan(
    { x: -500, y: 5000 },
    1,
    { x: 0, y: 0, width: 100, height: 80 },
    viewport,
  );
  assert.deepEqual(small, { x: 0, y: 720 });

  // A mid-range pan is untouched.
  const middle = { x: 10, y: 20 };
  assert.deepEqual(clampPan(middle, 1, bounds, viewport), middle);

  // Scaled content uses screen-space extents: 1000 px becomes 500 px, whose
  // floor is max(160, 20% of 500) = 160 px, so -340 keeps exactly 160 px on screen.
  const scaled = clampPan(
    { x: -9999, y: 0 },
    0.5,
    { x: 0, y: 0, width: 1000, height: 1000 },
    viewport,
  );
  assert.equal(scaled.x, 160 - 500);
});

test("RKS-150 fit pads 32 px, centres content, and clamps 0.5×–1.5×", () => {
  const viewport = { width: 1440, height: 900 };
  const normal = planFitCamera(
    { x: 0, y: 0, width: 1000, height: 500 },
    viewport,
  );
  close(normal.scale, 1.376, "fit scale");
  close(normal.pan.x, 32, "left padding");
  close(
    normal.pan.y,
    (viewport.height - 500 * normal.scale) / 2,
    "centred vertically",
  );
  const box = worldBoxToViewport(
    { x: 0, y: 0, width: 1000, height: 500 },
    normal.pan,
    normal.scale,
  );
  assert.ok(box.x >= FIT_PADDING - 0.001);
  assert.ok(box.y >= FIT_PADDING - 0.001);

  const huge = planFitCamera(
    { x: 0, y: 0, width: 6000, height: 4000 },
    { width: 1200, height: 800 },
  );
  assert.equal(huge.scale, 0.5);
  close(
    huge.pan.x + 3000 * huge.scale,
    600,
    "huge content centred horizontally",
  );
  close(huge.pan.y + 2000 * huge.scale, 400, "huge content centred vertically");

  const tiny = planFitCamera({ x: 0, y: 0, width: 100, height: 50 }, viewport);
  assert.equal(tiny.scale, 1.5);
  close(tiny.pan.x + 75, 720, "tiny content centred horizontally");
  close(tiny.pan.y + 37.5, 450, "tiny content centred vertically");
});

function assertLayoutConsistent(layout) {
  const groups = new Map(layout.groups.map((entry) => [entry.path, entry]));
  assert.deepEqual(
    layoutViolations(layout),
    [],
    "every card pair keeps at least 16 px clearance",
  );
  const columns = new Map();
  for (const group of layout.groups) {
    const column = columns.get(group.x) ?? [];
    column.push(group);
    columns.set(group.x, column);
  }
  for (const column of columns.values()) {
    column.sort((left, right) => left.y - right.y);
    for (let index = 1; index < column.length; index += 1) {
      const previous = column[index - 1];
      const current = column[index];
      assert.ok(
        current.y >=
          previous.y + previous.height + MIN_CARD_CLEARANCE - 0.001,
        `${previous.path} and ${current.path} are closer than 16 px in a column`,
      );
    }
  }
  for (const entry of layout.rows) {
    const parent = groups.get(entry.dir);
    assert.ok(parent, `missing group for row ${entry.node.path}`);
    assert.ok(
      entry.y >= parent.y + HEADER_HEIGHT + GROUP_PADDING - 0.001,
      `${entry.node.path} starts above its reconciled card body`,
    );
    assert.ok(
      entry.y + entry.height <= parent.y + parent.height - GROUP_PADDING + 0.001,
      `${entry.node.path} runs past its reconciled card body`,
    );
  }
  for (const edge of layout.edges) {
    const parent = groups.get(edge.from);
    const child = groups.get(edge.childPath);
    assert.ok(parent && child, `missing edge endpoints for ${edge.childPath}`);
    const left = child.x < parent.x;
    assert.equal(edge.side, left ? "left" : "right");
    close(edge.y2, child.y + HEADER_HEIGHT / 2, `${edge.childPath} edge y2`);
    close(
      edge.x2,
      left ? child.x + COLUMN_WIDTH : child.x,
      `${edge.childPath} edge x2`,
    );
    assert.ok(
      edge.y1 >= parent.y && edge.y1 <= parent.y + parent.height,
      `${edge.childPath} edge y1 outside parent`,
    );
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const group of layout.groups) {
    minX = Math.min(minX, group.x);
    minY = Math.min(minY, group.y);
    maxX = Math.max(maxX, group.x + group.width);
    maxY = Math.max(maxY, group.y + group.height);
  }
  close(layout.height, maxY - minY, "layout height bounds");
  close(layout.width, maxX - minX, "layout width bounds");
  close(layout.minX ?? 0, minX, "layout minX bounds");
  close(layout.minY ?? 0, minY, "layout minY bounds");
}

function singleRowCard(path, depth = 1) {
  return group(path, depth, [row(`${path}/item.txt`, "file")]);
}

/**
 * Focus fixture with one directional branch: /root → /P → A, B, C all on the
 * same rightward flank column so reconcile growth, compaction, and packing are
 * exercised in one column.
 */
function pTree({
  aRows = 1,
  expanded = ["/A", "/B", "/C"],
} = {}) {
  const cards = [];
  if (expanded.includes("/A")) {
    cards.push(
      group(
        "/A",
        2,
        Array.from({ length: aRows }, (_, index) =>
          row(`/A/file-${index}.txt`, "file"),
        ),
      ),
    );
  }
  if (expanded.includes("/B")) cards.push(singleRowCard("/B", 2));
  if (expanded.includes("/C")) cards.push(singleRowCard("/C", 2));
  const pRows = ["/A", "/B", "/C"].map((path) =>
    row(path, "folder", expanded.includes(path)),
  );
  return group(
    "/root",
    0,
    [row("/P", "folder", true)],
    [group("/P", 1, pRows, cards)],
  );
}

test("reconcileLayout anchors the card and pushes overlapping cards down only", () => {
  const previous = computeLayout(pTree({ aRows: 1, expanded: ["/A", "/B"] }));
  const previousGroups = groupsByPath(previous);
  const nextTree = pTree({ aRows: 9, expanded: ["/A", "/B"] });
  const next = computeLayout(nextTree);
  const reconciled = reconcileLayout(previous, next, {
    anchorPath: "/root",
  });
  const groups = groupsByPath(reconciled);
  assert.equal(groups.get("/root").y, previousGroups.get("/root").y);
  assert.equal(groups.get("/root").x, previousGroups.get("/root").x);
  assert.equal(groups.get("/A").y, previousGroups.get("/A").y);
  assert.equal(groups.get("/A").x, previousGroups.get("/A").x);
  assert.equal(groups.get("/root").height, groupsByPath(next).get("/root").height);
  const aBottom = groups.get("/A").y + groups.get("/A").height;
  assert.ok(
    groups.get("/B").y >= aBottom + MIN_CARD_CLEARANCE - 0.001,
    "/B must be pushed down to clear the grown /A by 16 px",
  );
  assert.notEqual(
    groups.get("/B").y,
    previousGroups.get("/B").y,
    "the test fixture must force /B to move",
  );
  assertLayoutConsistent(reconciled);
});

test("reconcileLayout never pulls cards up when content shrinks without removals", () => {
  const previous = computeLayout(pTree({ aRows: 9, expanded: ["/A", "/B"] }));
  const previousGroups = groupsByPath(previous);
  const nextTree = pTree({ aRows: 1, expanded: ["/A", "/B"] });
  const reconciled = reconcileLayout(previous, computeLayout(nextTree), {
    anchorPath: "/root",
  });
  const groups = groupsByPath(reconciled);
  assert.equal(groups.get("/root").y, previousGroups.get("/root").y);
  assert.equal(groups.get("/A").y, previousGroups.get("/A").y);
  assert.equal(groups.get("/B").y, previousGroups.get("/B").y);
  assertLayoutConsistent(reconciled);
});

test("reconcileLayout pins the anchor midpoint when a new child card appears", () => {
  const collapsedTree = pTree({ expanded: [] });
  const previous = computeLayout(collapsedTree);
  const previousGroups = groupsByPath(previous);
  const rootPrevious = previousGroups.get("/root");
  rootPrevious.x = 144;
  rootPrevious.y = 64;
  const nextTree = pTree({ expanded: ["/A", "/B"] });
  const next = computeLayout(nextTree);
  const reconciled = reconcileLayout(previous, next, {
    anchorPath: "/root",
  });
  const groups = groupsByPath(reconciled);
  assert.equal(groups.get("/root").y, 64);
  assert.equal(groups.get("/root").x, 144);
  assert.ok(groups.get("/A") && groups.get("/B"));
  assertLayoutConsistent(reconciled);
});

test("reconcileLayout preserves previous card positions across unrelated renders", () => {
  const previous = computeLayout(fixtureTree());
  const next = computeLayout(fixtureTree());
  const reconciled = reconcileLayout(previous, next, {});
  for (const oldGroup of previous.groups) {
    const newGroup = reconciled.groups.find(
      (entry) => entry.path === oldGroup.path,
    );
    assert.equal(newGroup.y, oldGroup.y, `${oldGroup.path} y preserved`);
    assert.equal(newGroup.x, oldGroup.x, `${oldGroup.path} x preserved`);
    assert.equal(newGroup.height, oldGroup.height, `${oldGroup.path} height`);
  }
  assertLayoutConsistent(reconciled);
});

test("computeLayout and reconcileLayout preserve group sizeInfo for card meta", () => {
  const tree = fixtureTree();
  const info = {
    path: "/A",
    bytes: 4096,
    files: 4,
    folders: 1,
    errors: 0,
    partial: false,
    capped: false,
    skippedHeavy: false,
  };
  findTreeGroup(tree, "/A").sizeInfo = info;
  const computed = computeLayout(tree);
  assert.deepEqual(groupsByPath(computed).get("/A").sizeInfo, info);
  const reconciled = reconcileLayout(computed, computed, {
    anchorPath: "/root",
  });
  assert.deepEqual(groupsByPath(reconciled).get("/A").sizeInfo, info);
});

test("reconcileLayout packs a new card in free space and compacts after a collapse", () => {
  const initial = computeLayout(pTree({ expanded: [] }));
  const midTree = pTree({ expanded: ["/A", "/B", "/C"] });
  const midComputed = computeLayout(midTree);
  const mid = reconcileLayout(initial, midComputed, { anchorPath: "/root" });
  const midGroups = groupsByPath(mid);
  assert.deepEqual(layoutViolations(mid), []);
  const aY = midGroups.get("/A").y;
  const bY = midGroups.get("/B").y;
  assert.ok(
    midGroups.get("/B").y >=
      midGroups.get("/A").y + midGroups.get("/A").height + MIN_CARD_CLEARANCE - 0.001,
    "B packs below A's occupied interval with full clearance",
  );
  assert.ok(
    midGroups.get("/C").y >=
      midGroups.get("/B").y + midGroups.get("/B").height + MIN_CARD_CLEARANCE - 0.001,
    "C packs below B's occupied interval with full clearance",
  );
  assertLayoutConsistent(mid);

  const afterTree = pTree({ expanded: ["/A", "/C"] });
  const afterComputed = computeLayout(afterTree);
  const compacted = reconcileLayout(mid, afterComputed, {
    anchorPath: "/root",
  });
  const compactedGroups = groupsByPath(compacted);
  assert.equal(compactedGroups.get("/root").y, midGroups.get("/root").y);
  assert.equal(compactedGroups.get("/A").y, aY, "A remains unmoved");
  assert.ok(
    compactedGroups.get("/C").y < midGroups.get("/C").y,
    "C compacts upward into the freed B interval",
  );
  assert.ok(
    compactedGroups.get("/C").y >=
      aY + compactedGroups.get("/A").height + MIN_CARD_CLEARANCE - 0.001,
    "C stops 16 px below the occupied card above",
  );
  assertLayoutConsistent(compacted);

  const anchored = reconcileLayout(mid, afterComputed, { anchorPath: "/C" });
  assert.equal(
    groupsByPath(anchored).get("/C").y,
    midGroups.get("/C").y,
    "an anchor card never moves during compaction",
  );
  assertLayoutConsistent(anchored);
});

test("reconcileLayout packs multiple new cards and descendants deterministically", () => {
  const initial = reconcileLayout(
    null,
    computeLayout(group("/root", 0, [row("/A", "folder", false)], [])),
    {},
  );
  const a1 = group("/A/A1", 2, [row("/A/A1/deep.txt", "file")]);
  const a = group(
    "/A",
    1,
    [row("/A/A1", "folder", true), row("/A/notes.txt", "file")],
    [a1],
  );
  const b = group("/B", 1, [row("/B/notes.txt", "file")]);
  const nextTree = group(
    "/root",
    0,
    [row("/A", "folder", true), row("/B", "folder", true)],
    [a, b],
  );
  const next = computeLayout(nextTree);
  const reconciled = reconcileLayout(initial, next, {
    anchorPath: "/root",
  });
  const groups = groupsByPath(reconciled);
  const previousRoot = groupsByPath(initial).get("/root");
  assert.equal(
    groups.get("/root").y + groups.get("/root").height / 2,
    previousRoot.y + previousRoot.height / 2,
    "root midpoint stays anchored",
  );
  assert.ok(groups.get("/A") && groups.get("/B") && groups.get("/A/A1"));
  assert.deepEqual(layoutViolations(reconciled), []);
  assertLayoutConsistent(reconciled);

  const shuffled = reconcileLayout(
    initial,
    { ...next, groups: [...next.groups].reverse() },
    { anchorPath: "/root" },
  );
  const shuffledGroups = groupsByPath(shuffled);
  for (const groupEntry of reconciled.groups) {
    assert.equal(
      shuffledGroups.get(groupEntry.path).y,
      groupEntry.y,
      `${groupEntry.path} placement is deterministic`,
    );
    assert.equal(
      shuffledGroups.get(groupEntry.path).x,
      groupEntry.x,
      `${groupEntry.path} x placement is deterministic`,
    );
  }
});

/* ------------------------------------------------------- store preview rules */

function resetStore() {
  store.setSettings({ showFiles: true, showHidden: false });
  store.setRoot({
    rootId: "test-root",
    path: "/test",
    name: "test",
    lastOpenedAt: 0,
  });
}

function listing(nodes) {
  return { nodes, total: nodes.length, truncated: false };
}

function findGroup(tree, path) {
  if (!tree) return null;
  if (tree.path === path) return tree;
  for (const child of tree.children) {
    const found = findGroup(child, path);
    if (found) return found;
  }
  return null;
}

function fileList(dir, count, extension = ".dat") {
  return Array.from({ length: count }, (_, index) =>
    node(`${dir}/item-${String(index).padStart(2, "0")}${extension}`, "file"),
  );
}

test("buildTree caps a 54-child card at five rows with +49 more", () => {
  resetStore();
  store.setListing("/test", listing(fileList("/test", 54)));
  const tree = store.buildTree();

  assert.equal(tree.rows.length, 5);
  assert.equal(tree.rowCount, 54);
  assert.equal(tree.moreCount, 49);
  assert.equal(tree.total, 54);
  assert.equal(
    computeLayout(tree).groups[0].height,
    HEADER_HEIGHT + GROUP_PADDING * 2 + (5 + 1) * ROW_HEIGHT,
  );
  // One keyboard stop for the root header plus the five rendered rows.
  assert.equal(store.visibleOrder().length, 6);
});

test("a card with five or fewer children shows no summary row", () => {
  resetStore();
  store.setListing("/test", listing(fileList("/test", 4)));
  const tree = store.buildTree();

  assert.equal(tree.rows.length, 4);
  assert.equal(tree.rowCount, 4);
  assert.equal(tree.moreCount, 0);
  assert.equal(
    computeLayout(tree).groups[0].height,
    HEADER_HEIGHT + GROUP_PADDING * 2 + 4 * ROW_HEIGHT,
  );
});

test("selecting a card expands it and leaving restores the preview", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/Many", "folder"),
      node("/test/other.txt", "file"),
    ]),
  );
  store.setListing("/test/Many", listing(fileList("/test/Many", 54)));
  store.setExpanded("/test/Many", true);

  let tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/Many").rows.length, 5);
  assert.equal(findGroup(tree, "/test/Many").moreCount, 49);

  store.selectOnly("/test/Many");
  tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/Many").rows.length, 54);
  assert.equal(findGroup(tree, "/test/Many").moreCount, 0);

  store.selectOnly("/test/other.txt");
  tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/Many").rows.length, 5);
  assert.equal(findGroup(tree, "/test/Many").moreCount, 49);
});

test("an expanded child keeps its anchor row without expanding its parent", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/Many", "folder"),
      node("/test/other.txt", "file"),
    ]),
  );
  // The expanded child sits past the five-row preview on purpose.
  const manyRows = [
    ...fileList("/test/Many", 10),
    node("/test/Many/zsub", "folder"),
    ...Array.from({ length: 43 }, (_, index) =>
      node(`/test/Many/tail-${String(index).padStart(2, "0")}.dat`, "file"),
    ),
  ];
  store.setListing("/test/Many", listing(manyRows));
  store.setListing("/test/Many/zsub", listing(fileList("/test/Many/zsub", 2)));
  store.setExpanded("/test/Many", true);
  store.setExpanded("/test/Many/zsub", true);
  store.selectOnly("/test/other.txt");

  let tree = store.buildTree();
  let many = findGroup(tree, "/test/Many");
  assert.equal(many.rowCount, 54);
  assert.equal(many.moreCount, 48);
  assert.equal(
    many.rows.length,
    6,
    "five preview rows plus the open child's anchor row",
  );
  assert.equal(many.rows[5].node.path, "/test/Many/zsub");
  assert.equal(many.children.length, 1);

  // The open child's edge anchors to a real row and its card still renders.
  const layout = computeLayout(tree);
  const edge = layout.edges.find(
    (entry) => entry.from === "/test/Many" && entry.childPath === "/test/Many/zsub",
  );
  assert.ok(edge, "missing edge to the open descendant card");
  const card = layout.groups.find((entry) => entry.path === "/test/Many");
  assert.ok(edge.y1 >= card.y && edge.y1 <= card.y + card.height);

  // Selecting the card itself still shows every row.
  store.selectOnly("/test/Many");
  tree = store.buildTree();
  many = findGroup(tree, "/test/Many");
  assert.equal(many.rows.length, 54);
  assert.equal(many.moreCount, 0);

  // Closing the child restores the plain five-row preview.
  store.selectOnly("/test/other.txt");
  store.setExpanded("/test/Many/zsub", false);
  tree = store.buildTree();
  many = findGroup(tree, "/test/Many");
  assert.equal(many.rows.length, 5);
  assert.equal(many.moreCount, 49);
});

test("a heavy folder stays at its preview even when selected", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/node_modules", "folder", null, { heavy: true }),
      node("/test/other.txt", "file"),
    ]),
  );
  store.setListing("/test/node_modules", listing(fileList("/test/node_modules", 40)));
  store.setExpanded("/test/node_modules", true);
  store.selectOnly("/test/node_modules");

  const tree = store.buildTree();
  const group = findGroup(tree, "/test/node_modules");
  assert.equal(group.heavyGuard, true);
  assert.equal(group.total, 40);
  assert.equal(group.rows.length, 5);
  assert.equal(group.moreCount, 35);

  const note = noteFor(group);
  assert.equal(note.kind, "heavy");
  assert.equal(note.loadAll, true);
  assert.equal(note.total, 40);
  assert.match(note.text, /thousands/);

  // The warning takes two slots; a guarded card never reserves the +N pill.
  assert.equal(showsMore(group), false);
  const card = computeLayout(tree).groups.find(
    (entry) => entry.path === "/test/node_modules",
  );
  assert.equal(
    card.height,
    HEADER_HEIGHT + GROUP_PADDING * 2 + (5 + 2) * ROW_HEIGHT,
  );
});

test("a heavy folder with no listing reports the parent's total", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/node_modules", "folder", null, {
        heavy: true,
        childCount: 1204,
      }),
    ]),
  );
  store.setExpanded("/test/node_modules", true);
  store.selectOnly("/test/node_modules");

  const tree = store.buildTree();
  const group = findGroup(tree, "/test/node_modules");
  assert.equal(group.heavyGuard, true);
  assert.equal(group.listing, null);
  assert.equal(group.rows.length, 0);
  assert.equal(group.moreCount, 0);
  const note = noteFor(group);
  assert.equal(note.total, 1204);
  const card = computeLayout(tree).groups.find(
    (entry) => entry.path === "/test/node_modules",
  );
  assert.equal(card.height, HEADER_HEIGHT + GROUP_PADDING * 2 + 2 * ROW_HEIGHT);
});

test("Load all turns a guarded heavy folder into a normal card", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/node_modules", "folder", null, { heavy: true }),
      node("/test/other.txt", "file"),
    ]),
  );
  store.setListing("/test/node_modules", listing(fileList("/test/node_modules", 40)));
  store.setExpanded("/test/node_modules", true);
  store.selectOnly("/test/node_modules");

  let tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/node_modules").rows.length, 5);
  assert.equal(findGroup(tree, "/test/node_modules").heavyGuard, true);

  // Load all: the folder becomes deep-loaded and the card renders every row
  // because the selection still owns it.
  store.markDeepLoaded("/test/node_modules");
  tree = store.buildTree();
  const group = findGroup(tree, "/test/node_modules");
  assert.equal(group.heavyGuard, false);
  assert.equal(group.rows.length, 40);
  assert.equal(group.moreCount, 0);
  assert.equal(noteFor(group), null);

  // Leaving the card then follows the ordinary preview rule.
  store.selectOnly("/test/other.txt");
  tree = store.buildTree();
  const preview = findGroup(tree, "/test/node_modules");
  assert.equal(preview.heavyGuard, false);
  assert.equal(preview.rows.length, 5);
  assert.equal(preview.moreCount, 35);
  assert.equal(showsMore(preview), true);
});

test("a guarded heavy folder keeps a direct search match visible", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/node_modules", "folder", null, { heavy: true }),
      node("/test/other.txt", "file"),
    ]),
  );
  store.setListing("/test/node_modules", listing(fileList("/test/node_modules", 40)));
  store.setExpanded("/test/node_modules", true);
  store.selectOnly("/test/other.txt");
  store.setSearch("target");
  store.setSearchResults({
    matches: [
      {
        path: "/test/node_modules/item-30.dat",
        parentId: "/test/node_modules",
        name: "item-30.dat",
        kind: "file",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
      },
    ],
    truncated: false,
    skipped: 0,
  });

  const tree = store.buildTree();
  const group = findGroup(tree, "/test/node_modules");
  assert.equal(group.heavyGuard, true);
  assert.equal(group.rows.length, 6);
  assert.ok(
    group.rows.some((row) => row.node.path === "/test/node_modules/item-30.dat"),
    "the matched row must not hide behind the guard",
  );
  assert.equal(showsMore(group), false);
});

test("an expanded folder inside a collapsed branch does not keep the root full", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/A", "folder"),
      ...Array.from({ length: 7 }, (_, index) =>
        node(`/test/file-${index}.dat`, "file"),
      ),
    ]),
  );
  store.setListing("/test/A", listing([node("/test/A/B", "folder")]));
  store.setListing("/test/A/B", listing(fileList("/test/A/B", 3)));
  // B is "expanded" from a previous visit, but A is collapsed so B has no card.
  store.setExpanded("/test/A/B", true);

  const tree = store.buildTree();
  assert.equal(tree.children.length, 0);
  assert.equal(tree.rows.length, 5);
  assert.equal(tree.moreCount, 3);
});

test("a search match keeps every ancestor card on its path full", () => {
  resetStore();
  store.setListing("/test", listing([node("/test/A", "folder")]));
  store.setListing("/test/A", listing([node("/test/A/B", "folder")]));
  store.setListing(
    "/test/A/B",
    listing([
      ...fileList("/test/A/B", 6, ".txt"),
      node("/test/A/B/target.txt", "file"),
    ]),
  );
  store.setExpanded("/test/A", true);
  store.setExpanded("/test/A/B", true);

  let tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/A/B").rows.length, 5);
  assert.equal(findGroup(tree, "/test/A/B").moreCount, 2);

  store.setSearch("target.txt");
  store.setSearchResults({
    matches: [
      {
        path: "/test/A/B/target.txt",
        parentId: "/test/A/B",
        name: "target.txt",
        kind: "file",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
      },
    ],
    truncated: false,
    skipped: 0,
  });
  tree = store.buildTree();
  const groupB = findGroup(tree, "/test/A/B");
  assert.equal(groupB.rows.length, 7);
  assert.equal(groupB.moreCount, 0);
  assert.ok(
    groupB.rows.some((entry) => entry.node.path === "/test/A/B/target.txt"),
  );
});

test("+N counts the filtered rows the card would show, not the raw total", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      ...Array.from({ length: 8 }, (_, index) =>
        node(`/test/folder-${index}`, "folder"),
      ),
      ...fileList("/test", 50),
    ]),
  );

  store.setSettings({ showFiles: false });
  let tree = store.buildTree();
  assert.equal(tree.rows.length, 5);
  assert.equal(tree.moreCount, 3);
  assert.equal(tree.rowCount, 8);

  store.setSettings({ showFiles: true });
  tree = store.buildTree();
  assert.equal(tree.rows.length, 5);
  assert.equal(tree.moreCount, 53);
  assert.equal(tree.rowCount, 58);
});

/* ------------------------------------ collapse selection remapping (RKS-75) */

function deepSelectionFixture() {
  resetStore();
  store.setListing(
    "/test",
    listing([node("/test/Work", "folder"), node("/test/other.txt", "file")]),
  );
  store.setListing("/test/Work", listing([node("/test/Work/Deep", "folder")]));
  store.setListing(
    "/test/Work/Deep",
    listing([node("/test/Work/Deep/target.txt", "file")]),
  );
  store.setExpanded("/test/Work", true);
  store.setExpanded("/test/Work/Deep", true);
}

test("collapsing a folder moves a deep selection to the folder", () => {
  deepSelectionFixture();
  store.selectOnly("/test/Work/Deep/target.txt");
  store.setDetails({ name: "target.txt" });

  assert.equal(store.remapSelectionAfterCollapse("/test/Work"), true);
  assert.deepEqual([...store.state.selection], ["/test/Work"]);
  assert.equal(store.state.selected, "/test/Work");
  assert.equal(store.state.selectionAnchor, "/test/Work");
  // The inspector drops the hidden node and waits for the folder's details.
  assert.equal(store.state.details, null);
  assert.equal(store.state.detailsLoading, true);
});

test("collapsing preserves selections outside the subtree", () => {
  deepSelectionFixture();
  store.setSelection(
    ["/test/Work/Deep/target.txt", "/test/other.txt"],
    "/test/Work/Deep/target.txt",
  );

  assert.equal(store.remapSelectionAfterCollapse("/test/Work"), true);
  assert.deepEqual(
    [...store.state.selection].sort(),
    ["/test/Work", "/test/other.txt"].sort(),
  );
  assert.equal(store.state.selected, "/test/Work");
});

test("an outside primary stays primary and keeps its inspector details", () => {
  deepSelectionFixture();
  store.setSelection(
    ["/test/Work/Deep/target.txt", "/test/other.txt"],
    "/test/other.txt",
  );
  store.setDetails({ name: "other.txt" });

  assert.equal(store.remapSelectionAfterCollapse("/test/Work"), true);
  assert.equal(store.state.selected, "/test/other.txt");
  assert.deepEqual(
    [...store.state.selection].sort(),
    ["/test/Work", "/test/other.txt"].sort(),
  );
  assert.deepEqual(store.state.details, { name: "other.txt" });
});

test("collapsing a folder that already owns the selection is a no-op", () => {
  deepSelectionFixture();
  store.selectOnly("/test/Work");

  assert.equal(store.remapSelectionAfterCollapse("/test/Work"), false);
  assert.deepEqual([...store.state.selection], ["/test/Work"]);
  assert.equal(store.state.selected, "/test/Work");
  assert.equal(store.state.selectionAnchor, "/test/Work");
});

test("collapsing moves a shift anchor that was inside the subtree", () => {
  deepSelectionFixture();
  store.selectOnly("/test/Work/Deep/target.txt");
  store.state.selectionAnchor = "/test/Work/Deep/target.txt";

  store.remapSelectionAfterCollapse("/test/Work");
  assert.equal(store.state.selectionAnchor, "/test/Work");
});

test("an empty folder note says so and offers New Folder", () => {
  const empty = group("/test/Empty", 1, []);
  empty.listing = { loaded: true, error: null };
  empty.total = 0;
  const note = noteFor(empty);
  assert.equal(note.kind, "empty");
  assert.equal(note.text, "This folder is empty");
  assert.equal(note.retry, false);
  assert.equal(note.newFolder, true);
});

test("permission and error notes stay retryable while filtered/loading stay intact", () => {
  const denied = group("/test/Private", 1, []);
  denied.listing = { loaded: false, error: "list_children: Permission denied" };
  denied.error = "list_children: Permission denied";
  const permission = noteFor(denied);
  assert.equal(permission.kind, "permission");
  assert.equal(permission.text, "Permission denied");
  assert.equal(permission.retry, true);
  assert.equal(permission.newFolder, undefined);

  const missing = group("/test/Gone", 1, []);
  missing.listing = { loaded: false, error: "list_children: path does not exist" };
  missing.error = "list_children: path does not exist";
  assert.equal(noteFor(missing).retry, true);

  const filtered = group("/test/Many", 1, []);
  filtered.listing = { loaded: true, error: null };
  filtered.total = 12;
  const filteredNote = noteFor(filtered);
  assert.equal(filteredNote.kind, "filtered");
  assert.equal(filteredNote.text, "No items match the filters");
  assert.equal(filteredNote.retry, false);
  assert.equal(filteredNote.newFolder, undefined);

  const loading = group("/test/Loading", 1, []);
  loading.listing = { loaded: false, error: null };
  loading.loading = true;
  const loadingNote = noteFor(loading);
  assert.equal(loadingNote.kind, "loading");
  assert.equal(loadingNote.text, "Loading…");

  const notLoaded = group("/test/Idle", 1, []);
  notLoaded.listing = { loaded: false, error: null };
  const notLoadedNote = noteFor(notLoaded);
  assert.equal(notLoadedNote.text, "Not loaded");
  assert.equal(notLoadedNote.retry, true);
});

test("formatRelativeTime formats recents against a fixed clock", () => {
  const now = new Date(2026, 11, 18, 12, 0, 0).getTime();
  const seconds = (ms) => Math.floor(ms / 1000);
  assert.equal(formatRelativeTime(seconds(now - 20_000), now), "Just now");
  assert.equal(formatRelativeTime(seconds(now - 5 * 60_000), now), "5m ago");
  assert.equal(formatRelativeTime(seconds(now - 3 * 3_600_000), now), "3h ago");
  assert.equal(formatRelativeTime(seconds(now - 2 * 86_400_000), now), "2d ago");
  assert.equal(formatRelativeTime(seconds(now - 30 * 86_400_000), now), "Nov 18");
  assert.equal(
    formatRelativeTime(seconds(new Date(2025, 5, 4, 12, 0, 0).getTime()), now),
    "Jun 4, 2025",
  );
  assert.equal(formatRelativeTime(0, now), "");
  assert.equal(formatRelativeTime(undefined, now), "");
  assert.equal(formatRelativeTime(seconds(now + 60_000), now), "Just now");
});
