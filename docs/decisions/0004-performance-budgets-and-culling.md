# 0004 — Performance budgets, viewport culling, and the benchmark harness

Date: 2026-12-18
Status: accepted for FoldGraph 1.1 (RKS-156)

## Context

Performance is a product principle, but before this change the canvas had no budgets,
no benchmark, and no bound on DOM work. `graph.js` rebuilt one card per visible group,
one row per visible child, and two SVG nodes per edge on every structural render. A
10,000-node tree produced ~128k DOM elements in local Chromium, and every pan frame read
`viewport.getBoundingClientRect()` against that tree, pushing the p95 frame to ~350 ms
(about 6 fps). A single unfolded folder with thousands of items would create one row
element per item regardless of what the viewport could show.

## Budgets

Budgets are constants in `scripts/perf-bench.mjs` (`BUDGETS`), measured against the
release build of this Apple-Silicon Mac with Chromium headless running the real `src/`
modules over the in-memory fake Tauri bus. Headless numbers are a proxy for the packaged
WKWebView; the packaged app HUD sanity check is recorded separately in the build comment.

| Budget | Target | Notes |
| --- | --- | --- |
| Root open → first contentful paint (1,000-node root listing) | < 250 ms | Welcome **Open Folder** click → root card preview rows painted (in-page double-rAF marker) |
| Expand/collapse a 100-child card | < 80 ms | input → settled expanded content paint; the 180 ms FLIP settle is reported separately |
| Long tasks during the expand/collapse animation | none > 50 ms | Long Tasks observer spans the 260 ms animation window |
| Steady pan/zoom average frame rate | ≥ 55 fps | 120 rAF intervals of pointer pan + wheel zoom |
| Steady pan/zoom p95 frame time | < 18 ms | same sample |
| Overview pan at 0.25× zoom | ≥ 55 fps, p95 < 18 ms | worst case where the viewport sees thousands of cards; hard caps apply |
| Layout CPU for 5,000 visible cards | < 16 ms | pure `computeLayout` median of 7 after warm-up (also `test:layout` / RKS-157) |
| Steady JS heap | < 250 MB | `performance.memory` after load/pan for the 10k tree |
| DOM elements | < 6,000 | total document elements after each scenario; bounded by MAX_CARDS/MAX_ROWS, not node count |
| Instantiated cards / rows | ≤ 240 / ≤ 800 | `getPerfStats()` after load/overview scenarios |

`CI=true` or `--ci` runs only the 500-node fixture bundle with documented tolerant
multipliers (`CI_TOLERANCE`): duration ×3, long-task ceiling ×2, fps ÷2, p95 ×3, heap ×1.5.
Structural bounds (DOM element count, instance caps) stay strict. Shared runners are
2–3× slower and noisy; the tolerance still catches algorithmic regressions. The full
suite stays a local command because it requires the optional Playwright peer.

## Decision — culling strategy

**Keep layout pure over the full tree; virtualize only the DOM.** `computeLayout` and
`reconcileLayout` still produce the complete deterministic geometry, so edges, camera
plans, minimap bounds, search reveal, and tests read exact world coordinates. Layout
never measures DOM and never calls `layoutViolations()` (that helper remains test-only).

### Culling model (pure exports in `src/graph.js`)

- **Window.** `cullWorldWindow(camera, viewportSize, overscan = CULL_OVERSCAN)` returns
  the visible world rect expanded by `CULL_OVERSCAN = 0.5` viewports per side (a 2×
  viewport window per axis), plus the unexpanded `.viewport` rect for ranking.
- **Spatial index.** `buildCardIndex(groups, CELL)` buckets cards into uniform grid cells
  (`CULL_CELL_SIZE = 256`) so per-frame window sync visits intersecting cells rather
  than scanning all 10,000 cards.
- **Card selection.** `selectVisibleCards(groups, windowBox, { pinnedCards, maxCards,
  candidates })` includes cards intersecting the window plus every pinned card, ranks
  deterministically by `cullPriority` (pinned first, then squared distance of the card
  centre from the viewport centre, then layout order), caps at `MAX_CARDS = 240`, and
  returns the result in layout order.
- **Row window.** `rowWindowForCard(group, windowBox, …)` computes the intersecting row
  index range arithmetically (no per-row scan for a 2,000-row card) and always adds
  pinned rows. `selectVisibleRows(cards, windowBox, { pinnedRows, maxRows, metrics })`
  enforces the shared `MAX_ROWS = 800` cap by pinned-first then distance from the
  viewport centre. Folded cards contribute no rows.
