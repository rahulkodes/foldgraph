# FoldGraph

[![CI](https://github.com/rahulkodes/foldgraph/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rahulkodes/foldgraph/actions/workflows/ci.yml)

A cross-platform desktop app that turns a folder into an interactive directory graph. Open a
folder, see its hierarchy as foldable directory branches, and reorganize files directly from the
graph — drag to move or copy, rename, create folders, and undo.

Built on **Tauri 2 + Rust + vanilla JavaScript** at version **0.1.0**. The source of truth is
`docs/design/PROMPT.md`; the decision is recorded in `docs/decisions/0002-tauri-rewrite.md`.
The retired Electron/React implementation is preserved at the `electron-final` tag and is no
longer the delivery target.

Working titles in source material: the original brief calls the app **Branch**; the UI mock is
labelled **NodeFinder**. This repository calls it **FoldGraph** (the workspace project name).

## Screenshots

Screenshots use synthetic fixtures only (no personal paths or real user files):

![FoldGraph Welcome screen](docs/screenshots/welcome.png)

![FoldGraph coach tip strip](docs/screenshots/coach-tip.png)

![FoldGraph sample workspace graph](docs/screenshots/sample-graph.png)

![FoldGraph showing a folder as a directory graph](docs/screenshots/graph.png)

The RKS-155 light/dark parity matrix for all ten surfaces (graph with selection + search,
inspector, settings, plan sheet, journal, first-run, empty state, context menu, palette, minimap)
plus Comfortable/Compact density views lives under `docs/screenshots/design/` and is regenerated
by the renderer harness with `DESIGN_MATRIX_DIR=docs/screenshots/design`.

## Status

**M1 read-only graph — delivered (T3).** `cargo tauri dev` opens a real folder and renders the v2
branch-group graph:

- **Map v2 layout** ([decision 0003](docs/decisions/0003-viewport-first-layout.md)):
  deterministic, viewport-first 2-D arrangement over the visible tree (204 px cards, 28 px header
  and rows, 64 px column gap / 268 px pitch, 16 px sibling gap, 8 px card inner padding, 16 px
  minimum clearance). The open root's children are balanced across right and left flanks by
  subtree height, each flank stack is vertically centred on its parent's midpoint, and subtrees
  grow outward without crossing the focus. Flank stacks wrap into extra columns when they exceed
  `clamp(560, viewportHeight / fitScale, 1040)` world px, keeping the map landscape-shaped
  (Documents and a 54-child folder fit 16:10 at ≥ 0.6× zoom). The focus card — the selected card,
  otherwise the open root — is centred in the viewport with a 350 ms ease-in-out camera move and
  stays anchored through expansion, collapse, and reflow.
- Files are visible by default. Opening a root lists only its immediate children (depth 1),
  fits the viewport to the first 4 levels (focus depth configurable), and shows a load HUD with
  `Loaded 1 level`, `Load 10 more` (batch size configurable), and `Load all` under a 20-level /
  10,000-node safety cap.
- One DOM group per directory and one inline `<svg>` for edges; real OS icons from `get_icon`;
  symlink, package, hidden, lock, and cloud badges.
- Fold controls, lazy folder expansion, pan, wheel zoom 0.25×–2×, fit, `Cmd/Ctrl+0`, 20 px dot
  grid, and icon+name overview below 0.5×.
- Cards unfold with a five-row preview: an unfolded card shows its first five children plus a
  `+N more` pill. Selecting a card (its header, a row, the pill, or keyboard focus plus the tree
  keys) loads and shows every child with a ~180 ms height change. Disclosure follows selection
  only: selecting elsewhere restores every card that is not an ancestor of the new selection to
  its preview, and an expanded child keeps just its anchor row when the card is previewed. A
  search always opens the full path to its match.
- Generated and vendored folders (`node_modules`, `.git`, `.venv`, `target`, `dist`, `build`,
  `Pods`, …) are marked heavy by Rust and never auto-expand, even when selected: the card stays at
  its preview under a warning that names the item total and offers **Load all**. Only that button
  lists the folder, and the warning then stays away for the rest of the session.
- 44 px toolbar, 200 px floating sidebar with recents and status footer, 260 px inspector,
  breadcrumbs, persisted light/dark/system theme, and the v2 palette tokens.
- Whole-tree name search through the Rust `search_tree` command: case-insensitive substring,
  `show_files`/`show_hidden` honoured, 500 matches and 20 levels maximum. A match in an unopened
  branch loads and unfolds its ancestor chain, every visible match gets an accent ring, the first
  is brought fully inside the 24 px safe frame by the minimum pan over a 350 ms camera move, and
  Enter/Shift+Enter cycle matches while Esc clears the query, rings, and count.
- Camera contract: the focus card (selected card, else open root) is the visual centre — opening
  a root focuses and fits around it, selecting a card centres it with a 350 ms ease-in-out move
  (zooming out to fit only when the card exceeds the 24 px safe frame, never below 0.5×).
  Expansion/collapse reflow keeps the focused card anchored without a refit teleport. Search and
  keyboard reveals still use the 24 px screen-space safe frame with the minimum pan. Fit
  (`Cmd/Ctrl+0` / Fit) pads content by 32 px, centres it, and clamps zoom to 0.5×–1.5×; manual
  panning keeps at least `min(content, max(160 px, 20%))` of the graph visible; zoom stays
  0.25×–2×. Programmatic moves tween 180–350 ms ease-in-out unless reduced motion or Animations
  off applies them instantly.
- Inspector with name, kind, path, size, modified date, permissions, symlink target, Reveal,
  Open, and Copy Path. Folder sizes are calculated on request (RKS-154), never automatically.
- On-demand size insight (RKS-154): selecting a folder offers **Calculate size**, which runs the
  iterative Rust `tree_sizes` walk on a worker thread with throttled `size-progress` events and an
  inline **Cancel** control (progress updates in place so Cancel keeps focus and stays clickable),
  then shows `4.2 GB · 1,204 files` plus explicit `partial` (count of
  unreadable items), `capped` (250,000-entry / 64-level limits), and `skippedHeavy` notes. Results
  are cached per session by root + path and invalidated by watcher changes, mutations, and reloads;
  files keep their own size without a button. A heavy folder's warning keeps **Load all** and adds
  a separate **Calculate size** that sends `includeHeavy: true` without listing the folder. Known
  sizes appear on folder card headers (`54 items · 4.2 GB`) and, after a root scan, the sidebar
  footer shows `Total: 12.4 GB · 8,310 items` with a `partial` indicator.
- Sorting (RKS-154): a toolbar sort field and ascending/descending toggle plus View → Sort By
  (Name, Size, Modified, Kind, Sort Descending) reorder every card, including `+N more` previews;
  selection and expanded state stay path-keyed and unaffected. Folders and files sort together
  (interleaved, matching the Rust name order), with Name asc the default and deterministic name
  tiebreaks for every key. Size uses known sizes only: files use their own size and folders use a
  calculated total; folders without a size sort after known items in **both** directions and show
  a subtle `?` instead of being treated as zero. `sortBy`/`sortDir` persist in settings and across
  restarts.
- Largest-items panel (RKS-154): the toolbar **Largest** button docks a non-modal
  **Largest in this tree** panel that runs the bounded `largest_items` scan of the root (heavy
  folders skipped, same limits) with progress and **Cancel**, labels partial/capped/skipped-heavy
  results, lists the top 10 with bars, bytes, and percent of total, and expands to the top 100 via
  **Show all**. Clicking an entry loads and reveals its card and selects it (falling back to the
  deepest loaded ancestor with a toast when a truncated listing hides the leaf). Closing the panel,
  starting another job, or changing/closing the root cancels the active scan.
- First-run experience (RKS-153): a centred Welcome surface with the product mark, promise, Open
  Folder…, Try a sample workspace, and recents with relative last-opened times; fresh profiles get
  three sequential coach tips once after their first root open; empty folders say “This folder is
  empty” with a New Folder action; permission/error notes have a labeled Retry; missing recents
  show an inline error plus Remove from recents. The Rust `create_sample_workspace(reset)` command
  builds a safe, deterministic 84-node tree under the app data dir (nested projects, documents,
  media, 14-item Downloads, heavy `node_modules`, empty folder, deep chain) and records it as a
  recent.
- Launch shows Welcome with recents; `Reopen last folder at launch` in Settings → Startup is
  opt-in and defaults off (the launch path never scans disk unless enabled). Closing a root keeps
  it closed on the next launch.

**M2 direct manipulation — delivered (T5).** On top of the read-only graph:

- Multi-select with Cmd/Ctrl-click and Shift-click ranges across directories; pointer-drag a row
  or group header onto a folder row, group header, breadcrumb, or sidebar root. 2 px dashed
  accent ring + slight scale; drag ghost shows one name or “N items”.
- Option/Alt copies. Same-directory drops are no-ops, file rows are never drop targets, and a
  folder cannot be dropped into itself or a descendant (blocked before planning).
- Spring-load: hovering a collapsed folder for 600 ms during a drag opens and loads it.
- External drop-in from Finder: the window records the OS batch in Rust and the renderer may only
  reference it by `dropId` + indices. Same-volume moves, cross-volume copies, Option forces copy.
  The window bridge converts native drag coordinates to CSS pixels once (AppKit points on macOS,
  physical pixels on Windows) and reports the live Option/Alt state, so a Retina window and a
  Finder Option-drag behave like internal drags.
- Inline rename on Return/F2/context menu (select-all, Escape reverts, case-only renames through
  the engine's temporary name) and inline New Folder (`Cmd/Ctrl+Shift+N`).
- Move to Trash through the `trash` crate, with confirmation for folders and multi-selections,
  and a toast with Reveal; trash is intentionally not undoable.
- Conflict sheet: Keep Both (default), Replace (second destructive confirmation), Skip, Cancel,
  Apply to all. Keep Both asks Rust for the first free name and keeps names unique per batch.
- Per-item progress with “Stop after current item” and a batch summary.
- Undo/redo for move, copy, rename, and new folder: toolbar segmented pill, `Cmd/Ctrl+Z`,
  `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`, and the toast action. One undo entry per applied batch.
- DOM context menu (right-click / Shift+F10): Open, Reveal, Rename, New Folder, Copy, Move To…,
  Move to Trash, Copy Path, Get Info.

**M3 agent seam — delivered (T7).** The commands, approval model, Plan Sheet, Journal, and adapter
documentation:

- `snapshot` is depth-capped at 4, skips symlinks, caps at 5,000 nodes, and returns stable JSON.
- `plan_ops`/`plan_import` → `apply_plan` → `undo` is the only mutation path. `apply_plan` takes
  `approval: "user" | "automation"`; automation is refused unless the user enabled it for that
  root. The opt-in persists in `app_data_dir/settings.json`, keyed by canonical root path, and
  defaults to off (a missing or corrupt file is off).
- Planned steps carry `sourceBytes` so the Plan Sheet and an adapter can show bytes involved
  without a second read.
- The Plan Sheet reviews every step as a source → destination row with operation, bytes, conflict
  badge, and warning. It opens whenever a plan has a conflict or warning (including warning-only
  duplicate drops); clean drags keep the direct-apply path. Exists rows choose Keep Both /
  Replace / Skip with Apply to all; Reject applies nothing; Approve re-plans with the decisions and
  then calls `apply_plan`, so validation, TTL, and fingerprints stay authoritative. Hovering or
  focusing a row rings the source and destination nodes in the graph.
- The toolbar Journal pill opens a read-only sheet of recent entries: timestamp, actor, operation,
  source → destination, result/error, plan id, and undo token. Refresh and Close only.
- `docs/agent-adapter.md` documents the exact command signatures, JSON shapes, approval semantics,
  plan lifecycle, and security boundary for a future local process or MCP host. No server is
  implemented; there is no HTTP listener or network surface.

**M4 interaction and polish — delivered (T8).** The native shell around the graph:

- Native Tauri menus (App, File, Edit, View, Go) with platform accelerators. `on_menu_event` emits
  one `menu-action` event that shares a single dispatcher with the webview shortcuts, so the two
  channels cannot double-fire. Enabled and checked items follow selection, undo/redo, filters,
  inspector, and root state; Go → Recents is rebuilt whenever the recents list changes.
- The node context menu keeps the nine T5 actions and adds arrow/Home/End/Enter/Tab/Escape handling.
- Settings sheet: focus depth 1–20 (default 4), load batch size 1–20 (default 10), **Density**
  (Comfortable 28 px rows/header default, or Compact 24 px), show files
  (on by default), show hidden, confirm before Trash, animations, Startup → Reopen last folder at
  launch (default off), per-root automation, and reset recents. Initial depth was removed by
  RKS-62: opening a root always starts at depth 1 and a legacy `defaultDepth` field is accepted
  but ignored. Values persist to
  `app_data_dir/settings.json`; a profile written before settings were versioned is upgraded once
  to `showFiles: true` (RKS-64) and stamped `settingsVersion: 1`, after which the Show files
  toggle wins and persists. Missing fields take the new defaults. Failed writes roll the UI back.
- Keyboard navigation over the visible graph in layout order: Up/Down, Left/Backspace/Right
  (collapse-or-parent, expand-or-first-child), Home/End, Return rename, Space opens the inspector
  preview, Numpad Enter or Cmd/Ctrl+Down opens the item, Cmd/Ctrl+Delete trashes with confirmation,
  Cmd/Ctrl+0 fits, and Cmd/Ctrl+Z / Shift+Cmd/Ctrl+Z undo/redo. Navigation is ignored while typing
  or while a sheet or menu owns focus.
- Accessibility: `tree`/`treeitem`/`group` roles with levels, expanded/selected state and readable
  labels; one polite `aria-live` announcer (assertive for errors); labelled icon-only controls;
  visible focus rings across toolbar, graph, menus, inspector, and sheets; modal focus trapping;
  `prefers-reduced-motion` plus the in-app animations toggle.
- Window size and position are saved to `app_data_dir/window-state.json` in physical pixels,
  clamped into a live monitor's work area and never below 800×560, and restored before the first
  frame. Transient minimized/maximized/fullscreen geometry is not saved.
- The retired M4 first-run modal sheet was replaced in RKS-153 by the Welcome surface and
  non-modal coach tips; `firstRunComplete` and `tipsComplete` still persist so existing profiles
  skip onboarding. The FoldGraph mark replaces the Tauri scaffold icon set; macOS uses the overlay
  titlebar with a traffic-light inset while Windows/Linux keep native frames.

**M4 packaging and release readiness — delivered (T9).** Installers, release metadata, and the
packaging runbook:

- `scripts/build-dmg.sh` builds the ad-hoc-signed `FoldGraph.app` (`cargo tauri build --bundles app`),
  verifies its signature, creates a verified `.dmg` with `hdiutil`, and writes a `.sha256`
  checksum. Tauri's `bundle_dmg.sh` DMG step is bypassed because it fails on this macOS
  (deprecated `hdiutil` forms, `couldn't unmount ... Resource busy`). Pushing a `v*` tag
  publishes the DMG + checksum to GitHub Releases via `.github/workflows/release.yml`; see
  [Build and package](#build-and-package). No signing identity or notarization credentials are
  committed; the Developer ID path is documented in `docs/packaging.md`.
- Platform bundle files: macOS `app` + `dmg` (`tauri.macos.conf.json`), Windows NSIS with per-user
  install and the WebView2 download bootstrapper (`tauri.windows.conf.json`), Linux AppImage +
  `.deb` with the WebKitGTK/GTK/`gio` dependencies (`tauri.linux.conf.json`).
- Release metadata: version `0.1.0`, identifier `com.foldgraph.app`, publisher, copyright,
  `Productivity` category, proprietary `LICENSE`, and `README.md` + `LICENSE` copied into the
  bundle resources.
- `src-tauri/Info.plist` adds the five macOS Files-and-Folders usage strings (Desktop, Documents,
  Downloads, removable volumes, network volumes).
- README now covers architecture, the command contract, dev/build/package commands, the agent
  seam, release metadata, screenshots, and the three-platform QA checklist. Windows and Linux
  packaging are configured but **unverified**: there is no Windows or Linux build host here.

**M2 reactivity and resilience — delivered (T6).** The watcher/focus fallback and the
error/permission surfaces:

- `notify` watches exactly the open root plus expanded folders, non-recursively. Events are
  coalesced per directory for 250 ms, then `fs-changed` re-lists only that directory; a burst of
  writes or a rename produces one patch, never a whole-tree rescan.
- Window focus / visibility re-lists the root and expanded directories as a fallback, patches
  nodes in place, and preserves selection, pan, and zoom (`reloadAfter` is never called).
- Deleting or moving a root shows the Locate/Close banner; Close returns to the welcome screen
  and Locate reopens the picker.
- A collapsed or removed subtree drops out of the graph instead of leaving stale rows; external
  rename/delete inside an expanded folder is reflected by the next listing.
- Cross-volume moves report their copy → verify → trash step in the progress sheet. A failed copy
  keeps the source and names the failing path; a failed source-trash removes the verified copy.
- Every per-item failure keeps the failing path and OS error, with hints for PermissionDenied,
  NotFound, AlreadyExists, DirectoryNotEmpty, StorageFull, CrossesDevices, read-only volumes, and
  Windows sharing/lock violations (retried once after 150 ms). A missing `gio` on Linux adds an
  install hint.
- macOS TCC: a permission failure inside Desktop, Documents, Downloads, or `/Volumes` shows a
  one-time Grant Access / Dismiss banner. Automatic focus rescans skip the denied directory until
  Grant Access + a real focus (or an explicit Retry), so the OS prompt cannot loop.
- Linux Keep Both and plan conflict checks use case-sensitive names; macOS/Windows keep their
  case-insensitive rules.

Everything reads and mutates through the Tauri commands listed below. The renderer has no
filesystem API.

## Stack

- **Tauri 2** desktop shell; the Rust backend owns every OS and filesystem operation.
- **Vanilla JavaScript (ES modules) + plain CSS** in `src/`, served as static assets. No npm
  dependencies, bundler, TypeScript, or React/Vue/Svelte. The root `package.json` only marks the
  sources as ES modules for `node --test`; there is no install step.
- Rust crates: `tauri` 2, `serde`, `serde_json`, `rfd`, `file_icon_provider`, `trash`, `notify`,
  `uuid`, `chrono`, and `opener` (validated paths only). `tauri-build` is the build dependency.
- `src-tauri/src/core` stays free of `tauri` imports so scanning and the future agent adapter
  remain testable and portable.
- `capabilities/default.json` grants only `core:default`; there is no `fs`, `shell`, or `http`
  plugin and no remote content.

## Architecture

FoldGraph is four layers, with a single command boundary between the UI and the filesystem:

1. **Renderer (`src/`)** — static HTML/CSS/ES modules served as-is. It holds state in
   `store.js`, computes the focus-centred, flanked Map v2 layout in `graph.js` (pure
   `computeLayout` + anchored `reconcileLayout` + camera plans), tracks the last rendered preview
   signature in `app.js` so selection disclosure matches the DOM, and calls only named Tauri
   commands through `window.__TAURI__.core.invoke`. Layout stays a pure full-tree function while
   the DOM is virtualized: viewport culling, keyed element pools, row windowing with explicit
   spacers, and pinned focus/selection targets keep the canvas large-tree fluent (RKS-156,
   [decision 0004](docs/decisions/0004-performance-budgets-and-culling.md)). It receives no path
   or filesystem API and does no I/O.
2. **Command surface (`src-tauri/src/commands.rs`)** — one `#[tauri::command]` per operation,
   thin wrappers that validate arguments and delegate to the managed `AppState`
   (`src-tauri/src/state.rs`).
3. **Core (`src-tauri/src/core/`)** — testable filesystem logic with no `tauri` imports: scanning,
   root registry, path containment, name validation, plan/apply/undo, cross-volume transfer,
   journal, settings, window state, icons, watchers, and permission hints. The integration tests
   in `src-tauri/tests/` exercise this layer directly.
4. **Native shell (`main.rs`, `menu.rs`, Tauri)** — window creation and restoration, native menus,
   OS drag-and-drop, app-data paths, and the platform bundle.

Data flows one way through the command bus: a folder is opened into the root registry, the
renderer lists one directory at a time (`list_children`) or requests a depth-capped `snapshot`,
and every mutation goes `plan_ops` / `plan_import` → `apply_plan` → `undo`. Plans carry a
five-minute TTL and are revalidated at apply time; every applied batch writes a JSONL journal
entry and returns an undo token. Rust emits `icon-ready`, `fs-changed`, `op-progress`,
`size-progress`, and `scan-error` events back to the renderer. The watcher re-lists only changed
directories (250 ms debounce), with window focus as a fallback.

## Agent adapter

The agent seam is already the app's only mutation path: `snapshot`, `plan_ops`, `plan_import`,
`apply_plan`, `undo`, and `journal_tail`. A future local process or MCP host would call the same
Tauri command bus the UI calls — there is no second code path, no HTTP listener, and no network
surface in v1. `apply_plan` takes `approval: "user" | "automation"`; `"automation"` is refused
unless the user enabled automation for that root (default off, persisted in
`app_settings`/`settings.json`). [`docs/agent-adapter.md`](docs/agent-adapter.md) defines the exact
JSON shapes, plan lifecycle, approval rules, and security boundary.

## Run locally

Prerequisites: a Rust toolchain and the Tauri CLI 2 (`cargo tauri --version`; install with
`cargo install tauri-cli --version "^2"`). There is no Node install step.

```bash
cd src-tauri
cargo tauri dev      # compile and open the FoldGraph window
```

The first `cargo tauri dev` compiles the Tauri dependency tree and can take several minutes.
Stopping it with Ctrl+C closes the app.

## Build and package

### macOS: one-command DMG

From the repository root:

```bash
scripts/build-dmg.sh   # builds FoldGraph.app, verifies it, makes DMG + .sha256
```

The script defaults `APPLE_SIGNING_IDENTITY="-"` (ad-hoc), runs
`cargo tauri build --bundles app` to build only the app bundle, verifies
`codesign --verify --deep --strict` and `Identifier=com.foldgraph.app`, stages `FoldGraph.app`
with an `/Applications` symlink, creates the DMG with
`hdiutil create -volname FoldGraph -srcfolder … -ov -format UDZO`, runs `hdiutil verify`, and
writes `FoldGraph_<version>_<arch>.dmg.sha256` next to the DMG. Pass `--no-build` to package an
existing `src-tauri/target/release/bundle/macos/FoldGraph.app`. A Developer ID identity plus
Apple notarization variables is passed through to Tauri (see `docs/packaging.md`).

Tauri's own DMG step is bypassed because its `bundle_dmg.sh` uses deprecated `hdiutil` forms
and fails on this macOS with `hdiutil: couldn't unmount "disk10" - Resource busy`, leaving a
mounted volume behind. Building with `--bundles app` skips it; the script cleans up its
staging directory and never detaches a volume it did not attach.

Verify a downloaded/local checksum from the DMG folder:

```bash
cd src-tauri/target/release/bundle/dmg
shasum -a 256 -c FoldGraph_0.1.0_aarch64.dmg.sha256
# FoldGraph_0.1.0_aarch64.dmg: OK
```

### Other platforms and manual builds

Tauri merges the platform bundle file next to `tauri.conf.json`. Without
`APPLE_SIGNING_IDENTITY`, Tauri leaves the `.app` unsigned: only the executable keeps the
compiler's linker signature, the code identifier falls back to `foldgraph` instead of
`com.foldgraph.app`, the hardened-runtime flag is absent, and `codesign --verify --deep --strict`
fails. `-` is an ad-hoc signature; substitute a Developer ID identity when one is available.

```bash
cd src-tauri
APPLE_SIGNING_IDENTITY="-" cargo tauri build --bundles app   # macOS app only
cargo tauri build                                           # Windows and Linux
```

Artifacts land under `src-tauri/target/release/bundle/`:

| Platform | Targets | Artifact | Status |
| --- | --- | --- | --- |
| macOS 14+ | `app`, `dmg` | `macos/FoldGraph.app`, `dmg/FoldGraph_0.1.0_aarch64.dmg` (+ `.sha256` from the script) | Built and launched here (ad-hoc signed) |
| Windows 10/11 | `nsis` | `nsis/FoldGraph_0.1.0_x64-setup.exe` | Config only; not built (no Windows host) |
| Linux (Ubuntu 24.04) | `appimage`, `deb` | `appimage/FoldGraph_0.1.0_amd64.AppImage`, `deb/FoldGraph_0.1.0_amd64.deb` | Config only; not built (no Linux host) |

The local macOS build is ad-hoc signed and **not notarized**, so Gatekeeper rejects it on other
Macs. A Developer ID build needs an Apple Developer certificate and notarization credentials the
owner must supply. The exact `APPLE_SIGNING_IDENTITY`, `APPLE_ID` / API-key, `notarytool`, stapling,
Windows NSIS/WebView2, and Linux `gio`/FUSE commands are in [`docs/packaging.md`](docs/packaging.md).
No certificates, credentials, or signing environment variables are committed.

**Cut a release:** tag a commit that is on `main` and push the tag:

```bash
git tag v0.1.0 && git push origin v0.1.0
```

`.github/workflows/release.yml` runs the tests and `scripts/build-dmg.sh`, uploads the DMG and
`.sha256` as workflow artifacts, and creates a GitHub Release with generated notes. A manual
**Release** workflow dispatch builds artifacts only without a tag, or publishes an existing tag
via its optional `tag` input; the workflow fails if the tag's commit is not on `main`.

Tauri warns that the bundle identifier `com.foldgraph.app` ends in `.app` and is therefore not
recommended; the identifier is a release requirement here and is kept intentionally.

## Verify

Run from `src-tauri/` (the Cargo project root). These are the CI-ready commands; there is no
`npm install` step:

```bash
cd src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
APPLE_SIGNING_IDENTITY="-" cargo tauri build --bundles app   # macOS app only; scripts/build-dmg.sh packages the DMG
```

Run the pure renderer regression suites from the repository root — `test:layout` (layout/camera
contract), `test:navigation` (shortcuts, palette, minimap), `test:insight` (sort comparators,
unknown-size ordering, cache invalidation, formatting), `test:design` (density metrics/compact
layout, truncation, ARIA shortcut mapping, raw-pixel token audit), `test:perf` (pure culling
window math, row windows, caps, pinning and DOM-bound invariants), and `test:contrast` (WCAG AA
token-pair audit in both light and dark themes):

```bash
npm run test:layout
npm run test:navigation
npm run test:insight
npm run test:design
npm run test:perf
npm run test:contrast
```

Tests create temporary trees only; they never touch real user folders. The renderer has no
separate lint/build step because it is plain ES modules served as-is.

### Performance benchmark and dev HUD

`scripts/perf-bench.mjs` (RKS-156) measures the large-tree budgets against the real `src/`
modules in headless Chromium with an in-memory fake Tauri bus: a flat 1,000-child open root,
500 / 1,000 / 2,000 / ~10,000-node trees, a 100-child folder, a 10-level chain, and a 2,000-item
listing. It reports root-open → first content, Load all, layout CPU for 5,000 cards, steady
pan/zoom and 0.25× overview frame times (p50/p95/average fps/dropped), wheel/Fit transition,
search → reveal, 100-child expand/collapse (settled paint + Long Tasks), row windowing, JS heap,
DOM element count, and `getPerfStats()`. Results print as JSON + a budget table and are written to
the gitignored `perf-report.json`. Budget constants live in `BUDGETS` at the top of the script (and
are documented in [`docs/decisions/0004-performance-budgets-and-culling.md`](docs/decisions/0004-performance-budgets-and-culling.md)):

```bash
# Full local suite (Playwright is an optional peer; nothing is installed in this repo)
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --all

# CI smoke: 500-node fixture bundle with documented tolerant thresholds (exits nonzero on fail)
CI=true PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/perf-bench.mjs --ci
npm run perf:bench            # same as --all
npm run perf:bench:ci         # same as --ci
```

The **dev perf HUD** is off by default and absent from the DOM unless enabled with `?perf=1` or
from devtools (`window.foldgraph.perf.toggle()`, `.enable()`, `.disable()`, `.stats()`). The
packaged release-app WKWebView sanity numbers (HUD off by default, `?perf=1` and console toggle,
culling, focus retention, drag/search/keyboard/rename/minimap checks) are recorded in
[`docs/decisions/0004-performance-budgets-and-culling.md`](docs/decisions/0004-performance-budgets-and-culling.md).
When enabled it shows last render/layout/frame time (ms) and instantiated cards/rows against
layout totals at ≤ 4 Hz,
with `pointer-events: none` and `aria-hidden="true"`. `window.foldgraph.graph.getPerfStats()`
always exposes the same counters (`layoutMs`, `renderMs`, `frameMs`, `windowSyncMs`,
`instantiatedCards/totalCards`, `instantiatedRows/totalRows`, `instantiatedEdges/totalEdges`) for
regression debugging. The renderer harness also checks the HUD is absent unless toggled, updates
with live stats, and removes itself when disabled.

## Command surface

Every call goes through `window.__TAURI__.core.invoke`. Commands marked *(async)* are `async fn`s
that offload blocking filesystem/OS work with `tauri::async_runtime::spawn_blocking`, so neither
the webview/main thread nor an async runtime worker stalls; see
`docs/decisions/0004-performance-budgets-and-culling.md` for the thread audit.

| Command | Purpose |
| --- | --- |
| `app_info` | Product name and version |
| `pick_folder` | Native folder picker; opens and returns the root |
| `open_root(path)` | Open an existing folder by path |
| `close_root(rootId)` | Close a root and clear its launch pointer |
| `recents` | Most-recent roots, newest first |
| `current_root` | Root to reopen at launch when `reopenLastRoot` is enabled, or `null` |
| `list_children(rootId, dir)` *(async)* | One directory's sorted children + entry total |
| `search_tree(rootId, query, showFiles, showHidden)` *(async)* | Whole-tree name search, 500 matches / 20 levels, skips unreadable directories |
| `tree_sizes(rootId, paths, maxNodes?, maxDepth?, includeHeavy?, jobId?)` *(async)* | Recursive bytes/files/folders for one or more in-root paths, off the UI thread; emits `size-progress` |
| `largest_items(rootId, path, limit?, maxNodes?, maxDepth?, includeHeavy?, jobId?)` *(async)* | Bounded post-order rank of the largest descendants (default 100, cap 200); shares the single size job and emits `size-progress` |
| `cancel_size_job(jobId)` | Cancel the active size job when `jobId` matches; returns `true` when cancelled |
| `watch_dirs(rootId, dirs)` *(async)* | Replace the watched expanded-directory set; emits `fs-changed` |
| `permission_hint(rootId)` | macOS TCC area hint for a root, or `null` |
| `open_privacy_settings()` *(async)* | Open Files and Folders privacy settings (macOS) |
| `get_icon(rootId, path)` *(async)* | Real OS icon as a data URL |
| `node_details(rootId, path)` *(async)* | Permissions, symlink target, size, modified time |
| `reveal(rootId, path)` *(async)* | Reveal the link itself in Finder/Explorer |
| `open_path(rootId, path)` *(async)* | Open a resolved in-root target |
| `snapshot(rootId, depth)` *(async)* | Depth-capped snapshot; child counts derive from collected children |
| `plan_ops(rootId, ops)` | Validate operations, detect conflicts, store a 5-minute plan |
| `plan_import(rootId, dropId, destinationDir, mode, items)` | Plan a move/copy from a recorded OS drop batch |
| `next_available_name(rootId, dir, name)` *(async)* | First free `name 2.ext` / `name 2` for Keep Both |
| `apply_plan(rootId, planId, approval)` *(async)* | Revalidate and execute; emits `op-progress` per step |
| `undo(rootId, token)` *(async)* | Reverse a completed batch, newest first |
| `stop_plan(planId)` | Ask a running apply to stop after the current item |
| `reveal_trash()` *(async)* | Reveal the platform Trash folder for the toast |
| `journal_tail(limit)` | Newest-first JSONL journal entries, capped at 500 |
| `root_settings(rootId)` | Automation opt-in for one root |
| `set_root_automation(rootId, enabled)` | Persist a root's automation opt-in (`settings.json`) |
| `app_settings()` | Persisted app preferences (depth, filters, trash confirm, animations, first-run/tips, startup, minimap, sortBy/sortDir) |
| `update_settings(patch)` | Validate and persist a partial preferences update |
| `create_sample_workspace(reset?)` | Create/reuse the safe synthetic sample under app data and open it as a root |
| `remove_recent(path)` | Remove one recent entry and clear its launch pointer without closing the open root |
| `reset_recents()` | Clear recents and the launch pointer without closing the open root |
| `window_state()` | Saved window geometry, or `null` on first run |
| `save_window_state(geometry)` | Persist outer window geometry in app data |
| `set_menu_state(state)` | Enable/check native menu items from the renderer's selection/history snapshot |

Size commands (`tree_sizes`, `largest_items`) run via `spawn_blocking` and share one active job:
starting either cancels and supersedes the previous job, `cancel_size_job` only cancels a matching
`jobId`, and `close_root` cancels the active job. Paths resolve through `resolve_leaf` inside the
open root; per-entry `EACCES`/`ENOENT` failures count as `errors` and set `partial` instead of
failing the command. Walks are iterative, skip symlinks, use default/clamped limits of 250,000
nodes and 64 levels (`capped: true` when hit), and skip heavy folders (`node_modules`, `.git`,
`target`, …) unless `includeHeavy: true` is explicit (`skippedHeavy: true`). Progress events
`size-progress { jobId, done, totalBytes }` are throttled to at most every 100 ms.

`plan_ops`/`plan_import` accept only paths (or recorded drop indices) inside the open root and
store the normalized plan in Rust. Each `PlannedStep` carries `conflict`, `warning`, and
`sourceBytes` (regular-file size, `null` for folders/links/`mkdir`). `apply_plan` takes
`approval: "user" | "automation"`; automation is refused unless `set_root_automation` persisted the
root's canonical path, which defaults to off and survives restarts. `apply_plan` revalidates every
step, the affected directory fingerprints, and the plan's five-minute expiry before the first
mutation; a stale plan is rejected and the caller must re-plan. Cross-volume moves copy, verify,
then trash the source. Trash steps are never undoable; destructive Replace sends the old item to
Trash first. The Plan Sheet is the UI review surface and the only place `approval: "user"` comes
from; it re-plans decisions and never bypasses validation. `docs/agent-adapter.md` is the adapter
contract and includes the JSON examples.

Path rules: `resolve_leaf` canonicalizes the parent, keeps the last component un-followed, and
proves containment for inspector/reveal. `open_path` uses `resolve_existing`, which follows links
and rejects targets outside the root. External drop sources are validated by canonical parent +
un-followed leaf (they are outside the root) and are only ever accepted through `dropId` indices
the window recorded from the OS.

Watcher rules: `watch_dirs` always includes the canonical root, skips symlinks and vanished
directories, dedupes, and caps the set at 512. Notify callbacks only touch an in-memory pending
map; a ticker settles each directory for 250 ms and emits `{rootId, dir, removed}`. `removed` is
computed from `dir.is_dir()` at emit time. `close_root` drops that root's watcher and pending
events. Renderer refresh is one `list_children` per changed directory; focus is a fallback for
missed events.

Snapshots read each directory once: a folder's `childCount` is derived from the children already
collected, and a folder at the snapshot depth limit reports an unknown count (`null`) instead of
triggering a second listing.

## Release metadata

- Version `0.1.0`, kept in sync between `src-tauri/tauri.conf.json` and `src-tauri/Cargo.toml`.
- Bundle identifier `com.foldgraph.app`; product name `FoldGraph`; publisher `FoldGraph`;
  category `Productivity`; copyright and proprietary license metadata in `tauri.conf.json`.
- Icon set in `src-tauri/icons/` (`icon.icns`, `icon.ico`, `32x32`, `64x64`, `128x128`,
  `128x128@2x` (256 px), and `icon.png` (512 px), plus the Windows Store logo sizes), generated
  from `src-tauri/app-icon.svg`.
- The proprietary [`LICENSE`](LICENSE) and this `README.md` are copied into the bundle resources;
  `LICENSE` is also the bundle license file. No secrets, certificates, or credentials are bundled.
- Platform targets and installer options live in `tauri.macos.conf.json`,
  `tauri.windows.conf.json`, and `tauri.linux.conf.json`; `src-tauri/Info.plist` adds the macOS
  Files-and-Folders usage strings.

## Layout

```
src/                      static renderer, served as-is by Tauri
  index.html              toolbar, floating sidebar, canvas, inspector, welcome shell
  style.css               light/dark tokens, layout, groups, rows, inspector, states
  app.js                  boot, explicit render loop, events, command wiring
  store.js                state, multi-selection, listing/tree selectors, filters, search
  graph.js                pure layout + DOM groups + edges + pan/zoom/fit/overview + inline editors
  drag.js                 pointer drag, drop targets, ghost, spring-load, external drop hookup
  ops.js                  plan/conflict/apply/progress flow, undo/redo stacks, refresh
  insight.js              pure child-sort comparator, unknown-size rules, size summaries, cache invalidation
  ui.js                   welcome, coach tips, sidebar, breadcrumb, inspector, sheets, context menu, toast
  icons.js                inline SVG chrome icons and image fallbacks
  format.js               bytes, dates, relative times, kinds, breadcrumbs, paths, friendly errors
  favicon.svg             app mark used by the webview
  theme-boot.js           pre-paint light/dark/system seed from localStorage
src-tauri/
  Cargo.toml              Rust dependencies (closed list)
  build.rs                tauri-build
  tauri.conf.json         product name, identifier, window, CSP
  capabilities/           least-privilege window capability
  icons/                  generated app icons
  src/
    main.rs               builder, managed state, command registration, window drag-drop,
                          menu install, window-geometry restore/save
    menu.rs               native menu construction, ids, accelerators, recents, enabled/checked state
    state.rs              testable service layer behind the commands
    commands.rs           the Tauri command surface
    core/
      scan.rs             one-level listing + snapshot
      roots.rs            root registry, recents, opt-in last-root reattach, remove_recent
      sample.rs           deterministic synthetic onboarding workspace under app data
      path_safety.rs      root containment, resolve_leaf, recorded external leaves
      inspect.rs          permissions, symlink target, size, modified time
      icons.rs            real OS icons + PNG cache
      watch.rs            per-directory notify watcher, 250 ms debounce, fs-changed
      errors.rs           path + OS error mapping and hints
      permissions.rs      macOS TCC area classifier and Settings pane
      plan.rs             operation model, validation, conflicts, import planning
      apply.rs            revalidate, execute, progress, undo tokens, cross-volume transfers
      undo.rs             reverse completed steps newest-first
      names.rs            platform name validation and case-only rename support
      journal.rs          JSONL append + rotation
      settings.rs         app preferences + persisted per-root automation opt-in
      sizes.rs            iterative folder-size and largest-items walkers, caps, flags, job registry
      window_state.rs     window geometry parse/save/clamp, pure and testable
docs/                     product brief, decision records, design mocks, adapter guide
```

## Manual QA

The development checklist records what was exercised on macOS during M1–M4. The packaged-app
checklist covers all three platforms; Windows and Linux are explicitly unverified because there
is no Windows or Linux host for this machine.

### Development QA (macOS)

Use a temporary folder with nested folders, a few files, `.hidden/`, `Sample.app`,
`Link -> .`, `loop -> .`, an unreadable folder, and a 1,000-file tree.

1. `cd src-tauri && cargo tauri dev`, Open Folder, and confirm the grouped columns
   (204/268/28 with ≥16 px clearance between cards).
2. Fold/unfold a group, expand a collapsed folder, pan, zoom to both limits, press `Cmd+0`.
3. Zoom below 50% and confirm badges/counts/chevrons disappear.
4. Search a name that exists in an unopened branch: the full path opens, the match is ringed and
   brought inside the 24 px safe frame by the minimum pan, and the count is correct; Enter cycles,
   Esc clears the query and highlights.
5. Toggle files and hidden; select a file and check permissions, size, modified, and Copy Path.
6. Reveal and Open a file; with a locked folder, confirm the lock badge and permission note.
7. Cycle light → dark → system and restart; with Settings → Startup → Reopen last folder at launch
   enabled the last root returns, and with it off (the default) launch shows Welcome with recents.

### M2 direct manipulation QA

Create a fixture under `$TMPDIR/foldgraph-t5` with nested folders, duplicate basenames, a
case-only rename target, and a file outside the root for the Finder drop.

1. Cmd/Ctrl-click several rows across groups, Shift-click a range, and confirm every selected row
   is tinted, the inspector follows the primary, and drag shows “N items”.
2. Drag the selection onto a folder row, a group header, a breadcrumb segment, and the sidebar
   root; confirm the dashed ring and that one Undo restores all moved items.
3. Hold Option and drop to copy; drop onto the source folder and confirm nothing changes.
4. Drag a folder onto its own descendant and confirm the toast blocks it before any plan.
5. Hover a collapsed folder during a drag for 600 ms and confirm it opens as a target.
6. Rename on Return, select-all on open, Escape reverts; rename `case.txt` to `CASE.TXT`; rename to
   an existing/invalid name and confirm the editor stays open with the warning.
7. `Cmd/Ctrl+Shift+N` and the context menu create a folder in the selected folder and at the root.
8. Trash a file, a folder, and a multi-selection; confirm only the folder/multi cases ask first,
   the toast offers Reveal, and Undo does not resurrect trashed items.
9. Trigger an Exists conflict, leave Keep Both (default), then try Replace and confirm the second
   destructive sheet. Check Skip, Cancel, and Apply to all.
10. A 50-file range move reports per-item progress; press Stop after current item mid-batch and
    confirm the remainder is skipped and the summary counts completed/failed.
11. Undo/redo from the toolbar, `Cmd/Ctrl+Z`, `Cmd/Ctrl+Shift+Z`, `Ctrl+Y`, and the toast action;
    confirm one entry per batch and that a failed undo stays available to retry.
12. Right-click a row and exercise all nine items; Shift+F10 opens the same menu for the focused
    row; Escape and outside-click close it.
13. Drag a file from Finder into the window: same volume moves, Option copies, cross-volume copies,
    and dropping the same batch twice is ignored; drop on a file row is rejected. Drop coordinates
    must land under the pointer on a Retina display (DPR 2), and Option must be read while Finder
    still owns the keyboard.

### M3 agent seam QA

Create a fixture with `report.txt` and `dest/report.txt` (an existing destination), plus a clean
folder for a no-conflict move.

1. Drag `report.txt` onto `dest`: the Plan Sheet opens with one source → destination row, the
   `Move` operation, “1 KB involved” (or the real size), an “Already exists” badge, and Keep Both
   selected. Approve is enabled.
2. Hover the row: the source row and destination node ring in the graph; leave the row and the
   rings clear. Reject: nothing moves, both files remain.
3. Repeat and choose Replace: the second destructive confirmation appears first; cancel it and
   nothing changes. Approve Keep Both: `report 2.txt` is created, `report.txt` is gone, and the
   original `dest/report.txt` is untouched.
4. Move a clean file with no conflict: no Plan Sheet opens (the M2 direct-apply path).
5. Drop two different files with the same basename from Finder: the Plan Sheet opens with the
   duplicate-drop warning and one row; Approve applies the surviving step.
6. Open Journal from the toolbar: recent rows show timestamp, actor, operation, source →
   destination, plan id, result, and undo token. Refresh re-reads; there are no edit controls.
7. Undo from the toolbar restores the last approved batch; the journal stays append-only.
8. Automation default: from a test/dev console (or an integration test) call
   `set_root_automation(rootId, false)` and an `apply_plan(..., "automation")` is refused with
   “automation is not enabled for this root”. Enable it, apply, restart, and confirm
   `root_settings` still reports it enabled; disable and confirm it stays off.
9. `grep -R "TcpListener\|HttpServer\|axum\|warp" src-tauri/src src` returns nothing; the command
   surface in `docs/agent-adapter.md` matches `commands.rs`.

### M2 reactivity/resilience QA (T6)

Create a fixture under `$TMPDIR/foldgraph-t6` with nested folders and a file. Keep the app window
visible next to Finder and watch the terminal log for one `list_children` per changed directory.

1. Expand a folder, then `touch`/rename/delete a file inside it from Finder (or Terminal). The row
   appears/disappears within ~250 ms; no other group re-lists and the graph does not reload.
2. Change a file in a collapsed folder: nothing refreshes until the folder is expanded or the
   window regains focus; focus then patches it in place with selection, pan, and zoom intact.
3. Delete the root in Finder. The Locate/Close banner appears; Close returns to the welcome screen
   and Locate opens the picker. Reopen a root and confirm no crash.
4. `chmod 000` an expanded subfolder, retry it, and confirm the group note shows the path and the
   OS error; restore permissions and use the note's Retry button.
5. Move a folder/file across volumes when a second volume is available (DMG or USB). The progress
   row says it copies, verifies, then trashes the source; unplug/eject mid-copy and confirm the
   source survives with the failing path in the row. Without a second volume, rely on
   `cargo test --test apply_test` and `--test errors_test`.
6. Open `~/Desktop` or `~/Documents` with Files-and-Folders access denied. The Grant Access
   banner appears once; focus does not re-list the denied folder. Grant Access opens Settings,
   click back into FoldGraph, and confirm one retry (no prompt loop); Dismiss stops automatic
   retries.
7. On Linux, trash an item without `gio` installed and confirm the toast names `gio`; Keep Both a
   file whose name differs only by case (`Report.txt` beside `report.txt`) and confirm both names
   are accepted. On Windows, open a file in another program, rename it, and confirm one retry
   after 150 ms then a readable lock error.

### M4 menus, keyboard, and window QA (T8)

Create a fixture under `$TMPDIR/foldgraph-t8` with nested folders and files. Delete
`~/Library/Application Support/com.foldgraph.app/settings.json` and `window-state.json` first to
exercise a clean profile.

1. Native menus: App/File/Edit/View/Go contain every listed item with the platform accelerators.
   Selection, undo/redo, filters, inspector, and root state enable/check the right items; Go →
   Recents lists saved roots and reopens one.
2. Keyboard only: `Cmd/Ctrl+O` opens a folder, arrows move through the visible tree, Left collapses
   or jumps to the parent, Right expands or enters the first child, Home/End jump to the ends,
   Return starts an inline rename, Space opens the inspector preview, Numpad Enter or
   `Cmd/Ctrl+Down` opens the item, `Cmd/Ctrl+Delete` trashes after confirmation, `Cmd/Ctrl+Z`
   undoes it, and `Cmd/Ctrl+0` fits. Repeat with the same shortcuts from the native menu.
3. Focus: use Shift+F10 for the context menu, then arrow/Home/End/Tab/Enter/Escape. Tab into the
   graph reaches one roving tree item (a previewed card's `+N more` pill is also a native button
   stop), and focus returns to the affected node after rename, move, undo, and sheet dismissal.
4. Settings: reopen a folder and confirm it starts at depth 1; set focus depth 4 and load batch
   size 2; toggle files, hidden, trash confirmation, animations, and Startup → Reopen last folder
   at launch; restart and confirm each survives. Confirm the animations toggle stops transitions,
   and with macOS Reduce Motion on, stops them regardless. Reset recents: the next launch shows
   Welcome with no recents.
5. First run and empty states: with a clean profile launch shows Welcome focused on Open Folder
   with Try a sample workspace and the 3-bullet what-you-can-do line; keyboard-only (Tab, Enter)
   opens the sample. The synthetic tree has nested Projects/Website files, 14 Downloads children
   (5 rows + `+9 more`), heavy `node_modules` warning without auto-listing, an empty folder with
   “This folder is empty” + New Folder, and a deep chain below `Deep/`. The three coach tips appear
   once, advance with Next/Done, never block input, respect Reduce Motion/Animations off, and
   Done persists `tipsComplete: true` + `firstRunComplete: true` so a returning launch skips them.
   Close the sample → Welcome shows it in recents with a relative time; delete a recent folder
   and click it → inline error in Welcome and sidebar with Remove from recents. Toggle Startup →
   Reopen last folder at launch off (default) and confirm launch shows Welcome with recents.
6. Accessibility: VoiceOver reads tree level/expanded/selected state, the polite announcements for
   selection/move/undo, and assertive errors. Every icon-only control has a name; focus rings are
   visible on toolbar, graph rows, menus, inspector, and sheets; Tab is trapped in sheets.
7. Window: resize and move the window, quit, and relaunch (size/position restore); move it fully
   off-screen, relaunch, and confirm it is clamped onto a live monitor; unplug a second monitor
   and relaunch; minimize/maximize then quit and confirm the normal rectangle is what restores.
8. macOS shows the overlay titlebar with the traffic-light inset and a draggable toolbar that does
   not swallow its buttons; Windows/Linux keep native frames. The Dock/Finder icon is the
   FoldGraph mark on every platform.
9. Regression: rerun the T3/T5/T6 checks above and the renderer harness below.

### Graph loading and centred parents QA (RKS-46; loading revised by RKS-62)

Create a fixture with a `EZNITY` root, two expanded child groups (`ai-video-editor` with four
nested folders and `eznity.ai` with fourteen), plus files at every level.

1. Open `EZNITY`: only the root's immediate children render; the load HUD reads `Loaded 1 level`
   and the viewport is fitted to levels 1–4. No folder below depth 1 is read until it is opened.
2. Click a folder row once: it expands, its child group fades in, and siblings reflow over
   ~180 ms; click it again to collapse. The chevron, Left/Right, and a folded group header all
   still expand and collapse.
3. Click `Load 10 more`: exactly one more batch of levels is listed from the current frontier,
   the HUD count advances, and the viewport keeps its pan/zoom. Click `Load all`: loading
   continues to 20 levels or 10,000 nodes and the HUD shows the matching safety-cap note.
4. Select rows, pan, and zoom while a batch is running; the graph stays interactive and the
   window never blocks.
5. Confirm the `EZNITY` header sits at the vertical midpoint of the `ai-video-editor` and
   `eznity.ai` cards (attach a before/after screenshot), and that nested parents are centred
   recursively. Fold, unfold, expand, collapse, drag, rename, and toggle files/hidden; the
   centring recomputes with no overlapping cards.
6. Change focus depth and load batch size in Settings, restart, and confirm both persist. A
   profile written before RKS-64 (no `settingsVersion`) with `defaultDepth: 2` and
   `showFiles: false` ignores `defaultDepth`, shows files, and is rewritten with
   `settingsVersion: 1`; see the RKS-64 migration step below.

### Lazy disclosure and whole-tree search QA (RKS-62)

Build a fixture under `$TMPDIR/foldgraph-rks62` with a 10,000-file root, a `chmod 000` folder at
depth 2, and a uniquely named file six levels deep in an unopened branch.

1. Open the root: only its children paint; the HUD reads `Loaded 1 level`; no depth-2 directory
   is read and the locked folder shows no badge until its parent is opened. First paint is under
   200 ms in the DevTools Performance panel.
2. Click a folder row once to expand and again to collapse; click a folded group header to unfold
   it; the chevron and Left/Right still work; a drag past the 4 px threshold starts a move and
   does not toggle.
3. Fold the root group, then search the six-level name: the root unfolds, the full ancestor path
   opens, the match is ringed and brought inside the 24 px safe frame by the minimum pan over
   ~350 ms (no recentring), the load HUD catches up with the revealed depth, and the count is
   correct. Enter and Shift+Enter cycle matches and move the camera; Cmd/Ctrl+Enter still opens
   the selected item; Esc clears the query, rings, count, and input.
4. Search a term with 600 matches: the status reads `500+`, the title explains the cap, and a
   `chmod 000` directory does not fail the query.
5. Expand and collapse a folder: siblings reflow over 160–200 ms and new groups fade in. Turn
   Animations off (or macOS Reduce Motion on) and repeat; nothing animates. The initial root
   load never animates.

### Five-row preview and selection expansion QA (RKS-63)

Create a fixture with a 54-item folder (including one child folder), a 4-item folder, a folder
with exactly five items, and a uniquely named file three levels deep in an unopened branch.

1. Unfold the 54-item folder without selecting it: five rows and `+49 more`; the 4-item card
   shows four rows and no pill; the five-item card shows five and no pill. A folded card still
   shows its header only.
2. Click the `+N more` pill or the card header: all 54 rows render and the card height changes
   smoothly over ~180 ms. Click another card: the first returns to five rows plus the pill.
3. Open a child folder inside the 54-item card, then select another card: the first card stays
   expanded with the open child visible. Close that child: the first card returns to its preview.
4. Search the deep file: the root and every ancestor on its path open, the camera minimally pans
   to put the match inside the 24 px safe frame (or zooms out only if the target is larger than
   it), and no ancestor card shows a `+N more` row that could hide the match.
   Enter/Shift+Enter cycle matches and Esc clears.
5. Drag a file over the `+N more` pill: the card highlights and the drop targets the card, not a
   hidden row. Cmd/Shift multi-select across the five-row boundary still selects every row, and
   rename, New Folder, Trash, undo/redo, keyboard navigation, and `Load 10 more` / `Load all` still
   work. Turn animations off and repeat step 2: the height change is immediate.

### Selection-only disclosure, heavy folders, and files on upgrade QA (RKS-64)

Create a fixture with a 54-item folder whose child folder sorts **after** the first five rows, a
`node_modules` folder with at least a dozen entries, and an existing profile whose
`settings.json` has no `settingsVersion` and contains `"showFiles": false`.

1. Select the 54-item card: all 54 rows render. Open its child folder, then select a row in another
   card: the first card returns to five rows plus `+N more`, the open child's row is still visible,
   and its child card is still drawn and attached. Close the child: the card is a plain preview.
2. Select `node_modules`: it highlights, the card shows the warning "This folder can contain
   thousands of items." with its item total and a **Load all** button, and no listing request is
   made (`list_children` is not called for its path). Nothing auto-expands it: not selection, not
   the chevron, not spring-open, not `Load 10 more` / `Load all`, and not a focus rescan.
3. Click **Load all**: the folder lists once, every row renders, the warning disappears, and the
   card height grows over the usual animation. Select another row and return: it follows the
   ordinary five-row preview rule with no warning, and no second listing is requested.
4. Launch with the legacy profile described above: files are visible, `settings.json` now contains
   `settingsVersion: 1` and `showFiles: true`. Turn Show files off and relaunch: files stay hidden
   (the migration never runs twice), and turning it back on persists the same way.

### Map v2 viewport-first layout QA (RKS-157)

Open a folder with several expanded siblings (for example `Documents` with `Adobe`, `ChatGPT`,
`Codex`, `Obsidian Vault`, and `TeamsFinalShots` expanded). The open root is centred in the
viewport; its expanded children flank it on the right and left, each flank stack is centred on
the parent's midpoint, and descendants continue outward on their own side. No child sits more
than roughly half a viewport away from its parent, every card pair keeps ≥16 px clearance, and
the map bounding box stays landscape (roughly 0.7–1.8× the viewport aspect) and fits 16:10 at
≥0.6× zoom. A folder with 54 expanded children wraps a full flank into extra columns one step
further out, preserving sibling order top-to-bottom then outward. Selecting any card — real
click on its header, a row, or `+N more` — shows every child row immediately (the preview pill
disappears) while open descendant cards stay visible; selecting elsewhere restores previews
unless the previous card is an ancestor of the new selection. Selection and root open centre the
focus card with a 350 ms ease-in-out camera move (oversized selected cards zoom out just enough,
never below 0.5×); expansion/collapse reflows over ~180 ms while keeping the focused card
anchored, and reduced motion / Animations off apply everything instantly. See
[decision 0003](docs/decisions/0003-viewport-first-layout.md).

### Collapse focus, visual stability, and minimal-pan QA (RKS-121; collapse semantics from RKS-75)

> Historical notes below describe the v1 band-stack camera contract. RKS-157 Map v2 keeps the
> selection/inspector/collapse semantics and the safe-frame search/keyboard reveal, but replaces
> "selection never moves the camera" and "expand pans minimally" with focus-centred selection
> (350 ms) and anchor-on-reflow (see the Map v2 QA section above).

Create a fixture with `Work/Deep/Level2/target.txt`, a sibling folder or two, and enough rows or
folders near the viewport edges that unfolding a card can extend past the right/bottom edge.

1. Expand `Work`, then `Deep`, then `Level2`, and select `target.txt`. Collapse `Work` with its
   chevron: the selection and inspector become `Work`, the primary ring stays on the rendered
   `Work` row, the root card and the clicked row keep their screen positions, the world transform
   does not change, and no Fit/refit runs.
2. Repeat with a single click on the open `Work` row, the `Minimize` button on the `Work` card,
   `Left`, and `Backspace`: each gesture remaps selection to `Work` exactly as before; a row
   collapse anchors the parent card and drops the child card, while folding the group card anchors
   that card's own header. The camera transform stays unchanged and no card jumps.
3. Re-expand `Work` while its row is visible: the card returns in place with no camera change.
   Expand a sibling: only the affected cards reflow over ~180 ms with their edges/dots staying
   attached, and the camera transform is unchanged. Selecting a row or disclosing preview rows
   never moves the hovered/selected row or its card out from under the pointer while it fits.
4. Cmd/Ctrl-click an outside row while a deep row is selected, then collapse the folder on the
   path: the deep selection becomes the collapsed folder, the outside row stays selected (and
   primary if it was), and the inspector follows the primary; the camera still does not move.
5. Fold a card, then pan so that unfolding it would extend past the right/bottom viewport edge
   (24 px safe frame). Unfold: the viewport pans only by the missing delta over one eased
   250–350 ms tween, the card ends fully inside the safe frame, and no recentre or Fit runs.
   Sibling/descendant cards stay put unless the growth forces them down, and any forced reflow
   animates smoothly.
6. Pan, zoom/wheel, or press Fit while that overflow tween is running: the new gesture cancels
   the tween cleanly and its transform wins. Pan far in every direction (pointer and wheel): at
   least `min(content, max(160 px, 20%))` of the graph stays visible. Press Fit: content is
   padded 32 px, centred, and zoom clamps to 0.5×–1.5× over a 300 ms move.
7. Turn macOS Reduce Motion on (or Animations off in Settings) and repeat steps 1, 3, and 5: the
   final camera position and reconciled layout apply instantly, with no `animate()` calls and no
   intermediate fit or jump. Search reveal still tweens ~350 ms into the 24 px safe frame.
8. Fold the root group: its own card stays exactly where it is and the camera transform is
   unchanged. Fold/unfold a branch taller or wider than the safe area: it zooms out just enough
   to fit (down to 0.5×), centring only axes that still overflow, never oscillating. Toggle
   filters or let a watcher patch refresh: cards keep their reconciled positions instead of
   snapping back. Open a different root: the reconciled layout resets for the fresh graph.

### New-card placement QA (RKS-144)

Open `Documents` with `Adobe`, `Codex`, and `Obsidian Vault` expanded, then select `RK-photos`. Its
card opens in the first free vertical interval beside its parent row (level with the row when that
space is free), every pair of cards keeps ≥16 px clearance, existing cards stay put, edges re-route
to the card header, and the camera moves only the minimum needed to put the full card inside the
24 px safe frame (no pan when both fit). If the aligned space is occupied, the new card packs below
the blocker with the same 16 px clearance and later compacts upward into the freed interval when
that blocker is collapsed. Repeat for a chevron expand, an unfolded card, and **Load all** on a
heavy folder.

### Packaged-app QA (T9)

Run on the build machine (macOS 27.2.1, Apple silicon, no Developer ID identity). The app was
installed from the built DMG into a throwaway `~/Applications` folder and given a clean app-data
profile; the fixture lived under `/Users/Shared/FoldGraph Demo` and contained only synthetic
files. This is the same packaged artifact described in `docs/packaging.md`.

**macOS (run here)**

_This run predates RKS-62: the current build opens at depth 1, so the load HUD reads `Loaded 1 level` rather than the historical `Loaded 10 levels` below._

| Check | Result |
| --- | --- |
| `APPLE_SIGNING_IDENTITY="-" cargo tauri build` produced `.app` + `.dmg` | Pass |
| `hdiutil verify` on the DMG | Pass (checksum valid) |
| App launches from the DMG install and stays alive | Pass |
| Clean profile shows the welcome state and one-time onboarding (historical pre-RKS-153 run: first-run sheet; now Welcome + coach tips) | Pass (historical sheet displayed); renderer harness covers the RKS-153 Welcome/sample/tips path |
| Onboarding dismissal persists `firstRunComplete` / `tipsComplete` | **Not re-run in the packaged GUI** — historical run had no assistive access; the renderer harness covers the Welcome, sample open, and coach-tip persistence path. |
| Seeded fixture opens on launch and renders the graph with real icons, columns, filters, files visible by default, and the RKS-46 load HUD (`Loaded 10 levels`, 32 items / 17 folders) | Pass |
| `codesign -dv` reports ad-hoc + hardened runtime; `spctl --assess` rejects the ad-hoc app (expected for an unnotarized build) | Pass (ad-hoc only) |
| `Info.plist` has `com.foldgraph.app`, `0.1.0`, `LSMinimumSystemVersion 14.0`, and all five usage strings | Pass |
| `Contents/Resources` contains `README.md` and `LICENSE` | Pass |
| Drag a file into a folder and undo with `Cmd+Z` in the packaged GUI | **Not run** — `osascript` is not allowed assistive access (`-1719`); synthetic `CGEvent` clicks were ignored while the screen was locked. The move/apply/undo path is covered by `cargo test` (`apply_test`, `undo_test`, `ops_flow_test`) and the renderer harness; the 60-second manual drag check remains for a human. |
| Launch restores the seeded root and window rectangle | Pass — the seeded root reopened and a seeded 2600×1600 physical rectangle restored as a 1300×800 window at (300, 200). Save-on-quit was not re-exercised in this pass. |
| No secrets, certificates, or credentials in the tree | Pass (`git grep` + `git status`) |

**Windows (NOT RUN — no Windows host)**

1. Install Visual Studio Build Tools (C++), Rust MSVC, and Tauri CLI; run
   `cd src-tauri && cargo tauri build`.
2. Run `target\release\bundle\nsis\FoldGraph_0.1.0_x64-setup.exe`; confirm per-user install (no
   elevation), Start-menu shortcut, uninstall entry, and the WebView2 bootstrapper path on a
   machine without WebView2.
3. Launch, open the synthetic fixture, exercise the graph, drag + `Ctrl+Z`, Move to Trash
   (Recycle Bin), rename, and the watcher.
4. Optional: Authenticode-sign the installer and verify SmartScreen behavior.
5. Confirm the app icon, version `0.1.0`, and bundled README/LICENSE.

**Linux (NOT RUN — no Linux host/desktop)**

1. Install the WebKitGTK/GTK build prerequisites from `docs/packaging.md`; run
   `cd src-tauri && cargo tauri build`.
2. Install the `.deb` with `sudo apt install ./FoldGraph_0.1.0_amd64.deb`; launch from the app
   grid and repeat the graph/move/undo flow.
3. Run the AppImage directly (with FUSE 2) and with `--appimage-extract-and-run` (without FUSE).
4. Move an item to Trash with `gio` present; then hide/remove `libglib2.0-bin` and confirm the
   install hint instead of a crash.
5. On a case-sensitive filesystem, verify Keep Both accepts names differing only by case and
   that the watcher refreshes one directory only.

### Renderer acceptance harness (dev only)

The M2/M3 renderer flows can be replayed in Chromium without a build. The script serves the real
`src/` modules and stubs the Tauri command bus with plan/apply/undo/journal semantics, including
returning-user app settings so onboarding stays closed, plus a `?welcome=1` no-root mode and a
mock sample workspace for the RKS-153 first-run checks; Playwright is the only peer dependency and
is not installed by this repository:

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/renderer-acceptance.mjs
DESIGN_MATRIX_DIR=docs/screenshots/design PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node scripts/renderer-acceptance.mjs
```

It runs every check at `deviceScaleFactor` 1 and 2. The DPR-2 pass is the regression guard for the
Finder drop coordinates: external payloads are CSS pixels, so a renderer that divided by
`devicePixelRatio` would miss the target. It also feeds the native `copy` flag, exercises the Plan
Sheet (row content, hover highlight, Reject, Approve Keep Both) and warning-only duplicate drops,
checks the read-only Journal, the five-item one-plan/one-undo path, and the descendant rejection.

The RKS-156 checks run on a 60-folder + 400-item `00-Big` fixture after Load all: DOM and
instantiated card/row counts are bounded by the culling window at 2× zoom; the 400-row card is
row-windowed while its selected card stays instantiated; search reveal → selected row stays
instantiated (pinned) after panning far offscreen; keyboard `End` materializes an offscreen row,
Enter opens the inline editor and Escape cancels; palette reveal instantiates a culled folder card;
minimap jump keeps the selected card instantiated; drag source/target classes apply and Escape
clears them; and the dev perf HUD is absent by default, toggles on with live stats, and removes
itself when disabled.

The RKS-155 design matrix and surface coverage live in the design checks below (tokens, density,
ARIA/focus, contrast pairs, toasts, motion audit); the RKS-154 checks cover on-demand sizing,
sorting, largest-items, and the insight panels.

The T6 scenarios fake external mutations and window focus: an `fs-changed` event re-lists exactly
one directory and patches the row; focus re-lists root + expanded folders without losing the
selection or the pan/zoom transform; a denied folder shows one Grant Access banner, is skipped by
focus until Grant Access + focus, and then retries; a missing root shows Locate/Close and Close
returns to the welcome state.

The M4 checks cover a returning profile (no first-run modal or coach tips), the native Settings
menu action, the visually hidden live region, and a menu filter toggle reaching the settings store.
The RKS-153 checks cover a fresh Welcome (focused primary, two actions, three bullets, Esc no-op,
Tab order), keyboard-only sample open, the sample graph shape (Downloads 5 rows + `+9 more`,
empty-folder note + New Folder, heavy `node_modules` guard, nested projects), the three coach tips
(advance, Done persists `tipsComplete` + `firstRunComplete`, non-blocking clicks, reduced motion
and animations off, no re-show for returning or `tipsComplete` profiles), Welcome with recents +
relative time + missing-recent inline error/remove (Welcome and sidebar), Startup toggle
persistence, and a labeled Retry on permission notes.

The RKS-63 checks cover the five-row preview (`+N more`), selection-driven expansion and its
~180 ms height change, restoration when selection leaves, the open-descendant exception, the pill
as a drop target, and a deep search reveal that cannot be hidden by a preview.

The RKS-64 checks cover selection-only disclosure (an open child keeps its anchor row but no
longer pins its parent open), a heavy folder's warning and **Load all** with no listing before the
click and no re-listing afterwards, and the persisted settings upgrade.

The RKS-75 and RKS-121 checks cover collapse semantics and visual stability: selection and
inspector move from a deep descendant to the collapsed folder, outside selections survive, and
every collapse gesture (chevron/row click, fold button, Left, Backspace) matches while the anchored
card and camera stay still. Fully visible expand/unfold/select/collapse leaves cards, clicked rows,
and the world transform unchanged with no Fit call; forced card reflow animates pushed cards and
their edge paths/dots smoothly; overflow unfolds pan only by the missing delta into the 24 px
safe frame with one 250–350 ms eased tween and end fully inside; pan/zoom/Fit during that tween
cancels it cleanly; reduced motion or Animations off applies the final pan and layout instantly
with no `animate()` calls; and folding the root keeps its own card and camera still.

The RKS-144 and RKS-150 checks cover the spacing-and-camera contract: every pair of cards keeps
≥16 px clearance (204 px cards, 64 px column gap / 268 px pitch, 8 px padding), chevron expansion
aligns free cards with their parent rows and packs blocked ones below with the same clearance,
selecting `RK-photos` under expanded `Documents` siblings lands its full card inside the 24 px
safe frame with existing cards and camera still and edges attached, collapsing a sibling compacts
cards upward smoothly, manual wheel/pointer panning keeps the graph visible (≥160 px or 20%),
Fit pads 32 px, centres, and clamps zoom to 0.5×–1.5×, oversized reveals zoom out to fit down to
0.5×, and heavy-folder **Load all** keeps the grown card row-aligned without moving the owner card
or camera.

**RKS-155 visual system & accessibility.** `src/style.css` documents one token block: the 8-point
spacing scale (`--space-1..8` = 4/8/12/16/24/32/48/64 px plus dense micro steps), the
11/12/13/15/17/22 type scale, radii, elevation including focused-card shadow, icon grid, geometry,
focus ring (2 px accent + 2 px offset, `:focus-visible` only), motion durations, and the existing
light/dark macOS palette mapped to decision 0001 D4. Components use tokens instead of raw spacing,
type, or radius pixels (enforced by `scripts/design-test.mjs`). `Density` is persisted as
`density` (`comfortable` | `compact`) in `settings.json` and threaded through `densityMetrics` in
`src/graph.js` so card header/row heights, row slots, edges, camera anchors, and CSS variables
(`html[data-density]`) stay consistent. Cards are named groups (`<name>, <count> items`), rows and
tree items expose `aria-selected`/`aria-expanded`, toolbar controls carry `aria-keyshortcuts`
from `src/shortcuts.json`, overlays dim edges, toasts stack at most three above the safe frame
with Undo/Reveal and auto-dismiss, invalid drops get a dashed error ring + no-entry cursor, and
`prefers-reduced-motion` / Animations off plus `prefers-contrast: more` are honoured in CSS and
canvas/camera code. `src-tauri/tests/settings_test.rs` covers density defaults, roundtrip,
validation, and hand-edit normalization.

The RKS-154 checks cover on-demand size and sorting with a fake size-job bus: the footer shows
loaded counts only before any calculation; selecting a folder shows `—` with **Calculate size**;
the job sends `maxNodes: 250000`, `maxDepth: 64`, `includeHeavy: false`, and a fresh `jobId`;
`size-progress` updates `Calculating… … · N items` in place so the focused Cancel control keeps its
DOM identity and a real pointer click records `cancel_size_job` for both the inspector and the
largest panel; completion renders the summary, caches the
result, updates the card meta and accessible name, and a repeat selection reuses the cache without
another `tree_sizes` call; `fs-changed` and a trashed file invalidate the cached size and force a
fresh calculation; the heavy warning keeps **Load all** and adds **Calculate size** with
`includeHeavy: true` and no listing; Size sort orders known sizes ascending and unknown folders
last with `?` in both directions; `sortBy`/`sortDir` persist across reload while preserving
selection, expansion, and `+N more` counts; Modified/Kind and direction reversals match; View menu
sort checks sync; the Largest panel starts a bounded root scan with progress and Cancel, renders
top-10 bars/percentages/flags and the footer total, expands to 100 via **Show all**, reveals and
selects a deep item, labels capped scans, and clears/cancels on root change or close.
`RECORDING_DIR=…` additionally captures `rks-154-calculate-sort-largest.webm` alongside the
RKS-152 navigation recording. `DESIGN_MATRIX_DIR=docs/screenshots/design` runs the RKS-155 capture
pass (once, on the DPR-1 pass) and writes light/dark PNGs for the ten surfaces plus
`density-comfortable-*` and `density-compact-*`; the checks also cover density switching and
persistence, focus rings, ARIA names/keyshortcuts/live regions, the toast stack, invalid drop
targets, minimap keyboard navigation, palette focus/edge dimming, and reduced-motion/Animations
off behaviour.

## Security baseline

- `tauri.conf.json` CSP: `default-src 'self'; img-src 'self' data:; style-src 'self'
  'unsafe-inline'; script-src 'self'`. No `unsafe-eval`, no remote content.
- `capabilities/default.json` grants only `core:default` to the main window.
- The renderer calls named Tauri commands; it never receives a path or filesystem API.
- Every command resolves the path against the canonical root before touching the disk; `..`,
  symlink escapes, and missing roots are rejected. `open_path` never opens an escaping link.
- Names and paths are inserted with `textContent`, never `innerHTML`.
- Filenames are treated as untrusted data; chrome icons are static markup.

## Contributing

Contributions are welcome once the licence is confirmed with the owner. Read
[`CONTRIBUTING.md`](CONTRIBUTING.md) for prerequisites, local development, verification commands,
commit and DCO sign-off rules, and the pull request checklist. [`GOVERNANCE.md`](GOVERNANCE.md)
maps the Contributor, Triager, Committer, and Maintainer roles to GitHub repository permissions
and explains how to move up. Open issues and pull requests with the
[issue templates](.github/ISSUE_TEMPLATE/) and
[pull request template](.github/PULL_REQUEST_TEMPLATE.md).

## Community

- [`CODE_OF_CONDUCT.md`](.github/CODE_OF_CONDUCT.md) — Contributor Covenant 2.1; report concerns
  to rahulkumawat945@gmail.com.
- [`SECURITY.md`](.github/SECURITY.md) — report vulnerabilities privately through
  [GitHub Security Advisories](https://github.com/rahulkodes/foldgraph/security/advisories/new).
- [`GOVERNANCE.md`](GOVERNANCE.md) — roles, permissions, and how decisions are made.

## Source material

- `docs/design/PROMPT.md` — product brief, milestones, data contracts, security rules.
- `docs/design/nodefinder-light.html` — interactive light-mode design.
- `docs/design/nodefinder-dark.html` — the same design in dark mode.
- `docs/agent-adapter.md` — the M3 command bus, JSON shapes, approval model, and security boundary.
- `docs/decisions/0001-product-shape-and-design.md` — how the v2 mocks reconcile with the brief.
- `docs/decisions/0002-tauri-rewrite.md` — why the app moved to Tauri 2 + Rust.
