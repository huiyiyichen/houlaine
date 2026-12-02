// 路尽头的“问看山”和圆桌：状态、请求、拼页面。不碰 DOM（这些函数有测试）。
// 两块里的字都是 AI 自己的话：标明由 AI 写成、不加引号，样子和真人原话不同；每条写依据，名字点得开。
import { AI_ROLES } from "./ai-roles.js";
import { esc } from "./cards.js";
import { basisHtml } from "./walk.js";

/* ---------------- 状态和请求 ---------------- */

export function newTalk() {
  return {
    seq: 0,
    guide: [],     // 问过的每一句：{ id, mode, question, pending, result, error, seek }
    debate: null,  // 开过的这一场：{ doubt, running, turns, end }
    tour: null,    // 正在带路：{ stops, at, itemId }
    draft: { guide: "", doubt: "" }, // 两个输入框里还没发出去的字
    onChange: null // 页面上有人在看时，状态变了就叫它
  };
}

const changed = (talk, what) => talk.onChange?.(what);

// 开流前被挡下的和断线的，照实说。次数用完、问题本身不合格的，重试没有用
export function talkError(error) {
  const status = error?.status ?? 0;
  if (status === 429) return { message: error.message || "今天的次数用完了，明天再来。", retry: false };
  if (status === 404) return { message: "服务器上找不到这个路口了，可能是服务重启过。回首页重新进一次。", retry: false };
  if (status >= 400 && status < 500) return { message: error.message || "这次的请求没被接受。", retry: false };
  return { message: error?.message || "这次没能接通，请稍后再试。", retry: true };
}

// 追问时带上前面几句：看山只用它读懂“那另一条呢”这类话
export function guideHistory(items) {
  return items.flatMap((item) => {
    if (!item.question || !item.result) return [];
    const said = item.result.type === "answer" ? [{ role: "assistant", text: item.result.points.map((point) => point.text).join(" ") }] : [];
    return [{ role: "user", text: item.question }, ...said];
  }).slice(-4);
}

const GUIDE_EVENTS = new Set(["answer", "gap", "tour", "boundary", "unavailable"]);

// ctx: { journeyId, profile(), post(path, body, onEvent), seek(pinId, hint) }
export async function askGuide(talk, { mode, question = "" }, ctx) {
  const item = { id: ++talk.seq, mode, question, pending: true, result: null, error: null, seek: null };
  const history = guideHistory(talk.guide);
  talk.guide.push(item);
  changed(talk, { guide: item });
  await sendGuide(talk, item, history, ctx);
}

export async function retryGuide(talk, item, ctx) {
  const history = guideHistory(talk.guide.slice(0, talk.guide.indexOf(item)));
  Object.assign(item, { pending: true, result: null, error: null, seek: null });
  changed(talk, { guide: item });
  await sendGuide(talk, item, history, ctx);
}

async function sendGuide(talk, item, history, ctx) {
  const body = {
    journeyId: ctx.journeyId, mode: item.mode, profile: ctx.profile(),
    ...(item.mode === "ask" ? { question: item.question, history } : {})
  };
  try {
    await ctx.post("/api/guide", body, (event) => {
      if (!GUIDE_EVENTS.has(event.type)) return;
      item.result = event;
      changed(talk, { guide: item });
    });
    if (!item.result) item.error = { message: "看山这次什么也没回。", retry: true };
  } catch (error) {
    if (!item.result) item.error = talkError(error);
  }
  item.pending = false;
  changed(talk, { guide: item });
  if (item.result?.type === "gap" && item.result.pinId) await lookUp(talk, item, ctx.seek);
}

// 图上没人讲过：拿原问题去那一步现找
export async function lookUp(talk, item, seek) {
  item.seek = { status: "looking" };
  changed(talk, { guide: item });
  item.seek = await seek(item.result.pinId, item.question);
  changed(talk, { guide: item });
}

// ctx: { journeyId, profile(), post }
export async function startDebate(talk, doubt, ctx) {
  const debate = { doubt, running: true, turns: [], end: null };
  talk.debate = debate;
  changed(talk, { debate });
  try {
    await ctx.post("/api/debate", { journeyId: ctx.journeyId, doubt, profile: ctx.profile() }, (event) => {
      if (talk.debate !== debate) return;
      if (event.type === "turn" && event.points?.length) debate.turns.push(event);
      else if (["verdict", "boundary", "unavailable"].includes(event.type)) debate.end = event;
      else return;
      changed(talk, { debate });
    });
    if (!debate.end) debate.end = { type: "error", message: "这场圆桌没说完就结束了。", retry: true };
  } catch (error) {
    if (!debate.end) debate.end = { type: "error", ...talkError(error) };
  }
  debate.running = false;
  changed(talk, { debate });
}

