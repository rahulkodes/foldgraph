/**
 * Pure navigation tests: fuzzy ranking, palette filtering, minimap math, and
 * the shared shortcut registry. No browser required.
 *
 *   node --test scripts/navigation-test.mjs
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { fuzzyMatch, normalizeText, rankFuzzy } from "../src/fuzzy.js";
import {
  MINIMAP_HEIGHT,
  MINIMAP_PADDING,
  MINIMAP_WIDTH,
  clampMinimapPoint,
  minimapPointToWorld,
  minimapTransform,
  minimapViewportRect,
  panForWorldPoint,
  viewportWorldRect,
  worldPointToMinimap,
} from "../src/minimap.js";
import {
  PALETTE_GROUP_ORDER,
  PALETTE_GROUP_TITLES,
  PALETTE_MAX_PLACES,
  filterPalette,
  flattenPaletteResults,
} from "../src/palette.js";
import {
  acceleratorString,
  actionById,
  actionSheetKeys,
  formatAccelerator,
  matchesAccelerator,
  paletteActions,
  resolveActionForKey,
  sheetSections,
  validateRegistry,
} from "../src/shortcuts.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY = validateRegistry(
  JSON.parse(
    fs.readFileSync(path.resolve(HERE, "..", "src", "shortcuts.json"), "utf8"),
  ),
);

/* -------------------------------------------------------------- fuzzy */

test("normalizeText strips diacritics and case", () => {
  assert.equal(normalizeText("Café"), "cafe");
  assert.equal(normalizeText("ÜBER"), "uber");
});

test("fuzzyMatch treats diacritics and case as equal", () => {
  assert.equal(fuzzyMatch("cafe", "Café")?.tier, "exact");
  assert.equal(fuzzyMatch("RESUME", "Résumé")?.tier, "exact");
  assert.equal(fuzzyMatch("cafe", "Café")?.score >= 9_000, true);
  assert.equal(fuzzyMatch("zzz", "Café"), null);
});

test("prefix ranks above substring and substring ranks above subsequence", () => {
  const items = [
    { text: "vfiew-away" }, // subsequence only
    { text: "preview.txt" }, // substring
    { text: "viewer.js" }, // prefix
  ];
  const ranked = rankFuzzy("view", items, (item) => item.text);
  assert.deepEqual(
    ranked.map((entry) => entry.item.text),
    ["viewer.js", "preview.txt", "vfiew-away"],
  );
  assert.deepEqual(
    ranked.map((entry) => entry.tier),
    ["prefix", "substring", "subsequence"],
  );
  assert.ok(ranked[0].score > ranked[1].score);
  assert.ok(ranked[1].score > ranked[2].score);
});

test("word-boundary substring outranks an interior substring", () => {
  assert.ok(
    fuzzyMatch("work", "my work folder").score >
      fuzzyMatch("work", "network").score,
  );
});

test("prefix prefers the shorter candidate within the same tier", () => {
  assert.ok(fuzzyMatch("app", "app").score > fuzzyMatch("app", "apple").score);
});

test("rankFuzzy keeps the caller's order on equal scores", () => {
  const items = [
    { id: "first", text: "alpha" },
    { id: "second", text: "alpha" },
    { id: "third", text: "alpha" },
  ];
  const ranked = rankFuzzy("alp", items, (item) => item.text);
  assert.deepEqual(
    ranked.map((entry) => entry.item.id),
    ["first", "second", "third"],
  );
});

test("rankFuzzy checks every alias and keeps the best match", () => {
  const items = [
    { id: "settings", aliases: ["preferences", "open settings", "plan"] },
    { id: "other", aliases: ["unrelated"] },
  ];
  const ranked = rankFuzzy("plan", items, (item) => item.aliases);
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].item.id, "settings");
});

/* ------------------------------------------------------------- palette */

