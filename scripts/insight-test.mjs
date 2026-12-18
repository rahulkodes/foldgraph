/**
 * Pure insight tests: child comparators (name/size/modified/kind in both
 * directions), unknown-size ordering, formatting, and cache invalidation.
 * No browser required.
 *
 *   npm run test:insight
 */

import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_SORT,
  SIZE_MAX_DEPTH,
  SIZE_MAX_NODES,
  compareNames,
  compareNodes,
  formatCardSize,
  formatCardSizeLabel,
  formatCount,
  formatFlagNotes,
  formatFooterTotal,
  formatLargestTotal,
  formatPercent,
  formatSizeProgress,
  formatSizeSummary,
  hasKnownSize,
  isPathInside,
  normalizeSort,
  normalizeSortBy,
  normalizeSortDir,
  pathsOverlap,
  percentOf,
  sizeOf,
} from "../src/insight.js";
import * as store from "../src/store.js";

function folder(path, name, extra = {}) {
  return {
    id: path,
    parentId: null,
    name,
    path,
    kind: "folder",
    isSymlink: false,
    isPackage: false,
    heavy: false,
    isHidden: false,
    hasChildren: true,
    childCount: 0,
    size: null,
    modifiedAt: 1765000000,
    error: null,
    ...extra,
  };
}

function file(path, name, extra = {}) {
  return folder(path, name, { kind: "file", hasChildren: null, size: 10, ...extra });
}

const names = (nodes) => nodes.map((node) => node.name);

test("sort normalization falls back to name asc", () => {
  assert.deepEqual(DEFAULT_SORT, { sortBy: "name", sortDir: "asc" });
  assert.equal(normalizeSortBy("size"), "size");
  assert.equal(normalizeSortBy("bogus"), "name");
  assert.equal(normalizeSortBy(undefined), "name");
  assert.equal(normalizeSortDir("desc"), "desc");
  assert.equal(normalizeSortDir("sideways"), "asc");
  assert.deepEqual(normalizeSort({ sortBy: "kind", sortDir: "desc" }), {
    sortBy: "kind",
    sortDir: "desc",
  });
  assert.deepEqual(normalizeSort(null), DEFAULT_SORT);
});

test("name sort is case-insensitive then raw and interleaves folders and files", () => {
  const nodes = [
    folder("/r/b", "beta"),
    file("/r/A", "Alpha.txt"),
    file("/r/a", "alpha.txt"),
    folder("/r/g", "gamma"),
  ];
  assert.deepEqual(names([...nodes].sort((a, b) => compareNodes(a, b))), [
    "Alpha.txt",
    "alpha.txt",
    "beta",
    "gamma",
  ]);
  assert.deepEqual(
    names([...nodes].sort((a, b) => compareNodes(a, b, { sortDir: "desc" }))),
    ["gamma", "beta", "alpha.txt", "Alpha.txt"],
  );
  assert.equal(compareNames({ name: "a" }, { name: "B" }), -1);
  assert.equal(compareNames({ name: "B" }, { name: "b" }), -1);
});

test("size sort uses file own size and cached folder bytes, unknown last both ways", () => {
  const sizes = new Map([
    ["/r/Small", { bytes: 100 }],
    ["/r/Big", { bytes: 999 }],
    ["/r/Zero", { bytes: 0 }],
  ]);
  const nodes = [
    folder("/r/UnknownB", "UnknownB"),
    file("/r/mid.bin", "mid.bin", { size: 500 }),
    folder("/r/Small", "Small"),
    folder("/r/Big", "Big"),
    file("/r/tiny.bin", "tiny.bin", { size: 5 }),
    folder("/r/Zero", "Zero"),
    folder("/r/UnknownA", "UnknownA"),
  ];
  const sizeFor = (path) => sizes.get(path)?.bytes ?? null;

  assert.deepEqual(
    names(
      [...nodes].sort((a, b) =>
        compareNodes(a, b, { sortBy: "size", sortDir: "asc", sizeFor }),
      ),
    ),
    [
      "Zero",
      "tiny.bin",
      "Small",
      "mid.bin",
      "Big",
      "UnknownA",
      "UnknownB",
    ],
  );
  assert.deepEqual(
    names(
      [...nodes].sort((a, b) =>
        compareNodes(a, b, { sortBy: "size", sortDir: "desc", sizeFor }),
      ),
    ),
    [
      "Big",
      "mid.bin",
      "Small",
      "tiny.bin",
      "Zero",
      "UnknownA",
      "UnknownB",
    ],
  );
});

