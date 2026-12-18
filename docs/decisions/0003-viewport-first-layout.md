# 0003 — Map v2: viewport-first, focus-centred 2-D layout

Date: 2026-12-18
Status: accepted for FoldGraph 1.1 (RKS-157)
Supersedes: the layout-arrangement rules in [0001](0001-product-shape-and-design.md) D1/D3
(cards, row height, 204 px width and the 16 px minimum clearance remain unchanged).

## Context

The v1 layout was a one-column-per-depth band tree: every child stacked below the previous
sibling's whole subtree, all growth went right, and an expanded sibling pushed later siblings
hundreds or thousands of pixels down. `Documents` with five expanded children read as a narrow
diagonal ladder with half the viewport empty and `TeamsFinalShots` pushed ~1,400 px below its
parent while the column above it was free. The parent was centred on the whole child band rather
than on the viewport, so the focused card was never the visual centre of the map.

RKS-121/144/150 added camera anchoring, 16 px clearance, a 24 px safe frame and free-space packing
for *new* cards. Map v2 replaces the **arrangement algorithm** itself.

A second, functional bug shipped alongside: clicking a card (header, a row, or `+N more`) in the
packaged app selected the card but kept its 5-row preview. The cause was that `drag.js` selects on
`pointerdown` (`onEnsureSelected` → `store.selectOnly` + `renderSelection`) while `app.js` decided
whether a structural rebuild was needed by comparing the store's preview-owner signature *before*
and *after* `click`. By then the pointerdown preselect had already updated the signature, so the
click handler concluded nothing changed and only repainted selection. The harness missed it
because its preview tests dispatched synthetic `element.click()` without a `pointerdown`.

## Decision

### Arrangement rules

