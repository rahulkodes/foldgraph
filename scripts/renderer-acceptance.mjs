/**
 * Renderer acceptance harness for the T5 direct-manipulation UI.
 *
 * Runs the real `src/` modules in Chromium with a fake Tauri command bus that
 * implements plan/apply/undo semantics, so selection, drag targets, external
 * drop-in, conflicts, warnings, rename, and undo can be exercised without a
 * filesystem. The external-drag payloads use the same contract as the Rust
 * window bridge: CSS-pixel positions and a native `copy` flag.
 *
 * Usage (no npm install into this repo; Playwright is only a test peer):
 *
 *   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright \
 *     node scripts/renderer-acceptance.mjs
 *
 * Run it at deviceScaleFactor 2 as well: the script itself does both passes.
 * Chromium at DPR 2 is the reproduction the review used for the Finder
 * coordinate defect; the payloads here are CSS pixels, so a renderer that
 * divided by `devicePixelRatio` would miss the target.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const playwrightModule =
  process.env.PLAYWRIGHT_MODULE || "playwright";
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
const SRC = path.resolve(HERE, "..", "src");
// Optional: when set, the RKS-150 Documents → RK-photos flow drops before/after
// screenshots here for the build comment (nothing is written otherwise).
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR
  ? path.resolve(process.env.SCREENSHOT_DIR)
  : "";
// Optional: when set, the RKS-152 navigation flow records a short WebM of
// palette → deep-file reveal + minimap drag here (nothing is written otherwise).
const RECORDING_DIR = process.env.RECORDING_DIR
  ? path.resolve(process.env.RECORDING_DIR)
  : "";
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

const ROOT = {
  rootId: "root-1",
  path: "/Users/tester/fixture",
  name: "fixture",
  lastOpenedAt: 1765000000,
};
const OTHER = {
  rootId: "root-2",
  path: "/Users/tester/other",
  name: "other",
  lastOpenedAt: 1764000000,
};
const R = ROOT.path;
const O = OTHER.path;

const MISSING_PATH = "/Users/tester/removed-folder";
const SAMPLE_ROOT = {
  rootId: "root-sample",
  path: "/Users/tester/Library/Application Support/com.foldgraph.app/FoldGraph Sample",
  name: "FoldGraph Sample",
  lastOpenedAt: 1765000100,
};
const SP = SAMPLE_ROOT.path;

function node(options) {
  return {
    id: options.path,
    parentId:
      options.parentId ??
      (options.path.slice(0, options.path.lastIndexOf("/")) || null),
    name: options.name,
    path: options.path,
    kind: options.kind ?? "file",
    isSymlink: false,
    isPackage: false,
    heavy: Boolean(options.heavy),
    isHidden: Boolean(options.isHidden),
    hasChildren: options.hasChildren ?? null,
    childCount: options.childCount ?? null,
    size: options.size ?? 1024,
    modifiedAt: options.modifiedAt ?? 1765000000,
    error: null,
  };
}

const MANY_PATH = `${R}/Many`;
const FEW_PATH = `${R}/Few`;
const HEAVY_PATH = `${R}/node_modules`;
const DEEP_TARGET = `${R}/Work/Deep/Level2/target.txt`;
const WORK_PATH = `${R}/Work`;
const DEEP_PATH = `${R}/Work/Deep`;
const LEVEL2_PATH = `${R}/Work/Deep/Level2`;

/** A heavy folder: real listings must only happen after an explicit Load all. */
const HEAVY_ITEMS = Array.from({ length: 12 }, (_, index) =>
  node({
    parentId: HEAVY_PATH,
    name: `pkg-${String(index + 1).padStart(2, "0")}.js`,
    path: `${HEAVY_PATH}/pkg-${String(index + 1).padStart(2, "0")}.js`,
    size: 64,
  }),
);

/** 54-child card: a folder first, then 53 files sorted after it by the preview. */
const MANY_ITEMS = Array.from({ length: 53 }, (_, index) =>
  node({
    parentId: MANY_PATH,
    name: `item-${String(index + 1).padStart(2, "0")}.dat`,
    path: `${MANY_PATH}/item-${String(index + 1).padStart(2, "0")}.dat`,
  }),
);

const FIXTURE = {
  [R]: [
    node({ name: "Work", path: `${R}/Work`, kind: "folder", hasChildren: true, childCount: 2, size: null }),
    node({ name: "Archive", path: `${R}/Archive`, kind: "folder", hasChildren: true, childCount: 0, size: null }),
    node({ name: "Photos", path: `${R}/Photos`, kind: "folder", hasChildren: true, childCount: 1, size: null }),
    node({ name: "Many", path: MANY_PATH, kind: "folder", hasChildren: true, childCount: 54, size: null }),
    node({ name: "one.txt", path: `${R}/one.txt` }),
    node({ name: "Few", path: FEW_PATH, kind: "folder", hasChildren: true, childCount: 4, size: null }),
    node({ name: "two.txt", path: `${R}/two.txt` }),
    node({ name: "three.txt", path: `${R}/three.txt` }),
    node({ name: "four.txt", path: `${R}/four.txt` }),
    node({ name: "five.txt", path: `${R}/five.txt` }),
    node({ name: "Conflict.txt", path: `${R}/Conflict.txt` }),
    node({ name: "case.txt", path: `${R}/case.txt` }),
    node({ name: "node_modules", path: HEAVY_PATH, kind: "folder", hasChildren: true, childCount: 12, size: null, heavy: true }),
  ],
  [`${R}/Work`]: [
    node({ parentId: `${R}/Work`, name: "Deep", path: `${R}/Work/Deep`, kind: "folder", hasChildren: true, childCount: 1, size: null }),
    node({ parentId: `${R}/Work`, name: "Conflict.txt", path: `${R}/Work/Conflict.txt` }),
  ],
  [`${R}/Work/Deep`]: [
    node({ parentId: `${R}/Work/Deep`, name: "Level2", path: `${R}/Work/Deep/Level2`, kind: "folder", hasChildren: true, childCount: 1, size: null }),
  ],
  [`${R}/Work/Deep/Level2`]: [
    node({ parentId: `${R}/Work/Deep/Level2`, name: "target.txt", path: DEEP_TARGET }),
  ],
  [HEAVY_PATH]: HEAVY_ITEMS,
  [`${R}/Archive`]: [],
  [`${R}/Photos`]: [
    node({ parentId: `${R}/Photos`, name: "shot.png", path: `${R}/Photos/shot.png`, size: 4096 }),
  ],
  [MANY_PATH]: [
    node({ parentId: MANY_PATH, name: "sub", path: `${MANY_PATH}/sub`, kind: "folder", hasChildren: true, childCount: 3, size: null }),
    ...MANY_ITEMS,
  ],
  [`${MANY_PATH}/sub`]: [
    node({ parentId: `${MANY_PATH}/sub`, name: "a.md", path: `${MANY_PATH}/sub/a.md`, size: 10 }),
    node({ parentId: `${MANY_PATH}/sub`, name: "b.md", path: `${MANY_PATH}/sub/b.md`, size: 20 }),
    node({ parentId: `${MANY_PATH}/sub`, name: "c.md", path: `${MANY_PATH}/sub/c.md`, size: 30 }),
  ],
  [FEW_PATH]: Array.from({ length: 4 }, (_, index) =>
    node({
      parentId: FEW_PATH,
      name: `few-${index + 1}.dat`,
      path: `${FEW_PATH}/few-${index + 1}.dat`,
    }),
  ),
  [O]: [node({ name: "notes.md", path: `${O}/notes.md`, size: 120 })],
};

const DEEP_ROOT = {
  rootId: "root-deep",
  path: "/Users/tester/deep",
  name: "deep",
  lastOpenedAt: 1765000000,
};
const DP = DEEP_ROOT.path;

const CAP_ROOT = {
  rootId: "root-cap",
  path: "/Users/tester/cap",
  name: "cap",
  lastOpenedAt: 1765000000,
};
const CP = CAP_ROOT.path;

/** 501 matching files so the 500-result cap and `500+` label are exercised. */
const CAP_FIXTURE = {
  [CP]: Array.from({ length: 501 }, (_, index) =>
    node({
      parentId: CP,
      name: `cap-${String(index).padStart(4, "0")}.txt`,
      path: `${CP}/cap-${String(index).padStart(4, "0")}.txt`,
    }),
  ),
};

/** 22 expandable folders so the automatic minimap threshold (>20 cards) trips. */
const NAV_ROOT = {
  rootId: "root-nav",
  path: "/Users/tester/nav",
  name: "nav",
  lastOpenedAt: 1765000000,
};
const NR = NAV_ROOT.path;
const NAV_FIXTURE = (() => {
  const fixture = {};
  fixture[NR] = Array.from({ length: 22 }, (_, index) => {
    const name = `Folder-${String(index + 1).padStart(2, "0")}`;
    return node({
      parentId: NR,
      name,
      path: `${NR}/${name}`,
      kind: "folder",
      hasChildren: true,
      childCount: 0,
      size: null,
    });
  });
  for (let index = 1; index <= 22; index += 1) {
    fixture[`${NR}/Folder-${String(index).padStart(2, "0")}`] = [];
  }
  return fixture;
})();

/**
 * RKS-156 culling fixture: 60 two-file folders plus a 400-item `00-Big` folder
 * so the renderer has many cards, one tall row-windowed card, and a unique
 * deep search target after Load all.
 */
const CULL_ROOT = {
  rootId: "root-cull",
  path: "/Users/tester/cull",
  name: "cull",
  lastOpenedAt: 1765000000,
};
const CR = CULL_ROOT.path;
const CULL_BIG = `${CR}/00-Big`;
const CULL_FOLDER_60 = `${CR}/Folder-060`;
const CULL_NEEDLE = `${CULL_FOLDER_60}/needle-file.txt`;
const CULL_FIXTURE = (() => {
  const fixture = {};
  fixture[CR] = [
    node({
      parentId: CR,
      name: "00-Big",
      path: CULL_BIG,
      kind: "folder",
      hasChildren: true,
      childCount: 400,
      size: null,
    }),
  ];
  fixture[CULL_BIG] = Array.from({ length: 400 }, (_, index) =>
    node({
      parentId: CULL_BIG,
      name: `big-${String(index + 1).padStart(3, "0")}.txt`,
      path: `${CULL_BIG}/big-${String(index + 1).padStart(3, "0")}.txt`,
      size: 32,
    }),
  );
  for (let index = 1; index <= 60; index += 1) {
    const name = `Folder-${String(index).padStart(3, "0")}`;
    const dir = `${CR}/${name}`;
    fixture[CR].push(
      node({
        parentId: CR,
        name,
        path: dir,
        kind: "folder",
        hasChildren: true,
        childCount: 2,
        size: null,
      }),
    );
    fixture[dir] = [
      node({
        parentId: dir,
        name: "alpha.txt",
        path: `${dir}/alpha.txt`,
        size: 16,
      }),
      index === 60
        ? node({
            parentId: dir,
            name: "needle-file.txt",
            path: CULL_NEEDLE,
            size: 16,
          })
        : node({
            parentId: dir,
            name: "beta.txt",
            path: `${dir}/beta.txt`,
            size: 16,
          }),
    ];
  }
  return fixture;
})();

/**
 * RKS-154 insight fixture: a deterministic 4.2 GB / 1,204-file Media tree, a
 * small folder, an empty folder, an unreadable Locked folder (missing listing
 * so the fake walker reports partial), a heavy node_modules folder, and a
 * second root for switching away. Listings are in name order like Rust.
 */
const INSIGHT_ROOT = {
  rootId: "root-insight",
  path: "/Users/tester/insight",
  name: "insight",
  lastOpenedAt: 1765000200,
};
const OTHER_INSIGHT_ROOT = {
  rootId: "root-insight-other",
  path: "/Users/tester/insight-other",
  name: "insight-other",
  lastOpenedAt: 1765000150,
};
const IR = INSIGHT_ROOT.path;
const IOR = OTHER_INSIGHT_ROOT.path;
const INSIGHT_MEDIA = `${IR}/Media`;
const INSIGHT_ALBUM_ONE = `${INSIGHT_MEDIA}/Album-01`;
const INSIGHT_FEATURE = `${INSIGHT_ALBUM_ONE}/Feature`;
const INSIGHT_HERO = `${INSIGHT_FEATURE}/hero.raw`;
const INSIGHT_SMALL = `${IR}/Small`;
const INSIGHT_HEAVY = `${IR}/node_modules`;
const INSIGHT_HERO_BYTES =
  4_509_715_661 - (1200 + 3) * 1024; // Media totals 4.2 GB with 1,204 files
const INSIGHT_FIXTURE = (() => {
  const fixture = {};
  const pad2 = (value) => String(value).padStart(2, "0");
  const pad3 = (value) => String(value).padStart(3, "0");
  fixture[IOR] = [
    node({
      parentId: IOR,
      name: "other.txt",
      path: `${IOR}/other.txt`,
      size: 10,
      modifiedAt: 1765000000,
    }),
  ];
  fixture[IR] = [
    node({ parentId: IR, name: "Empty", path: `${IR}/Empty`, kind: "folder", hasChildren: true, childCount: 0, size: null, modifiedAt: 1765000100 }),
    node({ parentId: IR, name: "Locked", path: `${IR}/Locked`, kind: "folder", hasChildren: true, childCount: 1, size: null, modifiedAt: 1765000400 }),
    node({ parentId: IR, name: "Media", path: INSIGHT_MEDIA, kind: "folder", hasChildren: true, childCount: 15, size: null, modifiedAt: 1765000300 }),
    node({ parentId: IR, name: "node_modules", path: INSIGHT_HEAVY, kind: "folder", hasChildren: true, childCount: 12, size: null, heavy: true, modifiedAt: 1765000200 }),
    node({ parentId: IR, name: "notes.md", path: `${IR}/notes.md`, size: 2048, modifiedAt: 1765000500 }),
    node({ parentId: IR, name: "Small", path: INSIGHT_SMALL, kind: "folder", hasChildren: true, childCount: 4, size: null, modifiedAt: 1765000600 }),
  ];
  fixture[`${IR}/Empty`] = [];
  // Locked intentionally has no dirs entry: walking it counts an error and
  // sets partial without failing the job.
  fixture[`${IR}/Small`] = ["alpha.dat", "beta.dat", "delta.dat", "gamma.dat"].map(
    (name, index) =>
      node({
        parentId: INSIGHT_SMALL,
        name,
        path: `${INSIGHT_SMALL}/${name}`,
        size: 1024,
        modifiedAt: 1765000600 + index,
      }),
  );
  fixture[INSIGHT_HEAVY] = Array.from({ length: 12 }, (_, index) =>
    node({
      parentId: INSIGHT_HEAVY,
      name: `pkg-${pad2(index + 1)}.js`,
      path: `${INSIGHT_HEAVY}/pkg-${pad2(index + 1)}.js`,
      size: 64,
      modifiedAt: 1765000000,
    }),
  );
  fixture[INSIGHT_FEATURE] = [
    node({
      parentId: INSIGHT_FEATURE,
      name: "hero.raw",
      path: INSIGHT_HERO,
      size: INSIGHT_HERO_BYTES,
      modifiedAt: 1765000000,
    }),
  ];
  fixture[INSIGHT_ALBUM_ONE] = [
    node({ parentId: INSIGHT_ALBUM_ONE, name: "Feature", path: INSIGHT_FEATURE, kind: "folder", hasChildren: true, childCount: 1, size: null, modifiedAt: 1765000000 }),
    ...Array.from({ length: 100 }, (_, index) =>
      node({
        parentId: INSIGHT_ALBUM_ONE,
        name: `img-${pad3(index + 1)}.dat`,
        path: `${INSIGHT_ALBUM_ONE}/img-${pad3(index + 1)}.dat`,
        size: 1024,
        modifiedAt: 1765000000,
      }),
    ),
  ];
  for (let album = 2; album <= 12; album += 1) {
    const dir = `${INSIGHT_MEDIA}/Album-${pad2(album)}`;
    fixture[dir] = Array.from({ length: 100 }, (_, index) =>
      node({
        parentId: dir,
        name: `img-${pad3(index + 1)}.dat`,
        path: `${dir}/img-${pad3(index + 1)}.dat`,
        size: 1024,
        modifiedAt: 1765000000,
      }),
    );
  }
  fixture[INSIGHT_MEDIA] = [
    ...Array.from({ length: 12 }, (_, index) => {
      const album = index + 1;
      const dir = `${INSIGHT_MEDIA}/Album-${pad2(album)}`;
      return node({
        parentId: INSIGHT_MEDIA,
        name: `Album-${pad2(album)}`,
        path: dir,
        kind: "folder",
        hasChildren: true,
        childCount: album === 1 ? 101 : 100,
        size: null,
        modifiedAt: 1765000000 + album,
      });
    }),
    ...["cover-a.png", "cover-b.png", "cover-c.png"].map((name, index) =>
      node({
        parentId: INSIGHT_MEDIA,
        name,
        path: `${INSIGHT_MEDIA}/${name}`,
        size: 1024,
        modifiedAt: 1765000200 + index,
      }),
    ),
  ];
  return fixture;
})();

/**
 * RKS-64 selection-only disclosure: the folder that opens a child sits past
 * the five-row preview, so the anchor row has to be kept explicitly.
 */
const ANCHOR_ROOT = {
  rootId: "root-anchor",
  path: "/Users/tester/anchor",
  name: "anchor",
  lastOpenedAt: 1765000000,
};
const AN = ANCHOR_ROOT.path;
const AN_OPEN = `${AN}/Big`;
const AN_LATE = `${AN}/Big/zz-late`;
const ANCHOR_FIXTURE = {
  [AN]: [
    node({ name: "Big", path: AN_OPEN, kind: "folder", hasChildren: true, childCount: 21, size: null }),
    node({ name: "other.txt", path: `${AN}/other.txt` }),
  ],
  [AN_OPEN]: [
    ...Array.from({ length: 20 }, (_, index) =>
      node({
        parentId: AN_OPEN,
        name: `row-${String(index + 1).padStart(2, "0")}.txt`,
        path: `${AN_OPEN}/row-${String(index + 1).padStart(2, "0")}.txt`,
      }),
    ),
    node({ parentId: AN_OPEN, name: "zz-late", path: AN_LATE, kind: "folder", hasChildren: true, childCount: 2, size: null }),
  ],
  [AN_LATE]: [
    node({ parentId: AN_LATE, name: "a.md", path: `${AN_LATE}/a.md`, size: 10 }),
    node({ parentId: AN_LATE, name: "b.md", path: `${AN_LATE}/b.md`, size: 20 }),
  ],
};

/**
 * RKS-144 screenshot shape: Documents has several expanded siblings whose
 * nested Library cards make the band layout's computed y much lower than the
 * RK-photos row, while RK-photos' own column interval is free.
 */
const DOCS_ROOT = {
  rootId: "root-docs",
  path: "/Users/tester/Documents",
  name: "Documents",
  lastOpenedAt: 1765000000,
};
const DOCS = DOCS_ROOT.path;
const DOCS_SIBLINGS = ["Adobe", "ChatGPT", "Codex", "Obsidian Vault"];
function docsLibrary(dir) {
  return Array.from({ length: 6 }, (_, index) =>
    node({
      parentId: dir,
      name: `asset-${String(index + 1).padStart(2, "0")}.png`,
      path: `${dir}/asset-${String(index + 1).padStart(2, "0")}.png`,
      size: 2048,
    }),
  );
}
const DOCS_FIXTURE = (() => {
  const fixture = {};
  fixture[DOCS] = [
    ...DOCS_SIBLINGS.map((name) =>
      node({
        parentId: DOCS,
        name,
        path: `${DOCS}/${name}`,
        kind: "folder",
        hasChildren: true,
        childCount: 1,
        size: null,
      }),
    ),
    ...Array.from({ length: 4 }, (_, index) =>
      node({
        parentId: DOCS,
        name: `photo-${String(index + 1).padStart(2, "0")}.jpg`,
        path: `${DOCS}/photo-${String(index + 1).padStart(2, "0")}.jpg`,
        size: 4096,
      }),
    ),
    node({
      parentId: DOCS,
      name: "RK-photos",
      path: `${DOCS}/RK-photos`,
      kind: "folder",
      hasChildren: true,
      childCount: 2,
      size: null,
    }),
    node({
      parentId: DOCS,
      name: "TeamsFinalShots",
      path: `${DOCS}/TeamsFinalShots`,
      kind: "folder",
      hasChildren: true,
      childCount: 1,
      size: null,
    }),
  ];
  for (const name of DOCS_SIBLINGS) {
    const dir = `${DOCS}/${name}`;
    const library = `${dir}/Library`;
    fixture[dir] = [
      node({
        parentId: dir,
        name: "Library",
        path: library,
        kind: "folder",
        hasChildren: true,
        childCount: 6,
        size: null,
      }),
    ];
    fixture[library] = docsLibrary(library);
  }
  fixture[`${DOCS}/RK-photos`] = [
    node({
      parentId: `${DOCS}/RK-photos`,
      name: "beach.png",
      path: `${DOCS}/RK-photos/beach.png`,
      size: 2048,
    }),
    node({
      parentId: `${DOCS}/RK-photos`,
      name: "sunset.png",
      path: `${DOCS}/RK-photos/sunset.png`,
      size: 2048,
    }),
  ];
  fixture[`${DOCS}/TeamsFinalShots`] = [
    node({
      parentId: `${DOCS}/TeamsFinalShots`,
      name: "final.png",
      path: `${DOCS}/TeamsFinalShots/final.png`,
      size: 2048,
    }),
  ];
  return fixture;
})();

/** RKS-153 sample workspace mirror for the mock create_sample_workspace. */
const SAMPLE_FIXTURE = (() => {
  const fixture = {};
  const folder = (parent, name, childCount) =>
    node({
      parentId: parent,
      name,
      path: `${parent}/${name}`,
      kind: "folder",
      hasChildren: true,
      childCount,
      size: null,
    });
  fixture[SP] = [
    folder(SP, "Deep", 1),
    folder(SP, "Documents", 2),
    folder(SP, "Downloads", 14),
    folder(SP, "Empty", 0),
    folder(SP, "Media", 2),
    node({
      parentId: SP,
      name: "node_modules",
      path: `${SP}/node_modules`,
      kind: "folder",
      hasChildren: true,
      childCount: 22,
      size: null,
      heavy: true,
    }),
    folder(SP, "Projects", 2),
    node({ parentId: SP, name: "README.md", path: `${SP}/README.md`, size: 210 }),
  ];
  fixture[`${SP}/Deep`] = [folder(`${SP}/Deep`, "Level 2", 1)];
  let chain = `${SP}/Deep/Level 2`;
  for (let level = 3; level <= 6; level += 1) {
    fixture[chain] = [folder(chain, `Level ${level}`, 1)];
    chain = `${chain}/Level ${level}`;
  }
  fixture[chain] = [
    node({
      parentId: chain,
      name: "treasure.md",
      path: `${chain}/treasure.md`,
      size: 96,
    }),
  ];
  fixture[`${SP}/Documents`] = [
    node({
      parentId: `${SP}/Documents`,
      name: "Meeting Notes.md",
      path: `${SP}/Documents/Meeting Notes.md`,
      size: 80,
    }),
    node({
      parentId: `${SP}/Documents`,
      name: "Plan.md",
      path: `${SP}/Documents/Plan.md`,
      size: 64,
    }),
  ];
  fixture[`${SP}/Downloads`] = [
    "report.pdf",
    "screenshot.png",
    "archive.zip",
    "installer.dmg",
    "invoice.pdf",
    "notes.txt",
    "dataset.csv",
    "logo.svg",
    "deck.key",
    "budget.xlsx",
    "photo.jpg",
    "song.mp3",
    "backup.tar.gz",
    "README.txt",
  ].map((name) =>
    node({
      parentId: `${SP}/Downloads`,
      name,
      path: `${SP}/Downloads/${name}`,
      size: 64,
    }),
  );
  fixture[`${SP}/Empty`] = [];
  fixture[`${SP}/Media`] = [
    folder(`${SP}/Media`, "Photos", 2),
    folder(`${SP}/Media`, "Video", 1),
  ];
  fixture[`${SP}/Media/Photos`] = [
    node({
      parentId: `${SP}/Media/Photos`,
      name: "sunset.jpg",
      path: `${SP}/Media/Photos/sunset.jpg`,
      size: 2048,
    }),
    node({
      parentId: `${SP}/Media/Photos`,
      name: "beach.png",
      path: `${SP}/Media/Photos/beach.png`,
      size: 2048,
    }),
  ];
  fixture[`${SP}/Media/Video`] = [
    node({
      parentId: `${SP}/Media/Video`,
      name: "clip.mp4",
      path: `${SP}/Media/Video/clip.mp4`,
      size: 4096,
    }),
  ];
  fixture[`${SP}/node_modules`] = Array.from({ length: 22 }, (_, index) =>
    node({
      parentId: `${SP}/node_modules`,
      name: `module-${String(index + 1).padStart(2, "0")}.js`,
      path: `${SP}/node_modules/module-${String(index + 1).padStart(2, "0")}.js`,
      size: 32,
    }),
  );
  fixture[`${SP}/Projects`] = [
    node({
      parentId: `${SP}/Projects`,
      name: "README.md",
      path: `${SP}/Projects/README.md`,
      size: 120,
    }),
    folder(`${SP}/Projects`, "Website", 2),
  ];
  fixture[`${SP}/Projects/Website`] = [
    node({
      parentId: `${SP}/Projects/Website`,
      name: "app.js",
      path: `${SP}/Projects/Website/app.js`,
      size: 48,
    }),
    node({
      parentId: `${SP}/Projects/Website`,
      name: "index.html",
      path: `${SP}/Projects/Website/index.html`,
      size: 120,
    }),
  ];
  return fixture;
})();

/** A 24-level chain so Load more batches and the 20-level cap are exercised. */
const DEEP_FIXTURE = (() => {
  const fixture = {};
  let chain = `${DP}/Chain`;
  fixture[DP] = [
    node({ parentId: DP, name: "Chain", path: chain, kind: "folder", hasChildren: true, childCount: 1, size: null }),
    node({ parentId: DP, name: "root.txt", path: `${DP}/root.txt` }),
  ];
  for (let level = 2; level <= 24; level += 1) {
    const children = [
      node({
        parentId: chain,
        name: `level-${level}.txt`,
        path: `${chain}/level-${level}.txt`,
      }),
    ];
    if (level < 24) {
      children.unshift(
        node({
          parentId: chain,
          name: `level-${level + 1}`,
          path: `${chain}/level-${level + 1}`,
          kind: "folder",
          hasChildren: true,
          childCount: 1,
          size: null,
        }),
      );
    }
    fixture[chain] = children;
    chain = `${chain}/level-${level + 1}`;
  }
  return fixture;
})();

/** Fake command bus installed before the app modules run. */
function installStub({
  fixture,
  ROOT,
  SAMPLE_ROOT: sampleRoot = null,
  SAMPLE_FIXTURE: sampleFixture = null,
  EXTRA_RECENTS: extraRecents = [],
}) {
  const LISTING_PAGE = 500;
  const calls = {
    invoke: [],
    plans: [],
    applies: [],
    undos: [],
    nextNames: [],
    lists: [],
    watches: [],
    menuStates: [],
    searches: [],
    privacy: 0,
    sample: [],
    removeRecents: [],
    opens: [],
    sizeCalls: [],
  };
  const listeners = new Map();
  const plans = new Map();
  const drops = new Map();
  const undos = new Map();
  const failures = new Map();
  const dirs = JSON.parse(JSON.stringify(fixture));
  const journalEntries = [];
  const automationRoots = new Set();
  const params = new URLSearchParams(window.location.search);
  const defaultsProfile = params.has("defaults");
  const deepProfile = params.has("batch") || params.has("all");
  const persistSettings = params.has("persistSettings");
  const settingsStorageKey = `foldgraph-test-settings-${ROOT.rootId}`;
  let restoredSettings = null;
  if (persistSettings) {
    try {
      restoredSettings = JSON.parse(
        window.localStorage.getItem(settingsStorageKey) ?? "null",
      );
    } catch {
      restoredSettings = null;
    }
  }
  const settings = {
    defaultDepth: defaultsProfile ? 10 : deepProfile ? 5 : 2,
    focusDepth: 4,
    loadBatchSize: defaultsProfile || deepProfile ? 10 : 2,
    showFiles: defaultsProfile || deepProfile,
    showHidden: false,
    confirmTrash: true,
    animations: true,
    // Tri-state minimap preference: null = automatic (on for >20 cards).
    minimapVisible: null,
    sortBy: "name",
    sortDir: "asc",
    density: "comfortable",
    // The main passes simulate a returning user; `?firstRun=1` exercises a
    // fresh profile (coach tips), and `?tipsComplete=1` marks the tips done.
    firstRunComplete: !params.has("firstRun"),
    tipsComplete: params.has("tipsComplete"),
    reopenLastRoot: params.has("reopenLastRoot"),
    ...(restoredSettings ?? {}),
  };
  const welcomeMode = params.has("welcome");
  let currentRoot = welcomeMode ? null : ROOT;
  let recentsList = welcomeMode
    ? params.has("recents")
      ? [
          ROOT,
          {
            rootId: "root-missing",
            path: "/Users/tester/removed-folder",
            name: "removed-folder",
            lastOpenedAt: 1764000000,
          },
        ]
      : []
    : [ROOT, ...extraRecents];
  let sampleInstalled = false;
  let permissionHint = null;
  let planSequence = 0;
  let undoSequence = 0;
  let sizeJobSeq = 0;
  let sizeDelayMs = 80;
  let deferNextSizeJobFlag = false;
  let deferredSizeJob = null;
  let activeSizeJob = null;
  let sizeFlagsOverride = null;

  const parentOf = (value) => value.slice(0, value.lastIndexOf("/")) || "/";
  const baseName = (value) => value.slice(value.lastIndexOf("/") + 1);
  const join = (dir, name) => `${dir}/${name}`;

  function exists(target) {
    return Object.values(dirs).some((nodes) =>
      nodes.some((entry) => entry.path === target),
    );
  }

  function findNode(target) {
    for (const nodes of Object.values(dirs)) {
      const found = nodes.find((entry) => entry.path === target);
      if (found) return found;
    }
    return null;
  }

  function removePath(target) {
    for (const nodes of Object.values(dirs)) {
      const index = nodes.findIndex((entry) => entry.path === target);
      if (index >= 0) nodes.splice(index, 1);
    }
  }

  function addNode(entry) {
    const parent = entry.parentId ?? parentOf(entry.path);
    if (!dirs[parent]) dirs[parent] = [];
    if (!dirs[parent].some((item) => item.path === entry.path)) {
      dirs[parent].push(entry);
    }
  }

  function nodeAt(target) {
    return (
      findNode(target) ?? {
        id: target,
        parentId: parentOf(target),
        name: baseName(target),
        path: target,
        kind: "file",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
        hasChildren: null,
        childCount: null,
        size: 1,
        modifiedAt: 1765000000,
        error: null,
      }
    );
  }

  /** Bytes a step reports; folders and links report none. */
  function sizeAt(target) {
    if (!target) return null;
    const entry = findNode(target) ?? (dirs[target] ? null : nodeAt(target));
    if (!entry) return null;
    return entry.kind === "file" ? entry.size ?? 0 : null;
  }

  function planStep(operation) {
    const step = {
      operation,
      source: "",
      destination: "",
      conflict: null,
      warning: null,
      sourceBytes: null,
      externalSource: false,
    };
    if (operation.kind === "trash") {
      step.source = operation.path;
      step.sourceBytes = sizeAt(operation.path);
      return step;
    }
    if (operation.kind === "mkdir") {
      step.destination = join(operation.parentDir, operation.name);
      if (exists(step.destination)) step.conflict = "exists";
      return step;
    }
    if (operation.kind === "rename") {
      step.source = operation.path;
      step.destination = join(parentOf(operation.path), operation.newName);
      step.sourceBytes = sizeAt(operation.path);
      if (exists(step.destination) && step.destination !== operation.path) {
        step.conflict = "exists";
      }
      return step;
    }
    step.source = operation.source;
    step.sourceBytes = sizeAt(operation.source);
    step.destination = join(
      operation.destinationDir,
      operation.destinationName || baseName(operation.source),
    );
    if (
      exists(step.destination) &&
      !(operation.kind === "move" && step.destination === operation.source)
    ) {
      step.conflict = "exists";
    }
    return step;
  }

  function planOps(rootId, ops) {
    planSequence += 1;
    const steps = ops.map(planStep);
    return {
      planId: `plan-${planSequence}`,
      rootId,
      steps,
      warnings: [],
      createdAt: 1765000000,
      expiresAt: 1765000600,
    };
  }

  function planImport(rootId, dropId, destinationDir, mode, items) {
    const batch = drops.get(dropId);
    planSequence += 1;
    const steps = [];
    const warnings = [];
    const reserved = new Set();
    for (const item of items) {
      const source = batch?.paths?.[item.index];
      if (!source) {
        warnings.push(`dropped item ${item.index} is missing from the batch`);
        continue;
      }
      const destination = join(
        destinationDir,
        item.destinationName || baseName(source),
      );
      if (reserved.has(destination)) {
        warnings.push(`duplicate drop ignored: ${source}`);
        continue;
      }
      reserved.add(destination);
      const operation = {
        kind: mode,
        source,
        destinationDir,
      };
      if (item.destinationName) operation.destinationName = item.destinationName;
      steps.push({
        operation,
        source,
        destination,
        conflict: exists(destination) ? "exists" : null,
        warning: null,
        sourceBytes: sizeAt(source),
        externalSource: true,
        externalIndex: item.index,
      });
    }
    return {
      planId: `plan-${planSequence}`,
      rootId,
      steps,
      warnings,
      createdAt: 1765000000,
      expiresAt: 1765000600,
    };
  }

  function nextAvailableName(dir, name) {
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const extension = dot > 0 ? name.slice(dot) : "";
    for (let index = 2; index < 100; index += 1) {
      const candidate = `${stem} ${index}${extension}`;
      if (!exists(join(dir, candidate))) return candidate;
    }
    return `${stem} 100${extension}`;
  }

  /**
   * Bounded name search over the fake tree, matching `search_tree`'s filters,
   * caps, and level order.
   */
  function searchTree(query, showFiles, showHidden) {
    const needle = String(query ?? "").trim().toLowerCase();
    const matches = [];
    let truncated = false;
    if (!needle) return { matches, truncated, skipped: 0 };
    const queue = [{ dir: ROOT.path, depth: 0 }];
    while (queue.length > 0) {
      const { dir, depth } = queue.shift();
      for (const node of dirs[dir] ?? []) {
        if (node.isHidden && !showHidden) continue;
        const isFolder = node.kind === "folder";
        if ((showFiles || isFolder) && node.name.toLowerCase().includes(needle)) {
          if (matches.length >= 500) {
            truncated = true;
            queue.length = 0;
            break;
          }
          matches.push({
            path: node.path,
            parentId: node.parentId ?? dir,
            name: node.name,
            kind: node.kind,
            isSymlink: Boolean(node.isSymlink),
            isPackage: Boolean(node.isPackage),
            isHidden: Boolean(node.isHidden),
          });
        }
        if (
          isFolder &&
          !node.isSymlink &&
          !node.isPackage &&
          depth < 19
        ) {
          queue.push({ dir: node.path, depth: depth + 1 });
        }
      }
    }
    return { matches, truncated, skipped: 0 };
  }

  const HEAVY_DIR_NAMES = new Set([
    "node_modules",
    ".git",
    ".venv",
    "venv",
    "env",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".cache",
    ".gradle",
    ".dart_tool",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
    ".pnpm-store",
    ".turbo",
    ".parcel-cache",
    "coverage",
    "vendor",
    "pods",
    "deriveddata",
    "__pycache__",
    ".idea",
    ".vs",
  ]);

  function isHeavyEntry(entry) {
    return (
      Boolean(entry?.heavy) ||
      HEAVY_DIR_NAMES.has(String(entry?.name ?? "").toLowerCase())
    );
  }

  /** The node or synthetic root-folder entry at `target`. */
  function entryAt(target) {
    const found = findNode(target);
    if (found) return found;
    if (dirs[target]) {
      return {
        id: target,
        parentId: parentOf(target),
        name: baseName(target),
        path: target,
        kind: "folder",
        isSymlink: false,
        isPackage: false,
        heavy: false,
        isHidden: false,
        hasChildren: dirs[target].length > 0,
        childCount: dirs[target].length,
        size: null,
        modifiedAt: 1765000000,
        error: null,
      };
    }
    return null;
  }

  /**
   * Fake recursive size walk mirroring the Rust rules: skip symlinks, skip
   * heavy folders unless included, count missing listings as partial errors,
   * and rank descendants by bytes desc then path asc.
   */
  function walkFakeSize(target, includeHeavy, collectEntries = false, limit = 100) {
    const flags = { errors: 0, partial: false, capped: false, skippedHeavy: false };
    const entries = [];
    const zero = { bytes: 0, files: 0, folders: 0, flags, entries };
    const entry = entryAt(target);
    if (!entry) {
      flags.errors += 1;
      flags.partial = true;
      return zero;
    }
    if (entry.isSymlink) return zero;
    if (entry.kind !== "folder") {
      return {
        bytes: Number(entry.size) || 0,
        files: 1,
        folders: 0,
        flags,
        entries,
      };
    }
    if (!includeHeavy && isHeavyEntry(entry)) {
      flags.skippedHeavy = true;
      return zero;
    }
    const maxNodes = 250_000;
    const maxDepth = 64;
    let visited = 0;
    const walkDir = (dirPath, depth) => {
      let bytes = 0;
      let files = 0;
      let folders = 0;
      const nodes = dirs[dirPath];
      if (!nodes) {
        flags.errors += 1;
        flags.partial = true;
        return { bytes, files, folders };
      }
      for (const item of nodes) {
        if (item.isSymlink) continue;
        const isFolder = item.kind === "folder";
        if (isFolder && !includeHeavy && isHeavyEntry(item)) {
          flags.skippedHeavy = true;
          continue;
        }
        if (visited >= maxNodes) {
          flags.capped = true;
          break;
        }
        visited += 1;
        if (isFolder) {
          folders += 1;
          if (depth >= maxDepth) {
            flags.capped = true;
            if (collectEntries) {
              entries.push({
                path: item.path,
                parentId: item.parentId ?? dirPath,
                name: item.name,
                kind: "folder",
                bytes: 0,
              });
            }
            continue;
          }
          if (!dirs[item.path]) {
            flags.errors += 1;
            flags.partial = true;
            if (collectEntries) {
              entries.push({
                path: item.path,
                parentId: item.parentId ?? dirPath,
                name: item.name,
                kind: "folder",
                bytes: 0,
              });
            }
            continue;
          }
          const subtree = walkDir(item.path, depth + 1);
          bytes += subtree.bytes;
          files += subtree.files;
          folders += subtree.folders;
          if (collectEntries) {
            entries.push({
              path: item.path,
              parentId: item.parentId ?? dirPath,
              name: item.name,
              kind: "folder",
              bytes: subtree.bytes,
            });
          }
        } else {
          files += 1;
          const len = Number(item.size) || 0;
          bytes += len;
          if (collectEntries) {
            entries.push({
              path: item.path,
              parentId: item.parentId ?? dirPath,
              name: item.name,
              kind: "file",
              bytes: len,
            });
          }
        }
      }
      return { bytes, files, folders };
    };
    const totals = walkDir(target, 0);
    if (sizeFlagsOverride) {
      if (sizeFlagsOverride.capped) flags.capped = true;
      if (sizeFlagsOverride.partial) flags.partial = true;
      if (sizeFlagsOverride.skippedHeavy) flags.skippedHeavy = true;
      if (sizeFlagsOverride.errors) {
        flags.errors += Number(sizeFlagsOverride.errors) || 0;
        flags.partial = true;
      }
    }
    if (collectEntries) {
      entries.sort(
        (left, right) =>
          right.bytes - left.bytes ||
          (left.path < right.path ? -1 : left.path > right.path ? 1 : 0),
      );
      entries.splice(Math.max(0, limit));
    }
    return {
      bytes: totals.bytes,
      files: totals.files,
      folders: totals.folders,
      flags,
      entries,
    };
  }

  function fakeSizePayload(command, args) {
    if (command === "tree_sizes") {
      const paths = Array.isArray(args.paths) ? args.paths : [];
      return {
        jobId: args.jobId ?? null,
        sizes: paths.map((path) => {
          const result = walkFakeSize(
            path,
            Boolean(args.includeHeavy),
            false,
          );
          return {
            path,
            bytes: result.bytes,
            files: result.files,
            folders: result.folders,
            errors: result.flags.errors,
            partial: result.flags.partial,
            capped: result.flags.capped,
            skippedHeavy: result.flags.skippedHeavy,
          };
        }),
      };
    }
    const entry = entryAt(args.path);
    if (!entry) throw new Error(`largest_items: path does not exist: ${args.path}`);
    if (entry.kind !== "folder") {
      throw new Error(`largest_items: path is not a folder: ${args.path}`);
    }
    const limit = Math.min(200, Math.max(1, Number(args.limit) || 100));
    const result = walkFakeSize(
      args.path,
      Boolean(args.includeHeavy),
      true,
      limit,
    );
    return {
      jobId: args.jobId ?? null,
      path: args.path,
      totalBytes: result.bytes,
      files: result.files,
      folders: result.folders,
      errors: result.flags.errors,
      partial: result.flags.partial,
      capped: result.flags.capped,
      skippedHeavy: result.flags.skippedHeavy,
      entries: result.entries,
    };
  }

  function startFakeSizeJob(command, args) {
    if (activeSizeJob) {
      const previous = activeSizeJob;
      activeSizeJob = null;
      previous.fail(new Error(`${previous.command}: cancelled`));
    }
    const jobId = args.jobId ?? `auto-size-${++sizeJobSeq}`;
    const payload = fakeSizePayload(command, { ...args, jobId });
    const totalItems =
      command === "tree_sizes"
        ? payload.sizes.reduce(
            (sum, item) => sum + (item.files || 0) + (item.folders || 0),
            0,
          )
        : (payload.files || 0) + (payload.folders || 0);
    const totalBytes =
      command === "tree_sizes"
        ? payload.sizes.reduce((sum, item) => sum + (item.bytes || 0), 0)
        : payload.totalBytes || 0;
    let resolvePromise;
    let rejectPromise;
    const promise = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const timers = [];
    let job = null;
    const clearTimers = () => {
      while (timers.length > 0) clearTimeout(timers.pop());
    };
    const finish = () => {
      if (!job || job.settled) return;
      job.settled = true;
      clearTimers();
      if (activeSizeJob === job) activeSizeJob = null;
      if (deferredSizeJob === job) deferredSizeJob = null;
      window.__emit("size-progress", {
        jobId,
        done: totalItems,
        totalBytes,
      });
      resolvePromise(payload);
    };
    const fail = (error) => {
      if (!job || job.settled) return;
      job.settled = true;
      clearTimers();
      if (activeSizeJob === job) activeSizeJob = null;
      if (deferredSizeJob === job) deferredSizeJob = null;
      rejectPromise(error);
    };
    job = {
      jobId,
      command,
      args,
      totalItems,
      totalBytes,
      settled: false,
      finish,
      fail,
      emitProgress(done, bytes) {
        window.__emit("size-progress", {
          jobId,
          done: Number(done) || 0,
          totalBytes: Number(bytes) || 0,
        });
      },
    };
    activeSizeJob = job;
    if (deferNextSizeJobFlag) {
      deferNextSizeJobFlag = false;
      deferredSizeJob = job;
      window.__emit("size-progress", { jobId, done: 0, totalBytes: 0 });
      return promise;
    }
    const delay = Math.max(0, Number(sizeDelayMs) || 0);
    if (delay === 0) {
      finish();
      return promise;
    }
    timers.push(
      setTimeout(() => {
        if (!job.settled) {
          window.__emit("size-progress", {
            jobId,
            done: Math.floor(totalItems * 0.35),
            totalBytes: Math.floor(totalBytes * 0.35),
          });
        }
      }, Math.floor(delay * 0.35)),
    );
    timers.push(
      setTimeout(() => {
        if (!job.settled) {
          window.__emit("size-progress", {
            jobId,
            done: Math.floor(totalItems * 0.7),
            totalBytes: Math.floor(totalBytes * 0.7),
          });
        }
      }, Math.floor(delay * 0.7)),
    );
    timers.push(setTimeout(finish, delay));
    return promise;
  }

  function cancelFakeSizeJob(jobId) {
    if (!activeSizeJob || activeSizeJob.jobId !== jobId) return false;
    const job = activeSizeJob;
    job.fail(new Error(`${job.command}: cancelled`));
    return true;
  }

  function applyStep(step) {
    const operation = step.operation;
    if (operation.kind === "move") {
      const entry = nodeAt(operation.source);
      removePath(operation.source);
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      entry.parentId = parentOf(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "copy") {
      const entry = { ...nodeAt(operation.source) };
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      entry.parentId = parentOf(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "rename") {
      const entry = nodeAt(operation.path);
      removePath(operation.path);
      entry.path = step.destination;
      entry.id = step.destination;
      entry.name = baseName(step.destination);
      addNode(entry);
      return;
    }
    if (operation.kind === "mkdir") {
      addNode({
        id: step.destination,
        parentId: parentOf(step.destination),
        name: baseName(step.destination),
        path: step.destination,
        kind: "folder",
        isSymlink: false,
        isPackage: false,
        isHidden: false,
        hasChildren: true,
        childCount: 0,
        size: null,
        modifiedAt: 1765000000,
        error: null,
      });
      dirs[step.destination] = dirs[step.destination] ?? [];
      return;
    }
    if (operation.kind === "trash") {
      removePath(step.source);
    }
  }

  function applyPlan(rootId, planId) {
    const plan = plans.get(planId);
    calls.applies.push({ planId, rootId });
    let completed = 0;
    const errors = [];
    const outcomes = [];
    plan.steps.forEach((step, index) => {
      try {
        applyStep(step);
        completed += 1;
        outcomes.push({ index, status: "completed", error: null });
        window.__emit("op-progress", {
          planId,
          index,
          status: "completed",
          source: step.source,
          destination: step.destination,
        });
      } catch (error) {
        errors.push({
          index,
          source: step.source,
          destination: step.destination,
          error: String(error),
        });
        outcomes.push({ index, status: "failed", error: String(error) });
      }
    });
    undoSequence += 1;
    const token = `undo-${undoSequence}`;
    if (completed > 0) undos.set(token, plan);
    const undoToken = completed > 0 ? token : null;
    for (const outcome of outcomes) {
      const step = plan.steps[outcome.index];
      journalEntries.push({
        timestamp: new Date().toISOString(),
        actor: "user",
        planId,
        step: outcome.index,
        operation: step.operation.kind,
        source: step.source,
        destination: step.destination,
        result: outcome.status,
        error: outcome.error,
        undoToken,
      });
    }
    return {
      completed,
      failed: errors.length,
      undoToken,
      errors,
    };
  }

  function undo(token) {
    const plan = undos.get(token);
    if (!plan) throw new Error("unknown undo token");
    calls.undos.push(token);
    for (const step of [...plan.steps].reverse()) {
      const operation = step.operation;
      if (operation.kind === "move") {
        const entry = nodeAt(step.destination);
        removePath(step.destination);
        entry.path = operation.source;
        entry.id = operation.source;
        entry.name = baseName(operation.source);
        entry.parentId = parentOf(operation.source);
        addNode(entry);
      } else if (operation.kind === "copy" || operation.kind === "mkdir") {
        removePath(step.destination);
      } else if (operation.kind === "rename") {
        const entry = nodeAt(step.destination);
        removePath(step.destination);
        entry.path = operation.path;
        entry.id = operation.path;
        entry.name = baseName(operation.path);
        addNode(entry);
      }
    }
    undos.delete(token);
    return null;
  }

  async function invoke(command, args = {}) {
    calls.invoke.push(command);
    switch (command) {
      case "app_info":
        return { name: "FoldGraph", version: "0.1.0" };
      case "current_root":
        return currentRoot;
      case "recents":
        return [...recentsList];
      case "create_sample_workspace": {
        calls.sample.push({ reset: Boolean(args.reset) });
        if (!sampleRoot || !sampleFixture) {
          throw new Error("create_sample_workspace: sample fixture missing");
        }
        if (!sampleInstalled || args.reset) {
          for (const [dir, nodes] of Object.entries(sampleFixture)) {
            dirs[dir] = JSON.parse(JSON.stringify(nodes));
          }
          sampleInstalled = true;
        }
        recentsList = [
          { ...sampleRoot },
          ...recentsList.filter((entry) => entry.path !== sampleRoot.path),
        ];
        currentRoot = { ...sampleRoot };
        return { ...sampleRoot };
      }
      case "remove_recent": {
        calls.removeRecents.push(args.path);
        recentsList = recentsList.filter((entry) => entry.path !== args.path);
        return [...recentsList];
      }
      case "open_root": {
        calls.opens.push(args.path);
        if (!dirs[args.path]) {
          throw new Error(`open_root: path does not exist: ${args.path}`);
        }
        let info = recentsList.find((entry) => entry.path === args.path);
        if (!info) {
          const parent = parentOf(args.path);
          const entry = (dirs[parent] ?? []).find(
            (item) => item.path === args.path,
          );
          info = {
            rootId: `root-${args.path.slice(args.path.lastIndexOf("/") + 1)}`,
            path: args.path,
            name: entry?.name ?? baseName(args.path),
            lastOpenedAt: 1765000200,
          };
        }
        recentsList = [
          { ...info },
          ...recentsList.filter((entry) => entry.path !== args.path),
        ];
        currentRoot = { ...info };
        return { ...info };
      }
      case "close_root":
        currentRoot = null;
        return null;
      case "pick_folder":
      case "reveal":
      case "open_path":
      case "stop_plan":
        return null;
      case "list_children": {
        calls.lists.push({ dir: args.dir });
        if (failures.has(args.dir)) throw new Error(failures.get(args.dir));
        const nodes = dirs[args.dir];
        if (!nodes) throw new Error(`unknown dir: ${args.dir}`);
        // Mirror the Rust default page size so a match past the first page has
        // to come through the search-extras merge, as it does in production.
        const page = nodes.slice(0, LISTING_PAGE);
        return {
          nodes: page,
          total: nodes.length,
          truncated: nodes.length > page.length,
        };
      }
      case "search_tree":
        calls.searches.push({
          query: args.query,
          showFiles: args.showFiles,
          showHidden: args.showHidden,
        });
        return searchTree(args.query, args.showFiles, args.showHidden);
      case "tree_sizes":
      case "largest_items":
        calls.sizeCalls.push({ command, args: { ...args } });
        return startFakeSizeJob(command, args);
      case "cancel_size_job":
        calls.sizeCalls.push({ command, args: { ...args } });
        return cancelFakeSizeJob(args.jobId);
      case "watch_dirs":
        calls.watches.push({ rootId: args.rootId, dirs: args.dirs });
        return null;
      case "permission_hint":
        return permissionHint;
      case "open_privacy_settings":
        calls.privacy += 1;
        return null;
      case "node_details":
        return {
          permissions: "rw-r--r--",
          symlinkTarget: null,
          size: 1024,
          modifiedAt: 1765000000,
        };
      case "get_icon": {
        const isFolder = Boolean(dirs[args.path]);
        const svg = isFolder
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"><path d="M2 6.5A2.5 2.5 0 0 1 4.5 4h4.4c.7 0 1.3.3 1.8.8l1.7 1.7h7.1A2.5 2.5 0 0 1 22 9v9.5A2.5 2.5 0 0 1 19.5 21h-15A2.5 2.5 0 0 1 2 18.5Z" fill="#3B99FC"/><path d="M2 9h20v9.5A2.5 2.5 0 0 1 19.5 21h-15A2.5 2.5 0 0 1 2 18.5Z" fill="#6BB6FF"/></svg>'
          : '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 24 24"><path d="M5 2.5h8.5L19 8v13.5H5Z" fill="#E8E8ED"/><path d="M13.5 2.5 19 8h-5.5Z" fill="#B7B7BE"/><path d="M5 2.5h8.5L19 8v13.5H5Z" fill="none" stroke="#8E8E93" stroke-width="1.4" stroke-linejoin="round"/></svg>';
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      }
      case "plan_ops": {
        const plan = planOps(args.rootId, args.ops);
        plans.set(plan.planId, plan);
        calls.plans.push({ command, ops: args.ops, planId: plan.planId, steps: plan.steps });
        return plan;
      }
      case "plan_import": {
        const plan = planImport(
          args.rootId,
          args.dropId,
          args.destinationDir,
          args.mode,
          args.items,
        );
        plans.set(plan.planId, plan);
        calls.plans.push({
          command,
          dropId: args.dropId,
          destinationDir: args.destinationDir,
          mode: args.mode,
          items: args.items,
          planId: plan.planId,
        });
        return plan;
      }
      case "next_available_name": {
        const name = nextAvailableName(args.dir, args.name);
        calls.nextNames.push({ dir: args.dir, name: args.name, result: name });
        return name;
      }
      case "apply_plan":
        return applyPlan(args.rootId, args.planId);
      case "undo":
        return undo(args.token);
      case "journal_tail":
        return journalEntries
          .slice()
          .reverse()
          .slice(0, Math.min(args.limit ?? 500, 500));
      case "root_settings":
        return {
          rootId: args.rootId,
          path: ROOT.path,
          automationEnabled: automationRoots.has(ROOT.path),
        };
      case "app_settings":
        return { ...settings };
      case "update_settings":
        Object.assign(settings, args.patch ?? {});
        if (persistSettings) {
          try {
            window.localStorage.setItem(
              settingsStorageKey,
              JSON.stringify(settings),
            );
          } catch {
            // Storage can be unavailable in hardened contexts.
          }
        }
        return { ...settings };
      case "reset_recents":
        recentsList = [];
        currentRoot = null;
        return null;
      case "set_menu_state":
        calls.menuStates.push(args.state);
        return null;
      case "set_root_automation": {
        if (args.enabled) automationRoots.add(ROOT.path);
        else automationRoots.delete(ROOT.path);
        return {
          rootId: args.rootId,
          path: ROOT.path,
          automationEnabled: automationRoots.has(ROOT.path),
        };
      }
      default:
        throw new Error(`unexpected command: ${command}`);
    }
  }

  window.__TAURI_CALLS__ = calls;
  window.__TAURI__ = {
    core: { invoke },
    event: {
      listen: async (name, handler) => {
        const handlers = listeners.get(name) ?? [];
        handlers.push(handler);
        listeners.set(name, handlers);
        return () => {
          const current = listeners.get(name) ?? [];
          listeners.set(
            name,
            current.filter((candidate) => candidate !== handler),
          );
        };
      },
    },
  };
  window.__emit = (name, payload) => {
    (window.__EMITTED__ ??= []).push({ name, payload });
    for (const handler of listeners.get(name) ?? []) handler({ payload });
  };
  window.__FAKE__ = {
    exists,
    dirs: () => dirs,
    list: (dir) => dirs[dir] ?? [],
    listCalls: () => calls.lists.map((call) => call.dir),
    setFailure(dir, message) {
      if (message == null) failures.delete(dir);
      else failures.set(dir, message);
    },
    setPermissionHint(hint) {
      permissionHint = hint ?? null;
    },
    addNode(entry) {
      addNode(entry);
    },
    removeNode(target) {
      removePath(target);
    },
    recordDrop(paths) {
      const id = `drop-${drops.size + 1}`;
      drops.set(id, { paths });
      return id;
    },
    findNode,
    setSizeDelay(ms) {
      sizeDelayMs = Number(ms) || 0;
    },
    deferNextSizeJob() {
      deferNextSizeJobFlag = true;
    },
    emitSizeProgress(done, totalBytes) {
      const job = deferredSizeJob ?? activeSizeJob;
      if (!job) return false;
      job.emitProgress(done, totalBytes);
      return true;
    },
    completeDeferredSizeJob() {
      const job = deferredSizeJob ?? activeSizeJob;
      if (!job) return false;
      job.finish();
      return true;
    },
    setSizeFlags(flags) {
      sizeFlagsOverride = flags ?? null;
    },
    sizeCalls() {
      return calls.sizeCalls;
    },
  };
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  console.log(
    `${ok ? "PASS" : "FAIL"} ${name}${
      detail !== undefined ? ` — ${JSON.stringify(detail)}` : ""
    }`,
  );
}

/**
 * RKS-155 design matrix: capture the ten listed surfaces in both light and
 * dark themes (plus Comfortable and Compact density views) when
 * DESIGN_MATRIX_DIR is set. Runs once (on the DPR-1 pass) and only writes the
 * requested directory; nothing is fabricated when the harness is not run.
 */
async function captureDesignMatrix(browser, consoleErrors) {
  const dir = path.resolve(process.env.DESIGN_MATRIX_DIR);
  fs.mkdirSync(dir, { recursive: true });
  for (const theme of ["light", "dark"]) {
    const matrixPage = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1,
    });
    matrixPage.on("pageerror", (error) =>
      consoleErrors.push(`matrix[${theme}] pageerror: ${error.message}`),
    );
    matrixPage.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(`matrix[${theme}]: ${message.text()}`);
      }
    });
    await matrixPage.addInitScript((themeName) => {
      try {
        window.localStorage.setItem("foldgraph.theme", themeName);
      } catch {
        // Ignore storage restrictions; the theme still resolves to light.
      }
    }, theme);
    await matrixPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
    const shot = async (name) => {
      await matrixPage.screenshot({
        path: path.join(dir, `${name}-${theme}.png`),
      });
    };

    await matrixPage.goto(
      `http://127.0.0.1:${port}/index.html?defaults=1`,
    );
    await matrixPage.waitForSelector(`.dir-group[data-path="${R}"]`, {
      timeout: 15000,
    });
    await matrixPage.waitForTimeout(500);
    await shot("density-comfortable");

    // Graph with selection + search.
    await matrixPage.evaluate((target) => {
      document.querySelector(`.file-row[data-path="${target}"]`)?.click();
    }, `${R}/one.txt`);
    await matrixPage.waitForFunction(
      (target) => window.foldgraph.state.selected === target,
      `${R}/one.txt`,
      { timeout: 4000 },
    );
    await matrixPage.fill("#search-input", "txt");
    await matrixPage.waitForTimeout(700);
    await shot("graph");

    // Inspector.
    if (
      (await matrixPage.evaluate(
        () => document.getElementById("app")?.dataset.inspector,
      )) !== "open"
    ) {
      await matrixPage.click("#btn-inspector");
    }
    await matrixPage.waitForTimeout(350);
    await shot("inspector");
    await matrixPage.click("#btn-inspector");
    await matrixPage.waitForTimeout(150);

    // Minimap.
    await matrixPage.evaluate(() => {
      window.__emit("menu-action", { id: "view.toggleMinimap" });
    });
    await matrixPage.waitForFunction(
      () => document.getElementById("minimap")?.hidden === false,
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(300);
    await shot("minimap");

    // Command palette.
    await matrixPage.keyboard.press("Meta+k");
    await matrixPage.waitForFunction(
      () => document.getElementById("palette-layer")?.hidden === false,
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(250);
    await shot("palette");
    await matrixPage.keyboard.press("Escape");
    await matrixPage.waitForFunction(
      () => document.getElementById("palette-layer")?.hidden === true,
      undefined,
      { timeout: 4000 },
    );

    // Context menu.
    await matrixPage
      .click(`.file-row[data-path="${R}/one.txt"]`, { button: "right" })
      .catch(async () => {
        await matrixPage.evaluate((target) => {
          const element = document.querySelector(
            `.file-row[data-path="${target}"]`,
          );
          const rect = element.getBoundingClientRect();
          element.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: rect.left + 20,
              clientY: rect.top + 10,
            }),
          );
        }, `${R}/one.txt`);
      });
    await matrixPage.waitForFunction(
      () => document.getElementById("context-menu")?.hidden === false,
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(200);
    await shot("context-menu");
    await matrixPage.keyboard.press("Escape");
    await matrixPage.waitForTimeout(200);

    // Settings + Compact density.
    await matrixPage.click("#btn-settings");
    await matrixPage.waitForFunction(
      () =>
        document.getElementById("sheet-layer")?.hidden === false &&
        document.getElementById("sheet-title")?.textContent === "Settings",
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(200);
    await shot("settings");
    await matrixPage.click('.settings-segment:has-text("Compact")');
    await matrixPage.waitForFunction(
      () => window.foldgraph.state.settings.density === "compact",
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(250);
    await matrixPage.click('#sheet-footer button:has-text("Close")');
    await matrixPage.waitForFunction(
      () => document.getElementById("sheet-layer")?.hidden === true,
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(300);
    await shot("density-compact");

    // Journal.
    await matrixPage.click("#btn-journal");
    await matrixPage.waitForFunction(
      () =>
        document.getElementById("sheet-layer")?.hidden === false &&
        document.getElementById("sheet-title")?.textContent === "Journal",
      undefined,
      { timeout: 4000 },
    );
    await matrixPage.waitForTimeout(350);
    await shot("journal");
    await matrixPage.keyboard.press("Escape");
    await matrixPage.waitForFunction(
      () => document.getElementById("sheet-layer")?.hidden === true,
      undefined,
      { timeout: 4000 },
    );

    // Empty state (Archive is an empty folder).
    await matrixPage.evaluate((target) => {
      document.querySelector(`.file-row[data-path="${target}"]`)?.click();
    }, `${R}/Archive`);
    await matrixPage
      .waitForSelector(`.dir-group[data-path="${R}/Archive"] .group-note--empty`, {
        timeout: 4000,
      })
      .catch(() => {});
    await matrixPage.waitForTimeout(350);
    await shot("empty-state");

    // Plan sheet from a conflicting internal move.
    await matrixPage.evaluate(() => window.foldgraph.store.clearSelection());
    await matrixPage.waitForTimeout(420);
    await matrixPage.click(`.file-row[data-path="${R}/Conflict.txt"]`);
    await matrixPage.waitForTimeout(450);
    const workHeader = await matrixPage
      .locator(`.dir-group[data-path="${R}/Work"] .dir-group__header`)
      .boundingBox();
    const conflictRow = await matrixPage
      .locator(`.file-row[data-path="${R}/Conflict.txt"]`)
      .first()
      .boundingBox();
    if (workHeader && conflictRow) {
      await matrixPage.mouse.move(
        conflictRow.x + conflictRow.width / 2,
        conflictRow.y + conflictRow.height / 2,
      );
      await matrixPage.mouse.down();
      await matrixPage.mouse.move(
        conflictRow.x + conflictRow.width / 2 + 12,
        conflictRow.y + conflictRow.height / 2 + 12,
        { steps: 3 },
      );
      await matrixPage.mouse.move(
        workHeader.x + workHeader.width / 2,
        workHeader.y + workHeader.height / 2,
        { steps: 8 },
      );
      await matrixPage.mouse.up();
      await matrixPage
        .waitForSelector(".plan-row", { timeout: 5000 })
        .catch(() => {});
      await matrixPage.waitForTimeout(350);
    }
    await shot("plan-sheet");

    // First-run Welcome surface.
    await matrixPage.goto(
      `http://127.0.0.1:${port}/index.html?welcome=1&firstRun=1`,
    );
    await matrixPage.waitForSelector("#welcome", { timeout: 8000 });
    await matrixPage.waitForTimeout(350);
    await shot("first-run");

    await matrixPage.close();
  }
  console.log(`Design matrix screenshots written to ${dir}`);
}

async function runPass(deviceScaleFactor) {
  console.log(`\n=== Chromium pass, deviceScaleFactor=${deviceScaleFactor} ===`);
  const browser = await chromium.launch();
  const page = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  const consoleErrors = [];
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) =>
    consoleErrors.push(`pageerror: ${error.message}`),
  );
  await page.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await page.goto(`http://127.0.0.1:${port}/index.html`);
  await page.waitForSelector(`[data-path="${R}/Work"]`, { timeout: 15000 });
  // RKS-62: opening a root is lazy, so expand the two shared folders the
  // interaction checks below expect to be open.
  await page.click(`.file-row[data-path="${R}/Work"]`);
  await page.waitForSelector(`.dir-group[data-path="${R}/Work"]`, { timeout: 5000 });
  await page.click(`.file-row[data-path="${R}/Photos"]`);
  await page.waitForSelector(`.dir-group[data-path="${R}/Photos"]`, { timeout: 5000 });
  // Map v2 centres the selected card; frame the whole visible map so the
  // drag-and-drop target search below sees every card on screen.
  await page.waitForTimeout(450);
  await page.evaluate(() => window.foldgraph?.graph?.fit?.());
  await page.waitForTimeout(420);

  const prefix = `dpr${deviceScaleFactor}`;

  check(`${prefix}: boot renders groups`, (await page.locator(".dir-group").count()) >= 3);

  const externalTarget = await findExternalTarget();
  check(`${prefix}: found a right-side group target`, Boolean(externalTarget), externalTarget);

  if (externalTarget) {
    const outside = `${R}/../incoming`;
    const source = `${outside}/dropped.txt`;
    const report = await emitExternal({
      paths: [source],
      point: externalTarget.point,
      copy: false,
    });
    const plan = report.plans.at(-1);
    check(
      `${prefix}: external drop hits the group under the CSS point`,
      plan?.command === "plan_import" &&
        plan.destinationDir === externalTarget.path &&
        plan.mode === "move",
      plan,
    );
    check(
      `${prefix}: imported file appears in the target folder`,
      await page.evaluate(
        ({ dir, name }) =>
          window.__FAKE__
            .list(dir)
            .some((entry) => entry.name === name),
        { dir: externalTarget.path, name: "dropped.txt" },
      ),
    );

    const copyTarget = (await findExternalTarget()) ?? externalTarget;
    const copySource = `${outside}/copied.txt`;
    const copyReport = await emitExternal({
      paths: [copySource],
      point: copyTarget.point,
      copy: true,
    });
    const copyPlan = copyReport.plans.at(-1);
    check(
      `${prefix}: native copy flag selects copy mode`,
      copyPlan?.command === "plan_import" && copyPlan.mode === "copy",
      copyPlan,
    );
    check(
      `${prefix}: copied file lands with a new name if needed`,
      await page.evaluate(
        ({ dir }) =>
          window.__FAKE__
            .list(dir)
            .some((entry) => entry.name.startsWith("copied")),
        { dir: copyTarget.path },
      ),
    );
  }
  async function emitExternal({ paths, point, copy, approve = true }) {
    const before = await page.evaluate(() => ({
      plans: window.__TAURI_CALLS__.plans.length,
      applies: window.__TAURI_CALLS__.applies.length,
      undos: window.__TAURI_CALLS__.undos.length,
    }));
    const dropId = await page.evaluate(
      (batch) => window.__FAKE__.recordDrop(batch),
      paths,
    );
    await page.evaluate(
      ({ dropId, point, copy, paths }) => {
        window.__emit("external-drag", {
          phase: "enter",
          dropId,
          paths,
          position: point,
          copy,
        });
        window.__emit("external-drag", {
          phase: "over",
          dropId: null,
          paths: [],
          position: point,
          copy,
        });
        window.__emit("external-drag", {
          phase: "drop",
          dropId,
          paths,
          position: point,
          copy,
        });
      },
      { dropId, point, copy, paths },
    );
    try {
      await page.waitForFunction(
        (counts) => window.__TAURI_CALLS__.plans.length > counts.plans,
        before,
        { timeout: 8000 },
      );
    } catch (error) {
      const state = await page.evaluate(() => ({
        invoke: window.__TAURI_CALLS__.invoke,
        plans: window.__TAURI_CALLS__.plans,
        applies: window.__TAURI_CALLS__.applies,
        toast: document.getElementById("toast-text")?.textContent ?? null,
        toastHidden: document.getElementById("toast")?.hidden ?? null,
        sheetHidden: document.getElementById("sheet-layer")?.hidden ?? null,
        sheetTitle: document.getElementById("sheet-title")?.textContent ?? null,
        progressHidden: document.getElementById("progress-layer")?.hidden ?? null,
        emitted: window.__EMITTED__ ?? [],
      }));
      console.log("DEBUG after timeout", JSON.stringify(state, null, 2));
      throw error;
    }

    const reviewOpen = await page.evaluate(
      () =>
        document.getElementById("sheet-layer")?.hidden === false &&
        document.querySelector(".plan-sheet") !== null,
    );
    if (reviewOpen && !approve) {
      return page.evaluate(() => ({
        plans: window.__TAURI_CALLS__.plans,
        applies: window.__TAURI_CALLS__.applies,
        reviewOpen: true,
      }));
    }
    if (reviewOpen) {
      await page.click('#sheet-footer button:has-text("Approve")');
    }

    await page.waitForFunction(
      (counts) => window.__TAURI_CALLS__.applies.length > counts.applies,
      before,
      { timeout: 8000 },
    );
    // Let runBatch's refresh and closing progress sheet finish before the next
    // batch: the sheet covers the window and would swallow the next drop.
    await page
      .waitForFunction(
        () =>
          document.getElementById("progress-layer")?.hidden !== false &&
          document.getElementById("sheet-layer")?.hidden !== false,
        undefined,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.waitForTimeout(150);
    return page.evaluate(() => ({
      plans: window.__TAURI_CALLS__.plans,
      applies: window.__TAURI_CALLS__.applies,
      reviewOpen: false,
    }));
  }

  async function approvePlanSheet() {
    const before = await page.evaluate(
      () => window.__TAURI_CALLS__.applies.length,
    );
    await page.click('#sheet-footer button:has-text("Approve")');
    await page.waitForFunction(
      (count) => window.__TAURI_CALLS__.applies.length > count,
      before,
      { timeout: 8000 },
    );
    await page
      .waitForFunction(
        () =>
          document.getElementById("progress-layer")?.hidden !== false &&
          document.getElementById("sheet-layer")?.hidden !== false,
        undefined,
        { timeout: 8000 },
      )
      .catch(() => {});
    await page.waitForTimeout(150);
  }

  /** Resolve a group header that a halved x coordinate would not hit. */
  async function findExternalTarget() {
    return page.evaluate(() => {
      const groups = [...document.querySelectorAll(".dir-group")];
      for (const group of groups) {
        const header = group.querySelector(".dir-group__header");
        if (!header) continue;
        const rect = header.getBoundingClientRect();
        const point = {
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
        };
        if (point.x < 420) continue;
        if (point.x > window.innerWidth - 12 || point.y > window.innerHeight - 12) {
          continue;
        }
        const hit = document.elementFromPoint(point.x, point.y);
        if (!hit || !hit.closest("[data-drop-path]")) continue;
        const halved = document.elementFromPoint(point.x / 2, point.y);
        const halvedPath =
          halved?.closest("[data-drop-path]")?.dataset.dropPath ?? null;
        if (halvedPath === group.dataset.dropPath) continue;
        return { point, path: group.dataset.dropPath };
      }
      return null;
    });
  }

  // Empty canvas targets the open root (plan step 5: root over empty canvas).
  await page.evaluate(() => window.foldgraph?.graph?.fit?.());
  const canvasPoint = await page.evaluate(() => {
    for (let y = 700; y < 980; y += 20) {
      for (let x = 700; x < 1450; x += 20) {
        const element = document.elementFromPoint(x, y);
        if (!element) continue;
        const holder = element.closest("[data-drop-path]");
        if (holder && holder.id === "viewport") return { x, y };
      }
    }
    return null;
  });
  if (canvasPoint) {
    const report = await emitExternal({
      paths: [`${R}/../incoming/canvas.txt`],
      point: canvasPoint,
      copy: false,
    });
    const plan = report.plans.at(-1);
    check(
      `${prefix}: empty canvas targets the open root`,
      plan?.command === "plan_import" && plan.destinationDir === R,
      plan,
    );
  } else {
    check(`${prefix}: empty canvas targets the open root`, false, "no empty canvas point");
  }

  // A duplicate drop reviews in the Plan Sheet instead of a bare toast.
  const warningReport = await emitExternal({
    paths: [`${R}/../incoming/a/same.txt`, `${R}/../incoming/b/same.txt`],
    point: canvasPoint ?? externalTarget?.point,
    copy: false,
    approve: false,
  });
  const warningPlan = warningReport.plans.at(-1);
  const warningView = await page.evaluate(() => ({
    sheetTitle: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".plan-row").length,
    warnings: document.querySelector(".sheet__warnings")?.textContent ?? "",
  }));
  check(
    `${prefix}: warning-only plans review in the Plan Sheet`,
    warningReport.reviewOpen === true &&
      warningPlan?.items?.length === 2 &&
      warningView.sheetTitle === "Review plan" &&
      warningView.rows === 1 &&
      warningView.warnings.includes("duplicate drop"),
    { items: warningPlan?.items, ...warningView },
  );
  await approvePlanSheet();

  // Five-item multi-select, one plan, one undo.
  await page.click("#btn-files");
  await page.waitForTimeout(250);
  const five = ["one.txt", "two.txt", "three.txt", "four.txt", "five.txt"];
  await page.click(`[data-path="${R}/one.txt"]`);
  for (const name of five.slice(1)) {
    await page.click(`[data-path="${R}/${name}"]`, { modifiers: ["Meta"] });
  }
  const selectionCount = await page.evaluate(
    () => window.foldgraph?.state?.selection?.size ?? 0,
  );
  check(`${prefix}: five rows selected`, selectionCount === 5, selectionCount);

  const workHeader = await page
    .locator(`[data-path="${R}/Work"] .dir-group__header`)
    .boundingBox();
  const sourceRow = await page
    .locator(`[data-path="${R}/five.txt"]`)
    .boundingBox();
  if (workHeader && sourceRow) {
    await page.mouse.move(
      sourceRow.x + sourceRow.width / 2,
      sourceRow.y + sourceRow.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      sourceRow.x + sourceRow.width / 2 + 12,
      sourceRow.y + sourceRow.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      workHeader.x + workHeader.width / 2,
      workHeader.y + workHeader.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForTimeout(500);
  }
  const moveCall = await page.evaluate(() =>
    [...window.__TAURI_CALLS__.plans]
      .reverse()
      .find(
        (plan) =>
          plan.command === "plan_ops" &&
          plan.ops?.filter((operation) => operation.kind === "move").length === 5,
      ),
  );
  check(
    `${prefix}: five selected rows move in one plan`,
    Boolean(moveCall) && moveCall.ops.length === 5,
    moveCall?.ops?.length,
  );
  check(
    `${prefix}: the move landed in the target folder`,
    await page.evaluate(
      ({ dir, names }) =>
        names.every((name) =>
          window.__FAKE__.list(dir).some((entry) => entry.name === name),
        ),
      { dir: `${R}/Work`, names: five.map((name) => `${name}`) },
    ),
  );

  await page.click("#btn-undo");
  await page.waitForTimeout(500);
  const undone = await page.evaluate(
    (root) =>
      ["one", "two", "three", "four", "five"].every((name) =>
        window.__FAKE__
          .list(root)
          .some((entry) => entry.name === `${name}.txt`),
      ),
    R,
  );
  check(`${prefix}: one Undo restores all five rows`, undone);

  // Folder into its own descendant is rejected before planning.
  const plansBefore = await page.evaluate(
    () => window.__TAURI_CALLS__.plans.length,
  );
  const workGroup = await page
    .locator(`[data-path="${R}/Work"] .dir-group__header`)
    .boundingBox();
  const deepGroup =
    (await page
      .locator(`[data-path="${R}/Work/Deep"] .dir-group__header`)
      .boundingBox()
      .catch(() => null)) ??
    (await page
      .locator(`[data-path="${R}/Work/Deep"]`)
      .first()
      .boundingBox()
      .catch(() => null));
  if (workGroup && deepGroup) {
    await page.mouse.move(
      workGroup.x + workGroup.width / 2,
      workGroup.y + workGroup.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      workGroup.x + workGroup.width / 2 + 12,
      workGroup.y + workGroup.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      deepGroup.x + deepGroup.width / 2,
      deepGroup.y + deepGroup.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  const afterDescendant = await page.evaluate(
    () => window.__TAURI_CALLS__.plans.length,
  );
  const descendantToast = await page.evaluate(
    () => document.getElementById("toast-text")?.textContent ?? "",
  );
  check(
    `${prefix}: folder into its own descendant is blocked before planning`,
    afterDescendant === plansBefore &&
      descendantToast.includes("can’t be moved into itself"),
    { afterDescendant, plansBefore, toast: descendantToast },
  );

  // Plan Sheet: review every step, reject without mutating, then approve
  // Keep Both and verify the re-plan used a free name.
  async function openConflictPlanSheet() {
    await page.evaluate(() => window.foldgraph.store.clearSelection());
    await page.waitForTimeout(420);
    await page.click(`[data-path="${R}/Conflict.txt"]`);
    // Map v2 centres the selected card with a 350 ms camera move before the
    // drag coordinates are measured.
    await page.waitForTimeout(420);
    const workHeader = await page
      .locator(`[data-path="${R}/Work"] .dir-group__header`)
      .boundingBox();
    const conflictRow = await page
      .locator(`[data-path="${R}/Conflict.txt"]`)
      .first()
      .boundingBox();
    if (!workHeader || !conflictRow) return false;
    await page.mouse.move(
      conflictRow.x + conflictRow.width / 2,
      conflictRow.y + conflictRow.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      conflictRow.x + conflictRow.width / 2 + 12,
      conflictRow.y + conflictRow.height / 2 + 12,
      { steps: 3 },
    );
    await page.mouse.move(
      workHeader.x + workHeader.width / 2,
      workHeader.y + workHeader.height / 2,
      { steps: 8 },
    );
    await page.mouse.up();
    await page.waitForSelector(".plan-row", { timeout: 5000 });
    return true;
  }

  const planSheetOpened = await openConflictPlanSheet();
  const planView = await page.evaluate(() => ({
    title: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".plan-row").length,
    badge: document.querySelector(".plan-row__badge")?.textContent ?? "",
    active: document.querySelector(".plan-choice.is-active")?.textContent ?? "",
    meta: document.querySelector(".plan-row__meta")?.textContent ?? "",
    approveEnabled: [...document.querySelectorAll("#sheet-footer button")].some(
      (button) => button.textContent === "Approve" && !button.disabled,
    ),
  }));
  check(
    `${prefix}: Plan Sheet shows source, destination, bytes, conflict, and defaults to Keep Both`,
    planSheetOpened &&
      planView.title === "Review plan" &&
      planView.rows >= 1 &&
      planView.badge === "Already exists" &&
      planView.active === "Keep Both" &&
      planView.meta.includes("involved") &&
      planView.approveEnabled,
    planView,
  );

  await page.hover(".plan-row");
  const highlighted = await page.evaluate(
    ({ source, destination }) => ({
      source: document
        .querySelector(`.file-row[data-path="${source}"], .dir-group[data-path="${source}"]`)
        ?.classList.contains("is-plan-source"),
      destination: document
        .querySelector(
          `.file-row[data-path="${destination}"], .dir-group[data-path="${destination}"]`,
        )
        ?.classList.contains("is-plan-destination"),
    }),
    { source: `${R}/Conflict.txt`, destination: `${R}/Work/Conflict.txt` },
  );
  check(
    `${prefix}: hovering a plan row highlights source and destination nodes`,
    highlighted.source === true && highlighted.destination === true,
    highlighted,
  );
  await page.hover("#sheet-footer");
  const highlightCleared = await page.evaluate(
    () => document.querySelectorAll(".is-plan-source, .is-plan-destination").length,
  );
  check(
    `${prefix}: leaving the plan row clears the graph highlight`,
    highlightCleared === 0,
    highlightCleared,
  );

  const appliesBeforeReject = await page.evaluate(
    () => window.__TAURI_CALLS__.applies.length,
  );
  await page.click('#sheet-footer button:has-text("Reject")');
  await page.waitForTimeout(250);
  const rejected = await page.evaluate(
    ({ root, work }) => ({
      applies: window.__TAURI_CALLS__.applies.length,
      sheetHidden: document.getElementById("sheet-layer")?.hidden === true,
      source: window.__FAKE__.exists(`${root}/Conflict.txt`),
      destination: window.__FAKE__.exists(`${work}/Conflict.txt`),
      highlighted: document.querySelectorAll(".is-plan-source, .is-plan-destination").length,
    }),
    { root: R, work: `${R}/Work` },
  );
  check(
    `${prefix}: Reject leaves both files untouched and applies nothing`,
    rejected.applies === appliesBeforeReject &&
      rejected.sheetHidden &&
      rejected.source &&
      rejected.destination &&
      rejected.highlighted === 0,
    { appliesBeforeReject, ...rejected },
  );

  const reopened = await openConflictPlanSheet();
  await page.click('.plan-choice-group .plan-choice:has-text("Keep Both")');
  await approvePlanSheet();
  const keepPlan = await page.evaluate(() =>
    [...window.__TAURI_CALLS__.plans]
      .reverse()
      .find(
        (plan) =>
          plan.command === "plan_ops" &&
          plan.ops?.some((operation) => operation.destinationName),
      ),
  );
  const keepOutcome = await page.evaluate(
    (work) => ({
      original: window.__FAKE__.list(work).some((entry) => entry.name === "Conflict.txt"),
      copy: window.__FAKE__.list(work).some((entry) => entry.name === "Conflict 2.txt"),
    }),
    `${R}/Work`,
  );
  check(
    `${prefix}: Approve Keep Both re-plans with a free destinationName and applies it`,
    reopened &&
      Boolean(keepPlan) &&
      keepPlan.ops.some(
        (operation) => operation.destinationName === "Conflict 2.txt",
      ) &&
      keepOutcome.original &&
      keepOutcome.copy,
    { ops: keepPlan?.ops, ...keepOutcome },
  );

  // The journal is read-only and lists plan ids, results, and undo tokens.
  await page.click("#btn-journal");
  await page.waitForSelector(".journal-row", { timeout: 5000 });
  const journalView = await page.evaluate(() => ({
    title: document.getElementById("sheet-title")?.textContent ?? "",
    rows: document.querySelectorAll(".journal-row").length,
    text: document.querySelector(".journal-list")?.textContent ?? "",
  }));
  check(
    `${prefix}: Journal lists recent entries with plan, result, and undo token`,
    journalView.title === "Journal" &&
      journalView.rows > 0 &&
      journalView.text.includes("Plan: plan-") &&
      journalView.text.includes("Undo: undo-") &&
      journalView.text.includes("completed"),
    journalView,
  );
  await page.click('#sheet-footer button:has-text("Close")');
  await page.waitForTimeout(150);

  // Context menu has the nine T5 actions.
  await page.click(`[data-path="${R}/Archive"]`, { button: "right" });
  await page.waitForTimeout(250);
  const menuLabels = await page.evaluate(() =>
    [...document.querySelectorAll("#context-menu .context-menu__item")]
      .map((item) => item.textContent.trim())
      .filter(Boolean),
  );
  check(
    `${prefix}: context menu lists the nine actions`,
    menuLabels.length === 9 &&
      ["Open", "Reveal", "Rename", "New Folder", "Copy", "Move To…", "Move to Trash", "Copy Path", "Get Info"].every(
        (label) => menuLabels.some((text) => text.startsWith(label)),
      ),
    menuLabels,
  );
  await page.keyboard.press("Escape");

  // M4 keyboard navigation. The earlier harness never pressed a navigation
  // key, so a ReferenceError in visibleOrder() shipped green; these checks run
  // the real handlers on real rows.
  async function focusTreeRow(target) {
    return page.evaluate((path) => {
      const row =
        [...document.querySelectorAll(".file-row")].find(
          (candidate) => candidate.dataset.path === path,
        ) ??
        [...document.querySelectorAll(".dir-group")].find(
          (candidate) => candidate.dataset.path === path,
        )?.querySelector(".dir-group__header");
      row?.focus({ preventScroll: true });
      return Boolean(row);
    }, target);
  }

  async function lastMenuState() {
    await page.waitForTimeout(120);
    return page.evaluate(
      () => window.__TAURI_CALLS__.menuStates.at(-1) ?? null,
    );
  }

  const workPath = `${R}/Work`;
  const deepPath = `${R}/Work/Deep`;
  const orderView = await page.evaluate(() => ({
    paths: window.foldgraph.store.visibleOrder().map((entry) => entry.path),
  }));
  check(
    `${prefix}: visible order is one keyboard stop per item`,
    orderView.paths[0] === R &&
      orderView.paths.includes(workPath) &&
      orderView.paths.includes(deepPath) &&
      orderView.paths.filter((path) => path === workPath).length === 1,
    orderView.paths,
  );

  await focusTreeRow(workPath);
  const archiveMenu = await lastMenuState();
  check(
    `${prefix}: menu state enables Rename and Trash for a folder selection`,
    archiveMenu?.canRename === true &&
      archiveMenu?.canTrash === true &&
      archiveMenu?.canGoUp === true,
    archiveMenu,
  );

  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(80);
  const downView = await page.evaluate(() => ({
    selected: window.foldgraph.state.selected,
    focused: document.activeElement?.dataset.path ?? null,
  }));
  check(
    `${prefix}: ArrowDown moves to the next visible row`,
    downView.selected === deepPath && downView.focused === deepPath,
    downView,
  );

  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(80);
  check(
    `${prefix}: ArrowUp returns to the previous row`,
    await page.evaluate(
      (path) =>
        window.foldgraph.state.selected === path &&
        document.activeElement?.dataset.path === path,
      workPath,
    ),
  );

  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(80);
  check(
    `${prefix}: ArrowRight enters the first child of an expanded folder`,
    await page.evaluate(
      (path) => window.foldgraph.state.selected === path,
      deepPath,
    ),
  );

  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(80);
  check(
    `${prefix}: ArrowLeft on a collapsed folder selects its parent`,
    await page.evaluate(
      (path) => window.foldgraph.state.selected === path,
      workPath,
    ),
  );

  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(150);
  check(
    `${prefix}: ArrowLeft collapses an expanded folder`,
    await page.evaluate(
      (path) => window.foldgraph.state.selected === path,
      workPath,
    ) &&
      (await page.locator(`[data-path="${deepPath}"]`).count()) === 0,
  );

  await page.keyboard.press("ArrowRight");
  await page.waitForSelector(`[data-path="${deepPath}"]`, { timeout: 5000 });
  check(
    `${prefix}: ArrowRight re-expands the folder`,
    await page.evaluate(
      (path) => window.foldgraph.state.selected === path,
      workPath,
    ),
  );

  await page.keyboard.press("Home");
  await page.waitForTimeout(80);
  const homeView = await page.evaluate(() => ({
    selected: window.foldgraph.state.selected,
    header: Boolean(document.activeElement?.closest(".dir-group__header")),
  }));
  check(
    `${prefix}: Home focuses the root group header`,
    homeView.selected === R && homeView.header === true,
    homeView,
  );

  await page.keyboard.press("End");
  await page.waitForTimeout(80);
  const endView = await page.evaluate(() => ({
    selected: window.foldgraph.state.selected,
    focused: document.activeElement?.dataset.path ?? null,
    last: window.foldgraph.store.visibleOrder().at(-1)?.path ?? null,
  }));
  check(
    `${prefix}: End focuses the last visible row`,
    endView.selected === endView.last && endView.focused === endView.last,
    endView,
  );

  // Space previews the inspector for the selected node; Escape closes it.
  await focusTreeRow(workPath);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(80);
  await page.keyboard.press("Space");
  await page.waitForTimeout(80);
  const previewOpen = await page.evaluate(() => ({
    open: document.getElementById("app")?.dataset.inspector === "open",
    selected: window.foldgraph.state.selected,
  }));
  check(
    `${prefix}: Space opens the inspector preview`,
    previewOpen.open === true && previewOpen.selected === deepPath,
    previewOpen,
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(80);
  check(
    `${prefix}: Escape closes the inspector preview`,
    await page.evaluate(
      () => document.getElementById("app")?.dataset.inspector === "closed",
    ),
  );

  // A focused fold button keeps its native Space activation instead of the
  // app handler stealing Space for the inspector.
  async function foldButton() {
    return page.evaluate((path) => {
      const button = document.querySelector(
        `.dir-group[data-path="${path}"] .dir-group__fold`,
      );
      button?.focus();
      return Boolean(button);
    }, workPath);
  }

  const foldFocused = await foldButton();
  await page.keyboard.press("Space");
  await page.waitForTimeout(120);
  const folded = await page.evaluate(
    (path) => ({
      folded: window.foldgraph.state.folded.has(path),
      inspector: document.getElementById("app")?.dataset.inspector,
    }),
    workPath,
  );
  check(
    `${prefix}: Space on a fold button folds the group instead of opening the inspector`,
    foldFocused === true &&
      folded.folded === true &&
      folded.inspector === "closed",
    folded,
  );
  await foldButton();
  await page.keyboard.press("Space");
  await page.waitForTimeout(120);
  check(
    `${prefix}: Space again unfolds the group`,
    await page.evaluate(
      (path) => !window.foldgraph.state.folded.has(path),
      workPath,
    ),
  );

  // Activating a fold button rebuilds the tree. Focus must return to the group
  // row so the tree keys keep working instead of dying on the detached button
  // or pointing ArrowRight at the stale selection.
  await foldButton();
  await page.keyboard.press("Space");
  await page.waitForTimeout(120);
  const afterFoldFocus = await page.evaluate(
    (path) => ({
      folded: window.foldgraph.state.folded.has(path),
      focused: document.activeElement?.dataset.path ?? null,
    }),
    workPath,
  );
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(150);
  const afterFoldArrow = await page.evaluate(
    (path) => ({
      folded: window.foldgraph.state.folded.has(path),
      focused: document.activeElement?.dataset.path ?? null,
    }),
    workPath,
  );
  check(
    `${prefix}: ArrowRight re-expands a group after its fold button was used`,
    afterFoldFocus.folded === true &&
      afterFoldFocus.focused === workPath &&
      afterFoldArrow.folded === false &&
      afterFoldArrow.focused === workPath,
    { afterFoldFocus, afterFoldArrow },
  );

  // A graph fold button is part of the tree: arrows navigate from its group
  // while Enter/Space stay with the button.
  await page.evaluate((path) => {
    document
      .querySelector(`.dir-group[data-path="${path}"] .dir-group__fold`)
      ?.focus();
  }, workPath);
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(120);
  check(
    `${prefix}: arrows still navigate while a graph fold button has focus`,
    await page.evaluate(
      (path) => window.foldgraph.state.selected === path,
      deepPath,
    ),
  );

  // RKS-62: clicking a folded accordion header unfolds the branch.
  await foldButton();
  await page.keyboard.press("Space");
  await page.waitForTimeout(120);
  await page.click(`.dir-group[data-path="${workPath}"] .dir-group__title`);
  await page.waitForTimeout(120);
  const headerUnfolded = await page.evaluate(
    (path) => ({
      folded: window.foldgraph.state.folded.has(path),
      expanded: window.foldgraph.state.expanded.has(path),
      rows: document.querySelectorAll(
        `.dir-group[data-path="${path}"] .file-row`,
      ).length,
    }),
    workPath,
  );
  check(
    `${prefix}: clicking a folded group header unfolds the branch`,
    headerUnfolded.folded === false &&
      headerUnfolded.expanded === true &&
      headerUnfolded.rows > 0,
    headerUnfolded,
  );

  // Cmd/Ctrl+Delete asks before trashing; Escape cancels the confirm sheet.
  await focusTreeRow(workPath);
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(80);
  const appliesBeforeTrash = await page.evaluate(
    () => window.__TAURI_CALLS__.applies.length,
  );
  await page.keyboard.press("Meta+Delete");
  await page.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent ===
        "Move 1 item to Trash?",
    undefined,
    { timeout: 5000 },
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 5000 },
  );
  const trashCancelled = await page.evaluate(
    (path) => ({
      exists: window.__FAKE__.exists(path),
      applies: window.__TAURI_CALLS__.applies.length,
    }),
    deepPath,
  );
  check(
    `${prefix}: Escape cancels the trash confirmation without applying`,
    trashCancelled.exists === true &&
      trashCancelled.applies === appliesBeforeTrash,
    trashCancelled,
  );

  // Return rename on an expanded folder: exactly one inline editor, then the
  // edit commits and Cmd/Ctrl+Z restores the old name. Return targets the row
  // that owns focus (`activeTreePath`), not the current selection.
  await focusTreeRow(`${R}/Archive`);
  const renameMenu = await lastMenuState();
  check(
    `${prefix}: menu state follows a single row selection`,
    renameMenu?.canRename === true && renameMenu?.canTrash === true,
    renameMenu,
  );
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.activeElement?.classList?.contains("inline-editor"),
    undefined,
    { timeout: 5000 },
  );
  const editorCount = await page.locator(".inline-editor").count();
  const editorValue = await page.evaluate(
    () => document.activeElement?.value ?? null,
  );
  check(
    `${prefix}: Return opens exactly one inline editor for an expanded folder`,
    editorCount === 1 && editorValue === "Archive",
    { editorCount, editorValue },
  );
  const editingMenu = await lastMenuState();
  check(
    `${prefix}: menu state disables rename and trash while typing`,
    editingMenu?.canRename === false && editingMenu?.canTrash === false,
    editingMenu,
  );
  await page.keyboard.type("Archive 2");
  await page.keyboard.press("Enter");
  await page.waitForSelector(`[data-path="${R}/Archive 2"]`, {
    timeout: 8000,
  });
  await page.waitForFunction(
    () =>
      (document.getElementById("announcer")?.textContent ?? "").includes(
        "Renamed to Archive 2",
      ),
    undefined,
    { timeout: 5000 },
  );
  check(
    `${prefix}: Return rename commits and announces the new name`,
    (await page.locator(".inline-editor").count()) === 0 &&
      (await page.evaluate(
        (path) => window.__FAKE__.exists(path),
        `${R}/Archive 2`,
      )),
  );
  await page
    .waitForFunction(
      () => document.getElementById("progress-layer")?.hidden !== false,
      undefined,
      { timeout: 8000 },
    )
    .catch(() => {});
  await page.keyboard.press("Meta+z");
  await page.waitForSelector(`[data-path="${R}/Archive"]`, { timeout: 8000 });
  const undoMenu = await lastMenuState();
  check(
    `${prefix}: Cmd/Ctrl+Z undoes the rename and restores the old name`,
    (await page.locator(`[data-path="${R}/Archive 2"]`).count()) === 0 &&
      (await page.evaluate(
        (path) => window.__FAKE__.exists(path),
        `${R}/Archive`,
      )) &&
      undoMenu?.canRedo === true,
    undoMenu,
  );

  // The watcher set is the root plus expanded folders, never the whole tree.
  const watchSet = await page.evaluate(
    (root) => window.__TAURI_CALLS__.watches.at(-1) ?? null,
    R,
  );
  check(
    `${prefix}: watch set covers the root and expanded folders`,
    Boolean(watchSet) &&
      watchSet.dirs.includes(R) &&
      watchSet.dirs.includes(`${R}/Work`) &&
      watchSet.dirs.includes(`${R}/Photos`),
    watchSet,
  );

  // An fs-changed event re-lists exactly the affected directory and patches
  // the row in without a reload. Select the card first: a sixth child would
  // otherwise land behind the 5-row preview (RKS-63) and never be visible.
  await page.evaluate(() => {
    if (!window.foldgraph.state.filters.showFiles) {
      document.getElementById("btn-files").click();
    }
  });
  const workDir = `${R}/Work`;
  // The card can sit under the toolbar after earlier camera moves; dispatch the
  // header click directly so the setup does not depend on overlay geometry.
  await page.evaluate((dir) => {
    document
      .querySelector(`.dir-group[data-path="${dir}"] .dir-group__header`)
      ?.click();
  }, workDir);
  const addMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ workDir }) => {
    window.__FAKE__.addNode({
      id: `${workDir}/watched.txt`,
      parentId: workDir,
      name: "watched.txt",
      path: `${workDir}/watched.txt`,
      kind: "file",
      isSymlink: false,
      isPackage: false,
      isHidden: false,
      hasChildren: null,
      childCount: null,
      size: 10,
      modifiedAt: 1765000000,
      error: null,
    });
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { workDir });
  await page.waitForSelector(`[data-path="${workDir}/watched.txt"]`, {
    timeout: 8000,
  });
  const addLists = await page.evaluate(
    (mark) => window.__TAURI_CALLS__.lists.slice(mark).map((call) => call.dir),
    addMark,
  );
  check(
    `${prefix}: fs-changed re-lists only the changed directory`,
    addLists.length === 1 && addLists[0] === workDir,
    addLists,
  );

  const removeMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ workDir }) => {
    window.__FAKE__.removeNode(`${workDir}/watched.txt`);
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { workDir });
  await page.waitForFunction(
    (path) => !document.querySelector(`[data-path="${path}"]`),
    `${workDir}/watched.txt`,
    { timeout: 8000 },
  );
  const removeLists = await page.evaluate(
    (mark) => window.__TAURI_CALLS__.lists.slice(mark).map((call) => call.dir),
    removeMark,
  );
  check(
    `${prefix}: an external delete removes the row and re-lists only its folder`,
    removeLists.length === 1 && removeLists[0] === workDir,
    removeLists,
  );

  // Focus re-lists root + expanded dirs, patches in place, and keeps the
  // selection and the pan/zoom transform.
  await page.evaluate((path) => {
    document
      .querySelector(`.dir-group[data-path="${path}"] .dir-group__header`)
      ?.click();
  }, workDir);
  // Map v2 selection centres the focused card over a 350 ms camera move.
  await page.waitForTimeout(420);
  const transformBefore = await page.evaluate(
    () => document.getElementById("world")?.style.transform ?? null,
  );
  const focusMark = await page.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await page.evaluate(({ photos }) => {
    window.__FAKE__.addNode({
      id: `${photos}/focus.txt`,
      parentId: photos,
      name: "focus.txt",
      path: `${photos}/focus.txt`,
      kind: "file",
      isSymlink: false,
      isPackage: false,
      isHidden: false,
      hasChildren: null,
      childCount: null,
      size: 4,
      modifiedAt: 1765000000,
      error: null,
    });
    window.dispatchEvent(new Event("focus"));
  }, { photos: `${R}/Photos` });
  await page.waitForSelector(`[data-path="${R}/Photos/focus.txt"]`, {
    timeout: 8000,
  });
  const focusState = await page.evaluate(
    (oldTransform) => ({
      selected: window.foldgraph.state.selected,
      transform: document.getElementById("world")?.style.transform ?? null,
      oldTransform,
      lists: window.__TAURI_CALLS__.lists.map((call) => call.dir),
    }),
    transformBefore,
  );
  check(
    `${prefix}: focus rescan patches in place and keeps selection/transform`,
    focusState.selected === workDir &&
      focusState.transform === focusState.oldTransform,
    { selected: focusState.selected, transform: focusState.transform },
  );
  const focusLists = focusState.lists.slice(focusMark);
  check(
    `${prefix}: focus rescan re-lists root and expanded folders`,
    focusLists.includes(R) &&
      focusLists.includes(workDir) &&
      focusLists.includes(`${R}/Photos`),
    focusLists,
  );

  // Permission failure: a TCC hint appears once, automatic rescans stop, and
  // only Grant Access + focus retries the blocked directory.
  await page.evaluate(({ root, workDir }) => {
    window.__FAKE__.setPermissionHint({
      area: "documents",
      path: root,
      message:
        "FoldGraph cannot read Documents because macOS has not granted access.",
      canOpenSettings: true,
    });
    window.__FAKE__.setFailure(
      workDir,
      `list_children: cannot read ${workDir}: Permission denied (os error 13) (check the folder permissions, or grant access in system settings)`,
    );
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: workDir,
      removed: false,
    });
  }, { root: R, workDir });
  await page.waitForSelector(".banner--permission", { timeout: 8000 });
  const permissionBanner = await page.evaluate(() => ({
    text: document.querySelector(".banner--permission .banner__text")?.textContent ?? "",
    labels: [...document.querySelectorAll(".banner--permission .banner__button")].map(
      (button) => button.textContent,
    ),
  }));
  check(
    `${prefix}: permission failure shows a Grant Access banner once`,
    permissionBanner.labels.includes("Grant Access") &&
      permissionBanner.labels.includes("Dismiss") &&
      permissionBanner.text.includes("Documents"),
    permissionBanner,
  );

  const permissionMark = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );

  await page.waitForTimeout(900);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(700);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(700);
  const blockedLists = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  check(
    `${prefix}: a denied directory is not retried by focus alone`,
    blockedLists === permissionMark,
    { blockedLists, permissionMark },
  );

  await page.click('.banner--permission .banner__button:has-text("Grant Access")');
  await page.waitForTimeout(250);
  const granted = await page.evaluate(() => ({
    privacy: window.__TAURI_CALLS__.privacy,
    text: document.querySelector(".banner--permission .banner__text")?.textContent ?? "",
    labels: [...document.querySelectorAll(".banner--permission .banner__button")].map(
      (button) => button.textContent,
    ),
  }));
  check(
    `${prefix}: Grant Access opens privacy settings and asks for a focus retry`,
    granted.privacy === 1 && granted.text.includes("click back into this window"),
    granted,
  );

  await page.waitForTimeout(900);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForFunction(
    (count) =>
      window.__TAURI_CALLS__.lists.filter((call) => call.dir === count.dir)
        .length > count.before,
    { dir: workDir, before: blockedLists },
    { timeout: 8000 },
  );
  const retried = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  check(
    `${prefix}: Grant Access plus focus retries the blocked directory`,
    retried > blockedLists,
    { retried, blockedLists },
  );

  // The still-denied retry re-offers the banner once but must not be retried
  // by later focus events; clearing the failure lets the next grant retry
  // succeed, which retires the banner and reloads the directory.
  await page.waitForSelector(
    '.banner--permission .banner__button:has-text("Grant Access")',
    { timeout: 8000 },
  );
  const deniedAfterGrant = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(700);
  const stillDenied = await page.evaluate(
    (dir) => window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir).length,
    workDir,
  );
  check(
    `${prefix}: a denied post-grant retry is not repeated by focus`,
    stillDenied === deniedAfterGrant,
    { stillDenied, deniedAfterGrant },
  );

  await page.evaluate((dir) => window.__FAKE__.setFailure(dir, null), workDir);
  await page.click('.banner--permission .banner__button:has-text("Grant Access")');
  await page.waitForTimeout(900);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForFunction(
    (path) =>
      document.getElementById("banner")?.hidden === true &&
      [...document.querySelectorAll(".file-row")].some(
        (row) => row.dataset.path === path,
      ),
    `${workDir}/Deep`,
    { timeout: 8000 },
  );
  const retiredBanner = await page.evaluate(
    (path) => ({
      hidden: document.getElementById("banner")?.hidden === true,
      permission: Boolean(document.querySelector(".banner--permission")),
      row: [...document.querySelectorAll(".file-row")].some(
        (row) => row.dataset.path === path,
      ),
    }),
    `${workDir}/Deep`,
  );
  check(
    `${prefix}: a successful post-grant retry retires the permission banner`,
    retiredBanner.hidden === true &&
      retiredBanner.permission === false &&
      retiredBanner.row === true,
    retiredBanner,
  );

  // Root disappearance: the existing Locate/Close banner, and Close returns to
  // the welcome state without a crash.
  await page.evaluate((root) => {
    window.__FAKE__.setFailure(
      root,
      `list_children: path does not exist: ${root}`,
    );
    window.dispatchEvent(new Event("focus"));
  }, R);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll("#banner .banner__button")].some(
        (button) => button.textContent === "Locate",
      ),
    undefined,
    { timeout: 8000 },
  );
  const missingBanner = await page.evaluate(() => ({
    labels: [...document.querySelectorAll("#banner .banner__button")].map(
      (button) => button.textContent,
    ),
    text: document.getElementById("banner")?.textContent ?? "",
  }));
  check(
    `${prefix}: a missing root shows the Locate/Close banner`,
    missingBanner.labels.includes("Locate") &&
      missingBanner.labels.includes("Close") &&
      missingBanner.text.includes("no longer available"),
    missingBanner,
  );
  await page.click('#banner .banner__button:has-text("Close")');
  await page.waitForFunction(
    () => window.foldgraph.state.view === "welcome",
    undefined,
    { timeout: 5000 },
  );
  check(
    `${prefix}: Close from the missing-root banner returns to welcome`,
    await page.evaluate(
      () =>
        window.foldgraph.state.view === "welcome" &&
        document.getElementById("welcome")?.hidden === false,
    ),
  );

  // M4/RKS-153: a returning profile has no first-run modal or coach tips, the
  // native menu action reaches the Settings sheet, and a menu toggle persists
  // through the bus.
  check(
    `${prefix}: returning profile skips the first-run modal and coach tips`,
    await page.evaluate(
      () =>
        document.getElementById("sheet-layer")?.hidden === true &&
        window.foldgraph.state.settings.firstRunComplete === true &&
        document.getElementById("coach-tips")?.hidden === true,
    ),
  );
  check(
    `${prefix}: the live announcer is visually hidden`,
    await page.evaluate(() => {
      const region = document.getElementById("announcer");
      return (
        Boolean(region) &&
        region.classList.contains("sr-only") &&
        getComputedStyle(region).position === "absolute" &&
        getComputedStyle(region).width === "1px"
      );
    }),
  );
  await page.evaluate(() => window.__emit("menu-action", { id: "app.settings" }));
  await page.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent === "Settings",
    undefined,
    { timeout: 5000 },
  );
  const settingsView = await page.evaluate(() => ({
    title: document.getElementById("sheet-title")?.textContent ?? "",
    selects: [...document.querySelectorAll(".settings-select")].map(
      (select) => select.options.length,
    ),
    sections: [...document.querySelectorAll(".settings-section__title")].map(
      (heading) => heading.textContent,
    ),
    rows: [...document.querySelectorAll(".settings-row__label")].map(
      (label) => label.textContent,
    ),
  }));
  check(
    `${prefix}: native Settings menu opens the view controls (two 1–20 selects, no initial depth, Startup section)`,
    settingsView.title === "Settings" &&
      settingsView.selects.length === 2 &&
      settingsView.selects.every((count) => count === 20) &&
      !settingsView.rows.some((label) => label === "Initial depth") &&
      settingsView.rows.some((label) => label === "Focus depth") &&
      settingsView.rows.some((label) => label === "Load batch size") &&
      settingsView.rows.some((label) => label === "Show files") &&
      settingsView.rows.some((label) => label === "Confirm before moving to Trash") &&
      settingsView.sections.includes("Startup") &&
      settingsView.rows.some(
        (label) => label === "Reopen last folder at launch",
      ),
    settingsView,
  );
  await page.keyboard.press("Escape");
  await page.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 5000 },
  );
  const filesBefore = await page.evaluate(
    () => window.foldgraph.state.settings.showFiles,
  );
  await page.evaluate(() => window.__emit("menu-action", { id: "view.showFiles" }));
  await page.waitForFunction(
    (before) => window.foldgraph.state.settings.showFiles !== before,
    filesBefore,
    { timeout: 5000 },
  );
  check(
    `${prefix}: native menu toggle updates the persisted setting`,
    await page.evaluate(
      () =>
        window.foldgraph.state.settings.showFiles ===
        window.foldgraph.state.filters.showFiles,
    ),
  );
  await page.evaluate(() => window.__emit("menu-action", { id: "view.showFiles" }));

  // RKS-153: a fresh profile lands on Welcome, can open the sample workspace
  // by keyboard, learns the three coach tips once, and returns to Welcome with
  // a recent root after closing.
  const welcomePage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await welcomePage.addInitScript(installStub, {
    fixture: FIXTURE,
    ROOT,
    SAMPLE_ROOT,
    SAMPLE_FIXTURE,
  });
  await welcomePage.goto(
    `http://127.0.0.1:${port}/index.html?welcome=1&firstRun=1&defaults=1`,
  );
  await welcomePage.waitForSelector("#welcome", { timeout: 10000 });
  await welcomePage.waitForFunction(
    () => document.getElementById("btn-open-welcome") === document.activeElement,
    undefined,
    { timeout: 5000 },
  );
  const freshWelcome = await welcomePage.evaluate(() => {
    const open = document.getElementById("btn-open-welcome");
    const sample = document.getElementById("btn-sample-welcome");
    const bullets = document.getElementById("welcome-bullets");
    return {
      view: window.foldgraph.state.view,
      root: window.foldgraph.state.root,
      welcomeHidden: document.getElementById("welcome").hidden,
      activeId: document.activeElement?.id ?? null,
      openLabel: open?.textContent?.trim() ?? "",
      sampleLabel: sample?.textContent?.trim() ?? "",
      openDisabled: open?.disabled ?? null,
      sampleDisabled: sample?.disabled ?? null,
      mark: document.querySelector(".welcome__mark")?.getAttribute("src") ?? "",
      title: document.getElementById("welcome-title")?.textContent ?? "",
      promise:
        document.querySelector(".welcome__promise")?.textContent?.trim() ?? "",
      bulletsHidden: bullets?.hidden ?? null,
      bulletCount: bullets?.querySelectorAll("li").length ?? 0,
      bulletText: bullets?.textContent ?? "",
      recentsHidden: document.getElementById("welcome-recents")?.hidden ?? null,
      sheetHidden: document.getElementById("sheet-layer")?.hidden ?? null,
    };
  });
  check(
    `${prefix}: RKS-153 fresh profile shows Welcome focused on Open Folder with two actions and three bullets`,
    freshWelcome.view === "welcome" &&
      freshWelcome.root === null &&
      freshWelcome.welcomeHidden === false &&
      freshWelcome.activeId === "btn-open-welcome" &&
      freshWelcome.openLabel.includes("Open Folder…") &&
      freshWelcome.sampleLabel.includes("Try a sample workspace") &&
      freshWelcome.openDisabled === false &&
      freshWelcome.sampleDisabled === false &&
      freshWelcome.mark.includes("favicon.svg") &&
      freshWelcome.title === "FoldGraph" &&
      freshWelcome.promise === "See any folder as a map you can rearrange." &&
      freshWelcome.bulletsHidden === false &&
      freshWelcome.bulletCount === 3 &&
      freshWelcome.bulletText.includes("Explore") &&
      freshWelcome.bulletText.includes("Search") &&
      freshWelcome.bulletText.includes("Rearrange") &&
      freshWelcome.bulletText.includes("undo") &&
      freshWelcome.recentsHidden === true &&
      freshWelcome.sheetHidden === true,
    freshWelcome,
  );
  if (SCREENSHOT_DIR && deviceScaleFactor === 1) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await welcomePage.screenshot({
      path: path.join(SCREENSHOT_DIR, "rks-153-welcome.png"),
    });
  }
  await welcomePage.keyboard.press("Escape");
  await welcomePage.waitForTimeout(80);
  const welcomeEsc = await welcomePage.evaluate(() => ({
    view: window.foldgraph.state.view,
    root: window.foldgraph.state.root,
    welcomeHidden: document.getElementById("welcome")?.hidden,
    activeId: document.activeElement?.id ?? null,
  }));
  await welcomePage.keyboard.press("Tab");
  const tabForward = await welcomePage.evaluate(
    () => document.activeElement?.id ?? null,
  );
  await welcomePage.keyboard.press("Shift+Tab");
  const tabBack = await welcomePage.evaluate(
    () => document.activeElement?.id ?? null,
  );
  check(
    `${prefix}: RKS-153 Esc is a no-op on Welcome and Tab moves between the two actions`,
    welcomeEsc.view === "welcome" &&
      welcomeEsc.root === null &&
      welcomeEsc.welcomeHidden === false &&
      welcomeEsc.activeId === "btn-open-welcome" &&
      tabForward === "btn-sample-welcome" &&
      tabBack === "btn-open-welcome",
    { welcomeEsc, tabForward, tabBack },
  );

  // Keyboard-only sample open: Tab to Try a sample workspace and press Enter.
  await welcomePage.keyboard.press("Tab");
  await welcomePage.keyboard.press("Enter");
  await welcomePage.waitForSelector(`.dir-group[data-path="${SP}"]`, {
    timeout: 15000,
  });
  await welcomePage.waitForTimeout(400);
  const sampleOpened = await welcomePage.evaluate((root) => ({
    rootPath: window.foldgraph.state.root?.path ?? null,
    view: window.foldgraph.state.view,
    sampleCalls: window.__TAURI_CALLS__.sample,
    recents: window.foldgraph.state.recents.map((entry) => entry.path),
    tipHidden: document.getElementById("coach-tips")?.hidden,
    tipText: document.getElementById("coach-tips-text")?.textContent ?? "",
    tipStep: document.getElementById("coach-tips-step")?.textContent ?? "",
    tipData: document.getElementById("coach-tips")?.dataset.tip ?? "",
    rootPreview: (() => {
      const body = document.querySelector(
        `.dir-group[data-path="${root}"] > .dir-group__body`,
      );
      return {
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        more:
          body?.querySelector(":scope > .group-more")?.textContent ?? null,
      };
    })(),
  }), SP);
  check(
    `${prefix}: RKS-153 keyboard-only sample open calls create_sample_workspace(reset:false) and shows tip 1`,
    sampleOpened.rootPath === SP &&
      sampleOpened.view === "graph" &&
      sampleOpened.sampleCalls.length === 1 &&
      sampleOpened.sampleCalls[0].reset === false &&
      sampleOpened.recents[0] === SP &&
      sampleOpened.tipHidden === false &&
      sampleOpened.tipText ===
        "Click a folder to open it — cards show 5 rows until selected." &&
      sampleOpened.tipStep === "1 of 3" &&
      sampleOpened.tipData === "cards" &&
      sampleOpened.rootPreview.rows === 5 &&
      sampleOpened.rootPreview.more === "+3 more",
    sampleOpened,
  );

  // Sample graph shape: Downloads previews 5 rows + 9 more, the empty folder
  // shows the calm note + New Folder action, node_modules warns without a
  // listing, and nested project folders open. Clicks also prove the tip strip
  // never blocks input.
  const clickRow = (target, path) =>
    target.evaluate((rowPath) => {
      document.querySelector(`.file-row[data-path="${rowPath}"]`)?.click();
    }, path);
  await clickRow(welcomePage, `${SP}/Downloads`);
  await welcomePage.waitForSelector(`.dir-group[data-path="${SP}/Downloads"]`, {
    timeout: 8000,
  });
  await clickRow(welcomePage, `${SP}/Empty`);
  await welcomePage.waitForSelector(`.dir-group[data-path="${SP}/Empty"]`, {
    timeout: 8000,
  });
  await welcomePage.waitForTimeout(320);
  const sampleShape = await welcomePage.evaluate(
    ({ root, downloads, empty, heavy }) => {
      const cardBody = (path) =>
        document.querySelector(
          `.dir-group[data-path="${path}"] > .dir-group__body`,
        );
      const downloadsBody = cardBody(downloads);
      const emptyBody = cardBody(empty);
      return {
        tipStillVisible: document.getElementById("coach-tips")?.hidden === false,
        selected: window.foldgraph.state.selected,
        downloadsRows: downloadsBody
          ? downloadsBody.querySelectorAll(":scope > .file-row").length
          : -1,
        downloadsMore:
          downloadsBody?.querySelector(":scope > .group-more")?.textContent ??
          null,
        emptyNote: emptyBody?.querySelector(".group-note--empty")?.textContent ?? "",
        emptyNoteText:
          emptyBody?.querySelector(".group-note--empty .group-note__text")
            ?.textContent ?? null,
        emptyNoteFits: (() => {
          const text = emptyBody?.querySelector(
            ".group-note--empty .group-note__text",
          );
          return text ? text.scrollWidth <= text.clientWidth + 1 : false;
        })(),
        newFolderAction:
          emptyBody?.querySelector(".group-note__new-folder")?.textContent ?? null,
        rootHasHeavyRow: Boolean(
          document.querySelector(`.file-row[data-path="${heavy}"]`),
        ),
        root,
      };
    },
    {
      root: SP,
      downloads: `${SP}/Downloads`,
      empty: `${SP}/Empty`,
      heavy: `${SP}/node_modules`,
    },
  );
  check(
    `${prefix}: RKS-153 sample graph shows Downloads 5 rows +9 more and the empty-folder note without blocking the tip`,
    sampleShape.tipStillVisible === true &&
      sampleShape.selected === `${SP}/Empty` &&
      sampleShape.downloadsRows === 5 &&
      sampleShape.downloadsMore === "+9 more" &&
      sampleShape.emptyNoteText === "This folder is empty" &&
      sampleShape.emptyNoteFits === true &&
      sampleShape.newFolderAction === "New Folder" &&
      sampleShape.rootHasHeavyRow === true,
    sampleShape,
  );

  // Empty folder note -> New Folder action starts inline editing there.
  await welcomePage.evaluate((empty) => {
    document
      .querySelector(
        `.dir-group[data-path="${empty}"] .group-note__new-folder`,
      )
      ?.click();
  }, `${SP}/Empty`);
  await welcomePage.waitForFunction(
    (empty) =>
      window.foldgraph.state.editing?.kind === "new" &&
      window.foldgraph.state.editing?.dir === empty &&
      document.activeElement?.classList.contains("inline-editor"),
    `${SP}/Empty`,
    { timeout: 5000 },
  );
  const emptyEditing = await welcomePage.evaluate(() => ({
    kind: window.foldgraph.state.editing?.kind,
    dir: window.foldgraph.state.editing?.dir,
    active: document.activeElement?.classList.contains("inline-editor"),
  }));
  await welcomePage.keyboard.press("Escape");
  await welcomePage.waitForFunction(
    () => window.foldgraph.state.editing === null,
    undefined,
    { timeout: 3000 },
  );
  check(
    `${prefix}: RKS-153 empty folder New Folder action opens the inline editor in that folder`,
    emptyEditing.kind === "new" &&
      emptyEditing.dir === `${SP}/Empty` &&
      emptyEditing.active === true,
    emptyEditing,
  );

  // Heavy folder guard: warning + Load all, no listing until requested.
  const sampleHeavyMark = await welcomePage.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await clickRow(welcomePage, `${SP}/node_modules`);
  await welcomePage.waitForSelector(
    `.dir-group[data-path="${SP}/node_modules"] .group-note--heavy`,
    { timeout: 8000 },
  );
  await welcomePage.waitForTimeout(260);
  const sampleHeavy = await welcomePage.evaluate(
    ({ heavy, mark }) => {
      const body = document.querySelector(
        `.dir-group[data-path="${heavy}"] > .dir-group__body`,
      );
      const note = body?.querySelector(":scope > .group-note--heavy");
      return {
        note: note?.textContent ?? "",
        action: note?.querySelector(".group-note__action")?.textContent ?? "",
        listed: window.__TAURI_CALLS__.lists
          .slice(mark)
          .map((call) => call.dir)
          .filter((dir) => dir === heavy),
      };
    },
    { heavy: `${SP}/node_modules`, mark: sampleHeavyMark },
  );
  check(
    `${prefix}: RKS-153 sample node_modules opens as a heavy guard without listing`,
    sampleHeavy.note.includes("thousands of items") &&
      sampleHeavy.note.includes("22 items") &&
      sampleHeavy.action === "Load all" &&
      sampleHeavy.listed.length === 0,
    sampleHeavy,
  );

  // Nested project folders expand through Projects -> Website -> index.html.
  await clickRow(welcomePage, `${SP}/Projects`);
  await welcomePage.waitForSelector(`.dir-group[data-path="${SP}/Projects"]`, {
    timeout: 8000,
  });
  await clickRow(welcomePage, `${SP}/Projects/Website`);
  await welcomePage.waitForSelector(
    `.dir-group[data-path="${SP}/Projects/Website"]`,
    { timeout: 8000 },
  );
  await welcomePage.waitForSelector(
    `.file-row[data-path="${SP}/Projects/Website/index.html"]`,
    { timeout: 5000 },
  );
  const sampleNested = await welcomePage.evaluate(
    ({ website }) => ({
      websiteCard: Boolean(
        document.querySelector(`.dir-group[data-path="${website}"]`),
      ),
      indexRow: Boolean(
        document.querySelector(
          `.file-row[data-path="${website}/index.html"]`,
        ),
      ),
    }),
    { website: `${SP}/Projects/Website` },
  );
  check(
    `${prefix}: RKS-153 sample tree contains nested project folders and files`,
    sampleNested.websiteCard && sampleNested.indexRow,
    sampleNested,
  );
  if (SCREENSHOT_DIR && deviceScaleFactor === 1) {
    await welcomePage.screenshot({
      path: path.join(SCREENSHOT_DIR, "rks-153-tip.png"),
    });
  }

  // Tips advance 1 -> 2 -> 3, Done hides and persists tipsComplete +
  // firstRunComplete, and the stored settings confirm both flags.
  await welcomePage.click("#btn-coach-next");
  await welcomePage.waitForFunction(
    () =>
      document.getElementById("coach-tips-text")?.textContent ===
      "Drag a row to move it; hold ⌥ to copy.",
    undefined,
    { timeout: 3000 },
  );
  const tip2 = await welcomePage.evaluate(() => ({
    text: document.getElementById("coach-tips-text").textContent,
    step: document.getElementById("coach-tips-step").textContent,
    data: document.getElementById("coach-tips").dataset.tip,
    next: document.getElementById("btn-coach-next").textContent,
  }));
  await welcomePage.click("#btn-coach-next");
  await welcomePage.waitForFunction(
    () =>
      document.getElementById("coach-tips-text")?.textContent ===
      "Everything is undoable — ⌘Z, and search finds anything with ⌘F.",
    undefined,
    { timeout: 3000 },
  );
  const tip3 = await welcomePage.evaluate(() => ({
    text: document.getElementById("coach-tips-text").textContent,
    step: document.getElementById("coach-tips-step").textContent,
    data: document.getElementById("coach-tips").dataset.tip,
    next: document.getElementById("btn-coach-next").textContent,
  }));
  check(
    `${prefix}: RKS-153 coach tips advance through the exact three guidance lines and pointer targets`,
    tip2.text === "Drag a row to move it; hold ⌥ to copy." &&
      tip2.step === "2 of 3" &&
      tip2.data === "rows" &&
      tip2.next === "Next" &&
      tip3.text ===
        "Everything is undoable — ⌘Z, and search finds anything with ⌘F." &&
      tip3.step === "3 of 3" &&
      tip3.data === "undo" &&
      tip3.next === "Done",
    { tip2, tip3 },
  );
  await welcomePage.click("#btn-coach-next");
  await welcomePage.waitForFunction(
    () =>
      document.getElementById("coach-tips")?.hidden === true &&
      window.foldgraph.state.settings.tipsComplete === true &&
      window.foldgraph.state.settings.firstRunComplete === true,
    undefined,
    { timeout: 5000 },
  );
  const tipsDone = await welcomePage.evaluate(async () => ({
    hidden: document.getElementById("coach-tips").hidden,
    settings: await window.__TAURI__.core.invoke("app_settings"),
  }));
  check(
    `${prefix}: RKS-153 Done hides the tips strip and persists tipsComplete + firstRunComplete`,
    tipsDone.hidden === true &&
      tipsDone.settings.tipsComplete === true &&
      tipsDone.settings.firstRunComplete === true,
    tipsDone,
  );
  if (SCREENSHOT_DIR && deviceScaleFactor === 1) {
    await welcomePage.evaluate(() => window.foldgraph.graph.fit());
    await welcomePage.waitForTimeout(500);
    await welcomePage.screenshot({
      path: path.join(SCREENSHOT_DIR, "rks-153-sample-graph.png"),
    });
  }

  // Close the sample -> Welcome shows it in recents with a relative time,
  // recents are focused, and reopening does not re-show the tips.
  await welcomePage.keyboard.press("Meta+w");
  await welcomePage.waitForFunction(
    () =>
      window.foldgraph.state.view === "welcome" &&
      window.foldgraph.state.root === null &&
      document.getElementById("welcome")?.hidden === false,
    undefined,
    { timeout: 5000 },
  );
  await welcomePage.waitForSelector("#welcome-recents .welcome-recent", {
    timeout: 5000,
  });
  const welcomeAfterClose = await welcomePage.evaluate(() => {
    const items = [
      ...document.querySelectorAll("#welcome-recents .welcome-recent-item"),
    ];
    const button = document.querySelector("#welcome-recents .welcome-recent");
    return {
      count: items.length,
      paths: items.map((item) => item.dataset.path),
      hasIcon: Boolean(button?.querySelector(".welcome-recent__icon svg")),
      name: button?.querySelector(".welcome-recent__label")?.textContent ?? "",
      pathText: button?.querySelector(".welcome-recent__path")?.textContent ?? "",
      pathTitle:
        button?.querySelector(".welcome-recent__path")?.getAttribute("title") ??
        "",
      time: button?.querySelector(".welcome-recent__time")?.textContent ?? "",
      bulletsHidden: document.getElementById("welcome-bullets")?.hidden,
      activePath:
        document.activeElement
          ?.closest(".welcome-recent-item")
          ?.getAttribute("data-path") ?? null,
      tipsHidden: document.getElementById("coach-tips")?.hidden,
    };
  });
  check(
    `${prefix}: RKS-153 closing the sample returns to Welcome with the sample recent, relative time, and focus`,
    welcomeAfterClose.count === 1 &&
      welcomeAfterClose.paths[0] === SP &&
      welcomeAfterClose.hasIcon === true &&
      welcomeAfterClose.name === "FoldGraph Sample" &&
      welcomeAfterClose.pathTitle === SP &&
      welcomeAfterClose.pathText.length > 0 &&
      welcomeAfterClose.pathText.length <= SP.length &&
      welcomeAfterClose.time.length > 0 &&
      welcomeAfterClose.bulletsHidden === true &&
      welcomeAfterClose.activePath === SP &&
      welcomeAfterClose.tipsHidden === true,
    welcomeAfterClose,
  );
  await welcomePage.click("#welcome-recents .welcome-recent");
  await welcomePage.waitForSelector(`.dir-group[data-path="${SP}"]`, {
    timeout: 10000,
  });
  await welcomePage.waitForTimeout(250);
  const reopenedRecent = await welcomePage.evaluate(() => ({
    rootPath: window.foldgraph.state.root?.path ?? null,
    tipsHidden: document.getElementById("coach-tips")?.hidden,
  }));
  check(
    `${prefix}: RKS-153 reopening the sample from recents does not re-show the tips`,
    reopenedRecent.rootPath === SP && reopenedRecent.tipsHidden === true,
    reopenedRecent,
  );
  await welcomePage.close();

  // Welcome with recents, a missing recent inline error, Tab order, and
  // Remove from recents (also surfaced in the sidebar). Also proves launch
  // stays on Welcome when reopenLastRoot is off even though recents exist.
  const recentsPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await recentsPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await recentsPage.goto(
    `http://127.0.0.1:${port}/index.html?welcome=1&recents=1`,
  );
  await recentsPage.waitForSelector("#welcome-recents .welcome-recent", {
    timeout: 10000,
  });
  await recentsPage.waitForFunction(
    () => Boolean(document.activeElement?.closest?.(".welcome-recent-item")),
    undefined,
    { timeout: 5000 },
  );
  const recentsWelcome = await recentsPage.evaluate(() => {
    const items = [
      ...document.querySelectorAll("#welcome-recents .welcome-recent-item"),
    ];
    return {
      view: window.foldgraph.state.view,
      root: window.foldgraph.state.root,
      recents: window.foldgraph.state.recents.map((entry) => entry.path),
      reopenLastRoot: window.foldgraph.state.settings.reopenLastRoot,
      bulletsHidden: document.getElementById("welcome-bullets")?.hidden,
      recentsHidden: document.getElementById("welcome-recents")?.hidden,
      items: items.map((item) => {
        const button = item.querySelector(".welcome-recent");
        return {
          path: item.dataset.path,
          hasIcon: Boolean(button.querySelector(".welcome-recent__icon svg")),
          name: button.querySelector(".welcome-recent__label")?.textContent ?? "",
          pathText:
            button.querySelector(".welcome-recent__path")?.textContent ?? "",
          time: button.querySelector(".welcome-recent__time")?.textContent ?? "",
        };
      }),
      activePath:
        document.activeElement
          ?.closest(".welcome-recent-item")
          ?.getAttribute("data-path") ?? null,
    };
  });
  check(
    `${prefix}: RKS-153 startup stays on Welcome with recents when reopenLastRoot is off`,
    recentsWelcome.view === "welcome" &&
      recentsWelcome.root === null &&
      recentsWelcome.reopenLastRoot === false &&
      recentsWelcome.recents.includes(R) &&
      recentsWelcome.recentsHidden === false,
    {
      view: recentsWelcome.view,
      root: recentsWelcome.root,
      reopenLastRoot: recentsWelcome.reopenLastRoot,
      recents: recentsWelcome.recents,
    },
  );
  check(
    `${prefix}: RKS-153 Welcome lists recents with icon, path, and relative time; bullets hidden and first recent focused`,
    recentsWelcome.items.length === 2 &&
      recentsWelcome.items[0].path === R &&
      recentsWelcome.items[0].hasIcon === true &&
      recentsWelcome.items[0].name === ROOT.name &&
      recentsWelcome.items[0].pathText === R &&
      recentsWelcome.items[0].time.length > 0 &&
      recentsWelcome.items[1].path === MISSING_PATH &&
      recentsWelcome.bulletsHidden === true &&
      recentsWelcome.activePath === R,
    recentsWelcome,
  );
  await recentsPage.keyboard.press("Tab");
  const recentTabNext = await recentsPage.evaluate(
    () =>
      document.activeElement
        ?.closest(".welcome-recent-item")
        ?.getAttribute("data-path") ?? null,
  );
  await recentsPage.keyboard.press("Shift+Tab");
  const recentTabBack = await recentsPage.evaluate(
    () =>
      document.activeElement
        ?.closest(".welcome-recent-item")
        ?.getAttribute("data-path") ?? null,
  );
  check(
    `${prefix}: RKS-153 Tab cycles through Welcome recents`,
    recentTabNext === MISSING_PATH && recentTabBack === R,
    { recentTabNext, recentTabBack },
  );
  await recentsPage.evaluate((missing) => {
    document
      .querySelector(
        `.welcome-recent-item[data-path="${CSS.escape(missing)}"] .welcome-recent`,
      )
      ?.click();
  }, MISSING_PATH);
  await recentsPage.waitForSelector(
    `.welcome-recent-item[data-path="${MISSING_PATH}"] .welcome-recent__error`,
    { timeout: 5000 },
  );
  const missingError = await recentsPage.evaluate((missing) => {
    const item = document.querySelector(
      `.welcome-recent-item[data-path="${CSS.escape(missing)}"]`,
    );
    const error = item?.querySelector(".welcome-recent__error");
    const sidebarError = document.querySelector(".sidebar-recent__error");
    return {
      view: window.foldgraph.state.view,
      errorText: error?.textContent ?? "",
      removeLabel: error?.querySelector(".welcome-recent__remove")?.textContent ?? "",
      sidebarText: sidebarError?.textContent ?? "",
      sidebarRemove:
        sidebarError?.querySelector(".sidebar-recent__remove")?.textContent ?? "",
      stateError: window.foldgraph.state.recentError?.path ?? null,
    };
  }, MISSING_PATH);
  check(
    `${prefix}: RKS-153 a missing recent shows an inline error and Remove from recents in Welcome and sidebar`,
    missingError.view === "welcome" &&
      missingError.errorText.includes("no longer exists") &&
      missingError.removeLabel === "Remove from recents" &&
      missingError.sidebarText.includes("no longer exists") &&
      missingError.sidebarRemove === "Remove from recents" &&
      missingError.stateError === MISSING_PATH,
    missingError,
  );
  await recentsPage.evaluate((missing) => {
    document
      .querySelector(
        `.welcome-recent-item[data-path="${CSS.escape(missing)}"] .welcome-recent__remove`,
      )
      ?.click();
  }, MISSING_PATH);
  await recentsPage.waitForFunction(
    (missing) =>
      !document.querySelector(
        `.welcome-recent-item[data-path="${CSS.escape(missing)}"]`,
      ) && window.foldgraph.state.recents.length === 1,
    MISSING_PATH,
    { timeout: 5000 },
  );
  await recentsPage.waitForTimeout(150);
  const removedRecent = await recentsPage.evaluate((missing) => ({
    recents: window.foldgraph.state.recents.map((entry) => entry.path),
    calls: window.__TAURI_CALLS__.removeRecents,
    error: window.foldgraph.state.recentError,
    sidebarError: Boolean(document.querySelector(".sidebar-recent__error")),
    welcomeError: Boolean(document.querySelector(".welcome-recent__error")),
  }), MISSING_PATH);
  check(
    `${prefix}: RKS-153 Remove from recents drops the entry, clears the error, and calls remove_recent`,
    removedRecent.recents.length === 1 &&
      removedRecent.recents[0] === R &&
      removedRecent.calls.includes(MISSING_PATH) &&
      removedRecent.error === null &&
      removedRecent.sidebarError === false &&
      removedRecent.welcomeError === false,
    removedRecent,
  );
  await recentsPage.close();

  // Settings -> Startup -> Reopen last folder at launch persists across reload.
  const startupPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await startupPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await startupPage.goto(
    `http://127.0.0.1:${port}/index.html?welcome=1&defaults=1&persistSettings=1`,
  );
  await startupPage.waitForSelector("#welcome", { timeout: 10000 });
  await startupPage.click("#btn-settings");
  await startupPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent === "Settings",
    undefined,
    { timeout: 5000 },
  );
  const startupBefore = await startupPage.evaluate(() => {
    const rows = [...document.querySelectorAll(".settings-row")];
    const toggleRow = rows.find(
      (row) =>
        row.querySelector(".settings-row__label")?.textContent ===
        "Reopen last folder at launch",
    );
    return {
      sectionTitles: [...document.querySelectorAll(".settings-section__title")].map(
        (heading) => heading.textContent,
      ),
      exists: Boolean(toggleRow),
      note: toggleRow?.querySelector(".settings-row__note")?.textContent ?? "",
      checked: toggleRow?.querySelector("input.settings-toggle")?.checked ?? null,
      current: window.foldgraph.state.settings.reopenLastRoot,
    };
  });
  check(
    `${prefix}: RKS-153 Settings Startup exposes Reopen last folder at launch, default off`,
    startupBefore.sectionTitles.includes("Startup") &&
      startupBefore.exists === true &&
      startupBefore.note.includes("Off by default") &&
      startupBefore.checked === false &&
      startupBefore.current === false,
    startupBefore,
  );
  await startupPage.evaluate(() => {
    const rows = [...document.querySelectorAll(".settings-row")];
    const toggleRow = rows.find(
      (row) =>
        row.querySelector(".settings-row__label")?.textContent ===
        "Reopen last folder at launch",
    );
    toggleRow?.querySelector("input.settings-toggle")?.click();
  });
  await startupPage.waitForFunction(
    () =>
      window.foldgraph.state.settings.reopenLastRoot === true &&
      window.__TAURI_CALLS__.invoke.filter(
        (command) => command === "update_settings",
      ).length >= 1,
    undefined,
    { timeout: 5000 },
  );
  await startupPage.keyboard.press("Escape");
  await startupPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  const startupSaved = await startupPage.evaluate(async () => ({
    settings: await window.__TAURI__.core.invoke("app_settings"),
    calls: window.__TAURI_CALLS__.invoke.filter(
      (command) => command === "update_settings",
    ).length,
  }));
  await startupPage.reload();
  await startupPage.waitForSelector("#welcome", { timeout: 10000 });
  await startupPage.waitForFunction(
    () => window.foldgraph.state.settings.reopenLastRoot === true,
    undefined,
    { timeout: 5000 },
  );
  await startupPage.click("#btn-settings");
  await startupPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent === "Settings",
    undefined,
    { timeout: 5000 },
  );
  const startupAfter = await startupPage.evaluate(() => {
    const rows = [...document.querySelectorAll(".settings-row")];
    const toggleRow = rows.find(
      (row) =>
        row.querySelector(".settings-row__label")?.textContent ===
        "Reopen last folder at launch",
    );
    return {
      current: window.foldgraph.state.settings.reopenLastRoot,
      checked: toggleRow?.querySelector("input.settings-toggle")?.checked ?? null,
    };
  });
  check(
    `${prefix}: RKS-153 Reopen last folder at launch persists through update_settings and reload`,
    startupSaved.settings.reopenLastRoot === true &&
      startupSaved.calls >= 1 &&
      startupAfter.current === true &&
      startupAfter.checked === true,
    { startupSaved, startupAfter },
  );
  await startupPage.close();

  // A profile with tipsComplete true (even if firstRunComplete is false) never
  // sees the tips; reduced-motion and animations-off disable strip motion.
  const tipsCompletePage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await tipsCompletePage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await tipsCompletePage.goto(
    `http://127.0.0.1:${port}/index.html?firstRun=1&tipsComplete=1`,
  );
  await tipsCompletePage.waitForSelector(`[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await tipsCompletePage.waitForTimeout(250);
  const noTips = await tipsCompletePage.evaluate(() => ({
    firstRunComplete: window.foldgraph.state.settings.firstRunComplete,
    tipsComplete: window.foldgraph.state.settings.tipsComplete,
    hidden: document.getElementById("coach-tips")?.hidden,
  }));
  check(
    `${prefix}: RKS-153 tipsComplete profiles do not show the coach tips`,
    noTips.firstRunComplete === false &&
      noTips.tipsComplete === true &&
      noTips.hidden === true,
    noTips,
  );
  await tipsCompletePage.close();

  const reducedPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await reducedPage.emulateMedia({ reducedMotion: "reduce" });
  await reducedPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await reducedPage.goto(
    `http://127.0.0.1:${port}/index.html?firstRun=1&defaults=1`,
  );
  await reducedPage.waitForSelector(`.dir-group[data-path="${R}"]`, {
    timeout: 15000,
  });
  await reducedPage.waitForFunction(
    () => document.getElementById("coach-tips")?.hidden === false,
    undefined,
    { timeout: 5000 },
  );
  const reducedMotion = await reducedPage.evaluate(() => {
    const strip = document.getElementById("coach-tips");
    return {
      reduce: getComputedStyle(strip).animationName,
      visible: !strip.hidden,
      text: document.getElementById("coach-tips-text")?.textContent ?? "",
    };
  });
  await reducedPage.emulateMedia({ reducedMotion: "no-preference" });
  await reducedPage.waitForTimeout(60);
  const tipMotion = await reducedPage.evaluate(async () => {
    const strip = document.getElementById("coach-tips");
    const normal = getComputedStyle(strip).animationName;
    document.documentElement.dataset.animations = "off";
    await new Promise((resolve) => requestAnimationFrame(resolve));
    const animationsOff = getComputedStyle(strip).animationName;
    document.documentElement.dataset.animations = "on";
    await new Promise((resolve) => requestAnimationFrame(resolve));
    return { normal, animationsOff };
  });
  check(
    `${prefix}: RKS-153 coach tip appears for a fresh root open and respects reduced motion and animations off`,
    reducedMotion.visible === true &&
      reducedMotion.text ===
        "Click a folder to open it — cards show 5 rows until selected." &&
      reducedMotion.reduce === "none" &&
      tipMotion.normal === "foldgraph-coach-in" &&
      tipMotion.animationsOff === "none",
    { ...reducedMotion, ...tipMotion },
  );
  await reducedPage.close();

  // Directory permission note has a labeled Retry action that re-lists the
  // folder once the permission failure is cleared.
  const permNotePage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await permNotePage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await permNotePage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await permNotePage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await permNotePage.evaluate((dir) => {
    window.__FAKE__.setFailure(
      dir,
      `list_children: cannot read ${dir}: Permission denied (os error 13)`,
    );
    document.querySelector(`.file-row[data-path="${dir}"]`)?.click();
  }, `${R}/Work`);
  await permNotePage.waitForSelector(
    `.dir-group[data-path="${R}/Work"] .group-note--permission`,
    { timeout: 8000 },
  );
  const permNote = await permNotePage.evaluate((dir) => {
    const note = document.querySelector(
      `.dir-group[data-path="${dir}"] .group-note--permission`,
    );
    const retry = note?.querySelector(".group-note__retry");
    return {
      text: note?.querySelector(".group-note__text")?.textContent ?? "",
      retryLabel: retry?.textContent ?? "",
      retryAria: retry?.getAttribute("aria-label") ?? "",
      lists: window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir)
        .length,
    };
  }, `${R}/Work`);
  await permNotePage.evaluate((dir) => window.__FAKE__.setFailure(dir, null), `${R}/Work`);
  await permNotePage.evaluate((dir) => {
    document
      .querySelector(
        `.dir-group[data-path="${dir}"] .group-note__retry`,
      )
      ?.click();
  }, `${R}/Work`);
  await permNotePage.waitForSelector(`.file-row[data-path="${R}/Work/Deep"]`, {
    timeout: 8000,
  });
  await permNotePage.waitForFunction(
    (dir) =>
      !document.querySelector(
        `.dir-group[data-path="${dir}"] .group-note--permission`,
      ),
    `${R}/Work`,
    { timeout: 5000 },
  );
  const permRetried = await permNotePage.evaluate((dir) => ({
    noteGone: !document.querySelector(
      `.dir-group[data-path="${dir}"] .group-note--permission`,
    ),
    lists: window.__TAURI_CALLS__.lists.filter((call) => call.dir === dir)
      .length,
    row: Boolean(document.querySelector(`.file-row[data-path="${dir}/Deep"]`)),
  }), `${R}/Work`);
  check(
    `${prefix}: RKS-153 permission/error note has a labeled Retry button that reloads the folder`,
    permNote.text === "Permission denied" &&
      permNote.retryLabel === "Retry" &&
      permNote.retryAria.startsWith("Retry loading") &&
      permRetried.noteGone === true &&
      permRetried.lists > permNote.lists &&
      permRetried.row === true,
    { permNote, permRetried },
  );
  await permNotePage.close();

  // Defaults: a fresh profile shows files without toggling, loads the tree to
  // the configured depth, and reports that depth in the load HUD.
  const defaultsPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await defaultsPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await defaultsPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await defaultsPage.waitForSelector(`[data-path="${R}/one.txt"]`, {
    timeout: 10000,
  });
  await defaultsPage.waitForTimeout(400);
  const defaultsView = await defaultsPage.evaluate(() => ({
    settingsShowFiles: window.foldgraph.state.settings.showFiles,
    filterShowFiles: window.foldgraph.state.filters.showFiles,
    fileRows: document.querySelectorAll(".file-row").length,
    loadHidden: document.getElementById("load-hud")?.hidden,
    loadLabel: document.getElementById("load-depth-label")?.textContent ?? "",
    moreText: document.getElementById("btn-load-more")?.textContent ?? "",
    moreDisabled: document.getElementById("btn-load-more")?.disabled,
    allDisabled: document.getElementById("btn-load-all")?.disabled,
    listed: window.__TAURI_CALLS__.lists.map((call) => call.dir),
    animations: document.getAnimations().length,
    animationsDetails: document.getAnimations().map((animation) => ({
      target: animation.effect?.target?.className ?? null,
      type: animation.constructor?.name ?? null,
      property: animation.transitionProperty ?? null,
      playState: animation.playState,
      duration: animation.effect?.getTiming?.().duration ?? null,
    })),
  }));
  check(
    `${prefix}: a fresh profile shows files by default`,
    defaultsView.settingsShowFiles === true &&
      defaultsView.filterShowFiles === true &&
      defaultsView.fileRows > 0,
    defaultsView,
  );
  check(
    `${prefix}: opening a root reads only depth 1 and reports Loaded 1 level`,
    defaultsView.loadHidden === false &&
      defaultsView.loadLabel === "Loaded 1 level" &&
      defaultsView.moreText === "Load 10 more" &&
      defaultsView.moreDisabled === false &&
      defaultsView.allDisabled === false &&
      defaultsView.listed.length === 1 &&
      defaultsView.listed[0] === R &&
      defaultsView.animations === 0,
    defaultsView,
  );

  // RKS-62: a backend match in an unopened branch is revealed, ringed, centred,
  // and cleared with Escape.
  const searchPath = `${R}/Photos/shot.png`;
  await defaultsPage.fill("#search-input", "shot.png");
  await defaultsPage.waitForFunction(
    (path) => {
      const row = document.querySelector(`[data-path="${path}"]`);
      return (
        document.getElementById("search-status")?.textContent === "1" &&
        row?.classList.contains("is-match") &&
        row.classList.contains("is-search-current")
      );
    },
    searchPath,
    { timeout: 8000 },
  );
  const searchView = await defaultsPage.evaluate((path) => {
    const row = document.querySelector(`[data-path="${path}"]`);
    return {
      status: document.getElementById("search-status")?.textContent ?? "",
      match: row?.classList.contains("is-match") === true,
      current: row?.classList.contains("is-search-current") === true,
      searches: window.__TAURI_CALLS__.searches,
      lists: window.__TAURI_CALLS__.lists.map((call) => call.dir),
    };
  }, searchPath);
  check(
    `${prefix}: whole-tree search reveals an unopened match and marks it current`,
    searchView.status === "1" &&
      searchView.match &&
      searchView.current &&
      searchView.searches.at(-1)?.query === "shot.png" &&
      searchView.searches.at(-1)?.showFiles === true &&
      searchView.lists.includes(`${R}/Photos`),
    searchView,
  );

  await defaultsPage.focus("#search-input");
  await defaultsPage.keyboard.press("Escape");
  await defaultsPage.waitForFunction(
    () =>
      document.getElementById("search-status")?.hidden === true &&
      document.querySelectorAll(".is-match").length === 0 &&
      document.getElementById("search-input")?.value === "",
    undefined,
    { timeout: 5000 },
  );
  check(
    `${prefix}: Escape clears the search count, rings, and query`,
    await defaultsPage.evaluate(
      () =>
        document.getElementById("search-input")?.value === "" &&
        document.querySelectorAll(".is-match, .is-search-current").length === 0,
    ),
  );

  // RKS-62: one click opens a folder row, a second click closes it.
  await defaultsPage.click(`.file-row[data-path="${R}/Work"]`);
  await defaultsPage.waitForSelector(`.dir-group[data-path="${R}/Work"]`, {
    timeout: 5000,
  });
  const singleClickOpen = await defaultsPage.evaluate(
    (path) => Boolean(document.querySelector(`.dir-group[data-path="${path}"]`)),
    `${R}/Work`,
  );
  await defaultsPage.click(`.file-row[data-path="${R}/Work"]`);
  await defaultsPage.waitForFunction(
    (path) => !document.querySelector(`.dir-group[data-path="${path}"]`),
    `${R}/Work`,
    { timeout: 5000 },
  );
  check(
    `${prefix}: single click toggles a folder row open and closed`,
    singleClickOpen === true,
  );

  // RKS-62: Enter / Shift+Enter cycle the current match and Esc clears it.
  await defaultsPage.fill("#search-input", "txt");
  await defaultsPage.waitForFunction(
    () =>
      window.foldgraph.state.searchReady &&
      window.foldgraph.state.searchResults.length > 2,
    undefined,
    { timeout: 8000 },
  );
  const cycleStart = await defaultsPage.evaluate(() => ({
    count: window.foldgraph.state.searchResults.length,
    first: window.foldgraph.state.searchResults[0].path,
    second: window.foldgraph.state.searchResults[1].path,
    current: document.querySelector(".is-search-current")?.dataset.path ?? null,
  }));
  await defaultsPage.press("#search-input", "Enter");
  await defaultsPage.waitForFunction(
    (second) =>
      window.foldgraph.state.searchCurrent === 1 &&
      document.querySelector(".is-search-current")?.dataset.path === second,
    cycleStart.second,
    { timeout: 8000 },
  );
  const cycleNext = await defaultsPage.evaluate(() => ({
    index: window.foldgraph.state.searchCurrent,
    current: document.querySelector(".is-search-current")?.dataset.path ?? null,
  }));
  await defaultsPage.press("#search-input", "Shift+Enter");
  await defaultsPage.waitForFunction(
    (first) =>
      window.foldgraph.state.searchCurrent === 0 &&
      document.querySelector(".is-search-current")?.dataset.path === first,
    cycleStart.first,
    { timeout: 8000 },
  );
  check(
    `${prefix}: Enter and Shift+Enter cycle the current search match`,
    cycleStart.count > 2 &&
      cycleStart.current === cycleStart.first &&
      cycleNext.index === 1 &&
      cycleNext.current === cycleStart.second,
    { cycleStart, cycleNext },
  );

  // RKS-62 review: Cmd/Ctrl+Enter keeps its "open the selection" meaning while
  // a query has results; only plain Enter cycles.
  await defaultsPage.click(`.file-row[data-path="${R}/one.txt"]`);
  const beforeModEnter = await defaultsPage.evaluate((path) => ({
    opens: window.__TAURI_CALLS__.invoke.filter((name) => name === "open_path")
      .length,
    current: window.foldgraph.state.searchCurrent,
    selected: window.foldgraph.state.selected === path,
  }), `${R}/one.txt`);
  await defaultsPage.keyboard.press("Control+Enter");
  await defaultsPage.waitForFunction(
    (before) =>
      window.__TAURI_CALLS__.invoke.filter((name) => name === "open_path")
        .length > before,
    beforeModEnter.opens,
    { timeout: 5000 },
  );
  const modEnter = await defaultsPage.evaluate((path) => ({
    opens: window.__TAURI_CALLS__.invoke.filter((name) => name === "open_path")
      .length,
    current: window.foldgraph.state.searchCurrent,
    selected: window.foldgraph.state.selected === path,
  }), `${R}/one.txt`);
  check(
    `${prefix}: Cmd/Ctrl+Enter opens the selection instead of cycling matches`,
    beforeModEnter.selected &&
      modEnter.opens > beforeModEnter.opens &&
      modEnter.current === beforeModEnter.current &&
      modEnter.selected,
    { beforeModEnter, modEnter },
  );

  await defaultsPage.press("#search-input", "Escape");
  await defaultsPage.waitForFunction(
    () =>
      window.foldgraph.state.searchResults.length === 0 &&
      document.querySelectorAll(".is-search-current").length === 0,
    undefined,
    { timeout: 5000 },
  );
  check(
    `${prefix}: Escape after cycling clears the current ring and result set`,
    await defaultsPage.evaluate(
      () =>
        window.foldgraph.state.searchResults.length === 0 &&
        window.foldgraph.state.searchCurrent === -1,
    ),
  );

  // RKS-62: expand/collapse reflows via WAAPI (160–200 ms), and reduced motion
  // or the animations setting turns those calls off.
  async function collectGroupAnimations(path) {
    return defaultsPage.evaluate(async (togglePath) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      // Start from a collapsed row so the click under test opens the card and
      // creates a group whose arrival actually animates.
      let existing = document.querySelector(`.file-row[data-path="${togglePath}"]`);
      if (existing?.classList.contains("is-expanded")) {
        existing.click();
        await sleep(260);
      }
      const calls = [];
      const original = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        calls.push(Number(args[1]?.duration) || 0);
        return original.apply(this, args);
      };
      const row = document.querySelector(`.file-row[data-path="${togglePath}"]`);
      const before = row?.classList.contains("is-expanded") === true;
      row?.click();
      await new Promise((resolve) => setTimeout(resolve, 80));
      Element.prototype.animate = original;
      const afterRow = document.querySelector(
        `.file-row[data-path="${togglePath}"]`,
      );
      return {
        calls,
        before,
        after: afterRow?.classList.contains("is-expanded") === true,
      };
    }, path);
  }

  const motionOn = await collectGroupAnimations(`${R}/Work`);
  check(
    `${prefix}: expand/collapse reflows groups over 160–200 ms`,
    motionOn.before !== motionOn.after &&
      motionOn.calls.some((duration) => duration >= 160 && duration <= 200),
    motionOn,
  );

  await defaultsPage.emulateMedia({ reducedMotion: "reduce" });
  const motionReduced = await collectGroupAnimations(`${R}/Work`);
  await defaultsPage.emulateMedia({ reducedMotion: "no-preference" });
  check(
    `${prefix}: reduced motion turns the group reflow off`,
    motionReduced.before !== motionReduced.after &&
      motionReduced.calls.length === 0,
    motionReduced,
  );

  await defaultsPage.evaluate(() => {
    document.documentElement.dataset.animations = "off";
  });
  const motionOff = await collectGroupAnimations(`${R}/Work`);
  await defaultsPage.evaluate(() => {
    document.documentElement.dataset.animations = "on";
  });
  check(
    `${prefix}: the animations setting turns the group reflow off`,
    motionOff.before !== motionOff.after && motionOff.calls.length === 0,
    motionOff,
  );
  await defaultsPage.close();

  // RKS-63: a 5-row preview per card at rest, selection-driven expansion,
  // restoration when selection leaves, and a full reveal for a deep match.
  const previewPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await previewPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await previewPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await previewPage.waitForSelector(`.file-row[data-path="${R}/one.txt"]`, {
    timeout: 15000,
  });
  await previewPage.waitForTimeout(400);

  async function cardPreview(path) {
    return previewPage.evaluate((target) => {
      const card = document.querySelector(`.dir-group[data-path="${target}"]`);
      const body = card?.querySelector(":scope > .dir-group__body");
      const more = body?.querySelector(":scope > .group-more");
      return {
        rendered: Boolean(body),
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        more: more?.textContent ?? null,
        moreTitle: more?.title ?? null,
        moreLabel: more?.getAttribute("aria-label") ?? null,
      };
    }, path);
  }

  // Camera moves can put a tall card under the toolbar or past the viewport
  // edge; dispatch the same DOM click the pointer produces so the checks stay
  // about behavior, not screen geometry.
  async function clickPreview(selector) {
    const clicked = await previewPage.evaluate((target) => {
      const element = document.querySelector(target);
      element?.click();
      return Boolean(element);
    }, selector);
    if (!clicked) throw new Error(`missing preview target: ${selector}`);
  }

  const rootPreview = await previewPage.evaluate((root) => {
    const card = document.querySelector(`.dir-group[data-path="${root}"]`);
    const body = card?.querySelector(":scope > .dir-group__body");
    return {
      rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
      more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
      total: window.foldgraph.state.listings.get(root)?.paths.length ?? 0,
    };
  }, R);
  check(
    `${prefix}: a card at rest shows five rows and a +N summary`,
    rootPreview.rows === 5 &&
      rootPreview.total > 5 &&
      rootPreview.more === `+${rootPreview.total - 5} more`,
    rootPreview,
  );

  await clickPreview(`.file-row[data-path="${MANY_PATH}"] .file-row__chevron`);
  await previewPage.waitForSelector(`.dir-group[data-path="${MANY_PATH}"]`, {
    timeout: 5000,
  });
  await previewPage.waitForTimeout(250);
  const manyPreview = await cardPreview(MANY_PATH);
  const lastManyRow = await previewPage
    .locator(`[data-path="${MANY_PATH}/item-53.dat"]`)
    .count();
  check(
    `${prefix}: a 54-child card previews five rows, +49 more, and no extra rows`,
    manyPreview.rows === 5 &&
      manyPreview.more === "+49 more" &&
      manyPreview.moreTitle.includes("49 more") &&
      manyPreview.moreLabel.includes("54 items") &&
      lastManyRow === 0,
    { ...manyPreview, lastManyRow },
  );

  const summaryDrop = await previewPage.evaluate((path) => {
    const card = document.querySelector(`.dir-group[data-path="${path}"]`);
    const pill = card?.querySelector(":scope > .dir-group__body > .group-more");
    if (!pill) return null;
    const rect = pill.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      target: hit?.closest("[data-drop-path]")?.dataset.dropPath ?? null,
      overRow: Boolean(hit?.closest(".file-row")),
    };
  }, MANY_PATH);
  check(
    `${prefix}: a drop over the +N summary targets the card, not a hidden row`,
    summaryDrop?.target === MANY_PATH && summaryDrop.overRow === false,
    summaryDrop,
  );

  const expandPreview = await previewPage.evaluate(async (path) => {
    const calls = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      calls.push(Number(args[1]?.duration) || 0);
      return original.apply(this, args);
    };
    const card = () => document.querySelector(`.dir-group[data-path="${path}"]`);
    card()
      ?.querySelector(":scope > .dir-group__body > .group-more")
      ?.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    Element.prototype.animate = original;
    const body = card()?.querySelector(":scope > .dir-group__body");
    return {
      calls,
      rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
      more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
      selected: window.foldgraph.state.selected,
      lastVisible: Boolean(
        document.querySelector(`[data-path="${path}/item-53.dat"]`),
      ),
    };
  }, MANY_PATH);
  check(
    `${prefix}: activating +N selects the card, shows all rows, and animates the height`,
    expandPreview.rows === 54 &&
      expandPreview.more === null &&
      expandPreview.selected === MANY_PATH &&
      expandPreview.lastVisible &&
      expandPreview.calls.some(
        (duration) => duration >= 160 && duration <= 200,
      ),
    expandPreview,
  );

  await clickPreview(`.file-row[data-path="${FEW_PATH}"]`);
  await previewPage.waitForSelector(`.dir-group[data-path="${FEW_PATH}"]`, {
    timeout: 5000,
  });
  await previewPage.waitForTimeout(300);
  const restoredMany = await cardPreview(MANY_PATH);
  const fewCard = await cardPreview(FEW_PATH);
  const fewSelected = await previewPage.evaluate(
    (path) => window.foldgraph.state.selected === path,
    FEW_PATH,
  );
  check(
    `${prefix}: selecting another card restores the 5-row preview and keeps ≤5 cards whole`,
    restoredMany.rows === 5 &&
      restoredMany.more === "+49 more" &&
      fewCard.rows === 4 &&
      fewCard.more === null &&
      fewSelected,
    { restoredMany, fewCard, fewSelected },
  );

  await clickPreview(`.dir-group[data-path="${MANY_PATH}"] .dir-group__header`);
  await previewPage.waitForTimeout(250);
  await clickPreview(
    `.file-row[data-path="${MANY_PATH}/sub"] .file-row__chevron`,
  );
  await previewPage.waitForSelector(`.dir-group[data-path="${MANY_PATH}/sub"]`, {
    timeout: 5000,
  });
  await previewPage.waitForTimeout(250);
  await clickPreview(`.file-row[data-path="${FEW_PATH}"]`);
  await previewPage.waitForTimeout(300);
  const openDescendant = await cardPreview(MANY_PATH);
  const subCard = await previewPage
    .locator(`.dir-group[data-path="${MANY_PATH}/sub"]`)
    .count();
  const subRowVisible = await previewPage
    .locator(`.file-row[data-path="${MANY_PATH}/sub"]`)
    .count();
  check(
    `${prefix}: an open descendant no longer pins its ancestor card full`,
    openDescendant.rows === 5 &&
      openDescendant.more === "+49 more" &&
      subCard === 1 &&
      subRowVisible === 1,
    { openDescendant, subCard, subRowVisible },
  );

  await clickPreview(
    `.file-row[data-path="${MANY_PATH}/sub"] .file-row__chevron`,
  );
  await previewPage.waitForFunction(
    (path) => !document.querySelector(`.dir-group[data-path="${path}"]`),
    `${MANY_PATH}/sub`,
    { timeout: 5000 },
  );
  await previewPage.waitForTimeout(300);
  const closedDescendant = await cardPreview(MANY_PATH);
  check(
    `${prefix}: closing the last open descendant restores the preview`,
    closedDescendant.rows === 5 && closedDescendant.more === "+49 more",
    closedDescendant,
  );

  const transformBeforeReveal = await previewPage.evaluate(
    () => document.querySelector(".world")?.style.transform ?? "",
  );
  await previewPage.fill("#search-input", "target.txt");
  await previewPage.waitForFunction(
    (path) =>
      document.getElementById("search-status")?.textContent === "1" &&
      document
        .querySelector(`[data-path="${path}"]`)
        ?.classList.contains("is-search-current") === true,
    DEEP_TARGET,
    { timeout: 10000 },
  );
  await previewPage.waitForTimeout(500);
  const deepReveal = await previewPage.evaluate(
    ({ target, chain }) => {
      const row = document.querySelector(`[data-path="${target}"]`);
      const rect = row?.getBoundingClientRect();
      const viewport = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      const bodies = chain.map((path) => {
        const card = document.querySelector(`.dir-group[data-path="${path}"]`);
        const body = card?.querySelector(":scope > .dir-group__body");
        return {
          path,
          rendered: Boolean(body),
          rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
          more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
        };
      });
      return {
        rendered: row !== null,
        current: row?.classList.contains("is-search-current") === true,
        match: row?.classList.contains("is-match") === true,
        status: document.getElementById("search-status")?.textContent ?? "",
        transform: document.querySelector(".world")?.style.transform ?? "",
        rowRect: rect
          ? {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            }
          : null,
        viewport: viewport
          ? {
              left: viewport.left,
              top: viewport.top,
              right: viewport.right,
              bottom: viewport.bottom,
            }
          : null,
        bodies,
      };
    },
    {
      target: DEEP_TARGET,
      chain: [R, `${R}/Work`, `${R}/Work/Deep`, `${R}/Work/Deep/Level2`],
    },
  );
  const deepMatchSafe =
    Boolean(deepReveal.rowRect && deepReveal.viewport) &&
    deepReveal.rowRect.left >= deepReveal.viewport.left + 24 - 0.5 &&
    deepReveal.rowRect.top >= deepReveal.viewport.top + 24 - 0.5 &&
    deepReveal.rowRect.right <= deepReveal.viewport.right - 24 + 0.5 &&
    deepReveal.rowRect.bottom <= deepReveal.viewport.bottom - 24 + 0.5;
  check(
    `${prefix}: a deep match reveals its full ancestor path with no summary hiding it`,
    deepReveal.rendered &&
      deepReveal.current &&
      deepReveal.match &&
      deepReveal.status === "1" &&
      deepReveal.bodies.every(
        (body) => body.rendered && body.more === null,
      ) &&
      deepMatchSafe,
    { ...deepReveal, deepMatchSafe, transformBeforeReveal },
  );
  await previewPage.close();

  // RKS-64: selection alone drives disclosure. An open child past the preview
  // keeps only its anchor row, and a heavy folder never loads without Load all.
  const anchorPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await anchorPage.addInitScript(installStub, {
    fixture: ANCHOR_FIXTURE,
    ROOT: ANCHOR_ROOT,
  });
  await anchorPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await anchorPage.waitForSelector(`.file-row[data-path="${AN_OPEN}"]`, {
    timeout: 15000,
  });
  await anchorPage.waitForTimeout(400);
  await anchorPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, AN_OPEN);
  await anchorPage.waitForSelector(`.file-row[data-path="${AN_OPEN}/row-01.txt"]`, {
    timeout: 5000,
  });
  await anchorPage.waitForTimeout(250);
  const anchorExpanded = await anchorPage.evaluate((path) => {
    const body = document
      .querySelector(`.dir-group[data-path="${path}"]`)
      ?.querySelector(":scope > .dir-group__body");
    return {
      rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
      more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
    };
  }, AN_OPEN);
  check(
    `${prefix}: selecting a card shows every row`,
    anchorExpanded.rows === 21 && anchorExpanded.more === null,
    anchorExpanded,
  );

  // Open a child that sits past the preview, then move the selection away.
  await anchorPage.evaluate((path) => {
    document
      .querySelector(`.file-row[data-path="${path}"] .file-row__chevron`)
      ?.click();
  }, AN_LATE);
  await anchorPage.waitForSelector(`.dir-group[data-path="${AN_LATE}"]`, {
    timeout: 5000,
  });
  await anchorPage.waitForTimeout(250);
  await anchorPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${AN}/other.txt`);
  await anchorPage.waitForTimeout(350);
  const anchorCollapsed = await anchorPage.evaluate(
    ({ open, late, other }) => {
      const body = document
        .querySelector(`.dir-group[data-path="${open}"]`)
        ?.querySelector(":scope > .dir-group__body");
      const row = document.querySelector(`.file-row[data-path="${late}"]`);
      return {
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
        lateRow: Boolean(row),
        lateRowInPreview: body
          ? [...body.querySelectorAll(":scope > .file-row")].some(
              (candidate) => candidate.dataset.path === late,
            )
          : false,
        lateCard: Boolean(document.querySelector(`.dir-group[data-path="${late}"]`)),
        selected: window.foldgraph.state.selected,
        other,
      };
    },
    { open: AN_OPEN, late: AN_LATE, other: `${AN}/other.txt` },
  );
  check(
    `${prefix}: selection leaving restores the preview and keeps the open child's anchor row`,
    anchorCollapsed.selected === anchorCollapsed.other &&
      anchorCollapsed.rows === 6 &&
      anchorCollapsed.more === "+15 more" &&
      anchorCollapsed.lateRow &&
      anchorCollapsed.lateRowInPreview &&
      anchorCollapsed.lateCard,
    anchorCollapsed,
  );
  await anchorPage.close();

  // RKS-64 heavy folders: selecting one shows the warning and Load all, never a
  // listing; Load all lists it once and the guard stays off for the session.
  const heavyPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await heavyPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await heavyPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  // The heavy row sits past the root's five-row preview; select the root card
  // through its +N summary so every root row paints.
  await heavyPage.waitForSelector(`.dir-group[data-path="${R}"] .group-more`, {
    timeout: 15000,
  });
  await heavyPage.waitForTimeout(400);
  await heavyPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, R);
  await heavyPage.waitForSelector(`.file-row[data-path="${HEAVY_PATH}"]`, {
    timeout: 5000,
  });
  const heavyMark = await heavyPage.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await heavyPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, HEAVY_PATH);
  await heavyPage.waitForSelector(`.dir-group[data-path="${HEAVY_PATH}"]`, {
    timeout: 5000,
  });
  await heavyPage.waitForTimeout(300);
  const heavyGuarded = await heavyPage.evaluate(
    ({ path, mark }) => {
      const card = document.querySelector(`.dir-group[data-path="${path}"]`);
      const body = card?.querySelector(":scope > .dir-group__body");
      const note = body?.querySelector(":scope > .group-note--heavy");
      const scaleMatch = /scale\(([-0-9.]+)\)/.exec(
        document.querySelector(".world")?.style.transform ?? "",
      );
      const scale = scaleMatch ? Number(scaleMatch[1]) : 1;
      return {
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
        note: note?.textContent ?? null,
        action: note?.querySelector(".group-note__action")?.textContent ?? null,
        noteFits: note ? note.scrollHeight <= note.clientHeight + 1 : false,
        selected: window.foldgraph.state.selected,
        listed: window.__TAURI_CALLS__.lists
          .slice(mark)
          .map((call) => call.dir),
        height: (card?.getBoundingClientRect().height ?? 0) / scale,
      };
    },
    { path: HEAVY_PATH, mark: heavyMark },
  );
  check(
    `${prefix}: a heavy folder stays at its preview with a warning and Load all`,
    heavyGuarded.selected === HEAVY_PATH &&
      heavyGuarded.rows === 0 &&
      heavyGuarded.more === null &&
      heavyGuarded.note?.includes("thousands of items") &&
      heavyGuarded.note?.includes("12 items") &&
      heavyGuarded.action === "Load all" &&
      heavyGuarded.noteFits &&
      !heavyGuarded.listed.includes(HEAVY_PATH) &&
      Math.abs(heavyGuarded.height - (28 + 16 + 2 * 28)) <= 0.5,
    heavyGuarded,
  );

  await heavyPage.evaluate((path) => {
    document
      .querySelector(
        `.dir-group[data-path="${path}"] .group-note__action`,
      )
      ?.click();
  }, HEAVY_PATH);
  await heavyPage.waitForFunction(
    (path) =>
      document.querySelectorAll(
        `.dir-group[data-path="${path}"] .dir-group__body > .file-row`,
      ).length === 12,
    HEAVY_PATH,
    { timeout: 8000 },
  );
  await heavyPage.waitForTimeout(300);
  const heavyLoaded = await heavyPage.evaluate(
    ({ path, mark }) => {
      const card = document.querySelector(`.dir-group[data-path="${path}"]`);
      const body = card?.querySelector(":scope > .dir-group__body");
      const scaleMatch = /scale\(([-0-9.]+)\)/.exec(
        document.querySelector(".world")?.style.transform ?? "",
      );
      const scale = scaleMatch ? Number(scaleMatch[1]) : 1;
      return {
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
        note: Boolean(body?.querySelector(".group-note--heavy")),
        listed: window.__TAURI_CALLS__.lists
          .slice(mark)
          .map((call) => call.dir)
          .filter((dir) => dir === path).length,
        height: (card?.getBoundingClientRect().height ?? 0) / scale,
      };
    },
    { path: HEAVY_PATH, mark: heavyMark },
  );
  check(
    `${prefix}: Load all lists the heavy folder once and removes the warning`,
    heavyLoaded.rows === 12 &&
      heavyLoaded.more === null &&
      heavyLoaded.note === false &&
      heavyLoaded.listed === 1 &&
      Math.abs(heavyLoaded.height - (28 + 16 + 12 * 28)) <= 0.5,
    heavyLoaded,
  );

  // The guard stays off for the session: leaving the card follows the ordinary
  // five-row preview, and returning to it never re-lists the folder.
  const heavyReloadMark = await heavyPage.evaluate(
    () => window.__TAURI_CALLS__.lists.length,
  );
  await heavyPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${R}/one.txt`);
  await heavyPage.waitForTimeout(300);
  const heavyPreview = await heavyPage.evaluate((path) => {
    const card = document.querySelector(`.dir-group[data-path="${path}"]`);
    const body = card?.querySelector(":scope > .dir-group__body");
    return {
      rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
      more: body?.querySelector(":scope > .group-more")?.textContent ?? null,
      note: Boolean(body?.querySelector(".group-note--heavy")),
    };
  }, HEAVY_PATH);
  check(
    `${prefix}: a deep-loaded heavy folder follows the ordinary preview`,
    heavyPreview.rows === 5 &&
      heavyPreview.more === "+7 more" &&
      heavyPreview.note === false,
    heavyPreview,
  );

  await heavyPage.evaluate((path) => {
    document
      .querySelector(`.dir-group[data-path="${path}"] .group-more`)
      ?.click();
  }, HEAVY_PATH);
  await heavyPage.waitForTimeout(300);
  const heavyRevisited = await heavyPage.evaluate(
    ({ path, mark }) => {
      const card = document.querySelector(`.dir-group[data-path="${path}"]`);
      const body = card?.querySelector(":scope > .dir-group__body");
      return {
        rows: body ? body.querySelectorAll(":scope > .file-row").length : -1,
        note: Boolean(body?.querySelector(".group-note--heavy")),
        selected: window.foldgraph.state.selected,
        lists: window.__TAURI_CALLS__.lists.slice(mark).map((call) => call.dir),
      };
    },
    { path: HEAVY_PATH, mark: heavyReloadMark },
  );
  check(
    `${prefix}: the heavy guard stays off after Load all`,
    heavyRevisited.selected === HEAVY_PATH &&
      heavyRevisited.rows === 12 &&
      heavyRevisited.note === false &&
      !heavyRevisited.lists.includes(HEAVY_PATH),
    heavyRevisited,
  );
  await heavyPage.close();

  // RKS-75 + RKS-121: collapse keeps selection/inspector semantics intact while
  // the visual-stability rule keeps the camera and anchored cards still.
  function parseTransform(value) {
    const match =
      /translate\(([-0-9.]+)px,\s*([-0-9.]+)px\)\s*scale\(([-0-9.]+)\)/.exec(
        value ?? "",
      );
    return match
      ? { x: Number(match[1]), y: Number(match[2]), scale: Number(match[3]) }
      : null;
  }

  function axisPanDeltaForTest(start, size, extent, margin = 8) {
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

  function minimalPanDeltaForTest(rect, viewport, margin = 8) {
    return {
      x: axisPanDeltaForTest(rect.x, rect.width, viewport.width, margin),
      y: axisPanDeltaForTest(rect.y, rect.height, viewport.height, margin),
    };
  }

  async function openFixturePage() {
    const page = await browser.newPage({
      viewport: { width: 1600, height: 1000 },
      deviceScaleFactor,
    });
    await page.addInitScript(installStub, { fixture: FIXTURE, ROOT });
    await page.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
    await page.waitForSelector(`.file-row[data-path="${WORK_PATH}"]`, {
      timeout: 15000,
    });
    await page.waitForTimeout(400);
    return page;
  }

  const collapsePage = await openFixturePage();

  /**
   * Reveal the shared three-level chain and select the deep file. Ends with a
   * whole-tree Fit so every gesture starts from the same, fully visible camera
   * baseline; the gesture checks spy on Fit after this point.
   */
  async function prepareDeepChain(page) {
    await page.evaluate(
      async ({ root, chain, target }) => {
        const sleep = (ms) =>
          new Promise((resolve) => setTimeout(resolve, ms));
        const more = document.querySelector(
          `.dir-group[data-path="${root}"] .group-more`,
        );
        if (more) {
          more.click();
          await sleep(300);
        }
        for (const path of chain) {
          const folded = document.querySelector(
            `.dir-group[data-path="${path}"].is-folded .dir-group__fold`,
          );
          if (folded) {
            folded.click();
            await sleep(320);
          }
          if (!document.querySelector(`.dir-group[data-path="${path}"]`)) {
            document
              .querySelector(
                `.file-row[data-path="${path}"] .file-row__chevron`,
              )
              ?.click();
            await sleep(340);
          }
          if (!document.querySelector(`.dir-group[data-path="${path}"]`)) {
            throw new Error(`RKS-121: could not open ${path}`);
          }
        }
        document.querySelector(`.file-row[data-path="${target}"]`)?.click();
        await sleep(300);
        window.foldgraph.graph.fit();
        await sleep(400);
      },
      {
        root: R,
        chain: [WORK_PATH, DEEP_PATH, LEVEL2_PATH],
        target: DEEP_TARGET,
      },
    );
    await page.waitForFunction(
      (path) => window.foldgraph.state.selected === path,
      DEEP_TARGET,
      { timeout: 5000 },
    );
  }

  await prepareDeepChain(collapsePage);
  const deepChain = await collapsePage.evaluate(
    ({ work, deep, level2, target }) => ({
      selected: window.foldgraph.state.selected,
      workCard: Boolean(document.querySelector(`.dir-group[data-path="${work}"]`)),
      deepCard: Boolean(document.querySelector(`.dir-group[data-path="${deep}"]`)),
      level2Card: Boolean(
        document.querySelector(`.dir-group[data-path="${level2}"]`),
      ),
      targetRow: Boolean(
        document.querySelector(`.file-row[data-path="${target}"]`),
      ),
      inspector: document.querySelector(".inspector__name")?.textContent ?? null,
    }),
    { work: WORK_PATH, deep: DEEP_PATH, level2: LEVEL2_PATH, target: DEEP_TARGET },
  );
  check(
    `${prefix}: RKS-75 opens Work → Deep → Level2 and selects the deep file`,
    deepChain.selected === DEEP_TARGET &&
      deepChain.workCard &&
      deepChain.deepCard &&
      deepChain.level2Card &&
      deepChain.targetRow &&
      deepChain.inspector === "target.txt",
    deepChain,
  );

  const visibleCollapse = await collapsePage.evaluate(async ({ work, root, target }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    let fitCalls = 0;
    const originalFit = view.fit;
    view.fit = function (...args) {
      fitCalls += 1;
      return originalFit.apply(this, args);
    };
    const samples = [];
    let last = world.style.transform;
    const timer = setInterval(() => {
      const value = world.style.transform;
      if (value !== last) {
        samples.push({ t: performance.now(), value });
        last = value;
      }
    }, 10);
    const pointOf = (element) => {
      const rect = element?.getBoundingClientRect();
      return rect
        ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
        : null;
    };
    const rootHeaderBefore = pointOf(
      document.querySelector(`.dir-group[data-path="${root}"]`),
    );
    const workRowBefore = pointOf(
      document.querySelector(`.file-row[data-path="${work}"]`),
    );
    const before = world.style.transform;
    document
      .querySelector(`.file-row[data-path="${work}"] .file-row__chevron`)
      ?.click();
    await sleep(650);
    clearInterval(timer);
    view.fit = originalFit;
    const primary = document.querySelector(
      ".file-row.is-primary, .dir-group.is-primary",
    );
    return {
      before,
      final: world.style.transform,
      samples: samples.length,
      fitCalls,
      rootHeaderBefore,
      rootHeaderAfter: pointOf(
        document.querySelector(`.dir-group[data-path="${root}"]`),
      ),
      workRowBefore,
      workRowAfter: pointOf(
        document.querySelector(`.file-row[data-path="${work}"]`),
      ),
      selected: window.foldgraph.state.selected,
      selection: [...window.foldgraph.state.selection],
      inspector: document.querySelector(".inspector__name")?.textContent ?? null,
      primary: primary?.dataset.path ?? null,
      primaryRendered: Boolean(document.querySelector(`[data-path="${work}"]`)),
      workCard: Boolean(document.querySelector(`.dir-group[data-path="${work}"]`)),
      targetRow: Boolean(
        document.querySelector(`.file-row[data-path="${target}"]`),
      ),
    };
  }, { work: WORK_PATH, root: R, target: DEEP_TARGET });
  check(
    `${prefix}: RKS-75 visible collapse moves selection and the inspector to Work`,
    visibleCollapse.selected === WORK_PATH &&
      visibleCollapse.selection.length === 1 &&
      visibleCollapse.selection[0] === WORK_PATH &&
      visibleCollapse.inspector === "Work" &&
      visibleCollapse.primary === WORK_PATH &&
      visibleCollapse.primaryRendered &&
      visibleCollapse.workCard === false &&
      visibleCollapse.targetRow === false,
    visibleCollapse,
  );
  const sameRect = (left, right) =>
    Boolean(left && right) &&
    Math.abs(left.left - right.left) <= 1.5 &&
    Math.abs(left.top - right.top) <= 1.5 &&
    Math.abs(left.width - right.width) <= 1.5 &&
    Math.abs(left.height - right.height) <= 1.5;
  check(
    `${prefix}: RKS-121 visible collapse keeps the camera, parent card, and clicked row still`,
    visibleCollapse.before === visibleCollapse.final &&
      visibleCollapse.samples === 0 &&
      visibleCollapse.fitCalls === 0 &&
      sameRect(visibleCollapse.rootHeaderBefore, visibleCollapse.rootHeaderAfter) &&
      sameRect(visibleCollapse.workRowBefore, visibleCollapse.workRowAfter),
    {
      before: visibleCollapse.before,
      final: visibleCollapse.final,
      samples: visibleCollapse.samples,
      fitCalls: visibleCollapse.fitCalls,
      rootHeaderBefore: visibleCollapse.rootHeaderBefore,
      rootHeaderAfter: visibleCollapse.rootHeaderAfter,
      workRowBefore: visibleCollapse.workRowBefore,
      workRowAfter: visibleCollapse.workRowAfter,
    },
  );

  const beforeReexpand = await collapsePage.evaluate(
    () => document.querySelector(".world").style.transform,
  );
  await collapsePage.evaluate((path) => {
    document
      .querySelector(`.file-row[data-path="${path}"] .file-row__chevron`)
      ?.click();
  }, WORK_PATH);
  await collapsePage.waitForSelector(`.dir-group[data-path="${WORK_PATH}"]`, {
    timeout: 5000,
  });
  await collapsePage.waitForTimeout(450);
  const reexpanded = await collapsePage.evaluate(
    ({ work, deep, target }) => ({
      transform: document.querySelector(".world").style.transform,
      workCard: Boolean(document.querySelector(`.dir-group[data-path="${work}"]`)),
      deepCard: Boolean(document.querySelector(`.dir-group[data-path="${deep}"]`)),
      targetRow: Boolean(
        document.querySelector(`.file-row[data-path="${target}"]`),
      ),
    }),
    { work: WORK_PATH, deep: DEEP_PATH, target: DEEP_TARGET },
  );
  check(
    `${prefix}: RKS-121 re-expanding a visible card leaves the camera untouched`,
    reexpanded.transform === beforeReexpand &&
      reexpanded.workCard &&
      reexpanded.deepCard &&
      reexpanded.targetRow,
    reexpanded,
  );

  const siblingExpand = await collapsePage.evaluate(
    async ({ sibling, work }) => {
      const world = document.querySelector(".world");
      const calls = [];
      const original = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        calls.push(Number(args[1]?.duration) || 0);
        return original.apply(this, args);
      };
      const before = world.style.transform;
      document
        .querySelector(`.file-row[data-path="${sibling}"] .file-row__chevron`)
        ?.click();
      await new Promise((resolve) => setTimeout(resolve, 480));
      Element.prototype.animate = original;
      return {
        before,
        after: world.style.transform,
        calls,
        siblingCard: Boolean(
          document.querySelector(`.dir-group[data-path="${sibling}"]`),
        ),
        workCard: Boolean(document.querySelector(`.dir-group[data-path="${work}"]`)),
      };
    },
    { sibling: `${R}/Photos`, work: WORK_PATH },
  );
  check(
    `${prefix}: RKS-121 expanding a sibling reflows smoothly without touching the camera`,
    siblingExpand.before === siblingExpand.after &&
      siblingExpand.siblingCard &&
      siblingExpand.workCard &&
      siblingExpand.calls.some(
        (duration) => duration >= 160 && duration <= 200,
      ),
    siblingExpand,
  );

  await collapsePage.evaluate((target) => {
    document.querySelector(`.file-row[data-path="${target}"]`)?.click();
  }, DEEP_TARGET);
  await collapsePage.waitForTimeout(350);
  await collapsePage.evaluate((outside) => {
    document
      .querySelector(`.file-row[data-path="${outside}"]`)
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, metaKey: true }));
  }, `${R}/one.txt`);
  await collapsePage.waitForTimeout(250);
  await collapsePage.evaluate((path) => {
    document
      .querySelector(`.file-row[data-path="${path}"] .file-row__chevron`)
      ?.click();
  }, WORK_PATH);
  await collapsePage.waitForTimeout(600);
  const multiAfter = await collapsePage.evaluate(
    ({ work, outside, target }) => ({
      selected: window.foldgraph.state.selected,
      selection: [...window.foldgraph.state.selection],
      inspector: document.querySelector(".inspector__name")?.textContent ?? null,
      workSelected: document
        .querySelector(`.file-row[data-path="${work}"]`)
        ?.classList.contains("is-selected") === true,
      workPrimary: document
        .querySelector(`.file-row[data-path="${work}"]`)
        ?.classList.contains("is-primary") === true,
      outsidePrimary: document
        .querySelector(`.file-row[data-path="${outside}"]`)
        ?.classList.contains("is-primary") === true,
      targetRow: Boolean(
        document.querySelector(`.file-row[data-path="${target}"]`),
      ),
    }),
    { work: WORK_PATH, outside: `${R}/one.txt`, target: DEEP_TARGET },
  );
  check(
    `${prefix}: RKS-75 collapse keeps an outside selection and its primary`,
    multiAfter.selected === `${R}/one.txt` &&
      multiAfter.selection.length === 2 &&
      multiAfter.selection.includes(WORK_PATH) &&
      multiAfter.selection.includes(`${R}/one.txt`) &&
      multiAfter.inspector === "one.txt" &&
      multiAfter.workSelected &&
      multiAfter.outsidePrimary &&
      multiAfter.workPrimary === false &&
      multiAfter.targetRow === false,
    multiAfter,
  );

  // Folding the root keeps its own card anchored; no parent fallback or Fit.
  await collapsePage.evaluate(() => {
    window.foldgraph.graph.fit();
  });
  await collapsePage.waitForTimeout(400);
  const rootBeforeFold = await collapsePage.evaluate((root) => {
    const rect = document
      .querySelector(`.dir-group[data-path="${root}"]`)
      ?.getBoundingClientRect();
    return {
      // Map v2 anchors the focused card's midpoint, so folding a card keeps
      // its centre on screen while the card shrinks around that point.
      point: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
      transform: document.querySelector(".world").style.transform,
    };
  }, R);
  await collapsePage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .dir-group__fold`)
      ?.click();
  }, R);
  await collapsePage.waitForTimeout(500);
  const rootFold = await collapsePage.evaluate((root) => {
    const rect = document
      .querySelector(`.dir-group[data-path="${root}"]`)
      ?.getBoundingClientRect();
    return {
      point: rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null,
      transform: document.querySelector(".world").style.transform,
      folded: document
        .querySelector(`.dir-group[data-path="${root}"]`)
        ?.classList.contains("is-folded") === true,
      selected: window.foldgraph.state.selected,
    };
  }, R);
  const rootStayed =
    rootBeforeFold.point && rootFold.point
      ? Math.abs(rootBeforeFold.point.x - rootFold.point.x) <= 1.5 &&
        Math.abs(rootBeforeFold.point.y - rootFold.point.y) <= 1.5
      : false;
  check(
    `${prefix}: RKS-121 folding the root keeps its centre anchored and the camera still`,
    rootStayed &&
      rootFold.transform === rootBeforeFold.transform &&
      rootFold.folded &&
      rootFold.selected === R,
    { before: rootBeforeFold, after: rootFold, rootStayed },
  );
  await collapsePage.close();

  // RKS-121: fully visible expand, fold, unfold, selection disclosure, and
  // collapse leave the camera transform untouched and never call Fit.
  const stabilityPage = await openFixturePage();
  await stabilityPage.evaluate(() => {
    window.foldgraph.graph.fit();
  });
  await stabilityPage.waitForTimeout(400);
  const fitsExpand = await stabilityPage.evaluate(async ({ work }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    let fitCalls = 0;
    const originalFit = view.fit;
    view.fit = function (...args) {
      fitCalls += 1;
      return originalFit.apply(this, args);
    };
    const rectOf = (selector) => {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      return rect
        ? {
            left: rect.left,
            top: rect.top,
            right: rect.right,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
          }
        : null;
    };
    const rootBefore = rectOf(`.dir-group[data-path="${work.split("/").slice(0, -1).join("/")}"]`);
    const rowBefore = rectOf(`.file-row[data-path="${work}"]`);
    const before = world.style.transform;
    document
      .querySelector(`.file-row[data-path="${work}"] .file-row__chevron`)
      ?.click();
    await sleep(520);
    view.fit = originalFit;
    const viewport = document.getElementById("viewport")?.getBoundingClientRect();
    const card = rectOf(`.dir-group[data-path="${work}"]`);
    return {
      before,
      final: world.style.transform,
      fitCalls,
      rootBefore,
      rootAfter: rectOf(`.dir-group[data-path="${work.split("/").slice(0, -1).join("/")}"]`),
      rowBefore,
      rowAfter: rectOf(`.file-row[data-path="${work}"]`),
      card,
      viewport: viewport
        ? { left: viewport.left, top: viewport.top, right: viewport.right, bottom: viewport.bottom }
        : null,
    };
  }, { work: WORK_PATH });
  const fitsInside =
    fitsExpand.card && fitsExpand.viewport
      ? fitsExpand.card.left >= fitsExpand.viewport.left &&
        fitsExpand.card.top >= fitsExpand.viewport.top &&
        fitsExpand.card.right <= fitsExpand.viewport.right &&
        fitsExpand.card.bottom <= fitsExpand.viewport.bottom
      : false;
  check(
    `${prefix}: RKS-121 expanding a fully visible branch keeps cards and camera still`,
    fitsExpand.before === fitsExpand.final &&
      fitsExpand.fitCalls === 0 &&
      sameRect(fitsExpand.rootBefore, fitsExpand.rootAfter) &&
      sameRect(fitsExpand.rowBefore, fitsExpand.rowAfter) &&
      fitsInside,
    { ...fitsExpand, fitsInside },
  );

  const fitsFold = await stabilityPage.evaluate(async ({ work }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    let fitCalls = 0;
    const originalFit = view.fit;
    view.fit = function (...args) {
      fitCalls += 1;
      return originalFit.apply(this, args);
    };
    const cardRect = () =>
      document.querySelector(`.dir-group[data-path="${work}"]`)?.getBoundingClientRect();
    const start = cardRect();
    const before = world.style.transform;
    document
      .querySelector(`.dir-group[data-path="${work}"] .dir-group__fold`)
      ?.click();
    await sleep(430);
    const folded = document
      .querySelector(`.dir-group[data-path="${work}"]`)
      ?.classList.contains("is-folded") === true;
    const foldedRect = cardRect();
    const foldedTransform = world.style.transform;
    document
      .querySelector(`.dir-group[data-path="${work}"] .dir-group__fold`)
      ?.click();
    await sleep(520);
    view.fit = originalFit;
    const unfolded = document
      .querySelector(`.dir-group[data-path="${work}"]`)
      ?.classList.contains("is-folded") === false;
    const unfoldedRect = cardRect();
    return {
      before,
      foldedTransform,
      final: world.style.transform,
      fitCalls,
      folded,
      unfolded,
      start: start ? { left: start.left, top: start.top } : null,
      foldedRect: foldedRect ? { left: foldedRect.left, top: foldedRect.top } : null,
      unfoldedRect: unfoldedRect ? { left: unfoldedRect.left, top: unfoldedRect.top } : null,
    };
  }, { work: WORK_PATH });
  check(
    `${prefix}: RKS-121 folding and unfolding a visible card keeps its header and camera still`,
    fitsFold.folded &&
      fitsFold.unfolded &&
      fitsFold.before === fitsFold.foldedTransform &&
      fitsFold.before === fitsFold.final &&
      fitsFold.fitCalls === 0 &&
      fitsFold.start &&
      fitsFold.foldedRect &&
      fitsFold.unfoldedRect &&
      Math.abs(fitsFold.start.left - fitsFold.foldedRect.left) <= 1.5 &&
      Math.abs(fitsFold.start.top - fitsFold.foldedRect.top) <= 1.5 &&
      Math.abs(fitsFold.start.left - fitsFold.unfoldedRect.left) <= 1.5 &&
      Math.abs(fitsFold.start.top - fitsFold.unfoldedRect.top) <= 1.5,
    fitsFold,
  );

  const fitsSelect = await stabilityPage.evaluate(async ({ file, work, root }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    let fitCalls = 0;
    const originalFit = view.fit;
    view.fit = function (...args) {
      fitCalls += 1;
      return originalFit.apply(this, args);
    };
    const cardCentre = () => {
      const card = document
        .querySelector(`.dir-group[data-path="${root}"]`)
        ?.getBoundingClientRect();
      const viewport = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      if (!card || !viewport) return null;
      return {
        dx: card.left + card.width / 2 - (viewport.left + viewport.width / 2),
        dy: card.top + card.height / 2 - (viewport.top + viewport.height / 2),
        rows: document.querySelectorAll(
          `.dir-group[data-path="${root}"] .dir-group__body > .file-row`,
        ).length,
        more: document.querySelector(
          `.dir-group[data-path="${root}"] .group-more`,
        )?.textContent ?? null,
      };
    };
    const beforeTransform = world.style.transform;
    document.querySelector(`.file-row[data-path="${file}"]`)?.click();
    await sleep(520);
    const selected = cardCentre();
    const afterTransform = world.style.transform;
    document
      .querySelector(`.file-row[data-path="${work}"] .file-row__chevron`)
      ?.click();
    await sleep(460);
    view.fit = originalFit;
    const collapsed = cardCentre();
    const collapseTransform = world.style.transform;
    return {
      beforeTransform,
      afterTransform,
      collapseTransform,
      fitCalls,
      selected,
      collapsed,
      selectedPath: window.foldgraph.state.selected,
      workCard: Boolean(document.querySelector(`.dir-group[data-path="${work}"]`)),
    };
  }, { file: `${R}/one.txt`, work: WORK_PATH, root: R });
  const focusCentred = (sample) =>
    Boolean(sample) && Math.abs(sample.dx) <= 8 && Math.abs(sample.dy) <= 8;
  check(
    `${prefix}: RKS-121 selection disclosure shows all rows, centres the focused card, and a later sibling collapse keeps it anchored`,
    fitsSelect.fitCalls === 0 &&
      fitsSelect.selectedPath === `${R}/one.txt` &&
      fitsSelect.workCard === false &&
      fitsSelect.selected &&
      fitsSelect.collapsed &&
      fitsSelect.selected.rows === 13 &&
      fitsSelect.selected.more === null &&
      fitsSelect.collapsed.rows === 13 &&
      focusCentred(fitsSelect.selected) &&
      focusCentred(fitsSelect.collapsed) &&
      fitsSelect.afterTransform === fitsSelect.collapseTransform,
    fitsSelect,
  );
  await stabilityPage.close();

  // RKS-157: unfolding a card near the viewport edge reflows in place while the
  // focused card (the root when there is no selection) stays anchored on
  // screen — no refit-on-every-change teleport and no camera tween.
  const overflowPage = await openFixturePage();
  await overflowPage.evaluate(() => {
    window.foldgraph.graph.fit();
  });
  await overflowPage.waitForTimeout(400);
  await overflowPage.evaluate(async ({ work }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    document
      .querySelector(`.file-row[data-path="${work}"] .file-row__chevron`)
      ?.click();
    await sleep(440);
    document
      .querySelector(`.dir-group[data-path="${work}"] .dir-group__fold`)
      ?.click();
    await sleep(440);
  }, { work: WORK_PATH });
  const overflowUnfold = await overflowPage.evaluate(async ({ work, root }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    const card = () => document.querySelector(`.dir-group[data-path="${work}"]`);
    const rootCard = () =>
      document.querySelector(`.dir-group[data-path="${root}"]`);
    const cardRect = card().getBoundingClientRect();
    const dx = rect.right - 100 - cardRect.left;
    const dy = rect.bottom - 70 - cardRect.top;
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: -dx,
        deltaY: -dy,
        bubbles: true,
        cancelable: true,
      }),
    );
    // Let the stylesheet's 100 ms manual-pan transform transition settle
    // before measuring the anchored card.
    await sleep(170);
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    let fitCalls = 0;
    const originalFit = view.fit;
    view.fit = function (...args) {
      fitCalls += 1;
      return originalFit.apply(this, args);
    };
    const samples = [];
    let last = world.style.transform;
    const timer = setInterval(() => {
      const value = world.style.transform;
      if (value !== last) {
        samples.push({ t: performance.now(), value });
        last = value;
      }
    }, 10);
    const centreOf = (element) => {
      const box = element?.getBoundingClientRect();
      return box
        ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
        : null;
    };
    const rootBefore = centreOf(rootCard());
    const before = world.style.transform;
    card().querySelector(".dir-group__fold")?.click();
    await sleep(650);
    clearInterval(timer);
    view.fit = originalFit;
    return {
      before,
      final: world.style.transform,
      fitCalls,
      samples,
      unfolded: card()?.classList.contains("is-folded") === false,
      rootBefore,
      rootAfter: centreOf(rootCard()),
    };
  }, { work: WORK_PATH, root: R });
  const overflowRootStayed =
    overflowUnfold.rootBefore && overflowUnfold.rootAfter
      ? Math.abs(overflowUnfold.rootBefore.x - overflowUnfold.rootAfter.x) <= 1.5 &&
        Math.abs(overflowUnfold.rootBefore.y - overflowUnfold.rootAfter.y) <= 1.5
      : false;
  check(
    `${prefix}: RKS-157 unfold near a viewport edge anchors the focused card and leaves the camera still`,
    overflowUnfold.unfolded &&
      overflowUnfold.before === overflowUnfold.final &&
      overflowUnfold.samples.length === 0 &&
      overflowUnfold.fitCalls === 0 &&
      overflowRootStayed,
    { ...overflowUnfold, rootStayed: overflowRootStayed },
  );
  await overflowPage.close();

  // RKS-121: card FLIP and edge paths/dots move smoothly together; final
  // endpoints stay attached to their cards.
  const reflowPage = await openFixturePage();
  await reflowPage.evaluate(() => {
    window.foldgraph.graph.fit();
  });
  await reflowPage.waitForTimeout(400);
  await reflowPage.evaluate(async (file) => {
    // Selecting a root file makes the root card full so the `Few` row below
    // the five-row preview is rendered before it gets its own card.
    document.querySelector(`.file-row[data-path="${file}"]`)?.click();
    await new Promise((resolve) => setTimeout(resolve, 460));
  }, `${R}/one.txt`);
  await reflowPage.evaluate(async (few) => {
    document
      .querySelector(`.file-row[data-path="${few}"] .file-row__chevron`)
      ?.click();
    await new Promise((resolve) => setTimeout(resolve, 440));
  }, `${R}/Few`);
  const reflow = await reflowPage.evaluate(async ({ few, many }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const world = document.querySelector(".world");
    const fewBeforeEl = document.querySelector(
      `.dir-group[data-path="${few}"]`,
    );
    const fewBefore = fewBeforeEl?.getBoundingClientRect();
    const fewBeforeWorld = fewBeforeEl
      ? {
          x: parseFloat(fewBeforeEl.style.left),
          y: parseFloat(fewBeforeEl.style.top),
        }
      : null;
    const edgeBefore = document
      .querySelector(`.edge[data-child-path="${few}"]`)
      ?.getAttribute("d");
    const transformBefore = world.style.transform;
    const calls = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      calls.push(Number(args[1]?.duration) || 0);
      return original.apply(this, args);
    };
    document.querySelector(`.file-row[data-path="${many}"]`)?.click();
    await sleep(55);
    const fewDuringEl = document.querySelector(`.dir-group[data-path="${few}"]`);
    const fewDuring = fewDuringEl?.getBoundingClientRect();
    const fewDuringTranslation = fewDuringEl
      ? new DOMMatrixReadOnly(getComputedStyle(fewDuringEl).transform)
      : null;
    const fewDuringWorld =
      fewDuringEl && fewDuringTranslation
        ? {
            x: parseFloat(fewDuringEl.style.left) + fewDuringTranslation.m41,
            y: parseFloat(fewDuringEl.style.top) + fewDuringTranslation.m42,
          }
        : null;
    const edgeDuring = document
      .querySelector(`.edge[data-child-path="${few}"]`)
      ?.getAttribute("d");
    const animationsDuring = fewDuringEl?.getAnimations?.().map((animation) => {
      const timing = animation.effect?.getTiming?.();
      return Number(timing?.duration) || 0;
    });
    await sleep(460);
    Element.prototype.animate = original;
    const fewAfterEl = document.querySelector(`.dir-group[data-path="${few}"]`);
    const fewAfter = fewAfterEl?.getBoundingClientRect();
    const fewAfterWorld = fewAfterEl
      ? {
          x: parseFloat(fewAfterEl.style.left),
          y: parseFloat(fewAfterEl.style.top),
        }
      : null;
    const edgeAfter = document
      .querySelector(`.edge[data-child-path="${few}"]`)
      ?.getAttribute("d");
    const endpoint = /([-0-9.]+)\s+([-0-9.]+)\s*$/.exec(edgeAfter ?? "");
    const manyEl = document.querySelector(`.dir-group[data-path="${many}"]`);
    const manyRect = manyEl?.getBoundingClientRect();
    const viewport = document
      .getElementById("viewport")
      ?.getBoundingClientRect();
    return {
      calls,
      transformBefore,
      transformAfter: world.style.transform,
      fewBeforeTop: fewBefore?.top ?? null,
      fewDuringTop: fewDuring?.top ?? null,
      fewAfterTop: fewAfter?.top ?? null,
      fewBeforeWorld,
      fewDuringWorld,
      fewAfterWorld,
      edgeBefore,
      edgeDuring,
      edgeAfter,
      animationsDuring,
      endpoint: endpoint
        ? { x: Number(endpoint[1]), y: Number(endpoint[2]) }
        : null,
      cardWorld: fewAfterEl
        ? {
            x: parseFloat(fewAfterEl.style.left),
            y: parseFloat(fewAfterEl.style.top),
          }
        : null,
      manyRect: manyRect
        ? {
            left: manyRect.left,
            top: manyRect.top,
            right: manyRect.right,
            bottom: manyRect.bottom,
          }
        : null,
      viewport: viewport
        ? {
            left: viewport.left,
            top: viewport.top,
            right: viewport.right,
            bottom: viewport.bottom,
          }
        : null,
      manyRows: document.querySelectorAll(
        `.dir-group[data-path="${many}"] .file-row`,
      ).length,
      selected: window.foldgraph.state.selected,
    };
  }, { few: `${R}/Few`, many: MANY_PATH });
  // Map v2 may rebalance the newly expanded Many card to the opposite flank,
  // so the FLIP move is asserted in world space on the axis that moved.
  const reflowWorldMoved =
    Boolean(
      reflow.fewBeforeWorld &&
        reflow.fewDuringWorld &&
        reflow.fewAfterWorld,
    ) &&
    Math.abs(reflow.fewAfterWorld.x - reflow.fewBeforeWorld.x) > 100 &&
    reflow.fewDuringWorld.x > Math.min(reflow.fewBeforeWorld.x, reflow.fewAfterWorld.x) + 1 &&
    reflow.fewDuringWorld.x < Math.max(reflow.fewBeforeWorld.x, reflow.fewAfterWorld.x) - 1;
  const edgeMidway =
    Boolean(reflow.edgeDuring) &&
    reflow.edgeDuring !== reflow.edgeBefore &&
    reflow.edgeDuring !== reflow.edgeAfter;
  const edgeAttached =
    Boolean(reflow.endpoint && reflow.cardWorld) &&
    (Math.abs(reflow.endpoint.x - reflow.cardWorld.x) <= 0.5 ||
      Math.abs(reflow.endpoint.x - (reflow.cardWorld.x + 204)) <= 0.5) &&
    Math.abs(reflow.endpoint.y - (reflow.cardWorld.y + 14)) <= 0.5;
  // Selecting Many (54 rows) focuses and zooms out just enough to show its
  // full card inside the 24 px safe frame while keeping its centre in view.
  const reflowSafe =
    Boolean(reflow.manyRect && reflow.viewport) &&
    reflow.manyRect.left >= reflow.viewport.left + 24 - 0.5 &&
    reflow.manyRect.top >= reflow.viewport.top + 24 - 0.5 &&
    reflow.manyRect.right <= reflow.viewport.right - 24 + 0.5 &&
    reflow.manyRect.bottom <= reflow.viewport.bottom - 24 + 0.5;
  check(
    `${prefix}: RKS-121 reflow animates pushed cards and their edges smoothly and keeps endpoints attached`,
    reflow.selected === MANY_PATH &&
      reflow.manyRows > 50 &&
      reflow.calls.some((duration) => duration === 180) &&
      (reflow.animationsDuring ?? []).some((duration) => duration === 180) &&
      reflow.transformBefore !== reflow.transformAfter &&
      reflowWorldMoved &&
      edgeMidway &&
      edgeAttached &&
      reflowSafe,
    {
      ...reflow,
      reflowWorldMoved,
      edgeMidway,
      edgeAttached,
      reflowSafe,
    },
  );
  // Watcher patches and visibility filters rerender without snapping the
  // reconciled card positions back to a fresh layout.
  const watcherNoSnap = await reflowPage.evaluate(async ({ watch }) => {
    const snapshot = () =>
      Object.fromEntries(
        [...document.querySelectorAll(".dir-group")].map((element) => [
          element.dataset.path,
          parseFloat(element.style.top),
        ]),
      );
    const before = snapshot();
    const rootPath = window.foldgraph.state.root.path;
    window.__FAKE__.addNode({
      id: watch,
      parentId: rootPath,
      name: "watch-121.txt",
      path: watch,
      kind: "file",
      isSymlink: false,
      isPackage: false,
      isHidden: false,
      hasChildren: null,
      childCount: null,
      size: 10,
      modifiedAt: 1765000000,
      error: null,
    });
    window.__emit("fs-changed", {
      rootId: "root-1",
      dir: rootPath,
      removed: false,
    });
    const start = performance.now();
    await new Promise((resolve) => {
      const timer = setInterval(() => {
        if (
          document.querySelector(`.file-row[data-path="${watch}"]`) ||
          performance.now() - start > 4000
        ) {
          clearInterval(timer);
          resolve();
        }
      }, 20);
    });
    return { before, after: snapshot() };
  }, { watch: `${R}/watch-121.txt` });
  const watcherNoSnapOk =
    Object.keys(watcherNoSnap.before).length > 0 &&
    Object.keys(watcherNoSnap.before).every(
      (path) =>
        Object.prototype.hasOwnProperty.call(watcherNoSnap.after, path) &&
        Math.abs(watcherNoSnap.after[path] - watcherNoSnap.before[path]) <= 0.5,
    );
  check(
    `${prefix}: RKS-121 watcher patches do not snap reconciled cards back`,
    watcherNoSnapOk,
    watcherNoSnap,
  );

  const filterNoSnap = await reflowPage.evaluate(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const snapshot = () =>
      Object.fromEntries(
        [...document.querySelectorAll(".dir-group")].map((element) => {
          const top = parseFloat(element.style.top);
          const height = element.getBoundingClientRect().height;
          return [
            element.dataset.path,
            { top, height, styleHeight: element.offsetHeight },
          ];
        }),
      );
    // Use the world-space card height from its own layout geometry.
    const snapshotWorld = () => {
      const match = /scale\(([-0-9.]+)\)/.exec(
        document.querySelector(".world").style.transform,
      );
      const scale = match ? Number(match[1]) : 1;
      return Object.fromEntries(
        [...document.querySelectorAll(".dir-group")].map((element) => {
          const rect = element.getBoundingClientRect();
          const top = parseFloat(element.style.top);
          const height = rect.height / scale;
          return [element.dataset.path, { top, height, centre: top + height / 2 }];
        }),
      );
    };
    const before = snapshotWorld();
    window.__emit("menu-action", { id: "view.showFiles" });
    await sleep(220);
    const filtered = snapshotWorld();
    window.__emit("menu-action", { id: "view.showFiles" });
    await sleep(220);
    const restored = snapshotWorld();
    return {
      before,
      filtered,
      restored,
      showFiles: window.foldgraph.state.filters.showFiles,
    };
  });
  // Map v2 anchors the focused card's midpoint: a card whose height changes
  // during filtering keeps its centre fixed (so its top moves by half the
  // height delta), while every other card keeps its top-left position.
  const filterNoSnapOk =
    filterNoSnap.showFiles === true &&
    Object.keys(filterNoSnap.before).every((path) => {
      if (!Object.prototype.hasOwnProperty.call(filterNoSnap.filtered, path)) {
        return false;
      }
      if (!Object.prototype.hasOwnProperty.call(filterNoSnap.restored, path)) {
        return false;
      }
      const before = filterNoSnap.before[path];
      const filtered = filterNoSnap.filtered[path];
      const restored = filterNoSnap.restored[path];
      // The focused Many card keeps its midpoint fixed while its height
      // changes; every other card keeps its settled top-left position.
      const stableFiltered =
        path === MANY_PATH
          ? Math.abs(filtered.centre - before.centre) <= 0.5
          : Math.abs(filtered.top - before.top) <= 0.5;
      return (
        stableFiltered &&
        Math.abs(restored.top - before.top) <= 0.5
      );
    });
  check(
    `${prefix}: RKS-121 filter updates do not snap reconciled cards back`,
    filterNoSnapOk,
    filterNoSnap,
  );
  await reflowPage.close();

  // RKS-157: reduced motion and Animations off apply selection focus,
  // expansion disclosure, and layout instantly — no WAAPI calls, no camera
  // tween frames, and no Fit teleport.
  const motionPage = await openFixturePage();
  async function selectAndMeasure(page, path) {
    return page.evaluate(async (target) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const world = document.querySelector(".world");
      const view = window.foldgraph.graph;
      let fitCalls = 0;
      const originalFit = view.fit;
      view.fit = function (...args) {
        fitCalls += 1;
        return originalFit.apply(this, args);
      };
      const calls = [];
      const originalAnimate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        calls.push(Number(args[1]?.duration) || 0);
        return originalAnimate.apply(this, args);
      };
      const samples = [];
      let last = world.style.transform;
      const timer = setInterval(() => {
        const value = world.style.transform;
        if (value !== last) {
          samples.push(value);
          last = value;
        }
      }, 10);
      const before = world.style.transform;
      document.querySelector(`.file-row[data-path="${target}"]`)?.click();
      // Let the lazy listing promise resolve; reduced motion applies every
      // state change synchronously without an intermediate camera frame.
      await sleep(0);
      const atClick = world.style.transform;
      await sleep(500);
      clearInterval(timer);
      Element.prototype.animate = originalAnimate;
      view.fit = originalFit;
      const card = document.querySelector(`.dir-group[data-path="${target}"]`);
      const cardRect = card?.getBoundingClientRect();
      const viewport = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      return {
        before,
        atClick,
        final: world.style.transform,
        setTransform: document.querySelector(".world").style.transform,
        fitCalls,
        calls,
        samples,
        cardCentre:
          cardRect && viewport
            ? {
                dx:
                  cardRect.left +
                  cardRect.width / 2 -
                  (viewport.left + viewport.width / 2),
                dy:
                  cardRect.top +
                  cardRect.height / 2 -
                  (viewport.top + viewport.height / 2),
              }
            : null,
        selected: window.foldgraph.state.selected,
        rows: document.querySelectorAll(
          `.dir-group[data-path="${target}"] .dir-group__body > .file-row`,
        ).length,
        more: document.querySelector(
          `.dir-group[data-path="${target}"] .group-more`,
        )?.textContent ?? null,
      };
    }, path);
  }

  await motionPage.emulateMedia({ reducedMotion: "reduce" });
  const reducedSelect = await selectAndMeasure(motionPage, `${R}/Photos`);
  await motionPage.emulateMedia({ reducedMotion: "no-preference" });
  const reducedCentred =
    reducedSelect.cardCentre &&
    Math.abs(reducedSelect.cardCentre.dx) <= 8 &&
    Math.abs(reducedSelect.cardCentre.dy) <= 8;
  check(
    `${prefix}: RKS-157 reduced motion applies selection focus and layout instantly`,
    reducedSelect.selected === `${R}/Photos` &&
      reducedSelect.rows === 1 &&
      reducedSelect.more === null &&
      reducedSelect.atClick !== reducedSelect.before &&
      reducedSelect.atClick === reducedSelect.final &&
      reducedSelect.calls.length === 0 &&
      reducedSelect.samples.every((value) => value === reducedSelect.atClick) &&
      reducedSelect.fitCalls === 0 &&
      reducedCentred,
    { ...reducedSelect, reducedCentred },
  );

  await motionPage.evaluate(() => {
    document.documentElement.dataset.animations = "off";
  });
  const motionOffSelect = await selectAndMeasure(motionPage, `${R}/Archive`);
  await motionPage.evaluate(() => {
    document.documentElement.dataset.animations = "on";
  });
  const motionOffCentred =
    motionOffSelect.cardCentre &&
    Math.abs(motionOffSelect.cardCentre.dx) <= 8 &&
    Math.abs(motionOffSelect.cardCentre.dy) <= 8;
  check(
    `${prefix}: RKS-157 Animations off applies selection focus and layout instantly`,
    motionOffSelect.selected === `${R}/Archive` &&
      motionOffSelect.atClick === motionOffSelect.final &&
      motionOffSelect.calls.length === 0 &&
      motionOffSelect.samples.every(
        (value) => value === motionOffSelect.atClick,
      ) &&
      motionOffSelect.fitCalls === 0 &&
      motionOffCentred,
    { ...motionOffSelect, motionOffCentred },
  );

  // Any new gesture wins: Fit, zoom, or wheel during a selection focus tween
  // cancels it cleanly and the new gesture's transform holds.
  const interruptTargets = [`${R}/Photos`, `${R}/Archive`, `${R}/Photos`];
  const interruptActions = ["fit", "zoom", "wheel"];
  for (let index = 0; index < interruptActions.length; index += 1) {
    const action = interruptActions[index];
    const target = interruptTargets[index];
    await motionPage.evaluate(() => {
      window.foldgraph.graph.fit();
    });
    await motionPage.waitForTimeout(380);
    const interrupted = await motionPage.evaluate(async ({ target, action }) => {
      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const world = document.querySelector(".world");
      const view = window.foldgraph.graph;
      const samples = [];
      let last = world.style.transform;
      const timer = setInterval(() => {
        const value = world.style.transform;
        if (value !== last) {
          samples.push(value);
          last = value;
        }
      }, 10);
      const before = world.style.transform;
      document.querySelector(`.file-row[data-path="${target}"]`)?.click();
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      await sleep(40);
      const mid = world.style.transform;
      if (action === "fit") {
        view.fit();
      } else if (action === "zoom") {
        view.zoomBy(1.1);
      } else {
        document.getElementById("viewport").dispatchEvent(
          new WheelEvent("wheel", {
            deltaX: 37,
            deltaY: 29,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      const atAction = world.style.transform;
      await sleep(520);
      clearInterval(timer);
      const camera = view.getCamera();
      const viewport = document
        .getElementById("viewport")
        .getBoundingClientRect();
      const bounds = view.getBounds();
      let fitCentred = null;
      if (action === "fit") {
        const availableWidth = Math.max(1, viewport.width - 64);
        const availableHeight = Math.max(1, viewport.height - 64);
        const rawScale = Math.min(
          availableWidth / Math.max(bounds.width, 1),
          availableHeight / Math.max(bounds.height, 1),
        );
        const expectedScale = Math.min(1.5, Math.max(0.5, rawScale));
        const centreX =
          camera.pan.x + ((bounds.x ?? 0) + bounds.width / 2) * camera.scale;
        const centreY =
          camera.pan.y + ((bounds.y ?? 0) + bounds.height / 2) * camera.scale;
        fitCentred =
          Math.abs(camera.scale - expectedScale) <= 0.005 &&
          Math.abs(centreX - viewport.width / 2) <= 1 &&
          Math.abs(centreY - viewport.height / 2) <= 1;
      }
      return {
        before,
        mid,
        atAction,
        final: world.style.transform,
        samples: samples.length,
        fitCentred,
      };
    }, { target, action });
    if (action === "fit") {
      check(
        `${prefix}: RKS-121 ${action} cancels an in-flight focus camera pan cleanly`,
        Boolean(interrupted.atAction) &&
          interrupted.mid !== interrupted.final &&
          interrupted.fitCentred === true,
        { action, ...interrupted },
      );
    } else {
      check(
        `${prefix}: RKS-121 ${action} cancels an in-flight focus camera pan cleanly`,
        Boolean(interrupted.atAction) &&
          interrupted.final === interrupted.atAction,
        { action, ...interrupted },
      );
    }
  }
  await motionPage.close();

  // RKS-75 + RKS-121: every collapse gesture keeps the same selection remap,
  // anchors the right card, and never moves the camera.
  const gesturePage = await openFixturePage();

  async function recordCollapseGesture(
    label,
    anchorCard,
    perform,
    { centresFocus = false } = {},
  ) {
    await prepareDeepChain(gesturePage);
    const pre = await gesturePage.evaluate(
      async ({ work, anchorName }) => {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const world = document.querySelector(".world");
        const rootPath = window.foldgraph.state.root?.path;
        const anchorPath = anchorName === "card" ? work : rootPath;
        const rectOf = () =>
          document
            .querySelector(`.dir-group[data-path="${anchorPath}"]`)
            ?.getBoundingClientRect();
        const start = rectOf();
        const record = {
          before: world.style.transform,
          anchorPoint: start
            ? {
                x: start.left + start.width / 2,
                y: start.top + start.height / 2,
              }
            : null,
          samples: [],
          last: world.style.transform,
          timer: 0,
        };
        record.timer = setInterval(() => {
          const value = world.style.transform;
          if (value !== record.last) {
            record.samples.push({ t: performance.now(), value });
            record.last = value;
          }
        }, 10);
        record.fitCalls = 0;
        record.originalFit = window.foldgraph.graph.fit;
        window.foldgraph.graph.fit = function (...args) {
          record.fitCalls += 1;
          return record.originalFit.apply(this, args);
        };
        window.__RKS121_GESTURE__ = record;
        await sleep(0);
        return {
          before: record.before,
          anchorPoint: record.anchorPoint,
        };
      },
      { work: WORK_PATH, anchorName: anchorCard },
    );

    await perform();
    await gesturePage.waitForTimeout(650);
    const post = await gesturePage.evaluate(
      ({ work, target, anchorName }) => {
        const record = window.__RKS121_GESTURE__;
        clearInterval(record.timer);
        window.foldgraph.graph.fit = record.originalFit;
        const rootPath = window.foldgraph.state.root?.path;
        const anchorPath = anchorName === "card" ? work : rootPath;
        const anchor = document
          .querySelector(`.dir-group[data-path="${anchorPath}"]`)
          ?.getBoundingClientRect();
        const viewport = document
          .getElementById("viewport")
          ?.getBoundingClientRect();
        const primary = document.querySelector(
          ".file-row.is-primary, .dir-group.is-primary",
        );
        return {
          final: document.querySelector(".world").style.transform,
          samples: record.samples.length,
          fitCalls: record.fitCalls,
          selected: window.foldgraph.state.selected,
          selection: [...window.foldgraph.state.selection],
          inspector:
            document.querySelector(".inspector__name")?.textContent ?? null,
          primary: primary?.dataset.path ?? null,
          anchorPoint: anchor
            ? {
                x: anchor.left + anchor.width / 2,
                y: anchor.top + anchor.height / 2,
              }
            : null,
          viewport: viewport
            ? {
                x: viewport.left + viewport.width / 2,
                y: viewport.top + viewport.height / 2,
              }
            : null,
          workCard: document.querySelector(`.dir-group[data-path="${work}"]`)
            ?.classList.contains("is-folded") === true
            ? "folded"
            : Boolean(document.querySelector(`.dir-group[data-path="${work}"]`))
              ? "open"
              : "gone",
          targetRow: Boolean(
            document.querySelector(`.file-row[data-path="${target}"]`),
          ),
        };
      },
      { work: WORK_PATH, target: DEEP_TARGET, anchorName: anchorCard },
    );
    const anchorStayed =
      pre.anchorPoint && post.anchorPoint
        ? Math.abs(pre.anchorPoint.x - post.anchorPoint.x) <= 1.5 &&
          Math.abs(pre.anchorPoint.y - post.anchorPoint.y) <= 1.5
        : false;
    const anchorCentred =
      post.anchorPoint && post.viewport
        ? Math.abs(post.anchorPoint.x - post.viewport.x) <= 8 &&
          Math.abs(post.anchorPoint.y - post.viewport.y) <= 8
        : false;
    const motionOk = centresFocus
      ? post.fitCalls === 0 &&
        anchorCentred &&
        post.final !== pre.before &&
        post.samples > 5
      : post.final === pre.before && post.samples === 0 && anchorStayed;
    const expectedWorkState = anchorCard === "card" ? "folded" : "gone";
    check(
      `${prefix}: RKS-121 ${label} collapse keeps selection remap and ${
        centresFocus ? "centres the new focus card" : "anchors its card without moving the camera"
      }`,
      post.selected === WORK_PATH &&
        post.selection.length === 1 &&
        post.selection[0] === WORK_PATH &&
        post.inspector === "Work" &&
        post.primary === WORK_PATH &&
        post.targetRow === false &&
        post.workCard === expectedWorkState &&
        motionOk,
      {
        ...post,
        before: pre.before,
        anchorStayed,
        anchorCentred,
        centresFocus,
      },
    );
  }

  await recordCollapseGesture(
    "row-click",
    "parent",
    async () => {
      await gesturePage.evaluate((path) => {
        document.querySelector(`.file-row[data-path="${path}"]`)?.click();
      }, WORK_PATH);
    },
    { centresFocus: true },
  );

  await recordCollapseGesture("fold-button", "card", async () => {
    await gesturePage.evaluate((path) => {
      document
        .querySelector(`.dir-group[data-path="${path}"] .dir-group__fold`)
        ?.click();
    }, WORK_PATH);
  });

  await recordCollapseGesture("Left", "parent", async () => {
    await gesturePage.locator(`.file-row[data-path="${WORK_PATH}"]`).focus();
    await gesturePage.keyboard.press("ArrowLeft");
  });

  await recordCollapseGesture("Backspace", "parent", async () => {
    await gesturePage.locator(`.file-row[data-path="${WORK_PATH}"]`).focus();
    await gesturePage.keyboard.press("Backspace");
  });
  await gesturePage.close();

  // RKS-62 review: a folded root must still reveal a deep match, and the
  // reveal must refresh the depth HUD the batch loader owns.
  const foldPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await foldPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await foldPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await foldPage.waitForSelector(`[data-path="${R}/one.txt"]`, {
    timeout: 10000,
  });
  await foldPage.waitForTimeout(400);
  await foldPage.click(`.dir-group[data-path="${R}"] .dir-group__fold`);
  await foldPage.waitForFunction(
    (rootPath) =>
      window.foldgraph.state.folded.has(rootPath) &&
      document
        .querySelector(`.dir-group[data-path="${rootPath}"]`)
        ?.classList.contains("is-folded") === true,
    R,
    { timeout: 5000 },
  );
  const foldedBefore = await foldPage.evaluate(() => ({
    transform: document.querySelector(".world")?.style.transform ?? "",
    depth: document.getElementById("load-depth-label")?.textContent ?? "",
  }));
  const foldedSearchPath = `${R}/Photos/shot.png`;
  await foldPage.fill("#search-input", "shot.png");
  await foldPage.waitForFunction(
    (path) =>
      document.getElementById("search-status")?.textContent === "1" &&
      document
        .querySelector(`[data-path="${path}"]`)
        ?.classList.contains("is-search-current") === true,
    foldedSearchPath,
    { timeout: 10000 },
  );
  await foldPage.waitForTimeout(500);
  const foldedReveal = await foldPage.evaluate(
    (path) => {
      const row = document.querySelector(`[data-path="${path}"]`);
      const rect = row?.getBoundingClientRect();
      const viewport = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      return {
        rendered: row !== null,
        current: row?.classList.contains("is-search-current") === true,
        rootFolded: window.foldgraph.state.folded.has(window.foldgraph.state.root.path),
        status: document.getElementById("search-status")?.textContent ?? "",
        depth: document.getElementById("load-depth-label")?.textContent ?? "",
        transform: document.querySelector(".world")?.style.transform ?? "",
        rowRect: rect
          ? {
              left: rect.left,
              top: rect.top,
              right: rect.right,
              bottom: rect.bottom,
            }
          : null,
        viewport: viewport
          ? {
              left: viewport.left,
              top: viewport.top,
              right: viewport.right,
              bottom: viewport.bottom,
            }
          : null,
      };
    },
    foldedSearchPath,
  );
  const foldedRevealSafe =
    Boolean(foldedReveal.rowRect && foldedReveal.viewport) &&
    foldedReveal.rowRect.left >= foldedReveal.viewport.left + 24 - 0.5 &&
    foldedReveal.rowRect.top >= foldedReveal.viewport.top + 24 - 0.5 &&
    foldedReveal.rowRect.right <= foldedReveal.viewport.right - 24 + 0.5 &&
    foldedReveal.rowRect.bottom <= foldedReveal.viewport.bottom - 24 + 0.5;
  check(
    `${prefix}: a folded root still reveals and focuses a deep match, and the depth HUD catches up`,
    foldedReveal.rendered &&
      foldedReveal.current &&
      foldedReveal.rootFolded === false &&
      foldedReveal.status === "1" &&
      foldedReveal.depth === "Loaded 2 levels" &&
      foldedReveal.depth !== foldedBefore.depth &&
      foldedRevealSafe,
    { foldedBefore, foldedReveal, foldedRevealSafe },
  );

  // RKS-62 review: Fit (and the zoom buttons) must stop an in-flight reveal
  // camera move instead of letting a stale rAF overwrite the new transform.
  // Fit itself animates over 300 ms (RKS-150); wait for it to settle.
  const cameraGuard = await foldPage.evaluate(async (path) => {
    const view = window.foldgraph.graph;
    const world = document.querySelector(".world");
    view.focusPath(path, { animate: true, duration: 1000 });
    await new Promise((resolve) => requestAnimationFrame(resolve));
    view.fit();
    await new Promise((resolve) => setTimeout(resolve, 380));
    const atFit = world.style.transform;
    await new Promise((resolve) => setTimeout(resolve, 220));
    return { atFit, later: world.style.transform };
  }, foldedSearchPath);
  check(
    `${prefix}: Fit cancels an in-flight search camera move`,
    cameraGuard.atFit === cameraGuard.later,
    cameraGuard,
  );
  await foldPage.close();

  // RKS-62: the 500-result cap is visible as `500+` with an explanatory title.
  const capPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await capPage.addInitScript(installStub, {
    fixture: CAP_FIXTURE,
    ROOT: CAP_ROOT,
  });
  await capPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await capPage.waitForSelector(`[data-path="${CP}/cap-0000.txt"]`, {
    timeout: 10000,
  });
  await capPage.fill("#search-input", "cap-");
  await capPage.waitForFunction(
    () => document.getElementById("search-status")?.textContent === "500+",
    undefined,
    { timeout: 15000 },
  );
  const capView = await capPage.evaluate(() => ({
    status: document.getElementById("search-status")?.textContent ?? "",
    title: document.getElementById("search-status")?.title ?? "",
    count: window.foldgraph.state.searchResults.length,
    truncated: window.foldgraph.state.searchTruncated,
    current: document.querySelectorAll(".is-search-current").length,
  }));
  check(
    `${prefix}: the 500-result cap reports 500+ and explains the truncation`,
    capView.status === "500+" &&
      capView.count === 500 &&
      capView.truncated === true &&
      capView.title.includes("first 500") &&
      capView.current === 1,
    capView,
  );

  // RKS-62 review: a match past the listing page merges in from the backend
  // result set instead of being dropped with the unlisted rows.
  const extraPath = `${CP}/cap-0500.txt`;
  await capPage.fill("#search-input", "cap-0500.txt");
  await capPage.waitForFunction(
    (path) =>
      document
        .querySelector(`[data-path="${path}"]`)
        ?.classList.contains("is-search-current") === true,
    extraPath,
    { timeout: 15000 },
  );
  const extrasView = await capPage.evaluate((path) => {
    const row = document.querySelector(`[data-path="${path}"]`);
    const listing = window.foldgraph.state.listings.get(
      window.foldgraph.state.root.path,
    );
    return {
      status: document.getElementById("search-status")?.textContent ?? "",
      match: row?.classList.contains("is-match") === true,
      current: row?.classList.contains("is-search-current") === true,
      extra: window.foldgraph.store.state.searchExtras.has(path),
      listingCount: listing?.paths?.length ?? 0,
      listingTruncated: listing?.truncated === true,
      listed: listing?.paths?.includes(path) === true,
    };
  }, extraPath);
  check(
    `${prefix}: a match past the 500-entry listing page merges in as a search extra`,
    extrasView.status === "1" &&
      extrasView.match &&
      extrasView.current &&
      extrasView.extra &&
      extrasView.listingCount === 500 &&
      extrasView.listingTruncated === true &&
      extrasView.listed === false,
    extrasView,
  );
  await capPage.close();

  // Deep tree: Load 10 more adds exactly one batch, then the level cap stops it.
  const batchPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await batchPage.addInitScript(installStub, {
    fixture: DEEP_FIXTURE,
    ROOT: DEEP_ROOT,
  });
  await batchPage.goto(`http://127.0.0.1:${port}/index.html?batch=1`);
  await batchPage.waitForFunction(
    () => document.getElementById("load-depth-label")?.textContent === "Loaded 1 level",
    undefined,
    { timeout: 15000 },
  );
  const batchStart = await batchPage.evaluate(() => ({
    label: document.getElementById("load-depth-label")?.textContent,
    more: document.getElementById("btn-load-more")?.textContent,
    moreDisabled: document.getElementById("btn-load-more")?.disabled,
  }));
  await batchPage.click("#btn-load-more");
  await batchPage.waitForFunction(
    () => document.getElementById("load-depth-label")?.textContent === "Loaded 11 levels",
    undefined,
    { timeout: 15000 },
  );
  const batchSecond = await batchPage.evaluate(() => ({
    label: document.getElementById("load-depth-label")?.textContent,
    moreDisabled: document.getElementById("btn-load-more")?.disabled,
  }));
  await batchPage.click("#btn-load-more");
  await batchPage.waitForFunction(
    () => document.getElementById("load-depth-label")?.textContent === "Loaded 20 levels",
    undefined,
    { timeout: 15000 },
  );
  const batchCapped = await batchPage.evaluate(() => ({
    label: document.getElementById("load-depth-label")?.textContent,
    warning: document.getElementById("load-warning")?.textContent,
    warningHidden: document.getElementById("load-warning")?.hidden,
    moreDisabled: document.getElementById("btn-load-more")?.disabled,
    allDisabled: document.getElementById("btn-load-all")?.disabled,
  }));
  check(
    `${prefix}: Load more adds exactly one batch and updates the count`,
    batchStart.label === "Loaded 1 level" &&
      batchStart.more === "Load 10 more" &&
      batchStart.moreDisabled === false &&
      batchSecond.label === "Loaded 11 levels" &&
      batchSecond.moreDisabled === false,
    { batchStart, batchSecond },
  );
  check(
    `${prefix}: Load more stops at the 20-level cap and disables both actions`,
    batchCapped.label === "Loaded 20 levels" &&
      batchCapped.warningHidden === false &&
      batchCapped.warning.includes("20-level safety cap") &&
      batchCapped.moreDisabled === true &&
      batchCapped.allDisabled === true,
    batchCapped,
  );
  await batchPage.close();

  // Load all runs straight to the safety cap and says so.
  const allPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await allPage.addInitScript(installStub, {
    fixture: DEEP_FIXTURE,
    ROOT: DEEP_ROOT,
  });
  await allPage.goto(`http://127.0.0.1:${port}/index.html?all=1`);
  await allPage.waitForFunction(
    () => document.getElementById("load-depth-label")?.textContent === "Loaded 1 level",
    undefined,
    { timeout: 15000 },
  );
  await allPage.click("#btn-load-all");
  await allPage.waitForFunction(
    () => document.getElementById("load-depth-label")?.textContent === "Loaded 20 levels",
    undefined,
    { timeout: 30000 },
  );
  const allView = await allPage.evaluate(() => ({
    label: document.getElementById("load-depth-label")?.textContent,
    warning: document.getElementById("load-warning")?.textContent,
    warningHidden: document.getElementById("load-warning")?.hidden,
    moreDisabled: document.getElementById("btn-load-more")?.disabled,
    allDisabled: document.getElementById("btn-load-all")?.disabled,
  }));
  check(
    `${prefix}: Load all reaches the cap and shows the warning`,
    allView.label === "Loaded 20 levels" &&
      allView.warningHidden === false &&
      allView.warning === "Showing the 20-level safety cap." &&
      allView.moreDisabled === true &&
      allView.allDisabled === true,
    allView,
  );
  await allPage.close();

  // RKS-144: newly revealed child cards pack into the first free vertical
  // interval beside their parent row; settled cards stay put, edges follow,
  // and a later collapse compacts cards upward into the freed interval.
  const docsPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  await docsPage.addInitScript(installStub, {
    fixture: DOCS_FIXTURE,
    ROOT: DOCS_ROOT,
  });
  await docsPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await docsPage.waitForSelector(`.dir-group[data-path="${DOCS}"] .group-more`, {
    timeout: 15000,
  });
  await docsPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, DOCS);
  await docsPage.waitForSelector(`.file-row[data-path="${DOCS}/RK-photos"]`, {
    timeout: 5000,
  });
  await docsPage.waitForTimeout(400);

  async function expandDocsFolder(path, rowPath) {
    await docsPage.evaluate((target) => {
      document
        .querySelector(`.file-row[data-path="${target}"] .file-row__chevron`)
        ?.click();
    }, path);
    await docsPage.waitForSelector(`.dir-group[data-path="${path}"]`, {
      timeout: 5000,
    });
    await docsPage.waitForSelector(`.file-row[data-path="${rowPath}"]`, {
      timeout: 5000,
    });
    await docsPage.waitForTimeout(380);
  }
  for (const name of DOCS_SIBLINGS) {
    const dir = `${DOCS}/${name}`;
    await expandDocsFolder(dir, `${dir}/Library`);
    await expandDocsFolder(`${dir}/Library`, `${dir}/Library/asset-05.png`);
  }
  await expandDocsFolder(
    `${DOCS}/TeamsFinalShots`,
    `${DOCS}/TeamsFinalShots/final.png`,
  );

  const DOCS_RK = `${DOCS}/RK-photos`;
  const DOCS_ADOBE = `${DOCS}/Adobe`;
  const DOCS_CHATGPT = `${DOCS}/ChatGPT`;
  const DOCS_CODEX = `${DOCS}/Codex`;
  const DOCS_OBSIDIAN = `${DOCS}/Obsidian Vault`;
  const DOCS_TEAMS = `${DOCS}/TeamsFinalShots`;
  const snapDocs = () =>
    docsPage.evaluate(() => {
      const world = document.querySelector(".world");
      const scaleMatch = /scale\(([-0-9.]+)\)/.exec(world.style.transform);
      const scale = scaleMatch ? Number(scaleMatch[1]) : 1;
      const cards = {};
      for (const element of document.querySelectorAll(".dir-group")) {
        const rect = element.getBoundingClientRect();
        cards[element.dataset.path] = {
          x: parseFloat(element.style.left),
          y: parseFloat(element.style.top),
          width: parseFloat(element.style.width) || rect.width / scale,
          height: rect.height / scale,
          screenLeft: rect.left,
          screenRight: rect.right,
          screenTop: rect.top,
          screenBottom: rect.bottom,
        };
      }
      const rows = {};
      for (const element of document.querySelectorAll(".file-row")) {
        const rect = element.getBoundingClientRect();
        rows[element.dataset.path] = {
          top: rect.top,
          bottom: rect.bottom,
          left: rect.left,
          right: rect.right,
        };
      }
      const edges = {};
      for (const element of document.querySelectorAll("#edge-layer .edge")) {
        const match = /([-0-9.]+)\s+([-0-9.]+)\s*$/.exec(
          element.getAttribute("d") ?? "",
        );
        if (!match) continue;
        edges[element.dataset.childPath] = {
          x: Number(match[1]),
          y: Number(match[2]),
        };
      }
      const viewportRect = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      const view = window.foldgraph.graph;
      const layout = view.getLayout();
      const bounds = view.getBounds();
      return {
        transform: world.style.transform,
        cards,
        rows,
        edges,
        bounds,
        layoutGroups: layout.groups.map((group) => ({
          path: group.path,
          x: group.x,
          y: group.y,
          width: group.width,
          height: group.height,
          depth: group.depth,
        })),
        viewport: { width: window.innerWidth, height: window.innerHeight },
        safeViewport: viewportRect
          ? {
              left: viewportRect.left,
              top: viewportRect.top,
              right: viewportRect.right,
              bottom: viewportRect.bottom,
            }
          : null,
      };
    });

  // RKS-150 clearance invariant: any pair of cards must be at least 16 px
  // apart on at least one axis (negative gaps overlap).
  const findCardOverlap = (cards) => {
    const entries = Object.entries(cards).map(([path, card]) => ({
      path,
      ...card,
      width: card.width ?? 204,
    }));
    for (let left = 0; left < entries.length; left += 1) {
      for (let right = left + 1; right < entries.length; right += 1) {
        const a = entries[left];
        const b = entries[right];
        const xGap = Math.max(
          a.x - (b.x + b.width),
          b.x - (a.x + a.width),
        );
        const yGap = Math.max(
          a.y - (b.y + b.height),
          b.y - (a.y + a.height),
        );
        if (xGap < 16 - 0.5 && yGap < 16 - 0.5) {
          return {
            previous: a.path,
            current: b.path,
            xGap,
            yGap,
            overlap: xGap < -0.001 && yGap < -0.001,
          };
        }
      }
    }
    return null;
  };
  const edgesAttached = (snapshot) =>
    Object.entries(snapshot.cards)
      .filter(([cardPath]) => cardPath !== DOCS)
      .every(([cardPath, card]) => {
        const edge = snapshot.edges[cardPath];
        const parentPath =
          cardPath === DOCS
            ? null
            : cardPath.slice(0, cardPath.lastIndexOf("/"));
        const parent = snapshot.cards[parentPath];
        const onLeft = parent ? card.x < parent.x : false;
        return (
          Boolean(edge) &&
          Math.abs(edge.x - (onLeft ? card.x + card.width : card.x)) <= 0.5 &&
          Math.abs(edge.y - (card.y + 14)) <= 0.5
        );
      });

  const beforeRk = await snapDocs();
  if (SCREENSHOT_DIR) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    await docsPage.screenshot({
      path: path.join(
        SCREENSHOT_DIR,
        `rks-150-before-rk-photos-dpr${deviceScaleFactor}.png`,
      ),
    });
  }
  const docRootCard = beforeRk.cards[DOCS];
  const docViewport = beforeRk.safeViewport;
  const viewCentre = docViewport
    ? {
        x: docViewport.left + (docViewport.right - docViewport.left) / 2,
        y: docViewport.top + (docViewport.bottom - docViewport.top) / 2,
      }
    : null;
  const cardCentre = (card) =>
    card
      ? {
          x: card.screenLeft + card.width / 2,
          y: card.screenTop + card.height / 2,
        }
      : null;
  const rootCentre = cardCentre(docRootCard);
  const rootCentred =
    Boolean(rootCentre && viewCentre) &&
    Math.abs(rootCentre.x - viewCentre.x) <= 8 &&
    Math.abs(rootCentre.y - viewCentre.y) <= 8;
  const directDocsChildren = [
    ...DOCS_SIBLINGS.map((name) => `${DOCS}/${name}`),
    DOCS_TEAMS,
  ]
    .map((path) => beforeRk.cards[path])
    .filter(Boolean);
  const docsRootGroup = beforeRk.layoutGroups.find((group) => group.path === DOCS);
  const leftDocsChildren = directDocsChildren.filter(
    (card) => card.x < docsRootGroup.x,
  );
  const rightDocsChildren = directDocsChildren.filter(
    (card) => card.x > docsRootGroup.x,
  );
  const flankCentreOk = (flank) => {
    if (flank.length === 0) return false;
    const top = Math.min(...flank.map((card) => card.y));
    const bottom = Math.max(...flank.map((card) => card.y + card.height));
    return (
      Math.abs(
        (top + bottom) / 2 - (docsRootGroup.y + docsRootGroup.height / 2),
      ) <= 8
    );
  };
  const maxChildDistance = Math.max(
    ...directDocsChildren.map((card) =>
      Math.abs(
        card.y +
          card.height / 2 -
          (docsRootGroup.y + docsRootGroup.height / 2),
      ),
    ),
  );
  const docsAspect = beforeRk.bounds.width / beforeRk.bounds.height;
  const docsViewportAspect =
    (docViewport.right - docViewport.left) /
    (docViewport.bottom - docViewport.top);
  const docsAspectOk =
    docsAspect >= 0.7 * docsViewportAspect &&
    docsAspect <= 1.8 * docsViewportAspect;
  const docsFitScale = Math.min(
    1.5,
    Math.max(
      0.5,
      Math.min(
        (docViewport.right - docViewport.left - 64) / beforeRk.bounds.width,
        (docViewport.bottom - docViewport.top - 64) / beforeRk.bounds.height,
      ),
    ),
  );
  check(
    `${prefix}: RKS-157 Documents is centred, children flank both sides, and the map stays landscape`,
    rootCentred &&
      leftDocsChildren.length > 0 &&
      rightDocsChildren.length > 0 &&
      maxChildDistance <= 500 &&
      docsAspectOk &&
      docsFitScale >= 0.6 &&
      findCardOverlap(beforeRk.cards) === null &&
      edgesAttached(beforeRk),
    {
      rootCentre,
      viewCentre,
      rootCentred,
      leftCount: leftDocsChildren.length,
      rightCount: rightDocsChildren.length,
      maxChildDistance,
      bounds: beforeRk.bounds,
      docsAspect,
      docsViewportAspect,
      docsAspectOk,
      docsFitScale,
      overlap: findCardOverlap(beforeRk.cards),
      edgesAttached: edgesAttached(beforeRk),
    },
  );

  await docsPage.evaluate((target) => {
    document.querySelector(`.file-row[data-path="${target}"]`)?.click();
  }, DOCS_RK);
  await docsPage.waitForSelector(`.dir-group[data-path="${DOCS_RK}"]`, {
    timeout: 5000,
  });
  await docsPage.waitForSelector(`.file-row[data-path="${DOCS_RK}/beach.png"]`, {
    timeout: 5000,
  });
  await docsPage.waitForTimeout(520);
  const afterRk = await snapDocs();
  if (SCREENSHOT_DIR) {
    await docsPage.screenshot({
      path: path.join(
        SCREENSHOT_DIR,
        `rks-150-after-rk-photos-dpr${deviceScaleFactor}.png`,
      ),
    });
  }
  const rkCard = afterRk.cards[DOCS_RK];
  const rkViewport = afterRk.safeViewport;
  const rkViewCentre = rkViewport
    ? {
        x: rkViewport.left + (rkViewport.right - rkViewport.left) / 2,
        y: rkViewport.top + (rkViewport.bottom - rkViewport.top) / 2,
      }
    : null;
  const rkCentre = cardCentre(rkCard);
  const rkCentred =
    Boolean(rkCentre && rkViewCentre) &&
    Math.abs(rkCentre.x - rkViewCentre.x) <= 8 &&
    Math.abs(rkCentre.y - rkViewCentre.y) <= 8;
  const rkSafe =
    Boolean(rkCard && rkViewport) &&
    rkCard.screenLeft >= rkViewport.left + 24 - 0.5 &&
    rkCard.screenTop >= rkViewport.top + 24 - 0.5 &&
    rkCard.screenRight <= rkViewport.right - 24 + 0.5 &&
    rkCard.screenBottom <= rkViewport.bottom - 24 + 0.5;
  const existingPathsPresent = Object.keys(beforeRk.cards).every(
    (cardPath) => Boolean(afterRk.cards[cardPath]),
  );
  check(
    `${prefix}: RKS-157 selecting RK-photos opens its card and centres it as the focus`,
    Boolean(rkCard) &&
      afterRk.rows[DOCS_RK] &&
      afterRk.rows[`${DOCS_RK}/beach.png`] &&
      rkCentred &&
      rkSafe &&
      afterRk.transform !== beforeRk.transform &&
      existingPathsPresent &&
      findCardOverlap(afterRk.cards) === null &&
      edgesAttached(afterRk),
    {
      transformBefore: beforeRk.transform,
      transformAfter: afterRk.transform,
      rkCard,
      rkCentre,
      rkViewCentre,
      rkCentred,
      rkSafe,
      existingPathsPresent,
      overlap: findCardOverlap(afterRk.cards),
      edgesAttached: edgesAttached(afterRk),
    },
  );

  const beforeCollapse = await snapDocs();
  const collapseCalls = await docsPage.evaluate(async (target) => {
    const calls = [];
    const original = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      calls.push(Number(args[1]?.duration) || 0);
      return original.apply(this, args);
    };
    document
      .querySelector(`.file-row[data-path="${target}"] .file-row__chevron`)
      ?.click();
    await new Promise((resolve) => setTimeout(resolve, 460));
    Element.prototype.animate = original;
    return calls;
  }, DOCS_CODEX);
  const afterCollapse = await snapDocs();
  const rkBeforeCollapse = beforeCollapse.cards[DOCS_RK];
  const rkAfterCollapse = afterCollapse.cards[DOCS_RK];
  const rkAnchored =
    Boolean(rkBeforeCollapse && rkAfterCollapse) &&
    Math.abs(rkBeforeCollapse.screenLeft - rkAfterCollapse.screenLeft) <= 1.5 &&
    Math.abs(rkBeforeCollapse.screenTop - rkAfterCollapse.screenTop) <= 1.5;
  const collapseViewport = afterCollapse.safeViewport;
  const collapseViewCentre = collapseViewport
    ? {
        x:
          collapseViewport.left +
          (collapseViewport.right - collapseViewport.left) / 2,
        y:
          collapseViewport.top +
          (collapseViewport.bottom - collapseViewport.top) / 2,
      }
    : null;
  const rkCentreAfterCollapse = cardCentre(rkAfterCollapse);
  const rkStillCentred =
    Boolean(rkCentreAfterCollapse && collapseViewCentre) &&
    Math.abs(rkCentreAfterCollapse.x - collapseViewCentre.x) <= 8 &&
    Math.abs(rkCentreAfterCollapse.y - collapseViewCentre.y) <= 8;
  check(
    `${prefix}: RKS-157 collapsing a sibling keeps the focused card anchored and compacts smoothly`,
    !afterCollapse.cards[DOCS_CODEX] &&
      !afterCollapse.cards[`${DOCS_CODEX}/Library`] &&
      Boolean(rkAfterCollapse) &&
      rkAnchored &&
      rkStillCentred &&
      afterCollapse.transform === beforeCollapse.transform &&
      collapseCalls.some((duration) => duration === 180) &&
      findCardOverlap(afterCollapse.cards) === null &&
      edgesAttached(afterCollapse),
    {
      transformBefore: beforeCollapse.transform,
      transformAfter: afterCollapse.transform,
      rkBefore: rkBeforeCollapse,
      rkAfter: rkAfterCollapse,
      rkAnchored,
      rkStillCentred,
      boundsBefore: beforeCollapse.bounds,
      boundsAfter: afterCollapse.bounds,
      overlap: findCardOverlap(afterCollapse.cards),
      edgesAttached: edgesAttached(afterCollapse),
      collapseCalls,
    },
  );

  // RKS-150: manual panning (wheel and pointer drag) can never push the graph
  // off-screen, and Fit pads 32 px, centres, and clamps zoom to 0.5×–1.5×.
  const panClamp = await docsPage.evaluate(() => {
    const view = window.foldgraph.graph;
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    const bounds = view.getBounds();
    const requiredFor = (extent, scale, viewportExtent) => {
      const content = extent * scale;
      return Math.min(
        content,
        Math.max(160, content * 0.2),
        viewportExtent,
      );
    };
    const overlaps = (camera) => {
      const contentX = camera.pan.x + (bounds.x ?? 0) * camera.scale;
      const contentY = camera.pan.y + (bounds.y ?? 0) * camera.scale;
      const width = bounds.width * camera.scale;
      const height = bounds.height * camera.scale;
      return {
        x:
          Math.min(contentX + width, rect.width) -
          Math.max(contentX, 0),
        y:
          Math.min(contentY + height, rect.height) -
          Math.max(contentY, 0),
        requiredX: requiredFor(bounds.width, camera.scale, rect.width),
        requiredY: requiredFor(bounds.height, camera.scale, rect.height),
        camera,
      };
    };
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: 999999,
        deltaY: 999999,
        bubbles: true,
        cancelable: true,
      }),
    );
    const wheelPositive = overlaps(view.getCamera());
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        deltaX: -999999,
        deltaY: -999999,
        bubbles: true,
        cancelable: true,
      }),
    );
    const wheelNegative = overlaps(view.getCamera());
    viewport.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        pointerId: 7,
        clientX: rect.left + 40,
        clientY: rect.top + 40,
        bubbles: true,
      }),
    );
    viewport.dispatchEvent(
      new PointerEvent("pointermove", {
        pointerId: 7,
        clientX: rect.left + 999999,
        clientY: rect.top + 999999,
        bubbles: true,
      }),
    );
    viewport.dispatchEvent(
      new PointerEvent("pointerup", {
        pointerId: 7,
        clientX: rect.left + 999999,
        clientY: rect.top + 999999,
        bubbles: true,
      }),
    );
    const pointerClamped = overlaps(view.getCamera());
    const ok = (sample) =>
      sample.x >= sample.requiredX - 0.5 &&
      sample.y >= sample.requiredY - 0.5;
    return {
      wheelPositive,
      wheelNegative,
      pointerClamped,
      ok: ok(wheelPositive) && ok(wheelNegative) && ok(pointerClamped),
    };
  });
  check(
    `${prefix}: RKS-150 manual pan clamps keep the graph visible`,
    panClamp.ok,
    panClamp,
  );

  const fitAfterPan = await docsPage.evaluate(async () => {
    const view = window.foldgraph.graph;
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    const bounds = view.getBounds();
    view.fit();
    await new Promise((resolve) => setTimeout(resolve, 380));
    const camera = view.getCamera();
    const availableWidth = Math.max(1, rect.width - 64);
    const availableHeight = Math.max(1, rect.height - 64);
    const rawScale = Math.min(
      availableWidth / Math.max(bounds.width, 1),
      availableHeight / Math.max(bounds.height, 1),
    );
    const expectedScale = Math.min(1.5, Math.max(0.5, rawScale));
    const centreX =
      camera.pan.x + ((bounds.x ?? 0) + bounds.width / 2) * camera.scale;
    const centreY =
      camera.pan.y + ((bounds.y ?? 0) + bounds.height / 2) * camera.scale;
    return {
      camera,
      bounds,
      viewport: { width: rect.width, height: rect.height },
      expectedScale,
      centre: { x: centreX, y: centreY },
      scaleOk:
        camera.scale >= 0.5 - 0.001 &&
        camera.scale <= 1.5 + 0.001 &&
        Math.abs(camera.scale - expectedScale) <= 0.005,
      centred:
        Math.abs(centreX - rect.width / 2) <= 1 &&
        Math.abs(centreY - rect.height / 2) <= 1,
    };
  });
  check(
    `${prefix}: RKS-150 Fit pads 32 px, centres content, and clamps zoom to 0.5×–1.5×`,
    fitAfterPan.scaleOk && fitAfterPan.centred,
    fitAfterPan,
  );
  await docsPage.close();

  // RKS-144: heavy-folder Load all reveals the grown card through the same
  // row-aligned placement and minimal-pan path, keeping the owner card still.
  const heavyAlignPage = await browser.newPage({
    viewport: { width: 1600, height: 1400 },
    deviceScaleFactor,
  });
  await heavyAlignPage.addInitScript(installStub, {
    fixture: FIXTURE,
    ROOT,
  });
  await heavyAlignPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await heavyAlignPage.waitForSelector(`.dir-group[data-path="${R}"] .group-more`, {
    timeout: 15000,
  });
  await heavyAlignPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, R);
  await heavyAlignPage.waitForSelector(`.file-row[data-path="${HEAVY_PATH}"]`, {
    timeout: 5000,
  });
  await heavyAlignPage.waitForTimeout(400);
  const snapHeavy = () =>
    heavyAlignPage.evaluate(({ root, heavy }) => {
      const world = document.querySelector(".world");
      const scaleMatch = /scale\(([-0-9.]+)\)/.exec(world.style.transform);
      const scale = scaleMatch ? Number(scaleMatch[1]) : 1;
      const cardOf = (path) => {
        const element = document.querySelector(`.dir-group[data-path="${path}"]`);
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
          x: parseFloat(element.style.left),
          y: parseFloat(element.style.top),
          height: rect.height / scale,
          screenLeft: rect.left,
          screenRight: rect.right,
          screenTop: rect.top,
          screenBottom: rect.bottom,
          screenCentre: {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          },
        };
      };
      const row = document.querySelector(`.file-row[data-path="${heavy}"]`);
      const rowRect = row?.getBoundingClientRect();
      const viewportRect = document
        .getElementById("viewport")
        ?.getBoundingClientRect();
      return {
        transform: world.style.transform,
        root: cardOf(root),
        heavy: cardOf(heavy),
        heavyRowTop: rowRect?.top ?? null,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        viewportRect: viewportRect
          ? {
              left: viewportRect.left,
              top: viewportRect.top,
              right: viewportRect.right,
              bottom: viewportRect.bottom,
              centre: {
                x: viewportRect.left + viewportRect.width / 2,
                y: viewportRect.top + viewportRect.height / 2,
              },
            }
          : null,
        rows: document.querySelectorAll(
          `.dir-group[data-path="${heavy}"] .dir-group__body > .file-row`,
        ).length,
      };
    }, { root: R, heavy: HEAVY_PATH });

  const heavyBefore = await snapHeavy();
  await heavyAlignPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, HEAVY_PATH);
  await heavyAlignPage.waitForSelector(`.dir-group[data-path="${HEAVY_PATH}"]`, {
    timeout: 5000,
  });
  await heavyAlignPage.waitForTimeout(420);
  const heavyWarning = await snapHeavy();
  await heavyAlignPage.evaluate((path) => {
    document
      .querySelector(
        `.dir-group[data-path="${path}"] .group-note__action`,
      )
      ?.click();
  }, HEAVY_PATH);
  await heavyAlignPage.waitForFunction(
    (path) =>
      document.querySelectorAll(
        `.dir-group[data-path="${path}"] .dir-group__body > .file-row`,
      ).length === 12,
    HEAVY_PATH,
    { timeout: 8000 },
  );
  await heavyAlignPage.waitForTimeout(460);
  const heavyLoadedAlign = await snapHeavy();
  const heavyCentred = (snapshot) =>
    Boolean(snapshot.heavy && snapshot.viewportRect) &&
    Math.abs(
      snapshot.heavy.screenCentre.x - snapshot.viewportRect.centre.x,
    ) <= 8 &&
    Math.abs(
      snapshot.heavy.screenCentre.y - snapshot.viewportRect.centre.y,
    ) <= 8;
  const heavyAnchored =
    Boolean(heavyWarning.heavy && heavyLoadedAlign.heavy) &&
    Math.abs(
      heavyWarning.heavy.screenCentre.x -
        heavyLoadedAlign.heavy.screenCentre.x,
    ) <= 1.5 &&
    Math.abs(
      heavyWarning.heavy.screenCentre.y -
        heavyLoadedAlign.heavy.screenCentre.y,
    ) <= 1.5;
  const heavyLoadedInView =
    Boolean(heavyLoadedAlign.heavy && heavyLoadedAlign.viewportRect) &&
    heavyLoadedAlign.heavy.screenLeft >=
      heavyLoadedAlign.viewportRect.left + 24 - 0.5 &&
    heavyLoadedAlign.heavy.screenTop >=
      heavyLoadedAlign.viewportRect.top + 24 - 0.5 &&
    heavyLoadedAlign.heavy.screenRight <=
      heavyLoadedAlign.viewportRect.right - 24 + 0.5 &&
    heavyLoadedAlign.heavy.screenBottom <=
      heavyLoadedAlign.viewportRect.bottom - 24 + 0.5;
  check(
    `${prefix}: RKS-157 focusing and Load all on a heavy card keeps its centre anchored and its rows in view`,
    Boolean(heavyWarning.heavy && heavyLoadedAlign.heavy) &&
      heavyBefore.heavy === null &&
      heavyWarning.rows === 0 &&
      heavyLoadedAlign.rows === 12 &&
      heavyCentred(heavyWarning) &&
      heavyCentred(heavyLoadedAlign) &&
      heavyAnchored &&
      heavyLoadedAlign.transform === heavyWarning.transform &&
      heavyLoadedInView,
    {
      before: heavyBefore,
      warning: heavyWarning,
      loaded: heavyLoadedAlign,
      heavyWarningCentred: heavyCentred(heavyWarning),
      heavyLoadedCentred: heavyCentred(heavyLoadedAlign),
      heavyAnchored,
      heavyLoadedInView,
    },
  );
  await heavyAlignPage.close();

  // RKS-157: real-pointer selection disclosure, header-click coverage, and
  // focus-centred camera behaviour.
  const focusPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  focusPage.on("console", (message) => {
    if (message.type() === "error") {
      consoleErrors.push(`focus: ${message.text()}`);
    }
  });
  focusPage.on("pageerror", (error) =>
    consoleErrors.push(`focus pageerror: ${error.message}`),
  );
  await focusPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await focusPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await focusPage.waitForSelector(`.dir-group[data-path="${R}"]`, {
    timeout: 15000,
  });
  await focusPage.waitForTimeout(520);

  const realClick = async (page, selector) => {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`RKS-157: no bounding box for ${selector}`);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const focusSnapshot = () =>
    focusPage.evaluate(
      ({ root, many, sub }) => {
        const viewport = document
          .getElementById("viewport")
          ?.getBoundingClientRect();
        const cardOf = (path) => {
          const element = document.querySelector(
            `.dir-group[data-path="${path}"]`,
          );
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return {
            centre: {
              x: rect.left + rect.width / 2,
              y: rect.top + rect.height / 2,
            },
            rows: element.querySelectorAll(".dir-group__body > .file-row")
              .length,
            more:
              element.querySelector(".group-more")?.textContent ?? null,
          };
        };
        return {
          selected: window.foldgraph.state.selected,
          viewCentre: viewport
            ? {
                x: viewport.left + viewport.width / 2,
                y: viewport.top + viewport.height / 2,
              }
            : null,
          root: cardOf(root),
          many: cardOf(many),
          subCard: Boolean(
            document.querySelector(`.dir-group[data-path="${sub}"]`),
          ),
          transform: document.querySelector(".world").style.transform,
        };
      },
      { root: R, many: MANY_PATH, sub: `${MANY_PATH}/sub` },
    );
  const isCentred = (snapshot, card) =>
    Boolean(snapshot && card && snapshot.viewCentre) &&
    Math.abs(card.centre.x - snapshot.viewCentre.x) <= 8 &&
    Math.abs(card.centre.y - snapshot.viewCentre.y) <= 8;

  const openedFocus = await focusSnapshot();
  check(
    `${prefix}: RKS-157 opening a root centres the root card in the viewport`,
    isCentred(openedFocus, openedFocus.root),
    openedFocus,
  );

  // Selecting a card animates the camera to centre it over ~350 ms.
  await focusPage.evaluate(() => {
    const world = document.querySelector(".world");
    const view = window.foldgraph.graph;
    const record = {
      changes: [],
      start: performance.now(),
      last: world.style.transform,
      before: world.style.transform,
      fitCalls: 0,
      originalFit: view.fit,
      timer: 0,
    };
    view.fit = function (...args) {
      record.fitCalls += 1;
      return record.originalFit.apply(this, args);
    };
    record.timer = setInterval(() => {
      const value = world.style.transform;
      if (value !== record.last) {
        record.changes.push({ t: performance.now() - record.start, value });
        record.last = value;
      }
    }, 8);
    window.__RKS157_ANIM__ = record;
  });
  await realClick(focusPage, `.file-row[data-path="${R}/Archive"]`);
  await focusPage.waitForTimeout(620);
  const focusAnimation = await focusPage.evaluate((archive) => {
    const record = window.__RKS157_ANIM__;
    clearInterval(record.timer);
    window.foldgraph.graph.fit = record.originalFit;
    const world = document.querySelector(".world");
    const viewport = document
      .getElementById("viewport")
      ?.getBoundingClientRect();
    const card = document
      .querySelector(`.dir-group[data-path="${archive}"]`)
      ?.getBoundingClientRect();
    return {
      before: record.before,
      final: world.style.transform,
      changes: record.changes,
      fitCalls: record.fitCalls,
      selected: window.foldgraph.state.selected,
      centred:
        card && viewport
          ? Math.abs(
              card.left + card.width / 2 - (viewport.left + viewport.width / 2),
            ) <= 8 &&
            Math.abs(
              card.top + card.height / 2 - (viewport.top + viewport.height / 2),
            ) <= 8
          : false,
    };
  }, `${R}/Archive`);
  const animationDuration =
    focusAnimation.changes.length > 1
      ? focusAnimation.changes.at(-1).t - focusAnimation.changes[0].t
      : 0;
  check(
    `${prefix}: RKS-157 selecting a card centres it with a ~350 ms ease-in-out camera move`,
    focusAnimation.selected === `${R}/Archive` &&
      focusAnimation.centred &&
      focusAnimation.fitCalls === 0 &&
      focusAnimation.final !== focusAnimation.before &&
      focusAnimation.changes.length >= 4 &&
      animationDuration >= 200 &&
      animationDuration <= 500 &&
      focusAnimation.changes.at(-1).value === focusAnimation.final,
    { ...focusAnimation, animationDuration },
  );
  // Real mouse click on a folder row expands it, selects it, and shows all rows.
  await realClick(focusPage, `.file-row[data-path="${MANY_PATH}"]`);
  await focusPage.waitForSelector(`.dir-group[data-path="${MANY_PATH}"]`, {
    timeout: 5000,
  });
  await focusPage.waitForFunction(
    (path) =>
      document.querySelectorAll(
        `.dir-group[data-path="${path}"] .dir-group__body > .file-row`,
      ).length === 54,
    MANY_PATH,
    { timeout: 5000 },
  );
  await focusPage.waitForTimeout(520);
  const manySelected = await focusSnapshot();
  check(
    `${prefix}: RKS-157 real click on a folder row selects it, shows all 54 rows, and centres its card`,
    manySelected.selected === MANY_PATH &&
      manySelected.many?.rows === 54 &&
      manySelected.many?.more === null &&
      isCentred(manySelected, manySelected.many),
    manySelected,
  );

  // Keep an open descendant card alive for the header-click regression.
  await realClick(
    focusPage,
    `.file-row[data-path="${MANY_PATH}/sub"] .file-row__chevron`,
  );
  await focusPage.waitForSelector(`.dir-group[data-path="${MANY_PATH}/sub"]`, {
    timeout: 5000,
  });
  await focusPage.waitForTimeout(220);

  // Clicking an outside row restores the Many card preview while keeping the
  // open sub card (and its anchor row) visible.
  await realClick(focusPage, `.file-row[data-path="${R}/one.txt"]`);
  await focusPage.waitForTimeout(480);
  const previewAfterOutside = await focusSnapshot();
  check(
    `${prefix}: RKS-157 selecting elsewhere restores the preview and keeps the open descendant card`,
    previewAfterOutside.selected === `${R}/one.txt` &&
      previewAfterOutside.many?.rows === 5 &&
      previewAfterOutside.many?.more === "+49 more" &&
      previewAfterOutside.subCard === true,
    previewAfterOutside,
  );

  // Header click is the owner's reported failure: pointerdown preselects the
  // card, then the click must still rebuild the card with every child row.
  await focusPage.evaluate((path) => {
    window.foldgraph.graph.revealPathsMinimally(
      [{ path, preferGroup: true }],
      { animate: false },
    );
  }, MANY_PATH);
  await focusPage.waitForTimeout(80);
  await realClick(
    focusPage,
    `.dir-group[data-path="${MANY_PATH}"] .dir-group__header`,
  );
  await focusPage.waitForFunction(
    (path) =>
      document.querySelectorAll(
        `.dir-group[data-path="${path}"] .dir-group__body > .file-row`,
      ).length === 54,
    MANY_PATH,
    { timeout: 5000 },
  );
  await focusPage.waitForTimeout(520);
  const headerClicked = await focusSnapshot();
  check(
    `${prefix}: RKS-157 real header click selects the card, shows all rows, keeps descendants, and centres it`,
    headerClicked.selected === MANY_PATH &&
      headerClicked.many?.rows === 54 &&
      headerClicked.many?.more === null &&
      headerClicked.subCard === true &&
      isCentred(headerClicked, headerClicked.many),
    headerClicked,
  );

  // Clicking a file row inside the full card keeps every row of its owner.
  await realClick(focusPage, `.file-row[data-path="${MANY_PATH}/item-10.dat"]`);
  await focusPage.waitForTimeout(520);
  const rowClicked = await focusSnapshot();
  check(
    `${prefix}: RKS-157 real row click selects the row and keeps its owner card full`,
    rowClicked.selected === `${MANY_PATH}/item-10.dat` &&
      rowClicked.many?.rows === 54 &&
      rowClicked.many?.more === null &&
      isCentred(rowClicked, rowClicked.many),
    rowClicked,
  );

  // Back to preview, then click the `+N more` pill with a real pointer.
  await realClick(focusPage, `.file-row[data-path="${R}/one.txt"]`);
  await focusPage.waitForTimeout(480);
  await focusPage.evaluate((path) => {
    window.foldgraph.graph.revealPathsMinimally(
      [{ path, preferGroup: true }],
      { animate: false },
    );
  }, MANY_PATH);
  await focusPage.waitForTimeout(80);
  await realClick(
    focusPage,
    `.dir-group[data-path="${MANY_PATH}"] .group-more`,
  );
  await focusPage.waitForFunction(
    (path) =>
      document.querySelectorAll(
        `.dir-group[data-path="${path}"] .dir-group__body > .file-row`,
      ).length === 54,
    MANY_PATH,
    { timeout: 5000 },
  );
  await focusPage.waitForTimeout(520);
  const pillClicked = await focusSnapshot();
  check(
    `${prefix}: RKS-157 real +N more click shows all rows, keeps descendants, and centres the card`,
    pillClicked.selected === MANY_PATH &&
      pillClicked.many?.rows === 54 &&
      pillClicked.many?.more === null &&
      pillClicked.subCard === true &&
      isCentred(pillClicked, pillClicked.many),
    pillClicked,
  );

  await focusPage.close();

  // RKS-152 navigation layer: command palette, minimap, zoom/fit HUD, and
  // the shared-registry shortcut sheet.
  function watchPageErrors(label, targetPage) {
    targetPage.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push(`${label}: ${message.text()}`);
    });
    targetPage.on("pageerror", (error) =>
      consoleErrors.push(`${label} pageerror: ${error.message}`),
    );
  }

  const navPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  watchPageErrors("nav", navPage);
  await navPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await navPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await navPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await navPage.waitForTimeout(350);

  const navInitial = await navPage.evaluate(() => {
    const canvas = document.getElementById("minimap-canvas");
    const minimap = document.getElementById("minimap");
    return {
      selected: window.foldgraph.state.selected,
      fitDisabled: document.getElementById("btn-fit-selection").disabled,
      fitTitle: document.getElementById("btn-fit-selection").title,
      recenterHidden: document.getElementById("btn-recenter-root").hidden,
      zoomLabel: document.getElementById("zoom-label").textContent,
      zoom: Math.round(window.foldgraph.graph.getZoom() * 100),
      shellHidden: document.getElementById("minimap-shell").hidden,
      panelHidden: minimap.hidden,
      pressed: document
        .getElementById("btn-minimap-toggle")
        .getAttribute("aria-pressed"),
      toggleLabel: document
        .getElementById("btn-minimap-toggle")
        .getAttribute("aria-label"),
      canvasAttributeWidth: canvas.getAttribute("width"),
      canvasAttributeHeight: canvas.getAttribute("height"),
      preference: window.foldgraph.state.settings.minimapVisible,
    };
  });
  check(
    `${prefix}: RKS-152 HUD starts with Fit to Selection disabled and recenter hidden`,
    navInitial.fitDisabled === true &&
      navInitial.fitTitle.includes("Select a card") &&
      navInitial.recenterHidden === true &&
      navInitial.zoomLabel === `${navInitial.zoom}%`,
    navInitial,
  );
  check(
    `${prefix}: RKS-152 minimap defaults off for tiny trees and stays accessible`,
    navInitial.shellHidden === false &&
      navInitial.panelHidden === true &&
      navInitial.pressed === "false" &&
      navInitial.toggleLabel === "Toggle minimap" &&
      navInitial.preference === null &&
      navInitial.canvasAttributeWidth === "168" &&
      navInitial.canvasAttributeHeight === "108",
    navInitial,
  );

  // Cmd+K opens the palette, empty query shows top actions + recents, arrows
  // move the active row, Escape restores focus to the opener.
  await navPage.evaluate((path) => {
    document
      .querySelector(`.file-row[data-path="${path}"]`)
      ?.focus({ preventScroll: true });
  }, `${R}/Work`);
  await navPage.keyboard.press("Meta+k");
  await navPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await navPage.waitForTimeout(80);
  const paletteOpen = await navPage.evaluate(() => ({
    hidden: document.getElementById("palette-layer").hidden,
    inputFocused: document.activeElement?.id === "palette-input",
    groups: [...document.querySelectorAll(".palette__group")].map(
      (group) => group.dataset.group,
    ),
    activeId: document
      .getElementById("palette-input")
      .getAttribute("aria-activedescendant"),
    activeLabel:
      document.querySelector(".palette__item.is-active .palette__name")
        ?.textContent ?? "",
    activeActionId:
      document.querySelector(".palette__item.is-active")?.dataset.actionId ??
      null,
    resultCount: document.querySelectorAll(".palette__item").length,
  }));
  check(
    `${prefix}: RKS-152 Cmd+K opens the focused palette with Actions and Recents only`,
    paletteOpen.hidden === false &&
      paletteOpen.inputFocused &&
      paletteOpen.groups.includes("actions") &&
      paletteOpen.groups.includes("recents") &&
      !paletteOpen.groups.includes("places") &&
      paletteOpen.resultCount > 0 &&
      Boolean(paletteOpen.activeId),
    paletteOpen,
  );

  await navPage.keyboard.press("ArrowDown");
  await navPage.waitForTimeout(40);
  const paletteArrow = await navPage.evaluate(() => ({
    activeId: document
      .getElementById("palette-input")
      .getAttribute("aria-activedescendant"),
    activeActionId:
      document.querySelector(".palette__item.is-active")?.dataset.actionId ??
      null,
  }));
  await navPage.keyboard.press("ArrowUp");
  await navPage.keyboard.press("Tab");
  const paletteTrap = await navPage.evaluate(() => ({
    activeId: document
      .getElementById("palette-input")
      .getAttribute("aria-activedescendant"),
    focused: document.activeElement?.id,
  }));
  check(
    `${prefix}: RKS-152 palette arrows move the active option and Tab stays trapped`,
    paletteArrow.activeId !== paletteOpen.activeId &&
      paletteArrow.activeActionId !== paletteOpen.activeActionId &&
      paletteTrap.activeId === paletteOpen.activeId &&
      paletteTrap.focused === "palette-input",
    { paletteOpen, paletteArrow, paletteTrap },
  );

  const hoverPoint = await navPage.evaluate(() => {
    const item = document.querySelector(
      '.palette__item[data-action-id="view.showFiles"]',
    );
    const rect = item?.getBoundingClientRect();
    return rect
      ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : null;
  });
  if (hoverPoint) await navPage.mouse.move(hoverPoint.x, hoverPoint.y);
  await navPage.waitForTimeout(40);
  const paletteHover = await navPage.evaluate(() => ({
    activeActionId:
      document.querySelector(".palette__item.is-active")?.dataset.actionId ??
      null,
  }));
  check(
    `${prefix}: RKS-152 palette mouse hover selects the hovered option`,
    Boolean(hoverPoint) && paletteHover.activeActionId === "view.showFiles",
    paletteHover,
  );

  await navPage.keyboard.type("undo");
  await navPage.waitForTimeout(80);
  const paletteUndo = await navPage.evaluate(() => {
    const item = document.querySelector(
      '.palette__item[data-action-id="edit.undo"]',
    );
    return {
      exists: Boolean(item),
      disabled: item?.getAttribute("aria-disabled") ?? null,
      text: item?.textContent ?? "",
    };
  });
  check(
    `${prefix}: RKS-152 palette shows disabled actions with a plain reason`,
    paletteUndo.exists &&
      paletteUndo.disabled === "true" &&
      paletteUndo.text.includes("Nothing to undo"),
    paletteUndo,
  );
  await navPage.keyboard.press("Escape");
  await navPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === true,
    undefined,
    { timeout: 2000 },
  );
  const paletteEsc = await navPage.evaluate(() => ({
    hidden: document.getElementById("palette-layer").hidden,
    focusedPath: document.activeElement?.dataset?.path ?? null,
  }));
  check(
    `${prefix}: RKS-152 Esc closes the palette and restores focus`,
    paletteEsc.hidden === true && paletteEsc.focusedPath === `${R}/Work`,
    paletteEsc,
  );

  // Typing "new folder" runs the existing inline new-folder flow.
  await navPage.keyboard.press("Meta+k");
  await navPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await navPage.keyboard.type("new folder");
  await navPage.waitForTimeout(80);
  const newFolderPalette = await navPage.evaluate(() => ({
    activeActionId:
      document.querySelector(".palette__item.is-active")?.dataset.actionId ??
      null,
    activeLabel:
      document.querySelector(".palette__item.is-active .palette__name")
        ?.textContent ?? "",
  }));
  await navPage.keyboard.press("Enter");
  await navPage.waitForSelector(".file-row--editor .inline-editor", {
    timeout: 3000,
  });
  await navPage.waitForFunction(
    () => document.activeElement?.classList.contains("inline-editor"),
    undefined,
    { timeout: 2000 },
  );
  const newFolderFlow = await navPage.evaluate(() => ({
    editingKind: window.foldgraph.state.editing?.kind ?? null,
    editorFocused: document.activeElement?.classList.contains("inline-editor"),
    paletteHidden: document.getElementById("palette-layer").hidden,
  }));
  check(
    `${prefix}: RKS-152 palette "new folder" runs the inline new-folder flow`,
    newFolderPalette.activeActionId === "file.newFolder" &&
      newFolderFlow.editingKind === "new" &&
      newFolderFlow.editorFocused === true &&
      newFolderFlow.paletteHidden === true,
    { newFolderPalette, newFolderFlow },
  );
  await navPage.keyboard.press("Escape");
  await navPage.waitForTimeout(120);

  // Load the deep chain, hide it by folding Work, then reveal target.txt from
  // the palette. Assert the camera tweens and lands the row inside 24 px.
  for (const path of [
    `${R}/Work`,
    `${R}/Work/Deep`,
    `${R}/Work/Deep/Level2`,
  ]) {
    await navPage.evaluate((target) => {
      document.querySelector(`.file-row[data-path="${target}"]`)?.click();
    }, path);
    await navPage.waitForSelector(`.dir-group[data-path="${path}"]`, {
      timeout: 5000,
    });
    await navPage.waitForTimeout(100);
  }
  await navPage.waitForSelector(`.file-row[data-path="${DEEP_TARGET}"]`, {
    timeout: 5000,
  });
  await navPage.evaluate((path) => {
    document
      .querySelector(`.dir-group[data-path="${path}"] .dir-group__fold`)
      ?.click();
  }, `${R}/Work`);
  await navPage.waitForFunction(
    (target) => !document.querySelector(`.file-row[data-path="${target}"]`),
    DEEP_TARGET,
    { timeout: 3000 },
  );
  await navPage.evaluate(() => {
    window.foldgraph.graph.fit();
    window.__navSamples = [];
    const started = performance.now();
    const sample = () => {
      window.__navSamples.push({
        t: Math.round(performance.now() - started),
        transform: document.getElementById("world").style.transform,
      });
      if (performance.now() - started < 950) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await navPage.waitForTimeout(420);
  await navPage.keyboard.press("Meta+k");
  await navPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await navPage.keyboard.type("target");
  await navPage.waitForTimeout(100);
  const paletteTarget = await navPage.evaluate((target) => {
    const item = document.querySelector(
      `.palette__item[data-path="${target}"]`,
    );
    return {
      exists: Boolean(item),
      name: item?.querySelector(".palette__name")?.textContent ?? "",
      meta: item?.querySelector(".palette__meta")?.textContent ?? "",
      groups: [...document.querySelectorAll(".palette__group")].map(
        (group) => group.dataset.group,
      ),
    };
  }, DEEP_TARGET);
  check(
    `${prefix}: RKS-152 palette finds a loaded deep file by name with path`,
    paletteTarget.exists &&
      paletteTarget.name === "target.txt" &&
      paletteTarget.meta.includes("target.txt") &&
      paletteTarget.groups[0] === "places",
    paletteTarget,
  );
  await navPage.keyboard.press("Enter");
  await navPage.waitForFunction(
    (target) =>
      window.foldgraph.state.selected === target &&
      Boolean(document.querySelector(`.file-row[data-path="${target}"]`)),
    DEEP_TARGET,
    { timeout: 5000 },
  );
  await navPage.waitForTimeout(950);
  const paletteDeepReveal = await navPage.evaluate((target) => {
    const row = document.querySelector(`.file-row[data-path="${target}"]`);
    const viewport = document.getElementById("viewport");
    const rowRect = row.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    const samples = window.__navSamples ?? [];
    const transforms = [...new Set(samples.map((entry) => entry.transform))];
    const finalTransform = document.getElementById("world").style.transform;
    return {
      selected: window.foldgraph.state.selected,
      paletteHidden: document.getElementById("palette-layer").hidden,
      rowRect: {
        left: rowRect.left,
        top: rowRect.top,
        right: rowRect.right,
        bottom: rowRect.bottom,
      },
      viewport: {
        left: vpRect.left,
        top: vpRect.top,
        right: vpRect.right,
        bottom: vpRect.bottom,
      },
      insideSafe:
        rowRect.left >= vpRect.left + 24 - 1.5 &&
        rowRect.right <= vpRect.right - 24 + 1.5 &&
        rowRect.top >= vpRect.top + 24 - 1.5 &&
        rowRect.bottom <= vpRect.bottom - 24 + 1.5,
      distinctTransforms: transforms.length,
      animated:
        transforms.length >= 3 &&
        samples.some(
          (entry) =>
            entry.transform && entry.transform !== finalTransform,
        ),
      sampleCount: samples.length,
      workFolded: window.foldgraph.state.folded.has(
        `${window.foldgraph.state.root.path}/Work`,
      ),
      workExpanded: window.foldgraph.state.expanded.has(
        `${window.foldgraph.state.root.path}/Work`,
      ),
    };
  }, DEEP_TARGET);
  check(
    `${prefix}: RKS-152 palette Enter reveals and selects the deep file with camera animation`,
    paletteDeepReveal.selected === DEEP_TARGET &&
      paletteDeepReveal.paletteHidden === true &&
      paletteDeepReveal.insideSafe === true &&
      paletteDeepReveal.animated === true &&
      paletteDeepReveal.workFolded === false &&
      paletteDeepReveal.workExpanded === true,
    paletteDeepReveal,
  );

  // Zoom HUD and Fit to Selection (Cmd+Shift+0) frame the selected row.
  const hudBeforeFit = await navPage.evaluate(() => {
    const graph = window.foldgraph.graph;
    return {
      fitDisabled: document.getElementById("btn-fit-selection").disabled,
      zoom: graph.getZoom(),
      zoomLabel: document.getElementById("zoom-label").textContent,
      hasSelection: window.foldgraph.state.selection.size > 0,
    };
  });
  check(
    `${prefix}: RKS-152 HUD enables Fit to Selection for a selection and tracks zoom`,
    hudBeforeFit.fitDisabled === false &&
      hudBeforeFit.hasSelection === true &&
      hudBeforeFit.zoomLabel === `${Math.round(hudBeforeFit.zoom * 100)}%`,
    hudBeforeFit,
  );
  await navPage.keyboard.press("Meta+Shift+0");
  await navPage.waitForTimeout(520);
  const fitSelectionState = await navPage.evaluate((target) => {
    const graph = window.foldgraph.graph;
    const row = document.querySelector(`.file-row[data-path="${target}"]`);
    const viewport = document.getElementById("viewport");
    const rowRect = row.getBoundingClientRect();
    const vpRect = viewport.getBoundingClientRect();
    const zoom = graph.getZoom();
    return {
      zoom,
      zoomLabel: document.getElementById("zoom-label").textContent,
      centerOffset: {
        x: Math.abs(
          (rowRect.left + rowRect.right) / 2 - (vpRect.left + vpRect.right) / 2,
        ),
        y: Math.abs(
          (rowRect.top + rowRect.bottom) / 2 - (vpRect.top + vpRect.bottom) / 2,
        ),
      },
      withinZoom: zoom >= 0.5 - 1e-6 && zoom <= 1.5 + 1e-6,
      selected: window.foldgraph.state.selected,
    };
  }, DEEP_TARGET);
  check(
    `${prefix}: RKS-152 Cmd+Shift+0 frames and centres the selection within 0.5x–1.5x`,
    fitSelectionState.selected === DEEP_TARGET &&
      fitSelectionState.withinZoom &&
      fitSelectionState.centerOffset.x <= 2 &&
      fitSelectionState.centerOffset.y <= 2 &&
      fitSelectionState.zoomLabel ===
        `${Math.round(fitSelectionState.zoom * 100)}%`,
    fitSelectionState,
  );

  const zoomBefore = await navPage.evaluate(
    () => window.foldgraph.graph.getZoom(),
  );
  await navPage.keyboard.press("Meta+=");
  await navPage.waitForTimeout(100);
  const zoomInState = await navPage.evaluate((before) => {
    const zoom = window.foldgraph.graph.getZoom();
    return {
      before,
      after: zoom,
      changed: Math.abs(zoom - before) > 0.001,
      label: document.getElementById("zoom-label").textContent,
    };
  }, zoomBefore);
  check(
    `${prefix}: RKS-152 zoom HUD updates live for keyboard zoom`,
    zoomInState.changed &&
      zoomInState.label === `${Math.round(zoomInState.after * 100)}%`,
    zoomInState,
  );

  const recenterSetup = await navPage.evaluate(() => {
    const graph = window.foldgraph.graph;
    graph.zoomBy(2);
    const layout = graph.getLayout();
    graph.centerOnWorldPoint(
      { x: layout.width + 50, y: layout.height + 50 },
      { animate: false },
    );
    return {
      root: window.foldgraph.state.root.path,
      recenterHidden: document.getElementById("btn-recenter-root").hidden,
      rootVisible: graph.isPathInViewport(window.foldgraph.state.root.path, {
        preferGroup: true,
      }),
      layout: { width: layout.width, height: layout.height },
      zoom: graph.getZoom(),
    };
  });
  check(
    `${prefix}: RKS-152 Recentre on root appears when the root card leaves the viewport`,
    recenterSetup.rootVisible === false && recenterSetup.recenterHidden === false,
    recenterSetup,
  );
  await navPage.click("#btn-recenter-root");
  await navPage.waitForTimeout(520);
  const recentered = await navPage.evaluate(() => ({
    rootVisible: window.foldgraph.graph.isPathInViewport(
      window.foldgraph.state.root.path,
      { preferGroup: true },
    ),
    recenterHidden: document.getElementById("btn-recenter-root").hidden,
  }));
  check(
    `${prefix}: RKS-152 Recentre on root brings the root card back into view`,
    recentered.rootVisible === true && recentered.recenterHidden === true,
    recentered,
  );

  // Minimap toggle (Cmd+Shift+M), canvas drawing, click jump, drag pan, and
  // wheel scoping.
  await navPage.evaluate(() => window.foldgraph.graph.fit());
  await navPage.waitForTimeout(450);
  const miniBefore = await navPage.evaluate(() => ({
    hidden: document.getElementById("minimap").hidden,
    pressed: document
      .getElementById("btn-minimap-toggle")
      .getAttribute("aria-pressed"),
    preference: window.foldgraph.state.settings.minimapVisible,
  }));
  await navPage.keyboard.press("Meta+Shift+m");
  await navPage.waitForFunction(
    () => document.getElementById("minimap")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await navPage.waitForTimeout(180);
  const miniOn = await navPage.evaluate(() => {
    const panel = document.getElementById("minimap");
    const canvas = document.getElementById("minimap-canvas");
    const rect = panel.getBoundingClientRect();
    const data = canvas
      .getContext("2d")
      .getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let index = 3; index < data.length; index += 4) {
      if (data[index] > 0) painted += 1;
    }
    return {
      hidden: panel.hidden,
      pressed: document
        .getElementById("btn-minimap-toggle")
        .getAttribute("aria-pressed"),
      preference: window.foldgraph.state.settings.minimapVisible,
      width: rect.width,
      height: rect.height,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      childElements: panel.querySelectorAll("*").length,
      painted,
      toggleLabel: document
        .getElementById("btn-minimap-toggle")
        .getAttribute("aria-label"),
      menuState: window.__TAURI_CALLS__.menuStates.at(-1) ?? null,
    };
  });
  check(
    `${prefix}: RKS-152 Cmd+Shift+M shows the 168x108 canvas minimap and persists the preference`,
    miniBefore.hidden === true &&
      miniBefore.preference === null &&
      miniOn.hidden === false &&
      miniOn.pressed === "true" &&
      miniOn.preference === true &&
      miniOn.width === 168 &&
      miniOn.height === 108 &&
      miniOn.canvasWidth === Math.round(168 * deviceScaleFactor) &&
      miniOn.canvasHeight === Math.round(108 * deviceScaleFactor) &&
      miniOn.childElements === 1 &&
      miniOn.painted > 100 &&
      miniOn.toggleLabel === "Toggle minimap",
    { miniBefore, miniOn },
  );
  const minimapRectMath = await navPage.evaluate(() => {
    const graph = window.foldgraph.graph;
    const camera = graph.getCamera();
    const viewport = document.getElementById("viewport");
    const metrics = window.foldgraph.minimap.getMetrics();
    const transform = metrics.transform;
    const world = {
      x: -camera.pan.x / camera.scale,
      y: -camera.pan.y / camera.scale,
      width: viewport.clientWidth / camera.scale,
      height: viewport.clientHeight / camera.scale,
    };
    const expected = {
      x: transform.offsetX + (world.x - transform.originX) * transform.scale,
      y: transform.offsetY + (world.y - transform.originY) * transform.scale,
      width: world.width * transform.scale,
      height: world.height * transform.scale,
    };
    return {
      metrics,
      expected,
      error: {
        x: Math.abs(metrics.viewportRect.x - expected.x),
        y: Math.abs(metrics.viewportRect.y - expected.y),
        width: Math.abs(metrics.viewportRect.width - expected.width),
        height: Math.abs(metrics.viewportRect.height - expected.height),
      },
    };
  });
  check(
    `${prefix}: RKS-152 minimap viewport-rect math matches the live camera`,
    Boolean(minimapRectMath.metrics.transform) &&
      Boolean(minimapRectMath.metrics.viewportRect) &&
      minimapRectMath.error.x < 1e-6 &&
      minimapRectMath.error.y < 1e-6 &&
      minimapRectMath.error.width < 1e-6 &&
      minimapRectMath.error.height < 1e-6,
    minimapRectMath,
  );
  check(
    `${prefix}: RKS-152 menu state reflects minimap visibility and selection fit`,
    miniOn.menuState?.minimapVisible === true &&
      miniOn.menuState?.canFitSelection === true,
    miniOn.menuState,
  );

  await navPage.evaluate(() => window.foldgraph.graph.fit());
  await navPage.waitForTimeout(450);
  const miniClickBefore = await navPage.evaluate(() => {
    const rect = document
      .getElementById("minimap-canvas")
      .getBoundingClientRect();
    return {
      rect: {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      },
      camera: window.foldgraph.graph.getCamera(),
    };
  });
  await navPage.mouse.click(
    miniClickBefore.rect.left + miniClickBefore.rect.width * 0.82,
    miniClickBefore.rect.top + miniClickBefore.rect.height * 0.82,
  );
  await navPage.waitForTimeout(450);
  const miniClickAfter = await navPage.evaluate(
    () => window.foldgraph.graph.getCamera(),
  );
  check(
    `${prefix}: RKS-152 clicking the minimap moves the camera there without changing zoom`,
    Math.abs(miniClickAfter.pan.x - miniClickBefore.camera.pan.x) +
      Math.abs(miniClickAfter.pan.y - miniClickBefore.camera.pan.y) >
      5 &&
      Math.abs(miniClickAfter.scale - miniClickBefore.camera.scale) < 0.0005,
    { before: miniClickBefore.camera, after: miniClickAfter },
  );

  await navPage.evaluate(() => window.foldgraph.graph.fit());
  await navPage.waitForTimeout(450);
  const dragRect = await navPage.evaluate(() => {
    const rect = document
      .getElementById("minimap-canvas")
      .getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      startCamera: window.foldgraph.graph.getCamera(),
    };
  });
  await navPage.mouse.move(
    dragRect.left + dragRect.width * 0.25,
    dragRect.top + dragRect.height * 0.5,
  );
  await navPage.mouse.down();
  const dragTransforms = [];
  for (const ratio of [0.35, 0.5, 0.65, 0.8]) {
    await navPage.mouse.move(
      dragRect.left + dragRect.width * ratio,
      dragRect.top + dragRect.height * 0.5,
    );
    await navPage.waitForTimeout(40);
    dragTransforms.push(
      await navPage.evaluate(
        () => document.getElementById("world").style.transform,
      ),
    );
  }
  const duringDrag = await navPage.evaluate(() => ({
    panning: document
      .getElementById("viewport")
      .classList.contains("is-panning"),
    camera: window.foldgraph.graph.getCamera(),
  }));
  await navPage.mouse.up();
  await navPage.waitForTimeout(100);
  check(
    `${prefix}: RKS-152 dragging the minimap pans the camera continuously without starting a graph pan`,
    new Set(dragTransforms).size >= 2 &&
      duringDrag.panning === false &&
      Math.abs(duringDrag.camera.pan.x - dragRect.startCamera.pan.x) +
        Math.abs(duringDrag.camera.pan.y - dragRect.startCamera.pan.y) >
        5,
    {
      distinct: new Set(dragTransforms).size,
      during: duringDrag,
      start: dragRect.startCamera,
      transforms: dragTransforms,
    },
  );

  await navPage.evaluate(() => window.foldgraph.graph.fit());
  await navPage.waitForTimeout(450);
  const wheelBefore = await navPage.evaluate(
    () => window.foldgraph.graph.getCamera(),
  );
  const minimapCenter = await navPage.evaluate(() => {
    const rect = document
      .getElementById("minimap-canvas")
      .getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await navPage.mouse.move(minimapCenter.x, minimapCenter.y);
  await navPage.mouse.wheel(0, -120);
  await navPage.waitForTimeout(120);
  const wheelInside = await navPage.evaluate(
    () => window.foldgraph.graph.getCamera(),
  );
  const viewportPoint = await navPage.evaluate(() => {
    const rect = document.getElementById("viewport").getBoundingClientRect();
    return {
      x: rect.left + rect.width * 0.45,
      y: rect.top + rect.height * 0.35,
    };
  });
  await navPage.mouse.move(viewportPoint.x, viewportPoint.y);
  await navPage.mouse.wheel(0, -120);
  await navPage.waitForTimeout(120);
  const wheelOutside = await navPage.evaluate(
    () => window.foldgraph.graph.getCamera(),
  );
  check(
    `${prefix}: RKS-152 wheel inside the minimap is scoped; wheel outside still reaches the graph`,
    Math.abs(wheelInside.pan.x - wheelBefore.pan.x) < 0.001 &&
      Math.abs(wheelInside.pan.y - wheelBefore.pan.y) < 0.001 &&
      Math.abs(wheelInside.scale - wheelBefore.scale) < 0.0001 &&
      (Math.abs(wheelOutside.pan.x - wheelBefore.pan.x) > 0.001 ||
        Math.abs(wheelOutside.pan.y - wheelBefore.pan.y) > 0.001),
    { before: wheelBefore, inside: wheelInside, outside: wheelOutside },
  );

  // Narrow canvas (<640 px) hides the minimap without changing the preference.
  const narrowPage = await browser.newPage({
    viewport: { width: 900, height: 800 },
    deviceScaleFactor,
  });
  watchPageErrors("nav-narrow", narrowPage);
  await narrowPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await narrowPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await narrowPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await narrowPage.waitForTimeout(300);
  await narrowPage.keyboard.press("Meta+Shift+m");
  await narrowPage.waitForFunction(
    () => document.getElementById("minimap")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await narrowPage.evaluate(() =>
    document.getElementById("btn-inspector").click(),
  );
  await narrowPage.waitForFunction(
    () => document.getElementById("minimap-shell")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  const narrowState = await narrowPage.evaluate(() => ({
    shellHidden: document.getElementById("minimap-shell").hidden,
    panelHidden: document.getElementById("minimap").hidden,
    preference: window.foldgraph.state.settings.minimapVisible,
    inspector: document.getElementById("app").dataset.inspector,
    viewportWidth: document.getElementById("viewport").clientWidth,
  }));
  await narrowPage.evaluate(() =>
    document.getElementById("btn-inspector").click(),
  );
  await narrowPage.waitForFunction(
    () => document.getElementById("minimap-shell")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  const narrowRestored = await narrowPage.evaluate(() => ({
    shellHidden: document.getElementById("minimap-shell").hidden,
    panelHidden: document.getElementById("minimap").hidden,
    preference: window.foldgraph.state.settings.minimapVisible,
  }));
  check(
    `${prefix}: RKS-152 minimap hides when the inspector narrows the canvas below 640 px`,
    narrowState.shellHidden === true &&
      narrowState.panelHidden === true &&
      narrowState.preference === true &&
      narrowState.inspector === "open" &&
      narrowState.viewportWidth < 640 &&
      narrowRestored.shellHidden === false &&
      narrowRestored.panelHidden === false &&
      narrowRestored.preference === true,
    { narrowState, narrowRestored },
  );
  await narrowPage.close();

  // The explicit minimap preference survives a reload/restart.
  const persistPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  watchPageErrors("nav-persist", persistPage);
  await persistPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await persistPage.goto(
    `http://127.0.0.1:${port}/index.html?defaults=1&persistSettings=1`,
  );
  await persistPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await persistPage.waitForTimeout(300);
  await persistPage.keyboard.press("Meta+Shift+m");
  await persistPage.waitForFunction(
    () => document.getElementById("minimap")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  const persistBefore = await persistPage.evaluate(() => ({
    preference: window.foldgraph.state.settings.minimapVisible,
    pressed: document
      .getElementById("btn-minimap-toggle")
      .getAttribute("aria-pressed"),
    updates: window.__TAURI_CALLS__.invoke.filter(
      (command) => command === "update_settings",
    ).length,
  }));
  await persistPage.reload();
  await persistPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await persistPage.waitForTimeout(350);
  const persistAfter = await persistPage.evaluate(() => ({
    preference: window.foldgraph.state.settings.minimapVisible,
    panelHidden: document.getElementById("minimap").hidden,
    pressed: document
      .getElementById("btn-minimap-toggle")
      .getAttribute("aria-pressed"),
  }));
  check(
    `${prefix}: RKS-152 minimapVisible setting persists across reload`,
    persistBefore.preference === true &&
      persistBefore.pressed === "true" &&
      persistBefore.updates >= 1 &&
      persistAfter.preference === true &&
      persistAfter.panelHidden === false &&
      persistAfter.pressed === "true",
    { persistBefore, persistAfter },
  );
  await persistPage.close();

  // Automatic default: off for tiny trees above, on once >20 cards exist.
  const navLargePage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  watchPageErrors("nav-large", navLargePage);
  await navLargePage.addInitScript(installStub, {
    fixture: NAV_FIXTURE,
    ROOT: NAV_ROOT,
  });
  await navLargePage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await navLargePage.waitForSelector(
    `.file-row[data-path="${NR}/Folder-01"]`,
    { timeout: 15000 },
  );
  await navLargePage.waitForTimeout(300);
  const autoBefore = await navLargePage.evaluate(() => ({
    panelHidden: document.getElementById("minimap").hidden,
    preference: window.foldgraph.state.settings.minimapVisible,
    groups: window.foldgraph.graph.getLayout().groups.length,
  }));
  await navLargePage.evaluate(async ({ root }) => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    for (let index = 1; index <= 21; index += 1) {
      const name = `Folder-${String(index).padStart(2, "0")}`;
      const path = `${root}/${name}`;
      const row = document.querySelector(`.file-row[data-path="${path}"]`);
      if (!row) continue;
      row.click();
      for (let tries = 0; tries < 100; tries += 1) {
        await sleep(10);
        if (document.querySelector(`.dir-group[data-path="${path}"]`)) break;
      }
    }
  }, { root: NR });
  await navLargePage.waitForFunction(
    () => window.foldgraph.graph.getLayout().groups.length > 20,
    undefined,
    { timeout: 8000 },
  );
  await navLargePage.waitForTimeout(300);
  const autoAfter = await navLargePage.evaluate(() => ({
    groups: window.foldgraph.graph.getLayout().groups.length,
    panelHidden: document.getElementById("minimap").hidden,
    pressed: document
      .getElementById("btn-minimap-toggle")
      .getAttribute("aria-pressed"),
    preference: window.foldgraph.state.settings.minimapVisible,
  }));
  check(
    `${prefix}: RKS-152 minimap defaults on once a root has more than 20 cards`,
    autoBefore.panelHidden === true &&
      autoBefore.preference === null &&
      autoAfter.groups > 20 &&
      autoAfter.panelHidden === false &&
      autoAfter.pressed === "true" &&
      autoAfter.preference === null,
    { autoBefore, autoAfter },
  );
  await navLargePage.close();

  // Shortcut sheet (Cmd+/ or ?) lists the shared registry and representative
  // shortcuts actually run.
  const shortcutPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  watchPageErrors("nav-shortcuts", shortcutPage);
  await shortcutPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  await shortcutPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await shortcutPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
    timeout: 15000,
  });
  await shortcutPage.waitForTimeout(300);
  await shortcutPage.evaluate((path) => {
    document
      .querySelector(`.file-row[data-path="${path}"]`)
      ?.focus({ preventScroll: true });
  }, `${R}/Work`);
  await shortcutPage.keyboard.press("Meta+/");
  await shortcutPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent ===
        "Keyboard Shortcuts",
    undefined,
    { timeout: 3000 },
  );
  const sheetView = await shortcutPage.evaluate(() => {
    const groups = [...document.querySelectorAll(".shortcut-group")].map(
      (group) => ({
        title: group.querySelector(".shortcut-group__title")?.textContent ?? "",
        rows: [...group.querySelectorAll(".shortcut-row")].map((row) => ({
          id: row.dataset.shortcutId,
          label:
            row.querySelector(".shortcut-row__label")?.textContent ?? "",
          keys: row.querySelector(".shortcut-row__keys")?.textContent ?? "",
        })),
      }),
    );
    return {
      title: document.getElementById("sheet-title").textContent,
      groups,
      note:
        document.querySelector(".shortcut-sheet__note")?.textContent ?? "",
      rows: document.querySelectorAll(".shortcut-row").length,
      platform: document.documentElement.dataset.platform,
    };
  });
  const sheetTitles = sheetView.groups.map((group) => group.title);
  const sheetRows = sheetView.groups.flatMap((group) => group.rows);
  check(
    `${prefix}: RKS-152 Cmd+/ opens the shortcut sheet with all five groups and the menu note`,
    sheetView.title === "Keyboard Shortcuts" &&
      JSON.stringify(sheetTitles) ===
        JSON.stringify(["Navigation", "Selection", "Edit", "Search", "View"]) &&
      sheetView.rows >= 20 &&
      sheetView.note === "Menu items show these shortcuts too.",
    {
      title: sheetView.title,
      groups: sheetTitles,
      rows: sheetView.rows,
      note: sheetView.note,
    },
  );
  const sheetFit = sheetRows.find((row) => row.id === "view.fit");
  const sheetFitSelection = sheetRows.find(
    (row) => row.id === "view.fitSelection",
  );
  const sheetMinimap = sheetRows.find(
    (row) => row.id === "view.toggleMinimap",
  );
  const sheetDragCopy = sheetRows.find(
    (row) => row.id === "gesture.dragCopy",
  );
  const macSheet = sheetView.platform === "macos";
  check(
    `${prefix}: RKS-152 shortcut sheet rows use registry menu labels and platform keys`,
    sheetFit?.label === "Fit to View" &&
      sheetFit?.keys === (macSheet ? "⌘0" : "Ctrl+0") &&
      sheetFitSelection?.keys === (macSheet ? "⇧⌘0" : "Ctrl+Shift+0") &&
      sheetMinimap?.keys === (macSheet ? "⇧⌘M" : "Ctrl+Shift+M") &&
      sheetDragCopy?.keys === (macSheet ? "⌥-drag" : "Alt-drag"),
    {
      platform: sheetView.platform,
      sheetFit,
      sheetFitSelection,
      sheetMinimap,
      sheetDragCopy,
    },
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  const sheetFocusRestored = await shortcutPage.evaluate(
    () => document.activeElement?.dataset?.path ?? null,
  );
  check(
    `${prefix}: RKS-152 closing the shortcut sheet restores focus`,
    sheetFocusRestored === `${R}/Work`,
    sheetFocusRestored,
  );

  await shortcutPage.keyboard.press("Shift+/");
  await shortcutPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent ===
        "Keyboard Shortcuts",
    undefined,
    { timeout: 3000 },
  );
  const questionOpened = await shortcutPage.evaluate(
    () => document.getElementById("sheet-layer").hidden === false,
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  check(`${prefix}: RKS-152 ? opens the shortcut sheet too`, questionOpened === true);

  await shortcutPage.keyboard.press("Meta+f");
  await shortcutPage.waitForTimeout(60);
  const searchShortcutFocused = await shortcutPage.evaluate(
    () => document.activeElement?.id === "search-input",
  );
  await shortcutPage.keyboard.type("two");
  await shortcutPage.waitForFunction(
    () => window.foldgraph.state.search === "two",
    undefined,
    { timeout: 3000 },
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => window.foldgraph.state.search === "",
    undefined,
    { timeout: 3000 },
  );
  check(
    `${prefix}: RKS-152 Cmd+F focuses search and Esc clears it`,
    searchShortcutFocused === true,
  );

  await shortcutPage.keyboard.press("Meta+,");
  await shortcutPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent === "Settings",
    undefined,
    { timeout: 3000 },
  );
  const settingsShortcut = await shortcutPage.evaluate(
    () => document.getElementById("sheet-title").textContent === "Settings",
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  check(`${prefix}: RKS-152 Cmd+, opens Settings`, settingsShortcut === true);

  await shortcutPage.keyboard.press("Meta+i");
  await shortcutPage.waitForTimeout(120);
  const inspectorShortcutOpen = await shortcutPage.evaluate(
    () => document.getElementById("app").dataset.inspector === "open",
  );
  await shortcutPage.keyboard.press("Meta+i");
  await shortcutPage.waitForTimeout(120);
  const inspectorShortcutClosed = await shortcutPage.evaluate(
    () => document.getElementById("app").dataset.inspector === "closed",
  );
  check(
    `${prefix}: RKS-152 Cmd+I toggles the inspector`,
    inspectorShortcutOpen === true && inspectorShortcutClosed === true,
  );

  const listCallsBeforeReload = await shortcutPage.evaluate(
    () =>
      window.__TAURI_CALLS__.invoke.filter(
        (command) => command === "list_children",
      ).length,
  );
  await shortcutPage.keyboard.press("Meta+r");
  await shortcutPage.waitForFunction(
    (before) =>
      window.__TAURI_CALLS__.invoke.filter(
        (command) => command === "list_children",
      ).length > before && window.foldgraph.state.status === "Ready",
    listCallsBeforeReload,
    { timeout: 4000 },
  );
  check(
    `${prefix}: RKS-152 Cmd+R reloads the open root`,
    (await shortcutPage.evaluate(
      () =>
        window.__TAURI_CALLS__.invoke.filter(
          (command) => command === "list_children",
        ).length,
    )) > listCallsBeforeReload,
  );

  await shortcutPage.keyboard.press("Meta+Shift+n");
  await shortcutPage.waitForSelector(".file-row--editor .inline-editor", {
    timeout: 3000,
  });
  await shortcutPage.waitForFunction(
    () => document.activeElement?.classList.contains("inline-editor"),
    undefined,
    { timeout: 2000 },
  );
  const newFolderShortcut = await shortcutPage.evaluate(
    () => window.foldgraph.state.editing?.kind === "new",
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => window.foldgraph.state.editing === null,
    undefined,
    { timeout: 2000 },
  );
  await shortcutPage.waitForTimeout(80);
  check(
    `${prefix}: RKS-152 Cmd+Shift+N starts the new-folder editor`,
    newFolderShortcut === true,
  );

  await shortcutPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${R}/Work`);
  await shortcutPage.waitForSelector(`.dir-group[data-path="${R}/Work"]`, {
    timeout: 5000,
  });
  await shortcutPage.waitForTimeout(120);
  await shortcutPage.keyboard.press("F2");
  await shortcutPage.waitForSelector(".inline-editor", { timeout: 3000 });
  await shortcutPage.waitForFunction(
    () => document.activeElement?.classList.contains("inline-editor"),
    undefined,
    { timeout: 2000 },
  );
  const renameShortcut = await shortcutPage.evaluate(
    () =>
      window.foldgraph.state.editing?.kind === "rename" &&
      window.foldgraph.state.editing?.path ===
        `${window.foldgraph.state.root.path}/Work`,
  );
  await shortcutPage.keyboard.press("Escape");
  await shortcutPage.waitForFunction(
    () => window.foldgraph.state.editing === null,
    undefined,
    { timeout: 2000 },
  );
  await shortcutPage.waitForTimeout(80);
  check(
    `${prefix}: RKS-152 F2 starts renaming the selected item`,
    renameShortcut === true,
  );

  await shortcutPage.keyboard.press("Meta+w");
  await shortcutPage.waitForFunction(
    () =>
      window.foldgraph.state.root === null &&
      window.foldgraph.state.view === "welcome",
    undefined,
    { timeout: 4000 },
  );
  check(
    `${prefix}: RKS-152 Cmd+W closes the open folder`,
    await shortcutPage.evaluate(
      () =>
        window.foldgraph.state.root === null &&
        window.foldgraph.state.view === "welcome",
    ),
  );
  await shortcutPage.close();

  // RKS-154: on-demand folder sizes, sort controls, and largest-items panel.
  const insightPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  watchPageErrors("insight", insightPage);
  await insightPage.addInitScript(installStub, {
    fixture: INSIGHT_FIXTURE,
    ROOT: INSIGHT_ROOT,
    EXTRA_RECENTS: [OTHER_INSIGHT_ROOT],
  });
  await insightPage.goto(
    `http://127.0.0.1:${port}/index.html?defaults=1&persistSettings=1`,
  );
  await insightPage.waitForSelector(`.file-row[data-path="${IR}/Empty"]`, {
    timeout: 15000,
  });
  await insightPage.waitForTimeout(350);

  const insightBefore = await insightPage.evaluate((root) => {
    const group = document.querySelector(`.dir-group[data-path="${root}"]`);
    return {
      hasTotal: Boolean(document.querySelector(".sidebar-footer__total")),
      counts: document.querySelector(".sidebar-footer__counts")?.textContent ?? "",
      sizes: window.foldgraph.state.sizes.size,
      order: [...(group?.querySelectorAll(":scope > .dir-group__body > .file-row") ?? [])].map(
        (row) => row.dataset.path,
      ),
      more: group?.querySelector(".group-more")?.textContent ?? null,
    };
  }, IR);
  check(
    `${prefix}: RKS-154 footer shows loaded counts only before any size calculation`,
    insightBefore.hasTotal === false &&
      insightBefore.counts.includes("item") &&
      insightBefore.counts.includes("folder") &&
      insightBefore.sizes === 0 &&
      insightBefore.more === "+1 more",
    insightBefore,
  );

  // Reveal all root rows, select Small, and open the inspector.
  await insightPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, IR);
  await insightPage.waitForSelector(`.file-row[data-path="${INSIGHT_SMALL}"]`, {
    timeout: 5000,
  });
  await insightPage.waitForTimeout(200);
  await insightPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, INSIGHT_SMALL);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    INSIGHT_SMALL,
    { timeout: 5000 },
  );
  await insightPage.waitForSelector(`.dir-group[data-path="${INSIGHT_SMALL}"]`, {
    timeout: 5000,
  });
  await insightPage.evaluate(() => {
    if (document.getElementById("app")?.dataset.inspector !== "open") {
      document.getElementById("btn-inspector")?.click();
    }
  });
  await insightPage.waitForSelector(
    ".inspector__size-action[data-action='calculate-size']",
    { timeout: 3000 },
  );
  await insightPage.waitForTimeout(200);
  const smallInitial = await insightPage.evaluate((path) => {
    const rows = [...document.querySelectorAll(".inspector__meta .inspector__row")];
    const sizeRow = rows
      .find((row) => row.querySelector("dt")?.textContent === "Size")
      ?.querySelector("dd")?.textContent;
    return {
      sizeRow: sizeRow ?? null,
      button:
        document.querySelector(
          ".inspector__size-action[data-action='calculate-size']",
        )?.textContent ?? null,
      card: Boolean(document.querySelector(`.dir-group[data-path="${path}"]`)),
    };
  }, INSIGHT_SMALL);
  check(
    `${prefix}: RKS-154 selecting a folder shows an uncached size and Calculate size`,
    smallInitial.sizeRow === "—" &&
      smallInitial.button === "Calculate size" &&
      smallInitial.card === true,
    smallInitial,
  );

  // Deferred job: progress state, size-progress event, then the cached result.
  await insightPage.evaluate(() => window.__FAKE__.deferNextSizeJob());
  await insightPage.evaluate(() => {
    document
      .querySelector(".inspector__size-action[data-action='calculate-size']")
      ?.click();
  });
  await insightPage.waitForFunction(
    () =>
      document
        .querySelector(".inspector__size-progress")
        ?.textContent?.startsWith("Calculating…"),
    undefined,
    { timeout: 3000 },
  );
  const sizeRunning = await insightPage.evaluate(() => {
    const treeCalls = window.__TAURI_CALLS__.sizeCalls.filter(
      (call) => call.command === "tree_sizes",
    );
    const latest = treeCalls.at(-1)?.args ?? null;
    return {
      progress:
        document.querySelector(".inspector__size-progress")?.textContent ?? "",
      cancel: Boolean(
        document.querySelector(
          ".inspector__size-action[data-action='cancel-size']",
        ),
      ),
      args: latest,
    };
  });
  check(
    `${prefix}: RKS-154 Calculate size runs tree_sizes with limits and inline progress`,
    sizeRunning.progress.startsWith("Calculating…") &&
      sizeRunning.cancel === true &&
      sizeRunning.args?.rootId === INSIGHT_ROOT.rootId &&
      JSON.stringify(sizeRunning.args?.paths) ===
        JSON.stringify([INSIGHT_SMALL]) &&
      sizeRunning.args?.maxNodes === 250000 &&
      sizeRunning.args?.maxDepth === 64 &&
      sizeRunning.args?.includeHeavy === false &&
      typeof sizeRunning.args?.jobId === "string" &&
      sizeRunning.args.jobId.length > 0,
    sizeRunning,
  );
  await insightPage.evaluate(() => window.__FAKE__.emitSizeProgress(2, 2048));
  await insightPage.waitForFunction(
    () =>
      document.querySelector(".inspector__size-progress")?.textContent?.includes("2 KB") &&
      document
        .querySelector(".inspector__size-progress")
        ?.textContent?.includes("2 items"),
    undefined,
    { timeout: 3000 },
  );
  const progressText = await insightPage.evaluate(
    () => document.querySelector(".inspector__size-progress")?.textContent ?? "",
  );
  check(
    `${prefix}: RKS-154 size-progress updates the inline progress text`,
    progressText === "Calculating… 2 KB · 2 items",
    progressText,
  );
  await insightPage.evaluate(() => window.__FAKE__.completeDeferredSizeJob());
  await insightPage.waitForFunction(
    () =>
      document.querySelector(".inspector__size-summary")?.textContent ===
      "4 KB · 4 files",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(150);
  const smallDone = await insightPage.evaluate((path) => {
    const rows = [...document.querySelectorAll(".inspector__meta .inspector__row")];
    const sizeRow = rows
      .find((row) => row.querySelector("dt")?.textContent === "Size")
      ?.querySelector("dd")?.textContent;
    const card = document.querySelector(`.dir-group[data-path="${path}"]`);
    const cached = window.foldgraph.state.sizes.get(path);
    return {
      summary:
        document.querySelector(".inspector__size-summary")?.textContent ?? null,
      sizeRow: sizeRow ?? null,
      cardSize: card?.querySelector(".dir-group__size")?.textContent ?? null,
      headerAria:
        card?.querySelector(".dir-group__header")?.getAttribute("aria-label") ??
        null,
      cached,
      treeCalls: window.__TAURI_CALLS__.sizeCalls.filter(
        (call) => call.command === "tree_sizes",
      ).length,
    };
  }, INSIGHT_SMALL);
  check(
    `${prefix}: RKS-154 calculated size renders, caches, and updates the card meta`,
    smallDone.summary === "4 KB · 4 files" &&
      smallDone.sizeRow === "4 KB" &&
      smallDone.cardSize?.includes("4 KB") &&
      smallDone.headerAria?.includes("4 KB total") &&
      smallDone.cached?.bytes === 4096 &&
      smallDone.cached?.files === 4 &&
      smallDone.cached?.folders === 0 &&
      smallDone.treeCalls === 1,
    smallDone,
  );

  // Cache hit: selecting elsewhere and back shows the cached size, no re-invoke.
  await insightPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${IR}/Empty`);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    `${IR}/Empty`,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(120);
  await insightPage.evaluate((path) => {
    const header = document.querySelector(
      `.dir-group[data-path="${path}"] .dir-group__header`,
    );
    if (header) header.click();
    else document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, INSIGHT_SMALL);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    INSIGHT_SMALL,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(160);
  const smallCached = await insightPage.evaluate(() => ({
    summary:
      document.querySelector(".inspector__size-summary")?.textContent ?? null,
    treeCalls: window.__TAURI_CALLS__.sizeCalls.filter(
      (call) => call.command === "tree_sizes",
    ).length,
  }));
  check(
    `${prefix}: RKS-154 cached folder size is reused without another tree_sizes call`,
    smallCached.summary === "4 KB · 4 files" && smallCached.treeCalls === 1,
    smallCached,
  );

  // Watcher invalidation: fs-changed under the folder drops its cached size.
  await insightPage.evaluate(
    ({ rootId, dir }) => {
      window.__emit("fs-changed", { rootId, dir, removed: false });
    },
    { rootId: INSIGHT_ROOT.rootId, dir: INSIGHT_SMALL },
  );
  await insightPage.waitForFunction(
    (path) =>
      !window.foldgraph.state.sizes.has(path) &&
      Boolean(
        document.querySelector(".inspector__size-action[data-action='calculate-size']"),
      ),
    INSIGHT_SMALL,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(120);
  const watchedInvalidation = await insightPage.evaluate((path) => ({
    cached: window.foldgraph.state.sizes.has(path),
    summary:
      document.querySelector(".inspector__size-summary")?.textContent ?? null,
    button:
      document.querySelector(
        ".inspector__size-action[data-action='calculate-size']",
      )?.textContent ?? null,
  }), INSIGHT_SMALL);
  check(
    `${prefix}: RKS-154 fs-changed invalidates the cached folder size`,
    watchedInvalidation.cached === false &&
      watchedInvalidation.summary === null &&
      watchedInvalidation.button === "Calculate size",
    watchedInvalidation,
  );
  await insightPage.evaluate(() => {
    document
      .querySelector(".inspector__size-action[data-action='calculate-size']")
      ?.click();
  });
  await insightPage.waitForFunction(
    (path) =>
      window.foldgraph.state.sizes.has(path) &&
      document.querySelector(".inspector__size-summary")?.textContent ===
        "4 KB · 4 files",
    INSIGHT_SMALL,
    { timeout: 4000 },
  );
  const recalcCount = await insightPage.evaluate(
    () =>
      window.__TAURI_CALLS__.sizeCalls.filter(
        (call) => call.command === "tree_sizes",
      ).length,
  );
  check(
    `${prefix}: RKS-154 recalculating after invalidation runs a fresh job`,
    recalcCount === 2,
    recalcCount,
  );

  // Apply-plan mutation: trashing a file inside Small invalidates its cache.
  await insightPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${INSIGHT_SMALL}/alpha.dat`);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    `${INSIGHT_SMALL}/alpha.dat`,
    { timeout: 4000 },
  );
  await insightPage.evaluate(() =>
    window.__emit("menu-action", { id: "edit.trash" }),
  );
  await insightPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent?.includes("Trash"),
    undefined,
    { timeout: 4000 },
  );
  await insightPage.click('#sheet-footer button:has-text("Move to Trash")');
  await insightPage
    .waitForFunction(
      () =>
        document.getElementById("progress-layer")?.hidden !== false &&
        document.getElementById("sheet-layer")?.hidden !== false,
      undefined,
      { timeout: 8000 },
    )
    .catch(() => {});
  await insightPage.waitForFunction(
    (path) => !window.foldgraph.state.sizes.has(path),
    INSIGHT_SMALL,
    { timeout: 5000 },
  );
  await insightPage.waitForTimeout(250);
  const afterTrash = await insightPage.evaluate(
    ({ path, small }) => ({
      cached: window.foldgraph.state.sizes.has(small),
      fileExists: window.__FAKE__.exists(path),
      applies: window.__TAURI_CALLS__.applies.length,
    }),
    { path: `${INSIGHT_SMALL}/alpha.dat`, small: INSIGHT_SMALL },
  );
  check(
    `${prefix}: RKS-154 trashing a file invalidates its folder cache`,
    afterTrash.cached === false &&
      afterTrash.fileExists === false &&
      afterTrash.applies >= 1,
    afterTrash,
  );
  await insightPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, IR);
  await insightPage.waitForSelector(`.file-row[data-path="${INSIGHT_SMALL}"]`, {
    timeout: 4000,
  });
  await insightPage.waitForTimeout(120);
  await insightPage.evaluate((path) => {
    const header = document.querySelector(
      `.dir-group[data-path="${path}"] .dir-group__header`,
    );
    if (header) header.click();
    else document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, INSIGHT_SMALL);
  await insightPage.waitForFunction(
    () => document.querySelector(".inspector__name")?.textContent === "Small",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(150);
  const afterTrashInspector = await insightPage.evaluate(() => ({
    summary:
      document.querySelector(".inspector__size-summary")?.textContent ?? null,
    button:
      document.querySelector(
        ".inspector__size-action[data-action='calculate-size']",
      )?.textContent ?? null,
  }));
  check(
    `${prefix}: RKS-154 selecting the mutated folder offers a fresh calculation`,
    afterTrashInspector.summary === null &&
      afterTrashInspector.button === "Calculate size",
    afterTrashInspector,
  );
  await insightPage.evaluate(() => {
    document
      .querySelector(".inspector__size-action[data-action='calculate-size']")
      ?.click();
  });
  await insightPage.waitForFunction(
    () =>
      document.querySelector(".inspector__size-summary")?.textContent ===
      "3 KB · 3 files",
    undefined,
    { timeout: 4000 },
  );
  const smallAfterTrash = await insightPage.evaluate(
    () =>
      document.querySelector(".inspector__size-summary")?.textContent ?? null,
  );
  check(
    `${prefix}: RKS-154 recalculation reflects the trashed file`,
    smallAfterTrash === "3 KB · 3 files",
    smallAfterTrash,
  );

  // Progress updates stay in place: the focused Cancel button keeps its DOM
  // identity and a real pointer click cancels the active tree_sizes job.
  await insightPage.evaluate(() => window.__FAKE__.deferNextSizeJob());
  await insightPage.click(
    ".inspector__size-action[data-action='calculate-size']",
  );
  await insightPage.waitForFunction(
    () =>
      document
        .querySelector(".inspector__size-progress")
        ?.textContent?.startsWith("Calculating…"),
    undefined,
    { timeout: 3000 },
  );
  const inspectorCancelJobId = await insightPage.evaluate(() => {
    const button = document.querySelector(
      ".inspector__size-action[data-action='cancel-size']",
    );
    button?.focus();
    window.__INSPECTOR_CANCEL_NODE__ = button;
    return (
      window.__TAURI_CALLS__.sizeCalls
        .filter((call) => call.command === "tree_sizes")
        .at(-1)?.args?.jobId ?? null
    );
  });
  await insightPage.evaluate(() => window.__FAKE__.emitSizeProgress(3, 1024));
  await insightPage.waitForFunction(
    () =>
      document
        .querySelector(".inspector__size-progress")
        ?.textContent?.includes("3 items"),
    undefined,
    { timeout: 3000 },
  );
  const inspectorCancelFocus = await insightPage.evaluate(() => {
    const line = document.querySelector(".inspector__size-progress");
    const button = document.querySelector(
      ".inspector__size-action[data-action='cancel-size']",
    );
    return {
      focused: document.activeElement === button,
      sameNode: button !== null && button === window.__INSPECTOR_CANCEL_NODE__,
      action: document.activeElement?.dataset?.action ?? null,
      role: line?.getAttribute("role") ?? null,
      live: line?.getAttribute("aria-live") ?? null,
      progress: line?.textContent ?? "",
    };
  });
  await insightPage.click(".inspector__size-action[data-action='cancel-size']");
  await insightPage.waitForFunction(
    () =>
      !document.querySelector(".inspector__size-progress") &&
      document.querySelector(
        ".inspector__size-action[data-action='calculate-size']",
      )?.textContent === "Recalculate size",
    undefined,
    { timeout: 3000 },
  );
  const inspectorCancelled = await insightPage.evaluate(() => ({
    cancelCall:
      window.__TAURI_CALLS__.sizeCalls
        .filter((call) => call.command === "cancel_size_job")
        .at(-1)?.args?.jobId ?? null,
    summary:
      document.querySelector(".inspector__size-summary")?.textContent ?? null,
    progressGone: !document.querySelector(".inspector__size-progress"),
  }));
  check(
    `${prefix}: RKS-154 size-progress keeps inspector Cancel focused and pointer click cancels the job`,
    inspectorCancelJobId !== null &&
      inspectorCancelFocus.focused === true &&
      inspectorCancelFocus.sameNode === true &&
      inspectorCancelFocus.action === "cancel-size" &&
      inspectorCancelFocus.role === "status" &&
      inspectorCancelFocus.live === "polite" &&
      inspectorCancelFocus.progress === "Calculating… 1 KB · 3 items" &&
      inspectorCancelled.cancelCall === inspectorCancelJobId &&
      inspectorCancelled.progressGone === true &&
      inspectorCancelled.summary === "3 KB · 3 files",
    { inspectorCancelJobId, inspectorCancelFocus, inspectorCancelled },
  );

  // Heavy folder warning keeps Load all and adds Calculate size (includeHeavy).
  const heavyListsBefore = await insightPage.evaluate(
    (path) =>
      window.__TAURI_CALLS__.lists.filter((call) => call.dir === path).length,
    INSIGHT_HEAVY,
  );
  await insightPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, INSIGHT_HEAVY);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    INSIGHT_HEAVY,
    { timeout: 4000 },
  );
  await insightPage.waitForSelector(
    `.dir-group[data-path="${INSIGHT_HEAVY}"] .group-note--heavy`,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(200);
  const heavyNote = await insightPage.evaluate((path) => {
    const note = document.querySelector(
      `.dir-group[data-path="${path}"] .group-note--heavy`,
    );
    return {
      actions: [...(note?.querySelectorAll(".group-note__action") ?? [])].map(
        (button) => button.textContent,
      ),
      firstAction:
        note?.querySelector(".group-note__action")?.textContent ?? null,
      calc: note?.querySelector(".group-note__calc")?.textContent ?? null,
      fits: note ? note.scrollHeight <= note.clientHeight + 1 : false,
      lists: window.__TAURI_CALLS__.lists.filter((call) => call.dir === path)
        .length,
    };
  }, INSIGHT_HEAVY);
  check(
    `${prefix}: RKS-154 heavy warning keeps Load all and adds Calculate size`,
    heavyNote.firstAction === "Load all" &&
      heavyNote.calc === "Calculate size" &&
      heavyNote.actions.includes("Load all") &&
      heavyNote.lists === heavyListsBefore &&
      heavyNote.fits === true,
    heavyNote,
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeDelay(0));
  await insightPage.evaluate((path) => {
    document
      .querySelector(`.dir-group[data-path="${path}"] .group-note__calc`)
      ?.click();
  }, INSIGHT_HEAVY);
  await insightPage.waitForFunction(
    (path) => window.foldgraph.state.sizes.has(path),
    INSIGHT_HEAVY,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(180);
  const heavyCalc = await insightPage.evaluate((path) => {
    const treeCalls = window.__TAURI_CALLS__.sizeCalls.filter(
      (call) => call.command === "tree_sizes",
    );
    const latest = treeCalls.at(-1)?.args ?? null;
    const card = document.querySelector(`.dir-group[data-path="${path}"]`);
    const note = card?.querySelector(".group-note--heavy");
    return {
      args: latest,
      lists: window.__TAURI_CALLS__.lists.filter((call) => call.dir === path)
        .length,
      summary:
        document.querySelector(".inspector__size-summary")?.textContent ?? null,
      cardSize: card?.querySelector(".dir-group__size")?.textContent ?? null,
      noteStill: Boolean(note),
      loadAll: note?.querySelector(".group-note__action")?.textContent ?? null,
    };
  }, INSIGHT_HEAVY);
  check(
    `${prefix}: RKS-154 heavy Calculate size sends includeHeavy without listing`,
    heavyCalc.args?.includeHeavy === true &&
      JSON.stringify(heavyCalc.args?.paths) ===
        JSON.stringify([INSIGHT_HEAVY]) &&
      heavyCalc.lists === heavyListsBefore &&
      heavyCalc.summary === "768 B · 12 files" &&
      heavyCalc.cardSize?.includes("768 B") &&
      heavyCalc.noteStill === true &&
      heavyCalc.loadAll === "Load all",
    heavyCalc,
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeDelay(80));

  // Sorting: Size asc/desc, unknown folders last with ?, persistence, order.
  const readRootOrder = (page) =>
    page.evaluate((root) => {
      const group = document.querySelector(`.dir-group[data-path="${root}"]`);
      return [...(group?.querySelectorAll(":scope > .dir-group__body > .file-row") ?? [])].map(
        (row) => row.dataset.path,
      );
    }, IR);
  await insightPage.selectOption("#sort-field", "size");
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortBy === "size",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(220);
  const sizeAsc = await insightPage.evaluate(
    ({ path, smallPath, heavyPath }) => {
      const unknown = document.querySelector(
        `.dir-group[data-path="${path}"] .dir-group__size-unknown`,
      );
      const small = document.querySelector(
        `.dir-group[data-path="${smallPath}"] .dir-group__size`,
      );
      return {
        unknown: unknown?.textContent ?? null,
        unknownAria: unknown?.getAttribute("aria-label") ?? null,
        smallSize: small?.textContent ?? null,
        selected: window.foldgraph.state.selected,
        expandedSmall: window.foldgraph.state.expanded.has(smallPath),
        expandedHeavy: window.foldgraph.state.expanded.has(heavyPath),
      };
    },
    { path: `${IR}/Empty`, smallPath: INSIGHT_SMALL, heavyPath: INSIGHT_HEAVY },
  );
  const sizeAscOrder = await readRootOrder(insightPage);
  check(
    `${prefix}: RKS-154 sort by Size orders known sizes ascending and unknown folders last with ?`,
    JSON.stringify(sizeAscOrder) ===
      JSON.stringify([
        INSIGHT_HEAVY,
        `${IR}/notes.md`,
        INSIGHT_SMALL,
        `${IR}/Empty`,
        `${IR}/Locked`,
        INSIGHT_MEDIA,
      ]) &&
      sizeAsc.unknown === "?" &&
      sizeAsc.unknownAria === "size not calculated" &&
      sizeAsc.smallSize?.includes("3 KB") &&
      sizeAsc.selected === INSIGHT_HEAVY &&
      sizeAsc.expandedSmall === true &&
      sizeAsc.expandedHeavy === true,
    { order: sizeAscOrder, sizeAsc },
  );
  await insightPage.click("#btn-sort-dir");
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortDir === "desc",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(220);
  const sizeDescOrder = await readRootOrder(insightPage);
  check(
    `${prefix}: RKS-154 size descending keeps unknown folders last, never as zero`,
    JSON.stringify(sizeDescOrder) ===
      JSON.stringify([
        INSIGHT_SMALL,
        `${IR}/notes.md`,
        INSIGHT_HEAVY,
        `${IR}/Empty`,
        `${IR}/Locked`,
        INSIGHT_MEDIA,
      ]),
    sizeDescOrder,
  );

  // Persist Size desc across reload (fresh session clears the size cache).
  await insightPage.reload();
  await insightPage.waitForSelector(`.file-row[data-path="${IR}/Empty"]`, {
    timeout: 15000,
  });
  await insightPage.waitForFunction(
    () =>
      window.foldgraph.state.settings.sortBy === "size" &&
      window.foldgraph.state.settings.sortDir === "desc",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(250);
  const persistedSort = await insightPage.evaluate((root) => {
    const group = document.querySelector(`.dir-group[data-path="${root}"]`);
    return {
      sortBy: window.foldgraph.state.settings.sortBy,
      sortDir: window.foldgraph.state.settings.sortDir,
      select: document.getElementById("sort-field")?.value ?? null,
      selectDisabled: document.getElementById("sort-field")?.disabled ?? null,
      pressed: document
        .getElementById("btn-sort-dir")
        ?.getAttribute("aria-pressed"),
      sizes: window.foldgraph.state.sizes.size,
      more: group?.querySelector(".group-more")?.textContent ?? null,
      rows: [...(group?.querySelectorAll(":scope > .dir-group__body > .file-row") ?? [])].map(
        (row) => row.dataset.path,
      ),
    };
  }, IR);
  check(
    `${prefix}: RKS-154 sort preferences persist across reload and keep +N counts`,
    persistedSort.sortBy === "size" &&
      persistedSort.sortDir === "desc" &&
      persistedSort.select === "size" &&
      persistedSort.selectDisabled === false &&
      persistedSort.pressed === "true" &&
      persistedSort.sizes === 0 &&
      persistedSort.more === "+1 more" &&
      JSON.stringify(persistedSort.rows) ===
        JSON.stringify([
          `${IR}/notes.md`,
          `${IR}/Empty`,
          `${IR}/Locked`,
          INSIGHT_MEDIA,
          INSIGHT_HEAVY,
        ]),
    persistedSort,
  );

  // Reveal root rows so every sibling is present for Modified/Kind checks.
  await insightPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .group-more`)
      ?.click();
  }, IR);
  await insightPage.waitForTimeout(220);
  await insightPage.selectOption("#sort-field", "modified");
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortBy === "modified",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.click("#btn-sort-dir"); // desc -> asc
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortDir === "asc",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(220);
  const modifiedAsc = await readRootOrder(insightPage);
  check(
    `${prefix}: RKS-154 sort by Modified orders timestamps ascending`,
    JSON.stringify(modifiedAsc) ===
      JSON.stringify([
        `${IR}/Empty`,
        INSIGHT_HEAVY,
        INSIGHT_MEDIA,
        `${IR}/Locked`,
        `${IR}/notes.md`,
        INSIGHT_SMALL,
      ]),
    modifiedAsc,
  );
  await insightPage.click("#btn-sort-dir");
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortDir === "desc",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(220);
  const modifiedDesc = await readRootOrder(insightPage);
  check(
    `${prefix}: RKS-154 sort direction reverses Modified order`,
    JSON.stringify(modifiedDesc) ===
      JSON.stringify([
        INSIGHT_SMALL,
        `${IR}/notes.md`,
        `${IR}/Locked`,
        INSIGHT_MEDIA,
        INSIGHT_HEAVY,
        `${IR}/Empty`,
      ]),
    modifiedDesc,
  );

  await insightPage.selectOption("#sort-field", "kind");
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortBy === "kind",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.click("#btn-sort-dir"); // desc -> asc
  await insightPage.waitForFunction(
    () => window.foldgraph.state.settings.sortDir === "asc",
    undefined,
    { timeout: 4000 },
  );
  await insightPage.waitForTimeout(220);
  const kindAsc = await readRootOrder(insightPage);
  check(
    `${prefix}: RKS-154 sort by Kind orders folders before Markdown with name tiebreaks`,
    JSON.stringify(kindAsc) ===
      JSON.stringify([
        `${IR}/Empty`,
        `${IR}/Locked`,
        INSIGHT_MEDIA,
        INSIGHT_HEAVY,
        INSIGHT_SMALL,
        `${IR}/notes.md`,
      ]),
    kindAsc,
  );

  // View menu sort items share one setSort path and sync MenuState.
  await insightPage.evaluate(() =>
    window.__emit("menu-action", { id: "view.sortSize" }),
  );
  await insightPage.waitForFunction(
    () =>
      window.foldgraph.state.settings.sortBy === "size" &&
      window.__TAURI_CALLS__.menuStates.at(-1)?.sortBy === "size",
    undefined,
    { timeout: 4000 },
  );
  const menuSortSize = await insightPage.evaluate(() => ({
    sortBy: window.foldgraph.state.settings.sortBy,
    sortDir: window.foldgraph.state.settings.sortDir,
    menuState: window.__TAURI_CALLS__.menuStates.at(-1) ?? null,
  }));
  await insightPage.evaluate(() =>
    window.__emit("menu-action", { id: "view.sortDescending" }),
  );
  await insightPage.waitForFunction(
    () =>
      window.foldgraph.state.settings.sortDir === "desc" &&
      window.__TAURI_CALLS__.menuStates.at(-1)?.sortDir === "desc",
    undefined,
    { timeout: 4000 },
  );
  const menuSortDir = await insightPage.evaluate(
    () => window.__TAURI_CALLS__.menuStates.at(-1)?.sortDir ?? null,
  );
  await insightPage.evaluate(() =>
    window.__emit("menu-action", { id: "view.sortName" }),
  );
  await insightPage.waitForFunction(
    () =>
      window.foldgraph.state.settings.sortBy === "name" &&
      window.__TAURI_CALLS__.menuStates.at(-1)?.sortBy === "name",
    undefined,
    { timeout: 4000 },
  );
  const menuSortName = await insightPage.evaluate(
    () => window.__TAURI_CALLS__.menuStates.at(-1)?.sortBy ?? null,
  );
  check(
    `${prefix}: RKS-154 View menu sort actions persist and sync check state`,
    menuSortSize.sortBy === "size" &&
      menuSortSize.sortDir === "asc" &&
      menuSortSize.menuState?.sortBy === "size" &&
      menuSortSize.menuState?.sortDir === "asc" &&
      menuSortDir === "desc" &&
      menuSortName === "name",
    { menuSortSize, menuSortDir, menuSortName },
  );

  // Largest in this tree: deferred scan, flags, top 10, Show all, reveal.
  const beforeLargestTotal = await insightPage.evaluate(
    () => Boolean(document.querySelector(".sidebar-footer__total")),
  );
  await insightPage.evaluate(() => window.__FAKE__.deferNextSizeJob());
  await insightPage.click("#btn-largest");
  await insightPage.waitForFunction(
    () =>
      document.getElementById("largest-panel")?.hidden === false &&
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.startsWith("Scanning…"),
    undefined,
    { timeout: 4000 },
  );
  const largestRunning = await insightPage.evaluate(() => {
    const calls = window.__TAURI_CALLS__.sizeCalls.filter(
      (call) => call.command === "largest_items",
    );
    return {
      args: calls.at(-1)?.args ?? null,
      progress:
        document.querySelector(".largest-panel__progress")?.textContent ?? "",
      cancel: Boolean(
        document.querySelector(
          ".largest-panel__action[data-action='cancel-largest']",
        ),
      ),
      pressed: document
        .getElementById("btn-largest")
        ?.getAttribute("aria-pressed"),
    };
  });
  check(
    `${prefix}: RKS-154 Largest opens a bounded scan with progress and Cancel`,
    beforeLargestTotal === false &&
      largestRunning.progress.startsWith("Scanning…") &&
      largestRunning.cancel === true &&
      largestRunning.pressed === "true" &&
      largestRunning.args?.path === IR &&
      largestRunning.args?.limit === 100 &&
      largestRunning.args?.maxNodes === 250000 &&
      largestRunning.args?.maxDepth === 64 &&
      largestRunning.args?.includeHeavy === false &&
      typeof largestRunning.args?.jobId === "string",
    { beforeLargestTotal, largestRunning },
  );
  await insightPage.evaluate(() =>
    window.__FAKE__.emitSizeProgress(500, 2_147_483_648),
  );
  await insightPage.waitForFunction(
    () =>
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.includes("2 GB") &&
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.includes("500 items"),
    undefined,
    { timeout: 3000 },
  );
  const largestProgress = await insightPage.evaluate(
    () => document.querySelector(".largest-panel__progress")?.textContent ?? "",
  );
  check(
    `${prefix}: RKS-154 largest scan streams size-progress`,
    largestProgress === "Scanning… 2 GB · 500 items",
    largestProgress,
  );
  await insightPage.evaluate(() => window.__FAKE__.completeDeferredSizeJob());
  await insightPage.waitForFunction(
    () =>
      document.querySelectorAll(".largest-panel__entry").length === 10 &&
      document.querySelector(".largest-panel__total")?.textContent?.startsWith(
        "Total:",
      ),
    undefined,
    { timeout: 8000 },
  );
  await insightPage.waitForTimeout(250);
  const largestDone = await insightPage.evaluate((root) => {
    const entries = [
      ...document.querySelectorAll(".largest-panel__entry"),
    ].map((entry) => ({
      path: entry.dataset.path,
      name: entry.querySelector(".largest-panel__entry-name")?.textContent,
      value: entry.querySelector(".largest-panel__entry-value")?.textContent,
      width: entry.querySelector(".largest-panel__bar-fill")?.style?.width,
    }));
    const rootCardSize = document
      .querySelector(`.dir-group[data-path="${root}"] .dir-group__size`)
      ?.textContent;
    const cached = window.foldgraph.state.sizes.get(root);
    return {
      total: document.querySelector(".largest-panel__total")?.textContent,
      flags: [...document.querySelectorAll(".largest-panel__flag")].map(
        (flag) => flag.textContent,
      ),
      entries,
      footer: document.querySelector(".sidebar-footer__total")?.textContent,
      footerTitle:
        document.querySelector(".sidebar-footer__total")?.title ?? null,
      rootCardSize: rootCardSize ?? null,
      cached,
      showAll:
        document.querySelector(".largest-panel__more")?.textContent ?? null,
    };
  }, IR);
  const expectedTop = [
    INSIGHT_MEDIA,
    INSIGHT_ALBUM_ONE,
    INSIGHT_FEATURE,
    INSIGHT_HERO,
    `${INSIGHT_MEDIA}/Album-02`,
    `${INSIGHT_MEDIA}/Album-03`,
    `${INSIGHT_MEDIA}/Album-04`,
    `${INSIGHT_MEDIA}/Album-05`,
    `${INSIGHT_MEDIA}/Album-06`,
    `${INSIGHT_MEDIA}/Album-07`,
  ];
  check(
    `${prefix}: RKS-154 Largest lists the top 10 with bars, percentages, flags, and footer total`,
    largestDone.total === "Total: 4.2 GB · 1,226 items" &&
      largestDone.flags.includes("1 item unreadable") &&
      largestDone.flags.includes("heavy folders skipped") &&
      JSON.stringify(largestDone.entries.map((entry) => entry.path)) ===
        JSON.stringify(expectedTop) &&
      largestDone.entries.every(
        (entry) =>
          /%$/.test(entry.value ?? "") &&
          typeof entry.width === "string" &&
          entry.width.endsWith("%"),
      ) &&
      largestDone.showAll === "Show all" &&
      largestDone.footer === "Total: 4.2 GB · 1,226 items · partial" &&
      largestDone.footerTitle?.includes("1 item unreadable") &&
      largestDone.footerTitle?.includes("heavy folders skipped") &&
      largestDone.rootCardSize?.includes("4.2 GB") &&
      largestDone.cached?.bytes === 4_509_721_805 &&
      largestDone.cached?.partial === true &&
      largestDone.cached?.skippedHeavy === true,
    largestDone,
  );

  await insightPage.click(".largest-panel__more");
  await insightPage.waitForFunction(
    () =>
      document.querySelectorAll(".largest-panel__entry").length === 100 &&
      document.querySelector(".largest-panel__more")?.textContent ===
        "Show top 10",
    undefined,
    { timeout: 4000 },
  );
  const showAllState = await insightPage.evaluate(() => ({
    count: document.querySelectorAll(".largest-panel__entry").length,
    expanded: document
      .querySelector(".largest-panel__more")
      ?.getAttribute("aria-expanded"),
  }));
  await insightPage.click(".largest-panel__more");
  await insightPage.waitForFunction(
    () =>
      document.querySelectorAll(".largest-panel__entry").length === 10 &&
      document.querySelector(".largest-panel__more")?.textContent ===
        "Show all",
    undefined,
    { timeout: 4000 },
  );
  const showTopState = await insightPage.evaluate(() => ({
    count: document.querySelectorAll(".largest-panel__entry").length,
    expanded: document
      .querySelector(".largest-panel__more")
      ?.getAttribute("aria-expanded"),
  }));
  check(
    `${prefix}: RKS-154 Show all expands the top 100 list and toggles back`,
    showAllState.count === 100 &&
      showAllState.expanded === "true" &&
      showTopState.count === 10 &&
      showTopState.expanded === "false",
    { showAllState, showTopState },
  );

  await insightPage.evaluate((path) => {
    document
      .querySelector(`.largest-panel__entry[data-path="${path}"]`)
      ?.click();
  }, INSIGHT_HERO);
  await insightPage.waitForFunction(
    (path) =>
      window.foldgraph.state.selected === path &&
      Boolean(document.querySelector(`.file-row[data-path="${path}"]`)),
    INSIGHT_HERO,
    { timeout: 8000 },
  );
  await insightPage.waitForTimeout(300);
  const revealed = await insightPage.evaluate(
    ({ path, media, album, feature }) => ({
      selected: window.foldgraph.state.selected,
      selectedRow: document
        .querySelector(`.file-row[data-path="${path}"]`)
        ?.classList.contains("is-primary"),
      mediaCard: Boolean(
        document.querySelector(`.dir-group[data-path="${media}"]`),
      ),
      albumCard: Boolean(
        document.querySelector(`.dir-group[data-path="${album}"]`),
      ),
      featureCard: Boolean(
        document.querySelector(`.dir-group[data-path="${feature}"]`),
      ),
      loaded: [media, album, feature].every(
        (dir) => window.foldgraph.state.listings.get(dir)?.loaded === true,
      ),
      panelOpen: document.getElementById("largest-panel")?.hidden === false,
    }),
    {
      path: INSIGHT_HERO,
      media: INSIGHT_MEDIA,
      album: INSIGHT_ALBUM_ONE,
      feature: INSIGHT_FEATURE,
    },
  );
  check(
    `${prefix}: RKS-154 clicking a largest entry reveals and selects the deep card`,
    revealed.selected === INSIGHT_HERO &&
      revealed.selectedRow === true &&
      revealed.mediaCard &&
      revealed.albumCard &&
      revealed.featureCard &&
      revealed.loaded &&
      revealed.panelOpen,
    revealed,
  );

  // Cancel stops promptly and records cancel_size_job; Scan again + capped flag.
  await insightPage.click("#btn-close-largest");
  await insightPage.waitForFunction(
    () => document.getElementById("largest-panel")?.hidden === true,
    undefined,
    { timeout: 3000 },
  );
  await insightPage.evaluate(() => window.__FAKE__.deferNextSizeJob());
  await insightPage.click("#btn-largest");
  await insightPage.waitForFunction(
    () =>
      document.getElementById("largest-panel")?.hidden === false &&
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.startsWith("Scanning…"),
    undefined,
    { timeout: 3000 },
  );
  const cancelJobId = await insightPage.evaluate(() => {
    const button = document.querySelector(
      ".largest-panel__action[data-action='cancel-largest']",
    );
    button?.focus();
    window.__LARGEST_CANCEL_NODE__ = button;
    return (
      window.__TAURI_CALLS__.sizeCalls
        .filter((call) => call.command === "largest_items")
        .at(-1)?.args?.jobId ?? null
    );
  });
  await insightPage.evaluate(() =>
    window.__FAKE__.emitSizeProgress(420, 1_073_741_824),
  );
  await insightPage.waitForFunction(
    () =>
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.includes("420 items"),
    undefined,
    { timeout: 3000 },
  );
  const largestCancelFocus = await insightPage.evaluate(() => {
    const line = document.querySelector(".largest-panel__progress");
    const button = document.querySelector(
      ".largest-panel__action[data-action='cancel-largest']",
    );
    return {
      focused: document.activeElement === button,
      sameNode: button !== null && button === window.__LARGEST_CANCEL_NODE__,
      action: document.activeElement?.dataset?.action ?? null,
      role: line?.getAttribute("role") ?? null,
      live: line?.getAttribute("aria-live") ?? null,
      progress: line?.textContent ?? "",
    };
  });
  await insightPage.click(
    ".largest-panel__action[data-action='cancel-largest']",
  );
  await insightPage.waitForFunction(
    () =>
      document.querySelector(".largest-panel__cancelled")?.textContent ===
        "Cancelled" &&
      document.querySelector(".largest-panel__action[data-action='scan-again']")
        ?.textContent === "Scan again",
    undefined,
    { timeout: 1500 },
  );
  const cancelledScan = await insightPage.evaluate(() => ({
    cancelCall: window.__TAURI_CALLS__.sizeCalls
      .filter((call) => call.command === "cancel_size_job")
      .at(-1)?.args?.jobId ?? null,
    status: document.querySelector(".largest-panel__cancelled")?.textContent,
  }));
  check(
    `${prefix}: RKS-154 largest Cancel keeps focus across progress and pointer click cancels the job`,
    cancelJobId !== null &&
      largestCancelFocus.focused === true &&
      largestCancelFocus.sameNode === true &&
      largestCancelFocus.action === "cancel-largest" &&
      largestCancelFocus.role === "status" &&
      largestCancelFocus.live === "polite" &&
      largestCancelFocus.progress === "Scanning… 1 GB · 420 items" &&
      cancelledScan.cancelCall === cancelJobId &&
      cancelledScan.status === "Cancelled",
    { cancelJobId, largestCancelFocus, cancelledScan },
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeDelay(80));
  await insightPage.evaluate(() =>
    window.__FAKE__.setSizeFlags({ capped: true }),
  );
  await insightPage.click(
    ".largest-panel__action[data-action='scan-again']",
  );
  await insightPage.waitForFunction(
    () =>
      document.querySelectorAll(".largest-panel__entry").length === 10 &&
      [...document.querySelectorAll(".largest-panel__flag")].some((flag) =>
        flag.textContent.includes("stopped at the 250,000-item / 64-level limit"),
      ),
    undefined,
    { timeout: 8000 },
  );
  const cappedFlags = await insightPage.evaluate(() => [
    ...document.querySelectorAll(".largest-panel__flag"),
  ].map((flag) => flag.textContent));
  check(
    `${prefix}: RKS-154 largest scan labels capped scans explicitly`,
    cappedFlags.includes("stopped at the 250,000-item / 64-level limit") &&
      cappedFlags.includes("1 item unreadable") &&
      cappedFlags.includes("heavy folders skipped"),
    cappedFlags,
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeFlags(null));

  // Root change closes the panel and cancels a running job.
  await insightPage.evaluate((path) => {
    document
      .querySelector(`.sidebar-recent .sidebar-item[title="${path}"]`)
      ?.click();
  }, IOR);
  await insightPage.waitForFunction(
    (rootId) =>
      window.foldgraph.state.root?.rootId === rootId &&
      document.getElementById("largest-panel")?.hidden === true,
    OTHER_INSIGHT_ROOT.rootId,
    { timeout: 8000 },
  );
  await insightPage.waitForTimeout(250);
  const otherRoot = await insightPage.evaluate(() => ({
    rootId: window.foldgraph.state.root?.rootId ?? null,
    panelHidden: document.getElementById("largest-panel")?.hidden ?? null,
    sizes: window.foldgraph.state.sizes.size,
    hasTotal: Boolean(document.querySelector(".sidebar-footer__total")),
  }));
  check(
    `${prefix}: RKS-154 root change clears sizes and closes the largest panel`,
    otherRoot.rootId === OTHER_INSIGHT_ROOT.rootId &&
      otherRoot.panelHidden === true &&
      otherRoot.sizes === 0 &&
      otherRoot.hasTotal === false,
    otherRoot,
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeDelay(3000));
  await insightPage.click("#btn-largest");
  await insightPage.waitForFunction(
    () =>
      document.getElementById("largest-panel")?.hidden === false &&
      document
        .querySelector(".largest-panel__progress")
        ?.textContent?.startsWith("Scanning…"),
    undefined,
    { timeout: 3000 },
  );
  const switchedCancelJobId = await insightPage.evaluate(
    () =>
      window.__TAURI_CALLS__.sizeCalls
        .filter((call) => call.command === "largest_items")
        .at(-1)?.args?.jobId ?? null,
  );
  await insightPage.evaluate((path) => {
    document
      .querySelector(`.sidebar-recent .sidebar-item[title="${path}"]`)
      ?.click();
  }, IR);
  await insightPage.waitForFunction(
    (rootId) =>
      window.foldgraph.state.root?.rootId === rootId &&
      document.getElementById("largest-panel")?.hidden === true,
    INSIGHT_ROOT.rootId,
    { timeout: 8000 },
  );
  const switchedCancel = await insightPage.evaluate(() => ({
    cancelCall: window.__TAURI_CALLS__.sizeCalls
      .filter((call) => call.command === "cancel_size_job")
      .at(-1)?.args?.jobId ?? null,
    panelHidden: document.getElementById("largest-panel")?.hidden ?? null,
  }));
  check(
    `${prefix}: RKS-154 switching roots cancels a running largest scan`,
    switchedCancelJobId !== null &&
      switchedCancel.cancelCall === switchedCancelJobId &&
      switchedCancel.panelHidden === true,
    { switchedCancelJobId, switchedCancel },
  );
  await insightPage.evaluate(() => window.__FAKE__.setSizeDelay(80));
  await insightPage.close();

  if (RECORDING_DIR && deviceScaleFactor === 1) {
    fs.mkdirSync(RECORDING_DIR, { recursive: true });
    const recordContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor,
      recordVideo: {
        dir: RECORDING_DIR,
        size: { width: 1280, height: 800 },
      },
    });
    const recordPage = await recordContext.newPage();
    await recordPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
    await recordPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
    await recordPage.waitForSelector(`.file-row[data-path="${R}/Work"]`, {
      timeout: 15000,
    });
    await recordPage.waitForTimeout(400);
    for (const path of [
      `${R}/Work`,
      `${R}/Work/Deep`,
      `${R}/Work/Deep/Level2`,
    ]) {
      await recordPage.evaluate((target) => {
        document.querySelector(`.file-row[data-path="${target}"]`)?.click();
      }, path);
      await recordPage.waitForSelector(`.dir-group[data-path="${path}"]`, {
        timeout: 5000,
      });
      await recordPage.waitForTimeout(120);
    }
    await recordPage.waitForSelector(`.file-row[data-path="${DEEP_TARGET}"]`, {
      timeout: 5000,
    });
    await recordPage.evaluate((path) => {
      document
        .querySelector(`.dir-group[data-path="${path}"] .dir-group__fold`)
        ?.click();
    }, `${R}/Work`);
    await recordPage.waitForFunction(
      (target) => !document.querySelector(`.file-row[data-path="${target}"]`),
      DEEP_TARGET,
      { timeout: 3000 },
    );
    await recordPage.evaluate(() => window.foldgraph.graph.fit());
    await recordPage.waitForTimeout(500);
    await recordPage.keyboard.press("Meta+k");
    await recordPage.waitForFunction(
      () => document.getElementById("palette-layer")?.hidden === false,
      undefined,
      { timeout: 3000 },
    );
    await recordPage.waitForTimeout(250);
    await recordPage.keyboard.type("target", { delay: 55 });
    await recordPage.waitForTimeout(350);
    await recordPage.keyboard.press("Enter");
    await recordPage.waitForFunction(
      (target) => window.foldgraph.state.selected === target,
      DEEP_TARGET,
      { timeout: 5000 },
    );
    await recordPage.waitForTimeout(800);
    await recordPage.keyboard.press("Meta+Shift+m");
    await recordPage.waitForFunction(
      () => document.getElementById("minimap")?.hidden === false,
      undefined,
      { timeout: 3000 },
    );
    await recordPage.waitForTimeout(350);
    const recCanvas = await recordPage.evaluate(() => {
      const rect = document
        .getElementById("minimap-canvas")
        .getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        width: rect.width,
        height: rect.height,
      };
    });
    await recordPage.mouse.move(
      recCanvas.left + recCanvas.width * 0.3,
      recCanvas.top + recCanvas.height * 0.5,
    );
    await recordPage.mouse.down();
    await recordPage.mouse.move(
      recCanvas.left + recCanvas.width * 0.7,
      recCanvas.top + recCanvas.height * 0.55,
      { steps: 12 },
    );
    await recordPage.mouse.up();
    await recordPage.waitForTimeout(700);
    const video = recordPage.video();
    await recordPage.close();
    await recordContext.close();
    const rawPath = await video.path();
    const targetPath = path.join(
      RECORDING_DIR,
      "rks-152-palette-reveal-minimap-drag.webm",
    );
    fs.copyFileSync(rawPath, targetPath);
    try {
      fs.unlinkSync(rawPath);
    } catch {
      // The raw recording is optional cleanup.
    }
    console.log(`Recorded navigation demo: ${targetPath}`);

    // RKS-154 recording: calculate size -> sort by size -> largest items.
    const insightContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor,
      recordVideo: {
        dir: RECORDING_DIR,
        size: { width: 1280, height: 800 },
      },
    });
    const insightRecordPage = await insightContext.newPage();
    await insightRecordPage.addInitScript(installStub, {
      fixture: INSIGHT_FIXTURE,
      ROOT: INSIGHT_ROOT,
    });
    await insightRecordPage.goto(
      `http://127.0.0.1:${port}/index.html?defaults=1`,
    );
    await insightRecordPage.waitForSelector(
      `.file-row[data-path="${IR}/Empty"]`,
      { timeout: 15000 },
    );
    await insightRecordPage.waitForTimeout(400);
    await insightRecordPage.evaluate((root) => {
      document
        .querySelector(`.dir-group[data-path="${root}"] .group-more`)
        ?.click();
    }, IR);
    await insightRecordPage.waitForSelector(
      `.file-row[data-path="${INSIGHT_SMALL}"]`,
      { timeout: 5000 },
    );
    await insightRecordPage.evaluate((path) => {
      document.querySelector(`.file-row[data-path="${path}"]`)?.click();
    }, INSIGHT_SMALL);
    await insightRecordPage.waitForFunction(
      (path) => window.foldgraph.state.selected === path,
      INSIGHT_SMALL,
      { timeout: 5000 },
    );
    await insightRecordPage.evaluate(() => {
      if (document.getElementById("app")?.dataset.inspector !== "open") {
        document.getElementById("btn-inspector")?.click();
      }
      window.__FAKE__.setSizeDelay(900);
    });
    await insightRecordPage.waitForSelector(
      ".inspector__size-action[data-action='calculate-size']",
      { timeout: 3000 },
    );
    await insightRecordPage.waitForTimeout(350);
    await insightRecordPage.click(
      ".inspector__size-action[data-action='calculate-size']",
    );
    await insightRecordPage.waitForFunction(
      () =>
        document.querySelector(".inspector__size-summary")?.textContent ===
        "4 KB · 4 files",
      undefined,
      { timeout: 5000 },
    );
    await insightRecordPage.waitForTimeout(450);
    await insightRecordPage.selectOption("#sort-field", "size");
    await insightRecordPage.waitForFunction(
      () => window.foldgraph.state.settings.sortBy === "size",
      undefined,
      { timeout: 3000 },
    );
    await insightRecordPage.waitForTimeout(450);
    await insightRecordPage.click("#btn-sort-dir");
    await insightRecordPage.waitForFunction(
      () => window.foldgraph.state.settings.sortDir === "desc",
      undefined,
      { timeout: 3000 },
    );
    await insightRecordPage.waitForTimeout(500);
    await insightRecordPage.evaluate(() => window.__FAKE__.setSizeDelay(700));
    await insightRecordPage.click("#btn-largest");
    await insightRecordPage.waitForFunction(
      () => document.querySelectorAll(".largest-panel__entry").length === 10,
      undefined,
      { timeout: 8000 },
    );
    await insightRecordPage.waitForTimeout(900);
    const insightVideo = insightRecordPage.video();
    await insightRecordPage.close();
    await insightContext.close();
    const insightRaw = await insightVideo.path();
    const insightTarget = path.join(
      RECORDING_DIR,
      "rks-154-calculate-sort-largest.webm",
    );
    fs.copyFileSync(insightRaw, insightTarget);
    try {
      fs.unlinkSync(insightRaw);
    } catch {
      // The raw recording is optional cleanup.
    }
    console.log(`Recorded insight demo: ${insightTarget}`);
  }

  await navPage.close();

  // RKS-156: culling-enabled regression on a large fixture (DOM bounded by the
  // viewport window while selection, search, keyboard, rename, palette, minimap
  // and drag/drop keep working against instantiated/pinned elements).
  const cullPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  cullPage.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  cullPage.on("pageerror", (error) =>
    consoleErrors.push(`culling pageerror: ${error.message}`),
  );
  await cullPage.addInitScript(installStub, {
    fixture: CULL_FIXTURE,
    ROOT: CULL_ROOT,
  });
  await cullPage.goto(`http://127.0.0.1:${port}/index.html?defaults=1`);
  await cullPage.waitForSelector(`.dir-group[data-path="${CR}"]`, {
    timeout: 15000,
  });
  await cullPage.waitForTimeout(400);
  await cullPage.evaluate(() =>
    document.getElementById("btn-load-all")?.click(),
  );
  await cullPage.waitForFunction(
    () => document.getElementById("btn-load-all")?.disabled === true,
    undefined,
    { timeout: 20000 },
  );
  await cullPage.waitForTimeout(150);
  const cullLoaded = await cullPage.evaluate(() => ({
    stats: window.foldgraph.graph.getPerfStats(),
    dom: document.getElementsByTagName("*").length,
    cards: document.querySelectorAll(".dir-group").length,
    rows: document.querySelectorAll(".file-row").length,
  }));
  check(
    `${prefix}: RKS-156 Load all expands the culling fixture into a real graph`,
    cullLoaded.stats.totalCards >= 60 &&
      cullLoaded.stats.totalRows >= 120 &&
      cullLoaded.cards > 0 &&
      cullLoaded.rows > 0,
    cullLoaded,
  );

  const cullWindow = await cullPage.evaluate(async () => {
    const graph = window.foldgraph.graph;
    const root = graph.getLayout().groups.find((entry) => entry.depth === 0);
    for (let step = 0; step < 10; step += 1) graph.zoomBy(1.2);
    graph.centerOnWorldPoint(
      {
        x: root.x + root.width / 2,
        y: root.y + root.height / 2,
      },
      { animate: false },
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    return {
      zoom: graph.getZoom(),
      stats: graph.getPerfStats(),
      dom: document.getElementsByTagName("*").length,
      rows: document.querySelectorAll(".file-row").length,
    };
  });
  check(
    `${prefix}: RKS-156 culling bounds instantiated cards and DOM to the viewport window`,
    cullWindow.zoom >= 1.9 &&
      cullWindow.stats.instantiatedCards < cullWindow.stats.totalCards &&
      cullWindow.stats.instantiatedRows <= cullWindow.stats.totalRows &&
      cullWindow.dom < 6000,
    cullWindow,
  );

  // A 400-item card must virtualize its rows while keeping the selected card
  // and its visible rows instantiated.
  await cullPage.evaluate(() => window.foldgraph.graph.fit({ animate: false }));
  await cullPage.waitForTimeout(100);
  await cullPage.click(
    `.dir-group[data-path="${CULL_BIG}"] .dir-group__header`,
  );
  await cullPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    CULL_BIG,
    { timeout: 5000 },
  );
  await cullPage.waitForTimeout(160);
  const bigCardView = await cullPage.evaluate((path) => {
    const card = document.querySelector(`.dir-group[data-path="${path}"]`);
    return {
      renderedRows: card?.querySelectorAll(".file-row").length ?? -1,
      stats: window.foldgraph.graph.getPerfStats(),
      dom: document.getElementsByTagName("*").length,
    };
  }, CULL_BIG);
  check(
    `${prefix}: RKS-156 row window virtualizes a 400-item card`,
    bigCardView.renderedRows > 0 &&
      bigCardView.renderedRows < 400 &&
      bigCardView.stats.instantiatedRows <= 800 &&
      bigCardView.dom < 6000,
    bigCardView,
  );

  // Focus retention across row-window churn: a row that remains in the window
  // must stay attached (same DOM node) so panning does not blur it or clear
  // focusedPath.
  const focusRowPath = `${CULL_BIG}/big-226.txt`;
  await cullPage.evaluate((path) => {
    const graph = window.foldgraph.graph;
    const row = graph
      .getLayout()
      .rows.find((entry) => entry.node.path === path);
    if (!row) return;
    graph.centerOnWorldPoint(
      { x: row.x + row.width / 2, y: row.y + row.height / 2 },
      { animate: false },
    );
  }, focusRowPath);
  await cullPage.waitForTimeout(120);
  await cullPage.evaluate((path) => {
    window.foldgraph.graph.focusItem(path, { moveCamera: false });
  }, focusRowPath);
  await cullPage.waitForTimeout(120);
  const focusBefore = await cullPage.evaluate((path) => {
    const owner = path.slice(0, path.lastIndexOf("/"));
    const card = document.querySelector(
      `.dir-group[data-path="${owner}"]`,
    );
    const row = document.querySelector(`.file-row[data-path="${path}"]`);
    window.__rks156FocusRow = row;
    window.__rks156FocusRemoved = [];
    const body = row?.closest(".dir-group__body");
    if (body) {
      window.__rks156FocusObserver = new MutationObserver((records) => {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (
              removed.nodeType === 1 &&
              removed.classList?.contains("file-row")
            ) {
              window.__rks156FocusRemoved.push(removed.dataset.path);
            }
          }
        }
      });
      window.__rks156FocusObserver.observe(body, { childList: true });
    }
    const rows = [
      ...(card?.querySelectorAll(".file-row") ?? []),
    ].map((element) => element.dataset.path);
    return {
      present: Boolean(row),
      active: document.activeElement === row,
      firstRow: rows[0] ?? null,
      lastRow: rows.at(-1) ?? null,
      rowCount: rows.length,
      tabStop: window.foldgraph.graph.getTabStop(),
    };
  }, focusRowPath);
  await cullPage.evaluate(() => {
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 140,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  });
  await cullPage.waitForTimeout(180);
  const focusAfter = await cullPage.evaluate((path) => {
    window.__rks156FocusObserver?.disconnect();
    const owner = path.slice(0, path.lastIndexOf("/"));
    const card = document.querySelector(
      `.dir-group[data-path="${owner}"]`,
    );
    const row = document.querySelector(`.file-row[data-path="${path}"]`);
    const rows = [
      ...(card?.querySelectorAll(".file-row") ?? []),
    ].map((element) => element.dataset.path);
    return {
      present: Boolean(row),
      sameNode: row === window.__rks156FocusRow,
      active: document.activeElement === row,
      activePath: document.activeElement?.dataset?.path ?? null,
      firstRow: rows[0] ?? null,
      lastRow: rows.at(-1) ?? null,
      rowCount: rows.length,
      tabStop: window.foldgraph.graph.getTabStop(),
      detachedRows: [...(window.__rks156FocusRemoved ?? [])],
    };
  }, focusRowPath);
  check(
    `${prefix}: RKS-156 panning a row-windowed card keeps the focused row attached and focused`,
    focusBefore.present === true &&
      focusBefore.active === true &&
      focusBefore.tabStop === focusRowPath &&
      focusAfter.present === true &&
      focusAfter.sameNode === true &&
      focusAfter.active === true &&
      focusAfter.activePath === focusRowPath &&
      focusAfter.tabStop === focusRowPath &&
      focusAfter.firstRow !== focusBefore.firstRow &&
      focusAfter.rowCount > 0 &&
      focusAfter.rowCount < 400 &&
      !focusAfter.detachedRows.includes(focusRowPath),
    { before: focusBefore, after: focusAfter },
  );

  // Drag-source row retention across row-window churn: a dragged row pinned in
  // the window must not be detached or re-created mid-drag when the row index
  // window shifts, and its drag state/classes must survive the sync.
  const dragRowPath = `${CULL_BIG}/big-230.txt`;
  const dragBefore = await cullPage.evaluate((path) => {
    const row = document.querySelector(`.file-row[data-path="${path}"]`);
    const owner = path.slice(0, path.lastIndexOf("/"));
    const card = document.querySelector(`.dir-group[data-path="${owner}"]`);
    if (!row) return { present: false };
    const rect = row.getBoundingClientRect();
    window.__rks156DragRow = row;
    window.__rks156DragRemoved = [];
    const body = row.closest(".dir-group__body");
    if (body) {
      window.__rks156DragObserver = new MutationObserver((records) => {
        for (const record of records) {
          for (const removed of record.removedNodes) {
            if (
              removed.nodeType === 1 &&
              removed.classList?.contains("file-row")
            ) {
              window.__rks156DragRemoved.push(removed.dataset.path);
            }
          }
        }
      });
      window.__rks156DragObserver.observe(body, { childList: true });
    }
    row.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 21,
        clientX: rect.left + 24,
        clientY: rect.top + rect.height / 2,
        metaKey: true,
      }),
    );
    window.dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        cancelable: true,
        pointerId: 21,
        clientX: rect.left + 32,
        clientY: rect.top + rect.height / 2 + 6,
      }),
    );
    const rows = [
      ...(card?.querySelectorAll(".file-row") ?? []),
    ].map((element) => element.dataset.path);
    return {
      present: true,
      dragging:
        row.classList.contains("is-dragging") &&
        window.foldgraph.graph.getPerfStats().instantiatedRows > 0,
      ghost:
        document.getElementById("drag-ghost")?.hidden === false,
      firstRow: rows[0] ?? null,
    };
  }, dragRowPath);
  await cullPage.evaluate(() => {
    const viewport = document.getElementById("viewport");
    const rect = viewport.getBoundingClientRect();
    viewport.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        deltaY: 140,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      }),
    );
  });
  await cullPage.waitForTimeout(180);
  const dragAfter = await cullPage.evaluate((path) => {
    window.__rks156DragObserver?.disconnect();
    const owner = path.slice(0, path.lastIndexOf("/"));
    const card = document.querySelector(
      `.dir-group[data-path="${owner}"]`,
    );
    const row = document.querySelector(`.file-row[data-path="${path}"]`);
    const rows = [
      ...(card?.querySelectorAll(".file-row") ?? []),
    ].map((element) => element.dataset.path);
    return {
      present: Boolean(row),
      sameNode: row === window.__rks156DragRow,
      dragging: row?.classList.contains("is-dragging") ?? false,
      ghost: document.getElementById("drag-ghost")?.hidden === false,
      firstRow: rows[0] ?? null,
      detachedRows: [...(window.__rks156DragRemoved ?? [])],
    };
  }, dragRowPath);
  await cullPage.keyboard.press("Escape");
  await cullPage.waitForTimeout(80);
  const dragCleared = await cullPage.evaluate(
    (path) =>
      !document
        .querySelector(`.file-row[data-path="${path}"]`)
        ?.classList.contains("is-dragging") &&
      document.getElementById("drag-ghost")?.hidden === true,
    dragRowPath,
  );
  check(
    `${prefix}: RKS-156 panning during a drag keeps the source row attached with drag state`,
    dragBefore.present === true &&
      dragBefore.dragging === true &&
      dragBefore.ghost === true &&
      dragAfter.present === true &&
      dragAfter.sameNode === true &&
      dragAfter.dragging === true &&
      dragAfter.ghost === true &&
      dragAfter.firstRow !== dragBefore.firstRow &&
      !dragAfter.detachedRows.includes(dragRowPath) &&
      dragCleared === true,
    { before: dragBefore, after: dragAfter, cleared: dragCleared },
  );

  // Search reveal → select, then pan/zoom far away: the selected and
  // search-current row must remain instantiated (pinned) while DOM stays bounded.
  await cullPage.fill("#search-input", "needle-file");
  await cullPage.waitForFunction(
    (path) =>
      window.foldgraph.state.searchReady &&
      document
        .querySelector(`.file-row[data-path="${path}"]`)
        ?.classList.contains("is-search-current") === true,
    CULL_NEEDLE,
    { timeout: 8000 },
  );
  await cullPage.waitForTimeout(450);
  // Bring the revealed row to the viewport centre so the zoom HUD cannot sit
  // over it, then click it through the real pointer path.
  await cullPage.evaluate((path) => {
    const row = window.foldgraph.graph
      .getLayout()
      .rows.find((entry) => entry.node.path === path);
    if (row) {
      window.foldgraph.graph.centerOnWorldPoint(
        { x: row.x + row.width / 2, y: row.y + row.height / 2 },
        { animate: false },
      );
    }
  }, CULL_NEEDLE);
  await cullPage.waitForTimeout(80);
  await cullPage.click(`.file-row[data-path="${CULL_NEEDLE}"]`);
  await cullPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    CULL_NEEDLE,
    { timeout: 5000 },
  );
  await cullPage.waitForTimeout(120);
  const pinnedView = await cullPage.evaluate(async (needle) => {
    const graph = window.foldgraph.graph;
    for (let step = 0; step < 10; step += 1) graph.zoomBy(1.2);
    const root = graph.getLayout().groups.find((entry) => entry.depth === 0);
    graph.centerOnWorldPoint(
      { x: root.x + root.width / 2, y: root.y + root.height / 2 },
      { animate: false },
    );
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    const row = document.querySelector(`.file-row[data-path="${needle}"]`);
    const owner = window.foldgraph.store.parentOf(needle);
    const card = document.querySelector(`.dir-group[data-path="${owner}"]`);
    return {
      rowPresent: Boolean(row),
      rowSelected: row?.classList.contains("is-selected") ?? false,
      cardPresent: Boolean(card),
      hasPath: graph.hasPath(needle),
      stats: graph.getPerfStats(),
      dom: document.getElementsByTagName("*").length,
    };
  }, CULL_NEEDLE);
  check(
    `${prefix}: RKS-156 selected/search-current row stays instantiated offscreen and DOM stays bounded`,
    pinnedView.rowPresent &&
      pinnedView.rowSelected &&
      pinnedView.cardPresent &&
      pinnedView.hasPath &&
      pinnedView.stats.instantiatedCards < pinnedView.stats.totalCards &&
      pinnedView.dom < 6000,
    pinnedView,
  );

  // Escape clears the search; keyboard End jumps to the last visible item even
  // when it is outside the current window, and Enter opens the inline editor.
  await cullPage.keyboard.press("Escape");
  await cullPage.waitForTimeout(80);
  await cullPage.evaluate((rootPath) => {
    window.foldgraph.graph.focusItem(rootPath, { moveCamera: false });
  }, CR);
  await cullPage.keyboard.press("End");
  await cullPage.waitForTimeout(140);
  const keyboardView = await cullPage.evaluate(() => {
    const last = window.foldgraph.store.visibleOrder().at(-1)?.path ?? null;
    const focused = document.activeElement?.dataset?.path ?? null;
    return {
      selected: window.foldgraph.state.selected,
      focused,
      last,
      rowPresent: Boolean(
        focused &&
          (document.querySelector(`.file-row[data-path="${focused}"]`) ||
            document.querySelector(`.dir-group__header[data-path="${focused}"]`)),
      ),
      stats: window.foldgraph.graph.getPerfStats(),
      dom: document.getElementsByTagName("*").length,
    };
  });
  check(
    `${prefix}: RKS-156 keyboard End/Home navigation materializes an offscreen focused item`,
    keyboardView.last !== null &&
      keyboardView.selected === keyboardView.last &&
      keyboardView.focused === keyboardView.last &&
      keyboardView.rowPresent &&
      keyboardView.dom < 6000,
    keyboardView,
  );
  await cullPage.keyboard.press("Enter");
  await cullPage.waitForFunction(
    () => document.activeElement?.classList?.contains("inline-editor") === true,
    undefined,
    { timeout: 3000 },
  );
  const renameOpen = await cullPage.evaluate(() => ({
    editors: document.querySelectorAll(".inline-editor").length,
    focused: document.activeElement?.classList?.contains("inline-editor") ?? false,
  }));
  await cullPage.keyboard.press("Escape");
  await cullPage.waitForFunction(
    () => document.querySelectorAll(".inline-editor").length === 0,
    undefined,
    { timeout: 3000 },
  );
  check(
    `${prefix}: RKS-156 inline rename works on a culled-then-materialized row`,
    renameOpen.editors === 1 && renameOpen.focused,
    renameOpen,
  );

  // Command palette reveal into a culled folder card.
  await cullPage.keyboard.press("Meta+k");
  await cullPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === false,
    undefined,
    { timeout: 3000 },
  );
  await cullPage.keyboard.type("Folder-060");
  await cullPage.waitForFunction(
    () => document.querySelectorAll(".palette__item").length > 0,
    undefined,
    { timeout: 3000 },
  );
  await cullPage.keyboard.press("Enter");
  await cullPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    CULL_FOLDER_60,
    { timeout: 5000 },
  );
  await cullPage.waitForTimeout(420);
  const paletteReveal = await cullPage.evaluate((path) => ({
    selected: window.foldgraph.state.selected,
    card: Boolean(document.querySelector(`.dir-group[data-path="${path}"]`)),
    dom: document.getElementsByTagName("*").length,
  }), CULL_FOLDER_60);
  check(
    `${prefix}: RKS-156 palette reveal instantiates the selected culled card`,
    paletteReveal.selected === CULL_FOLDER_60 &&
      paletteReveal.card &&
      paletteReveal.dom < 6000,
    paletteReveal,
  );

  // Minimap jump changes the camera while the selected card stays pinned.
  const minimapJump = await cullPage.evaluate(async (selectedPath) => {
    const panel = document.getElementById("minimap");
    const canvas = document.getElementById("minimap-canvas");
    if (!panel || panel.hidden || !canvas) {
      return { visible: false };
    }
    const rect = canvas.getBoundingClientRect();
    const before = window.foldgraph.graph.getCamera();
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 9,
        clientX: rect.left + rect.width * 0.2,
        clientY: rect.top + rect.height * 0.3,
      }),
    );
    canvas.dispatchEvent(
      new PointerEvent("pointerup", {
        bubbles: true,
        cancelable: true,
        button: 0,
        pointerId: 9,
        clientX: rect.left + rect.width * 0.2,
        clientY: rect.top + rect.height * 0.3,
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 380));
    const after = window.foldgraph.graph.getCamera();
    return {
      visible: true,
      moved: before.pan.x !== after.pan.x || before.pan.y !== after.pan.y,
      card: Boolean(
        document.querySelector(`.dir-group[data-path="${selectedPath}"]`),
      ),
      dom: document.getElementsByTagName("*").length,
    };
  }, CULL_FOLDER_60);
  check(
    `${prefix}: RKS-156 minimap jump moves the camera and keeps the selected card instantiated`,
    minimapJump.visible === true &&
      minimapJump.moved === true &&
      minimapJump.card === true &&
      minimapJump.dom < 6000,
    minimapJump,
  );

  // Drag source/target classes apply with culling active and clear on Escape.
  const dragSourcePath = `${CULL_FOLDER_60}/alpha.txt`;
  await cullPage.evaluate(
    ({ rootPath, sourcePath }) => {
      const graph = window.foldgraph.graph;
      graph.fit({ animate: false });
      const layout = graph.getLayout();
      const root = layout.groups.find((entry) => entry.path === rootPath);
      const row = layout.rows.find((entry) => entry.node.path === sourcePath);
      if (!root || !row) return;
      const centreX =
        (root.x + root.width / 2 + (row.x + row.width / 2)) / 2;
      const centreY =
        (root.y + 14 + (row.y + row.height / 2)) / 2;
      graph.centerOnWorldPoint({ x: centreX, y: centreY }, { animate: false });
    },
    { rootPath: CR, sourcePath: dragSourcePath },
  );
  await cullPage.waitForTimeout(180);
  const dragPoints = await cullPage.evaluate(
    ({ rootPath, sourcePath }) => {
      const viewport = document
        .getElementById("viewport")
        .getBoundingClientRect();
      const sourceRow = document.querySelector(
        `.file-row[data-path="${sourcePath}"]`,
      );
      const targetHeader = document.querySelector(
        `.dir-group[data-path="${rootPath}"] .dir-group__header`,
      );
      if (!sourceRow || !targetHeader) {
        return {
          found: false,
          reason: "missing",
          source: Boolean(sourceRow),
          target: Boolean(targetHeader),
        };
      }
      const inside = (rect) =>
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left > viewport.left + 4 &&
        rect.right < viewport.right - 4 &&
        rect.top > viewport.top + 4 &&
        rect.bottom < viewport.bottom - 4;
      const sourceRect = sourceRow.getBoundingClientRect();
      const targetRect = targetHeader.getBoundingClientRect();
      if (!inside(sourceRect) || !inside(targetRect)) {
        return {
          found: false,
          reason: "outside",
          sourceRect: {
            left: sourceRect.left,
            top: sourceRect.top,
            right: sourceRect.right,
            bottom: sourceRect.bottom,
          },
          targetRect: {
            left: targetRect.left,
            top: targetRect.top,
            right: targetRect.right,
            bottom: targetRect.bottom,
          },
          viewport: {
            left: viewport.left,
            top: viewport.top,
            right: viewport.right,
            bottom: viewport.bottom,
          },
        };
      }
      return {
        found: true,
        sourcePath,
        targetPath: rootPath,
        source: {
          x: sourceRect.left + Math.min(60, sourceRect.width / 2),
          y: sourceRect.top + sourceRect.height / 2,
        },
        target: {
          x: targetRect.left + Math.min(60, targetRect.width / 2),
          y: targetRect.top + targetRect.height / 2,
        },
      };
    },
    { rootPath: CR, sourcePath: dragSourcePath },
  );
  let dragView = { found: false };
  if (dragPoints?.found) {
    await cullPage.mouse.move(dragPoints.source.x, dragPoints.source.y);
    await cullPage.mouse.down();
    await cullPage.mouse.move(
      dragPoints.source.x + 8,
      dragPoints.source.y + 8,
      { steps: 2 },
    );
    await cullPage.mouse.move(dragPoints.target.x, dragPoints.target.y, {
      steps: 4,
    });
    await cullPage.waitForTimeout(140);
    const during = await cullPage.evaluate(() => ({
      dragging: document.querySelectorAll(".is-dragging").length,
      dropTarget: document.querySelectorAll(".is-drop-target").length,
      ghost: document.getElementById("drag-ghost")?.hidden === false,
    }));
    await cullPage.keyboard.press("Escape");
    await cullPage.waitForTimeout(100);
    const after = await cullPage.evaluate(() => ({
      dragging: document.querySelectorAll(".is-dragging").length,
      dropTarget: document.querySelectorAll(".is-drop-target").length,
      ghostHidden: document.getElementById("drag-ghost")?.hidden === true,
    }));
    dragView = { found: true, during, after };
  } else {
    dragView = dragPoints ?? { found: false };
  }
  check(
    `${prefix}: RKS-156 drag source/target classes apply with culling and clear on Escape`,
    dragView.found === true &&
      dragView.during?.dragging > 0 &&
      dragView.during?.dropTarget > 0 &&
      dragView.during?.ghost === true &&
      dragView.after?.dragging === 0 &&
      dragView.after?.dropTarget === 0 &&
      dragView.after?.ghostHidden === true,
    dragView,
  );

  // The perf HUD stays out of the DOM unless explicitly enabled.
  const perfHudOff = await cullPage.evaluate(() => ({
    hud: Boolean(document.getElementById("perf-hud")),
    enabled: window.foldgraph.perf.enabled(),
  }));
  await cullPage.evaluate(() => window.foldgraph.perf.toggle());
  await cullPage.waitForTimeout(280);
  const perfHudOn = await cullPage.evaluate(() => ({
    text: document.getElementById("perf-hud")?.textContent ?? "",
    enabled: window.foldgraph.perf.enabled(),
    stats: window.foldgraph.perf.stats(),
  }));
  await cullPage.evaluate(() => window.foldgraph.perf.toggle(false));
  const perfHudCleared = await cullPage.evaluate(() => ({
    hud: Boolean(document.getElementById("perf-hud")),
    enabled: window.foldgraph.perf.enabled(),
  }));
  check(
    `${prefix}: RKS-156 dev perf HUD is off/absent by default, toggles on with live stats, and removes itself`,
    perfHudOff.hud === false &&
      perfHudOff.enabled === false &&
      perfHudOn.enabled === true &&
      /render .*layout .*frame .*cards \d+\/\d+.*rows \d+\/\d+/.test(
        perfHudOn.text,
      ) &&
      perfHudOn.stats?.totalCards > 0 &&
      perfHudCleared.hud === false &&
      perfHudCleared.enabled === false,
    { perfHudOff, perfHudOn, perfHudCleared },
  );
  await cullPage.close();

  // RKS-155: design tokens, density, ARIA/focus, toast stack, motion audit.
  const designPage = await browser.newPage({
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor,
  });
  designPage.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  designPage.on("pageerror", (error) =>
    consoleErrors.push(`design pageerror: ${error.message}`),
  );
  await designPage.addInitScript(installStub, { fixture: FIXTURE, ROOT });
  const designUrl = `http://127.0.0.1:${port}/index.html?defaults=1&persistSettings=1`;
  await designPage.goto(designUrl);
  await designPage.waitForSelector(`.dir-group[data-path="${R}"]`, {
    timeout: 15000,
  });
  await designPage.waitForTimeout(450);
  await designPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${R}/one.txt`);
  await designPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    `${R}/one.txt`,
    { timeout: 5000 },
  );
  await designPage.waitForTimeout(450);

  const designInitial = await designPage.evaluate((root) => {
    const card = document.querySelector(`.dir-group[data-path="${root}"]`);
    const header = card?.querySelector(".dir-group__header");
    const row = card?.querySelector(".file-row");
    const selectedRow = document.querySelector(`.file-row[data-path="${root}/one.txt"]`);
    const folderRow = card?.querySelector(".file-row.is-folder");
    const shortcutsFor = (id) =>
      document.getElementById(id)?.getAttribute("aria-keyshortcuts") ?? "";
    return {
      density: document.documentElement.dataset.density,
      cardRole: card?.getAttribute("role"),
      cardLabel: card?.getAttribute("aria-label") ?? "",
      headerHeight: header?.offsetHeight ?? 0,
      rowHeight: row?.offsetHeight ?? 0,
      headerExpanded: header?.getAttribute("aria-expanded"),
      headerSelected: header?.getAttribute("aria-selected"),
      rowSelected: selectedRow?.getAttribute("aria-selected"),
      folderRowExpanded: folderRow?.getAttribute("aria-expanded"),
      undoKeys: shortcutsFor("btn-undo"),
      fitKeys: shortcutsFor("btn-fit"),
      settingsKeys: shortcutsFor("btn-settings"),
      searchKeys: shortcutsFor("search-input"),
      viewMapKeys: shortcutsFor("btn-minimap-toggle"),
      announcerLive: document.getElementById("announcer")?.getAttribute("aria-live"),
      loadLabelRole: document.getElementById("load-depth-label")?.getAttribute("role"),
      loadLabelLive: document.getElementById("load-depth-label")?.getAttribute("aria-live"),
      toastStackRole: document.getElementById("toast-stack")?.getAttribute("role"),
      searchStatusRole: document.getElementById("search-status")?.getAttribute("role"),
    };
  }, R);
  check(
    `${prefix}: RKS-155 cards are named groups, rows expose aria-selected/aria-expanded, toolbar exposes aria-keyshortcuts`,
    designInitial.density === "comfortable" &&
      designInitial.cardRole === "group" &&
      designInitial.cardLabel.startsWith("fixture, ") &&
      designInitial.cardLabel.endsWith(" items") &&
      designInitial.headerExpanded === "true" &&
      designInitial.headerSelected === "false" &&
      designInitial.rowSelected === "true" &&
      (designInitial.folderRowExpanded === "true" ||
        designInitial.folderRowExpanded === "false") &&
      /(Meta|Control)\+Z$/.test(designInitial.undoKeys) &&
      /(Meta|Control)\+0$/.test(designInitial.fitKeys) &&
      /(Meta|Control)\+,$/.test(designInitial.settingsKeys) &&
      /(Meta|Control)\+F$/.test(designInitial.searchKeys) &&
      /(Meta|Control)\+Shift\+M$/.test(designInitial.viewMapKeys) &&
      designInitial.announcerLive === "polite" &&
      designInitial.loadLabelRole === "status" &&
      designInitial.loadLabelLive === "polite" &&
      designInitial.toastStackRole === "region" &&
      designInitial.searchStatusRole === "status",
    designInitial,
  );

  // Focus ring: 2 px accent ring with 2 px offset via :focus-visible only.
  await designPage.evaluate(() => document.activeElement?.blur?.());
  await designPage.keyboard.press("Tab");
  const buttonFocus = await designPage.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return null;
    if (!element.closest(".toolbar")) {
      document.getElementById("btn-undo")?.focus();
    }
    const target = document.activeElement;
    const style = getComputedStyle(target);
    return {
      id: target.id,
      matches: target.matches(":focus-visible"),
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      outlineOffset: style.outlineOffset,
      outlineColor: style.outlineColor,
    };
  });
  await designPage.evaluate((root) => {
    document
      .querySelector(`.dir-group[data-path="${root}"] .dir-group__header`)
      ?.focus();
  }, R);
  let rowFocused = false;
  for (let step = 0; step < 8 && !rowFocused; step += 1) {
    await designPage.keyboard.press("ArrowDown");
    rowFocused = await designPage.evaluate(
      () => document.activeElement?.classList?.contains("file-row") ?? false,
    );
  }
  const rowFocus = await designPage.evaluate((root) => {
    const row = document.activeElement;
    const rowStyle = getComputedStyle(row);
    const result = {
      rowFocused: row?.classList?.contains("file-row") ?? false,
      rowVisible: row?.matches?.(":focus-visible") ?? false,
      rowOutline: rowStyle.outlineWidth,
      rowOffset: rowStyle.outlineOffset,
      rowColor: rowStyle.outlineColor,
    };
    const header = document.querySelector(
      ` .dir-group[data-path="${root}"] .dir-group__header`.trim(),
    );
    header?.focus();
    const headerStyle = getComputedStyle(header);
    const card = document.querySelector(`.dir-group[data-path="${root}"]`);
    const cardStyle = getComputedStyle(card);
    return {
      ...result,
      headerVisible: header?.matches?.(":focus-visible") ?? false,
      headerOutline: headerStyle.outlineWidth,
      headerOffset: headerStyle.outlineOffset,
      cardOutline: cardStyle.outlineWidth,
      cardOffset: cardStyle.outlineOffset,
    };
  }, R);
  check(
    `${prefix}: RKS-155 focus-visible ring is a 2 px accent ring with 2 px offset on toolbar, rows and cards`,
    buttonFocus?.matches === true &&
      buttonFocus.outlineStyle === "solid" &&
      buttonFocus.outlineWidth === "2px" &&
      buttonFocus.outlineOffset === "2px" &&
      rowFocus.rowFocused === true &&
      rowFocus.rowVisible === true &&
      rowFocus.rowOutline === "2px" &&
      rowFocus.rowOffset === "2px" &&
      rowFocus.headerVisible === true &&
      rowFocus.headerOutline === "2px" &&
      rowFocus.headerOffset === "-2px" &&
      rowFocus.cardOutline === "2px" &&
      rowFocus.cardOffset === "2px",
    { buttonFocus, rowFocus },
  );

  // Density: settings sheet has Comfortable/Compact, applies live, persists.
  await designPage.evaluate((path) => {
    document.querySelector(`.file-row[data-path="${path}"]`)?.click();
  }, `${R}/one.txt`);
  await designPage.waitForFunction(
    (path) => window.foldgraph.state.selected === path,
    `${R}/one.txt`,
    { timeout: 4000 },
  );
  await designPage.waitForTimeout(150);
  await designPage.click("#btn-settings");
  await designPage.waitForFunction(
    () =>
      document.getElementById("sheet-layer")?.hidden === false &&
      document.getElementById("sheet-title")?.textContent === "Settings",
    undefined,
    { timeout: 5000 },
  );
  const densityControls = await designPage.evaluate(() => ({
    group: document.querySelector(".settings-segmented")?.getAttribute("role"),
    radios: [...document.querySelectorAll(".settings-segment")].map((button) => ({
      label: button.textContent,
      role: button.getAttribute("role"),
      checked: button.getAttribute("aria-checked"),
    })),
  }));
  await designPage.click('.settings-segment:has-text("Compact")');
  await designPage.waitForFunction(
    () => window.foldgraph.state.settings.density === "compact",
    undefined,
    { timeout: 5000 },
  );
  await designPage.waitForTimeout(250);
  const compactView = await designPage.evaluate((root) => {
    const card = document.querySelector(`.dir-group[data-path="${root}"]`);
    const header = card?.querySelector(".dir-group__header");
    const row = card?.querySelector(".file-row");
    return {
      htmlDensity: document.documentElement.dataset.density,
      headerHeight: header?.offsetHeight ?? 0,
      rowHeight: row?.offsetHeight ?? 0,
      selected: window.foldgraph.state.selected,
      updateCall: window.__TAURI_CALLS__.invoke.includes("update_settings"),
      setting: window.foldgraph.state.settings.density,
    };
  }, R);
  await designPage.keyboard.press("Escape");
  await designPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === true,
    undefined,
    { timeout: 5000 },
  );
  const focusAfterSheet = await designPage.evaluate(
    () => document.activeElement?.id ?? "",
  );
  check(
    `${prefix}: RKS-155 Density control switches Comfortable to Compact (24 px rows/header), preserves selection, persists and restores focus`,
    densityControls.group === "radiogroup" &&
      densityControls.radios.length === 2 &&
      densityControls.radios[0].label === "Comfortable" &&
      densityControls.radios[0].checked === "true" &&
      densityControls.radios[1].label === "Compact" &&
      compactView.htmlDensity === "compact" &&
      compactView.headerHeight === 24 &&
      compactView.rowHeight === 24 &&
      compactView.selected === `${R}/one.txt` &&
      compactView.setting === "compact" &&
      compactView.updateCall === true &&
      focusAfterSheet === "btn-settings",
    { densityControls, compactView, focusAfterSheet },
  );

  // Reload keeps the persisted density in the stub + localStorage.
  await designPage.reload();
  await designPage.waitForSelector(`.dir-group[data-path="${R}"]`, {
    timeout: 15000,
  });
  await designPage.waitForTimeout(350);
  const persistedDensity = await designPage.evaluate((root) => ({
    setting: window.foldgraph.state.settings.density,
    html: document.documentElement.dataset.density,
    headerHeight:
      document
        .querySelector(`.dir-group[data-path="${root}"] .dir-group__header`)
        ?.offsetHeight ?? 0,
    rowHeight:
      document
        .querySelector(`.dir-group[data-path="${root}"] .file-row`)
        ?.offsetHeight ?? 0,
  }), R);
  check(
    `${prefix}: RKS-155 Compact density persists across reload`,
    persistedDensity.setting === "compact" &&
      persistedDensity.html === "compact" &&
      persistedDensity.headerHeight === 24 &&
      persistedDensity.rowHeight === 24,
    persistedDensity,
  );

  // Invalid drop target feedback: dragging a row over itself shows the
  // distinct invalid state (dashed error ring + no-entry cursor) and clears.
  await designPage.evaluate((root) => {
    document.querySelector(`.file-row[data-path="${root}/Work"]`)?.click();
  }, R);
  await designPage.waitForTimeout(450);
  const workRow = await designPage
    .locator(`.file-row[data-path="${R}/Work"]`)
    .boundingBox();
  let invalidDrop = null;
  if (workRow) {
    await designPage.mouse.move(
      workRow.x + workRow.width / 2,
      workRow.y + workRow.height / 2,
    );
    await designPage.mouse.down();
    await designPage.mouse.move(
      workRow.x + workRow.width / 2 + 12,
      workRow.y + workRow.height / 2 + 12,
      { steps: 3 },
    );
    await designPage.mouse.move(
      workRow.x + workRow.width / 2,
      workRow.y + workRow.height / 2,
      { steps: 4 },
    );
    invalidDrop = await designPage.evaluate((root) => {
      const invalid = document.querySelector(
        ".file-row.is-drop-invalid, .dir-group.is-drop-invalid, .breadcrumb__link.is-drop-invalid, .sidebar-item.is-drop-invalid",
      );
      const style = invalid ? getComputedStyle(invalid) : null;
      return {
        present: Boolean(invalid),
        path: invalid?.getAttribute("data-path") ?? null,
        bodyCursor: document.body.classList.contains("is-drop-invalid"),
        outlineStyle: style?.outlineStyle ?? null,
        cursor: style?.cursor ?? null,
      };
    }, R);
    await designPage.mouse.up();
    await designPage.waitForTimeout(120);
  }
  const invalidCleared = await designPage.evaluate(
    () =>
      !document.querySelector(".is-drop-invalid") &&
      !document.body.classList.contains("is-drop-invalid"),
  );
  check(
    `${prefix}: RKS-155 invalid drop targets get a dashed error ring and no-entry cursor, then clear`,
    invalidDrop?.present === true &&
      invalidDrop.bodyCursor === true &&
      invalidDrop.outlineStyle === "dashed" &&
      invalidDrop.cursor === "not-allowed" &&
      invalidCleared === true,
    { invalidDrop, invalidCleared },
  );

  // Toast stack: max 3, newest in #toast, action button, auto-dismiss, live region.
  const toastState = await designPage.evaluate(async () => {
    const ui = window.foldgraph.ui;
    let acted = 0;
    ui.showToast("Toast one");
    ui.showToast("Toast two");
    ui.showToast("Toast three");
    ui.showToast("Toast four", { label: "Undo", onClick: () => { acted += 1; } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    const visible = [...document.querySelectorAll(".toast")].filter(
      (element) => element.isConnected && !element.hidden,
    );
    const stack = document.getElementById("toast-stack");
    const stackRect = stack.getBoundingClientRect();
    const action = document.getElementById("toast-action");
    const result = {
      visibleCount: visible.length,
      texts: visible.map((element) => element.querySelector(".toast__text")?.textContent),
      newest: document.getElementById("toast-text")?.textContent,
      actionLabel: action?.textContent,
      actionHiddenBefore: action?.hidden,
      announcer: document.getElementById("announcer")?.textContent ?? "",
      bottomGap: Math.round(window.innerHeight - stackRect.bottom),
    };
    action?.click();
    await new Promise((resolve) => setTimeout(resolve, 40));
    result.acted = acted;
    result.toastHiddenAfterAction = document.getElementById("toast")?.hidden;
    return result;
  });
  await designPage.waitForTimeout(4400);
  const toastAfterDismiss = await designPage.evaluate(
    () =>
      [...document.querySelectorAll(".toast")].filter(
        (element) => element.isConnected && !element.hidden,
      ).length,
  );
  check(
    `${prefix}: RKS-155 toasts cap at 3, expose Undo, announce politely, sit above the safe frame and auto-dismiss`,
    toastState.visibleCount === 3 &&
      toastState.texts.includes("Toast two") &&
      toastState.texts.includes("Toast three") &&
      toastState.newest === "Toast four" &&
      toastState.actionLabel === "Undo" &&
      toastState.actionHiddenBefore === false &&
      toastState.acted === 1 &&
      toastState.toastHiddenAfterAction === true &&
      toastState.announcer.includes("Toast four") &&
      toastState.bottomGap >= 24 &&
      toastAfterDismiss === 0,
    { toastState, toastAfterDismiss },
  );

  // Minimap keyboard path + focus ring + camera jump.
  await designPage.evaluate(() => {
    window.__emit("menu-action", { id: "view.toggleMinimap" });
  });
  await designPage.waitForFunction(
    () => document.getElementById("minimap")?.hidden === false,
    undefined,
    { timeout: 4000 },
  );
  await designPage.evaluate(() =>
    document.getElementById("btn-minimap-toggle")?.focus(),
  );
  await designPage.keyboard.press("Tab");
  const minimapBefore = await designPage.evaluate(() => {
    const canvas = document.getElementById("minimap-canvas");
    const wrapper = getComputedStyle(document.getElementById("minimap"));
    return {
      focused: document.activeElement?.id,
      canvasMatches: canvas?.matches?.(":focus-visible") ?? false,
      wrapperOutline: wrapper.outlineWidth,
      wrapperOffset: wrapper.outlineOffset,
      pan: { ...window.foldgraph.graph.getCamera().pan },
    };
  });
  await designPage.keyboard.press("ArrowRight");
  await designPage.waitForTimeout(300);
  const minimapAfter = await designPage.evaluate(() => ({
    pan: { ...window.foldgraph.graph.getCamera().pan },
  }));
  check(
    `${prefix}: RKS-155 minimap canvas is keyboard focusable with a 2 px ring and arrow keys move the camera`,
    minimapBefore.focused === "minimap-canvas" &&
      minimapBefore.canvasMatches === true &&
      minimapBefore.wrapperOutline === "2px" &&
      minimapBefore.wrapperOffset === "2px" &&
      Math.abs(minimapAfter.pan.x - minimapBefore.pan.x) > 1,
    { minimapBefore, minimapAfter },
  );

  // Palette focus trap/restore and Escape closing only the topmost layer.
  await designPage.evaluate(() => {
    window.foldgraph.store.clearSelection();
    document.getElementById("btn-sidebar")?.focus();
  });
  await designPage.waitForTimeout(220);
  await designPage.keyboard.press("Meta+k");
  await designPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === false,
    undefined,
    { timeout: 4000 },
  );
  await designPage.waitForTimeout(260);
  const paletteFocus = await designPage.evaluate(() => {
    const input = document.getElementById("palette-input");
    const style = getComputedStyle(input);
    const edgeOpacities = [...document.querySelectorAll(".edge")].map((edge) =>
      Number(getComputedStyle(edge).opacity),
    );
    return {
      focused: document.activeElement?.id,
      outlineWidth: style.outlineWidth,
      edgeDim: edgeOpacities.length ? Math.max(...edgeOpacities) : 1,
      overlayClass: document
        .getElementById("app")
        ?.classList.contains("has-overlay"),
    };
  });
  await designPage.keyboard.press("Escape");
  await designPage.waitForFunction(
    () => document.getElementById("palette-layer")?.hidden === true,
    undefined,
    { timeout: 4000 },
  );
  const paletteRestored = await designPage.evaluate(
    () => document.activeElement?.id ?? "",
  );
  check(
    `${prefix}: RKS-155 palette traps focus with a visible ring, dims edges, and Escape restores the opener`,
    paletteFocus.focused === "palette-input" &&
      paletteFocus.outlineWidth === "2px" &&
      Number(paletteFocus.edgeDim) <= 0.86 &&
      paletteFocus.overlayClass === true &&
      paletteRestored === "btn-sidebar",
    { paletteFocus, paletteRestored },
  );

  // Animations off and prefers-reduced-motion: no camera tween, CSS motion off.
  await designPage.click("#btn-settings");
  await designPage.waitForFunction(
    () => document.getElementById("sheet-layer")?.hidden === false,
    undefined,
    { timeout: 4000 },
  );
  await designPage.evaluate(() => {
    const rows = [...document.querySelectorAll(".settings-row")];
    const row = rows.find(
      (candidate) =>
        candidate.querySelector(".settings-row__label")?.textContent ===
        "Animate the graph",
    );
    row?.querySelector("input.settings-toggle")?.click();
  });
  await designPage.waitForFunction(
    () => window.foldgraph.state.settings.animations === false,
    undefined,
    { timeout: 4000 },
  );
  await designPage.keyboard.press("Escape");
  await designPage.waitForTimeout(120);
  const designMotionOff = await designPage.evaluate(() => {
    const world = document.getElementById("world");
    const before = world.style.transform;
    window.foldgraph.graph.centerOnWorldPoint({ x: 50000, y: 50000 }, { animate: true });
    const immediate = world.style.transform;
    window.foldgraph.ui.showToast("Motion off");
    const toast = document.getElementById("toast");
    const palette = document.getElementById("palette");
    const card = document.querySelector(".dir-group");
    return {
      html: document.documentElement.dataset.animations,
      cameraJumped: immediate !== before,
      cameraAnimating: world.classList.contains("is-camera-animating"),
      worldTransition: getComputedStyle(world).transitionDuration,
      toastAnimation: getComputedStyle(toast).animationName,
      paletteTransition: getComputedStyle(palette).transitionDuration,
      cardTransition: getComputedStyle(card).transitionDuration,
      edgeTransition: getComputedStyle(document.querySelector(".edge")).transitionDuration,
    };
  });
  await designPage.emulateMedia({ reducedMotion: "reduce" });
  const designReducedMotion = await designPage.evaluate(() => {
    const world = document.getElementById("world");
    const before = world.style.transform;
    window.foldgraph.graph.centerOnWorldPoint({ x: -50000, y: -50000 }, { animate: true });
    const immediate = world.style.transform;
    window.foldgraph.ui.showToast("Reduced motion");
    const toast = document.querySelector(".toast:not([hidden])");
    const palette = document.getElementById("palette");
    return {
      cameraJumped: immediate !== before,
      cameraAnimating: world.classList.contains("is-camera-animating"),
      toastAnimation: toast ? getComputedStyle(toast).animationName : "none",
      paletteTransition: getComputedStyle(palette).transitionDuration,
    };
  });
  await designPage.emulateMedia({ reducedMotion: "no-preference" });
  check(
    `${prefix}: RKS-153/RKS-155 animations off and reduced motion disable camera tween plus card/edge/toast/sheet motion`,
    designMotionOff.html === "off" &&
      designMotionOff.cameraJumped === true &&
      designMotionOff.cameraAnimating === false &&
      parseFloat(designMotionOff.worldTransition) <= 0.001 &&
      designMotionOff.toastAnimation === "none" &&
      designMotionOff.paletteTransition === "0s" &&
      parseFloat(designMotionOff.cardTransition) <= 0.001 &&
      parseFloat(designMotionOff.edgeTransition) <= 0.001 &&
      designReducedMotion.cameraJumped === true &&
      designReducedMotion.cameraAnimating === false &&
      designReducedMotion.toastAnimation === "none" &&
      designReducedMotion.paletteTransition === "0s",
    { motionOff: designMotionOff, reducedMotion: designReducedMotion },
  );

  await designPage.close();

  if (process.env.DESIGN_MATRIX_DIR && deviceScaleFactor === 1) {
    await captureDesignMatrix(browser, consoleErrors);
  }

  check(`${prefix}: no console errors`, consoleErrors.length === 0, consoleErrors);

  await browser.close();
  return results.filter((result) => result.name.startsWith(prefix));
}

const first = await runPass(1);
const second = await runPass(2);
server.close();

const all = [...first, ...second];
const failed = all.filter((result) => !result.ok);
console.log(
  `\n${all.length - failed.length}/${all.length} checks passed ` +
    `(${first.length} at DPR 1, ${second.length} at DPR 2)`,
);
process.exit(failed.length > 0 ? 1 : 0);