- **Row geometry stays exact.** Cards have an explicit layout `height`; rendered rows
  flow inside `.dir-group__body` with `.row-spacer` elements reserving skipped slot
  ranges (`height = count * rowHeight` inline). Trailing `+N more` / note / editor slots
  are static children after the row region. Bbox, line positions, edge anchors, and
  minimap geometry therefore match the pure layout while unrendered rows have no DOM.
- **Pinned paths.** `app.js` and the graph pin the union of: selection/multi-selection
  and primary path (group card or owner card + row), tab stop, focused item,
  rename/new-folder editing target, search-current path, active drag sources and drag
  target/invalid element kind, plus optional `renderOptions.pins`/`setPins()`. A pinned
  card's rows are instantiated and pinned rows are forced into their card's row region
  even when their line is outside the window.
- **Edges.** An edge is instantiated only when its child card is instantiated
  (`edgePool` keyed by `from + childPath`, active entries in `edgeElements`). SVG
  geometry is updated only on structural renders whose coordinates changed.

### Keyed pools and diffing

- `cardPool` (`path → { element, header, body, trailing, regionNodes, signature,
  regionSignature }`) and `rowPool` (`path → { element, signature }`) keep detached
  elements for reuse; `groupElements`/`rowElements` hold only active DOM. Pool sizes
  are bounded (`CARD_POOL_LIMIT = 360`, `ROW_POOL_LIMIT = 1400`, `EDGE_POOL_LIMIT = 360`).
- Card/row content signatures include node text/flags, row list, expansion, sort mode,
  size info, notes, and editing state. Unchanged cards are left alone on structural
  renders. Row-window sync is incremental: row elements that remain in the window stay
  attached in place and are never moved or detached; only entering rows/spacers are
  inserted and leaving rows are removed. This keeps DOM focus (`document.activeElement`),
  the focused-path pin, and an active drag-source row intact while panning a tall card.
  Losing focus outside the groups layer clears the focus pin and immediately re-runs the
  window sync so the former pin does not linger in the DOM.
- Detached card/row elements release their pending `get_icon` waiters. Queued requests
  with no waiters are skipped; in-flight results for a different root or released images
  are ignored. `ICON_CACHE_LIMIT = 256` LRU-bounds cached data URLs; concurrency stays 8.
- `requestIcon()` remains the single public icon path (also used by the inspector).

### Chunked insertion and frame batching

- Large new windows are inserted in slices of `WINDOW_CHUNK_MS = 6` ms across rAF
  frames (`processPendingWindowChunk`). Pinned new cards materialize synchronously before
  the call returns; small windows (≤32 new cards) materialize synchronously. A new
  structural render or camera sync cancels pending chunks via `windowSyncGeneration`.
- Camera moves keep the world transform and `getCamera()` immediate (preserving the
  RKS-121 gesture/interrupt contract), while pointer/wheel handlers coalesce culling
  window work into one rAF (`scheduleCameraApply`). Eased tweens run `applyTransformNow`
  and `syncWindowNow` in the same rAF. `syncWindowNow` reads the cached viewport box
  updated by `ResizeObserver` instead of measuring layout against a large DOM.
- The minimap still draws the full `layout.groups` set on its own canvas, so the
  overview map remains complete even when only a capped window of cards is in the DOM.
  Its background/cards layer is cached and only redrawn when layout, selection, search,
  or theme changes; camera-only redraws copy the cached layer and draw just the
  viewport rectangle.

### Trade-offs (documented)

- At extreme zoom-out where the viewport overlaps more than `MAX_CARDS` cards or
  `MAX_ROWS` lines, offscreen-ranked cards/rows are not in the DOM. The minimap is the
  full overview; panning toward any card brings it into the window; search, palette,
  keyboard navigation, minimap jump, and selection materialize targets on demand.
- Pinning means the focused/selected/editing/search-current/drag paths are always
  instantiated even when far outside the viewport, so accessible focus and drop targets
  keep their real elements. This can briefly exceed the window's geometric set by the
  pinned count (still bounded by selection/edit/drag cardinality, not tree size).