function fakeIndex() {
  return {
    places: [
      {
        path: "/root/Work/Deep/Level2/target.txt",
        name: "target.txt",
        pathLabel: "Work / Deep / Level2 / target.txt",
        kind: "file",
      },
      {
        path: "/root/Photos",
        name: "Photos",
        pathLabel: "Photos",
        kind: "folder",
      },
      {
        path: "/root/Work",
        name: "Work",
        pathLabel: "Work",
        kind: "folder",
      },
    ],
    actions: [
      {
        id: "file.open",
        label: "Open folder…",
        aliases: ["open"],
        shortcut: "⌘O",
        top: true,
      },
      {
        id: "file.newFolder",
        label: "New folder…",
        aliases: ["create folder", "mkdir"],
        shortcut: "⇧⌘N",
        top: true,
      },
      {
        id: "view.fitSelection",
        label: "Fit to selection",
        aliases: ["frame selection"],
        shortcut: "⇧⌘0",
        disabled: true,
        reason: "Select an item first",
      },
      {
        id: "edit.rename",
        label: "Rename",
        aliases: ["rename item"],
        shortcut: "F2",
        disabled: true,
        reason: "Select a file or folder to rename",
      },
      {
        id: "edit.undo",
        label: "Undo",
        aliases: ["revert"],
        shortcut: "⌘Z",
        disabled: true,
        reason: "Nothing to undo",
      },
      {
        id: "app.settings",
        label: "Open Settings…",
        aliases: ["preferences", "plan", "plan/settings"],
        shortcut: "⌘,",
      },
      {
        id: "view.toggleMinimap",
        label: "Toggle minimap",
        aliases: ["minimap", "overview map"],
        shortcut: "⇧⌘M",
        top: true,
      },
    ],
    recents: [
      {
        path: "/Users/tester/work",
        name: "work",
        pathLabel: "/Users/tester/work",
      },
    ],
  };
}

test("empty query shows top actions then recents, never places", () => {
  const result = filterPalette("", fakeIndex());
  assert.deepEqual(
    result.groups.map((group) => group.id),
    ["actions", "recents"],
  );
  assert.deepEqual(
    result.groups[0].items.map((item) => item.id),
    ["file.open", "file.newFolder", "view.toggleMinimap"],
  );
  assert.equal(result.groups[1].items[0].type, "recent");
  assert.equal(
    flattenPaletteResults(result).some((item) => item.type === "place"),
    false,
  );
});

test("palette results group Places, Actions, Recents in order", () => {
  const result = filterPalette("w", fakeIndex());
  const ids = result.groups.map((group) => group.id);
  assert.deepEqual(ids, PALETTE_GROUP_ORDER.filter((id) => ids.includes(id)));
  assert.deepEqual(ids, ["places", "actions", "recents"]);
  assert.deepEqual(
    result.groups.map((group) => group.title),
    ids.map((id) => PALETTE_GROUP_TITLES[id]),
  );
});

test("palette filters places by deep file name and path", () => {
  const byName = filterPalette("target", fakeIndex());
  assert.equal(byName.groups[0].id, "places");
  assert.equal(byName.groups[0].items[0].path, "/root/Work/Deep/Level2/target.txt");
  assert.equal(byName.groups[0].items[0].type, "place");

  const byPath = filterPalette("Photos", fakeIndex());
  assert.equal(byPath.groups[0].items[0].name, "Photos");
});

test("palette filters actions by label and aliases", () => {
  const newFolder = filterPalette("new folder", fakeIndex());
  const actions = newFolder.groups.find((group) => group.id === "actions");
  assert.ok(actions);
  assert.equal(actions.items[0].id, "file.newFolder");

  const plan = filterPalette("plan", fakeIndex());
  const settingsItems = plan.groups
    .find((group) => group.id === "actions")
    ?.items.filter((item) => item.id === "app.settings");
  assert.equal(settingsItems?.length, 1);

  const minimap = filterPalette("mnm", fakeIndex());
  assert.equal(
    minimap.groups
      .find((group) => group.id === "actions")
      ?.items.some((item) => item.id === "view.toggleMinimap"),
    true,
  );
});

test("palette keeps disabled actions with their reason", () => {
  const result = filterPalette("rename", fakeIndex());
  const rename = flattenPaletteResults(result).find(
    (item) => item.id === "edit.rename",
  );
  assert.equal(rename?.disabled, true);
  assert.equal(rename?.reason, "Select a file or folder to rename");

  const undo = filterPalette("undo", fakeIndex());
  const undoItem = flattenPaletteResults(undo).find(
    (item) => item.id === "edit.undo",
  );
  assert.equal(undoItem?.disabled, true);
  assert.equal(undoItem?.reason, "Nothing to undo");
});

