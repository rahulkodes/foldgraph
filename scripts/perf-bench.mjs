/**
 * Renderer performance benchmark (RKS-156).
 *
 * Serves the real `src/` modules to headless Chromium with an in-memory fake
 * Tauri bus, generates synthetic fixtures (500 / 1,000 / 2,000 / 10,000-node
 * trees, a 100-child folder, a 10-level chain, a 2,000-item listing), and
 * measures the budgets from the issue:
 *
 *   - root open → first contentful paint (1,000-node fixture)
 *   - expand/collapse a 100-child card (input → settled paint, Long Tasks)
 *   - steady pan/zoom rAF frame p50/p95/average fps/dropped
 *   - layout CPU time (pure `computeLayout`, 5,000-card tree)
 *   - JS heap and DOM element count after each scenario
 *
 * Usage:
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --all
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --ci
 *
 * `--all` (the default) runs every fixture. `--ci` (or CI=true without --all)
 * runs only the 500-node fixture with documented tolerant thresholds for
 * shared-runner variance. Results are printed as a table and written to
 * `perf-report.json` (gitignored).
 */

import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const playwrightModule = process.env.PLAYWRIGHT_MODULE || "playwright";
let chromium;
try {
  ({ chromium } = require(playwrightModule));
} catch (error) {
  console.error(
    `Could not load Playwright from "${playwrightModule}".\n` +
      "Set PLAYWRIGHT_MODULE to a node_modules/playwright directory and retry.\n" +
      `(${error.message})`,
  );
  process.exit(2);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(HERE, "..");
const SRC = path.resolve(HERE, "..", "src");
const REPORT_PATH = process.env.PERF_REPORT
  ? path.resolve(process.env.PERF_REPORT)
  : path.resolve(ROOT_DIR, "perf-report.json");

const args = process.argv.slice(2);
const CI_MODE =
  args.includes("--ci") || (Boolean(process.env.CI) && !args.includes("--all"));
const NO_FAIL = args.includes("--no-fail");
const ONLY = args.find((arg) => arg.startsWith("--only="))?.slice(7) ?? null;

/* ---------------------------------------------------------------- budgets */

/**
 * Local Apple-Silicon release-build budgets from RKS-156. Measurements here
 * run Chromium headless against real `src/` modules, which is a proxy for the
 * packaged WKWebView; the report records both the environment and the result.
 */
export const BUDGETS = Object.freeze({
  openMs: 250,
  expandMs: 80,
  longTaskMs: 50,
  panAvgFps: 55,
  panP95Ms: 18,
  layoutMs: 16,
  heapMb: 250,
  domElements: 6000,
  maxInstantiatedCards: 240,
  maxInstantiatedRows: 800,
});

/**
 * Shared macOS CI runners are slower and noisier than the local reference
 * machine. `--ci` runs only the 500-node fixture and relaxes latency/heap/fps
 * budgets by these documented factors, while keeping structural bounds (DOM
 * element count) strict.
 */
export const CI_TOLERANCE = Object.freeze({
  duration: 3,
  longTask: 2,
  fpsDivisor: 2,
  p95: 3,
  heap: 1.5,
});

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

const server = http.createServer((request, response) => {
  const url = new URL(request.url, "http://local");
  let rel = decodeURIComponent(url.pathname);
  if (rel === "/") rel = "/index.html";
  const file = path.join(SRC, rel);
  if (
    !file.startsWith(SRC) ||
    !fs.existsSync(file) ||
    fs.statSync(file).isDirectory()
  ) {
    response.writeHead(404).end("missing");
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
  });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

/* ------------------------------------------------------- in-page fixture */

/**
 * Injected before the app modules run. Builds the synthetic fixture in-memory
 * and installs the minimal Tauri command bus the renderer calls during open,
 * load-all, expansion, and search.
 */
function installPerfStub(spec) {
  const ROOT_PATH = spec.rootPath;
  const BASE = "1765000000";
  const now = Number(BASE);
  const dirs = {};

  function entry(kind, parentId, name) {
    const pathName = parentId ? `${parentId}/${name}` : `/${name}`;
    const node = {
      id: pathName,
      parentId,
      name,
      path: pathName,
      kind,
      isSymlink: false,
      isPackage: false,
      heavy: false,
      isHidden: false,
      hasChildren: kind === "folder" ? true : null,
      childCount: kind === "folder" ? 0 : null,
      size: kind === "file" ? 1024 : null,
      modifiedAt: now,
      error: null,
    };
    return node;
  }

  function add(parentId, node) {
    if (!dirs[parentId]) dirs[parentId] = [];
    dirs[parentId].push(node);
    if (node.kind === "folder" && !dirs[node.path]) dirs[node.path] = [];
    return node;
  }

  const rootName = spec.rootPath.slice(spec.rootPath.lastIndexOf("/") + 1);
  let manyPath = null;

  if (spec.kind === "flat") {
    const count = spec.count ?? 1000;
    const half = Math.floor(count / 2);
    for (let index = 0; index < count; index += 1) {
      const isFolder = index < half;
      const name = isFolder
        ? `folder-${String(index + 1).padStart(4, "0")}`
        : `file-${String(index + 1).padStart(4, "0")}.txt`;
      add(ROOT_PATH, entry(isFolder ? "folder" : "file", ROOT_PATH, name));
    }
  } else if (spec.kind === "tree") {
    const foldersTarget = spec.folders ?? 250;
    const filesTarget = spec.files ?? 250;
    const branching = spec.branching ?? 6;
    // Root is implicit; create folders breadth-first so the tree stays wide
    // and reasonably shallow like a real documents library.
    const folders = [{ path: ROOT_PATH }];
    let folderCursor = 0;
    let foldersCreated = 0;
    let folderIndex = 0;
    while (foldersCreated < foldersTarget) {
      const parent = folders[folderCursor];
      folderCursor += 1;
      let addedHere = 0;
      while (
        addedHere < branching &&
        foldersCreated < foldersTarget
      ) {
        folderIndex += 1;
        const name = `folder-${String(folderIndex).padStart(4, "0")}`;
        const node = add(
          parent.path,
          entry("folder", parent.path, name),
        );
        folders.push({ path: node.path });
        foldersCreated += 1;
        addedHere += 1;
      }
      if (addedHere === 0 && folderCursor >= folders.length) break;
    }
    // Attach files round-robin so most folders carry a row or two.
    for (let index = 0; index < filesTarget; index += 1) {
      const parent = folders[index % folders.length];
      add(
        parent.path,
        entry(
          "file",
          parent.path,
          `item-${String(index + 1).padStart(4, "0")}.txt`,
        ),
      );
    }
    // A unique deep target for search → reveal.
    const target = add(ROOT_PATH, entry("folder", ROOT_PATH, "Target"));
    const deep = add(target.path, entry("folder", target.path, "Deep"));
    add(deep.path, entry("file", deep.path, "needle.txt"));
    if (spec.include100) {
      const many = add(ROOT_PATH, entry("folder", ROOT_PATH, "Many"));
      manyPath = many.path;
      for (let index = 0; index < 100; index += 1) {
        add(
          many.path,
          entry(
            "file",
            many.path,
            `many-${String(index + 1).padStart(3, "0")}.txt`,
          ),
        );
      }
    }
  } else if (spec.kind === "hundred") {
    const many = add(ROOT_PATH, entry("folder", ROOT_PATH, "Many"));
    manyPath = many.path;
    add(ROOT_PATH, entry("file", ROOT_PATH, "readme.txt"));
    for (let index = 0; index < 100; index += 1) {
      add(
        many.path,
        entry(
          "file",
          many.path,
          `many-${String(index + 1).padStart(3, "0")}.txt`,
        ),
      );
    }
  } else if (spec.kind === "chain") {
    let parent = add(ROOT_PATH, entry("folder", ROOT_PATH, "level-1"));
    for (let level = 2; level <= 10; level += 1) {
      add(
        parent.path,
        entry(
          "file",
          parent.path,
          `note-${String(level).padStart(2, "0")}.txt`,
        ),
      );
      parent = add(
        parent.path,
        entry("folder", parent.path, `level-${level}`),
      );
    }
    add(parent.path, entry("file", parent.path, "leaf.txt"));
  } else if (spec.kind === "listing") {
    const listing = add(ROOT_PATH, entry("folder", ROOT_PATH, "Listing"));
    add(ROOT_PATH, entry("file", ROOT_PATH, "readme.txt"));
    for (let index = 0; index < 2000; index += 1) {
      add(
        listing.path,
        entry(
          "file",
          listing.path,
          `entry-${String(index + 1).padStart(4, "0")}.txt`,
        ),
      );
    }
  }

  // Finalize folder child counts.
  for (const nodes of Object.values(dirs)) {
    for (const node of nodes) {
      if (node.kind === "folder") {
        node.childCount = (dirs[node.path] ?? []).length;
        node.hasChildren = node.childCount > 0;
      }
    }
  }

  const rootNode = entry("folder", null, rootName);
  rootNode.path = ROOT_PATH;
  rootNode.id = ROOT_PATH;
  rootNode.hasChildren = true;
  rootNode.childCount = (dirs[ROOT_PATH] ?? []).length;
  const ROOT = {
    rootId: spec.rootId ?? "root-perf",
    path: ROOT_PATH,
    name: rootName,
    lastOpenedAt: now,
  };
  const settings = {
    defaultDepth: 10,
    focusDepth: 4,
    loadBatchSize: 10,
    showFiles: true,
    showHidden: false,
    confirmTrash: true,
    animations: true,
    minimapVisible: null,
    sortBy: "name",
    sortDir: "asc",
    density: "comfortable",
    firstRunComplete: true,
    tipsComplete: true,
    reopenLastRoot: false,
  };
  let currentNode = spec.startWelcome ? null : { ...ROOT };
  let nodeDetailsCalls = 0;
  const calls = { invoke: [], lists: [], searches: [] };
  const ICONS = {
    folder: `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24"><path d="M2 6.5A2.5 2.5 0 0 1 4.5 4h4.4l2.1 2.5h8A2.5 2.5 0 0 1 21.5 9v8.5A2.5 2.5 0 0 1 19 20H4.5A2.5 2.5 0 0 1 2 17.5Z" fill="#3B99FC"/></svg>')}`,
    file: `data:image/svg+xml;charset=utf-8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24"><path d="M5 2.5h8.5L19 8v13.5H5Z" fill="#E8E8ED" stroke="#8E8E93"/></svg>')}`,
  };
  const folderPaths = new Set(
    Object.values(dirs)
      .flat()
      .filter((node) => node.kind === "folder")
      .map((node) => node.path),
  );
  folderPaths.add(ROOT_PATH);

  function searchTree(query, showFiles, showHidden) {
    const needle = String(query ?? "").trim().toLowerCase();
    const matches = [];
    let truncated = false;
    if (!needle) return { matches, truncated, skipped: 0 };
    const queue = [ROOT_PATH];
    while (queue.length > 0) {
      const dir = queue.shift();
      for (const node of dirs[dir] ?? []) {
        if (node.isHidden && !showHidden) continue;
        if (
          (showFiles || node.kind === "folder") &&
          node.name.toLowerCase().includes(needle)
        ) {
          if (matches.length >= 500) {
            truncated = true;
            queue.length = 0;
            break;
          }
          matches.push({
            path: node.path,
            parentId: node.parentId,
            name: node.name,
            kind: node.kind,
            isSymlink: false,
            isPackage: false,
            isHidden: false,
          });
        }
        if (node.kind === "folder") queue.push(node.path);
      }
    }
    return { matches, truncated, skipped: 0 };
  }

  async function invoke(command, args = {}) {
    calls.invoke.push(command);
    switch (command) {
      case "app_info":
        return { name: "FoldGraph", version: "0.1.0" };
      case "current_root":
        return currentNode;
      case "recents":
        return [ROOT];
      case "app_settings":
        return { ...settings };
      case "update_settings":
        Object.assign(settings, args.patch ?? {});
        return { ...settings };
      case "list_children": {
        calls.lists.push(args.dir);
        const nodes = dirs[args.dir];
        if (!nodes) throw new Error(`list_children: unknown dir: ${args.dir}`);
        return { nodes, total: nodes.length, truncated: false };
      }
      case "search_tree":
        calls.searches.push(args.query);
        return searchTree(args.query, args.showFiles, args.showHidden);
      case "node_details":
        nodeDetailsCalls += 1;
        return {
          permissions: "rw-r--r--",
          symlinkTarget: null,
          size: 1024,
          modifiedAt: now,
        };
      case "get_icon":
        return folderPaths.has(args.path) ? ICONS.folder : ICONS.file;
      case "watch_dirs":
      case "set_menu_state":
      case "set_root_automation":
        return null;
      case "permission_hint":
        return null;
      case "root_settings":
        return {
          rootId: args.rootId,
          path: ROOT_PATH,
          automationEnabled: false,
        };
      case "pick_folder":
        return spec.startWelcome ? { ...ROOT } : null;
      case "close_root":
        currentNode = null;
        return null;
      case "reveal":
      case "open_path":
      case "stop_plan":
      case "reset_recents":
        return null;
      default:
        throw new Error(`perf-bench: unexpected command: ${command}`);
    }
  }

  window.__TAURI__ = {
    core: { invoke },
    event: {
      listen: async () => () => {},
    },
  };
  window.__PERF_BENCH__ = {
    rootPath: ROOT_PATH,
    manyPath,
    nodeCount: Object.values(dirs).reduce((sum, nodes) => sum + nodes.length, 1),
    dirs,
    calls,
    settings,
  };
  // Navigation-relative start marker for open → first-content timing.
  window.__BENCH_START__ = performance.now();
  // Record the navigation-relative time the root card is actually painted
  // (observed in-page so Playwright protocol polling latency is excluded).
  window.__FIRST_CONTENT_MS__ = null;
  const watchFirstContent = () => {
    const rootCard = [...document.querySelectorAll(".dir-group")].find(
      (element) => element.dataset.path === ROOT_PATH,
    );
    if (rootCard && rootCard.querySelectorAll(".file-row").length > 0) {
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (window.__FIRST_CONTENT_MS__ == null) {
            window.__FIRST_CONTENT_MS__ = performance.now();
          }
        }),
      );
      return;
    }
    requestAnimationFrame(watchFirstContent);
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watchFirstContent, {
      once: true,
    });
  } else {
    watchFirstContent();
  }
}

