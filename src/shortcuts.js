/**
 * Shared action and shortcut registry.
 *
 * `src/shortcuts.json` is the single source of truth for action labels,
 * accelerators, palette metadata, and shortcut-sheet grouping. The renderer
 * loads it at boot; the Rust native menu reads the same file with
 * `include_str!` so menu labels and shortcuts cannot drift from the sheet or
 * palette.
 */

export const SHEET_GROUPS = [
  "Navigation",
  "Selection",
  "Edit",
  "Search",
  "View",
];

let registry = null;
let loading = null;

/** Basic structural validation; throws on a malformed registry. */
export function validateRegistry(data) {
  if (!data || typeof data !== "object") {
    throw new Error("shortcut registry must be an object");
  }
  if (!Array.isArray(data.actions)) {
    throw new Error("shortcut registry is missing actions");
  }
  const ids = new Set();
  for (const action of data.actions) {
    if (!action || typeof action.id !== "string" || !action.id) {
      throw new Error("shortcut action is missing an id");
    }
    if (ids.has(action.id)) {
      throw new Error(`duplicate shortcut action id: ${action.id}`);
    }
    ids.add(action.id);
    if (typeof action.label !== "string" || !action.label) {
      throw new Error(`shortcut action ${action.id} is missing a label`);
    }
  }
  if (!Array.isArray(data.gestures)) data.gestures = [];
  return data;
}

/**
 * Fetch and cache the canonical registry. Safe to call from boot; repeated
 * calls share one request.
 * @param {string | URL} [url]
 */
export async function loadShortcutRegistry(
  url = new URL("./shortcuts.json", import.meta.url),
) {
  if (registry) return registry;
  if (!loading) {
    loading = fetch(url)
      .then((response) => {
        if (!response.ok) {
          throw new Error(`shortcut registry HTTP ${response.status}`);
        }
        return response.json();
      })
      .then((data) => {
        registry = validateRegistry(data);
        return registry;
      })
      .finally(() => {
        loading = null;
      });
  }
  return loading;
}

/** The loaded registry, or null before boot finishes. */
export function getShortcutRegistry() {
  return registry;
}

/** Test seam: install a registry object directly. */
export function setShortcutRegistry(data) {
  registry = data ? validateRegistry(data) : null;
}

/** @param {any} data @param {string} id */
export function actionById(data, id) {
  return data?.actions?.find((action) => action.id === id) ?? null;
}

function isMac(platform) {
  if (platform) return platform === "macos" || platform === "mac";
  if (typeof navigator !== "undefined") return /Mac/i.test(navigator.userAgent);
  return process.platform === "darwin";
}

function platformValue(value, platform) {
  if (value == null) return null;
  if (typeof value === "string") return value;
  if (typeof value !== "object") return null;
  if (isMac(platform)) return value.macos ?? value.default ?? null;
  return value.default ?? value.macos ?? null;
}

/** The Tauri-style accelerator string for a platform. */
export function acceleratorString(value, platform) {
  return platformValue(value, platform);
}

function splitAccelerator(accel) {
  return String(accel)
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
}

const KEY_GLYPHS = {
  backspace: "⌫",
  delete: "⌦",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  enter: "⏎",
  return: "⏎",
  tab: "⇥",
  escape: "⎋",
  esc: "⎋",
  space: "Space",
};

const KEY_NAMES = {
  backspace: "Backspace",
  delete: "Delete",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  enter: "Enter",
  return: "Enter",
  tab: "Tab",
  escape: "Esc",
  esc: "Esc",
  space: "Space",
};

/**
 * Format a Tauri-style accelerator for display ("CmdOrCtrl+Shift+0" →
 * "⇧⌘0" on macOS, "Ctrl+Shift+0" elsewhere).
 */
