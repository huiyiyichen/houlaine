// 地图上点开看到的内容。引文只来自 card.text、event、later、concerns（和展开时的上下文），原样上屏。
import { concernQuote, otherRoadMatches } from "./tree.js";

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

const pathName = (model, path) => model.paths[path]?.name ?? "";
const authorOf = (card) => card.author || "知乎用户";
const closeButton = '<button type="button" class="pc-close" data-pop-close aria-label="关掉">×</button>';

// 经历卡底部只有三样：年份、原话已核对、看原回答。
export function footHtml(card, now) {
  const url = safeZhihuUrl(card.url);
  const old = card.year && now - card.year >= 5;
  return '<footer class="pc-foot">' +
    (card.year ? `<span class="pc-year${old ? " old" : ""}">更新于 ${esc(card.year)} 年${old ? "，情况可能变了" : ""}</span>` : "") +
    '<span class="checked">原话已核对</span>' +
    (url ? `<a class="link" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${isArticleUrl(url) ? "看原文章" : "看原回答"}</a>` : "") +
    "</footer>";
}

// 把原文里的若干片段标出来；标记只加标签，字一个不动。
function marked(text, ranges) {
  const cuts = [...new Set([0, text.length, ...ranges.flatMap((range) => [range.start, range.end])])].sort((l, r) => l - r);
  return cuts.slice(1).map((end, index) => {
    const start = cuts[index];
    const classes = [...new Set(ranges.filter((range) => range.start <= start && range.end >= end).map((range) => range.cls))];
    const piece = esc(text.slice(start, end));
    return classes.length ? `<mark class="${classes.join(" ")}">${piece}</mark>` : piece;
  }).join("");
}

const STEP_NAMES = { event: "这一步", later: "后来", text: "原话" };
const quotedList = (labels) => labels.map((label) => `「${esc(label)}」`).join("");

// 同一句话在卡上只出现一次：几处引文互相包含时只显示最长的那一段，其余在这段原句上就地标出。
function passagesOf(model, card, concernsOn) {
  const items = [
    card.event?.quote ? { kind: "event", quote: card.event.quote } : { kind: "text", quote: card.text },
    ...(card.later?.quote ? [{ kind: "later", quote: card.later.quote }] : []),
    ...model.concerns.filter(({ key }) => concernsOn.has(key) && concernQuote(card, key))
      .map(({ key, label }) => ({ kind: "concern", quote: concernQuote(card, key), label }))
  ];
  const longer = (l, r) => r.quote.length - l.quote.length;
  const hostOf = (item) => items.filter((other) => other.quote.includes(item.quote)).sort(longer)[0];
  const passages = new Map();
  for (const item of items) {
    const quote = hostOf(item).quote;
    if (!passages.has(quote)) passages.set(quote, { quote, steps: [], concerns: [] });
    passages.get(quote)[item.kind === "concern" ? "concerns" : "steps"].push(item);
  }
  // 只因为提到某件事而单独成段的放在最前面：它就是这个人亮起来的原因
  return [...passages.values()].sort((l, r) => Number(l.steps.length > 0) - Number(r.steps.length > 0));
}

const rangeIn = (text, quote, cls) => {
  const start = text.indexOf(quote);
  return { start, end: start + quote.length, cls };
};
const concernRanges = (text, passage) => passage.concerns.map((item) => rangeIn(text, item.quote, "pc-concern"));

function passageHtml(passage, focus, contextOpen) {
  const labels = [...new Set(passage.concerns.map((item) => item.label))];
  const own = passage.steps.map((item) => STEP_NAMES[item.kind]).join(" · ");
  const heading = !own ? `提到${quotedList(labels)}的这一句`
    : own + (labels.length ? ` <span class="pc-tag">划线处提到${quotedList(labels)}</span>` : "");
  const focused = passage.steps.some((item) => item.kind === focus);
  return `<button type="button" class="pc-quote${own ? "" : " pc-hit"}${focused ? " focus" : ""}" data-pop-context aria-expanded="${contextOpen}">` +
    `<span class="pc-step">${heading}</span><span class="pc-q">${marked(passage.quote, concernRanges(passage.quote, passage))}</span></button>`;
}

// 展开前后文时，引文直接在原段落里标出来，不在上面再抄一遍。
function contextHtml(card, passages, focus) {
  const segments = [["上文", card.contextBefore, "pc-around"], ["这段原话", card.text, "pc-main"], ["下文", card.contextAfter, "pc-around"]]
    .filter(([, text]) => text);
  const placed = new Map();
  const apart = [];
  for (const passage of passages) {
    const home = segments.findIndex(([, text]) => text.includes(passage.quote));
    if (home < 0) apart.push(passage);
    else placed.set(home, [...(placed.get(home) ?? []), passage]);
  }
  const blocks = segments.map(([label, text, cls], index) => {
    const here = placed.get(index) ?? [];
    const ranges = here.flatMap((passage) => [
      ...passage.steps.filter((item) => item.quote !== text).map((item) => rangeIn(text, item.quote, "pc-here")),
      ...concernRanges(text, passage)
    ]);
    const bold = [...new Set(here.flatMap((passage) => passage.steps.filter((item) => item.quote !== text).map((item) => STEP_NAMES[item.kind])))];
    const labels = [...new Set(here.flatMap((passage) => passage.concerns.map((item) => item.label)))];
    const notes = (bold.length ? `，加粗的是${bold.join("和")}` : "") + (labels.length ? `，划线处提到${quotedList(labels)}` : "");
    return `<div class="${cls}"><span class="pc-step">${label}${notes}</span><p>${marked(text, ranges)}</p></div>`;
  }).join("");
  return apart.map((passage) => passageHtml(passage, focus, true)).join("") +
    `<div class="pc-context">${blocks}</div>` +
    '<button type="button" class="link pc-less" data-pop-context aria-expanded="true">收起前后文</button>';
}