/* ------------------------------------------------------------- page tests */

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index];
}

function summarizeFrames(intervals) {
  const clean = intervals.filter((value) => Number.isFinite(value) && value > 0);
  if (clean.length === 0) {
    return { frames: 0, p50: 0, p95: 0, average: 0, avgFps: 0, dropped: 0 };
  }
  const sorted = [...clean].sort((a, b) => a - b);
  const mean = clean.reduce((sum, value) => sum + value, 0) / clean.length;
  const nominal = 1000 / 60;
  const dropped = clean.reduce(
    (sum, value) => sum + Math.max(0, Math.round(value / nominal) - 1),
    0,
  );
  return {
    frames: clean.length,
    p50: Number(percentile(sorted, 50).toFixed(2)),
    p95: Number(percentile(sorted, 95).toFixed(2)),
    average: Number(mean.toFixed(2)),
    avgFps: Number((1000 / mean).toFixed(1)),
    dropped,
  };
}

const PAGE_SIZE = { width: 1600, height: 1000 };
const PAGE_DPR = 1;

async function newPerfPage(browser, spec, { suffix = "" } = {}) {
  const page = await browser.newPage({
    viewport: PAGE_SIZE,
    deviceScaleFactor: PAGE_DPR,
  });
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.addInitScript(installPerfStub, spec);
  await page.goto(`http://127.0.0.1:${port}/index.html${suffix}`);
  try {
    await page.waitForSelector(`.dir-group[data-path="${spec.rootPath}"]`, {
      timeout: 30000,
    });
  } catch (error) {
    console.error("boot errors:", errors);
    console.error(
      "body:",
      await page.evaluate(() => document.body.innerText.slice(0, 500)),
    );
    throw error;
  }
  const firstContentMs = await page.evaluate(async () => {
    if (Number.isFinite(window.__FIRST_CONTENT_MS__)) {
      return window.__FIRST_CONTENT_MS__;
    }
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    return window.__FIRST_CONTENT_MS__ ?? performance.now();
  });
  await page.waitForTimeout(420);
  return { page, errors, firstContentMs };
}

