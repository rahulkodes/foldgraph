/**
 * Pure culling / virtualization unit tests (RKS-156).
 *
 *   node --test scripts/perf-test.mjs
 *
 * Covers the pure window math, spatial index, deterministic card priority and
 * caps, pinned-path inclusion, and per-card/global row windows that keep DOM
 * work bounded from 500 to 10,000 nodes without importing a browser or
 * Playwright.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CULL_OVERSCAN,
  MAX_CARDS,
  MAX_ROWS,
  boxesIntersect,
  buildCardIndex,
  cullWorldWindow,
  densityMetrics,
  queryCardIndex,
  rowWindowForCard,
  selectVisibleCards,
  selectVisibleRows,
} from "../src/graph.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function card(index, x, y, options = {}) {
  const rows = options.rows ?? [
    {
      node: { path: `/root/card-${index}/item.txt`, name: "item.txt", kind: "file" },
      expanded: false,
    },
  ];
  return {
    path: `/root/card-${index}`,
    node: { path: `/root/card-${index}`, name: `card-${index}`, kind: "folder" },
    depth: 1,
    rows,
    rowCount: rows.length,
    moreCount: 0,
    listing: { loaded: true, error: null },
    loading: false,
    error: null,
    folded: false,
    heavyGuard: false,
    sizeInfo: null,
    total: rows.length,
    truncated: false,
    children: [],
    x,
    y,
    width: options.width ?? 204,
    height: options.height ?? 64,
  };
}

function gridCards(count, columns = 20) {
  const cards = [];
  for (let index = 0; index < count; index += 1) {
    const column = index % columns;
    const row = Math.floor(index / columns);
    cards.push(card(index, column * 268, row * 220));
  }
  return cards;
}

test("cull window is viewport plus half a viewport of overscan per side", () => {
  assert.equal(CULL_OVERSCAN, 0.5);
  const window = cullWorldWindow(
    { pan: { x: -100, y: -200 }, scale: 1 },
    { width: 1000, height: 800 },
  );
  assert.deepEqual(window.viewport, {
    x: 100,
    y: 200,
    width: 1000,
    height: 800,
  });
  assert.equal(window.x, -400);
  assert.equal(window.y, -200);
  assert.equal(window.width, 2000);
  assert.equal(window.height, 1600);

  const zoomed = cullWorldWindow(
    { pan: { x: 0, y: 0 }, scale: 0.5 },
    { width: 1000, height: 800 },
  );
  assert.equal(zoomed.viewport.width, 2000);
  assert.equal(zoomed.width, 4000);
  assert.equal(zoomed.height, 3200);
});

test("boxesIntersect requires positive overlap on both axes", () => {
  const base = { x: 0, y: 0, width: 100, height: 100 };
  assert.equal(boxesIntersect(base, { x: 99, y: 99, width: 10, height: 10 }), true);
  assert.equal(boxesIntersect(base, { x: 100, y: 0, width: 10, height: 10 }), false);
  assert.equal(boxesIntersect(base, { x: 0, y: 100, width: 10, height: 10 }), false);
  assert.equal(boxesIntersect(base, { x: -10, y: -10, width: 10, height: 10 }), false);
});

test("card index queries only intersecting cells and matches a full scan", () => {
  const cards = gridCards(600, 25);
  const index = buildCardIndex(cards, 256);
  const window = { x: 300, y: 100, width: 900, height: 700 };
  const indexed = selectVisibleCards(cards, window, {
    index,
    maxCards: 1000,
  }).map((entry) => entry.path);
  const scanned = selectVisibleCards(cards, window, {
    maxCards: 1000,
  }).map((entry) => entry.path);
  assert.deepEqual(indexed, scanned);
  assert.ok(indexed.length > 0);
  const rawQuery = queryCardIndex(index, window);
  assert.ok(rawQuery.length >= indexed.length);
  assert.deepEqual(
    indexed,
    [...indexed].sort((a, b) => {
      const left = Number(a.split("-").at(-1));
      const right = Number(b.split("-").at(-1));
      return left - right;
    }),
  );
});

test("card culling keeps pinned cards, prioritizes center, and caps deterministically", () => {
  const cards = gridCards(1000, 25);
  // Viewport far left; a pinned card on the far right must still be present.
  const window = { x: 0, y: 0, width: 3000, height: 3000 };
  const pinnedPath = cards.at(-1).path;
  const selected = selectVisibleCards(cards, window, {
    pinnedCards: new Set([pinnedPath]),
    maxCards: 12,
  });
  const paths = selected.map((entry) => entry.path);
  assert.ok(paths.includes(pinnedPath), "pinned card is included");
  assert.equal(selected.length, 12);
  assert.ok(new Set(paths).size === paths.length, "no duplicate cards");
  // Layout order is deterministic.
  const indices = selected.map((entry) => cards.indexOf(entry));
  assert.deepEqual(indices, [...indices].sort((a, b) => a - b));
  // Same inputs => same output.
  const again = selectVisibleCards(cards, window, {
    pinnedCards: new Set([pinnedPath]),
    maxCards: 12,
  });
  assert.deepEqual(again.map((entry) => entry.path), paths);
  // Without pins, the selection stays inside the window and is capped.
  const local = selectVisibleCards(cards, window, { maxCards: 12 });
  assert.ok(local.length <= 12);
  for (const entry of local) {
    assert.ok(entry.x < window.x + window.width);
    assert.ok(entry.y < window.y + window.height);
  }
});

test("visible card and row windows stay bounded from 500 to 10,000 nodes", () => {
  const small = gridCards(500, 20);
  const large = gridCards(10000, 20);
  const viewport = { width: 1600, height: 1000 };
  const camera = { pan: { x: -4000, y: -500 }, scale: 1 };
  const window = cullWorldWindow(camera, viewport);
  const smallVisible = selectVisibleCards(small, window);
  const largeVisible = selectVisibleCards(large, window);
  assert.ok(smallVisible.length <= MAX_CARDS);
  assert.ok(largeVisible.length <= MAX_CARDS);
  assert.ok(largeVisible.length > 0);

  const tallSmall = [
    card(0, 0, 0, {
      height: 28 + 16 + 500 * 28,
      rows: Array.from({ length: 500 }, (_, index) => ({
        node: { path: `/root/card-0/r-${index}.txt`, name: `r-${index}.txt`, kind: "file" },
        expanded: false,
      })),
    }),
  ];
  const tallLarge = [
    card(0, 0, 0, {
      height: 28 + 16 + 5000 * 28,
      rows: Array.from({ length: 5000 }, (_, index) => ({
        node: { path: `/root/card-0/r-${index}.txt`, name: `r-${index}.txt`, kind: "file" },
        expanded: false,
      })),
    }),
  ];
  const rowsSmall = selectVisibleRows(tallSmall, window, {
    metrics: densityMetrics(),
  }).get("/root/card-0");
  const rowsLarge = selectVisibleRows(tallLarge, window, {
    metrics: densityMetrics(),
  }).get("/root/card-0");
  assert.ok(rowsSmall.length <= MAX_ROWS);
  assert.ok(rowsLarge.length <= MAX_ROWS);
  assert.ok(rowsLarge.length > 0);
  // Both tall cards render the same bounded number of rows around the window.
  assert.ok(Math.abs(rowsSmall.length - rowsLarge.length) <= 2);
});

test("rowWindowForCard computes the visible index range and includes pinned rows", () => {
  const rows = Array.from({ length: 100 }, (_, index) => ({
    node: { path: `/root/big/r-${String(index).padStart(3, "0")}.txt`, name: `r-${index}`, kind: "file" },
    expanded: false,
  }));
  const group = card(0, 0, 0, { rows, height: 28 + 16 + 100 * 28 });
  const metrics = densityMetrics();
  const base = group.y + metrics.headerHeight + 8;
  // A window covering rows 10..19 (with overscan boundary arithmetic).
  const window = {
    x: 0,
    y: base + 10 * metrics.rowHeight + 1,
    width: 204,
    height: 10 * metrics.rowHeight - 2,
  };
  const plain = rowWindowForCard(group, window, { metrics });
  assert.equal(plain.total, 100);
  assert.equal(plain.capped, false);
  assert.deepEqual(plain.indices, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

  const pinned = rowWindowForCard(group, window, {
    metrics,
    pinnedRows: new Set(["/root/big/r-090.txt"]),
  });
  assert.ok(pinned.indices.includes(90));
  assert.deepEqual(
    pinned.indices,
    [...pinned.indices].sort((a, b) => a - b),
  );
});

test("row window caps at MAX_ROWS and keeps pinned rows while trimming", () => {
  const rows = Array.from({ length: 4000 }, (_, index) => ({
    node: { path: `/root/tall/r-${index}.txt`, name: `r-${index}`, kind: "file" },
    expanded: false,
  }));
  const group = card(0, 0, 0, { rows, height: 28 + 16 + 4000 * 28 });
  const metrics = densityMetrics();
  const pinnedRow = "/root/tall/r-3999.txt";
  // Window overlaps the whole tall card.
  const window = {
    x: 0,
    y: 0,
    width: 400,
    height: group.y + group.height,
  };
  const capped = rowWindowForCard(group, window, {
    metrics,
    pinnedRows: new Set([pinnedRow]),
    maxRows: MAX_ROWS,
  });
  assert.equal(capped.capped, true);
  assert.equal(capped.indices.length, MAX_ROWS);
  assert.ok(capped.indices.includes(3999));
  // The trimmed window is contiguous apart from the pinned outlier and is
  // centred on the middle of the window rather than its leading edge.
  const middle = capped.indices.filter((index) => index !== 3999);
  assert.ok(middle[0] > 500 && middle.at(-1) < 3500);
  for (let index = 1; index < middle.length; index += 1) {
    assert.equal(middle[index], middle[index - 1] + 1);
  }

  const global = selectVisibleRows([group], window, {
    metrics,
    pinnedRows: new Set([pinnedRow]),
    maxRows: MAX_ROWS,
  });
  const indices = global.get(group.path);
  assert.equal(indices.length, MAX_ROWS);
  assert.ok(indices.includes(3999));
});

test("folded cards and empty cards contribute no row window", () => {
  const group = card(0, 0, 0, { rows: [] });
  const window = { x: 0, y: 0, width: 400, height: 400 };
  assert.deepEqual(rowWindowForCard(group, window).indices, []);
  const folded = { ...group, folded: true, rows: [{ node: { path: "/root/f/r.txt" } }] };
  assert.deepEqual(rowWindowForCard(folded, window).indices, []);
  assert.equal(selectVisibleRows([folded], window).size, 0);
});

test("layoutViolations stays test-only and out of the production render path", () => {
  const graphSource = fs.readFileSync(path.resolve(HERE, "..", "src", "graph.js"), "utf8");
  const occurrences = graphSource.match(/layoutViolations\(/g) ?? [];
  // Only the exported definition and its own recursion-free body reference it.
  assert.equal(occurrences.length, 1);
  assert.ok(!/layoutViolations/.test(fs.readFileSync(path.resolve(HERE, "..", "src", "app.js"), "utf8")));
});