test("palette caps place results for large graphs", () => {
  const places = Array.from({ length: 200 }, (_, index) => ({
    path: `/root/item-${String(index).padStart(3, "0")}.txt`,
    name: `item-${String(index).padStart(3, "0")}.txt`,
    pathLabel: `item-${String(index).padStart(3, "0")}.txt`,
    kind: "file",
  }));
  const result = filterPalette("item", { places, actions: [], recents: [] });
  assert.equal(result.groups[0].items.length, PALETTE_MAX_PLACES);
});

test("palette finds no matches cleanly", () => {
  const result = filterPalette("zzzzzz", fakeIndex());
  assert.deepEqual(result, { groups: [], total: 0 });
});

/* -------------------------------------------------------------- minimap */

test("minimapTransform fits world bounds into the padded 168x108 map", () => {
  const transform = minimapTransform({ x: 0, y: 0, width: 1000, height: 500 });
  assert.equal(transform.width, MINIMAP_WIDTH);
  assert.equal(transform.height, MINIMAP_HEIGHT);
  const availableWidth = MINIMAP_WIDTH - MINIMAP_PADDING * 2;
  const availableHeight = MINIMAP_HEIGHT - MINIMAP_PADDING * 2;
  assert.ok(Math.abs(transform.scale - availableWidth / 1000) < 1e-9);
  assert.ok(transform.scale <= availableHeight / 500);
  assert.equal(transform.offsetX, MINIMAP_PADDING);
  assert.ok(Math.abs(transform.offsetY - (MINIMAP_PADDING + (availableHeight - 500 * transform.scale) / 2)) < 1e-9);

  const topLeft = worldPointToMinimap({ x: 0, y: 0 }, transform);
  assert.ok(Math.abs(topLeft.x - transform.offsetX) < 1e-9);
  assert.ok(Math.abs(topLeft.y - transform.offsetY) < 1e-9);
  const bottomRight = worldPointToMinimap({ x: 1000, y: 500 }, transform);
  assert.ok(bottomRight.x <= MINIMAP_WIDTH - MINIMAP_PADDING + 1e-9);
  assert.ok(bottomRight.y <= MINIMAP_HEIGHT - MINIMAP_PADDING + 1e-9);
});

test("minimapPointToWorld round-trips worldPointToMinimap", () => {
  const transform = minimapTransform({ x: 40, y: -20, width: 2000, height: 900 });
  for (const point of [
    { x: 40, y: -20 },
    { x: 640, y: 410 },
    { x: 2040, y: 880 },
  ]) {
    const mini = worldPointToMinimap(point, transform);
    const world = minimapPointToWorld(mini, transform);
    assert.ok(Math.abs(world.x - point.x) < 1e-6);
    assert.ok(Math.abs(world.y - point.y) < 1e-6);
  }
});

test("viewportWorldRect and minimapViewportRect map the camera view", () => {
  const viewportSize = { width: 800, height: 600 };
  const camera = { pan: { x: -100, y: -50 }, scale: 0.5 };
  assert.deepEqual(viewportWorldRect(camera, viewportSize), {
    x: 200,
    y: 100,
    width: 1600,
    height: 1200,
  });
  const transform = minimapTransform({ x: 0, y: 0, width: 2400, height: 1800 });
  const rect = minimapViewportRect(camera, viewportSize, transform);
  const expectedTopLeft = worldPointToMinimap({ x: 200, y: 100 }, transform);
  assert.ok(Math.abs(rect.x - expectedTopLeft.x) < 1e-9);
  assert.ok(Math.abs(rect.y - expectedTopLeft.y) < 1e-9);
  assert.ok(Math.abs(rect.width - 1600 * transform.scale) < 1e-9);
  assert.ok(Math.abs(rect.height - 1200 * transform.scale) < 1e-9);
});

test("minimap transform handles an empty graph without NaN", () => {
  const transform = minimapTransform({ x: 0, y: 0, width: 0, height: 0 });
  assert.ok(Number.isFinite(transform.scale));
  assert.ok(transform.scale > 0);
  const point = worldPointToMinimap({ x: 0, y: 0 }, transform);
  assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
});

test("panForWorldPoint centres a world point in the viewport", () => {
  const pan = panForWorldPoint({ x: 500, y: 250 }, 1, {
    width: 800,
    height: 600,
  });
  assert.deepEqual(pan, { x: -100, y: 50 });
});

