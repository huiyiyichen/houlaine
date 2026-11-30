const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0" };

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