export function formatAccelerator(value, platform) {
  const accel = acceleratorString(value, platform);
  if (!accel) return "";
  const tokens = splitAccelerator(accel);
  const mac = isMac(platform);
  const modifiers = { ctrl: false, alt: false, shift: false, command: false };
  let key = "";
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "cmdorctrl" || lower === "commandorcontrol") {
      modifiers.command = true;
    } else if (lower === "cmd" || lower === "command" || lower === "meta" || lower === "super") {
      modifiers.command = true;
    } else if (lower === "ctrl" || lower === "control") {
      modifiers.ctrl = true;
    } else if (lower === "shift") {
      modifiers.shift = true;
    } else if (lower === "alt" || lower === "option") {
      modifiers.alt = true;
    } else {
      key = token;
    }
  }

  if (mac) {
    let prefix = "";
    if (modifiers.ctrl) prefix += "⌃";
    if (modifiers.alt) prefix += "⌥";
    if (modifiers.shift) prefix += "⇧";
    if (modifiers.command) prefix += "⌘";
    const glyph = KEY_GLYPHS[key.toLowerCase()] ?? key.toUpperCase();
    return `${prefix}${glyph}`;
  }

  const parts = [];
  if (modifiers.ctrl || modifiers.command) parts.push("Ctrl");
  if (modifiers.alt) parts.push("Alt");
  if (modifiers.shift) parts.push("Shift");
  parts.push(KEY_NAMES[key.toLowerCase()] ?? key.toUpperCase());
  return parts.join("+");
}

function parseAccelerator(accel) {
  const tokens = splitAccelerator(accel);
  const parsed = {
    cmdOrCtrl: false,
    meta: false,
    ctrl: false,
    shift: false,
    alt: false,
    key: "",
  };
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "cmdorctrl" || lower === "commandorcontrol") {
      parsed.cmdOrCtrl = true;
    } else if (lower === "cmd" || lower === "command" || lower === "meta" || lower === "super") {
      parsed.meta = true;
    } else if (lower === "ctrl" || lower === "control") {
      parsed.ctrl = true;
    } else if (lower === "shift") {
      parsed.shift = true;
    } else if (lower === "alt" || lower === "option") {
      parsed.alt = true;
    } else {
      parsed.key = token;
    }
  }
  return parsed;
}

function keyMatches(parsedKey, event) {
  const key = String(parsedKey);
  const lowerKey = key.toLowerCase();
  const eventKey = String(event.key ?? "");
  const eventLower = eventKey.toLowerCase();
  const code = String(event.code ?? "");

  if (lowerKey === "?") {
    return eventKey === "?" || (eventKey === "/" && event.shiftKey);
  }
  if (lowerKey === "backspace") return eventKey === "Backspace";
  if (lowerKey === "delete") return eventKey === "Delete";
  if (lowerKey === "up") return eventKey === "ArrowUp";
  if (lowerKey === "down") return eventKey === "ArrowDown";
  if (lowerKey === "left") return eventKey === "ArrowLeft";
  if (lowerKey === "right") return eventKey === "ArrowRight";
  if (lowerKey === "enter" || lowerKey === "return") return eventKey === "Enter";
  if (lowerKey === "tab") return eventKey === "Tab";
  if (lowerKey === "escape" || lowerKey === "esc") return eventKey === "Escape";
  if (lowerKey === "space") return eventKey === " ";
  if (/^[a-z]$/.test(lowerKey)) {
    return eventLower === lowerKey || code === `Key${lowerKey.toUpperCase()}`;
  }
  if (/^[0-9]$/.test(lowerKey)) {
    return eventKey === lowerKey || code === `Digit${lowerKey}`;
  }
  if (lowerKey === "=") {
    return eventKey === "=" || eventKey === "+" || code === "Equal";
  }
  if (lowerKey === "-") return eventKey === "-" || code === "Minus";
  if (lowerKey === ",") return eventKey === "," || code === "Comma";
  if (lowerKey === "/") return eventKey === "/" || code === "Slash";
  if (lowerKey === ".") return eventKey === "." || code === "Period";
  return eventLower === lowerKey;
}

/** Does one accelerator string match a keyboard event? */
export function matchesAccelerator(accel, event) {
  const parsed = parseAccelerator(accel);
  const hasCommand = Boolean(event.metaKey || event.ctrlKey);
  if (parsed.key === "?") {
    if (hasCommand || event.altKey) return false;
    return keyMatches("?", event);
  }
  if (parsed.cmdOrCtrl) {
    if (!hasCommand) return false;
  } else {
    if (parsed.meta && !event.metaKey) return false;
    if (parsed.ctrl && !event.ctrlKey) return false;
    if (!parsed.meta && !parsed.ctrl && hasCommand) return false;
  }
  if (Boolean(event.shiftKey) !== parsed.shift) {
    // A shifted punctuation character such as "+" can stand in for "=".
    if (!(parsed.key === "=" && event.key === "+" && parsed.shift === false)) {
      return false;
    }
  }
  if (Boolean(event.altKey) !== parsed.alt) return false;
  return keyMatches(parsed.key, event);
}