async function waitFrames(page, count = 2) {
  await page.evaluate(
    (frames) =>
      new Promise((resolve) => {
        let left = frames;
        const tick = () => {
          left -= 1;
          if (left <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    count,
  );
}

async function snapshot(page) {
  return page.evaluate(() => {
    const stats = window.foldgraph?.graph?.getPerfStats?.() ?? null;
    const heap = performance.memory
      ? Math.round((performance.memory.usedJSHeapSize / (1024 * 1024)) * 10) / 10
      : null;
    return {
      stats,
      nodeCount: window.__PERF_BENCH__?.nodeCount ?? null,
      heapMb: heap,
      domElements: document.getElementsByTagName("*").length,
      graphElements: document.querySelectorAll(
        "#groups-layer *, #edge-layer *",
      ).length,
      cards: document.querySelectorAll(".dir-group").length,
      rows: document.querySelectorAll(".file-row").length,
      edges: document.querySelectorAll("#edge-layer .edge").length,
    };
  });
}

async function measureLayout5000(page) {
  const samples = await page.evaluate(async () => {
    const { computeLayout } = await import("/graph.js");
    const makeNode = (p, kind) => ({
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
    });
    const makeRow = (p, kind) => ({ node: makeNode(p, kind), expanded: false });
    const makeGroup = (p, depth, rows, children = []) => ({
      path: p,
      node: makeNode(p, "folder"),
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
    });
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
          makeGroup(leafPath, 2, [makeRow(`${leafPath}/note.txt`, "file")]),
        );
        leafRows.push(makeRow(leafPath, "folder"));
      }
      rootChildren.push(makeGroup(childPath, 1, leafRows, leafGroups));
      rootRows.push(makeRow(childPath, "folder"));
    }
    const tree = makeGroup("/perf", 0, rootRows, rootChildren);
    for (let warm = 0; warm < 3; warm += 1) {
      computeLayout(tree, null, { viewport: { width: 1280, height: 800 } });
    }
    const times = [];
    let groups = 0;
    for (let attempt = 0; attempt < 7; attempt += 1) {
      const start = performance.now();
      const layout = computeLayout(tree, null, {
        viewport: { width: 1280, height: 800 },
      });
      times.push(performance.now() - start);
      groups = layout.groups.length;
    }
    times.sort((a, b) => a - b);
    return { median: times[Math.floor(times.length / 2)], groups, times };
  });
  return {
    layout5000Ms: Number(samples.median.toFixed(2)),
    layout5000Groups: samples.groups,
  };
}

async function measurePanZoom(page, { frames = 120, wheel = true } = {}) {
  const raw = await page.evaluate(
    async ({ totalFrames, useWheel }) => {
      const viewport = document.getElementById("viewport");
      const rect = viewport.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      viewport.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 77,
          clientX: cx,
          clientY: cy,
        }),
      );
      const intervals = [];
      const work = [];
      await new Promise((resolve) => {
        const warmup = 15;
        const limit = warmup + totalFrames;
        let last = 0;
        let index = 0;
        const step = (now) => {
          if (last) intervals.push(now - last);
          last = now;
          if (index >= limit) {
            resolve();
            return;
          }
          const start = performance.now();
          const phase = index - warmup;
          if (phase < 0) {
            // Warm up the paint loop without moving the camera.
          } else if (!useWheel || phase % 60 < 35) {
            viewport.dispatchEvent(
              new PointerEvent("pointermove", {
                bubbles: true,
                cancelable: true,
                pointerId: 77,
                clientX: cx + Math.sin(index / 5) * 220,
                clientY: cy + Math.cos(index / 6) * 130,
              }),
            );
          } else {
            viewport.dispatchEvent(
              new WheelEvent("wheel", {
                bubbles: true,
                cancelable: true,
                ctrlKey: true,
                deltaY: index % 2 === 0 ? 18 : -18,
                clientX: cx,
                clientY: cy,
              }),
            );
          }
          work.push(performance.now() - start);
          index += 1;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      viewport.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          cancelable: true,
          button: 0,
          pointerId: 77,
          clientX: cx,
          clientY: cy,
        }),
      );
      // Drop warmup intervals and the final settling frame.
      const measured = intervals.slice(15, 15 + totalFrames);
      return { intervals: measured, work };
    },
    { totalFrames: frames, useWheel: wheel },
  );
  const framesSummary = summarizeFrames(raw.intervals);
  const sortedWork = [...raw.work].slice(15).sort((a, b) => a - b);
  return {
    ...framesSummary,
    workP95: Number(percentile(sortedWork, 95).toFixed(2)),
  };
}