1. **Focus is the visual centre.** The focus card is the selected card when there is a selection
   (a selected folder's own expanded card, otherwise the card that owns the selected row),
   otherwise the open root card. Opening a root fits the map around the root card with the root at
   the viewport centre. Selecting a card centres that card with a 350 ms ease-in-out camera move
   (`FOCUS_CAMERA_DURATION`). The focus card centre settles at the viewport's visual centre
   (within 8 px in tests). If the focused card is larger than the safe frame, the selection camera
   zooms out just enough to fit it, never below `REVEAL_MIN_ZOOM` (0.5×) and never zooming in.
2. **Children flank their parent (two-sided).** At the root, children are split between a right
   flank and a left flank balanced by full subtree height (largest subtree first, sibling order as
   the deterministic tie-break; ties choose the right flank first). Each flank is stacked
   vertically with 16 px gaps and the stack is vertically centred on the parent card's midpoint,
   within 8 px. Flank order preserves sibling order.
3. **Sub-trees grow outward, never across the focus.** A child placed on the right flank inherits
   the rightward direction: all of its descendants continue to the right. A left-flank child is
   mirrored so its descendants continue left. A subtree's descendants never re-cross its parent's
   column, so branches never cut across the focus.
4. **Viewport-shaped columns with wrap.** A flank column has a vertical budget
   `flankHeightBudget(viewport, fitScale) = clamp(560, viewport.height / fitScale, 1040)` world px
   (`FLANK_BUDGET_MIN = 560`, `FLANK_BUDGET_MAX = 1040`, default `fitScale = 1` with a 1280 × 800
   reference viewport). When the next sibling would make a column taller than the budget,
   remaining siblings wrap into a new column placed one step further out than the widest subtree
   already placed on that flank. Order is preserved: top-to-bottom inside a column, then the next
   column outward. Each wrapped column is centred on the parent's midpoint as well, so the flank
   stays compact rather than extending downward.
5. **Compact packing.** Siblings in a flank column are stacked by each subtree's *actual*
   occupied bounding height (cards plus the real extent of its descendants), never by phantom
   reservations. Every pair of cards keeps at least `MIN_CARD_CLEARANCE` (16 px) on one axis;
   wrapped columns and notes/editing slots are placed by the same exact column geometry. In the
   Documents and 54-child fixtures the bounding box stays within 0.7–1.8× the viewport aspect and
   fits a 16:10 viewport at ≥ 0.6× zoom.
6. **Stability and motion.** Expansion/collapse reflows animate cards (180 ms FLIP) and edges;
   structural repacking is anchored on the focus card's midpoint so the focused card stays on
   screen without a refit teleport. `prefers-reduced-motion` and Animations off apply the final
   transform and positions instantly, with no jump. Search reveal, minimap jumps, keyboard
   navigation, drag/drop, rename, Trash, undo, the heavy-folder guard, 5-row previews, `+N more`,
   and the zoom HUD use the same coordinate helpers and geometry.
7. **Performance and determinism.** `computeLayout` is a pure deterministic function with no
   O(n²) pair scans; `layoutViolations` remains a test-only O(n²) invariant helper. The layout
   target is < 16 ms for 5,000 cards (covered by `scripts/layout-test.mjs`). `visit` and
   `reconcileLayout` copy the documented `GroupModel` fields explicitly via `positionedGroup`
   instead of object spread (V8's generic `CopyDataProperties` path was ~10 ms of the original
   ~14 ms layout on the 5,000-card fixture), and edges are built from scalar coordinates rather
   than per-edge wrapper objects. The timing test warms up for 3 runs, takes the median of 9
   measured runs, and asserts the strict 16 ms budget locally; under `CI=true` it uses a
   documented 50 ms CI-tolerant ceiling (shared macOS runners are ~2–3× slower and noisy) while
   keeping the same 5,000-card assertion.

### Algorithm (`src/graph.js`)

- **`cardHeight(group, editing)`** — same slot math as v1: folded card = header only; otherwise
  header + 2 × `GROUP_PADDING` + `(rows + +N more? + note slots + new-folder editor?) × ROW_HEIGHT`.
- **`buildOutward(group, editing, budget)`** — builds one subtree in an outward-right coordinate
  frame (root card at local `(0, 0)`). Its children are placed in rightward columns at
  `parentRight + COLUMN_GAP`: column stacks are centred on the root card's midpoint, each child
  subtree is translated so its own bounding band is centred on its slot, and the subtree bounding
  box is symmetric around the root card's midpoint. `height` is the full vertical bounding
  height; `rightExtent` is the rightmost card edge.
- **Root assembly (`layoutTree`)** — every root child is built outward once (heights don't depend
  on left/right mirroring). Children are ranked by `height` descending, ties by original sibling
  index; each is assigned to the currently shorter flank sum (ties to the right). Each flank then
  re-sorts its members back to sibling order, wraps them with `packFlankColumns` against
  `flankHeightBudget`, and places them with `placeRootFlank`. Left-flank cards are mirrored in
  place (`x' = columnX - x`), so their descendants propagate left.
- **Coordinates** — the assembled map is normalised to positive world coordinates
  (`minX = 0, minY = 0`). `reconcileLayout` may translate a fresh layout to keep the focus/anchor
  card's midpoint at its previous world position, so a recalculation can leave negative world
  coordinates; the layout therefore carries `minX`/`minY` alongside `width`/`height`, and
  `fitBounds`, `clampPan`, `centerOnWorldPoint`, `clampManualPan`, minimap `bounds`, and the SVG
  edge layer (`style.left/top` + `viewBox`) all use the real origin.
- **Rows and edges** — rows are derived from final card positions. An edge attaches to the parent
  row's flank-side edge (`x + ROW_INSET` for a left child, `x + COLUMN_WIDTH - ROW_INSET` for a
  right child) at the row's vertical centre, and to the child's near edge/header
  (`child.x + COLUMN_WIDTH` for a left child, `child.x` for a right child, `child.y +
  HEADER_HEIGHT / 2`). Edges carry `side: "left" | "right"`.
- **`reconcileLayout(previous, next, { anchorPath })`** — translates `next` so the explicit anchor
  (else the root card) keeps its previous midpoint; existing cards keep their previous `y` in
  their new column unless growth pushes them down; cards above an anchor pack upward rather than
  pushing it down; when cards disappear, cards below the freed interval compact toward their
  computed positions; newly added cards pack into the first free interval with inflated 16 px
  clearance intervals. Rows, edges and bounds are rebuilt from the reconciled positions.

### Camera helpers (`src/graph.js`)

- `planFocusCentreCamera(focusBox, viewportSize, scale, { margin, minZoom })` — centres the focus
  box at the viewport centre, keeping the current scale unless the box exceeds the safe frame
  (then zooming out to fit, floored at 0.5×). Used by `graph.focusCamera({ fit: false })` on
  root-card/row selection.
