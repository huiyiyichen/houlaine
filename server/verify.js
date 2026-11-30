const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };
const SENTENCE_BOUNDARY = /[。！？!?…；;~～\s]/u;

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
  if (Array.from(text).length < minimum || /<[^>]*>/.test(text)) return null;
  return plainExcerpt(source).includes(text) ? text : null;
}

function startsSentence(excerpt, start) {
  return start === 0 || SENTENCE_BOUNDARY.test(excerpt[start - 1]);
}

function endsSentence(excerpt, end) {
  return end === excerpt.length || SENTENCE_BOUNDARY.test(excerpt[end - 1]) || SENTENCE_BOUNDARY.test(excerpt[end]);
}

export function sentenceAligned(excerpt, quote) {
  if (!quote) return false;
  for (let start = excerpt.indexOf(quote); start !== -1; start = excerpt.indexOf(quote, start + 1)) {
    if (startsSentence(excerpt, start) && endsSentence(excerpt, start + quote.length)) return true;
  }
  return false;
}

export function expandToSentence(excerpt, quote, start = excerpt.indexOf(quote)) {
  if (!quote || start < 0 || !excerpt.startsWith(quote, start)) return null;
  let end = start + quote.length;
  const expand = !startsSentence(excerpt, start) || !endsSentence(excerpt, end);
  while (!startsSentence(excerpt, start)) start--;
  if (expand && !SENTENCE_BOUNDARY.test(excerpt[end - 1])) {
    while (end < excerpt.length && !SENTENCE_BOUNDARY.test(excerpt[end])) end++;
    if (end < excerpt.length && !/\s/u.test(excerpt[end])) end++;
  }
  return { quote: excerpt.slice(start, end), start, end };
}

export function sentenceCount(quote) {
  return quote.split(SENTENCE_BOUNDARY).filter((part) => /[\p{L}\p{N}]/u.test(part)).length;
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
