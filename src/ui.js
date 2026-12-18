/**
 * Explicit render functions for the static shell: toolbar state, welcome,
 * sidebar, breadcrumb, inspector, banner, zoom label, and toast.
 *
 * Views read the snapshot they are given; they never mutate the store.
 */

import { iconSvg } from "./icons.js";
import { sheetSections } from "./shortcuts.js";
import {
  baseName,
  formatBytes,
  formatDate,
  formatRelativeTime,
  kindLabel,
  plural,
  truncateMiddle,
  truncatePath,
} from "./format.js";
import {
  formatFooterTotal,
  formatLargestTotal,
  formatPercent,
  formatSizeProgress,
  formatSizeSummary,
  formatFlagNotes,
  percentOf,
} from "./insight.js";

const PLATFORM_NAMES = {
  macos: "macOS",
  windows: "Windows",
  linux: "Linux",
  web: "Web",
};

const OPERATION_LABELS = {
  move: "Move",
  copy: "Copy",
  rename: "Rename",
  mkdir: "New folder",
  trash: "Move to Trash",
};

const CONFLICT_LABELS = {
  exists: "Already exists",
  caseOnly: "Case-only rename",
  crossVolume: "Cross-volume",
  invalidName: "Invalid name",
};


/** Platform key used for CSS hooks such as the macOS overlay title bar. */
export function platformKey() {
  const agent = navigator.userAgent;
  if (/Mac/i.test(agent)) return "macos";
  if (/Win/i.test(agent)) return "windows";
  if (/Linux/i.test(agent)) return "linux";
  return "web";
}

/** Human-readable platform name. */
export function platformName() {
  return PLATFORM_NAMES[platformKey()] ?? PLATFORM_NAMES.web;
}

/** Replace every `[data-icon]` placeholder with its static inline SVG. */
export function hydrateIcons() {
  for (const node of document.querySelectorAll("[data-icon]")) {
    const name = node.dataset.icon;
    if (!name) continue;
    const size = Number(node.dataset.iconSize) || 16;
    node.innerHTML = iconSvg(name, size);
  }
}

/**
 * Switch between the welcome and graph layouts.
 * @param {"welcome" | "graph"} view
 */
export function setView(view) {
  const app = document.getElementById("app");
  if (app) app.dataset.view = view;
  const welcome = document.getElementById("welcome");
  if (welcome) welcome.hidden = view !== "welcome";
  if (view === "welcome") showInspector(false);
}

/**
 * Update toolbar controls from the current snapshot.
 * @param {object} options
 */
export function renderToolbar(options) {
  const {
    hasRoot,
    showFiles,
    showHidden,
    theme,
    inspectorOpen,
    busy,
    sortBy,
    sortDir,
    largestOpen,
  } = options;

  const files = document.getElementById("btn-files");
  if (files) {
    files.disabled = !hasRoot;
    files.setAttribute("aria-pressed", String(Boolean(showFiles)));
    files.classList.toggle("is-active", Boolean(showFiles));
    files.title = showFiles ? "Hide files" : "Show files";
  }

  const hidden = document.getElementById("btn-hidden");
  if (hidden) {
    hidden.disabled = !hasRoot;
    hidden.setAttribute("aria-pressed", String(Boolean(showHidden)));
    hidden.classList.toggle("is-active", Boolean(showHidden));
    hidden.title = showHidden ? "Hide hidden items" : "Show hidden items";
  }

  const themeButton = document.getElementById("btn-theme");
  if (themeButton) {
    const iconName = theme === "light" ? "sun" : theme === "dark" ? "moon" : "contrast";
    themeButton.innerHTML = iconSvg(iconName, 15);
    themeButton.title =
      theme === "light"
        ? "Appearance: Light. Switch to dark"
        : theme === "dark"
          ? "Appearance: Dark. Switch to system"
          : "Appearance: System. Switch to light";
  }

  const inspector = document.getElementById("btn-inspector");
  if (inspector) {
    inspector.classList.toggle("is-active", Boolean(inspectorOpen));
    inspector.setAttribute("aria-pressed", String(Boolean(inspectorOpen)));
  }

  const sortField = document.getElementById("sort-field");
  if (sortField) {
    sortField.disabled = !hasRoot;
    const value = ["name", "size", "modified", "kind"].includes(sortBy)
      ? sortBy
      : "name";
    if (sortField.value !== value) sortField.value = value;
  }
  const sortDirButton = document.getElementById("btn-sort-dir");
  if (sortDirButton) {
    const descending = sortDir === "desc";
    sortDirButton.disabled = !hasRoot;
    sortDirButton.setAttribute("aria-pressed", String(descending));
    const label = descending
      ? "Sort direction: descending"
      : "Sort direction: ascending";
    sortDirButton.setAttribute("aria-label", label);
    sortDirButton.title = `${label}. Click to toggle.`;
    sortDirButton.innerHTML = iconSvg(
      descending ? "chevron-down" : "chevron-up",
      14,
    );
  }
  const largest = document.getElementById("btn-largest");
  if (largest) {
    largest.disabled = !hasRoot;
    largest.setAttribute("aria-pressed", String(Boolean(largestOpen)));
    largest.classList.toggle("is-active", Boolean(largestOpen));
    largest.title = largestOpen
      ? "Hide largest in this tree"
      : "Largest in this tree";
  }

  const search = document.getElementById("search-input");
  if (search) {
    search.disabled = !hasRoot;
    search.placeholder = hasRoot ? "Search" : "Open a folder to search";
  }

  const open = document.getElementById("btn-open");
  if (open) open.disabled = Boolean(busy);
  const welcomeOpen = document.getElementById("btn-open-welcome");
  if (welcomeOpen) welcomeOpen.disabled = Boolean(busy) || options.runtimeAvailable === false;
  const welcomeSample = document.getElementById("btn-sample-welcome");
  if (welcomeSample) {
    welcomeSample.disabled = Boolean(busy) || options.runtimeAvailable === false;
  }
}

/**
 * Render the welcome state: primary actions, recents with relative times,
 * and inline errors + removal for missing recent roots.
 * @param {object} options
 */
export function renderWelcome(options) {
  const {
    recents,
    onOpen,
    onRecent,
    onRemoveRecent,
    recentError,
    runtimeAvailable,
    busy,
  } = options;
  const list = document.getElementById("welcome-recents");
  if (!list) return;
  list.replaceChildren();

  const disabled = runtimeAvailable === false || Boolean(busy);
  const openButton = document.getElementById("btn-open-welcome");
  if (openButton) openButton.disabled = disabled;
  const sampleButton = document.getElementById("btn-sample-welcome");
  if (sampleButton) sampleButton.disabled = disabled;

  const note = document.getElementById("welcome-runtime");
  if (note) {
    note.hidden = runtimeAvailable !== false;
    note.textContent = runtimeAvailable === false
      ? "The Tauri runtime is not available, so this preview cannot read folders."
      : "";
  }

  const bullets = document.getElementById("welcome-bullets");
  const hasRecents = Boolean(recents && recents.length > 0);
  if (bullets) bullets.hidden = hasRecents;
  if (!hasRecents) {
    list.hidden = true;
    return;
  }
  list.hidden = false;

  const heading = document.createElement("h2");
  heading.className = "welcome__recents-title";
  heading.textContent = "Recent folders";
  list.appendChild(heading);

  for (const root of recents) {
    const item = document.createElement("div");
    item.className = "welcome-recent-item";
    item.dataset.path = root.path;

    const button = document.createElement("button");
    button.type = "button";
    button.className = "welcome-recent";
    button.title = root.path;
    const icon = document.createElement("span");
    icon.className = "welcome-recent__icon";
    icon.innerHTML = iconSvg("folder", 16);
    const label = document.createElement("span");
    label.className = "welcome-recent__label";
    label.textContent = truncateMiddle(root.name, 28);
    label.title = root.name;
    const path = document.createElement("span");
    path.className = "welcome-recent__path";
    path.textContent = truncatePath(root.path, 42);
    path.title = root.path;
    const time = document.createElement("span");
    time.className = "welcome-recent__time";
    time.textContent = formatRelativeTime(root.lastOpenedAt);
    button.append(icon, label, path, time);
    button.addEventListener("click", () => onRecent(root));
    item.appendChild(button);

    if (recentError?.path === root.path) {
      const error = document.createElement("div");
      error.className = "welcome-recent__error";
      error.setAttribute("role", "alert");
      const message = document.createElement("span");
      message.className = "welcome-recent__error-text";
      message.textContent = recentError.message || "This folder is no longer available.";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "welcome-recent__remove";
      remove.textContent = "Remove from recents";
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        onRemoveRecent?.(root.path);
      });
      error.append(message, remove);
      item.appendChild(error);
    }
    list.appendChild(item);
  }
}

/**
 * Render the floating sidebar.
 * @param {object} options
 */