async function measureWheelFit(page) {
  return page.evaluate(async () => {
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));
    // Wheel zoom in, then out, then use Fit and measure time until the camera
    // reports its final fitted transform (one camera tween).
    for (let step = 0; step < 4; step += 1) {
      viewport.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: -40,
          clientX: cx,
          clientY: cy,
        }),
      );
      await frame();
    }
    const graph = window.foldgraph.graph;
    const before = graph.getCamera();
    const fitStart = performance.now();
    graph.fit({ animate: false });
    await frame();
    await frame();
    const after = graph.getCamera();
    return {
      wheelFitMs: Number((performance.now() - fitStart).toFixed(2)),
      cameraMoved: before.pan.x !== after.pan.x || before.scale !== after.scale,
      scale: after.scale,
    };
  });
}

async function measureSearchReveal(page, query) {
  return page.evaluate(async (needle) => {
    const input = document.getElementById("search-input");
    let t0 = 0;
    const onInput = () => {
      t0 = performance.now();
    };
    input.addEventListener("input", onInput, { capture: true });
    input.value = needle;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return new Promise((resolve, reject) => {
      const started = performance.now();
      const check = () => {
        const current = document.querySelector(".is-search-current");
        const ready =
          Boolean(current) &&
          window.foldgraph.store.state.searchReady &&
          window.foldgraph.store.state.searchResults.length > 0;
        if (ready) {
          requestAnimationFrame(() =>
            requestAnimationFrame(() => resolve(current.dataset.path ?? null)),
          );
          return;
        }
        if (performance.now() - started > 15000) {
          reject(new Error("search reveal timed out"));
          return;
        }
        setTimeout(check, 16);
      };
      check();
    }).then((matchedPath) => {
      input.removeEventListener("input", onInput, true);
      return {
        searchRevealMs: Number((performance.now() - t0).toFixed(2)),
        matchedPath,
        currentPath:
          document.querySelector(".is-search-current")?.dataset.path ?? null,
      };
    });
  }, query);
}

