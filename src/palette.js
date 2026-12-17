/**
 * Command palette: pure filtering/ranking plus the overlay controller.
 *
 * `filterPalette` is a pure function over a plain index (places, actions,
 * recents) so ranking and grouping are testable without a DOM. The controller
 * renders grouped results, traps focus, supports arrow-key navigation, hover,
 * Enter, and Escape, and restores focus to the opener on close.
 */

import { rankFuzzy } from "./fuzzy.js";
import { iconSvg } from "./icons.js";

export const PALETTE_GROUP_ORDER = ["places", "actions", "recents"];
export const PALETTE_GROUP_TITLES = {
  places: "Places",
  actions: "Actions",
  recents: "Recents",
};
export const PALETTE_MAX_VISIBLE = 12;
export const PALETTE_MAX_PLACES = 40;
export const PALETTE_MAX_ACTIONS = 40;
export const PALETTE_MAX_RECENTS = 10;
export const PALETTE_TOP_ACTIONS = 8;

function emptyResult() {
  return { groups: [], total: 0 };
}

/**
 * Filter and rank the palette index for a query string.
 *
 * Empty query results show top actions and recents (never places). Group
 * order is Places, Actions, Recents; items that tie keep their index order.
 *
 * @param {string} query
 * @param {{
 *   places?: { path: string, name: string, pathLabel?: string, kind?: string }[],
 *   actions?: { id: string, label: string, aliases?: string[], shortcut?: string, disabled?: boolean, reason?: string, top?: boolean }[],
 *   recents?: { path: string, name: string, pathLabel?: string }[],
 * }} index
 * @param {{ maxPlaces?: number, maxActions?: number, maxRecents?: number }} [options]
 */
export function filterPalette(query, index, options = {}) {
  const text = String(query ?? "").trim();
  const places = Array.isArray(index?.places) ? index.places : [];
  const actions = Array.isArray(index?.actions) ? index.actions : [];
  const recents = Array.isArray(index?.recents) ? index.recents : [];
  const maxPlaces = options.maxPlaces ?? PALETTE_MAX_PLACES;
  const maxActions = options.maxActions ?? PALETTE_MAX_ACTIONS;
  const maxRecents = options.maxRecents ?? PALETTE_MAX_RECENTS;

  const groups = [];

  if (!text) {
    const hasTopFlags = actions.some((action) => action.top === true);
    const topActions = hasTopFlags
      ? actions.filter((action) => action.top === true)
      : actions.slice(0, PALETTE_TOP_ACTIONS);
    if (topActions.length > 0) {
      groups.push({
        id: "actions",
        title: PALETTE_GROUP_TITLES.actions,
        items: topActions.slice(0, maxActions).map((action) => ({
          ...action,
          type: "action",
        })),
      });
    }
    if (recents.length > 0) {
      groups.push({
        id: "recents",
        title: PALETTE_GROUP_TITLES.recents,
        items: recents.slice(0, maxRecents).map((recent) => ({
          ...recent,
          type: "recent",
        })),
      });
    }
    return {
      groups,
      total: groups.reduce((sum, group) => sum + group.items.length, 0),
    };
  }

  const placeMatches = rankFuzzy(text, places, (place) => [
    place.name ?? "",
    place.pathLabel ?? "",
    place.path ?? "",
  ]).slice(0, maxPlaces);
  if (placeMatches.length > 0) {
    groups.push({
      id: "places",
      title: PALETTE_GROUP_TITLES.places,
      items: placeMatches.map(({ item, score, tier }) => ({
        ...item,
        type: "place",
        score,
        tier,
      })),
    });
  }

  const actionMatches = rankFuzzy(text, actions, (action) => [
    action.label ?? "",
    ...(action.aliases ?? []),
  ]).slice(0, maxActions);
  if (actionMatches.length > 0) {
    groups.push({
      id: "actions",
      title: PALETTE_GROUP_TITLES.actions,
      items: actionMatches.map(({ item, score, tier }) => ({
        ...item,
        type: "action",
        score,
        tier,
      })),
    });
  }

  const recentMatches = rankFuzzy(text, recents, (recent) => [
    recent.name ?? "",
    recent.pathLabel ?? "",
    recent.path ?? "",
  ]).slice(0, maxRecents);
  if (recentMatches.length > 0) {
    groups.push({
      id: "recents",
      title: PALETTE_GROUP_TITLES.recents,
      items: recentMatches.map(({ item, score, tier }) => ({
        ...item,
        type: "recent",
        score,
        tier,
      })),
    });
  }

  const total = groups.reduce((sum, group) => sum + group.items.length, 0);
  if (total === 0) return emptyResult();
  return { groups, total };
}

