import { cleanModelQuote } from "./journey.js";
import { plainExcerpt, verifiedQuote } from "./verify.js";

const ANCHOR_SIZE = 4;
const MIN_SIMILARITY_PERCENT = 78;
const IGNORED_CHAR = /[\p{P}\s]/u;
const SENTENCE_END = /[。！？!?]+[”’」』）】》"']*/gu;
const CONTEXT_LIMIT = 120;

function indexedCharacters(text) {
  const chars = [];
  const offsets = [];
  let offset = 0;
  for (const char of text) {
    if (!IGNORED_CHAR.test(char)) {
      chars.push(char);
      offsets.push(offset);
    }
    offset += char.length;
  }
  return { chars, offsets };
}

function anchoredStarts(source, candidate, radius, minLength) {
  const anchors = new Map();
  // Overlapping grams cover the head, middle and tail, even if one area has edits.
  for (let i = 0; i <= candidate.length - ANCHOR_SIZE; i++) {
    const gram = candidate.slice(i, i + ANCHOR_SIZE).join("");
    const range = anchors.get(gram);
    if (range) range.last = i;
    else anchors.set(gram, { first: i, last: i });
  }

  const ranges = [];
  for (let i = 0; i <= source.length - ANCHOR_SIZE; i++) {
    const gram = source.slice(i, i + ANCHOR_SIZE).join("");
    const anchor = anchors.get(gram);
    if (!anchor) continue;
    const start = Math.max(0, i - anchor.last - radius);
    const end = Math.min(source.length - minLength, i - anchor.first + radius) + 1;
    if (start < end) ranges.push({ start, end });
  }

  ranges.sort((left, right) => left.start - right.start);
  const merged = [];
  for (const range of ranges) {
    const previous = merged.at(-1);
    if (previous && range.start <= previous.end) previous.end = Math.max(previous.end, range.end);
    else merged.push(range);
  }
  return merged;
}

function boundedDistances(candidate, source, start, width, limit, rows) {
  let [previous, current] = rows;
  const tooFar = limit + 1;
  const initialEnd = Math.min(width, limit);
  for (let column = 0; column <= initialEnd; column++) previous[column] = column;
  previous[initialEnd + 1] = tooFar;

  for (let row = 1; row <= candidate.length; row++) {
    const low = Math.max(1, row - limit);
    const high = Math.min(width, row + limit);
    current[low - 1] = low === 1 ? row : tooFar;
    current[high + 1] = tooFar;
    let rowBest = current[low - 1];
    for (let column = low; column <= high; column++) {
      const substitution = candidate[row - 1] === source[start + column - 1] ? 0 : 1;
      const distance = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + substitution
      );
      current[column] = distance;
      rowBest = Math.min(rowBest, distance);
    }
    if (rowBest > limit) return null;
    [previous, current] = [current, previous];
  }
  return previous;
}

function fuzzySpan(norm, candidate, maxLength, selectSpan) {
  const { chars: pattern } = indexedCharacters(candidate);
  const minWidth = Math.ceil(pattern.length * MIN_SIMILARITY_PERCENT / 100);
  const maxWidth = Math.min(maxLength, Math.floor(pattern.length * 100 / MIN_SIMILARITY_PERCENT));
  if (pattern.length < ANCHOR_SIZE || maxWidth < minWidth) return null;
  const maxEdits = Math.floor(Math.max(pattern.length, maxWidth) * (100 - MIN_SIMILARITY_PERCENT) / 100);
  const { chars, offsets } = indexedCharacters(norm);
  const windows = anchoredStarts(chars, pattern, maxEdits, minWidth);
  const rows = [new Int32Array(maxWidth + 2), new Int32Array(maxWidth + 2)];
  let best = null;

  for (const window of windows) {
    for (let start = window.start; start < window.end; start++) {
      const width = Math.min(maxWidth, chars.length - start);
      const scale = Math.max(width, pattern.length);
      const limit = best ? Math.floor(best.distance * scale / best.scale) : maxEdits;
      if (pattern.length - width > limit) continue;
      const distances = boundedDistances(pattern, chars, start, width, limit, rows);
      if (!distances) continue;

      // A fixed start lets each final-row column trace back to a concrete source span.
      const firstEnd = Math.max(minWidth, pattern.length - limit);
      const lastEnd = Math.min(width, pattern.length + limit);
      for (let length = firstEnd; length <= lastEnd; length++) {
        const distance = distances[length];
        const scale = Math.max(length, pattern.length);
        if (distance > limit || distance * 100 > scale * (100 - MIN_SIMILARITY_PERCENT)) continue;
        if (best && distance * best.scale >= best.distance * scale) continue;

        const last = start + length - 1;
        const span = selectSpan(offsets[start], offsets[last] + chars[last].length);
        if (!span) continue;
        best = { span, distance, scale };
        if (distance === 0) return { ...span, method: "fuzzy", score: 1 };
      }
    }
  }
  return best && { ...best.span, method: "fuzzy", score: 1 - best.distance / best.scale };
}