test("unknown folder size is never treated as zero", () => {
  const unknown = folder("/r/unknown", "unknown");
  const zero = folder("/r/zero", "zero");
  const sizes = new Map([["/r/zero", { bytes: 0 }]]);
  const sizeFor = (path) => sizes.get(path) ?? null;
  assert.equal(sizeOf(unknown, sizeFor), null);
  assert.equal(hasKnownSize(unknown, sizeFor), false);
  assert.equal(sizeOf(zero, sizeFor), 0);
  assert.equal(hasKnownSize(zero, sizeFor), true);
  assert.equal(
    compareNodes(zero, unknown, { sortBy: "size", sizeFor }) < 0,
    true,
    "a calculated zero-byte folder sorts before an unknown folder",
  );
  assert.equal(
    compareNodes(unknown, zero, { sortBy: "size", sortDir: "desc", sizeFor }) > 0,
    true,
    "an unknown folder stays last even when descending",
  );
  // Files use their own size; missing file size falls to the unknown group.
  const missingFile = file("/r/missing.bin", "missing.bin", { size: null });
  assert.equal(sizeOf(missingFile, sizeFor), null);
});

test("sizeFor accepts a callback, Map, or plain record", () => {
  const node = folder("/r/a", "a");
  assert.equal(sizeOf(node, (path) => (path === "/r/a" ? { bytes: 42 } : null)), 42);
  assert.equal(sizeOf(node, new Map([["/r/a", { bytes: 7 }]])), 7);
  assert.equal(sizeOf(node, { "/r/a": { bytes: 9 } }), 9);
  assert.equal(sizeOf(node, { "/r/a": { bytes: -1 } }), null);
  assert.equal(sizeOf(node, { "/r/a": { bytes: NaN } }), null);
});

test("same primary key falls back to deterministic name ordering", () => {
  const sizes = new Map([
    ["/r/c", { bytes: 10 }],
    ["/r/a", { bytes: 10 }],
    ["/r/b", { bytes: 10 }],
  ]);
  const nodes = [
    folder("/r/c", "c"),
    folder("/r/b", "b"),
    folder("/r/a", "a"),
  ];
  const sorted = [...nodes].sort((a, b) =>
    compareNodes(a, b, {
      sortBy: "size",
      sortDir: "desc",
      sizeFor: (path) => sizes.get(path),
    }),
  );
  assert.deepEqual(names(sorted), ["a", "b", "c"]);
});

test("modified sort orders timestamps and keeps missing timestamps last", () => {
  const nodes = [
    file("/r/old", "old", { modifiedAt: 100 }),
    file("/r/none", "none", { modifiedAt: null }),
    file("/r/new", "new", { modifiedAt: 300 }),
    file("/r/mid", "mid", { modifiedAt: 200 }),
    folder("/r/missing", "missing", { modifiedAt: undefined }),
  ];
  assert.deepEqual(
    names(
      [...nodes].sort((a, b) =>
        compareNodes(a, b, { sortBy: "modified", sortDir: "asc" }),
      ),
    ),
    ["old", "mid", "new", "missing", "none"],
  );
  assert.deepEqual(
    names(
      [...nodes].sort((a, b) =>
        compareNodes(a, b, { sortBy: "modified", sortDir: "desc" }),
      ),
    ),
    ["new", "mid", "old", "missing", "none"],
  );
});