- `planFocusFitCamera(focusBox, bounds, viewportSize, { padding, minZoom, maxZoom })` — chooses
  the largest zoom in 0.5×–1.5× that keeps the full content bounds inside 32 px padding while the
  focus card centre is exactly at the viewport centre. Used by `graph.focusCamera({ fit: true })`
  when a root opens.
- `focusCamera` resolves the focus card path (`graph.focusCardPath()`) and moves through the one
  ease-in-out rAF camera path. `fit()` and `planFitCamera` keep their content-fit contract for
  the Fit button; `revealBox`/`planSafeFrameCamera` keep the minimal safe-frame reveal for search
  and keyboard navigation.

### Constants

| Constant | Value | Role |
|---|---|---|
| `COLUMN_WIDTH` | 204 px | card width |
| `COLUMN_GAP` | 64 px | horizontal gap between card columns (`COLUMN_PITCH` 268 px) |
| `SIBLING_GAP` / `MIN_CARD_CLEARANCE` | 16 px | vertical sibling gap and minimum clearance |
| `HEADER_HEIGHT` / `ROW_HEIGHT` / `GROUP_PADDING` / `ROW_INSET` | 28 / 28 / 8 / 8 px | card chrome |
| `FLANK_BUDGET_MIN` / `FLANK_BUDGET_MAX` | 560 / 1040 px | viewport-shaped flank stack clamp |
| `DEFAULT_VIEWPORT` / `DEFAULT_FIT_SCALE` | 1280 × 800 / 1 | pure-layout defaults for tests |
| `FOCUS_CAMERA_DURATION` | 350 ms | focus-centre / focus-fit ease-in-out move |
| `SAFE_FRAME` / `FIT_PADDING` | 24 / 32 px | screen-space safe frame and Fit padding |
| `REVEAL_MIN_ZOOM` / `FIT_MIN_ZOOM` / `FIT_MAX_ZOOM` | 0.5× / 0.5× / 1.5× | reveal and fit zoom floors/caps |

### Selection disclosure fix

`app.js` tracks `renderedPreviewSignature`, updated only when `renderStructure()` actually
rebuilds the DOM. `handleRowSelect`, `selectPath`, and `applySelectionChange` compare the new
`store.previewSignature()` against that rendered baseline instead of against the live store
signature. Pointerdown preselection can therefore keep its drag behaviour without stealing the
click's structural rebuild: clicking any card header, row, or `+N more` selects its card and
renders every child row (the preview pill disappears) while its open descendant cards stay
visible; selecting elsewhere restores previews unless the previous card is an ancestor of the new
selection. `src-tauri/tauri.conf.json` sets `acceptFirstMouse: true` on the main window so the
first click on an inactive macOS window is not swallowed; the renderer acceptance harness also
drives real pointerdown/up/click sequences on card headers, rows, and `+N more`.

## Before / after

Before (`docs/screenshots/map-v2-before.png`, captured from the running packaged v1 app's
`Documents` window): the band stack reads as a narrow diagonal ladder with the right half of the
viewport empty and later siblings pushed far below their parent.

After (`docs/screenshots/map-v2-after.png`, the Map v2 renderer acceptance capture of the
`Documents` fixture with `Adobe`, `ChatGPT`, `Codex`, `Obsidian Vault`, and `TeamsFinalShots`
expanded): `Documents` centred with its full row list showing, children flanking it on both
sides, libraries continuing outward, and no multi-hundred-pixel gaps in the first viewport.
`docs/screenshots/map-v2-selected.png` shows the same view after selecting `RK-photos`: the
selected card is centred and its rows are visible.

## Consequences

- `computeLayout(tree, editing, { viewport, fitScale })` now takes explicit viewport options;
  defaults are deterministic for pure tests. `layout.width/height` are bounding extents with
  `minX/minY` origin fields (0 for a fresh normalized layout).
- Layout tests assert flank balance/centring, wrap order, focus-centred camera math, aspect/fit
  bounds, clearance, determinism, reconcile stability and the 5,000-card performance target
  (16 ms local median; 50 ms CI-tolerant median under `CI=true`).
- Renderer acceptance covers real-pointer header/row/`+N more` selection, focus centring, camera
  animation timing, preview restoration, and reduced-motion instant application.
