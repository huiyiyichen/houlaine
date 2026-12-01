const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const SENTENCE_PUNCTUATION = /[。！？!?…；;~～]/u;
const CLAUSE_PUNCTUATION = /[。！？!?…；;~～，,：:]/u;
const WHITESPACE = /\s/u;
const WORD_CHAR = /[\p{L}\p{N}]/u;
const LATIN_OR_NUMBER = /[\p{Script=Latin}\p{N}]/u;
const NEGATION = /[不没未别无非勿莫]/u;
export const QUOTE_SEPARATOR = /([-=_*·—－])\1{2,}/u;
const SKIPPED_NEGATION = /并没|并未|并不|并非|没有|没能|没打算|没想(?!到)|没考虑|不打算|不想|不是(?!一般)|从未|从没|从来没|从来不|未曾|不曾|绝不|决不|不会|无法|没法|不敢|没敢|舍不得|没舍得/u;

export function hasSkippedNegation(excerpt, start) {
  let left = start;
  while (left > 0 && !CLAUSE_PUNCTUATION.test(excerpt[left - 1])) left--;
  const prefix = excerpt.slice(left, start).replace(/\s+/gu, "")
    .replace(new RegExp(QUOTE_SEPARATOR, "gu"), "");
  return SKIPPED_NEGATION.test(prefix);
}

export function plainExcerpt(value) {
  if (typeof value !== "string") return "";
  return value.replace(/<\/?em\s*>/gi, "")
    .replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, code) => {
      code = code.toLowerCase();
      if (Object.hasOwn(entities, code)) return entities[code];
      const number = code.startsWith("#x") ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return number > 0 && number <= 0x10ffff && !(number >= 0xd800 && number <= 0xdfff)
        ? String.fromCodePoint(number)
        : whole;
    })
    .replace(/\s+/gu, " ").trim();
}

export function verifiedQuote(source, quote, minimum = 30, { alreadyPlain = false } = {}) {
  const text = alreadyPlain ? quote : plainExcerpt(quote);
  if (Array.from(text).length < minimum || /<[^>]*>/.test(text) || QUOTE_SEPARATOR.test(text)) return null;
  const excerpt = alreadyPlain ? source : plainExcerpt(source);
  for (let start = excerpt.indexOf(text); start !== -1; start = excerpt.indexOf(text, start + 1)) {
    if (!text || quoteEdgesAvoidSeparators(excerpt, start, start + text.length)) return text;
  }
  return null;
}

function separatorEndsAt(excerpt, index) {
  return index >= 2 && QUOTE_SEPARATOR.test(excerpt.slice(index - 2, index + 1));
}

function insideSeparator(excerpt, index) {
  return separatorEndsAt(excerpt, index) || separatorEndsAt(excerpt, index + 1) || separatorEndsAt(excerpt, index + 2);
}

function separatorStartAt(excerpt, index) {
  if (!insideSeparator(excerpt, index)) return -1;
  while (index > 0 && excerpt[index - 1] === excerpt[index]) index--;
  return index;
}

function skipWhitespaceLeft(excerpt, index) {
  while (index > 0 && WHITESPACE.test(excerpt[index - 1])) index--;
  return index;
}

function skipWhitespaceRight(excerpt, index) {
  while (index < excerpt.length && WHITESPACE.test(excerpt[index])) index++;
  return index;
}

function charBefore(excerpt, end) {
  return [...excerpt.slice(Math.max(0, end - 2), end)].at(-1) ?? "";
}

function hasNegationBefore(excerpt, end) {
  let words = 0;
  let inClause = true;
  while (end > 0 && (inClause || words < 3)) {
    const char = charBefore(excerpt, end);
    end -= char.length;
    if (CLAUSE_PUNCTUATION.test(char)) inClause = false;
    if (!WORD_CHAR.test(char)) continue;
    if (NEGATION.test(char)) return true;
    words++;
  }
  return false;
}

function separatorIsBoundary(excerpt, start) {
  const left = skipWhitespaceLeft(excerpt, start);
  return left === 0 || SENTENCE_PUNCTUATION.test(excerpt[left - 1]) || !hasNegationBefore(excerpt, left);
}

export function cutsNegationAtWhitespace(excerpt, index) {
  const left = skipWhitespaceLeft(excerpt, index);
  if (left === skipWhitespaceRight(excerpt, index) || SENTENCE_PUNCTUATION.test(charBefore(excerpt, left))) return false;
  const separator = separatorStartAt(excerpt, left - 1);
  return (separator === -1 || !separatorIsBoundary(excerpt, separator)) && hasNegationBefore(excerpt, left);
}

function quoteEdgesAvoidSeparators(excerpt, start, end) {
  if (insideSeparator(excerpt, start) || insideSeparator(excerpt, end - 1)) return false;
  const before = separatorStartAt(excerpt, skipWhitespaceLeft(excerpt, start) - 1);
  const after = separatorStartAt(excerpt, skipWhitespaceRight(excerpt, end));
  return (before === -1 || separatorIsBoundary(excerpt, before)) &&
    (after === -1 || separatorIsBoundary(excerpt, after));
}