test("clampMinimapPoint keeps drag targets inside the padded map", () => {
  const transform = minimapTransform({ x: 0, y: 0, width: 1000, height: 500 });
  assert.deepEqual(clampMinimapPoint({ x: -40, y: 400 }, transform), {
    x: MINIMAP_PADDING,
    y: MINIMAP_HEIGHT - MINIMAP_PADDING,
  });
});

/* ------------------------------------------------------------ registry */

const REQUIRED_ACTIONS = [
  "file.open",
  "file.reload",
  "view.fit",
  "view.fitSelection",
  "view.showFiles",
  "view.showHidden",
  "view.toggleMinimap",
  "file.newFolder",
  "edit.rename",
  "edit.trash",
  "edit.copyPath",
  "edit.reveal",
  "edit.undo",
  "edit.redo",
  "journal.open",
  "app.settings",
  "app.toggleTheme",
  "help.shortcuts",
  "view.commandPalette",
  "search.focus",
];

test("shortcut registry has unique ids and every required action", () => {
  const ids = REGISTRY.actions.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of REQUIRED_ACTIONS) {
    assert.ok(actionById(REGISTRY, id), `missing action ${id}`);
    assert.ok(actionById(REGISTRY, id).label.length > 0);
  }
});

test("palette action list is ordered and includes the required commands", () => {
  const actions = paletteActions(REGISTRY);
  const orders = actions.map((action) => action.paletteOrder);
  assert.deepEqual(orders, [...orders].sort((a, b) => a - b));
  const ids = new Set(actions.map((action) => action.id));
  for (const id of [
    "file.open",
    "file.reload",
    "view.fit",
    "view.fitSelection",
    "view.showFiles",
    "view.showHidden",
    "view.toggleMinimap",
    "file.newFolder",
    "edit.rename",
    "edit.trash",
    "edit.copyPath",
    "edit.reveal",
    "edit.undo",
    "edit.redo",
    "journal.open",
    "app.settings",
    "app.toggleTheme",
    "help.shortcuts",
  ]) {
    assert.equal(ids.has(id), true, `palette is missing ${id}`);
  }
  const settings = actionById(REGISTRY, "app.settings");
  assert.ok(settings.aliases.includes("plan"));
  assert.ok(settings.aliases.includes("plan/settings"));
});

test("accelerator formatting is platform-aware", () => {
  assert.equal(formatAccelerator("CmdOrCtrl+Shift+0", "macos"), "⇧⌘0");
  assert.equal(formatAccelerator("CmdOrCtrl+Shift+0", "linux"), "Ctrl+Shift+0");
  assert.equal(formatAccelerator("CmdOrCtrl+O", "macos"), "⌘O");
  assert.equal(formatAccelerator("CmdOrCtrl+,", "macos"), "⌘,");
  assert.equal(formatAccelerator("CmdOrCtrl+/", "macos"), "⌘/");
  const trash = actionById(REGISTRY, "edit.trash");
  assert.equal(acceleratorString(trash.accelerator, "macos"), "CmdOrCtrl+Backspace");
  assert.equal(acceleratorString(trash.accelerator, "windows"), "CmdOrCtrl+Delete");
  assert.equal(actionSheetKeys(trash, "macos"), "⌘⌫");
  assert.equal(actionSheetKeys(trash, "windows"), "Ctrl+Delete");
  assert.equal(
    actionSheetKeys(actionById(REGISTRY, "help.shortcuts"), "macos"),
    "⌘/ · ?",
  );
});

