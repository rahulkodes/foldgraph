/**
 * Pure insight helpers: child sorting, size summaries, formatting, and cache
 * invalidation path checks. No DOM and no store access, so both the renderer
 * and the node tests can use the exact same rules.
 */

import { formatBytes, kindLabel } from "./format.js";

export const SORT_FIELDS = ["name", "size", "modified", "kind"];
export const SORT_DIRECTIONS = ["asc", "desc"];
export const DEFAULT_SORT_BY = "name";
export const DEFAULT_SORT_DIR = "asc";
export const DEFAULT_SORT = Object.freeze({
  sortBy: DEFAULT_SORT_BY,
  sortDir: DEFAULT_SORT_DIR,
});

/** Limits the renderer asks the Rust walkers for. */
export const SIZE_MAX_NODES = 250_000;
export const SIZE_MAX_DEPTH = 64;
export const LARGEST_LIMIT = 100;

export function normalizeSortBy(value) {
  return SORT_FIELDS.includes(value) ? value : DEFAULT_SORT_BY;
}

export function normalizeSortDir(value) {
  return SORT_DIRECTIONS.includes(value) ? value : DEFAULT_SORT_DIR;
}

/**
 * Resolve persisted sort preferences to a valid pair.
 * @param {{ sortBy?: string, sortDir?: string } | null | undefined} settings
 */
export function normalizeSort(settings) {
  return {
    sortBy: normalizeSortBy(settings?.sortBy),
    sortDir: normalizeSortDir(settings?.sortDir),
  };
}

/** Same ordering the Rust scan uses: lowercase name, then raw name. */
export function compareNames(left, right) {
  const leftLower = String(left?.name ?? "").toLowerCase();
  const rightLower = String(right?.name ?? "").toLowerCase();
  if (leftLower < rightLower) return -1;
  if (leftLower > rightLower) return 1;
  const leftName = String(left?.name ?? "");
  const rightName = String(right?.name ?? "");
  if (leftName < rightName) return -1;
  if (leftName > rightName) return 1;
  return 0;
}

function finiteOrNull(value) {
  return Number.isFinite(value) ? value : null;
}

/**
 * Bytes used for sorting and known-size affordances. Files use their own
 * `node.size`; folders use a cached recursive result from `sizeFor(path)`
 * (a number or `{ bytes }`). Missing sizes are `null`, never zero.
 */
export function sizeOf(node, sizeFor) {
  if (!node) return null;
  if (node.kind !== "folder") {
    return Number.isFinite(node.size) && node.size >= 0 ? node.size : null;
  }
  const raw =
    typeof sizeFor === "function"
      ? sizeFor(node.path, node)
      : sizeFor?.get?.(node.path) ?? sizeFor?.[node.path];
  const bytes = typeof raw === "number" ? raw : raw?.bytes;
  return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
}

export function hasKnownSize(node, sizeFor) {
  return sizeOf(node, sizeFor) != null;
}

/**
 * Deterministic child comparator.
 *
 * Decision: folders and files are sorted together (interleaved), matching the
 * Rust name order. Every key falls back to an ascending name tiebreak. Size
 * unknown folders always sort after known items in both directions, and
 * missing modified timestamps always sort last. Folders without a calculated
 * size are never treated as zero.
 *
 * @param {any} left
 * @param {any} right
 * @param {{ sortBy?: string, sortDir?: string, sizeFor?: ((path: string, node?: any) => any) | Map<string, { bytes: number }> | Record<string, { bytes: number }> }} [options]
 */
export function compareNodes(left, right, options = {}) {
  const sortBy = normalizeSortBy(options.sortBy);
  const direction = options.sortDir === "desc" ? -1 : 1;
  const nameTie = compareNames(left, right);
  if (sortBy === "name") return direction * nameTie;

  let primary = 0;
  if (sortBy === "size") {
    const leftSize = sizeOf(left, options.sizeFor);
    const rightSize = sizeOf(right, options.sizeFor);
    if (leftSize == null && rightSize == null) return nameTie;
    if (leftSize == null) return 1;
    if (rightSize == null) return -1;
    primary = leftSize - rightSize;
  } else if (sortBy === "modified") {
    const leftTime = finiteOrNull(left?.modifiedAt);
    const rightTime = finiteOrNull(right?.modifiedAt);
    if (leftTime == null && rightTime == null) return nameTie;
    if (leftTime == null) return 1;
    if (rightTime == null) return -1;
    primary = leftTime - rightTime;
  } else if (sortBy === "kind") {
    const leftLabel = kindLabel(left).toLowerCase();
    const rightLabel = kindLabel(right).toLowerCase();
    if (leftLabel < rightLabel) primary = -1;
    else if (leftLabel > rightLabel) primary = 1;
    else {
      const leftRaw = kindLabel(left);
      const rightRaw = kindLabel(right);
      primary = leftRaw < rightRaw ? -1 : leftRaw > rightRaw ? 1 : 0;
    }
  }
  if (primary === 0) return nameTie;
  return direction * primary;
}

