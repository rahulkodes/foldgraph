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