- Unrendered rows are absent from the accessibility tree; the focused row and the
  tab stop are always instantiated, and tree keyboard navigation uses the layout-backed
  `visibleOrder()`/`hasPath()` rather than DOM queries.
- Virtualization changes no layout, spacing, safe-frame, or motion contract (RKS-157,
  RKS-150, RKS-155 remain intact). Card height is now set explicitly from layout; the
  existing flow CSS gives the same comfortable-height geometry (compact `+N more` keeps
  its pre-existing 4 px margin clip).

## Dev perf HUD

`graph.getPerfStats()` reports the last layout, render, frame, and window-sync times
plus instantiated/total card, row, and edge counts. The HUD is off by default and absent
from the DOM unless enabled with `?perf=1` or `window.foldgraph.perf.toggle()` (devtools);
`window.foldgraph.perf.stats()` returns the raw object, `.enable()`/`.disable()` are
explicit toggles. When enabled it updates at most 4 Hz, has `pointer-events: none`,
`aria-hidden="true"`, and shows:
`render <ms> · layout <ms> · frame <ms> · cards <n>/<total> · rows <n>/<total>`.
It is documented in the README performance section.

## Packaged WKWebView sanity check (2026-12-18)

The release app was built with `scripts/build-dmg.sh` (DMG checksum
`8900e4556984e3efb559f5293f03fb559c85b8ff14913c0ba7f4063a73e703bf`), launched from the
mounted DMG copy, and exercised against a 621-file / 63-folder disk fixture (400-row
`00-Big`, 100-item `100-Child`, 10-level `Chain-01`, 60 two-file folders). Because the
CLI host has no macOS Accessibility permission, pointer/keyboard/wheel events were
dispatched through the real DOM handlers inside the packaged WKWebView via WebKit JS
evaluation on a re-signed copy of the same DMG binary (only `get-task-allow` added so
lldb could evaluate JavaScript); the stock DMG app was also launched to verify the clean
Welcome screen.

| Check | Packaged WKWebView result |
| --- | --- |
| Fresh launch | Welcome screen; `perf.enabled() === false`, `#perf-hud` absent from DOM |
| `window.foldgraph.perf.toggle()` | HUD appears, `pointer-events: none`, `aria-hidden="true"`; `render 1.0ms · layout 0.0ms · frame 1.0ms · cards 1/1 · rows 5/5` |
| Reload at `tauri://localhost/?perf=1` | HUD on without console toggle (`perf.enabled() === true`) |
| Select `00-Big` (400 rows) | `render 5.0ms · layout 1.0ms · frame 1.0ms · cards 2/2 · rows 198/463`; 135 of 400 rows instantiated; DOM 1,692 elements |
| Expand 100-child card | Input → settled paint 64 ms; 0 long tasks; rows 100; `render 6.0ms · layout 0.0ms · frame 2.0ms · cards 2/3 · rows 163/168` |
| Collapse 100-child card | 51 ms; 0 long tasks |
| Steady pan/zoom while `00-Big` selected (120 frames) | 60 fps average; p50 17 ms, p95 18 ms (1 ms WKWebView timer resolution), 0 dropped; HUD `frame 1.0ms · cards 2/2 · rows 211/463`; DOM 1,770 |
| Focus retention across row-window shift | Focused `big-226.txt` stayed the same DOM node and `document.activeElement` after a 140 px wheel pan; `big-133..267` → `big-143..277`; only the 10 leaving rows detached, focused row never detached; tab stop stayed `big-226.txt` |
| Search → reveal deep chain | Query `deep-needle` revealed the 10-level chain and marked the row `.is-search-current` in 252 ms including the 200 ms debounce; 11 chain cards instantiated |
| Command palette reveal | `⌘K` → `deep-needle` → Enter selected/focused the deep row, closed the palette, and moved the camera |
| Minimap jump | 168×108 canvas click moved camera; selected deep row stayed instantiated while only 1/12 cards and 1/78 rows remained in the DOM |
| Drag/drop + undo | Dragged `Folder-60` row onto `Folder-06`; ghost/valid drop target shown, move applied on disk, root count 63→62; `⌘Z` restored the folder on disk and in the graph |
| Keyboard tree navigation | `End` selected/focused/materialized the last visible row; `Home` selected/focused the root header; one tab stop |
| Inline rename + undo | `End` then Enter opened the focused inline editor; committing renamed `Folder-60` → `Folder-60-renamed` on disk; `⌘Z` restored it |