/* ------------------------------------------------------ cache invalidation */

function separatorFor(path) {
  return String(path ?? "").includes("\\") && !String(path ?? "").includes("/")
    ? "\\"
    : "/";
}

/** True when `path` is strictly inside `ancestor`. */
export function isPathInside(path, ancestor) {
  if (!path || !ancestor || path === ancestor) return false;
  const separator = separatorFor(ancestor);
  const prefix = ancestor.endsWith(separator)
    ? ancestor
    : `${ancestor}${separator}`;
  return String(path).startsWith(prefix);
}

/**
 * True when a cached size keyed by `cachedPath` is affected by a change at
 * `changedPath`: equal, an ancestor of it, or a descendant of it.
 */
export function pathsOverlap(cachedPath, changedPath) {
  if (!cachedPath || !changedPath) return false;
  return (
    cachedPath === changedPath ||
    isPathInside(cachedPath, changedPath) ||
    isPathInside(changedPath, cachedPath)
  );
}

/* --------------------------------------------------------------- formatting */

export function formatCount(value, locale) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "0";
  return new Intl.NumberFormat(locale).format(number);
}

/** `4.2 GB · 1,204 files` for the inspector result. */
export function formatSizeSummary(info, locale) {
  if (!info) return "—";
  const files = Number(info.files) || 0;
  return `${formatBytes(Number(info.bytes) || 0, locale)} · ${formatCount(files, locale)} ${files === 1 ? "file" : "files"}`;
}

/** Inline progress `3.1 GB · 1,204 items`. */
export function formatSizeProgress(progress, locale) {
  const done = Number(progress?.done) || 0;
  const totalBytes = Number(progress?.totalBytes) || 0;
  return `${formatBytes(totalBytes, locale)} · ${formatCount(done, locale)} ${done === 1 ? "item" : "items"}`;
}

/** Explicit notes for partial, capped, and skipped-heavy results. */
export function formatFlagNotes(info, locale) {
  if (!info) return [];
  const notes = [];
  if (info.partial) {
    const errors = Number(info.errors) || 0;
    if (errors > 0) {
      notes.push(
        `${formatCount(errors, locale)} ${errors === 1 ? "item" : "items"} unreadable`,
      );
    } else {
      notes.push("partial");
    }
  }
  if (info.capped) {
    notes.push(
      `stopped at the ${formatCount(SIZE_MAX_NODES, locale)}-item / ${SIZE_MAX_DEPTH}-level limit`,
    );
  }
  if (info.skippedHeavy) notes.push("heavy folders skipped");
  return notes;
}

/** One-line summary for the largest-items panel. */
export function formatLargestTotal(result, locale) {
  if (!result) return "";
  const items = (Number(result.files) || 0) + (Number(result.folders) || 0);
  const flags = formatFlagNotes(result, locale);
  const base = `${formatBytes(Number(result.totalBytes) || 0, locale)} · ${formatCount(items, locale)} ${items === 1 ? "item" : "items"}`;
  return { summary: base, notes: flags };
}

/** `Total: 12.4 GB · 8,310 items` plus a partial indicator when applicable. */
export function formatFooterTotal(info, locale) {
  if (!info) return "";
  const items = (Number(info.files) || 0) + (Number(info.folders) || 0);
  let text = `Total: ${formatBytes(Number(info.bytes) || 0, locale)} · ${formatCount(items, locale)} ${items === 1 ? "item" : "items"}`;
  if (info.partial) text += " · partial";
  return text;
}

/** Card header size suffix, e.g. `4.2 GB`, or empty when not calculated. */
export function formatCardSize(info, locale) {
  if (!info) return "";
  return formatBytes(Number(info.bytes) || 0, locale);
}

/** Accessible card suffix that states the total and any caveats. */
export function formatCardSizeLabel(info, locale) {
  if (!info) return "";
  const notes = formatFlagNotes(info, locale);
  const base = `${formatBytes(Number(info.bytes) || 0, locale)} total`;
  return notes.length > 0 ? `${base}, ${notes.join(", ")}` : base;
}

export function percentOf(part, total) {
  const whole = Number(total);
  const value = Number(part);
  if (!Number.isFinite(whole) || whole <= 0 || !Number.isFinite(value)) return 0;
  return (value / whole) * 100;
}

export function formatPercent(part, total, locale) {
  const value = percentOf(part, total);
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(value)}%`;
}
