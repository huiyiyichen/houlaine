// 经历卡和卡上要排的字。引文只来自 card.text、event、later、concerns（展开时加上下文），一个字不改。
import { endsSentence, startsSentence } from "./sentence-bounds.js";
import { concernQuote } from "./tree.js";

export function esc(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

export function safeZhihuUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return "";
    if (!["www.zhihu.com", "zhuanlan.zhihu.com", "zhihu.com"].includes(url.hostname.toLowerCase())) return "";
    return url.href;
  } catch {
    return "";
  }
}

export function isArticleUrl(url, kind) {
  return kind === "article" || (typeof url === "string" && url.includes("zhuanlan.zhihu.com"));
}

export const BUD_REASONS = {
  "no-later": "这段摘要里还没核对出后来",
  "none-found": "还没找到走到这一步的人"
};

export const authorOf = (card) => card.author || "知乎用户";
const pathName = (model, path) => model.paths[path]?.name ?? "";

/* ---------------- 一张卡里的原话：同一句话只出现一次 ---------------- */

const SENTENCE = /[^。！？!?…；;~～]*[。！？!?…；;~～]+[”’」』）)】》"]*|[^。！？!?…；;~～]+$/g;
export const sentences = (text) => (String(text ?? "").match(SENTENCE) ?? []).map((part) => part.trim()).filter(Boolean);

const STOP = /[。！？!?…；;~～]/;
const CLOSER = /[”’」』）)】》"]+$/;
const QUESTION = /[？?]/;
const NEXT_MARKS = /^[\s\p{P}~～]*/u; // 紧跟在后面的那一串标点

// “上文”超长时是从前面截掉的，开头可能是半句
function opensSentence({ text, kind }, at) {
  const before = text.slice(0, at);
  if (!before.trim()) return kind !== "before";
  // 比后端多认一种：“……。”后面紧接着的是新的一句
  const unquoted = before.replace(CLOSER, "");
  return (unquoted !== before && STOP.test(unquoted.slice(-1))) || startsSentence(text, at);
}

function closesSentence({ text, kind }, sentence, end) {
  const last = sentence.replace(CLOSER, "").slice(-1);
  // 原文这里是问句、引文却不是问句：标上去就把问句说成了陈述
  if (!QUESTION.test(last) && QUESTION.test(text.slice(end).match(NEXT_MARKS)[0])) return false;
  if (STOP.test(last)) return true;
  // “下文”超长时是从后面截掉的，段尾不一定是句尾
  if (!text.slice(end).trim()) return kind !== "after";
  return endsSentence(text, end);
}

// 一句引文在这段里“整句出现”的位置：从句首开始、到句末结束。只认这种，没有就是 -1。
// 否则“我并不觉得后悔。”里的后半截，会被当成另一处单独的“后悔。”。
function findSentence(paragraph, sentence) {
  const { text } = paragraph;
  for (let at = text.indexOf(sentence); at >= 0; at = text.indexOf(sentence, at + 1)) {
    if (opensSentence(paragraph, at) && closesSentence(paragraph, sentence, at + sentence.length)) return at;
  }
  return -1;
}

// 正文里没有的句子才单独成段。取的是引文里连续的一截，原样切下来。
function missingRuns(quote, shown) {
  const runs = [];
  let from = -1;
  let to = -1;
  let cursor = 0;
  const flush = () => {
    if (from >= 0) runs.push(quote.slice(from, to));
    from = -1;
  };
  for (const sentence of sentences(quote)) {
    const at = quote.indexOf(sentence, cursor);
    cursor = at + sentence.length;
    if (shown.some((paragraph) => findSentence(paragraph, sentence) >= 0)) flush();
    else {
      if (from < 0) from = at;
      to = cursor;
    }
  }
  flush();
  return runs;
}

// 返回这张卡要排的几段字，每段带上就地标记的位置。
// 加粗“走到这一步”只给支路里的卡；开关命中的句子划线。
export function cardParagraphs(card, { branch = false, hits = [], context = false } = {}) {
  const marks = [
    ...(branch && card.event?.quote ? [{ tag: "走到这一步", cls: "m-step", quote: card.event.quote }] : []),
    ...(card.later?.quote ? [{ tag: "后来", cls: "m-later", quote: card.later.quote }] : []),
    ...hits.map(({ label, quote }) => ({ tag: `提到「${label}」`, cls: "m-concern", quote }))
  ];
  const paragraphs = [
    ...(context && card.contextBefore ? [{ kind: "before", label: "上文", text: card.contextBefore }] : []),
    { kind: "text", label: "", text: String(card.text ?? "") },
    ...(context && card.contextAfter ? [{ kind: "after", label: "下文", text: card.contextAfter }] : [])
  ];
  for (const mark of marks) {
    for (const run of missingRuns(mark.quote, paragraphs)) {
      paragraphs.push({ kind: "extra", label: mark.tag, text: run });
    }
  }
  for (const paragraph of paragraphs) {
    paragraph.ranges = [];
    paragraph.tags = [];
  }
  for (const mark of marks) {
    let tagged = false;
    let last = null;
    for (const sentence of sentences(mark.quote)) {
      const found = paragraphs.map((home) => ({ home, start: findSentence(home, sentence) })).find((item) => item.start >= 0);
      if (!found) continue;
      const { home, start } = found;
      const end = start + sentence.length;
      if (last && last.home === home && start >= last.range.end && !home.text.slice(last.range.end, start).trim()) {
        last.range.end = end;
        continue;
      }
      const range = { start, end, cls: mark.cls };
      home.ranges.push(range);
      if (!tagged && home.label !== mark.tag) home.tags.push({ at: start, text: mark.tag, cls: mark.cls });
      tagged = true;
      last = { home, range };
    }
  }
  return paragraphs;
}