/**
 * Resolve a keyboard event to a registry action id, checking each action's
 * primary accelerator and alternates. Returns null when nothing matches.
 */
export function resolveActionForKey(data, event, platform) {
  if (!data?.actions) return null;
  for (const action of data.actions) {
    const accelerators = [];
    const primary = acceleratorString(action.accelerator, platform);
    if (primary) accelerators.push(primary);
    for (const alternate of action.alternates ?? []) {
      const resolved = acceleratorString(alternate, platform);
      if (resolved) accelerators.push(resolved);
    }
    for (const accel of accelerators) {
      if (matchesAccelerator(accel, event)) return action.id;
    }
  }
  return null;
}

const ARIA_KEY_NAMES = {
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  enter: "Enter",
  return: "Enter",
  escape: "Escape",
  esc: "Escape",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
};

/**
 * Convert a Tauri-style accelerator into the WAI-ARIA `aria-keyshortcuts`
 * syntax (e.g. "Meta+Shift+Z" on macOS, "Control+Shift+Z" elsewhere).
 */
export function ariaKeyShortcuts(value, platform) {
  const accel = acceleratorString(value, platform);
  if (!accel) return "";
  const tokens = splitAccelerator(accel);
  const mac = isMac(platform);
  const modifiers = [];
  let key = "";
  for (const token of tokens) {
    const lower = token.toLowerCase();
    if (lower === "cmdorctrl" || lower === "commandorcontrol") {
      modifiers.push(mac ? "Meta" : "Control");
    } else if (lower === "cmd" || lower === "command" || lower === "meta" || lower === "super") {
      modifiers.push("Meta");
    } else if (lower === "ctrl" || lower === "control") {
      modifiers.push("Control");
    } else if (lower === "shift") {
      modifiers.push("Shift");
    } else if (lower === "alt" || lower === "option") {
      modifiers.push("Alt");
    } else {
      key = token;
    }
  }
  if (!key) return "";
  const lower = key.toLowerCase();
  const name = ARIA_KEY_NAMES[lower] ?? (lower.length === 1 ? lower.toUpperCase() : key);
  return [...modifiers, name].join("+");
}

/** `aria-keyshortcuts` value for a registry action id, or "" when none. */
export function ariaKeyShortcutsForAction(data, id, platform) {
  const action = actionById(data, id);
  if (!action) return "";
  return ariaKeyShortcuts(action.accelerator, platform);
}

/** Palette action entries, ordered. */
export function paletteActions(data) {
  return (data?.actions ?? [])
    .filter((action) => action.palette)
    .slice()
    .sort((left, right) => (left.paletteOrder ?? 0) - (right.paletteOrder ?? 0));
}

/** Display label for an action used in the palette. */
export function paletteLabel(action) {
  return action.paletteLabel ?? action.label;
}

/** Display shortcut for an action in the shortcut sheet, or "". */
export function actionSheetKeys(action, platform) {
  if (!action) return "";
  if (action.sheetKeys) {
    return platformValue(action.sheetKeys, platform) ?? "";
  }
  return formatAccelerator(action.accelerator, platform);
}

/**
 * Build the grouped shortcut-sheet model from one registry.
 * @returns {{ title: string, rows: { id: string, label: string, keys: string, kind: string }[] }[]}
 */
export function sheetSections(data, platform) {
  const groups = data?.sheetGroups?.length ? data.sheetGroups : SHEET_GROUPS;
  const byGroup = new Map(groups.map((title) => [title, []]));
  for (const action of data?.actions ?? []) {
    if (!action.sheetGroup || !byGroup.has(action.sheetGroup)) continue;
    const keys = actionSheetKeys(action, platform);
    if (!keys) continue;
    byGroup.get(action.sheetGroup).push({
      id: action.id,
      label: action.label,
      keys,
      kind: "action",
    });
  }
  for (const gesture of data?.gestures ?? []) {
    if (!gesture.sheetGroup || !byGroup.has(gesture.sheetGroup)) continue;
    const keys = platformValue(gesture.keys, platform) ?? "";
    if (!keys) continue;
    byGroup.get(gesture.sheetGroup).push({
      id: gesture.id,
      label: gesture.label,
      keys,
      kind: "gesture",
    });
  }
  return groups.map((title) => ({ title, rows: byGroup.get(title) }));
}
