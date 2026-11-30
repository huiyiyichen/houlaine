const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const SENTENCE_PUNCTUATION = /[。！？!?…；;~～]/u;
const WHITESPACE = /\s/u;
export const QUOTE_SEPARATOR = /([-=_*·—－])\1{2,}/u;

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

export function verifiedQuote(source, quote, minimum = 30) {
  const text = plainExcerpt(quote);
  if (Array.from(text).length < minimum || /<[^>]*>/.test(text) || QUOTE_SEPARATOR.test(text)) return null;
  return plainExcerpt(source).includes(text) ? text : null;
}

function separatorEndsAt(excerpt, index) {
  return index >= 2 && QUOTE_SEPARATOR.test(excerpt.slice(index - 2, index + 1));
}

function insideSeparator(excerpt, index) {
  return separatorEndsAt(excerpt, index) || separatorEndsAt(excerpt, index + 1) || separatorEndsAt(excerpt, index + 2);
}

function boundaryAt(excerpt, index) {
  const char = excerpt[index] ?? "";
  if (SENTENCE_PUNCTUATION.test(char) || separatorEndsAt(excerpt, index)) return true;
  if (!WHITESPACE.test(char)) return false;

  let left = index - 1;
  let right = index + 1;
  while (left >= 0 && WHITESPACE.test(excerpt[left])) left--;
  while (right < excerpt.length && WHITESPACE.test(excerpt[right])) right++;
  const previous = excerpt[left] ?? "";
  const next = excerpt[right] ?? "";
  if (SENTENCE_PUNCTUATION.test(previous) || separatorEndsAt(excerpt, left)) return true;
  const near = excerpt.slice(Math.max(0, left - 2), left + 1);
  const leftOk = /[\p{Script=Han}”’」』）)】》]/u.test(previous);
  return leftOk && !/[不没未别无非勿莫]/u.test(near) && !/[A-Za-z0-9]/u.test(next);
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

export function expandToSentence(excerpt, quote, start = excerpt.indexOf(quote)) {
  if (!quote || start < 0 || !excerpt.startsWith(quote, start) || QUOTE_SEPARATOR.test(quote)) return null;
  let end = start + quote.length;
  if (insideSeparator(excerpt, start) || insideSeparator(excerpt, end - 1)) return null;
  const expand = !startsSentence(excerpt, start) || !endsSentence(excerpt, end);
  while (!startsSentence(excerpt, start)) start--;
  if (expand && !boundaryAt(excerpt, end - 1)) {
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
    if (/[\p{L}\p{N}]/u.test(quote.slice(start, end))) count++;
    start = end + 1;
  }
  return count;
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