## Rust side audit

| Command | Before | After | Notes |
| --- | --- | --- | --- |
| `list_children` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | directory scan + sort run on blocking pool |
| `search_tree` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | BFS walk off the async runtime worker |
| `get_icon` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | icon extraction/decoding off main/worker threads |
| `node_details` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | stat/inspect on blocking pool |
| `snapshot` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | recursive depth-capped walk on blocking pool |
| `watch_dirs` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | notify setup on blocking pool |
| `next_available_name` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | directory probing on blocking pool |
| `reveal`, `open_path`, `reveal_trash`, `open_privacy_settings` | `#[tauri::command(async)]` sync body | `async fn` + `spawn_blocking` | OS calls do not block workers |
| `tree_sizes`, `largest_items` | already `async fn` + `spawn_blocking` | unchanged | share one cancellable size job |
| `apply_plan`, `undo` | already `async fn` + `spawn_blocking` | unchanged | mutation batches off the UI thread |

`#[tauri::command(async)]` only schedules a task; its synchronous body still blocks an
async runtime worker. All heavy commands now use the same `async fn` +
`tauri::async_runtime::spawn_blocking` shape (signatures/arguments/results unchanged).
`src-tauri/tests/perf_test.rs` adds warm-up + median timing ceilings: a synthetic
10,000-entry listing < 150 ms and `search_tree` over a 100-folder / 2,001-file fixture
< 400 ms, both ×3 under `CI=true`, plus a static audit guarding the blocking-dispatch
shape and absence of `#[tauri::command(async)]`.

## Measurement method

`scripts/perf-bench.mjs` serves `src/` and injects an in-memory fake Tauri bus
(generating fixtures in-page) into Playwright Chromium (1600 × 1000 CSS viewport, DPR 1,
`--enable-precise-memory-info`). Each fixture runs in a fresh browser process so GC or
heap state from a previous scenario cannot appear as a frame spike or Long Task in the
next one; click-to-settled paint and Long Task windows are recorded on the page clock
(the capture listener sets `t0`, and tasks starting after the input dispatch are
attributed to the interaction/animation). It prints per-fixture JSON and a budget table
and writes `perf-report.json` (gitignored). Fixtures: flat 1,000-child open root (from
Welcome); 500 / 1,000 / 2,000 / ~10,000-node trees (501 / 1,000 / 2,000 / 10,000
including the search target and 100-child folder extras); 100-child folder; 10-level
chain; 2,000-item listing. Scenarios: Welcome → Open Folder → painted root rows, Load
all, layout, steady pan/zoom, overview pan at 0.25×, wheel/Fit transition, search →
reveal, 100-child expand/collapse with Long Tasks, row window on the 400/2,000-row card,
DOM element count, heap, and `getPerfStats()`.

The earlier baseline run and the before/after table in the build comment use this same
harness. The initial baseline capture before touching `src/` informed the culling
choice (e.g. the 10k tree was 128,021 DOM elements and ~5 fps pan/zoom); the final
baseline worktree rerun confirms those numbers with the finished harness.

Local run:

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --all
CI=true PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --ci
```

Result numbers are included in the RKS-156 build comment. Pure culling invariant tests
live in `scripts/perf-test.mjs` (`npm run test:perf`) and run in CI without Playwright.

## Consequences

- `src/graph.js` exports the pure culling helpers/constants above and `getPerfStats`,
  `ensureElement`, `setDragState`, `setPins` on the graph view; `layoutViolations` stays
  a test-only export.
- `src/drag.js` reports source/target/invalid state (`onDragStateChange`) so the graph
  can reapply classes and pins after window churn or a spring-open structural render.
- `src/app.js` routes `focusDomForPath` through `graph.ensureElement`, wires the HUD, and
  exposes `window.foldgraph.perf`.
- CSS adds `.row-spacer` and `.perf-hud` using design tokens only; no raw spacing,
  type, or radius pixels. `.viewport` uses `overflow: clip` (plus scroll reset) so
  `focus()`/`scrollIntoView` on offscreen tree items cannot scroll the infinite canvas and
  shift the world transform; `.world.is-camera-instant` disables the 100 ms CSS transform
  transition for programmatic non-animated camera jumps while tween/gesture behavior
  stays unchanged.
- The release DOM contains no perf HUD element unless explicitly enabled.
