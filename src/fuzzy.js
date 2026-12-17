/**
 * Fuzzy text matching and ranking for the command palette.
 *
 * Pure functions, no DOM: normalize case and diacritics by NFD-stripping
 * combining marks, then rank exact > prefix > word-boundary substring >
 * substring > subsequence. Ties keep the caller's original order (stable).
 */

/** Strip diacritics and lower-case text for matching. */
export function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** @param {string} text @param {string} query @param {number} from */
function isWordBoundary(text, index) {
  if (index <= 0) return true;
  const previous = text[index - 1];
  return /[\s/\\._\-:]/.test(previous);
}

/**
 * Score one query against one candidate.
 *
 * Returns null when the query is not a subsequence of the candidate. Scores
 * are tiered so any prefix beats any substring and any substring beats any
 * subsequence; within a tier shorter/earlier matches score higher.
 *
 * @param {string} query
 * @param {string} candidate
 * @returns {{ score: number, tier: "exact" | "prefix" | "word" | "substring" | "subsequence" } | null}
 */
export function fuzzyMatch(query, candidate) {
  const rawQuery = String(query ?? "");
  if (!rawQuery) return { score: 0, tier: "exact" };
  const needle = normalizeText(rawQuery);
  const haystack = normalizeText(candidate);
  if (!needle) return { score: 0, tier: "exact" };
  if (!haystack) return null;

  if (haystack === needle) {
    return { score: 10_000, tier: "exact" };
  }
  if (haystack.startsWith(needle)) {
    return {
      score: 9_000 - Math.min(999, haystack.length),
      tier: "prefix",
    };
  }

  let firstIndex = -1;
  let searchFrom = 0;
  let wordIndex = -1;
  while (true) {
    const index = haystack.indexOf(needle, searchFrom);
    if (index === -1) break;
    if (firstIndex === -1) firstIndex = index;
    if (isWordBoundary(haystack, index)) {
      wordIndex = index;
      break;
    }
    searchFrom = index + 1;
  }
  if (wordIndex !== -1) {
    return {
      score: 8_000 - wordIndex * 8 - Math.min(500, haystack.length),
      tier: "word",
    };
  }
  if (firstIndex !== -1) {
    return {
      score: 7_000 - firstIndex * 8 - Math.min(500, haystack.length),
      tier: "substring",
    };
  }

  // Subsequence: every query character appears in order.
  let cursor = 0;
  let gapPenalty = 0;
  let firstMatch = -1;
  let lastMatch = -1;
  for (let index = 0; index < haystack.length && cursor < needle.length; index += 1) {
    if (haystack[index] !== needle[cursor]) continue;
    if (firstMatch === -1) firstMatch = index;
    if (lastMatch !== -1) gapPenalty += index - lastMatch - 1;
    lastMatch = index;
    cursor += 1;
  }
  if (cursor !== needle.length) return null;
  const span = lastMatch - firstMatch + 1;
  return {
    score:
      5_000 -
      gapPenalty * 6 -
      span * 2 -
      Math.min(400, haystack.length) -
      firstMatch * 2,
    tier: "subsequence",
  };
}

/**
 * Rank candidate strings against a query, preserving input order on ties.
 * @template T
 * @param {string} query
 * @param {T[]} items
 * @param {(item: T) => string | string[]} textOf
 * @returns {{ item: T, score: number, tier: string, index: number }[]}
 */
export function rankFuzzy(query, items, textOf) {
  const scored = [];
  items.forEach((item, index) => {
    const texts = textOf(item);
    const candidates = Array.isArray(texts) ? texts : [texts];
    let best = null;
    for (const text of candidates) {
      const match = fuzzyMatch(query, text);
      if (match && (!best || match.score > best.score)) best = match;
    }
    if (best) scored.push({ item, score: best.score, tier: best.tier, index });
  });
  scored.sort(
    (left, right) =>
      right.score - left.score || left.index - right.index,
  );
  return scored;
}
