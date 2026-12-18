# Agent adapter guide

FoldGraph's **agent seam** is the set of Tauri commands the renderer already uses. There is one
mutation path — `plan_ops`/`plan_import` → `apply_plan` → `undo` — and one graph reader,
`snapshot`. Nothing in this document requires a second code path, and **no server is implemented**:
there is no HTTP listener, no socket, and no network permission in v1.

A future local process or MCP host should either link `foldgraph` and drive `AppState` in-process,
or wrap the same Tauri commands from inside the app. It must not edit files directly, shell out,
or add a parallel planner.

## Where the bus lives

| Layer | File | Notes |
| --- | --- | --- |
| Command surface | `src-tauri/src/commands.rs` | Thin `#[tauri::command]` wrappers; renderer invoke names |
| Service layer | `src-tauri/src/state.rs` | `AppState`; the testable in-process client boundary |
| Pure core | `src-tauri/src/core/` | No `tauri` imports; scan, plan, apply, undo, journal, settings |

An in-process adapter calls the same `AppState` methods (`snapshot`, `plan_ops`, `plan_import`,
`apply_plan`, `undo`, `journal_tail`, `root_settings`, `set_root_automation`, `tree_sizes`,
`largest_items`, `cancel_size_job`). The renderer calls them through `invoke("…")`. Both take the
identical arguments and return the identical JSON.

## Commands

Arguments and return values are camelCase on the wire. Failures are `Err(String)` with a short
`context: message` prefix; the full error is also logged on the Rust side.

| Command | Arguments | Returns |
| --- | --- | --- |
| `open_root` | `path` | `RootInfo` |
| `close_root` | `rootId` | — |
| `list_children` | `rootId`, `dir` | `DirListing` (one level, sorted, capped at 500) |
| `search_tree` | `rootId`, `query`, `showFiles`, `showHidden` | `SearchResults` (bounded name walk, capped at 500 matches / 20 levels) |
| `tree_sizes` | `rootId`, `paths: string[]`, `maxNodes?`, `maxDepth?`, `includeHeavy?`, `jobId?` | `TreeSizesResult`; off the UI thread, emits `size-progress` |
| `largest_items` | `rootId`, `path`, `limit?`, `maxNodes?`, `maxDepth?`, `includeHeavy?`, `jobId?` | `LargestItemsResult`; off the UI thread, emits `size-progress` |
| `cancel_size_job` | `jobId` | Boolean: `true` when the matching active job was flagged |
| `snapshot` | `rootId`, `depth` (`0–4`) | `GraphSnapshot` |
| `plan_ops` | `rootId`, `ops: Operation[]` | `OperationPlan` |
| `plan_import` | `rootId`, `dropId`, `destinationDir`, `mode` (`move` \| `copy`), `items: ImportItem[]` | `OperationPlan` |
| `apply_plan` | `rootId`, `planId`, `approval` (`user` \| `automation`) | `ApplyResult`; emits `op-progress` per step |
| `undo` | `rootId`, `token` | — |
| `journal_tail` | `limit` (capped at 500) | `JournalEntry[]`, newest first |
| `root_settings` | `rootId` | `RootSettings` |
| `set_root_automation` | `rootId`, `enabled` | `RootSettings` |
| `stop_plan` | `planId` | — (asks a running apply to stop after the current step) |
| `create_sample_workspace` | `reset` (optional boolean, default `false`) | `RootInfo`; creates/reuses `<app data>/FoldGraph Sample/`, opens it, and records a recent |
| `remove_recent` | `path` | Updated `RootInfo[]`; removes one recents entry and clears the launch pointer if it matched, never closing an open root |

### Thread execution

Every filesystem- or OS-heavy command is an `async fn` that dispatches with
`tauri::async_runtime::spawn_blocking` (never a synchronous Tauri main-thread command and never
`#[tauri::command(async)]` with a blocking body): `list_children`, `search_tree`, `get_icon`,
`node_details`, `snapshot`, `watch_dirs`, `next_available_name`, `reveal`, `open_path`,
`reveal_trash`, `open_privacy_settings`, `tree_sizes`, `largest_items`, `apply_plan`, and `undo`.
An in-process adapter calls `AppState` methods on whatever thread it owns; inside the Tauri window
these wrappers move the blocking work off both the webview/main thread and the async runtime
workers. `src-tauri/tests/perf_test.rs` benchmarks a 10,000-entry listing and a large `search_tree`
walk (warm-up + median, ×3 tolerance under `CI=true`) and asserts the blocking-dispatch shape in
`commands.rs`.