test("kind sort uses human-readable kind labels with a name tiebreak", () => {
  const nodes = [
    file("/r/z.md", "z.md", { size: 1 }),
    folder("/r/b", "b"),
    file("/r/a.png", "a.png", { size: 1 }),
    file("/r/a.md", "a.md", { size: 1 }),
  ];
  const asc = [...nodes].sort((a, b) =>
    compareNodes(a, b, { sortBy: "kind", sortDir: "asc" }),
  );
  // Folder < Markdown Document (tie a.md < z.md) < PNG Image.
  assert.deepEqual(names(asc), ["b", "a.md", "z.md", "a.png"]);
  const desc = [...nodes].sort((a, b) =>
    compareNodes(a, b, { sortBy: "kind", sortDir: "desc" }),
  );
  assert.deepEqual(names(desc), ["a.png", "a.md", "z.md", "b"]);
});

test("formats size summaries, flags, totals, and percentages", () => {
  const info = {
    path: "/r/Media",
    bytes: 4_509_715_661,
    files: 1204,
    folders: 14,
    errors: 2,
    partial: true,
    capped: true,
    skippedHeavy: true,
  };
  assert.equal(formatCount(1204, "en-US"), "1,204");
  assert.equal(formatSizeSummary(info, "en-US"), "4.2 GB · 1,204 files");
  assert.equal(
    formatSizeSummary({ bytes: 0, files: 0 }, "en-US"),
    "0 B · 0 files",
  );
  assert.equal(
    formatSizeSummary({ bytes: 1024, files: 1 }, "en-US"),
    "1 KB · 1 file",
  );
  assert.deepEqual(formatFlagNotes(info, "en-US"), [
    "2 items unreadable",
    `stopped at the ${formatCount(SIZE_MAX_NODES, "en-US")}-item / ${SIZE_MAX_DEPTH}-level limit`,
    "heavy folders skipped",
  ]);
  assert.equal(
    formatFlagNotes({ errors: 0, partial: true }, "en-US")[0],
    "partial",
  );
  assert.equal(
    formatFooterTotal(info, "en-US"),
    "Total: 4.2 GB · 1,218 items · partial",
  );
  assert.equal(
    formatFooterTotal({ ...info, partial: false }, "en-US"),
    "Total: 4.2 GB · 1,218 items",
  );
  const largest = formatLargestTotal(
    {
      totalBytes: 4_509_715_661,
      files: 1204,
      folders: 14,
      partial: true,
      capped: false,
      skippedHeavy: false,
      errors: 1,
    },
    "en-US",
  );
  assert.equal(largest.summary, "4.2 GB · 1,218 items");
  assert.deepEqual(largest.notes, ["1 item unreadable"]);
  assert.equal(
    formatSizeProgress({ done: 1204, totalBytes: 1024 }, "en-US"),
    "1 KB · 1,204 items",
  );
  assert.equal(formatCardSize({ bytes: 1024 }, "en-US"), "1 KB");
  assert.equal(
    formatCardSizeLabel({ bytes: 1024, skippedHeavy: true }, "en-US"),
    "1 KB total, heavy folders skipped",
  );
  assert.equal(percentOf(25, 100), 25);
  assert.equal(percentOf(1, 0), 0);
  assert.equal(formatPercent(1, 3, "en-US"), "33.3%");
  assert.equal(formatPercent(5, 10, "en-US"), "50%");
});

test("pathsOverlap matches equal, ancestor, and descendant paths only", () => {
  assert.equal(pathsOverlap("/r/a", "/r/a"), true);
  assert.equal(pathsOverlap("/r/a", "/r/a/b"), true);
  assert.equal(pathsOverlap("/r/a/b/c", "/r/a"), true);
  assert.equal(pathsOverlap("/r/a", "/r/ab"), false);
  assert.equal(pathsOverlap("/r/a", "/r/b"), false);
  assert.equal(pathsOverlap("", "/r/a"), false);
  assert.equal(isPathInside("/r/a", "/r/a"), false);
  assert.equal(
    pathsOverlap("C:\\Users\\me\\Proj", "C:\\Users\\me\\Proj\\src"),
    true,
  );
  assert.equal(
    pathsOverlap("C:\\Users\\me\\Proj", "C:\\Users\\me\\Projects"),
    false,
  );
});