function sentenceBoundaries(text) {
  const boundaries = [0];
  for (const match of text.matchAll(SENTENCE_END)) boundaries.push(match.index + match[0].length);
  if (boundaries.at(-1) !== text.length) boundaries.push(text.length);
  return boundaries;
}

function lowerBound(sorted, value) {
  let left = 0;
  let right = sorted.length;
  while (left < right) {
    const middle = Math.floor((left + right) / 2);
    if (sorted[middle] < value) left = middle + 1;
    else right = middle;
  }
  return left;
}

function trimmedSpan(norm, start, end) {
  while (start < end && norm[start] === " ") start++;
  while (start < end && norm[end - 1] === " ") end--;
  return { start, end };
}

function verifiedSpan(source, norm, span, minimum, maxLength, alreadyPlain) {
  const text = norm.slice(span.start, span.end);
  const length = Array.from(text).length;
  return length >= minimum && length <= maxLength && verifiedQuote(source, text, minimum, { alreadyPlain }) === text
    ? { text, span }
    : null;
}

function adjacentContext(norm, boundaries, { start, end }) {
  const beforeEnd = norm[start - 1] === " " ? start - 1 : start;
  const beforeStart = boundaries[lowerBound(boundaries, beforeEnd) - 1] ?? 0;
  const afterEnd = boundaries[lowerBound(boundaries, end + 1)] ?? norm.length;
  return {
    contextBefore: Array.from(norm.slice(beforeStart, beforeEnd).trim()).slice(-CONTEXT_LIMIT).join(""),
    contextAfter: Array.from(norm.slice(end, afterEnd).trim()).slice(0, CONTEXT_LIMIT).join("")
  };
}

function align(rawExcerpt, candidateQuote, { minimum, maxLength, expandSentence, alreadyPlain = false }, includeContext) {
  const norm = alreadyPlain ? rawExcerpt : plainExcerpt(rawExcerpt);
  const candidate = alreadyPlain ? candidateQuote : plainExcerpt(candidateQuote);
  if (!norm || !candidate || maxLength < minimum) return null;

  const cleaned = cleanModelQuote(candidate);
  const boundaries = expandSentence || includeContext ? sentenceBoundaries(norm) : null;
  const selectSpan = (start, end) => {
    const span = trimmedSpan(norm, start, end);
    if (expandSentence) {
      const left = boundaries[lowerBound(boundaries, span.start + 1) - 1];
      const right = boundaries[lowerBound(boundaries, span.end)];
      const expanded = trimmedSpan(norm, left, right);
      const added = expanded.end - expanded.start - (span.end - span.start);
      const extensionLimit = Math.min(48, Math.ceil((span.end - span.start) * 0.55));
      if (added > 0 && added <= extensionLimit) {
        const result = verifiedSpan(rawExcerpt, norm, expanded, minimum, maxLength, alreadyPlain);
        if (result) return result;
      }
    }
    return verifiedSpan(rawExcerpt, norm, span, minimum, maxLength, alreadyPlain);
  };

  let result;
  for (const quote of new Set([candidate, cleaned])) {
    if (!quote) continue;
    const start = norm.indexOf(quote);
    if (start === -1) continue;
    const exact = selectSpan(start, start + quote.length);
    if (!exact) return null;
    result = { ...exact, method: "exact", score: 1 };
    break;
  }
  result ??= fuzzySpan(norm, cleaned, maxLength, selectSpan);
  if (!result) return null;
  return includeContext ? { ...result, ...adjacentContext(norm, boundaries, result.span) } : result;
}

export function alignQuote(rawExcerpt, candidateQuote, options = {}) {
  const { minimum = 22, maxLength = 280, expandSentence = true } = options;
  return align(rawExcerpt, candidateQuote, { minimum, maxLength, expandSentence }, true);
}

export function alignEvidence(rawExcerpt, candidateEvidence, options = {}) {
  const { minimum = 10, maxLength = 220, expandSentence = false, alreadyPlain = false } = options;
  return align(rawExcerpt, candidateEvidence, { minimum, maxLength, expandSentence, alreadyPlain }, false);
}