export function renderSidebar(options) {
  const {
    root,
    recents,
    stats,
    version,
    status,
    onRoot,
    onRecent,
    onOpen,
    recentError,
    onRemoveRecent,
    rootSize,
  } = options;
  const location = document.getElementById("sidebar-location");
  const recentList = document.getElementById("sidebar-recents");
  const footer = document.getElementById("sidebar-footer");

  if (location) {
    location.replaceChildren();
    if (root) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sidebar-item sidebar-item--root";
      button.title = root.path;
      button.dataset.dropPath = root.path;
      button.innerHTML = `${iconSvg("folder-open", 16)}<span class="sidebar-item__label"></span>`;
      button.querySelector(".sidebar-item__label").textContent = root.name;
      button.addEventListener("click", () => onRoot(root.path));
      location.appendChild(button);
    } else {
      const empty = document.createElement("p");
      empty.className = "sidebar__empty";
      empty.textContent = "No folder open.";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sidebar-item sidebar-item--action";
      button.innerHTML = `${iconSvg("folder", 16)}<span class="sidebar-item__label">Open Folder…</span>`;
      button.addEventListener("click", onOpen);
      location.append(empty, button);
    }
  }

  if (recentList) {
    recentList.replaceChildren();
    const items = (recents ?? []).filter((entry) => entry.path !== root?.path);
    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "sidebar__empty";
      empty.textContent = root ? "No other recent folders." : "No recent folders.";
      recentList.appendChild(empty);
    } else {
      for (const entry of items) {
        const wrapper = document.createElement("div");
        wrapper.className = "sidebar-recent";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "sidebar-item";
        button.title = entry.path;
        button.innerHTML = `${iconSvg("folder", 15)}<span class="sidebar-item__label"></span>`;
        button.querySelector(".sidebar-item__label").textContent = entry.name;
        button.addEventListener("click", () => onRecent(entry));
        wrapper.appendChild(button);
        if (recentError?.path === entry.path) {
          const error = document.createElement("div");
          error.className = "sidebar-recent__error";
          error.setAttribute("role", "alert");
          const message = document.createElement("span");
          message.className = "sidebar-recent__message";
          message.textContent =
            recentError.message || "This folder is no longer available.";
          const remove = document.createElement("button");
          remove.type = "button";
          remove.className = "sidebar-recent__remove";
          remove.textContent = "Remove from recents";
          remove.addEventListener("click", () => onRemoveRecent?.(entry.path));
          error.append(message, remove);
          wrapper.appendChild(error);
        }
        recentList.appendChild(wrapper);
      }
    }
  }

  if (footer) {
    footer.replaceChildren();
    const statusLine = document.createElement("span");
    statusLine.className = "sidebar-footer__status";
    statusLine.textContent = status || "Ready";
    footer.appendChild(statusLine);

    if (root) {
      const counts = document.createElement("span");
      counts.className = "sidebar-footer__counts";
      counts.textContent = `${plural(stats.total, "item")} · ${plural(stats.folders, "folder")} loaded`;
      footer.appendChild(counts);

      if (rootSize) {
        const total = document.createElement("span");
        total.className = "sidebar-footer__total";
        total.textContent = formatFooterTotal(rootSize);
        const notes = formatFlagNotes(rootSize);
        total.title = notes.length > 0 ? notes.join(" · ") : "Root folder total";
        total.setAttribute(
          "aria-label",
          `${formatFooterTotal(rootSize)}${notes.length > 0 ? `, ${notes.join(", ")}` : ""}`,
        );
        footer.appendChild(total);
      }

      const path = document.createElement("span");
      path.className = "sidebar-footer__path";
      path.textContent = truncatePath(root.path, 34);
      path.title = root.path;
      path.setAttribute("aria-label", root.path);
      footer.appendChild(path);
    }

    if (version) {
      const versionLine = document.createElement("span");
      versionLine.className = "sidebar-footer__version";
      versionLine.textContent = `FoldGraph ${version}`;
      footer.appendChild(versionLine);
    }
  }
}

/**
 * Render the toolbar breadcrumb.
 * @param {{ name: string, path: string }[]} segments
 * @param {(path: string) => void} onNavigate
 */
export function renderBreadcrumb(segments, onNavigate) {
  const list = document.getElementById("breadcrumb-list");
  if (!list) return;
  list.replaceChildren();

  if (!segments || segments.length === 0) {
    const item = document.createElement("li");
    const label = document.createElement("span");
    label.className = "breadcrumb__current";
    label.textContent = "No folder open";
    item.appendChild(label);
    list.appendChild(item);
    return;
  }

  segments.forEach((segment, index) => {
    const item = document.createElement("li");
    item.className = "breadcrumb__item";
    const last = index === segments.length - 1;
    if (last) {
      const current = document.createElement("span");
      current.className = "breadcrumb__current";
      current.textContent = segment.name;
      current.title = segment.path;
      current.dataset.dropPath = segment.path;
      item.appendChild(current);
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "breadcrumb__link";
      button.textContent = segment.name;
      button.title = segment.path;
      button.dataset.dropPath = segment.path;
      button.addEventListener("click", () => onNavigate(segment.path));
      const chevron = document.createElement("span");
      chevron.className = "breadcrumb__chevron";
      chevron.innerHTML = iconSvg("chevron-right", 13);
      item.append(button, chevron);
    }
    list.appendChild(item);
  });
}

/**
 * Render the inspector body.
 * @param {object} options
 */
export function renderInspector(options) {
  const {
    node,
    details,
    error,
    loading,
    iconFor,
    sizeInfo,
    sizeJob,
    sizeProgress,
    sizeError,
    onCalculateSize,
    onCancelSize,
  } = options;
  const body = document.getElementById("inspector-body");
  if (!body) return;
  body.replaceChildren();

  if (!node) {
    const empty = document.createElement("div");
    empty.className = "inspector__empty";
    empty.innerHTML = `${iconSvg("inspector", 24)}<p>Select a file or folder to inspect it.</p>`;
    body.appendChild(empty);
    setInspectorActionsEnabled(false);
    return;
  }

  const preview = document.createElement("div");
  preview.className = "inspector__preview";
  const image = document.createElement("img");
  image.className = "inspector__icon";
  image.alt = "";
  image.draggable = false;
  image.width = 40;
  image.height = 40;
  iconFor(node.path, image, node.kind === "folder");
  const name = document.createElement("h3");
  name.className = "inspector__name";
  name.textContent = truncateMiddle(node.name, 36);
  name.title = node.name;
  const kind = document.createElement("p");
  kind.className = "inspector__kind";
  kind.textContent = kindLabel(node);
  preview.append(image, name, kind);
  body.appendChild(preview);

  const list = document.createElement("dl");
  list.className = "inspector__meta";

  addDefinition(list, "Path", node.path, "mono break");
  const sizeValue =
    node.kind === "folder"
      ? sizeInfo
        ? formatBytes(sizeInfo.bytes)
        : "—"
      : formatBytes(details?.size ?? node.size);
  addDefinition(list, "Size", sizeValue, "mono");

  if (node.kind === "folder") {
    list.appendChild(
      buildFolderSizeBlock({
        node,
        sizeInfo,
        sizeJob,
        sizeProgress,
        sizeError,
        onCalculateSize,
        onCancelSize,
      }),
    );
  }

  addDefinition(
    list,
    "Modified",
    formatDate(details?.modifiedAt ?? node.modifiedAt),
    "mono",
  );
  addDefinition(list, "Permissions", loading ? "…" : details?.permissions ?? "—", "mono");

  if (loading && node.isSymlink) {
    addDefinition(list, "Link target", "…", "mono break");
  } else if (details?.symlinkTarget) {
    addDefinition(list, "Link target", details.symlinkTarget, "mono break");
  }

  body.appendChild(list);

  if (error) {
    const problem = document.createElement("p");
    problem.className = "inspector__error";
    problem.innerHTML = `${iconSvg("alert", 13)}<span></span>`;
    problem.querySelector("span").textContent = error;
    body.appendChild(problem);
  }

  setInspectorActionsEnabled(true);
}

/** On-demand folder size controls and result inside the inspector. */
function buildFolderSizeBlock({
  node,
  sizeInfo,
  sizeJob,
  sizeProgress,
  sizeError,
  onCalculateSize,
  onCancelSize,
}) {
  const block = document.createElement("div");
  block.className = "inspector__size";

  if (sizeJob) {
    const running = document.createElement("p");
    running.className = "inspector__size-progress";
    running.setAttribute("role", "status");
    running.setAttribute("aria-live", "polite");
    running.dataset.jobId = sizeJob.jobId ?? "";
    running.textContent = `Calculating… ${formatSizeProgress(sizeProgress)}`;
    block.appendChild(running);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button button--secondary inspector__size-action";
    cancel.dataset.action = "cancel-size";
    cancel.textContent = "Cancel";
    cancel.setAttribute("aria-label", `Cancel calculating size of ${node.name}`);
    cancel.addEventListener("click", () => onCancelSize?.());
    block.appendChild(cancel);
    return block;
  }

  if (sizeInfo) {
    const summary = document.createElement("p");
    summary.className = "inspector__size-summary";
    summary.textContent = formatSizeSummary(sizeInfo);
    block.appendChild(summary);
    for (const note of formatFlagNotes(sizeInfo)) {
      const line = document.createElement("p");
      line.className = "inspector__size-note";
      line.textContent = note;
      block.appendChild(line);
    }
  }

  if (sizeError) {
    const failure = document.createElement("p");
    failure.className = "inspector__error";
    failure.innerHTML = `${iconSvg("alert", 13)}<span></span>`;
    failure.querySelector("span").textContent = sizeError;
    block.appendChild(failure);
  }

  const calculate = document.createElement("button");
  calculate.type = "button";
  calculate.className = "button button--secondary inspector__size-action";
  calculate.dataset.action = "calculate-size";
  calculate.textContent = sizeInfo ? "Recalculate size" : "Calculate size";
  calculate.setAttribute(
    "aria-label",
    `${sizeInfo ? "Recalculate" : "Calculate"} size of ${node.name}`,
  );
  calculate.title = node.heavy
    ? "Walk this heavy folder on demand (not listed in the graph)"
    : "Walk this folder recursively to total its bytes";
  calculate.addEventListener("click", () => onCalculateSize?.(node.path));
  block.appendChild(calculate);
  return block;
}

function addDefinition(list, label, value, className) {
  const row = document.createElement("div");
  row.className = "inspector__row";
  const term = document.createElement("dt");
  term.textContent = label;
  const detail = document.createElement("dd");
  if (className) detail.className = className;
  detail.textContent = value;
  detail.title = value;
  row.append(term, detail);
  list.appendChild(row);
}