test("store.invalidateSizes drops equal, ancestor, descendant keys and keeps siblings", () => {
  store.setRoot({
    rootId: "root-test",
    path: "/r",
    name: "r",
    lastOpenedAt: 1,
  });
  const info = (path) => ({
    path,
    bytes: 1,
    files: 1,
    folders: 0,
    errors: 0,
    partial: false,
    capped: false,
    skippedHeavy: false,
  });
  for (const path of [
    "/r",
    "/r/a",
    "/r/a/b",
    "/r/a/b/c",
    "/r/ab",
    "/r/other",
  ]) {
    store.setSizeInfo(path, info(path));
  }
  const removed = store.invalidateSizes(["/r/a/b"]);
  assert.deepEqual(
    removed.sort(),
    ["/r", "/r/a", "/r/a/b", "/r/a/b/c"].sort(),
  );
  assert.deepEqual([...store.state.sizes.keys()].sort(), ["/r/ab", "/r/other"]);

  // Equal key and multiple paths.
  assert.deepEqual(store.invalidateSizes("/r/ab"), ["/r/ab"]);
  assert.deepEqual([...store.state.sizes.keys()], ["/r/other"]);
  assert.deepEqual(store.invalidateSizes([]), []);
  assert.deepEqual([...store.state.sizes.keys()], ["/r/other"]);

  // Switching roots clears the whole cache.
  store.setRoot({
    rootId: "root-test-2",
    path: "/r2",
    name: "r2",
    lastOpenedAt: 2,
  });
  assert.equal(store.state.sizes.size, 0);
  store.setSizeInfo("/r2/x", info("/r2/x"));
  store.clearRoot();
  assert.equal(store.state.sizes.size, 0);
});

test("forgetSubtree drops sizes under the removed subtree", () => {
  store.setRoot({
    rootId: "root-forget",
    path: "/r",
    name: "r",
    lastOpenedAt: 1,
  });
  const info = (path) => ({
    path,
    bytes: 1,
    files: 1,
    folders: 0,
    errors: 0,
    partial: false,
    capped: false,
    skippedHeavy: false,
  });
  store.setSizeInfo("/r", info("/r"));
  store.setSizeInfo("/r/a", info("/r/a"));
  store.setSizeInfo("/r/a/b", info("/r/a/b"));
  store.setSizeInfo("/r/ab", info("/r/ab"));
  store.forgetSubtree("/r/a");
  assert.deepEqual([...store.state.sizes.keys()].sort(), ["/r", "/r/ab"]);
});

test("childrenOf applies size sort with unknown folders last and affects +N counts only", () => {
  store.setRoot({
    rootId: "root-children",
    path: "/r",
    name: "r",
    lastOpenedAt: 1,
  });
  // A production listing arrives in deterministic name order.
  const nodes = [
    file("/r/a.txt", "a.txt", { size: 10 }),
    folder("/r/alpha", "alpha"),
    folder("/r/beta", "beta"),
    folder("/r/gamma", "gamma"),
    file("/r/z.txt", "z.txt", { size: 30 }),
  ];
  store.setListing("/r", { nodes, total: nodes.length, truncated: false });
  store.setSizeInfo("/r/alpha", {
    path: "/r/alpha",
    bytes: 50,
    files: 1,
    folders: 0,
    errors: 0,
    partial: false,
    capped: false,
    skippedHeavy: false,
  });
  store.setExpanded("/r/gamma", true);
  store.select("/r/beta");

  store.setSettings({ sortBy: "size", sortDir: "desc" });
  assert.deepEqual(
    store.childrenOf("/r").map((node) => node.name),
    ["alpha", "z.txt", "a.txt", "beta", "gamma"],
  );
  // Selection and expansion state are path-keyed and unaffected by sorting.
  assert.equal(store.state.selected, "/r/beta");
  assert.equal(store.isExpanded("/r/gamma"), true);
  assert.equal(store.state.selection.has("/r/beta"), true);

  store.setSettings({ sortBy: "name", sortDir: "asc" });
  assert.deepEqual(
    store.childrenOf("/r").map((node) => node.name),
    ["a.txt", "alpha", "beta", "gamma", "z.txt"],
  );
  const tree = store.buildTree();
  assert.equal(tree.sizeInfo, null);
  assert.equal(store.state.expanded.has("/r/gamma"), true);
});