async function measureOverviewPan(page) {
  // Zoom out to the 0.25× floor (the worst case: the viewport window overlaps
  // thousands of cards), then measure pan frames with the caps enforced.
  await page.evaluate(async () => {
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(() => resolve()));
    for (let step = 0; step < 24; step += 1) {
      if (window.foldgraph.graph.getZoom() <= 0.2501) break;
      viewport.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          deltaY: 60,
          clientX: cx,
          clientY: cy,
        }),
      );
      await frame();
    }
    await frame();
  });
  const result = await measurePanZoom(page, { frames: 120, wheel: false });
  const zoom = await page.evaluate(() => window.foldgraph.graph.getZoom());
  return { ...result, zoom };
}

async function runTreeScenario(browser, spec, name) {
  const { page, errors, firstContentMs } = await newPerfPage(browser, spec);
  const openSnapshot = await snapshot(page);
  const openRootMs = firstContentMs;

  // Load every level through the real progressive-load control.
  const loadAllStart = await page.evaluate(() => performance.now());
  await page.evaluate(() => {
    document.getElementById("btn-load-all")?.click();
  });
  await page.waitForFunction(
    () => document.getElementById("btn-load-all")?.disabled === true,
    undefined,
    { timeout: 120000 },
  );
  await page.waitForTimeout(120);
  await waitFrames(page, 2);
  const loadAllMs = await page.evaluate(
    (start) => Number((performance.now() - start).toFixed(1)),
    loadAllStart,
  );
  await page.evaluate(() => window.foldgraph.graph.fit({ animate: false }));
  await waitFrames(page, 2);
  const loadedSnapshot = await snapshot(page);
  const layout5000 = name === "tree1000" ? await measureLayout5000(page) : null;

  const panZoom = await measurePanZoom(page);
  await page.evaluate(() => window.foldgraph.graph.fit({ animate: false }));
  await waitFrames(page, 1);
  const afterPanSnapshot = await snapshot(page);
  let overviewPanZoom = null;
  let afterOverviewSnapshot = null;
  if (name === "tree10000") {
    overviewPanZoom = await measureOverviewPan(page);
    await waitFrames(page, 1);
    afterOverviewSnapshot = await snapshot(page);
    await page.evaluate(() => window.foldgraph.graph.fit({ animate: false }));
    await waitFrames(page, 1);
  }
  const wheelFit = await measureWheelFit(page);

  const search = await measureSearchReveal(page, "needle");
  const afterSearchSnapshot = await snapshot(page);
  const consoleErrors = errors.slice();
  await page.close();
  return {
    name,
    fixture: {
      kind: spec.kind,
      nodes: loadedSnapshot.nodeCount,
      folders: spec.folders ?? null,
      files: spec.files ?? null,
      include100: Boolean(spec.include100),
    },
    openRootMs: Number(openRootMs.toFixed(1)),
    loadAllMs,
    layoutMs: loadedSnapshot.stats?.layoutMs ?? null,
    layout5000Ms: layout5000?.layout5000Ms ?? null,
    layout5000Groups: layout5000?.layout5000Groups ?? null,
    panZoom,
    overviewPanZoom,
    wheelFit,
    search,
    snapshots: {
      open: openSnapshot,
      loaded: loadedSnapshot,
      afterPan: afterPanSnapshot,
      afterOverview: afterOverviewSnapshot,
      afterSearch: afterSearchSnapshot,
    },
    consoleErrors,
  };
}

