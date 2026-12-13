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
  COLUMN_WIDTH,
  GROUP_PADDING,
  HEADER_HEIGHT,
  ROW_HEIGHT,
  computeLayout,
} from "../src/graph.js";
import * as store from "../src/store.js";

function node(path, kind = "folder", name = null) {
  return {
    id: path,
    parentId: path.slice(0, path.lastIndexOf("/")) || null,
    name: name ?? path.slice(path.lastIndexOf("/") + 1),
    path,
    kind,
    isSymlink: false,
    isPackage: false,
    isHidden: false,
    hasChildren: kind === "folder" ? true : null,
    childCount: null,
    size: kind === "file" ? 12 : null,
    modifiedAt: null,
    error: null,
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

test("parents are centred on their direct children's card span", () => {
  const layout = computeLayout(fixtureTree());
  const groups = groupsByPath(layout);

  for (const parent of layout.groups) {
    const children = directChildren(parent.path)
      .map((path) => groups.get(path))
      .filter(Boolean);
    if (children.length === 0) continue;

    const ordered = [...children].sort((left, right) => left.y - right.y);
    const spanTop = ordered[0].y;
    const spanBottom = ordered[ordered.length - 1].y + ordered[ordered.length - 1].height;
    close(
      parent.y + HEADER_HEIGHT / 2,
      (spanTop + spanBottom) / 2,
      `${parent.path} header centre`,
    );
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

test("sibling cards do not overlap", () => {
  const layout = computeLayout(fixtureTree());
  const groups = groupsByPath(layout);

  for (const parent of layout.groups) {
    const children = directChildren(parent.path)
      .map((path) => groups.get(path))
      .filter(Boolean)
      .sort((left, right) => left.y - right.y);
    for (let index = 1; index < children.length; index += 1) {
      const previous = children[index - 1];
      const current = children[index];
      assert.ok(
        current.y >= previous.y + previous.height - 0.001,
        `${previous.path} and ${current.path} overlap`,
      );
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

test("edges run from a parent row to the child header centre", () => {
  const layout = computeLayout(fixtureTree());
  const groups = groupsByPath(layout);

  for (const edge of layout.edges) {
    const parent = groups.get(edge.from);
    const child = groups.get(edge.childPath);
    assert.ok(parent, `missing parent group for ${edge.from}`);
    assert.ok(child, `missing child group for ${edge.childPath}`);
    close(edge.y2, child.y + HEADER_HEIGHT / 2, `${edge.childPath} header centre`);
    close(edge.x2, child.x, `${edge.childPath} column`);
    assert.ok(edge.y1 >= parent.y && edge.y1 <= parent.y + parent.height);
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

test("an open descendant keeps its ancestor card full", () => {
  resetStore();
  store.setListing(
    "/test",
    listing([
      node("/test/Many", "folder"),
      node("/test/other.txt", "file"),
    ]),
  );
  store.setListing(
    "/test/Many",
    listing([node("/test/Many/sub", "folder"), ...fileList("/test/Many", 53)]),
  );
  store.setListing("/test/Many/sub", listing(fileList("/test/Many/sub", 2)));
  store.setExpanded("/test/Many", true);
  store.setExpanded("/test/Many/sub", true);
  store.selectOnly("/test/other.txt");

  let tree = store.buildTree();
  const many = findGroup(tree, "/test/Many");
  assert.equal(many.rows.length, 54);
  assert.equal(many.moreCount, 0);
  assert.equal(many.children.length, 1);

  // The open descendant's edge anchors to a real row, never a fallback.
  const layout = computeLayout(tree);
  const edge = layout.edges.find(
    (entry) => entry.from === "/test/Many" && entry.childPath === "/test/Many/sub",
  );
  assert.ok(edge, "missing edge to the open descendant card");
  const card = layout.groups.find((entry) => entry.path === "/test/Many");
  assert.ok(edge.y1 >= card.y && edge.y1 <= card.y + card.height);

  store.setExpanded("/test/Many/sub", false);
  tree = store.buildTree();
  assert.equal(findGroup(tree, "/test/Many").rows.length, 5);
  assert.equal(findGroup(tree, "/test/Many").moreCount, 49);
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