/** Flatten grouped results in display order. */
export function flattenPaletteResults(result) {
  const items = [];
  for (const group of result?.groups ?? []) {
    for (const item of group.items) items.push(item);
  }
  return items;
}

const ACTION_ICONS = {
  "file.open": "folder-open",
  "file.reload": "refresh",
  "file.newFolder": "folder-plus",
  "file.close": "close",
  "app.settings": "settings",
  "app.toggleTheme": "contrast",
  "edit.undo": "undo",
  "edit.redo": "redo",
  "edit.rename": "rename",
  "edit.trash": "trash",
  "edit.copyPath": "copy",
  "edit.reveal": "reveal",
  "journal.open": "journal",
  "view.zoomIn": "plus",
  "view.zoomOut": "minus",
  "view.fit": "fit",
  "view.fitSelection": "locate",
  "view.showFiles": "file",
  "view.showHidden": "eye-off",
  "view.inspector": "inspector",
  "view.toggleMinimap": "map",
  "view.commandPalette": "menu",
  "go.up": "chevron-up",
  "go.root": "chevron-up",
  "search.focus": "search",
  "help.shortcuts": "info",
};

function iconForItem(item) {
  if (item.type === "action") {
    return iconSvg(ACTION_ICONS[item.id] ?? "dot", 14);
  }
  if (item.type === "recent") return iconSvg("folder", 14);
  return iconSvg(item.kind === "folder" ? "folder" : "file", 14);
}

/**
 * Create the palette overlay controller.
 * @param {{
 *   layer: HTMLElement,
 *   input: HTMLInputElement,
 *   results: HTMLElement,
 *   onRun: (item: any) => void,
 *   onClose?: () => void,
 * }} options
 */
