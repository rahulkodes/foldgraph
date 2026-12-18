/**
 * WCAG 2.1 AA colour-contrast audit for the FoldGraph design tokens (RKS-155).
 *
 * Parses the light (`:root`) and dark (`html[data-theme="dark"]`) token blocks
 * straight out of `src/style.css`, resolves `var()` chains and `color-mix()`
 * over their real surface, and checks the token pairs the UI actually uses.
 * Body text must reach 4.5:1, large text and UI boundaries 3:1. Exits non-zero
 * when any pair fails in either theme.
 *
 *   npm run test:contrast
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STYLE_PATH = path.resolve(HERE, "..", "src", "style.css");

function parseBlock(css, selectorRegex) {
  const match = selectorRegex.exec(css);
  if (!match) return {};
  const start = css.indexOf("{", match.index);
  let depth = 0;
  let end = start;
  for (let index = start; index < css.length; index += 1) {
    const char = css[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index;
        break;
      }
    }
  }
  const body = css.slice(start + 1, end);
  const tokens = {};
  for (const statement of body.split(";")) {
    const colon = statement.indexOf(":");
    if (colon < 0) continue;
    const name = statement.slice(0, colon).trim();
    if (!name.startsWith("--")) continue;
    tokens[name] = statement.slice(colon + 1).trim();
  }
  return tokens;
}

/**
 * Collect `opacity` declarations per selector so the audit can account for
 * translucent labels (element opacity multiplies the effective foreground).
 */
function parseOpacityRules(css) {
  const opacities = new Map();
  const ruleRegex = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = ruleRegex.exec(css))) {
    const selectorText = match[1].trim();
    if (!selectorText || selectorText.startsWith("@")) continue;
    let opacity = null;
    for (const statement of match[2].split(";")) {
      const colon = statement.indexOf(":");
      if (colon < 0) continue;
      if (statement.slice(0, colon).trim() !== "opacity") continue;
      const value = parseFloat(statement.slice(colon + 1).trim());
      if (Number.isFinite(value)) opacity = value;
    }
    if (opacity == null) continue;
    for (const selector of selectorText.split(",")) {
      opacities.set(selector.trim(), opacity);
    }
  }
  return opacities;
}

function splitTopLevel(value, delimiter = ",") {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const char of value) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === delimiter && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parseHex(hex) {
  let body = hex.slice(1);
  if (body.length === 3 || body.length === 4) {
    body = [...body].map((char) => char + char).join("");
  }
  const red = parseInt(body.slice(0, 2), 16);
  const green = parseInt(body.slice(2, 4), 16);
  const blue = parseInt(body.slice(4, 6), 16);
  const alpha = body.length >= 8 ? parseInt(body.slice(6, 8), 16) / 255 : 1;
  return { r: red, g: green, b: blue, a: alpha };
}

function parseRgb(body) {
  const parts = body.replace(/rgba?\(|\)/g, "").split(/[\s,/]+/).filter(Boolean);
  const channel = (value) =>
    value.endsWith("%")
      ? Math.round((parseFloat(value) / 100) * 255)
      : parseFloat(value);
  return {
    r: channel(parts[0] ?? "0"),
    g: channel(parts[1] ?? "0"),
    b: channel(parts[2] ?? "0"),
    a: parts[3] != null ? parseFloat(parts[3]) : 1,
  };
}

function resolveColor(value, tokens, stack = []) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error("empty colour");
  if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (text === "white") return { r: 255, g: 255, b: 255, a: 1 };
  if (text === "black") return { r: 0, g: 0, b: 0, a: 1 };
  if (text.startsWith("#")) return parseHex(text);
  if (/^rgba?\(/.test(text)) return parseRgb(text);
  if (text.startsWith("var(")) {
    const name = text.slice(4, -1).split(",")[0].trim();
    if (stack.includes(name)) throw new Error(`cyclic token ${name}`);
    if (!(name in tokens)) throw new Error(`unknown token ${name}`);
    return resolveColor(tokens[name], tokens, [...stack, name]);
  }
  if (text.startsWith("color-mix(")) {
    const inner = text.slice("color-mix(".length, -1);
    const comma = splitTopLevel(inner).slice(1);
    if (comma.length !== 2) throw new Error(`unsupported color-mix: ${text}`);
    const parseStop = (stop) => {
      const match = /^(.*?)(?:\s+([0-9.]+)%)?$/.exec(stop.trim());
      const color = resolveColor(match[1], tokens, stack);
      const pct = match[2] != null ? parseFloat(match[2]) / 100 : null;
      return { color, pct };
    };
    let first = parseStop(comma[0]);
    let second = parseStop(comma[1]);
    if (first.pct == null && second.pct == null) {
      first.pct = 0.5;
      second.pct = 0.5;
    } else if (first.pct == null) first.pct = 1 - second.pct;
    else if (second.pct == null) second.pct = 1 - first.pct;
    const a1 = first.color.a * first.pct;
    const a2 = second.color.a * second.pct;
    const alpha = a1 + a2;
    if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (first.color.r * a1 + second.color.r * a2) / alpha,
      g: (first.color.g * a1 + second.color.g * a2) / alpha,
      b: (first.color.b * a1 + second.color.b * a2) / alpha,
      a: alpha,
    };
  }
  throw new Error(`cannot parse colour: ${text}`);
}