function setInspectorActionsEnabled(enabled) {
  for (const id of ["btn-reveal", "btn-open-item", "btn-copy"]) {
    const button = document.getElementById(id);
    if (button) button.disabled = !enabled;
  }
}

/** Labels for the inspector actions on this platform. */
export function renderInspectorActions() {
  const labels = {
    macos: { reveal: "Reveal in Finder", open: "Open", copy: "Copy Path" },
    windows: { reveal: "Show in Explorer", open: "Open", copy: "Copy Path" },
    linux: { reveal: "Show in Folder", open: "Open", copy: "Copy Path" },
    web: { reveal: "Reveal", open: "Open", copy: "Copy Path" },
  }[platformKey()];
  const reveal = document.getElementById("btn-reveal-label");
  const open = document.getElementById("btn-open-label");
  const copy = document.getElementById("btn-copy-label");
  if (reveal) reveal.textContent = labels.reveal;
  if (open) open.textContent = labels.open;
  if (copy) copy.textContent = labels.copy;
}

/** Show or hide the inspector pane. */
export function showInspector(open) {
  const inspector = document.getElementById("inspector");
  if (inspector) inspector.hidden = !open;
  const app = document.getElementById("app");
  if (app) app.dataset.inspector = open ? "open" : "closed";
}

/** Is the inspector visible? */
export function isInspectorOpen() {
  const inspector = document.getElementById("inspector");
  return Boolean(inspector && !inspector.hidden);
}

/**
 * Render the non-modal "Largest in this tree" panel docked in the viewport.
 * @param {object} options
 */
export function renderLargestPanel(options) {
  const panel = document.getElementById("largest-panel");
  const body = document.getElementById("largest-panel-body");
  if (!panel || !body) return;

  const { open, root, state, onClose, onCancel, onScanAgain, onReveal, onToggleAll } =
    options;
  const visible = Boolean(open && root);
  panel.hidden = !visible;
  const close = document.getElementById("btn-close-largest");
  if (close) close.onclick = () => onClose?.();
  body.replaceChildren();
  if (!visible) return;

  const snapshot = state ?? { status: "idle" };
  const status = snapshot.status ?? "idle";

  if (status === "running") {
    const progress = document.createElement("p");
    progress.className = "largest-panel__progress";
    progress.setAttribute("role", "status");
    progress.setAttribute("aria-live", "polite");
    progress.dataset.jobId = snapshot.jobId ?? "";
    progress.textContent = `Scanning… ${formatSizeProgress(snapshot.progress)}`;
    body.appendChild(progress);

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "button button--secondary largest-panel__action";
    cancel.dataset.action = "cancel-largest";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => onCancel?.());
    body.appendChild(cancel);
    return;
  }

  if (status === "cancelled") {
    const note = document.createElement("p");
    note.className = "largest-panel__cancelled";
    note.textContent = "Cancelled";
    body.appendChild(note);
    const again = document.createElement("button");
    again.type = "button";
    again.className = "button button--secondary largest-panel__action";
    again.dataset.action = "scan-again";
    again.textContent = "Scan again";
    again.addEventListener("click", () => onScanAgain?.());
    body.appendChild(again);
    return;
  }

  if (status === "error") {
    const failure = document.createElement("p");
    failure.className = "largest-panel__error";
    failure.setAttribute("role", "alert");
    failure.textContent = snapshot.error || "Could not scan this folder.";
    body.appendChild(failure);
    const again = document.createElement("button");
    again.type = "button";
    again.className = "button button--secondary largest-panel__action";
    again.dataset.action = "scan-again";
    again.textContent = "Scan again";
    again.addEventListener("click", () => onScanAgain?.());
    body.appendChild(again);
    return;
  }

  if (status !== "done" || !snapshot.result) {
    const idle = document.createElement("p");
    idle.className = "largest-panel__idle";
    idle.textContent = "Rank this tree's largest folders and files.";
    body.appendChild(idle);
    const scan = document.createElement("button");
    scan.type = "button";
    scan.className = "button button--secondary largest-panel__action";
    scan.dataset.action = "scan-again";
    scan.textContent = "Scan again";
    scan.addEventListener("click", () => onScanAgain?.());
    body.appendChild(scan);
    return;
  }

  const result = snapshot.result;
  const formatted = formatLargestTotal(result);
  const total = document.createElement("p");
  total.className = "largest-panel__total";
  total.textContent = `Total: ${formatted.summary}`;
  body.appendChild(total);

  if (formatted.notes.length > 0) {
    const flags = document.createElement("ul");
    flags.className = "largest-panel__flags";
    for (const note of formatted.notes) {
      const item = document.createElement("li");
      item.className = "largest-panel__flag";
      item.textContent = note;
      flags.appendChild(item);
    }
    body.appendChild(flags);
  }

  const entries = Array.isArray(result.entries) ? result.entries : [];
  if (entries.length === 0) {
    const empty = document.createElement("p");
    empty.className = "largest-panel__idle";
    empty.textContent = "No items to rank.";
    body.appendChild(empty);
    return;
  }

  const showAll = Boolean(snapshot.showAll);
  const visibleEntries = showAll ? entries : entries.slice(0, 10);
  const largest = entries[0]?.bytes ?? 0;
  const list = document.createElement("ol");
  list.className = "largest-panel__list";
  for (const entry of visibleEntries) {
    const item = document.createElement("li");
    item.className = "largest-panel__item";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "largest-panel__entry";
    button.dataset.path = entry.path;
    button.title = entry.path;
    const percentText = formatPercent(entry.bytes, result.totalBytes);
    button.setAttribute(
      "aria-label",
      `${entry.name}, ${formatBytes(entry.bytes)}, ${percentText} of total. Reveal in graph.`,
    );

    const line = document.createElement("span");
    line.className = "largest-panel__entry-line";
    const name = document.createElement("span");
    name.className = "largest-panel__entry-name";
    name.textContent = entry.name;
    const value = document.createElement("span");
    value.className = "largest-panel__entry-value";
    value.textContent = `${formatBytes(entry.bytes)} · ${percentText}`;
    line.append(name, value);

    const track = document.createElement("span");
    track.className = "largest-panel__bar";
    track.setAttribute("aria-hidden", "true");
    const fill = document.createElement("span");
    fill.className = "largest-panel__bar-fill";
    fill.style.width = `${Math.min(100, Math.max(0, percentOf(entry.bytes, largest)))}%`;
    track.appendChild(fill);

    button.append(line, track);
    button.addEventListener("click", () => onReveal?.(entry.path));
    item.appendChild(button);
    list.appendChild(item);
  }
  body.appendChild(list);

  if (entries.length > 10) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "button button--secondary largest-panel__more";
    more.dataset.action = "toggle-all";
    more.setAttribute("aria-expanded", String(showAll));
    more.textContent = showAll ? "Show top 10" : "Show all";
    more.setAttribute(
      "aria-label",
      showAll
        ? "Show top 10 largest items"
        : `Show all ${entries.length} largest items`,
    );
    more.addEventListener("click", () => onToggleAll?.());
    body.appendChild(more);
  }
}

/**
 * Update the progress line of a running size job in place. Only the text node
 * changes: rebuilding the inspector or largest panel body on every
 * `size-progress` event would replace the Cancel button, drop keyboard focus,
 * and swallow pointer clicks.
 * @param {{ kind?: string, jobId?: string | null, progress?: object }} options
 */
export function renderSizeProgress({ kind, jobId, progress } = {}) {
  const isLargest = kind === "largest";
  const bodyId = isLargest ? "largest-panel-body" : "inspector-body";
  const selector = isLargest
    ? ".largest-panel__progress"
    : ".inspector__size-progress";
  const line = document.getElementById(bodyId)?.querySelector(selector);
  if (!line) return;
  if (jobId != null && line.dataset.jobId !== jobId) return;
  const prefix = isLargest ? "Scanning…" : "Calculating…";
  line.textContent = `${prefix} ${formatSizeProgress(progress)}`;
}

/** Update the zoom HUD label. */
export function renderZoom(percent) {
  const label = document.getElementById("zoom-label");
  if (label) label.textContent = `${percent}%`;
}

/**
 * Update the navigation HUD: Fit to Selection availability and the
 * "Recentre on root" control shown only when the root card is off-screen.
 * @param {{ hasRoot: boolean, hasSelection: boolean, recenterVisible: boolean }} options
 */
export function renderNavigationHud({ hasRoot, hasSelection, recenterVisible }) {
  const fitSelection = document.getElementById("btn-fit-selection");
  if (fitSelection) {
    const enabled = Boolean(hasRoot && hasSelection);
    fitSelection.disabled = !enabled;
    const label = enabled
      ? "Fit to Selection (⇧⌘0)"
      : "Select a card or row to fit (⇧⌘0)";
    fitSelection.title = label;
    fitSelection.setAttribute("aria-label", label);
  }
  const recenter = document.getElementById("btn-recenter-root");
  if (recenter) {
    recenter.hidden = !(hasRoot && recenterVisible);
  }
}

/**
 * Show, hide, and update the collapsed state of the minimap shell. The
 * preference is stored separately; this only reflects the effective UI state.
 * @param {{ shellVisible: boolean, panelVisible: boolean, pressed: boolean }} options
 */
export function renderMinimap({ shellVisible, panelVisible, pressed }) {
  const shell = document.getElementById("minimap-shell");
  const panel = document.getElementById("minimap");
  const toggle = document.getElementById("btn-minimap-toggle");
  if (shell) shell.hidden = !shellVisible;
  if (panel) panel.hidden = !panelVisible;
  if (toggle) {
    toggle.setAttribute("aria-pressed", String(Boolean(pressed)));
    toggle.classList.toggle("is-active", Boolean(pressed));
    toggle.title = pressed ? "Hide minimap (⇧⌘M)" : "Show minimap (⇧⌘M)";
    toggle.setAttribute("aria-label", "Toggle minimap");
  }
}