// 开场“卡在哪”的现成选项：只用这张图上的在意事项和看山归纳的岔口名拼，不调模型
export function doubtOptions(model) {
  const concerns = model.concerns.slice(0, 3).map(({ label }) => `最放不下的是「${label}」`);
  const pins = [...model.pins.values()].filter((pin) => pin.labelByAI)
    .sort((left, right) => right.cardIds.length - left.cardIds.length).slice(0, 3)
    .map((pin) => `想弄清走到「${pin.label}」之后会怎样`);
  return [...concerns, ...pins];
}

/* ---------------- 页面 ---------------- */

const GUIDE_UNAVAILABLE = {
  "no-cards": ["这张图上还没有能用来回答的经历。", false],
  "model-unavailable": ["看山这会儿没连上 AI，没法回答。", true],
  "check-failed": ["看山整理出的回答没过核对，所以不给你看。", true]
};

const waiting = (text) => `<p class="talk-wait" role="status"><i aria-hidden="true"></i>${esc(text)}</p>`;

function noteHtml(message, retry) {
  return `<div class="talk-note" role="status"><p>${esc(message)}</p>` +
    (retry ? `<button type="button" class="btn quiet" data-talk-retry="${esc(retry)}">再试一次</button>` : "") + "</div>";
}

// ctx: { model, journey, onPage, boundaryHtml(boundary, resetAttr) }
const basis = (ctx, refs) => (refs ?? []).some((id) => ctx.onPage.has(id)) ? basisHtml(ctx.model, refs, ctx.onPage) : "";
const mark = '<span class="ai-mark">由 AI 写成</span>';
const mineButton = (pinId) => `<button type="button" class="link" data-talk-mine="${esc(pinId ?? "")}">我走过，我来说</button>`;
const nameButtons = (ctx, ids) => ids.filter((id) => ctx.onPage.has(id)).map((id) =>
  `<button type="button" class="basis-who" data-goto="${esc(id)}">${esc(ctx.model.cards.get(id).author || "知乎用户")}</button>`).join("");

function seekHtml(ctx, item) {
  const { seek } = item;
  const pin = ctx.model.pins.get(item.result.pinId);
  const bud = (text) => `<div class="talk-bud"><i aria-hidden="true"></i><p>${esc(text)}</p>${mineButton(pin ? pin.id : "")}</div>`;
  if (!seek || seek.status === "looking") return waiting("看山正在拿你的问题去知乎找走到这一步的人…");
  if (seek.status === "grown" && seek.added.some((id) => ctx.onPage.has(id))) {
    const shown = seek.added.filter((id) => ctx.onPage.has(id));
    return `<p class="talk-found">找到了 ${shown.length} 位，已经长到路上了：</p><p class="talk-names">${nameButtons(ctx, shown)}</p>`;
  }
  if (seek.status === "failed") {
    return noteHtml(seek.message, seek.retry && `seek:${item.id}`) + (seek.retry ? "" : bud("这次没能去找。"));
  }
  return bud("还没找到走到这一步的人。");
}

function answerHtml(ctx, item) {
  const { result } = item;
  if (result.type === "answer") {
    return `<ul class="talk-points">${result.points.map((point) =>
      `<li><p>${esc(point.text)}</p>${basis(ctx, point.refs)}</li>`).join("")}</ul>` +
      (result.advice ? `<div class="talk-advice"><p><b>下一步</b>${esc(result.advice.text)}</p>${basis(ctx, result.advice.refs)}</div>` : "");
  }
  if (result.type === "gap") {
    return '<p class="talk-gap">看山在这张图上还没找到讲这个的人。</p>' +
      (result.pinId ? seekHtml(ctx, item) : `<div class="talk-bud"><i aria-hidden="true"></i><p>这一步还空着。</p>${mineButton("")}</div>`);
  }
  if (result.type === "tour") {
    const stops = result.stops.filter((stop) => ctx.onPage.has(stop.cardId));
    return `<p>看山按你的处境挑了 ${stops.length} 位，照这个顺序看：</p><ol class="tour-list">${stops.map((stop) =>
      `<li><button type="button" class="basis-who" data-goto="${esc(stop.cardId)}">${esc(ctx.model.cards.get(stop.cardId).author || "知乎用户")}</button>` +
      `<p>${esc(stop.why)}</p></li>`).join("")}</ol>` +
      `<button type="button" class="btn" data-talk-walk="${item.id}">从第一位开始走</button>`;
  }
  if (result.type === "boundary") return ctx.boundaryHtml(result.boundary, 'data-talk-reset="guide"');
  const [message, retry] = GUIDE_UNAVAILABLE[result.reason] ?? GUIDE_UNAVAILABLE["model-unavailable"];
  return noteHtml(message, retry && `guide:${item.id}`);
}