test("shortcut sheet has the five groups, menu labels, and gesture rows", () => {
  const sections = sheetSections(REGISTRY, "macos");
  assert.deepEqual(
    sections.map((section) => section.title),
    ["Navigation", "Selection", "Edit", "Search", "View"],
  );
  for (const section of sections) {
    assert.ok(section.rows.length > 0, `${section.title} should not be empty`);
  }
  const rows = sections.flatMap((section) => section.rows);
  const fit = rows.find((row) => row.id === "view.fit");
  assert.equal(fit.label, "Fit to View");
  assert.equal(fit.keys, "⌘0");
  const fitSelection = rows.find((row) => row.id === "view.fitSelection");
  assert.equal(fitSelection.keys, "⇧⌘0");
  const toggleMinimap = rows.find((row) => row.id === "view.toggleMinimap");
  assert.equal(toggleMinimap.keys, "⇧⌘M");
  const trash = rows.find((row) => row.id === "edit.trash");
  assert.equal(trash.label, "Move to Trash");
  assert.equal(trash.keys, "⌘⌫");
  // Every sheet action label is the native menu label from the registry.
  for (const row of rows.filter((entry) => entry.kind === "action")) {
    assert.equal(row.label, actionById(REGISTRY, row.id).label);
  }
  const edit = sections.find((section) => section.title === "Edit");
  const editRows = edit.rows.map((row) => row.id);
  assert.ok(editRows.includes("gesture.dragMove"));
  assert.ok(editRows.includes("gesture.dragCopy"));
  assert.ok(editRows.includes("gesture.renameEnter"));
  assert.equal(
    edit.rows.find((row) => row.id === "gesture.dragCopy").keys,
    "⌥-drag",
  );
});

function keyEvent(overrides) {
  return {
    key: "",
    code: "",
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
  };
}

test("keyboard resolution maps accelerators to action ids", () => {
  const cases = [
    [{ metaKey: true, key: "k", code: "KeyK" }, "view.commandPalette"],
    [{ metaKey: true, key: "o", code: "KeyO" }, "file.open"],
    [{ metaKey: true, key: "r", code: "KeyR" }, "file.reload"],
    [{ metaKey: true, key: "w", code: "KeyW" }, "file.close"],
    [{ metaKey: true, key: "n", code: "KeyN", shiftKey: true }, "file.newFolder"],
    [{ metaKey: true, key: "z", code: "KeyZ" }, "edit.undo"],
    [{ metaKey: true, key: "Z", code: "KeyZ", shiftKey: true }, "edit.redo"],
    [{ ctrlKey: true, key: "y", code: "KeyY" }, "edit.redo"],
    [{ key: "F2", code: "F2" }, "edit.rename"],
    [{ metaKey: true, key: "Backspace", code: "Backspace" }, "edit.trash"],
    [{ metaKey: true, key: "0", code: "Digit0" }, "view.fit"],
    [{ metaKey: true, key: ")", code: "Digit0", shiftKey: true }, "view.fitSelection"],
    [{ metaKey: true, key: "M", code: "KeyM", shiftKey: true }, "view.toggleMinimap"],
    [{ metaKey: true, key: "=", code: "Equal" }, "view.zoomIn"],
    [{ metaKey: true, key: "-", code: "Minus" }, "view.zoomOut"],
    [{ metaKey: true, key: ",", code: "Comma" }, "app.settings"],
    [{ metaKey: true, key: "f", code: "KeyF" }, "search.focus"],
    [{ metaKey: true, key: "i", code: "KeyI" }, "view.inspector"],
    [{ metaKey: true, key: "ArrowUp", code: "ArrowUp" }, "go.up"],
    [{ metaKey: true, key: "ArrowUp", code: "ArrowUp", shiftKey: true }, "go.root"],
    [{ metaKey: true, key: "/", code: "Slash" }, "help.shortcuts"],
    [{ key: "?", code: "Slash", shiftKey: true }, "help.shortcuts"],
  ];
  for (const [event, expected] of cases) {
    assert.equal(
      resolveActionForKey(REGISTRY, keyEvent(event), "macos"),
      expected,
      JSON.stringify(event),
    );
  }
});

test("accelerator matching enforces modifiers and platform key names", () => {
  assert.equal(
    matchesAccelerator(
      "CmdOrCtrl+Shift+M",
      keyEvent({ metaKey: true, key: "m", code: "KeyM" }),
    ),
    false,
  );
  assert.equal(
    matchesAccelerator(
      "CmdOrCtrl+Shift+M",
      keyEvent({ metaKey: true, key: "M", code: "KeyM", shiftKey: true }),
    ),
    true,
  );
  assert.equal(
    matchesAccelerator(
      "CmdOrCtrl+K",
      keyEvent({ ctrlKey: true, key: "k", code: "KeyK" }),
    ),
    true,
  );
  assert.equal(
    resolveActionForKey(
      REGISTRY,
      keyEvent({ metaKey: true, key: "m", code: "KeyM" }),
      "macos",
    ),
    null,
  );
});