function boundaryAt(excerpt, index) {
  const char = excerpt[index] ?? "";
  if (SENTENCE_PUNCTUATION.test(char)) return true;
  const separator = separatorStartAt(excerpt, index);
  if (separator !== -1) return separatorIsBoundary(excerpt, separator);
  if (!WHITESPACE.test(char)) return false;

  const left = skipWhitespaceLeft(excerpt, index);
  const right = skipWhitespaceRight(excerpt, index);
  const previous = charBefore(excerpt, left);
  if (SENTENCE_PUNCTUATION.test(previous)) return true;
  const before = separatorStartAt(excerpt, left - 1);
  const after = separatorStartAt(excerpt, right);
  if (before !== -1 || after !== -1) {
    return (before !== -1 && separatorIsBoundary(excerpt, before)) ||
      (after !== -1 && separatorIsBoundary(excerpt, after));
  }
  const leftOk = /[\p{Script=Han}”’」』）)】》]/u.test(previous);
  const next = String.fromCodePoint(excerpt.codePointAt(right) ?? 0);
  return leftOk && !hasNegationBefore(excerpt, left) && !LATIN_OR_NUMBER.test(next);
}

function startsSentence(excerpt, start) {
  return !insideSeparator(excerpt, start) && (start === 0 || boundaryAt(excerpt, start - 1));
}

function endsSentence(excerpt, end) {
  return !insideSeparator(excerpt, end - 1) &&
    (end === excerpt.length || boundaryAt(excerpt, end - 1) || boundaryAt(excerpt, end));
}

export function sentenceAligned(excerpt, quote) {
  if (!quote || QUOTE_SEPARATOR.test(quote)) return false;
  for (let start = excerpt.indexOf(quote); start !== -1; start = excerpt.indexOf(quote, start + 1)) {
    if (startsSentence(excerpt, start) && endsSentence(excerpt, start + quote.length)) return true;
  }
  return false;
}

export function expandToSentence(excerpt, quote, start = excerpt.indexOf(quote), { includeTerminalPunctuation = false } = {}) {
  if (!quote || start < 0 || !excerpt.startsWith(quote, start) || QUOTE_SEPARATOR.test(quote)) return null;
  let end = start + quote.length;
  if (insideSeparator(excerpt, start) || insideSeparator(excerpt, end - 1)) return null;
  const expand = !startsSentence(excerpt, start) || !endsSentence(excerpt, end);
  while (!startsSentence(excerpt, start)) start--;
  if ((expand || includeTerminalPunctuation) && !boundaryAt(excerpt, end - 1)) {
    while (end < excerpt.length && !boundaryAt(excerpt, end)) end++;
    if (SENTENCE_PUNCTUATION.test(excerpt[end] ?? "")) end++;
  }
  const expanded = excerpt.slice(start, end);
  return endsSentence(excerpt, end) && !QUOTE_SEPARATOR.test(expanded)
    ? { quote: expanded, start, end } : null;
}

export function sentenceCount(quote) {
  let count = 0;
  let start = 0;
  for (let end = 0; end <= quote.length; end++) {
    if (end !== quote.length && !boundaryAt(quote, end)) continue;
    if (WORD_CHAR.test(quote.slice(start, end))) count++;
    start = end + 1;
  }
  return count;
}

export function endsAtSentenceSeparator(excerpt, end) {
  const next = skipWhitespaceRight(excerpt, end);
  return separatorStartAt(excerpt, next) === next && separatorIsBoundary(excerpt, next);
}

export function quoteContextRange(excerpt, span) {
  const range = { start: 0, end: excerpt.length, before: true, after: true };
  for (const match of excerpt.matchAll(new RegExp(QUOTE_SEPARATOR, "gu"))) {
    const start = match.index;
    if (start >= span.end) {
      range.end = start;
      range.after = separatorIsBoundary(excerpt, start);
      break;
    }
    range.start = start + match[0].length;
    range.before = separatorIsBoundary(excerpt, start);
  }
  return range;
}

export function zhihuUrl(value, kind = "content") {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (url.hostname === "www.zhihu.com" || url.hostname === "zhihu.com") {
      const pattern = kind === "question" ? /^\/question\/\d+\/?$/ : /^\/(?:question\/\d+\/)?answer\/\d+\/?$/;
      if (pattern.test(url.pathname)) return url.href;
    }
    if (kind === "content" && url.hostname === "zhuanlan.zhihu.com" && /^\/p\/\d+\/?$/.test(url.pathname)) return url.href;
  } catch {
    return null;
  }
  return null;
}

export function contentKey(url) {
  const path = new URL(url).pathname.replace(/\/$/, "");
  return path.includes("/answer/") ? "answer:" + path.split("/").at(-1) : "article:" + path.split("/").at(-1);
}