export function guideItemHtml(ctx, item) {
  const me = `<p class="talk-me">${esc(item.mode === "tour" ? "带我走一遍" : item.question)}</p>`;
  let body;
  if (item.error) body = noteHtml(item.error.message, item.error.retry && `guide:${item.id}`);
  else if (item.result) body = answerHtml(ctx, item);
  else body = waiting(item.mode === "tour" ? "看山在挑该先看哪几位…" : "看山在翻这张图上的人…");
  const boundary = item.result?.type === "boundary";
  return me + (boundary ? body : `<article class="talk-ai"><header><b>${esc(AI_ROLES.guide)}</b>${mark}</header>${body}</article>`);
}

const PHASES = { open: "亮观点", ask: "提问", reply: "回应" };

export function turnHtml(ctx, turn) {
  const speaker = turn.speaker === "c" ? "c" : turn.speaker === "b" ? "b" : "a";
  const name = AI_ROLES[speaker === "c" ? "judge" : speaker];
  const side = speaker === "c" ? "裁判" : `${ctx.journey.paths?.[speaker]?.name ?? ""}这边`;
  const to = (point) => (point.to === "a" || point.to === "b" ? `<span class="turn-to">问${esc(AI_ROLES[point.to])}：</span>` : "");
  return `<article class="turn turn-${speaker}"><header><i class="blaze ${speaker}" aria-hidden="true"></i><b>${esc(name)}</b>` +
    `<small>${esc(side)} · ${PHASES[turn.phase] ?? ""}</small><span class="ai-mark">AI</span></header>` +
    turn.points.map((point) => `<div class="turn-point"><p>${to(point)}${esc(point.text)}</p>${basis(ctx, point.refs)}</div>`).join("") + "</article>";
}

function verdictHtml(ctx, verdict) {
  const lean = verdict.lean === "a" || verdict.lean === "b" ? verdict.lean : "";
  return '<article class="verdict" tabindex="-1"><header><b>AI 的判断</b><small>看山给的倾向，决定权在你</small></header>' +
    `<p class="verdict-line">${lean ? `<i class="blaze ${lean}" aria-hidden="true"></i>` : ""}${esc(verdict.sentence)}</p>${basis(ctx, verdict.refs)}` +
    `<h4>理由</h4><ul class="verdict-reasons">${verdict.reasons.map((reason) => `<li><p>${esc(reason.text)}</p>${basis(ctx, reason.refs)}</li>`).join("")}</ul>` +
    `<h4>什么情况下反过来</h4><p>${esc(verdict.flipIf)}</p><h4>先去弄清</h4><p>${esc(verdict.checkFirst)}</p></article>`;
}

const DEBATE_UNAVAILABLE = (journey) => ({
  "no-cards": ["这张图上还没有可用的经历，圆桌开不起来。", false],
  "no-cards-a": [`「${journey.paths?.a?.name ?? ""}」这条路上还没有可用的经历，${AI_ROLES.a}没话可说，圆桌开不起来。`, false],
  "no-cards-b": [`「${journey.paths?.b?.name ?? ""}」这条路上还没有可用的经历，${AI_ROLES.b}没话可说，圆桌开不起来。`, false],
  "model-unavailable": ["AI 这会儿没接通，这场圆桌开不下去。", true],
  "check-failed": ["两边的开场没过核对（对不上经历的话不上屏），这场开不下去。", true]
});

export function debateEndHtml(ctx, end) {
  if (end.type === "verdict") {
    return end.failed
      ? noteHtml("看山这次没给出能过核对的结论，所以不放结论。上面过了核对的发言还在。", "debate")
      : verdictHtml(ctx, end);
  }
  if (end.type === "boundary") return ctx.boundaryHtml(end.boundary, 'data-talk-reset="debate"');
  if (end.type === "unavailable") {
    const [message, retry] = DEBATE_UNAVAILABLE(ctx.journey)[end.reason] ?? DEBATE_UNAVAILABLE(ctx.journey)["model-unavailable"];
    return noteHtml(message, retry && "debate");
  }
  return noteHtml(end.message, end.retry && "debate");
}