/**
 * Update the progressive-loading HUD. It reports the deepest loaded level,
 * offers one batch or a full expansion, and shows a safety-cap warning.
 * @param {object} options
 * @param {boolean} options.hasRoot
 * @param {number} options.depth
 * @param {number} options.batchSize
 * @param {number} options.maxDepth
 * @param {boolean} options.busy
 * @param {boolean} options.done
 * @param {string} [options.warning]
 */
export function renderLoadControl(options) {
  const { hasRoot, depth, batchSize, maxDepth, busy, done, warning } = options;
  const hud = document.getElementById("load-hud");
  if (!hud) return;
  hud.hidden = !hasRoot;

  const label = document.getElementById("load-depth-label");
  if (label) {
    const levels = Number(depth) || 0;
    label.textContent = `Loaded ${levels} level${levels === 1 ? "" : "s"}`;
  }

  const more = document.getElementById("btn-load-more");
  if (more) {
    const batch = Number(batchSize) || 10;
    more.textContent = `Load ${batch} more`;
    more.disabled = Boolean(busy || done || depth >= maxDepth);
  }

  const all = document.getElementById("btn-load-all");
  if (all) all.disabled = Boolean(busy || done || depth >= maxDepth);

  const note = document.getElementById("load-warning");
  if (note) {
    note.hidden = !warning;
    note.textContent = warning ?? "";
  }
  hud.classList.toggle("is-busy", Boolean(busy));
}

/** Show a small match count beside the search field, or clear it. */
export function setSearchStatus(text, title = "") {
  const status = document.getElementById("search-status");
  if (!status) return;
  status.textContent = text || "";
  status.title = title || "";
  status.hidden = !text;
}

const TOAST_DURATION_MS = 4200;
const TOAST_MAX_VISIBLE = 3;
/** @type {{ element: HTMLElement, timer: number }[]} */
let olderToasts = [];
/** Current primary toast record; `#toast` always shows the newest message. */
let currentToast = null;

function buildOlderToast(record, remaining) {
  const element = makeToastNode(record.message, record.kind);
  element.classList.add("toast--older");
  element.dataset.toast = "older";
  if (record.action) {
    const actionButton = document.createElement("button");
    actionButton.type = "button";
    actionButton.className = "toast__action";
    actionButton.textContent = record.action.label;
    actionButton.addEventListener("click", () => {
      dismissOlderToast(entry);
      record.action.onClick();
    });
    element.append(actionButton);
  }
  const entry = { element, timer: 0 };
  entry.timer = setTimeout(() => dismissOlderToast(entry), remaining);
  return entry;
}

function makeToastNode(message, kind) {
  const node = document.createElement("div");
  node.className = "toast";
  if (kind === "error") node.classList.add("toast--error");
  const text = document.createElement("span");
  text.className = "toast__text";
  text.textContent = message;
  node.append(text);
  return node;
}

function dismissOlderToast(entry) {
  if (!entry) return;
  clearTimeout(entry.timer);
  entry.element.remove();
  olderToasts = olderToasts.filter((candidate) => candidate !== entry);
}

function trimExtraToasts() {
  const visibleExtras = olderToasts.filter(
    (entry) => entry.element.isConnected,
  );
  while (visibleExtras.length > TOAST_MAX_VISIBLE - 1) {
    const oldest = visibleExtras.shift();
    dismissOlderToast(oldest);
  }
  olderToasts = visibleExtras;
}

function demoteCurrentToast() {
  if (!currentToast) return;
  clearTimeout(currentToast.timer);
  const remaining = Math.max(600, currentToast.expiresAt - Date.now());
  const record = { ...currentToast };
  currentToast = null;
  const stack = document.getElementById("toast-stack");
  if (!stack) return;
  const entry = buildOlderToast(record, remaining);
  // Older notices stack above the newest `#toast` in chronological order
  // (oldest on top, current at the bottom).
  const current = document.getElementById("toast");
  stack.insertBefore(entry.element, current?.parentElement === stack ? current : null);
  olderToasts.push(entry);
  trimExtraToasts();
}

/**
 * Show a bottom toast. The stack keeps at most three visible notices, each
 * with its own 4.2 s auto-dismiss timer, an optional action (Undo/Reveal),
 * and a polite announcement through the shared live region. `#toast` stays the
 * newest toast so existing callers and tests keep their hooks.
 * @param {string} message
 * @param {{ label: string, onClick: () => void } | null} [action]
 * @param {"info" | "error"} [kind]
 */
export function showToast(message, action = null, kind = "info") {
  const toast = document.getElementById("toast");
  const text = document.getElementById("toast-text");
  const actionButton = document.getElementById("toast-action");
  if (!toast || !text || !actionButton) return;

  if (currentToast && !toast.hidden) demoteCurrentToast();
  clearTimeout(currentToast?.timer);

  text.textContent = message;
  toast.classList.toggle("toast--error", kind === "error");
  actionButton.hidden = !action;
  actionButton.onclick = null;
  if (action) {
    actionButton.textContent = action.label;
    actionButton.onclick = () => {
      hideToast();
      action.onClick();
    };
  }
  toast.hidden = false;
  const timer = setTimeout(() => hideToast(), TOAST_DURATION_MS);
  currentToast = {
    message,
    kind,
    action,
    timer,
    expiresAt: Date.now() + TOAST_DURATION_MS,
  };
  announce(String(message ?? ""));
}

/** Hide the current toast (all older notices keep running their own timers). */
export function hideToast() {
  const toast = document.getElementById("toast");
  if (toast) toast.hidden = true;
  if (currentToast) {
    clearTimeout(currentToast.timer);
    currentToast = null;
  }
}

/* -------------------------------------------------------------- announcer */

let announceTimer = 0;

/**
 * Speak one short message through the single live region. Toasts stay visual;
 * this is the screen-reader channel, so a message is never announced twice.
 * @param {string} message
 * @param {{ assertive?: boolean }} [options]
 */
export function announce(message, { assertive = false } = {}) {
  const region = document.getElementById("announcer");
  if (!region || !message) return;
  region.setAttribute("aria-live", assertive ? "assertive" : "polite");
  region.textContent = "";
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => {
    region.textContent = String(message);
  }, 40);
}

/** Announce a selection change with the row's kind. */
export function announceSelection(node) {
  if (!node) {
    announce("Selection cleared");
    return;
  }
  announce(`Selected ${node.name}, ${kindLabel(node)}`);
}

/**
 * Show the banner with data-driven actions, or hide it with `null`.
 *
 * Pass `banner.actions` for Recovery flows (`Grant Access`, `Dismiss`);
 * without them the root-recovery `Locate`/`Close` pair is used.
 *
 * @param {{ kind: string, message: string, area?: string, actions?: { label: string, primary?: boolean, onClick?: () => void }[] } | null} banner
 * @param {{ onLocate?: () => void, onClose?: () => void }} handlers
 */
export function showBanner(banner, handlers = {}) {
  const element = document.getElementById("banner");
  if (!element) return;
  if (!banner) {
    element.hidden = true;
    element.classList.remove("banner--permission");
    return;
  }

  element.replaceChildren();
  element.classList.toggle("banner--permission", banner.kind === "permission");
  const glyph = document.createElement("span");
  glyph.className = "banner__icon";
  const glyphName =
    banner.kind === "missing"
      ? "locate"
      : banner.kind === "permission"
        ? "lock"
        : "alert";
  glyph.innerHTML = iconSvg(glyphName, 15);
  const text = document.createElement("span");
  text.className = "banner__text";
  text.textContent = banner.message;

  const actions =
    Array.isArray(banner.actions) && banner.actions.length > 0
      ? banner.actions
      : [
          { label: "Locate", primary: true, onClick: handlers.onLocate },
          { label: "Close", onClick: handlers.onClose },
        ];

  element.append(glyph, text);
  for (const action of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `banner__button${action.primary ? " banner__button--primary" : ""}`;
    button.textContent = action.label;
    button.addEventListener("click", () => action.onClick?.());
    element.appendChild(button);
  }
  element.hidden = false;
}

/* --------------------------------------------------------------- history */

/**
 * Enable or disable the toolbar undo/redo controls.
 * @param {{ canUndo: boolean, canRedo: boolean, undoLabel?: string, redoLabel?: string }} state
 */
export function renderHistory({ canUndo, canRedo, undoLabel, redoLabel }) {
  const undo = document.getElementById("btn-undo");
  const redo = document.getElementById("btn-redo");
  if (undo) {
    undo.disabled = !canUndo;
    undo.title = canUndo
      ? `${undoLabel ? `Undo ${undoLabel}` : "Undo"} (⌘Z)`
      : "Nothing to undo";
  }
  if (redo) {
    redo.disabled = !canRedo;
    redo.title = canRedo
      ? `${redoLabel ? `Redo ${redoLabel}` : "Redo"} (⇧⌘Z)`
      : "Nothing to redo";
  }
}

/* ---------------------------------------------------------- context menu */

let contextMenuCleanup = null;
let contextMenuOpener = null;

/**
 * Show the DOM context menu at a viewport position.
 * @param {{ x: number, y: number, items: { label?: string, shortcut?: string, action?: () => void, disabled?: boolean, separator?: boolean }[] }} options
 */