function composite(foreground, background) {
  const alpha = foreground.a;
  return {
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
    a: 1,
  };
}

function luminance(color) {
  const channel = (value) => {
    const normalized = value / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  };
  return (
    0.2126 * channel(color.r) +
    0.7152 * channel(color.g) +
    0.0722 * channel(color.b)
  );
}

function contrastRatio(foreground, background) {
  const a = luminance(foreground);
  const b = luminance(background);
  const light = Math.max(a, b);
  const dark = Math.min(a, b);
  return (light + 0.05) / (dark + 0.05);
}

const TEXT = 4.5;
const LARGE = 3;
const UI = 3;

/** Pairs used by real components. `over` is the surface under a translucent bg. */
const TOKEN_PAIRS = [
  // Body/card text on every surface container it appears on.
  { name: "on-surface on surface-container-lowest", fg: "var(--on-surface)", bg: "var(--surface-container-lowest)", min: TEXT },
  { name: "on-surface on surface-container-low", fg: "var(--on-surface)", bg: "var(--surface-container-low)", min: TEXT },
  { name: "on-surface on surface-container", fg: "var(--on-surface)", bg: "var(--surface-container)", min: TEXT },
  { name: "on-surface on surface-container-high", fg: "var(--on-surface)", bg: "var(--surface-container-high)", min: TEXT },
  { name: "on-surface on surface-bright", fg: "var(--on-surface)", bg: "var(--surface-bright)", min: TEXT },
  { name: "on-surface on surface", fg: "var(--on-surface)", bg: "var(--surface)", min: TEXT },

  // Secondary text (labels, notes, placeholders, hot-seat highest surface).
  { name: "on-surface-variant on surface-container-lowest", fg: "var(--on-surface-variant)", bg: "var(--surface-container-lowest)", min: TEXT },
  { name: "on-surface-variant on surface-container-low", fg: "var(--on-surface-variant)", bg: "var(--surface-container-low)", min: TEXT },
  { name: "on-surface-variant on surface-container", fg: "var(--on-surface-variant)", bg: "var(--surface-container)", min: TEXT },
  { name: "on-surface-variant on surface-container-high", fg: "var(--on-surface-variant)", bg: "var(--surface-container-high)", min: TEXT },
  { name: "on-surface-variant on surface-container-highest", fg: "var(--on-surface-variant)", bg: "var(--surface-container-highest)", min: TEXT },
  { name: "on-surface-variant on surface", fg: "var(--on-surface-variant)", bg: "var(--surface)", min: TEXT },
  { name: "on-surface-variant on surface-bright", fg: "var(--on-surface-variant)", bg: "var(--surface-bright)", min: TEXT },

  // Accent text and selection fill.
  { name: "primary on surface-container-lowest", fg: "var(--primary)", bg: "var(--surface-container-lowest)", min: TEXT },
  { name: "primary on surface", fg: "var(--primary)", bg: "var(--surface)", min: TEXT },
  { name: "primary on selection-fill over card", fg: "var(--primary)", bg: "color-mix(in srgb, var(--macos-blue) 15%, transparent)", over: "var(--surface-container-lowest)", min: TEXT },
  { name: "on-primary on primary", fg: "var(--on-primary)", bg: "var(--primary)", min: TEXT },
  { name: "on-primary on primary hover mix", fg: "var(--on-primary)", bg: "color-mix(in srgb, var(--primary) 85%, var(--primary-container))", min: TEXT },
  { name: "on-secondary on secondary", fg: "var(--on-secondary)", bg: "var(--secondary)", min: TEXT },
  { name: "on-secondary-container on secondary-container", fg: "var(--on-secondary-container)", bg: "var(--secondary-container)", min: TEXT },
  { name: "on-tertiary-container on tertiary-container", fg: "var(--on-tertiary-container)", bg: "var(--tertiary-container)", min: TEXT },
  { name: "tertiary on surface-container-lowest", fg: "var(--tertiary)", bg: "var(--surface-container-lowest)", min: TEXT },
  { name: "tertiary on surface-container-low", fg: "var(--tertiary)", bg: "var(--surface-container-low)", min: TEXT },

  // Errors, warnings, inverse toast.
  { name: "error on surface-container-lowest", fg: "var(--error)", bg: "var(--surface-container-lowest)", min: TEXT },
  { name: "error on surface-container-low", fg: "var(--error)", bg: "var(--surface-container-low)", min: TEXT },
  { name: "error on surface", fg: "var(--error)", bg: "var(--surface)", min: TEXT },
  { name: "on-error on error", fg: "var(--on-error)", bg: "var(--error)", min: TEXT },
  { name: "on-error-container on error-container", fg: "var(--on-error-container)", bg: "var(--error-container)", min: TEXT },
  { name: "inverse-on-surface on inverse-surface", fg: "var(--inverse-on-surface)", bg: "var(--inverse-surface)", min: TEXT },
  { name: "inverse-primary on inverse-surface", fg: "var(--inverse-primary)", bg: "var(--inverse-surface)", min: TEXT },

  // Rendered secondary labels: effective pair including any CSS opacity on the
  // element (multiplied from opacitySelectors below) so opacity can't hide a
  // contrast miss from this audit.
  { name: "welcome note on surface", fg: "var(--on-surface-variant)", bg: "var(--surface)", min: TEXT, opacitySelectors: [".welcome__note"] },
  { name: "sidebar empty note on surface-container-low", fg: "var(--on-surface-variant)", bg: "var(--surface-container-low)", min: TEXT, opacitySelectors: [".sidebar__empty"] },
  { name: "sidebar footer version on surface-container-low", fg: "var(--on-surface-variant)", bg: "var(--surface-container-low)", min: TEXT, opacitySelectors: [".sidebar-footer__version"] },
  { name: "inspector note on surface-container-low", fg: "var(--on-surface-variant)", bg: "var(--surface-container-low)", min: TEXT, opacitySelectors: [".inspector__note"] },
  { name: "plan row meta on surface-container-lowest", fg: "var(--on-surface-variant)", bg: "var(--surface-container-lowest)", min: TEXT, opacitySelectors: [".plan-row__meta"] },
  { name: "unknown-size mark on surface-container", fg: "var(--on-surface-variant)", bg: "var(--surface-container)", min: TEXT, opacitySelectors: [".dir-group__size-unknown"] },
  { name: "context-menu shortcut hover on primary", fg: "var(--on-primary)", bg: "var(--primary)", min: TEXT, opacitySelectors: [".context-menu__item:hover:not(:disabled) .context-menu__shortcut"] },
  { name: "drag-ghost Copy label on ghost surface", fg: "var(--primary)", bg: "color-mix(in srgb, var(--surface-container-lowest) 88%, transparent)", over: "var(--surface)", min: TEXT, opacitySelectors: [".drag-ghost", ".drag-ghost__mode"] },

  // UI boundaries, focus ring and active edges (non-text, 3:1).
  { name: "macos-blue focus ring on card", fg: "var(--macos-blue)", bg: "var(--surface-container-lowest)", min: UI },
  { name: "macos-blue focus ring on surface", fg: "var(--macos-blue)", bg: "var(--surface)", min: UI },
  { name: "primary active edge on surface-container-lowest", fg: "var(--primary)", bg: "var(--surface-container-lowest)", min: UI },
  { name: "outline strong border on card", fg: "var(--outline)", bg: "var(--surface-container-lowest)", min: UI },
];

