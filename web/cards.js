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
  "no-later": "拿到的这段摘要里没写后来",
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

function quoteButton(step, quote, contextOpen, extra = "") {
  return `<button type="button" class="pc-quote${extra}" data-pop-context aria-expanded="${contextOpen}">` +
    `<span class="pc-step">${step}</span><span class="pc-q">${esc(quote)}</span></button>`;
}

function contextHtml(card) {
  const block = (label, text, cls) => (text ? `<div class="${cls}"><span class="pc-step">${label}</span><p>${esc(text)}</p></div>` : "");
  return '<div class="pc-context">' + block("上文", card.contextBefore, "pc-around") +
    block("这段原话", card.text, "pc-main") + block("下文", card.contextAfter, "pc-around") + "</div>";
}

export function personHtml(model, cardId, { now, focus = "event", contextOpen = false, concernsOn = new Set() }) {
  const card = model.cards.get(cardId);
  const pin = model.pins.get(model.pinOf.get(cardId));
  const turn = model.switches.find((item) => item.cardId === cardId);
  const hits = model.concerns.filter(({ key }) => concernsOn.has(key) && concernQuote(card, key));
  const event = card.event?.quote;
  const later = card.later?.quote;
  const matches = otherRoadMatches(model, cardId);

  return '<header class="pc-head">' +
    `<i class="pc-dot path-${card.path}" aria-hidden="true"></i>` +
    `<div><h2 id="popTitle">${esc(authorOf(card))}</h2>${card.role ? `<p>${esc(card.role)}</p>` : ""}</div>` +
    closeButton + "</header>" +
    (turn ? `<p class="pc-turn">中途换了路：${esc(pathName(model, turn.from))} <i aria-hidden="true"></i> ${esc(pathName(model, turn.to))}</p>`
      : `<p class="pc-where">${esc(pathName(model, card.path))}${pin ? ` · <span class="pin-name${pin.labelByAI ? " ai" : ""}">${esc(pin.label)}</span>` : ""}</p>`) +
    hits.map(({ key, label }) => `<figure class="pc-hit"><figcaption>提到「${esc(label)}」的这一句</figcaption>` +
      `<blockquote>${esc(concernQuote(card, key))}</blockquote></figure>`).join("") +
    '<div class="pc-quotes">' +
    (event ? quoteButton("这一步", event, contextOpen, focus === "event" ? " focus" : "") : quoteButton("原话", card.text, contextOpen)) +
    (later ? quoteButton("后来", later, contextOpen, " is-later" + (focus === "later" ? " focus" : "")) : "") +
    (contextOpen ? contextHtml(card) : '<p class="pc-hint">点原话看前后文</p>') +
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