export function showContextMenu({ x, y, items }) {
  hideContextMenu();
  const menu = document.getElementById("context-menu");
  if (!menu) return;
  menu.replaceChildren();
  contextMenuOpener =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;

  for (const item of items) {
    if (item.separator) {
      const separator = document.createElement("div");
      separator.className = "context-menu__separator";
      separator.setAttribute("role", "separator");
      menu.appendChild(separator);
      continue;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "context-menu__item";
    button.setAttribute("role", "menuitem");
    button.disabled = Boolean(item.disabled);
    const label = document.createElement("span");
    label.textContent = item.label;
    button.appendChild(label);
    if (item.shortcut) {
      const shortcut = document.createElement("span");
      shortcut.className = "context-menu__shortcut";
      shortcut.textContent = item.shortcut;
      button.appendChild(shortcut);
    }
    button.addEventListener("click", () => {
      hideContextMenu();
      item.action?.();
    });
    button.addEventListener("focus", () => button.scrollIntoView({ block: "nearest" }));
    menu.appendChild(button);
  }

  menu.hidden = false;
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - rect.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - rect.height - 8))}px`;

  const onPointer = (event) => {
    if (!menu.contains(event.target)) hideContextMenu();
  };
  const menuItems = () =>
    [...menu.querySelectorAll(".context-menu__item:not(:disabled)")];
  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hideContextMenu();
      return;
    }
    if (event.key === "Tab") {
      // A menu is one focus scope; Tab cycles inside it instead of leaving.
      event.preventDefault();
      const items = menuItems();
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement);
      const delta = event.shiftKey ? -1 : 1;
      items[(index + delta + items.length) % items.length]?.focus();
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const items = menuItems();
      if (items.length === 0) return;
      const index = items.indexOf(document.activeElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
              items.length;
      items[next]?.focus();
    }
  };
  const onBlur = () => hideContextMenu();

  // Defer so the pointerdown that opened the menu cannot close it.
  setTimeout(() => {
    if (menu.hidden) return;
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
  }, 0);

  contextMenuCleanup = () => {
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("resize", onBlur);
  };
  menu.querySelector(".context-menu__item:not(:disabled)")?.focus();
}

/** Hide the DOM context menu and return focus to its opener. */
export function hideContextMenu() {
  const menu = document.getElementById("context-menu");
  const wasOpen = Boolean(menu && !menu.hidden);
  if (menu) menu.hidden = true;
  contextMenuCleanup?.();
  contextMenuCleanup = null;
  if (wasOpen && contextMenuOpener?.isConnected) {
    contextMenuOpener.focus({ preventScroll: true });
  }
  contextMenuOpener = null;
}

/* ------------------------------------------------------------------ sheets */

let sheetState = null;
let sheetWired = false;

/**
 * Keep Tab inside a modal layer and remember what to focus on close. Returns a
 * release function; the caller owns Escape handling.
 */
function trapFocus(layer) {
  const previous =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const focusables = () =>
    [...layer.querySelectorAll(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
    )].filter((element) => element.getClientRects().length > 0);

  const onKey = (event) => {
    if (event.key !== "Tab") return;
    const elements = focusables();
    if (elements.length === 0) {
      event.preventDefault();
      return;
    }
    const first = elements[0];
    const last = elements[elements.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };
  document.addEventListener("keydown", onKey, true);

  return () => {
    document.removeEventListener("keydown", onKey, true);
    if (previous?.isConnected) {
      previous.focus({ preventScroll: true });
    }
  };
}

/**
 * Keep the canvas edge dimming class in sync with whichever modal layer is on
 * top (palette, sheet, or progress). Purely visual; keyboard handling stays in
 * each layer's own Escape handler.
 */
export function syncOverlayClass() {
  const app = document.getElementById("app");
  if (!app) return;
  const open = ["palette-layer", "sheet-layer", "progress-layer"].some(
    (id) => document.getElementById(id)?.hidden === false,
  );
  app.classList.toggle("has-overlay", open);
}

function ensureSheetWiring() {
  if (sheetWired) return;
  sheetWired = true;
  document.getElementById("sheet-close")?.addEventListener("click", () => {
    if (sheetState?.dismissible !== false) closeSheet();
  });
  const layer = document.getElementById("sheet-layer");
  layer?.addEventListener("pointerdown", (event) => {
    if (event.target === layer && sheetState?.dismissible !== false) {
      closeSheet();
    }
  });
}

function sheetButton(label, { primary = false, destructive = false, onClick } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "button button--secondary sheet__button";
  if (primary) button.classList.add("button--primary");
  if (destructive) button.classList.add("button--destructive");
  button.textContent = label;
  button.addEventListener("click", () => onClick?.());
  return button;
}

/**
 * Open the generic modal sheet. Only one sheet exists at a time.
 */
function openSheet({ title, body, footer = [], dismissible = true, onDismiss }) {
  ensureSheetWiring();
  closeSheet();
  const layer = document.getElementById("sheet-layer");
  const titleElement = document.getElementById("sheet-title");
  const bodyElement = document.getElementById("sheet-body");
  const footerElement = document.getElementById("sheet-footer");
  if (!layer || !titleElement || !bodyElement || !footerElement) return null;

  titleElement.textContent = title ?? "";
  bodyElement.replaceChildren();
  if (body) bodyElement.appendChild(body);
  footerElement.replaceChildren(...footer);
  layer.hidden = false;
  syncOverlayClass();

  const onKey = (event) => {
    if (event.key === "Escape" && dismissible) {
      event.preventDefault();
      event.stopPropagation();
      closeSheet();
    }
  };
  document.addEventListener("keydown", onKey, true);
  const releaseFocus = trapFocus(layer);
  sheetState = { dismissible, onDismiss, onKey, releaseFocus };
  const focusTarget =
    footer.find((button) => button.classList?.contains("button--primary")) ??
    footer.find((button) => !button.disabled);
  focusTarget?.focus();
  return { body: bodyElement, footer: footerElement };
}

/** Close the generic modal sheet. */
export function closeSheet() {
  const layer = document.getElementById("sheet-layer");
  if (layer) layer.hidden = true;
  syncOverlayClass();
  if (!sheetState) return;
  const { onDismiss, onKey, releaseFocus } = sheetState;
  sheetState = null;
  document.removeEventListener("keydown", onKey, true);
  releaseFocus?.();
  onDismiss?.();
}

/**
 * A yes/no confirmation. Resolves false for Cancel, Escape, or the close
 * button; true only after the named action is clicked.
 * @returns {Promise<boolean>}
 */
export function showConfirmSheet({
  title,
  message,
  confirmLabel = "Continue",
  cancelLabel = "Cancel",
  destructive = false,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(value);
    };
    const body = document.createElement("p");
    body.className = "sheet__message";
    body.textContent = message;
    const footer = [
      sheetButton(cancelLabel, { onClick: () => finish(false) }),
      sheetButton(confirmLabel, {
        primary: true,
        destructive,
        onClick: () => finish(true),
      }),
    ];
    openSheet({
      title,
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(false),
    });
  });
}

/**
 * Plan review sheet. Every planned step is a source → destination row with
 * operation, bytes, conflict, and warning. Rows with an `exists` conflict can
 * choose Keep Both / Replace / Skip, with Apply to all. Approve resolves with
 * the decisions so the caller re-plans and applies; the sheet never mutates.
 *
 * @param {{ plan: any, onHighlight?: (highlight: { sources: string[], destinations: string[] } | null) => void }} options
 * @returns {Promise<{ approved: boolean, decisions: Map<number, string> }>}
 */
export function showPlanSheet({ plan, onHighlight }) {
  return new Promise((resolve) => {
    let settled = false;
    const steps = plan?.steps ?? [];
    const decisions = new Map();
    for (const index of steps.keys()) decisions.set(index, "keep");
    const existsRows = steps
      .map((step, index) => ({ step, index }))
      .filter((entry) => entry.step.conflict === "exists");
    const invalid = steps.some((step) => step.conflict === "invalidName");

    const finish = (approved) => {
      if (settled) return;
      settled = true;
      onHighlight?.(null);
      closeSheet();
      resolve({ approved, decisions: new Map(decisions) });
    };

    const body = document.createElement("div");
    body.className = "plan-sheet";

    const totalBytes = steps.reduce(
      (sum, step) => sum + (step.sourceBytes ?? 0),
      0,
    );
    const intro = document.createElement("p");
    intro.className = "sheet__message";
    intro.textContent =
      `${plural(steps.length, "step")} planned` +
      (totalBytes > 0 ? ` · ${formatBytes(totalBytes)} involved` : "") +
      ". Nothing is applied until you approve.";
    body.appendChild(intro);

    if (plan?.warnings?.length) {
      const notes = document.createElement("ul");
      notes.className = "sheet__warnings";
      for (const text of plan.warnings.slice(0, 5)) {
        const item = document.createElement("li");
        item.textContent = text;
        notes.appendChild(item);
      }
      body.appendChild(notes);
    }

    const highlightFor = (step) => ({
      sources: step.source ? [step.source] : [],
      destinations: step.destination ? [step.destination] : [],
    });

    let allButtons = new Map();
    if (existsRows.length > 1) {
      const all = document.createElement("div");
      all.className = "plan-all";
      const allLabel = document.createElement("span");
      allLabel.className = "plan-all__label";
      allLabel.textContent = "Apply to all";
      all.appendChild(allLabel);
      for (const [value, label] of [
        ["keep", "Keep Both"],
        ["replace", "Replace"],
        ["skip", "Skip"],
      ]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "plan-choice";
        button.textContent = label;
        button.addEventListener("click", () => {
          for (const entry of existsRows) setDecision(entry.index, value);
          syncAllButtons();
        });
        allButtons.set(value, button);
        all.appendChild(button);
      }
      body.appendChild(all);
    }

    const list = document.createElement("div");
    list.className = "plan-list";
    /** @type {Map<number, Map<string, HTMLButtonElement>>} */
    const rowButtons = new Map();
    for (const [index, step] of steps.entries()) {
      const row = document.createElement("div");
      row.className = "plan-row";
      row.dataset.index = String(index);
      row.tabIndex = 0;
      if (step.conflict) row.classList.add(`is-${step.conflict}`);

      const main = document.createElement("div");
      main.className = "plan-row__main";

      const head = document.createElement("div");
      head.className = "plan-row__head";
      const operation = document.createElement("span");
      operation.className = "plan-row__operation";
      operation.textContent = OPERATION_LABELS[step.operation?.kind] ?? step.operation?.kind ?? "Change";
      const name = document.createElement("span");
      name.className = "plan-row__name";
      name.textContent =
        baseName(step.source || step.destination) || step.operation?.name || "folder";
      name.title = step.source || step.destination;
      head.append(operation, name);
      if (step.conflict) {
        const badge = document.createElement("span");
        badge.className = "plan-row__badge";
        badge.textContent = CONFLICT_LABELS[step.conflict] ?? step.conflict;
        head.appendChild(badge);
      }
      main.appendChild(head);

      const paths = document.createElement("div");
      paths.className = "plan-row__paths";
      const from = document.createElement("span");
      from.className = "plan-row__path";
      from.textContent = step.source ? truncatePath(step.source, 36) : "New";
      from.title = step.source;
      const arrow = document.createElement("span");
      arrow.className = "plan-row__arrow";
      arrow.textContent = "→";
      const to = document.createElement("span");
      to.className = "plan-row__path";
      to.textContent = step.destination ? truncatePath(step.destination, 36) : "Trash";
      to.title = step.destination;
      paths.append(from, arrow, to);
      main.appendChild(paths);

      const meta = document.createElement("div");
      meta.className = "plan-row__meta";
      meta.textContent =
        step.sourceBytes != null
          ? `${formatBytes(step.sourceBytes)} involved`
          : step.operation?.kind === "mkdir"
            ? "New folder"
            : "Folder or link";
      main.appendChild(meta);

      if (step.warning) {
        const warning = document.createElement("p");
        warning.className = "plan-row__warning";
        warning.textContent = step.warning;
        main.appendChild(warning);
      }
      row.appendChild(main);

      if (step.conflict === "exists") {
        const choices = document.createElement("div");
        choices.className = "plan-choice-group";
        const buttons = new Map();
        for (const [value, label] of [
          ["keep", "Keep Both"],
          ["replace", "Replace"],
          ["skip", "Skip"],
        ]) {
          const button = document.createElement("button");
          button.type = "button";
          button.className = "plan-choice";
          button.textContent = label;
          button.setAttribute("aria-pressed", String(value === "keep"));
          if (value === "keep") button.classList.add("is-active");
          button.addEventListener("click", () => {
            setDecision(index, value);
            syncAllButtons();
          });
          buttons.set(value, button);
          choices.appendChild(button);
        }
        rowButtons.set(index, buttons);
        row.appendChild(choices);
      }

      const show = () => onHighlight?.(highlightFor(step));
      const clear = () => onHighlight?.(null);
      row.addEventListener("pointerenter", show);
      row.addEventListener("pointerleave", clear);
      row.addEventListener("focusin", show);
      row.addEventListener("focusout", clear);
      list.appendChild(row);
    }
    body.appendChild(list);

    const warning = document.createElement("p");
    warning.className = "sheet__note";
    warning.textContent =
      "Replace is not undoable for the replaced item: it is moved to Trash and can be revealed from there.";
    body.appendChild(warning);

    function setDecision(index, value) {
      decisions.set(index, value);
      const buttons = rowButtons.get(index);
      if (buttons) {
        for (const [key, button] of buttons) {
          button.classList.toggle("is-active", key === value);
          button.setAttribute("aria-pressed", String(key === value));
        }
      }
      warning.classList.toggle(
        "is-visible",
        [...decisions.values()].includes("replace"),
      );
    }

    function syncAllButtons() {
      for (const [value, button] of allButtons) {
        const active = existsRows.every(
          (entry) => decisions.get(entry.index) === value,
        );
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
      }
    }

    const approve = sheetButton("Approve", {
      primary: true,
      onClick: () => finish(true),
    });
    if (invalid) {
      approve.disabled = true;
      approve.title = "Fix the invalid name before approving this plan.";
    }
    const footer = [sheetButton("Reject", { onClick: () => finish(false) }), approve];

    openSheet({
      title: "Review plan",
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(false),
    });
  });
}

/**
 * Read-only journal sheet. `load` is called on open and on Refresh and must
 * return newest-first `JournalEntry` rows; the view never writes.
 * @param {{ load: () => Promise<any[]> }} options
 */
export function showJournalSheet({ load }) {
  let closed = false;
  const body = document.createElement("div");
  body.className = "journal-sheet";
  const intro = document.createElement("p");
  intro.className = "sheet__message";
  intro.textContent =
    "Every attempted step, newest first. The journal is append-only and this view is read-only.";
  const list = document.createElement("div");
  list.className = "journal-list";
  body.append(intro, list);

  const refreshButton = sheetButton("Refresh", {
    onClick: () => {
      void refresh();
    },
  });
  const footer = [
    refreshButton,
    sheetButton("Close", { primary: true, onClick: () => closeSheet() }),
  ];
  openSheet({
    title: "Journal",
    body,
    footer,
    dismissible: true,
    onDismiss: () => {
      closed = true;
    },
  });

  function renderEntries(entries) {
    list.replaceChildren();
    if (!entries || entries.length === 0) {
      const empty = document.createElement("p");
      empty.className = "journal-empty";
      empty.textContent = "No operations have been applied yet.";
      list.appendChild(empty);
      return;
    }

    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = "journal-row";
      if (entry.result === "failed") row.classList.add("is-failed");

      const head = document.createElement("div");
      head.className = "journal-row__head";
      const time = document.createElement("span");
      time.className = "journal-row__time";
      time.textContent = formatJournalTime(entry.timestamp);
      time.title = entry.timestamp ?? "";
      const operation = document.createElement("span");
      operation.className = "journal-row__operation";
      operation.textContent =
        OPERATION_LABELS[entry.operation] ?? entry.operation ?? "Change";
      const result = document.createElement("span");
      result.className = "journal-row__result";
      result.textContent = entry.result ?? "—";
      head.append(time, operation, result);

      const paths = document.createElement("div");
      paths.className = "journal-row__paths";
      paths.textContent = `${entry.source ? truncatePath(entry.source, 34) : "—"} → ${entry.destination ? truncatePath(entry.destination, 34) : "Trash"}`;
      paths.title = `${entry.source || "—"} → ${entry.destination || "Trash"}`;

      const meta = document.createElement("div");
      meta.className = "journal-row__meta";
      const parts = [`Actor: ${entry.actor || "—"}`, `Plan: ${entry.planId || "—"}`];
      if (entry.undoToken) parts.push(`Undo: ${entry.undoToken}`);
      meta.textContent = parts.join(" · ");

      row.append(head, paths, meta);
      if (entry.error) {
        const error = document.createElement("p");
        error.className = "journal-row__error";
        error.textContent = entry.error;
        row.appendChild(error);
      }
      list.appendChild(row);
    }
  }

  async function refresh() {
    if (closed) return;
    refreshButton.disabled = true;
    list.replaceChildren();
    const loading = document.createElement("p");
    loading.className = "journal-empty";
    loading.textContent = "Loading…";
    list.appendChild(loading);
    try {
      const entries = await load();
      if (closed) return;
      renderEntries(entries);
    } catch (error) {
      if (closed) return;
      const note = document.createElement("p");
      note.className = "sheet__message sheet__message--error";
      note.textContent = String(error?.message ?? error);
      list.replaceChildren(note);
    } finally {
      if (!closed) refreshButton.disabled = false;
    }
  }

  void refresh();
}

/** Short local timestamp for the journal; the raw RFC3339 value is the title. */
function formatJournalTime(value) {
  const date = new Date(value ?? "");
  if (Number.isNaN(date.getTime())) return value || "—";
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
}


/**
 * Pick a destination folder for Move To….
 * @param {{ folders: { path: string, name: string, depth: number }[], exclude: Set<string>, currentDir?: string | null }} options
 * @returns {Promise<string | null>}
 */
export function showMoveToSheet({ folders, exclude, currentDir = null }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (path) => {
      if (settled) return;
      settled = true;
      closeSheet();
      resolve(path);
    };

    const body = document.createElement("div");
    body.className = "move-to";
    const list = document.createElement("div");
    list.className = "move-to__list";
    let selectable = 0;
    for (const folder of folders) {
      const blocked = exclude?.has?.(folder.path);
      const button = document.createElement("button");
      button.type = "button";
      button.className = "move-to__item";
      button.disabled = blocked;
      button.style.paddingLeft = `${8 + Math.min(folder.depth, 6) * 14}px`;
      const icon = document.createElement("span");
      icon.className = "move-to__icon";
      icon.innerHTML = iconSvg("folder", 15);
      const name = document.createElement("span");
      name.className = "move-to__name";
      name.textContent = folder.name;
      const path = document.createElement("span");
      path.className = "move-to__path";
      path.textContent = truncatePath(folder.path, 38);
      path.title = folder.path;
      button.append(icon, name, path);
      if (folder.path === currentDir) {
        button.classList.add("is-current");
        button.title = "Items are already here";
      }
      button.addEventListener("click", () => finish(folder.path));
      list.appendChild(button);
      if (!blocked) selectable += 1;
    }
    body.appendChild(list);
    if (selectable === 0) {
      const empty = document.createElement("p");
      empty.className = "sheet__message";
      empty.textContent = "There is no other loaded folder to move to.";
      body.appendChild(empty);
    }

    const footer = [sheetButton("Cancel", { onClick: () => finish(null) })];
    openSheet({
      title: "Move To…",
      body,
      footer,
      dismissible: true,
      onDismiss: () => finish(null),
    });
  });
}

/**
 * Settings sheet. Controls update the store only through the callbacks, and
 * each callback resolves `true` when the change persisted; a rejected change
 * puts the control back where it was.
 *
 * @param {object} options
 * @param {{ focusDepth: number, loadBatchSize: number, showFiles: boolean, showHidden: boolean, confirmTrash: boolean, animations: boolean, reopenLastRoot: boolean }} options.settings
 * @param {{ name: string, path: string } | null} options.root
 * @param {boolean} options.automationEnabled
 * @param {(patch: object) => Promise<boolean>} options.onChange
 * @param {(enabled: boolean) => Promise<boolean>} options.onAutomationChange
 * @param {() => Promise<boolean>} options.onResetRecents
 */
export function showSettingsSheet({
  settings,
  root,
  automationEnabled,
  onChange,
  onAutomationChange,
  onResetRecents,
}) {
  const body = document.createElement("div");
  body.className = "settings-sheet";

  const section = (title) => {
    const element = document.createElement("section");
    element.className = "settings-section";
    const heading = document.createElement("h3");
    heading.className = "settings-section__title";
    heading.textContent = title;
    element.appendChild(heading);
    body.appendChild(element);
    return element;
  };

  const row = (parent, label, note) => {
    const wrapper = document.createElement("label");
    wrapper.className = "settings-row";
    const text = document.createElement("span");
    text.className = "settings-row__text";
    const name = document.createElement("span");
    name.className = "settings-row__label";
    name.textContent = label;
    text.appendChild(name);
    if (note) {
      const detail = document.createElement("span");
      detail.className = "settings-row__note";
      detail.textContent = note;
      text.appendChild(detail);
    }
    wrapper.appendChild(text);
    parent.appendChild(wrapper);
    return wrapper;
  };

  const toggle = (parent, label, note, initial, apply) => {
    const wrapper = row(parent, label, note);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "settings-toggle";
    input.checked = Boolean(initial);
    let current = Boolean(initial);
    input.addEventListener("change", async () => {
      const next = input.checked;
      input.disabled = true;
      const saved = await apply(next);
      input.disabled = false;
      if (saved === false) input.checked = current;
      else current = next;
    });
    wrapper.appendChild(input);
    return input;
  };

  const numberSelect = (parent, label, note, initial, fallback, apply) => {
    const wrapper = row(parent, label, note);
    const select = document.createElement("select");
    select.className = "settings-select";
    select.setAttribute("aria-label", label);
    for (let value = 1; value <= 20; value += 1) {
      const option = document.createElement("option");
      option.value = String(value);
      option.textContent = `${value} level${value === 1 ? "" : "s"}`;
      select.appendChild(option);
    }
    let current = Math.min(20, Math.max(1, Number(initial) || fallback));
    select.value = String(current);
    select.addEventListener("change", async () => {
      const next = Number(select.value);
      select.disabled = true;
      const saved = await apply(next);
      select.disabled = false;
      if (saved === false) select.value = String(current);
      else current = next;
    });
    wrapper.appendChild(select);
    return select;
  };

  const view = section("View");
  numberSelect(
    view,
    "Focus depth",
    "Levels fitted into view after the initial load (1–20).",
    settings.focusDepth,
    4,
    (value) => onChange({ focusDepth: value }),
  );
  numberSelect(
    view,
    "Load batch size",
    "Levels added by each Load more action (1–20).",
    settings.loadBatchSize,
    10,
    (value) => onChange({ loadBatchSize: value }),
  );

  const densityRow = document.createElement("div");
  densityRow.className = "settings-row";
  densityRow.dataset.setting = "density";
  const densityText = document.createElement("span");
  densityText.className = "settings-row__text";
  const densityLabel = document.createElement("span");
  densityLabel.className = "settings-row__label";
  densityLabel.id = "settings-density-label";
  densityLabel.textContent = "Density";
  const densityNote = document.createElement("span");
  densityNote.className = "settings-row__note";
  densityNote.textContent =
    "Comfortable uses 28 px header and rows; Compact tightens both to 24 px.";
  densityText.append(densityLabel, densityNote);
  const densityGroup = document.createElement("div");
  densityGroup.className = "settings-segmented";
  densityGroup.setAttribute("role", "radiogroup");
  densityGroup.setAttribute("aria-labelledby", "settings-density-label");
  let currentDensity = settings.density === "compact" ? "compact" : "comfortable";
  const densityButtons = new Map();
  for (const option of [
    { value: "comfortable", label: "Comfortable" },
    { value: "compact", label: "Compact" },
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "settings-segment";
    button.textContent = option.label;
    button.setAttribute("role", "radio");
    button.setAttribute("aria-checked", String(option.value === currentDensity));
    button.tabIndex = option.value === currentDensity ? 0 : -1;
    if (option.value === currentDensity) button.classList.add("is-active");
    button.addEventListener("click", async () => {
      if (option.value === currentDensity) return;
      const previous = currentDensity;
      currentDensity = option.value;
      for (const [value, candidate] of densityButtons) {
        const active = value === currentDensity;
        candidate.setAttribute("aria-checked", String(active));
        candidate.classList.toggle("is-active", active);
        candidate.tabIndex = active ? 0 : -1;
      }
      densityButtons.get(currentDensity)?.focus();
      const saved = await onChange({ density: option.value });
      if (saved === false) {
        currentDensity = previous;
        for (const [value, candidate] of densityButtons) {
          const active = value === currentDensity;
          candidate.setAttribute("aria-checked", String(active));
          candidate.classList.toggle("is-active", active);
          candidate.tabIndex = active ? 0 : -1;
        }
      }
    });
    button.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = currentDensity === "compact" ? "comfortable" : "compact";
      densityButtons.get(next)?.click();
    });
    densityButtons.set(option.value, button);
    densityGroup.appendChild(button);
  }
  densityRow.append(densityText, densityGroup);
  view.appendChild(densityRow);

  toggle(
    view,
    "Show files",
    "Include files as leaves in the graph.",
    settings.showFiles,
    (value) => onChange({ showFiles: value }),
  );
  toggle(
    view,
    "Show hidden items",
    "Include dotfiles and other hidden items.",
    settings.showHidden,
    (value) => onChange({ showHidden: value }),
  );
  toggle(
    view,
    "Animate the graph",
    "Turn off to remove transitions. The system reduced-motion preference always wins.",
    settings.animations,
    (value) => onChange({ animations: value }),
  );

  const startup = section("Startup");
  toggle(
    startup,
    "Reopen last folder at launch",
    "Open your most recent folder when FoldGraph launches. Off by default so FoldGraph never scans disk until you choose.",
    settings.reopenLastRoot,
    (value) => onChange({ reopenLastRoot: value }),
  );

  const safety = section("Safety");
  toggle(
    safety,
    "Confirm before moving to Trash",
    "Ask every time, including single files. Trash steps are not undoable; the items stay in the system Trash.",
    settings.confirmTrash,
    (value) => onChange({ confirmTrash: value }),
  );

  const automation = section("Automation");
  if (root) {
    toggle(
      automation,
      `Allow automation for ${root.name}`,
      `${root.path}. Off by default; an agent plan still needs this opt-in before it can apply.`,
      automationEnabled,
      (value) => onAutomationChange(value),
    );
  } else {
    const empty = document.createElement("p");
    empty.className = "settings-empty";
    empty.textContent = "Open a folder to choose its automation opt-in.";
    automation.appendChild(empty);
  }

  const maintenance = section("Recent folders");
  const resetRow = document.createElement("div");
  resetRow.className = "settings-row";
  const resetText = document.createElement("span");
  resetText.className = "settings-row__text";
  const resetLabel = document.createElement("span");
  resetLabel.className = "settings-row__label";
  resetLabel.textContent = "Reset recents";
  const resetNote = document.createElement("span");
  resetNote.className = "settings-row__note";
  resetNote.textContent =
    "Clear the recent-folder list and the folder that reopens at launch. The open folder stays open until you quit.";
  resetText.append(resetLabel, resetNote);
  const reset = sheetButton("Reset…", {
    destructive: true,
    onClick: async () => {
      reset.disabled = true;
      const saved = await onResetRecents();
      if (saved) {
        reset.textContent = "Reset";
        reset.disabled = true;
        resetNote.textContent = "Recents cleared. The next launch starts at the welcome screen.";
      } else {
        reset.disabled = false;
      }
    },
  });
  resetRow.append(resetText, reset);
  maintenance.appendChild(resetRow);

  openSheet({
    title: "Settings",
    body,
    footer: [sheetButton("Close", { primary: true, onClick: () => closeSheet() })],
    dismissible: true,
  });
}

/**
 * The three sequential first-run coach tips. Rendered in a slim, non-modal
 * strip inside the canvas so the graph stays fully interactive.
 */
export const COACH_TIPS = [
  {
    id: "cards",
    target: "cards",
    text: "Click a folder to open it — cards show 5 rows until selected.",
  },
  {
    id: "rows",
    target: "rows",
    text: "Drag a row to move it; hold ⌥ to copy.",
  },
  {
    id: "undo",
    target: "undo",
    text: "Everything is undoable — ⌘Z, and search finds anything with ⌘F.",
  },
];

/**
 * Paint the coach-tip strip or hide it. The app owns the lifecycle and button
 * handlers; this only reflects the current step and pointer target.
 * @param {{ index?: number, hidden?: boolean }} options
 */
export function renderCoachTips({ index = 0, hidden = false } = {}) {
  const strip = document.getElementById("coach-tips");
  if (!strip) return;
  if (hidden) {
    strip.hidden = true;
    strip.dataset.tip = "";
    return;
  }
  const clamped = Math.max(0, Math.min(COACH_TIPS.length - 1, index));
  const tip = COACH_TIPS[clamped];
  strip.hidden = false;
  strip.dataset.tip = tip.target;
  const step = document.getElementById("coach-tips-step");
  if (step) step.textContent = `${clamped + 1} of ${COACH_TIPS.length}`;
  const text = document.getElementById("coach-tips-text");
  if (text) text.textContent = tip.text;
  const next = document.getElementById("btn-coach-next");
  if (next) {
    next.textContent = clamped === COACH_TIPS.length - 1 ? "Done" : "Next";
  }
}

/* -------------------------------------------------------- shortcut sheet */

/**
 * Modal keyboard shortcut sheet built from the shared action registry.
 * Uses the generic sheet shell so focus trapping, Escape, and focus restore
 * behave identically to every other sheet.
 * @param {{ registry: any, platform?: string }} options
 */
export function showShortcutSheet({ registry, platform = platformKey() }) {
  const body = document.createElement("div");
  body.className = "shortcut-sheet";
  const sections = sheetSections(registry, platform);
  let rowCount = 0;
  for (const section of sections) {
    if (!section.rows.length) continue;
    const group = document.createElement("section");
    group.className = "shortcut-group";
    group.dataset.group = section.title;
    const heading = document.createElement("h3");
    heading.className = "shortcut-group__title";
    heading.textContent = section.title;
    group.append(heading);
    const list = document.createElement("div");
    list.className = "shortcut-group__rows";
    for (const row of section.rows) {
      rowCount += 1;
      const item = document.createElement("div");
      item.className = "shortcut-row";
      item.dataset.shortcutId = row.id;
      const label = document.createElement("span");
      label.className = "shortcut-row__label";
      label.textContent = row.label;
      const keys = document.createElement("kbd");
      keys.className = "shortcut-row__keys";
      keys.textContent = row.keys;
      item.append(label, keys);
      list.append(item);
    }
    group.append(list);
    body.append(group);
  }
  const note = document.createElement("p");
  note.className = "shortcut-sheet__note";
  note.textContent = "Menu items show these shortcuts too.";
  body.append(note);

  openSheet({
    title: "Keyboard Shortcuts",
    body,
    footer: [
      sheetButton("Close", { primary: true, onClick: () => closeSheet() }),
    ],
    dismissible: true,
  });
  return { groups: sections.length, rows: rowCount };
}

/* --------------------------------------------------------------- progress */

let activeProgressClose = null;

/**
 * Open the batch progress sheet. Rows follow `plan.steps`; `update` applies
 * `op-progress` events, `finish` summarizes an ApplyResult.
 */
export function openProgress({ plan, onStop }) {
  activeProgressClose?.();
  const layer = document.getElementById("progress-layer");
  const list = document.getElementById("progress-list");
  const title = document.getElementById("progress-title");
  const count = document.getElementById("progress-count");
  const footer = document.getElementById("progress-footer");
  if (!layer || !list || !title || !count || !footer) {
    return {
      update() {},
      finish() {},
      fail() {},
      close() {},
    };
  }

  const rows = new Map();
  list.replaceChildren();
  let completed = 0;
  let failed = 0;
  let stopped = false;
  let closed = false;
  let timer = 0;

  for (const [index, step] of (plan.steps ?? []).entries()) {
    const row = document.createElement("div");
    row.className = "progress-row";
    row.dataset.index = String(index);
    const glyph = document.createElement("span");
    glyph.className = "progress-row__glyph";
    glyph.innerHTML = iconSvg("dot", 12);
    const name = document.createElement("span");
    name.className = "progress-row__name";
    name.textContent = baseName(step.source || step.destination) || "folder";
    name.title = step.source || step.destination;
    const detail = document.createElement("span");
    detail.className = "progress-row__detail";
    const crossVolume =
      step.conflict === "crossVolume" ||
      /cross(es)? volumes|copying, verifying/i.test(step.warning ?? "");
    detail.textContent = crossVolume
      ? "Copies, verifies, then trashes the source"
      : "Waiting";
    row.title = [step.source, step.destination].filter(Boolean).join(" → ");
    row.append(glyph, name, detail);
    list.appendChild(row);
    rows.set(index, { row, glyph, detail, step, crossVolume });
  }

  title.textContent = `Applying ${plan.steps?.length ?? 0} item${plan.steps?.length === 1 ? "" : "s"}…`;
  count.textContent = `0 / ${plan.steps?.length ?? 0}`;

  const stopButton = sheetButton("Stop after current item", {
    onClick: () => {
      if (stopped) return;
      stopped = true;
      stopButton.disabled = true;
      stopButton.textContent = "Stopping after this item…";
      onStop?.();
    },
  });
  footer.replaceChildren(stopButton);

  layer.hidden = false;
  syncOverlayClass();
  timer = 0;
  const releaseFocus = trapFocus(layer);

  const onKey = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);

  function setStatus(index, status, error, crossVolume) {
    const row = rows.get(index);
    if (!row) return;
    row.row.classList.toggle("is-completed", status === "completed");
    row.row.classList.toggle("is-failed", status === "failed");
    row.row.classList.toggle("is-skipped", status === "skipped");
    if (status === "completed") {
      row.glyph.innerHTML = iconSvg("check", 12);
      row.detail.textContent =
        crossVolume || row.crossVolume ? "Copied and verified" : "Done";
    } else if (status === "failed") {
      row.glyph.innerHTML = iconSvg("alert", 12);
      row.detail.textContent = error || "Failed";
      row.detail.title = error || "";
      const path = row.step?.source || row.step?.destination || "";
      row.row.title = path ? `${path}\n${error || ""}` : error || "";
    } else if (status === "skipped") {
      row.glyph.innerHTML = iconSvg("minus", 12);
      row.detail.textContent = "Skipped";
    }
  }

  function update(progress) {
    if (closed) return;
    setStatus(progress.index, progress.status, progress.error, progress.crossVolume);
    if (progress.status === "completed") completed += 1;
    if (progress.status === "failed") failed += 1;
    const done = completed + failed;
    count.textContent = `${done} / ${rows.size}`;
  }

  function finish(result) {
    if (closed) return;
    const outcome = result ?? { completed, failed, errors: [] };
    completed = outcome.completed ?? completed;
    failed = outcome.failed ?? failed;
    title.textContent =
      failed > 0
        ? `Finished with ${failed} error${failed === 1 ? "" : "s"}`
        : `Applied ${completed} item${completed === 1 ? "" : "s"}`;
    count.textContent = `${completed + failed} / ${rows.size}`;
    stopButton.disabled = true;
    stopButton.hidden = true;
    const closeButton = sheetButton("Close", {
      primary: true,
      onClick: () => close(),
    });
    footer.replaceChildren(closeButton);
    closeButton.focus();
    if (failed === 0) {
      timer = setTimeout(close, 1200);
    }
  }

  function fail(message) {
    if (closed) return;
    title.textContent = "The batch could not run";
    count.textContent = "";
    stopButton.hidden = true;
    const note = document.createElement("p");
    note.className = "sheet__message sheet__message--error";
    note.textContent = message;
    list.appendChild(note);
    const closeButton = sheetButton("Close", {
      primary: true,
      onClick: () => close(),
    });
    footer.replaceChildren(closeButton);
    closeButton.focus();
  }

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    document.removeEventListener("keydown", onKey, true);
    releaseFocus();
    layer.hidden = true;
    syncOverlayClass();
    list.replaceChildren();
    footer.replaceChildren();
    if (activeProgressClose === close) activeProgressClose = null;
  }

  activeProgressClose = close;
  return { update, finish, fail, close, wasStopped: () => stopped };
}

/** Disable folder-opening controls while a picker or scan is in flight. */
export function setBusy(busy) {
  const open = document.getElementById("btn-open");
  const welcomeOpen = document.getElementById("btn-open-welcome");
  if (open) open.disabled = busy;
  if (welcomeOpen) welcomeOpen.disabled = busy;
  document.getElementById("app")?.classList.toggle("is-busy", busy);
}

/** Set the window title suffix to the open root name. */
export function setDocumentTitle(name) {
  document.title = name ? `${name} — FoldGraph` : "FoldGraph";
}

/**
 * Sidebar width class helper used by tests and console debugging.
 * @param {string} path
 */
export function displayName(path) {
  return baseName(path);
}

/* ------------------------------------------------------------- perf HUD */

let perfHudElement = null;

/**
 * Dev-only performance HUD (RKS-156). Created lazily only when enabled via
 * `?perf=1` or `window.foldgraph.perf.toggle()`, so the release DOM never
 * contains it while off. Shows the last render/layout/frame times and the
 * instantiated card/row counts against their layout totals.
 * @param {{
 *   renderMs?: number,
 *   layoutMs?: number,
 *   frameMs?: number,
 *   instantiatedCards?: number,
 *   totalCards?: number,
 *   instantiatedRows?: number,
 *   totalRows?: number,
 * }} stats
 */
export function renderPerfHud(stats) {
  if (!document.body) return null;
  if (!perfHudElement || !perfHudElement.isConnected) {
    perfHudElement = document.createElement("div");
    perfHudElement.id = "perf-hud";
    perfHudElement.className = "perf-hud";
    perfHudElement.setAttribute("aria-hidden", "true");
    document.body.appendChild(perfHudElement);
  }
  const ms = (value) =>
    `${(Number.isFinite(Number(value)) ? Number(value) : 0).toFixed(1)}ms`;
  const cards = `${stats?.instantiatedCards ?? 0}/${stats?.totalCards ?? 0}`;
  const rows = `${stats?.instantiatedRows ?? 0}/${stats?.totalRows ?? 0}`;
  perfHudElement.textContent =
    `render ${ms(stats?.renderMs)} · layout ${ms(stats?.layoutMs)} · ` +
    `frame ${ms(stats?.frameMs)} · cards ${cards} · rows ${rows}`;
  return perfHudElement;
}

export function removePerfHud() {
  if (perfHudElement) {
    perfHudElement.remove();
    perfHudElement = null;
  }
  document.getElementById("perf-hud")?.remove();
}