Read-only size insight (`tree_sizes`, `largest_items`) is on demand: the renderer calls it only
when the user clicks **Calculate size**/**Recalculate** or opens **Largest in this tree**, and an
adapter should treat it the same way (no automatic background scan). Both commands run the
iterative walk on a `spawn_blocking` worker, never the UI thread, and share **one** active job:
starting either command cancels and supersedes the previous job, `cancel_size_job` flags the job
only when `jobId` matches, and `close_root` cancels the active job. Walks check for cancellation
per directory and every ~512 entries; a cancelled walk fails the command with `tree_sizes: cancelled`
or `largest_items: cancelled` instead of returning a partial result.

Limits resolve with defaults and hard clamps: `maxNodes` defaults and clamps to **250,000**
(minimum 1), `maxDepth` defaults and clamps to **64** levels below the requested folder, and
`includeHeavy` defaults to `false`. Hitting either limit stops the walk and sets `capped: true`;
at the depth cap folders still count but are not descended into. Walks skip symlinks entirely
(never followed, not counted), count directories in `folders` and regular files in `files`, and
sum `len()` into `bytes`. Heavy directories (`node_modules`, `.git`, `target`, … via
`scan::is_heavy_dir`) are not opened unless `includeHeavy: true` and set `skippedHeavy: true`; a
requested path that is itself heavy returns zero totals plus `skippedHeavy: true` unless
`includeHeavy: true`. Per-entry `EACCES`/`ENOENT`/unreadable directories increment `errors`, set
`partial: true`, and continue; an unreadable requested directory returns zero totals + `partial` +
its error count rather than a command error. Paths are validated with `RootDir::resolve_leaf`
inside the open root, so escaping, `..`, absolute-outside-root, and missing requests fail the
command with the usual `tree_sizes: …` / `largest_items: …` error prefix. `largest_items` rejects
a non-directory target and returns zero totals for a symlink target.

Progress events are emitted as `size-progress` with `{ jobId, done, totalBytes }` at most once per
100 ms, plus one final event per requested path/scan; stale ids belong to superseded jobs and must
be ignored by renderers. The renderer keys results and in-flight progress by `jobId`, clears its
session size cache and cancels the active job on root switch/close, and invalidates cached size
entries on watcher changes and after mutations.

Discovery helpers the adapter can reuse: `app_info`, `recents`, `current_root`, `pick_folder`,
`node_details`, `get_icon`, `reveal`, `open_path`, `reveal_trash`, `next_available_name`.
`create_sample_workspace` is for first-run onboarding: it takes no path or secret, writes only a
deterministic 84-node synthetic tree under `<app data>/FoldGraph Sample/` (below the 90-node
cap), never creates symlinks or writes outside app data, is idempotent without clobbering a
non-empty existing sample, and only replaces that exact verified directory when `reset: true` is
explicit (a symlink target is refused). `remove_recent` only edits `recents.json` and never closes
an attached root, so the session graph stays usable.

Every path argument is resolved inside the open root (`path_safety.rs`): absolute paths, `..`,
symlink escapes, the root itself for mutations, and unreadable directories are rejected. The
renderer never receives a filesystem API.

## JSON shapes

### `Operation`

Serde-tagged by `kind`; every variant uses camelCase fields.

```json
{ "kind": "move", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Archive", "destinationName": "report 2.txt" }
{ "kind": "copy", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Projects" }
{ "kind": "rename", "path": "/Users/me/Inbox/report.txt", "newName": "summary.txt" }
{ "kind": "mkdir", "parentDir": "/Users/me/Inbox", "name": "2026" }
{ "kind": "trash", "path": "/Users/me/Inbox/old.txt" }
```

`destinationName` is optional and defaults to the source leaf name. Duplicate operations and two
steps targeting one path are reduced/warned at plan time, not at apply time.

### `PlannedStep`

```json
{
  "operation": { "kind": "move", "source": "/Users/me/Inbox/report.txt", "destinationDir": "/Users/me/Archive" },
  "source": "/Users/me/Inbox/report.txt",
  "destination": "/Users/me/Archive/report.txt",
  "conflict": "exists",
  "warning": null,
  "sourceBytes": 18432,
  "externalSource": false
}
```

- `source`/`destination` are absolute, resolved paths. `source` is empty for `mkdir`;
  `destination` is empty for `trash`.
- `conflict` is `null`, `"exists"`, `"caseOnly"`, `"crossVolume"`, or `"invalidName"`. `exists`
  and `invalidName` block apply until the caller re-plans; `caseOnly` and `crossVolume` are
  warnings with a defined strategy.
- `warning` is a human-readable note (`null` when none).
- `sourceBytes` is the regular-file source size, or `null` for folders, links, and `mkdir`.
  It is informational for the Plan Sheet and adapters; it is not used for validation.
- `externalSource`/`externalIndex` appear for steps planned from a recorded OS drop batch.

### `OperationPlan`

```json
{
  "planId": "6f0c2e2e-93c0-4f51-8c1b-0b9e2a0dbe41",
  "rootId": "root-8d3f9a0b2c4e6f80",
  "steps": [ /* PlannedStep[] */ ],
  "warnings": ["duplicate operation skipped: /Users/me/Inbox/a.txt"],
  "createdAt": 1765000000,
  "expiresAt": 1765000300
}
```

Plan ids are UUIDs. Plans live in memory, expire after **300 seconds** (`PLAN_TTL_SECONDS`), and
carry fingerprints of every affected directory. `apply_plan` revalidates all of that before the
first mutation: expiry, containment, source existence, destination absence, symlink resolution,
and the directory fingerprints. A plan whose tree changed is rejected with `plan is stale: …;
re-plan` and is returned to the store so the adapter can re-plan. A successful apply consumes the
plan.

### `ApplyResult` and `StepError`

```json
{
  "completed": 1,
  "failed": 0,
  "undoToken": "0b5e4a2c-6a7f-4f6f-b9b0-5b0d6f9c2f4a",
  "errors": []
}
```

Each `errors[]` entry is `{ "index": 0, "source": "…", "destination": "…", "error": "…" }`,
where `index` is the 0-based plan step. Per-step progress is emitted as `op-progress`:

```json
{ "planId": "…", "index": 0, "total": 3, "operation": "move", "source": "…", "destination": "…", "status": "completed", "error": null }
```

`status` is `completed`, `failed`, or `skipped` (a `stop_plan` request skips the remainder).
Trash steps never appear in an undo token because Trash is not undoable in v1.

### `JournalEntry`

```json
{
  "timestamp": "2026-12-12T08:49:12.345Z",
  "actor": "user",
  "planId": "…",
  "step": 0,
  "operation": "move",
  "source": "…",
  "destination": "…",
  "result": "completed",
  "error": null,
  "undoToken": "…"
}
```

One line is appended per attempted step after the batch runs, to
`<app data>/journal.jsonl`; the file rotates at 5 MB to `journal.1.jsonl`. `journal_tail(limit)`
reads only the current file, newest first, skipping corrupt lines. `actor` is the approval string
sent by the caller (`user` or `automation`). The journal is append-only and app-wide; the Journal
sheet is read-only.

### `GraphSnapshot`

`snapshot(rootId, depth)` walks at most `depth.min(4)` levels below the root, skips symlinks
entirely, and stops at 5,000 nodes. Traversal is sorted by name, so repeated calls on an unchanged
tree produce identical JSON.

```json
{
  "rootId": "root-8d3f9a0b2c4e6f80",
  "depth": 2,
  "truncated": false,
  "nodeCount": 3,
  "root": {
    "node": {
      "id": "/Users/me/Inbox",
      "parentId": null,
      "name": "Inbox",
      "path": "/Users/me/Inbox",
      "kind": "folder",
      "isSymlink": false,
      "isPackage": false,
      "heavy": false,
      "isHidden": false,
      "hasChildren": true,
      "childCount": 2,
      "size": null,
      "modifiedAt": 1765000000,
      "error": null
    },
    "children": [ /* SnapshotNode[] */ ]
  }
}
```

A folder at the depth limit reports `hasChildren: null` and `childCount: null` rather than reading
a second directory. `truncated` is true when the 5,000-node cap was hit. `kind` is `"folder"` or
`"file"`; packages are files with `isPackage: true`. `heavy` marks a folder whose name means it
usually holds thousands of generated entries (`node_modules`, `.git`, `target`, …); the UI keeps
those at their preview until the user asks for them, and the field is advisory for adapters.

### `TreeSizesResult` and `SizeInfo`

```json
{
  "jobId": "size-1-1765000000000",
  "sizes": [
    {
      "path": "/Users/me/Inbox/Projects",
      "bytes": 4294967296,
      "files": 1204,
      "folders": 17,
      "errors": 1,
      "partial": true,
      "capped": false,
      "skippedHeavy": false
    }
  ]
}
```

One `SizeInfo` is returned per requested path in request order; `bytes` is the recursive sum for a
folder or the file's own length for a requested file, and `folders` counts subdirectories below the
requested folder (excluding the requested folder itself). `errors` counts entries that could not be
stat'd or listed; `partial` is true when any such error occurred. A requested symlink returns zero
totals. Flag texts must be surfaced by callers: `capped` means the node/depth cap stopped the walk,
`skippedHeavy` means heavy folders were left out, and `partial` means totals are incomplete.

### `LargestItemsResult` and `LargestEntry`

```json
{
  "jobId": "size-2-1765000000000",
  "path": "/Users/me/Inbox",
  "totalBytes": 4509721805,
  "files": 1209,
  "folders": 17,
  "errors": 1,
  "partial": true,
  "capped": false,
  "skippedHeavy": true,
  "entries": [
    {
      "path": "/Users/me/Inbox/Media/Album-01/Feature/hero.raw",
      "parentId": "/Users/me/Inbox/Media/Album-01/Feature",
      "name": "hero.raw",
      "kind": "file",
      "bytes": 4507000000
    }
  ]
}
```

`largest_items` performs one bounded iterative post-order walk of `path` (the renderer passes the
root), honoring the same limits, heavy-skip, symlink-skip, error, and cancellation rules. Folder
entries report their recursive subtree bytes; file entries report their own bytes; the requested
root itself is excluded from `entries`. Results are ranked by `bytes` descending, then `path`
ascending. `limit` defaults to **100** and clamps to **1–200**; only the top-k candidates are kept
in memory during the walk. `totalBytes`/`files`/`folders` describe the requested folder and feed the
sidebar footer total (`Total: 12.4 GB · 8,310 items` plus a `partial` indicator when applicable).

### `RootSettings`

```json
{ "rootId": "root-8d3f9a0b2c4e6f80", "path": "/Users/me/Inbox", "automationEnabled": false }
```

## Approval and automation

`apply_plan(rootId, planId, approval)` accepts:

- **`"user"`** — a human reviewed this exact plan in the Plan Sheet and pressed Approve. An
  adapter must never synthesize this value; it exists so the UI's approval path is explicit.
- **`"automation"`** — the caller is acting on the user's standing opt-in for this root.

Automation is **off by default**. It is enabled only through `set_root_automation(rootId, true)`,
and only by user action (the Settings surface; the command exists now, the full Settings panel is
T8). The opt-in is persisted in `<app data>/settings.json` keyed by **canonical root path**, not
the transient `rootId` (root ids can take a `-2` suffix when two paths collide):

```json
{ "automationRoots": ["/Users/me/Inbox"] }
```

- Missing, empty, or corrupt `settings.json` means no automation roots — never "on".
- Disabling removes the path and persists immediately.
- `plan_ops`, `plan_import`, the Plan Sheet, and `apply_plan` can never enable automation.
- `apply_plan` resolves the root before checking approval, so an unknown root reports
  `unknown root` rather than an automation error.
- With automation disabled, an `"automation"` apply is rejected with
  `apply_plan: automation is not enabled for this root` and the plan stays available.

The automation gate is checked when the plan is applied, not when it is planned: the user can
enable automation after a plan exists and apply that same plan. Conversely, disabling it stops
any later automation apply.

## Undo

A successful apply returns one `undoToken` for the whole batch. `undo(rootId, token)` reverses
completed steps newest-first. Tokens are in-memory and belong to the root; a token is consumed
once the batch is fully reversed, and is kept while steps remain after a partial failure. Trash,
and the destructive Replace pre-step, are not undoable; replaced items are recoverable from the
system Trash.

## Security boundary

- **No server, no network.** There is no HTTP listener, no socket, no remote content, and no
  `fs`/`shell`/`http` Tauri plugin. Adding one would change the product's security posture.
- **One mutation path.** The UI and any adapter plan through `plan_ops`/`plan_import` and mutate
  only through `apply_plan`/`undo`. `src-tauri/src/core` never imports `tauri`, so the same rules
  can be linked into a local process.
- **Root containment.** Every source and destination is resolved against the canonical root.
  Symlinks are never followed for mutations or snapshots. OS drops are recorded by the window and
  exposed to callers only as an opaque `dropId` plus indices.
- **Approval is the trust boundary.** The Tauri bridge is trusted; the renderer is not given a
  filesystem API. An adapter that hands `user` approval to an automated decision has bypassed the
  product's approval semantics even though the command would accept it.
- **App data only.** Journal, settings, recents, window state, and the onboarding sample workspace
  live under the app data directory, never next to user files. The sample command takes no path
  argument, refuses symlink targets, and writes only below `<app data>/FoldGraph Sample/`. Errors
  are strings; logs stay local.

## Example client flow

```text
open_root("/Users/me/Inbox")                         -> RootInfo { rootId }
snapshot(rootId, 3)                                  -> GraphSnapshot
plan_ops(rootId, [
  Move { source: ".../report.txt", destinationDir: ".../Archive" },
])
                                                     -> OperationPlan (one step, conflict: exists)
# Surface the plan to the user. On Keep Both, re-plan with destinationName "report 2.txt".
plan_ops(rootId, [Move { ..., destinationName: "report 2.txt" }])
                                                     -> OperationPlan (no conflict)
apply_plan(rootId, plan.planId, "user")              -> ApplyResult { undoToken }
journal_tail(50)                                     -> JournalEntry[] (planId, result, undoToken)
undo(rootId, undoToken)                              -> restores the source
```

An MCP host would expose these as tools with the same argument names and pass through
`approval: "user"` only after the human approves the rendered plan; automation requires the
persisted per-root opt-in described above. There is no second planning or mutation path to
implement.