const css = fs.readFileSync(STYLE_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const lightTokens = parseBlock(css, /:root\s*\{/);
const darkOverrides = parseBlock(css, /html\[data-theme="dark"\]\s*\{/);
const opacityRules = parseOpacityRules(css);
const themes = {
  light: lightTokens,
  dark: { ...lightTokens, ...darkOverrides },
};

let failures = 0;
for (const [themeName, tokens] of Object.entries(themes)) {
  console.log(`\n${themeName} theme (${TOKEN_PAIRS.length} token pairs)`);
  for (const pair of TOKEN_PAIRS) {
    try {
      const backdrop = pair.over
        ? resolveColor(pair.over, tokens)
        : { r: 255, g: 255, b: 255, a: 1 };
      const rawBackground = resolveColor(pair.bg, tokens);
      const background = composite(rawBackground, backdrop);
      const opacity = (pair.opacitySelectors ?? []).reduce(
        (product, selector) => product * (opacityRules.get(selector) ?? 1),
        1,
      );
      const foregroundColor = resolveColor(pair.fg, tokens);
      const foreground = composite(
        { ...foregroundColor, a: foregroundColor.a * opacity },
        background,
      );
      const ratio = contrastRatio(foreground, background);
      const ok = ratio + 1e-6 >= pair.min;
      if (!ok) failures += 1;
      const opacityNote = opacity < 1 ? ` [opacity ${opacity}]` : "";
      console.log(
        `${ok ? "PASS" : "FAIL"} ${pair.name}: ${ratio.toFixed(2)}:1 (min ${pair.min}:1)${opacityNote}`,
      );
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${pair.name}: ${error.message}`);
    }
  }
}

console.log(
  `\n${failures === 0 ? "All contrast pairs passed AA in light and dark." : `${failures} contrast pair(s) failed AA.`}`,
);
process.exit(failures > 0 ? 1 : 0);