async function runHundredScenario(browser) {
  const spec = {
    kind: "hundred",
    rootPath: "/Users/bench/hundred",
    rootId: "root-hundred",
  };
  const { page, errors, firstContentMs } = await newPerfPage(browser, spec);
  await page.evaluate(() => {
    window.__benchLongTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__benchLongTasks.push({
            start: entry.startTime,
            duration: entry.duration,
          });
        }
      }).observe({ entryTypes: ["longtask"] });
    } catch {
      // Long Tasks API is unavailable on some engines.
    }
    window.__benchT0 = 0;
    window.__benchResult = null;
  });
  const manyPath = await page.evaluate(() => window.__PERF_BENCH__.manyPath);

  // In-page watcher: the click-capture timestamp and the settled-paint frame
  // are both recorded on the page clock so Playwright protocol round-trips do
  // not inflate the interaction latency.
  const armHundredWatch = async (phase) => {
    await page.evaluate(({ phase: watchPhase }) => {
      window.__benchResult = null;
      const targetPath = window.__PERF_BENCH__.manyPath;
      const ready = () => {
        const card = document.querySelector(
          `.dir-group[data-path="${targetPath}"]`,
        );
        return watchPhase === "expand"
          ? Boolean(card && card.querySelectorAll(".file-row").length > 0)
          : !card;
      };
      const onClick = (event) => {
        const row = event.target.closest?.(".file-row");
        if (!row || row.dataset.path !== targetPath) return;
        const t0 = performance.now();
        window.__benchT0 = t0;
        const check = () => {
          if (performance.now() - t0 > 5000) {
            window.__benchResult = { t0, error: "timeout" };
            return;
          }
          if (!ready()) {
            requestAnimationFrame(check);
            return;
          }
          const card = document.querySelector(
            `.dir-group[data-path="${targetPath}"]`,
          );
          const rows = card ? card.querySelectorAll(".file-row").length : 0;
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              window.__benchResult = {
                t0,
                settledMs: Number((performance.now() - t0).toFixed(2)),
                rows,
              };
            }),
          );
        };
        requestAnimationFrame(check);
      };
      document
        .getElementById("groups-layer")
        .addEventListener("click", onClick, { capture: true, once: true });
    }, { phase });
  };
  const readHundredResult = async () => {
    await page.waitForFunction(
      () => window.__benchResult && (window.__benchResult.settledMs !== undefined || window.__benchResult.error),
      undefined,
      { timeout: 7000 },
    );
    return page.evaluate(() => {
      const result = window.__benchResult;
      window.__benchResult = null;
      return result;
    });
  };

  // Expand by clicking the Many row (real pointer + click path).
  await armHundredWatch("expand");
  await page.click(`.file-row[data-path="${manyPath}"]`);
  const expand = await readHundredResult();
  if (expand.error) throw new Error(`expand ${expand.error}`);
  // Let the 180 ms FLIP animation finish and collect Long Tasks over it.
  await page.waitForTimeout(260);
  const expandSnapshot = await snapshot(page);
  const expandSettle = await page.evaluate(() => {
    const start = window.__benchT0;
    const end = performance.now();
    // Only tasks overlapping the interaction/animation window belong to this
    // measurement; ignore unrelated work before the click was dispatched.
    const tasks = (window.__benchLongTasks ?? []).filter(
      (entry) => entry.start >= start - 5 && entry.start <= end,
    );
    return {
      maxLongTaskMs: tasks.reduce(
        (max, entry) => Math.max(max, entry.duration),
        0,
      ),
      longTasks: tasks.filter((entry) => entry.duration > 50).length,
      longTaskDetails: tasks,
      flipSettleMs: Number((performance.now() - start).toFixed(2)),
    };
  });

  // Collapse again.
  await page.evaluate(() => {
    window.__benchLongTasks = [];
    window.__benchT0 = 0;
  });
  await armHundredWatch("collapse");
  await page.click(`.file-row[data-path="${manyPath}"]`);
  const collapse = await readHundredResult();
  if (collapse.error) throw new Error(`collapse ${collapse.error}`);
  await page.waitForTimeout(260);
  const collapseStableSnapshot = await snapshot(page);
  const collapseSettle = await page.evaluate(() => {
    const start = window.__benchT0;
    const end = performance.now();
    const tasks = (window.__benchLongTasks ?? []).filter(
      (entry) => entry.start >= start - 5 && entry.start <= end,
    );
    return {
      maxLongTaskMs: tasks.reduce(
        (max, entry) => Math.max(max, entry.duration),
        0,
      ),
      longTasks: tasks.filter((entry) => entry.duration > 50).length,
      longTaskDetails: tasks,
    };
  });
  const consoleErrors = errors.slice();
  await page.close();
  return {
    name: "hundred",
    fixture: { kind: spec.kind, nodes: expandSnapshot.nodeCount },
    openRootMs: Number(firstContentMs.toFixed(1)),
    expand: { ...expand, ...expandSettle },
    collapse: { ...collapse, ...collapseSettle },
    snapshot: expandSnapshot,
    afterCollapse: collapseStableSnapshot,
    consoleErrors,
  };
}

async function runChainScenario(browser) {
  const spec = {
    kind: "chain",
    rootPath: "/Users/bench/chain",
    rootId: "root-chain",
  };
  const { page, errors, firstContentMs } = await newPerfPage(browser, spec);
  await page.evaluate(() => {
    document.getElementById("btn-load-all")?.click();
  });
  await page.waitForFunction(
    () => document.getElementById("btn-load-all")?.disabled === true,
    undefined,
    { timeout: 30000 },
  );
  await page.waitForTimeout(120);
  await waitFrames(page, 2);
  const loaded = await snapshot(page);
  const search = await measureSearchReveal(page, "leaf.txt");
  const after = await snapshot(page);
  const consoleErrors = errors.slice();
  await page.close();
  return {
    name: "chain",
    fixture: { kind: spec.kind, nodes: loaded.nodeCount },
    openRootMs: Number(firstContentMs.toFixed(1)),
    layoutMs: loaded.stats?.layoutMs ?? null,
    cards: loaded.stats?.totalCards ?? null,
    search,
    snapshot: after,
    consoleErrors,
  };
}

async function runListingScenario(browser) {
  const spec = {
    kind: "listing",
    rootPath: "/Users/bench/listing",
    rootId: "root-listing",
  };
  const { page, errors, firstContentMs } = await newPerfPage(browser, spec);
  const listingPath = "/Users/bench/listing/Listing";
  await page.click(`.file-row[data-path="${listingPath}"]`);
  const expand = await page.evaluate(async (path) => {
    const started = performance.now();
    let card = null;
    while (true) {
      card = document.querySelector(`.dir-group[data-path="${path}"]`);
      if (card && card.querySelectorAll(".file-row").length > 0) break;
      if (performance.now() - started > 10000) throw new Error("listing expand timed out");
      await new Promise((resolve) => setTimeout(resolve, 4));
    }
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    return {
      expandMs: Number((performance.now() - started).toFixed(2)),
      renderedRows: card.querySelectorAll(".file-row").length,
    };
  }, listingPath);
  const snapshotExpanded = await snapshot(page);
  const panZoom = await measurePanZoom(page, { frames: 60 });
  const consoleErrors = errors.slice();
  await page.close();
  return {
    name: "listing",
    fixture: { kind: spec.kind, nodes: snapshotExpanded.nodeCount },
    openRootMs: Number(firstContentMs.toFixed(1)),
    ...expand,
    panZoom,
    snapshot: snapshotExpanded,
    consoleErrors,
  };
}