export function personHtml(model, cardId, { now, focus = "event", contextOpen = false, concernsOn = new Set() }) {
  const card = model.cards.get(cardId);
  const pin = model.pins.get(model.pinOf.get(cardId));
  const turn = model.switches.find((item) => item.cardId === cardId);
  const passages = passagesOf(model, card, concernsOn);
  const matches = otherRoadMatches(model, cardId);

  return '<header class="pc-head">' +
    `<i class="pc-dot path-${card.path}" aria-hidden="true"></i>` +
    `<div><h2 id="popTitle">${esc(authorOf(card))}</h2>${card.role ? `<p>${esc(card.role)}</p>` : ""}</div>` +
    closeButton + "</header>" +
    (turn ? `<p class="pc-turn">中途换了路：${esc(pathName(model, turn.from))} <i aria-hidden="true"></i> ${esc(pathName(model, turn.to))}</p>`
      : `<p class="pc-where">${esc(pathName(model, card.path))}${pin ? ` · <span class="pin-name${pin.labelByAI ? " ai" : ""}">${esc(pin.label)}</span>` : ""}</p>`) +
    '<div class="pc-quotes">' +
    (contextOpen ? contextHtml(card, passages, focus)
      : passages.map((passage) => passageHtml(passage, focus, false)).join("") + '<p class="pc-hint">点原话看前后文</p>') +
    "</div>" +
    footHtml(card, now) +
    (matches.length ? '<div class="pc-actions"><button type="button" class="btn quiet" data-pop-compare>看另一条路上的</button></div>' : "");
}

export function budHtml(model, node) {
  const card = node.cardId ? model.cards.get(node.cardId) : null;
  return '<header class="pc-head"><i class="pc-bud path-' + node.path + '" aria-hidden="true"></i>' +
    `<div><h2 id="popTitle">${BUD_REASONS[node.reason]}</h2></div>${closeButton}</header>` +
    (card ? `<p class="pc-where">接在 <button type="button" class="link" data-pop-person>${esc(authorOf(card))}</button> 的这一段后面</p>`
      : `<p class="pc-where">${esc(pathName(model, node.path))}</p>`) +
    '<div class="pc-actions"><button type="button" class="btn" data-pop-contribute>我走过，我来说</button></div>';
}

export function expandErrorHtml(message) {
  return '<header class="pc-head"><div><h2 id="popTitle">这次没能往下找</h2></div>' + closeButton + "</header>" +
    `<p class="pc-where">${esc(message)}</p>` +
    '<div class="pc-actions"><button type="button" class="btn quiet" data-pop-retry>再试一次</button>' +
    '<button type="button" class="btn" data-pop-contribute>我走过，我来说</button></div>';
}

export function youHtml(userNode, publishUrl) {
  return '<header class="pc-head"><span class="pc-stamp" aria-hidden="true">你</span>' +
    `<div><h2 id="popTitle">你写的这一段</h2></div>${closeButton}</header>` +
    userNode.paragraphs.map((text) => `<p class="pc-mine">${esc(text)}</p>`).join("") +
    '<p class="pc-hint">这根枝只在这次浏览里看得到。发到知乎问题页，别人才看得到。</p>' +
    `<div class="pc-actions"><a class="btn" href="${esc(publishUrl)}" target="_blank" rel="noopener noreferrer" data-copy-publish="1">复制草稿，去知乎发布</a></div>`;
}

// 两边原话并排，界面不评判谁好谁坏。
export function compareHtml(model, { key, left, right }, { now, canSwap }) {
  const label = model.concerns.find((item) => item.key === key)?.label ?? "";
  const side = (cardId) => {
    const card = model.cards.get(cardId);
    return `<article class="cmp-side path-${card.path}">` +
      `<p class="cmp-who"><i class="pc-dot path-${card.path}" aria-hidden="true"></i><b>${esc(pathName(model, card.path))}</b> ${esc(authorOf(card))}</p>` +
      `<blockquote>${esc(concernQuote(card, key))}</blockquote>` + footHtml(card, now) + "</article>";
  };
  return '<header class="pc-head"><div><h2 id="popTitle">两条路上都提到「' + esc(label) + "」</h2></div>" + closeButton + "</header>" +
    '<div class="cmp">' + side(left) + side(right) + "</div>" +
    (canSwap ? '<div class="pc-actions"><button type="button" class="btn quiet" data-pop-swap>换一个人对照</button></div>' : "");
}

// 样本说明：一个点是一段经历。
export function sampleHtml(model) {
  const cards = [...model.cards.values()];
  const count = (path) => cards.filter((card) => card.path === path).length;
  const dots = [...cards].sort((l, r) => l.path.localeCompare(r.path))
    .map((card, i) => `<i class="path-${card.path}" style="--i:${i}"></i>`).join("");
  return `<div class="sample-dots" aria-hidden="true">${dots}</div>` +
    `<p>这张地图来自 ${cards.length} 段知乎经历：${esc(pathName(model, "a"))} ${count("a")} 段，${esc(pathName(model, "b"))} ${count("b")} 段。</p>`;
}