// 只加标记标签，原文的字一个不动
function markedHtml({ text, ranges, tags }) {
  const cuts = [...new Set([0, text.length, ...ranges.flatMap((range) => [range.start, range.end])])].sort((l, r) => l - r);
  return cuts.slice(1).map((end, index) => {
    const start = cuts[index];
    const label = tags.filter((tag) => tag.at === start).map((tag) => `<i class="q-tag ${tag.cls}">${esc(tag.text)}</i>`).join("");
    const classes = [...new Set(ranges.filter((range) => range.start <= start && range.end >= end).map((range) => range.cls))];
    const piece = esc(text.slice(start, end));
    return label + (classes.length ? `<mark class="${classes.join(" ")}">${piece}</mark>` : piece);
  }).join("");
}

export function quoteHtml(card, options = {}) {
  return cardParagraphs(card, options).map((paragraph) =>
    `<span class="q-para q-${paragraph.kind}">${paragraph.label ? `<small class="q-label">${esc(paragraph.label)}</small>` : ""}` +
    `<span class="q-words">${markedHtml(paragraph)}</span></span>`).join("");
}

// 这张卡上开着的开关命中了哪几句
export function hitsOf(model, card, concernsOn) {
  return model.concerns.filter(({ key }) => concernsOn.has(key) && concernQuote(card, key))
    .map(({ key, label }) => ({ key, label, quote: concernQuote(card, key) }));
}

// 经历卡底部只有三样：年份、原话已核对、看原回答。
export function footHtml(card, now) {
  const url = safeZhihuUrl(card.url);
  const old = card.year && now - card.year >= 5;
  return '<footer class="voice-foot">' +
    (card.year ? `<span class="voice-year${old ? " old" : ""}">更新于 ${esc(card.year)} 年${old ? "，情况可能变了" : ""}</span>` : "") +
    '<span class="checked" title="与知乎开放平台返回的文本逐字核对">原话已核对</span>' +
    (url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${isArticleUrl(url) ? "看原文章" : "看原回答"}</a>` : "") +
    "</footer>";
}

export function voiceHtml(model, card, { now, branch = false, concernsOn = new Set(), context = false }) {
  const hits = hitsOf(model, card, concernsOn);
  const turn = model.switches.find((item) => item.cardId === card.id);
  const state = concernsOn.size ? (hits.length ? " lit" : " dim") : "";
  return `<article class="voice path-${card.path}${state}" id="card-${esc(card.id)}" data-card="${esc(card.id)}" tabindex="-1">` +
    `<div class="who"><span class="avatar" aria-hidden="true">${esc(Array.from(authorOf(card))[0])}</span>` +
    `<div class="who-name"><b>${esc(authorOf(card))}</b>${card.role ? `<span>${esc(card.role)}</span>` : ""}</div>` +
    (turn ? `<p class="voice-trans">中途换了路：${esc(pathName(model, turn.from))} → ${esc(pathName(model, turn.to))}</p>` : "") +
    "</div>" +
    `<div class="voice-words" role="button" tabindex="0" data-context="${esc(card.id)}" aria-expanded="${context}" ` +
    `title="${context ? "收起前后文" : "点原话看前后文"}">` +
    quoteHtml(card, { branch, hits, context }) + "</div>" +
    footHtml(card, now) + "</article>";
}

// 你自己长上去的那张卡
export function mineHtml(node) {
  return `<article class="voice mine path-${node.path}" id="mine-${esc(node.id)}" tabindex="-1">` +
    '<span class="mine-stamp" aria-hidden="true">你</span>' +
    '<div class="who"><span class="avatar" aria-hidden="true">你</span>' +
    '<div class="who-name"><b>你写的这一段</b><span>只在这次浏览里看得到</span></div></div>' +
    node.paragraphs.map((text) => `<p class="mine-words">${esc(text)}</p>`).join("") +
    (node.publishHref ? `<p class="mine-publish"><a class="link" href="${esc(node.publishHref)}" target="_blank" rel="noopener noreferrer" data-copy-mine="${esc(node.id)}">复制草稿，去知乎发布</a></p>` : "") +
    "</article>";
}

// 两边原话并排，界面不评判谁好谁坏。
export function compareHtml(model, { key, left, right }, { now, canSwap }) {
  const label = model.concerns.find((item) => item.key === key)?.label ?? "";
  const side = (cardId) => {
    const card = model.cards.get(cardId);
    return `<article class="cmp-side path-${card.path}">` +
      `<p class="cmp-who"><i class="blaze ${card.path}" aria-hidden="true"></i><b>${esc(pathName(model, card.path))}</b> ${esc(authorOf(card))}</p>` +
      `<blockquote>${esc(concernQuote(card, key))}</blockquote>` + footHtml(card, now) +
      `<button type="button" class="link cmp-go" data-goto="${esc(cardId)}">走到这张卡</button></article>`;
  };
  return '<header class="dock-head"><h2 id="dockTitle">两条路上都提到「' + esc(label) + "」</h2>" +
    '<button type="button" class="dock-close" data-dock-close aria-label="关掉对照">×</button></header>' +
    '<div class="cmp">' + side(left) + side(right) + "</div>" +
    (canSwap ? '<div class="dock-actions"><button type="button" class="btn quiet" data-dock-swap>换一个人对照</button></div>' : "");
}