async function runFlatOpenScenario(browser) {
  const spec = {
    kind: "flat",
    count: 1000,
    startWelcome: true,
    rootPath: "/Users/bench/open1000",
    rootId: "root-open1000",
  };
  const page = await browser.newPage({
    viewport: PAGE_SIZE,
    deviceScaleFactor: PAGE_DPR,
  });
  const errors = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  await page.addInitScript(installPerfStub, spec);
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForSelector("#btn-open-welcome", { timeout: 15000 });
  await page.evaluate((rootPath) => {
    window.__OPEN_ROOT_RESULT__ = null;
    window.__OPEN_ROOT_T0__ = 0;
    const startWatch = () => {
      const card = [...document.querySelectorAll(".dir-group")].find(
        (element) => element.dataset.path === rootPath,
      );
      if (card && card.querySelectorAll(".file-row").length > 0) {
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            window.__OPEN_ROOT_RESULT__ = Number(
              (performance.now() - window.__OPEN_ROOT_T0__).toFixed(2),
            );
          }),
        );
        return;
      }
      requestAnimationFrame(startWatch);
    };
    document.getElementById("btn-open-welcome").addEventListener(
      "click",
      () => {
        window.__OPEN_ROOT_T0__ = performance.now();
        requestAnimationFrame(startWatch);
      },
      { capture: true, once: true },
    );
  }, spec.rootPath);
  await page.click("#btn-open-welcome");
  await page.waitForFunction(
    () => window.__OPEN_ROOT_RESULT__ !== null,
    undefined,
    { timeout: 15000 },
  );
  const openRootMs = await page.evaluate(() => window.__OPEN_ROOT_RESULT__);
  const snap = await snapshot(page);
  const consoleErrors = errors.slice();
  await page.close();
  return {
    name: "open1000",
    fixture: { kind: spec.kind, nodes: snap.nodeCount },
    openRootMs: Number(openRootMs.toFixed(1)),
    snapshot: snap,
    consoleErrors,
  };
}

/* ------------------------------------------------------------------ checks */

function buildChecks(report) {
  const ci = report.meta?.mode === "ci";
  const tol = CI_TOLERANCE;
  const duration = (value) => (ci ? value * tol.duration : value);
  const longTaskLimit = ci
    ? BUDGETS.longTaskMs * tol.longTask
    : BUDGETS.longTaskMs;
  const fpsMin = ci
    ? Math.max(20, BUDGETS.panAvgFps / tol.fpsDivisor)
    : BUDGETS.panAvgFps;
  const p95Max = ci ? BUDGETS.panP95Ms * tol.p95 : BUDGETS.panP95Ms;
  const heapMax = ci ? BUDGETS.heapMb * tol.heap : BUDGETS.heapMb;

  const checks = [];
  const add = (id, actual, target, pass, note = "") => {
    checks.push({ id, actual, target, pass: Boolean(pass), note });
  };
  const f = report.fixtures;
  if (f.open1000) {
    add(
      "open-root-1000 first content < budget",
      f.open1000.openRootMs,
      duration(BUDGETS.openMs),
      f.open1000.openRootMs < duration(BUDGETS.openMs),
      "ms",
    );
  }
  const treeNames = ["tree500", "tree1000", "tree2000", "tree10000"];
  for (const treeName of treeNames) {
    const tree = f[treeName];
    if (!tree) continue;
    const pan = tree.panZoom;
    add(
      `${treeName} steady pan/zoom avg fps ≥`,
      pan.avgFps,
      fpsMin,
      pan.avgFps >= fpsMin,
      "fps",
    );
    add(
      `${treeName} steady pan/zoom p95 <`,
      pan.p95,
      p95Max,
      pan.p95 < p95Max,
      "ms",
    );
    if (tree.layout5000Ms != null) {
      add(
        "layout 5,000 cards median <",
        tree.layout5000Ms,
        duration(BUDGETS.layoutMs),
        tree.layout5000Ms < duration(BUDGETS.layoutMs),
        "ms",
      );
    }
    const loaded = tree.snapshots.loaded;
    add(
      `${treeName} DOM elements <`,
      loaded.domElements,
      BUDGETS.domElements,
      loaded.domElements < BUDGETS.domElements,
      "elements",
    );
    if (loaded.stats) {
      add(
        `${treeName} instantiated cards ≤`,
        loaded.stats.instantiatedCards,
        BUDGETS.maxInstantiatedCards,
        loaded.stats.instantiatedCards <= BUDGETS.maxInstantiatedCards,
        "cards",
      );
      add(
        `${treeName} instantiated rows ≤`,
        loaded.stats.instantiatedRows,
        BUDGETS.maxInstantiatedRows,
        loaded.stats.instantiatedRows <= BUDGETS.maxInstantiatedRows,
        "rows",
      );
      add(
        `${treeName} heap <`,
        loaded.heapMb ?? 0,
        heapMax,
        loaded.heapMb == null || loaded.heapMb < heapMax,
        "MB",
      );
    }
    if (tree.overviewPanZoom) {
      const overview = tree.overviewPanZoom;
      add(
        `${treeName} overview pan avg fps ≥`,
        overview.avgFps,
        fpsMin,
        overview.avgFps >= fpsMin,
        "fps",
      );
      add(
        `${treeName} overview pan p95 <`,
        overview.p95,
        p95Max,
        overview.p95 < p95Max,
        "ms",
      );
      if (tree.snapshots.afterOverview) {
        const afterOverview = tree.snapshots.afterOverview;
        add(
          `${treeName} overview DOM elements <`,
          afterOverview.domElements,
          BUDGETS.domElements,
          afterOverview.domElements < BUDGETS.domElements,
          "elements",
        );
        if (afterOverview.stats) {
          add(
            `${treeName} overview instantiated cards ≤`,
            afterOverview.stats.instantiatedCards,
            BUDGETS.maxInstantiatedCards,
            afterOverview.stats.instantiatedCards <=
              BUDGETS.maxInstantiatedCards,
            "cards",
          );
          add(
            `${treeName} overview instantiated rows ≤`,
            afterOverview.stats.instantiatedRows,
            BUDGETS.maxInstantiatedRows,
            afterOverview.stats.instantiatedRows <= BUDGETS.maxInstantiatedRows,
            "rows",
          );
        }
      }
    }
  }
  if (f.hundred) {
    add(
      "expand 100-child card settled paint <",
      f.hundred.expand.settledMs,
      duration(BUDGETS.expandMs),
      f.hundred.expand.settledMs < duration(BUDGETS.expandMs),
      "ms",
    );
    add(
      "collapse 100-child card settled paint <",
      f.hundred.collapse.settledMs,
      duration(BUDGETS.expandMs),
      f.hundred.collapse.settledMs < duration(BUDGETS.expandMs),
      "ms",
    );
    const maxTask = Math.max(
      f.hundred.expand.maxLongTaskMs ?? 0,
      f.hundred.collapse.maxLongTaskMs ?? 0,
    );
    add(
      "100-child expand/collapse max long task ≤",
      Number(maxTask.toFixed(1)),
      longTaskLimit,
      maxTask <= longTaskLimit,
      "ms",
    );
  }
  if (f.listing) {
    add(
      "2,000-item listing DOM elements <",
      f.listing.snapshot.domElements,
      BUDGETS.domElements,
      f.listing.snapshot.domElements < BUDGETS.domElements,
      "elements",
    );
    if (f.listing.snapshot.stats) {
      add(
        "2,000-item listing instantiated rows ≤",
        f.listing.snapshot.stats.instantiatedRows,
        BUDGETS.maxInstantiatedRows,
        f.listing.snapshot.stats.instantiatedRows <=
          BUDGETS.maxInstantiatedRows,
        "rows",
      );
    }
  }
  return checks;
}