export function createPalette({ layer, input, results, onRun, onClose }) {
  let index = { places: [], actions: [], recents: [] };
  let result = emptyResult();
  let flatItems = [];
  let activeIndex = -1;
  let previousFocus = null;
  let isOpen = false;

  function itemId(flatIndex) {
    return `palette-option-${flatIndex}`;
  }

  function isDisabled(item) {
    return item?.type === "action" && Boolean(item.disabled);
  }

  function updateActiveDom() {
    const options = results.querySelectorAll(".palette__item");
    options.forEach((element) => {
      const flatIndex = Number(element.dataset.index);
      const active = flatIndex === activeIndex;
      element.classList.toggle("is-active", active);
      element.setAttribute("aria-selected", String(active));
    });
    if (activeIndex >= 0 && flatItems[activeIndex]) {
      input.setAttribute("aria-activedescendant", itemId(activeIndex));
      const activeElement = results.querySelector(
        `[data-index="${activeIndex}"]`,
      );
      activeElement?.scrollIntoView?.({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function firstEnabledIndex() {
    return flatItems.findIndex((item) => !isDisabled(item));
  }

  function setActive(flatIndex) {
    if (flatIndex < 0 || flatIndex >= flatItems.length) return false;
    if (isDisabled(flatItems[flatIndex])) return false;
    activeIndex = flatIndex;
    updateActiveDom();
    return true;
  }

  function moveActive(delta) {
    if (flatItems.length === 0) return;
    let cursor = activeIndex;
    if (cursor < 0 || cursor >= flatItems.length) {
      cursor = delta > 0 ? -1 : 0;
    }
    for (let step = 0; step < flatItems.length; step += 1) {
      cursor = (cursor + delta + flatItems.length) % flatItems.length;
      if (!isDisabled(flatItems[cursor])) {
        activeIndex = cursor;
        updateActiveDom();
        return;
      }
    }
  }

  function createOptionElement(item, flatIndex) {
    const disabled = isDisabled(item);
    const element = document.createElement("div");
    element.className = "palette__item";
    element.id = itemId(flatIndex);
    element.dataset.index = String(flatIndex);
    element.dataset.type = item.type ?? "";
    if (item.id) element.dataset.actionId = item.id;
    if (item.path) element.dataset.path = item.path;
    element.setAttribute("role", "option");
    element.setAttribute("aria-selected", "false");
    if (disabled) {
      element.setAttribute("aria-disabled", "true");
      element.classList.add("is-disabled");
      if (item.reason) element.title = item.reason;
    }

    const icon = document.createElement("span");
    icon.className = "palette__icon";
    icon.innerHTML = iconForItem(item);

    const text = document.createElement("span");
    text.className = "palette__text";
    const name = document.createElement("span");
    name.className = "palette__name";
    name.textContent = item.type === "action" ? item.label : item.name ?? item.path;
    text.append(name);
    const metaText =
      item.type === "action"
        ? disabled
          ? item.reason ?? ""
          : item.subtitle ?? ""
        : item.pathLabel ?? item.path ?? "";
    if (metaText) {
      const meta = document.createElement("span");
      meta.className = "palette__meta";
      meta.textContent = metaText;
      text.append(meta);
    }

    element.append(icon, text);

    if (item.type === "action" && item.shortcut) {
      const shortcut = document.createElement("kbd");
      shortcut.className = "palette__shortcut";
      shortcut.textContent = item.shortcut;
      element.append(shortcut);
    }

    element.addEventListener("pointermove", () => {
      if (disabled) return;
      if (activeIndex !== flatIndex) {
        activeIndex = flatIndex;
        updateActiveDom();
      }
    });
    element.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    element.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (disabled) return;
      activate(flatIndex);
    });
    return element;
  }

  function render(query) {
    result = filterPalette(query, index);
    flatItems = flattenPaletteResults(result);
    activeIndex = -1;
    results.replaceChildren();

    if (result.groups.length === 0) {
      const empty = document.createElement("div");
      empty.className = "palette__empty";
      empty.textContent = "No matching places, actions, or recents.";
      results.append(empty);
      input.removeAttribute("aria-activedescendant");
      return;
    }

    let flatIndex = 0;
    for (const group of result.groups) {
      const section = document.createElement("div");
      section.className = "palette__group";
      section.dataset.group = group.id;
      section.setAttribute("role", "group");
      const headingId = `palette-group-${group.id}`;
      section.setAttribute("aria-labelledby", headingId);

      const heading = document.createElement("div");
      heading.className = "palette__group-title";
      heading.id = headingId;
      heading.textContent = group.title;
      section.append(heading);

      for (const item of group.items) {
        section.append(createOptionElement(item, flatIndex));
        flatIndex += 1;
      }
      results.append(section);
    }

    activeIndex = firstEnabledIndex();
    updateActiveDom();
  }

  function activate(flatIndex) {
    const item = flatItems[flatIndex];
    if (!item || isDisabled(item)) return false;
    close({ restoreFocus: true });
    onRun?.(item);
    return true;
  }

  function onKeyDown(event) {
    if (!isOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close({ restoreFocus: true });
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      moveActive(-1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      const first = firstEnabledIndex();
      if (first >= 0) setActive(first);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      for (let cursor = flatItems.length - 1; cursor >= 0; cursor -= 1) {
        if (setActive(cursor)) break;
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (activeIndex >= 0) activate(activeIndex);
      return;
    }
    if (event.key === "Tab") {
      // The palette is a single focus scope; keep focus on the input.
      event.preventDefault();
      event.stopPropagation();
      input.focus({ preventScroll: true });
    }
  }

  function onInput() {
    render(input.value);
  }

  function onBackdropPointerDown(event) {
    if (event.target === layer) {
      event.preventDefault();
      close({ restoreFocus: true });
    }
  }

  input.addEventListener("input", onInput);
  input.addEventListener("keydown", onKeyDown);
  layer.addEventListener("pointerdown", onBackdropPointerDown);

  function open(nextIndex, { initialQuery = "" } = {}) {
    previousFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    index = {
      places: nextIndex?.places ?? [],
      actions: nextIndex?.actions ?? [],
      recents: nextIndex?.recents ?? [],
    };
    isOpen = true;
    layer.hidden = false;
    layer.classList.add("is-open");
    input.value = initialQuery;
    render(initialQuery);
    input.setAttribute("aria-expanded", "true");
    input.focus({ preventScroll: true });
    input.select?.();
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen) return;
    isOpen = false;
    layer.hidden = true;
    layer.classList.remove("is-open");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    results.replaceChildren();
    flatItems = [];
    activeIndex = -1;
    const target = previousFocus;
    previousFocus = null;
    if (restoreFocus && target?.isConnected) {
      target.focus({ preventScroll: true });
    }
    onClose?.();
  }

  return {
    open,
    close,
    isOpen: () => isOpen,
    getResult: () => result,
    getActiveItem: () =>
      activeIndex >= 0 ? flatItems[activeIndex] ?? null : null,
    setQuery(query) {
      input.value = query;
      render(query);
    },
    destroy() {
      input.removeEventListener("input", onInput);
      input.removeEventListener("keydown", onKeyDown);
      layer.removeEventListener("pointerdown", onBackdropPointerDown);
    },
  };
}
