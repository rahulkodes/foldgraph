/**
 * Pure visual-system tests (RKS-155): density metrics and compact layout,
 * path/name truncation, ARIA keyboard-shortcut mapping, and the token audit
 * that keeps raw spacing/type/radius pixels out of `src/style.css`.
 *
 *   node --test scripts/design-test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  COLUMN_WIDTH,
  DEFAULT_DENSITY,
  DENSITIES,
  HEADER_HEIGHT,
  ROW_HEIGHT,
  computeLayout,
  densityMetrics,
  layoutViolations,
  normalizeDensity,
  reconcileLayout,
} from "../src/graph.js";
import { truncateMiddle, truncatePath } from "../src/format.js";
import {
  ariaKeyShortcuts,
  ariaKeyShortcutsForAction,
  setShortcutRegistry,
  validateRegistry,
} from "../src/shortcuts.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STYLE_PATH = path.resolve(HERE, "..", "src", "style.css");

function node(p, kind = "folder") {
  return {
    id: p,
    parentId: p.slice(0, p.lastIndexOf("/")) || null,
    name: p.slice(p.lastIndexOf("/") + 1),
    path: p,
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
  };
}

function row(p, kind = "folder", expanded = false) {
  return { node: node(p, kind), expanded };
}

function group(p, depth, rows, children = []) {
  return {
    path: p,
    node: node(p),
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

function fixture() {
  const child = group("/root/Alpha", 1, [
    row("/root/Alpha/one.txt", "file"),
    row("/root/Alpha/two.txt", "file"),
  ]);
  return group(
    "/root",
    0,
    [row("/root/Alpha", "folder", true), row("/root/readme.md", "file")],
    [child],
  );
}

test("density metrics: comfortable 28/28 default, compact 24/24, width unchanged", () => {
  assert.equal(DEFAULT_DENSITY, "comfortable");
  assert.deepEqual(DENSITIES, ["comfortable", "compact"]);
  assert.equal(normalizeDensity(undefined), "comfortable");
  assert.equal(normalizeDensity("cozy"), "comfortable");
  assert.equal(normalizeDensity("compact"), "compact");

  const comfortable = densityMetrics();
  assert.equal(comfortable.headerHeight, HEADER_HEIGHT);
  assert.equal(comfortable.rowHeight, ROW_HEIGHT);
  assert.equal(comfortable.headerHeight, 28);
  assert.equal(comfortable.rowHeight, 28);
  assert.equal(comfortable.cardWidth, COLUMN_WIDTH);

  const compact = densityMetrics("compact");
  assert.equal(compact.headerHeight, 24);
  assert.equal(compact.rowHeight, 24);
  assert.equal(compact.cardWidth, COLUMN_WIDTH);
  assert.equal(compact.cardPadding, comfortable.cardPadding);
});

test("compact layout drives card heights, row slots and edges from one token", () => {
  const viewport = { width: 1280, height: 800 };
  const comfortable = computeLayout(fixture(), null, { viewport, density: "comfortable" });
  const explicitDefault = computeLayout(fixture(), null, { viewport });
  assert.deepEqual(comfortable, explicitDefault);

  const compact = computeLayout(fixture(), null, { viewport, density: "compact" });
  const cRoot = comfortable.groups.find((entry) => entry.path === "/root");
  const kRoot = compact.groups.find((entry) => entry.path === "/root");
  assert.equal(cRoot.height, HEADER_HEIGHT + 8 * 2 + 2 * ROW_HEIGHT);
  assert.equal(kRoot.height, 24 + 8 * 2 + 2 * 24);
  assert.ok(kRoot.height < cRoot.height);
  assert.equal(kRoot.width, COLUMN_WIDTH);

  const kRow = compact.rows.find((entry) => entry.node.path === "/root/Alpha");
  assert.equal(kRow.height, 24);
  assert.equal(kRow.y, kRoot.y + 24 + 8);
  const kSecondRow = compact.rows.find((entry) => entry.node.path === "/root/readme.md");
  assert.equal(kSecondRow.y - kRow.y, 24);

  const cEdge = comfortable.edges.find((edge) => edge.childPath === "/root/Alpha");
  const kEdge = compact.edges.find((edge) => edge.childPath === "/root/Alpha");
  const kChild = compact.groups.find((entry) => entry.path === "/root/Alpha");
  assert.equal(kEdge.y1, kRoot.y + 24 + 8 + 24 / 2);
  assert.equal(kEdge.y2, kChild.y + 24 / 2);
  assert.notEqual(kEdge.y1, cEdge.y1);
  assert.deepEqual(layoutViolations(compact), []);
  assert.deepEqual(layoutViolations(comfortable), []);
});

test("compact folded cards and notes use the 24 px header/row token", () => {
  const viewport = { width: 1280, height: 800 };
  const tree = fixture();
  tree.folded = true;
  const compact = computeLayout(tree, null, { viewport, density: "compact" });
  assert.equal(compact.groups[0].height, 24);

  tree.folded = false;
  tree.heavyGuard = true;
  tree.total = 400;
  tree.rows = [];
  tree.rowCount = 0;
  tree.children = [];
  const warned = computeLayout(tree, null, { viewport, density: "compact" });
  assert.equal(warned.groups[0].height, 24 + 8 * 2 + 2 * 24);

  const unloaded = group("/root", 0, []);
  unloaded.listing = { loaded: false, error: null };
  const retried = computeLayout(unloaded, null, { viewport, density: "compact" });
  assert.equal(retried.groups[0].height, 24 + 8 * 2 + 2 * 24);
});

test("reconcileLayout keeps compact row and edge geometry", () => {
  const viewport = { width: 1280, height: 800 };
  const previous = computeLayout(fixture(), null, { viewport, density: "compact" });
  const grown = fixture();
  grown.children[0].rows.push(row("/root/Alpha/three.txt", "file"));
  const next = computeLayout(grown, null, { viewport, density: "compact" });
  const reconciled = reconcileLayout(previous, next, {
    anchorPath: "/root",
    density: "compact",
  });
  const alphaRow = reconciled.rows.find(
    (entry) => entry.node.path === "/root/Alpha/three.txt",
  );
  const alphaCard = reconciled.groups.find((entry) => entry.path === "/root/Alpha");
  assert.equal(alphaRow.height, 24);
  assert.equal(alphaRow.y, alphaCard.y + 24 + 8 + 2 * 24);
  const edge = reconciled.edges.find((entry) => entry.childPath === "/root/Alpha");
  const rootCard = reconciled.groups.find((entry) => entry.path === "/root");
  assert.equal(edge.y1, rootCard.y + 24 + 8 + 24 / 2);
  assert.equal(edge.y2, alphaCard.y + 24 / 2);
  assert.deepEqual(layoutViolations(reconciled), []);
});

test("truncatePath keeps the final name, extension and full-length passthrough", () => {
  const long =
    "/Users/rahulkumawat/Documents/Projects/FoldGraph/docs/decisions/0003-viewport-first-layout.md";
  assert.equal(truncatePath(long, 200), long);
  const cut = truncatePath(long, 40);
  assert.ok(cut.length <= 40);
  assert.ok(cut.includes("…"));
  assert.ok(cut.endsWith("0003-viewport-first-layout.md"));
  const file = truncatePath("/a/very/long/folder/chain/my-report.final.pdf", 24);
  assert.ok(file.endsWith(".pdf"));
  assert.ok(file.includes("…"));
  assert.equal(truncateMiddle("abcdefghij", 5), "ab…ij");
});

test("aria-keyshortcuts uses WAI-ARIA key names per platform", () => {
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+Z", "macos"), "Meta+Z");
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+Z", "windows"), "Control+Z");
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+Shift+Z", "macos"), "Meta+Shift+Z");
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+Backspace", "macos"), "Meta+Backspace");
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+=", "linux"), "Control+=");
  assert.equal(ariaKeyShortcuts("CmdOrCtrl+/", "macos"), "Meta+/");
  assert.equal(ariaKeyShortcuts("F2", "macos"), "F2");
  assert.equal(ariaKeyShortcuts(null, "macos"), "");

  const registry = validateRegistry({
    actions: [
      { id: "edit.undo", label: "Undo", accelerator: "CmdOrCtrl+Z" },
      { id: "view.fit", label: "Fit", accelerator: "CmdOrCtrl+0" },
    ],
  });
  setShortcutRegistry(registry);
  assert.equal(ariaKeyShortcutsForAction(registry, "edit.undo", "macos"), "Meta+Z");
  assert.equal(ariaKeyShortcutsForAction(registry, "view.fit", "windows"), "Control+0");
  assert.equal(ariaKeyShortcutsForAction(registry, "missing", "macos"), "");
  setShortcutRegistry(null);
});

test("style.css documents tokens and has no raw spacing/type/radius pixels", () => {
  const css = fs.readFileSync(STYLE_PATH, "utf8");
  for (const token of [
    "--space-1: 4px",
    "--space-2: 8px",
    "--space-3: 12px",
    "--space-4: 16px",
    "--space-5: 24px",
    "--space-6: 32px",
    "--space-7: 48px",
    "--space-8: 64px",
    "--text-11: 11px",
    "--text-12: 12px",
    "--text-13: 13px",
    "--text-15: 15px",
    "--text-17: 17px",
    "--text-22: 22px",
    "--radius-xs:",
    "--radius-pill:",
    "--shadow-card:",
    "--shadow-card-focused:",
    "--font-sans:",
    'html[data-density="compact"]',
    'html[data-density="comfortable"]',
    "@media (prefers-contrast: more)",
  ]) {
    assert.ok(css.includes(token), `style.css should define ${token}`);
  }
  assert.ok(
    css.includes('"SF Pro Text"'),
    "the system font stack includes SF Pro Text",
  );
  const rawPixelAudit =
    /(^|[;{[:space:]])(padding|margin|gap|row-gap|column-gap|font-size|border-radius)(-[a-z]+)?\s*:[^;]*[0-9]+(\.[0-9]+)?px/gm;
  const matches = css.match(rawPixelAudit) ?? [];
  assert.deepEqual(matches, [], `raw spacing/type/radius pixels: ${matches.join(" | ")}`);
  assert.equal(css.includes("outline: none"), false, "no global/local outline suppression");
});