/* -------------------------------------------------------------------- main */

const launchOptions = { args: ["--enable-precise-memory-info"] };

const fixtures = {};
const startedAt = new Date().toISOString();
const packages = [];

if (!CI_MODE) {
  packages.push(
    {
      key: "open1000",
      run: (browser) => runFlatOpenScenario(browser),
    },
    {
      key: "tree500",
      run: (browser) =>
        runTreeScenario(
          browser,
          {
            kind: "tree",
            folders: 198,
            files: 198,
            branching: 5,
            include100: true,
            rootPath: "/Users/bench/tree500",
            rootId: "root-tree500",
          },
          "tree500",
        ),
    },
    {
      key: "tree2000",
      run: (browser) =>
        runTreeScenario(
          browser,
          {
            kind: "tree",
            folders: 998,
            files: 998,
            branching: 6,
            rootPath: "/Users/bench/tree2000",
            rootId: "root-tree2000",
          },
          "tree2000",
        ),
    },
    {
      key: "tree10000",
      run: (browser) =>
        runTreeScenario(
          browser,
          {
            kind: "tree",
            folders: 4998,
            files: 4998,
            branching: 6,
            rootPath: "/Users/bench/tree10000",
            rootId: "root-tree10000",
          },
          "tree10000",
        ),
    },
    {
      key: "tree1000",
      run: (browser) =>
        runTreeScenario(
          browser,
          {
            kind: "tree",
            folders: 498,
            files: 498,
            branching: 6,
            rootPath: "/Users/bench/tree1000",
            rootId: "root-tree1000",
          },
          "tree1000",
        ),
    },
    {
      key: "hundred",
      run: (browser) => runHundredScenario(browser),
    },
    {
      key: "chain",
      run: (browser) => runChainScenario(browser),
    },
    {
      key: "listing",
      run: (browser) => runListingScenario(browser),
    },
  );
  // Keep the measured order readable in the console and report.
  packages.splice(
    1,
    0,
    packages.splice(
      packages.findIndex((entry) => entry.key === "tree1000"),
      1,
    )[0],
  );
} else {
  packages.push({
    key: "tree500",
    run: (browser) =>
      runTreeScenario(
        browser,
        {
          kind: "tree",
          folders: 198,
          files: 198,
          branching: 5,
          include100: true,
          rootPath: "/Users/bench/tree500",
          rootId: "root-tree500",
        },
        "tree500",
      ),
  });
  packages.push({
    key: "hundred",
    run: (browser) => runHundredScenario(browser),
  });
}

// Each fixture gets a fresh browser process so GC/heap state from a previous
// scenario cannot show up as a Long Task or frame spike in the next one.
for (const entry of packages) {
  if (ONLY && entry.key !== ONLY) continue;
  const scenarioBrowser = await chromium.launch(launchOptions);
  let result;
  try {
    result = await entry.run(scenarioBrowser);
  } finally {
    await scenarioBrowser.close();
  }
  fixtures[entry.key] = result;
  console.log(`\n--- ${entry.key} ---`);
  console.log(JSON.stringify(result, null, 2));
  if (result.consoleErrors?.length) {
    console.warn(`console errors in ${entry.key}:`, result.consoleErrors);
  }
}
server.close();

const meta = {
  generatedAt: startedAt,
  mode: CI_MODE ? "ci" : "local",
  platform: `${os.platform()} ${os.arch()} ${os.release()}`,
  cpus: os.cpus()?.[0]?.model ?? "unknown",
  node: process.version,
  browser: "Chromium (headless)",
  viewport: PAGE_SIZE,
  deviceScaleFactor: PAGE_DPR,
  playwrightModule,
  flags: ["--enable-precise-memory-info"],
  budgets: BUDGETS,
  ciTolerance: CI_MODE ? CI_TOLERANCE : null,
  notes:
    "Headless Chromium against src/ with the in-memory fake Tauri bus; pair with the packaged WKWebView release-app HUD sanity check.",
};
const report = { meta, fixtures, checks: [] };
report.checks = buildChecks(report);

fs.writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nWrote ${REPORT_PATH}`);
console.log("\nBudget report");
for (const check of report.checks) {
  console.log(
    `${check.pass ? "PASS" : "FAIL"} ${check.id} ${check.actual} (target ${check.target} ${check.note})`,
  );
}
const failed = report.checks.filter((check) => !check.pass);
console.log(
  `\n${report.checks.length - failed.length}/${report.checks.length} budget checks passed`,
);
if (failed.length > 0 && !NO_FAIL) process.exit(1);