// 跑到哪一步，就说看山在忙什么
export function debateStatus(debate) {
  const last = debate.turns.at(-1);
  if (!last) return "阿岚和阿麦在看各自那条路上的人…";
  if (last.phase === "open") return "看山在挑两边的毛病…";
  if (last.phase === "ask") return "两位在回应看山的问题…";
  return "看山在下结论…";
}

const castHtml = (journey) => ["a", "c", "b"].map((who) => {
  const name = AI_ROLES[who === "c" ? "judge" : who];
  const role = who === "c" ? "当裁判，看全部" : `只看「${journey.paths?.[who]?.name ?? ""}」`;
  return `<li class="cast-${who}"><i class="blaze ${who}" aria-hidden="true"></i><b>${esc(name)}</b><span>${esc(role)}</span></li>`;
}).join("");

// 问看山。一块固定的壳，问过的内容往 #guideThread 里加
export function guideShellHtml({ journey, kanshanSrc }) {
  const name = journey.paths?.a?.name ?? "";
  return '<section class="talk-guide" aria-labelledby="guideTitle">' +
    '<header class="talk-head">' + `<img class="talk-kanshan" data-kanshan="idle" src="${esc(kanshanSrc)}" alt="">` +
    '<div><h2 id="guideTitle">还有想问的？接着问看山</h2>' +
    `<p>看山只拿这张图上这些人的经历回答你。${mark}</p></div></header>` +
    '<div class="talk-thread" id="guideThread" aria-live="polite"></div>' +
    '<form class="talk-form" id="guideForm" novalidate><label class="sr-only" for="guideInput">接着向看山提问</label>' +
    '<div class="talk-row"><input id="guideInput" name="question" type="text" maxlength="300" autocomplete="off" ' +
    `placeholder="${esc(name ? `比如：走「${name}」这条路，最容易卡在哪？` : "比如：这条路最容易卡在哪？")}">` +
    '<button type="submit" class="btn">问看山</button></div>' +
    '<p class="talk-error" id="guideError" role="alert" hidden></p></form>' +
    '<button type="button" class="btn quiet talk-tour-btn" data-talk-tour>懒得翻？让看山带我走一遍</button></section>';
}

// 圆桌。选项用这张图上的在意事项和路牌名拼
export function debateShellHtml({ journey, model }) {
  return '<section class="talk-debate" aria-labelledby="debateTitle"><header>' +
    '<h2 id="debateTitle">拿不定？听三个 AI 辩一场</h2>' +
    `<p>三位都是 AI 角色，不是真人，也没走过这些路。他们只拿这张图上的经历说话。${mark}</p>` +
    `<ul class="cast">${castHtml(journey)}</ul></header>` +
    '<form class="talk-form" id="debateForm" novalidate><p class="debate-ask" id="doubtLabel">你卡在哪？</p>' +
    `<div class="doubt-options" role="group" aria-labelledby="doubtLabel">${doubtOptions(model).map((text) =>
      `<button type="button" class="chip" data-talk-doubt="${esc(text)}" aria-pressed="false">${esc(text)}</button>`).join("")}</div>` +
    '<label class="sr-only" for="doubtInput">卡在哪，也可以自己写</label>' +
    '<div class="talk-row"><input id="doubtInput" name="doubt" type="text" maxlength="500" autocomplete="off" placeholder="也可以自己写一两句，最多 500 字">' +
    '<button type="submit" class="btn">开圆桌</button></div>' +
    '<p class="talk-error" id="debateError" role="alert" hidden></p></form>' +
    '<div class="debate-thread" id="debateThread" aria-live="polite"></div></section>';
}

// 带路时贴在屏幕底下的那条
export function tourBarHtml(ctx, tour) {
  const stop = tour.stops[tour.at];
  const card = ctx.model.cards.get(stop.cardId);
  const last = tour.at === tour.stops.length - 1;
  return '<div class="tour-text">' +
    `<p class="tour-who"><i class="blaze ${card.path}" aria-hidden="true"></i><b>${esc(card.author || "知乎用户")}</b>` +
    `<span class="tour-step">看山带路 · 第 ${tour.at + 1} / ${tour.stops.length} 位</span></p>` +
    `<p class="tour-why">${esc(stop.why)}<small>看山说 · 由 AI 写成</small></p></div>` +
    '<div class="tour-actions">' +
    `<button type="button" class="btn quiet" data-tour="prev"${tour.at ? "" : " disabled"}>上一位</button>` +
    `<button type="button" class="btn" data-tour="next">${last ? "走完了" : "下一位"}</button>` +
    '<button type="button" class="link" data-tour="exit">退出</button></div>';
}
