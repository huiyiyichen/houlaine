// 走一遍：主路、支路、开关、路尽头。只管“页面上该排什么”，不碰 DOM（这些函数有测试）。
// 主路放图钉挂在主干上的人；某张卡“后来”下面的图钉是它的支路。数据没给的关系一律不接。
import { authorOf, BUD_REASONS, esc, footHtml, mineHtml, voiceHtml } from "./cards.js";
import { concernQuote, litCards, otherRoadMatches } from "./tree.js";

const PATHS = ["a", "b"];
const UNDATED = 4;

export function newWalkView() {
  return {
    open: { a: null, b: null }, // 每条主路上开着的那一条支路（挂在哪张主路卡下面）
    pick: new Map(),            // 某张卡的支路里，往下接的是哪一个人。收起后留着，再打开保持原样
    opened: new Set(),          // 支路里在页面上排过的人。收起以后小地图上仍然算看过
    concernsOn: new Set(), context: new Set(), busy: new Set(), errors: new Map(), noMore: new Set()
  };
}

const votesOf = (model, id) => model.cards.get(id)?.votes ?? 0;
const byVotes = (model, ids) => [...ids].sort((l, r) => votesOf(model, r) - votesOf(model, l));
const parentOf = (model, cardId) => model.pins.get(model.pinOf.get(cardId))?.parentCardId ?? null;

// 主路上的人。没有分岔数据的旧记录里没有任何关系可画，所有人都排在主路上。
export function trunkCards(model) {
  const trunk = { a: [], b: [] };
  for (const path of PATHS) {
    trunk[path] = model.hasTree
      ? model.trunkPins[path].flatMap((pinId) => model.pins.get(pinId).cardIds)
      : [...model.cards.values()].filter((card) => card.path === path).map((card) => card.id);
  }
  return trunk;
}

const sameSpot = (left, right) => left.path === right.path &&
  left.parent?.type === right.parent?.type && left.parent?.cardId === right.parent?.cardId;

// 回包里的这个图钉在手上叫什么。两处深挖从同一棵旧树长出来时，两个回包会各造一个同号、
// 父卡却不同的图钉：不能当成一个，后到的换个号（serverId 记着它原来的号）。
function localId(pins, pin) {
  const known = [...pins.values()].find((item) => (item.id === pin.id || item.serverId === pin.id) && sameSpot(item, pin));
  if (known) return known.id;
  let id = pin.id;
  for (let n = 2; pins.has(id); n += 1) id = `${pin.id}~${n}`;
  return id;
}

// 深挖回来的树合进手上这棵：同一个图钉（号一样、挂的地方也一样）用回包里的，回包里没提到的原样留下。
// 两处同时深挖时，晚到的回包可能是旧的，不能把另一边刚长出来的人和支路抹掉。
// 每个人只能在一个图钉里：回包把谁放到了别处，就以回包为准。
export function mergeTree(current, incoming) {
  const placed = new Set(incoming.pins.flatMap((pin) => pin.cardIds));
  const pins = new Map();
  for (const pin of current?.pins ?? []) {
    pins.set(pin.id, { ...pin, cardIds: pin.cardIds.filter((id) => !placed.has(id)) });
  }
  for (const pin of incoming.pins) {
    const id = localId(pins, pin);
    const kept = pins.get(id)?.cardIds ?? [];
    pins.set(id, { ...pin, id, ...(id === pin.id ? {} : { serverId: pin.id }), cardIds: [...pin.cardIds, ...kept] });
  }
  const switches = new Map([...(current?.switches ?? []), ...(incoming.switches ?? [])].map((item) => [item.cardId, item]));
  return { ...incoming, pins: [...pins.values()].filter((pin) => pin.cardIds.length), switches: [...switches.values()] };
}

// 深挖的结果记到旅程上：长出来的人接进树里，没找到的记下来。返回树有没有长。
export function applyExpansion(journey, view, from, result) {
  if (result.status === "grown") {
    for (const card of result.addedCards ?? []) {
      if (!journey.cards.some((item) => item.id === card.id)) journey.cards.push(card);
    }
    journey.tree = mergeTree(journey.tree, result.tree);
    return true;
  }
  if (from.type === "pin") view.noMore.add(from.pinId);
  else {
    const card = journey.cards.find((item) => item.id === from.cardId);
    if (card) card.laterSearch = "none";
  }
  return false;
}

// 页面按阶段排主路。主路上什么都没有、也没有空白卡的阶段不显示。
export function mainStages(model, journey) {
  const trunk = trunkCards(model);
  const stages = [...(journey.stages ?? [])];
  const undated = PATHS.some((path) => trunk[path].some((id) => model.cards.get(id).stage === UNDATED));
  if (undated && !stages.some((stage) => stage.id === UNDATED)) {
    stages.push({ id: UNDATED, name: "没提具体年份的讲述", narration: "" });
  }
  const firstId = stages[0]?.id ?? 0;
  // “还没有找到讲述”说的是整张图：支路里有人也算找到了
  const placed = placedCards(model);
  return stages.map((stage) => {
    const lanes = {};
    for (const path of PATHS) {
      const cardIds = byVotes(model, trunk[path].filter((id) => model.cards.get(id).stage === stage.id));
      const mine = model.userNodes.filter((node) => !node.afterCardId && node.path === path && node.stage === stage.id);
      const own = placed.filter((card) => card.path === path);
      const empty = !own.length && !mine.length && stage.id === firstId && stage.id !== UNDATED;
      const gap = !empty && !mine.length && stage.id !== UNDATED && !own.some((card) => card.stage === stage.id) &&
        (journey.gaps ?? []).some((item) => item.path === path && item.stage === stage.id);
      lanes[path] = { cardIds, mine, empty, gap, bare: !cardIds.length && !mine.length && !empty && !gap };
    }
    return { stage, lanes };
  }).filter((entry) => PATHS.some((path) => !entry.lanes[path].bare));
}

/* ---------------- 支路 ---------------- */

// 从主路走到这张卡要经过的人：[主路上那张, …, 它自己]
export function chainOf(model, cardId) {
  const chain = [cardId];
  for (let parent = parentOf(model, cardId); parent; parent = parentOf(model, parent)) chain.unshift(parent);
  return chain;
}

// 让这张卡出现在页面上：打开它所在的支路，沿路每一层都接到通往它的那个人
export function showCard(view, model, cardId) {
  const chain = chainOf(model, cardId);
  if (chain.length < 2) return;
  view.open[model.cards.get(chain[0]).path] = chain[0];
  for (let i = 1; i < chain.length - 1; i += 1) view.pick.set(chain[i - 1], chain[i]);
}

// 这张卡的“后来”是不是正开着
export function isOpen(view, model, cardId) {
  const parent = parentOf(model, cardId);
  return parent ? view.pick.get(parent) === cardId : view.open[model.cards.get(cardId).path] === cardId;
}

export function openLater(view, model, cardId) {
  showCard(view, model, cardId);
  const parent = parentOf(model, cardId);
  if (parent) view.pick.set(parent, cardId);
  else view.open[model.cards.get(cardId).path] = cardId;
}

export function closeLater(view, model, cardId) {
  const parent = parentOf(model, cardId);
  const path = model.cards.get(cardId).path;
  if (parent) {
    if (view.pick.get(parent) === cardId) view.pick.delete(parent);
  } else if (view.open[path] === cardId) view.open[path] = null;
}

// 一条打开的支路从上到下有哪几层。往下接的那个人排在这一层最后：
// 下一层的路牌紧接在它下面，连线不会从别人身上穿过。
export function branchLevels(model, view, rootId) {
  const levels = [];
  let parentId = rootId;
  while (model.childPins.has(parentId)) {
    const pins = model.childPins.get(parentId).map((id) => model.pins.get(id));
    const picked = view.pick.get(parentId);
    const continuing = pins.some((pin) => pin.cardIds.includes(picked)) ? picked : null;
    const last = (value) => Number(value === true);
    levels.push({
      parentId, continuing,
      pins: pins
        .map((pin) => ({
          ...pin,
          cardIds: byVotes(model, pin.cardIds).sort((l, r) => last(l === continuing) - last(r === continuing))
        }))
        .sort((l, r) => last(l.cardIds.includes(continuing)) - last(r.cardIds.includes(continuing)))
    });
    if (!continuing) break;
    parentId = continuing;
  }
  return levels;
}

function openRoot(model, view, path) {
  const root = view.open[path];
  return root && model.cards.get(root)?.path === path && !parentOf(model, root) ? root : null;
}

// 此刻页面上排着哪些人
export function visibleCards(model, view) {
  const trunk = trunkCards(model);
  const visible = new Set([...trunk.a, ...trunk.b]);
  for (const path of PATHS) {
    const root = openRoot(model, view, path);
    if (!root) continue;
    for (const level of branchLevels(model, view, root)) {
      level.pins.forEach((pin) => pin.cardIds.forEach((id) => visible.add(id)));
    }
  }
  return visible;
}

export function laterState(model, view, cardId) {
  const card = model.cards.get(cardId);
  const key = `later:${cardId}`;
  if (view.busy.has(key)) return "busy";
  if (!card.later?.quote) return "no-later";
  if (model.childPins.has(cardId)) return isOpen(view, model, cardId) ? "open" : "closed";
  if (card.laterSearch === "none") return "none-found";
  return view.errors.has(key) ? "error" : "frontier";
}

// 开关点亮了、但还藏在没打开的支路里的人，记到页面上离它最近的那张卡头上
export function hiddenLit(model, view, visible = visibleCards(model, view)) {
  const hidden = new Map();
  for (const cardId of litCards(model, view.concernsOn)) {
    if (visible.has(cardId)) continue;
    const host = chainOf(model, cardId).reverse().find((id) => visible.has(id));
    if (!host) continue;
    if (!hidden.has(host)) hidden.set(host, { cardIds: [], keys: new Set() });
    const entry = hidden.get(host);
    entry.cardIds.push(cardId);
    for (const key of view.concernsOn) if (concernQuote(model.cards.get(cardId), key)) entry.keys.add(key);
  }
  return hidden;
}

const quoted = (model, keys) => model.concerns.filter(({ key }) => keys.has(key)).map(({ label }) => `「${esc(label)}」`).join("");

export function concernNote(model, view, { side = null } = {}) {
  if (!view.concernsOn.size) return "";
  const lit = [...litCards(model, view.concernsOn)];
  const names = quoted(model, view.concernsOn);
  if (!lit.length) return `路上还没有人的原话提到${names}。`;
  const elsewhere = side ? lit.filter((id) => model.cards.get(id).path !== side).length : 0;
  return `${lit.length} 个人的原话提到${names}，划线的就是那一句。` + (elsewhere ? `其中 ${elsewhere} 个在另一条路上。` : "");
}

/* ---------------- 一张卡连同它下面的操作 ---------------- */

const inClass = (ctx, key) => (ctx.revealed?.has(key) ? " in" : "");

function inlineError(message, retry, contribute) {
  return `<div class="next-error" role="alert"><p>${esc(message)}</p>` +
    `<button type="button" class="btn quiet" ${retry}>再试一次</button>` +
    (contribute ? `<button type="button" class="btn quiet" ${contribute}>我走过，我来说</button>` : "") + "</div>";
}

// tabindex="-1"：整段重画后按钮没了，键盘焦点要有地方放
const searching = (text) => `<p class="next-busy" role="status" tabindex="-1"><i aria-hidden="true"></i>${text}</p>`;

function nextHtml(ctx, cardId) {
  const { model, view } = ctx;
  const id = esc(cardId);
  const state = laterState(model, view, cardId);
  let main = "";
  if (state === "open") {
    main = `<button type="button" class="btn quiet later-btn open" data-later="${id}" aria-expanded="true">收起支路</button>`;
  } else if (state === "closed" || state === "frontier") {
    main = `<button type="button" class="btn later-btn" data-later="${id}" aria-expanded="false">后来呢？</button>`;
  } else if (state === "busy") {
    main = searching("看山正在去知乎找走到这一步的人…");
  } else if (state === "error") {
    main = inlineError(view.errors.get(`later:${cardId}`), `data-later="${id}"`, `data-bud="${id}"`);
  } else if (state === "none-found") {
    main = `<div class="walk-bud" tabindex="-1"><i aria-hidden="true"></i><p>${BUD_REASONS[state]}</p>` +
      `<button type="button" class="link" data-bud="${id}">我走过，我来说</button></div>`;
  }
  // 没有后来的卡下面什么都不放：这件事每条路在路尽头集中说一次（noLaterHtml），不在每张卡下面重复
  const hidden = ctx.hidden.get(cardId);
  const matches = view.concernsOn.size && otherRoadMatches(model, cardId).some(({ key }) => view.concernsOn.has(key));
  const extras = (matches ? `<button type="button" class="link next-compare" data-compare="${id}">看另一条路上的</button>` : "") +
    (hidden
      ? `<button type="button" class="next-hidden" data-goto="${esc(hidden.cardIds[0])}">支路里还有 ${hidden.cardIds.length} 个提到${quoted(model, hidden.keys)}的人</button>`
      : "");
  return main || extras ? `<div class="voice-next">${main}${extras}</div>` : "";
}

// 换了人一定经过路牌：你写的这一段和上面那个人之间用点线和一块小路牌隔开
const mineStop = (ctx, node, after) =>
  `<div class="stop mine-stop${inClass(ctx, `mine:${node.id}`)}" data-key="mine:${esc(node.id)}"${after ? "" : ' data-stop="card"'}>` +
  (after ? '<p class="mine-sign">你也走到过这一步</p>' : "") + mineHtml(node) + "</div>";

export function stopHtml(ctx, cardId, { pinId = null } = {}) {
  const { model, view } = ctx;
  const card = model.cards.get(cardId);
  const key = `card:${cardId}`;
  return `<div class="stop${pinId ? " on-branch" : ""}${inClass(ctx, key)}" data-key="${esc(key)}"` +
    (pinId ? ` data-pin="${esc(pinId)}"` : ' data-stop="card"') + ">" +
    voiceHtml(model, card, {
      now: ctx.now, branch: Boolean(pinId), concernsOn: view.concernsOn, context: view.context.has(cardId)
    }) +
    nextHtml(ctx, cardId) + "</div>" +
    model.userNodes.filter((node) => node.afterCardId === cardId).map((node) => mineStop(ctx, node, true)).join("");
}

function signHtml(ctx, pin, parentId) {
  const { model, view } = ctx;
  const key = `pin:${pin.id}`;
  const id = esc(pin.id);
  let more = `<button type="button" class="link sign-more" data-more="${id}">再找几个走到这一步的人</button>`;
  if (view.busy.has(key)) more = searching("看山正在去知乎找…");
  else if (view.errors.has(key)) more = inlineError(view.errors.get(key), `data-more="${id}"`, "");
  else if (view.noMore.has(pin.id)) more = '<span class="sign-none" tabindex="-1">这一步暂时没找到更多人</span>';
  return `<div class="branch-sign${inClass(ctx, `sign:${pin.id}`)}" data-key="sign:${id}" data-sign="${id}" ` +
    `data-from="${esc(parentId)}" data-from-name="${esc(authorOf(model.cards.get(parentId)))}" tabindex="-1">` +
    `<p class="way-sign${pin.labelByAI ? " ai" : ""}"><span><b>${esc(pin.label)}</b>${pin.labelByAI ? "<small>看山归纳</small>" : ""}</span></p>` +
    more + "</div>";
}

export function branchHtml(ctx, rootId) {
  const levels = branchLevels(ctx.model, ctx.view, rootId);
  if (!levels.length) return "";
  for (const level of levels) for (const pin of level.pins) for (const id of pin.cardIds) ctx.view.opened.add(id);
  return `<div class="branch" data-branch="${esc(rootId)}">` + levels.map((level) => level.pins.map((pin) =>
    signHtml(ctx, pin, level.parentId) + pin.cardIds.map((id) => stopHtml(ctx, id, { pinId: pin.id })).join("")
  ).join("")).join("") + "</div>";
}

const gapHtml = (ctx, path, stageId, empty) => {
  const key = `gap:${path}:${stageId}`;
  return `<div class="gap-card${empty ? " lane-empty" : ""}${inClass(ctx, key)}" data-key="${key}" data-stop="gap">` +
    (empty
      ? "<h3>这一条路，暂时还没有找到合适的亲身经历</h3><p>这条路目前整条都是空白。如果你走过这条路，欢迎回来补上一句后来。</p>"
      : "<h3>这一段还没有找到讲述</h3>") +
    `<button type="button" class="btn quiet" data-gap="${path}:${stageId}">我走过，我来说</button></div>`;
};

function laneHtml(ctx, entry, path) {
  const lane = entry.lanes[path];
  const root = openRoot(ctx.model, ctx.view, path);
  return `<div class="lane ${path}">` +
    (lane.empty ? gapHtml(ctx, path, entry.stage.id, true) : "") +
    lane.cardIds.map((id) => stopHtml(ctx, id) + (id === root ? branchHtml(ctx, id) : "")).join("") +
    lane.mine.map((node) => mineStop(ctx, node, false)).join("") +
    (lane.gap ? gapHtml(ctx, path, entry.stage.id, false) : "") + "</div>";
}

export function stagesHtml(ctx) {
  return mainStages(ctx.model, ctx.journey).map((entry) => {
    const { stage, lanes } = entry;
    const undated = stage.id === UNDATED;
    const only = lanes.b.bare ? ' data-only="a"' : lanes.a.bare ? ' data-only="b"' : "";
    return `<section class="stage${undated ? " stage-undated" : ""}" id="stage-${stage.id}"${only}>` +
      `<div class="milestone${inClass(ctx, `mile:${stage.id}`)}" data-key="mile:${stage.id}" data-reach>` +
      `<h2>${esc(stage.name || (undated ? "没提具体年份的讲述" : ""))}</h2></div>` +
      (undated ? '<p class="stage-note">这些过来人分享了真实的亲身经历，但原文里没有写具体是第几年</p>' : "") +
      (stage.narration
        ? `<div class="narration${inClass(ctx, `narr:${stage.id}`)}" data-key="narr:${stage.id}" data-reach>` +
          `<p class="bubble">${esc(stage.narration)}<small>看山的旁白，由 AI 写成</small></p></div>`
        : "") +
      `<div class="lanes" data-show="${ctx.pathShown}">${laneHtml(ctx, entry, "a")}${laneHtml(ctx, entry, "b")}</div></section>`;
  }).join("");
}

/* ---------------- 路尽头 ---------------- */

const placedCards = (model) => {
  const ids = model.hasTree ? [...model.pinOf.keys()] : [...model.cards.keys()];
  return ids.map((id) => model.cards.get(id));
};
const pathName = (model, path) => model.paths[path]?.name ?? "";

// 没读到后来的人：卡下面不再一张张写，每条路在这里说一句。只是我们没拿到全文，不说成“他们没说”。
// 数的是页面上排着的人里没有“后来”的（和 laterState 的 "no-later" 是同一个条件）。
export function noLaterHtml(model) {
  const cards = placedCards(model);
  const rows = PATHS.map((path) => ({ path, n: cards.filter((card) => card.path === path && !card.later?.quote).length })).filter(({ n }) => n);
  if (!rows.length) return "";
  return '<ul class="sample-later">' + rows.map(({ path, n }) =>
    `<li><i class="blaze ${path}" aria-hidden="true"></i><span>${esc(pathName(model, path))}：其中 ${n} 位的回答我们只拿到一小段，没读到他们的后来。</span></li>`).join("") +
    '</ul><button type="button" class="link sample-mine" data-contribute-other>我走过，我来说</button>';
}

// 样本说明：一个点是一段经历。
export function sampleHtml(model) {
  const cards = placedCards(model);
  const count = (path) => cards.filter((card) => card.path === path).length;
  const dots = [...cards].sort((l, r) => l.path.localeCompare(r.path))
    .map((card, i) => `<i class="path-${card.path}" style="--i:${i}"></i>`).join("");
  return `<div class="sample-dots" aria-hidden="true">${dots}</div>` +
    '<div class="sample-text">' +
    `<p>这两条路上一共 ${cards.length} 段知乎经历：${esc(pathName(model, "a"))} ${count("a")} 段，${esc(pathName(model, "b"))} ${count("b")} 段。</p>` +
    noLaterHtml(model) + "</div>";
}

// 页面上排着的人（不管收没收起来），点名字走得回去的就是这些
export const placedIds = (model) => new Set(placedCards(model).map((card) => card.id));

// “依据：某某”：点名字走回那张卡。只列页面上走得到的人。
export function basisHtml(model, ids, onPage) {
  return '<p class="basis"><span>依据：</span>' + ids.map((id) =>
    onPage.has(id) ? `<button type="button" class="basis-who" data-goto="${esc(id)}">${esc(authorOf(model.cards.get(id)))}</button>` : ""
  ).join("") + "</p>";
}

// AI 归纳的“有人后悔吗”：不加引号，依据对不上的条目不放
export function regretsHtml(model, journey) {
  const onPage = new Set(placedCards(model).map((card) => card.id));
  const items = (journey.map?.regrets ?? []).filter((item) => item?.text && (item.from ?? []).some((id) => onPage.has(id)));
  if (!items.length) return "";
  return '<section class="end-regrets" aria-labelledby="regretsTitle"><header><h2 id="regretsTitle">有人后悔吗</h2>' +
    '<span class="ai-mark">由 AI 写成</span></header><ul>' + items.map((item) =>
      `<li><i class="blaze ${item.path === "b" ? "b" : "a"}" aria-hidden="true"></i><div><p class="regret-text">${esc(item.text)}</p>` +
      basisHtml(model, item.from, onPage) + "</div></li>").join("") + "</ul></section>";
}

// 换路两头的原话都放，两段一样只放一次；两头都没有才放整段那一句
function turnQuotes({ from_evidence: before, to_evidence: after, evidence }) {
  if (before && before === after) return [["换路前、换到", before]];
  const ends = [["换路前", before], ["换到", after]].filter(([, quote]) => quote);
  if (ends.length) return ends;
  return evidence ? [["", evidence]] : [];
}

export function turnsHtml(model, journey, now) {
  const onPage = new Set(placedCards(model).map((card) => card.id));
  if (!model.switches.length) return "";
  return '<section class="end-turns" aria-labelledby="turnsTitle"><h2 id="turnsTitle">走着走着换了路的人</h2><ul>' +
    model.switches.map(({ cardId, from, to }) => {
      const card = model.cards.get(cardId);
      const turn = card.transition;
      return `<li><p class="turn-way"><span><i class="blaze ${from}" aria-hidden="true"></i>${esc(pathName(model, from))}</span>` +
        `<b aria-label="换到">→</b><span><i class="blaze ${to}" aria-hidden="true"></i>${esc(pathName(model, to))}</span></p>` +
        (turn.summary ? `<p class="turn-summary">${esc(turn.summary)}<small>由 AI 从原文中整理</small></p>` : "") +
        basisHtml(model, [cardId], onPage) +
        turnQuotes(turn).map(([label, quote]) => '<figure class="turn-evidence">' + (label ? `<figcaption>${label}</figcaption>` : "") +
          `<blockquote>${esc(quote)}</blockquote>${footHtml(card, now)}</figure>`).join("") +
        "</li>";
    }).join("") + "</ul></section>";
}

// 数据变了要重画的几块；下面问看山和圆桌的对话不能跟着重画，单独放
export function roadFactsHtml(model, journey, now) {
  return `<div class="sample">${sampleHtml(model)}</div>` + regretsHtml(model, journey) + turnsHtml(model, journey, now);
}

export function roadEndHtml(model, journey, now) {
  return '<section class="road-end" aria-label="走到头了">' +
    `<div class="road-facts" id="roadFacts">${roadFactsHtml(model, journey, now)}</div>` +
    '<div class="end-talk" id="endTalk"></div>' +
    '<div class="end-cta"><button type="button" class="btn" data-contribute-other>轮到看山问你：后来呢</button>' +
    '<button type="button" class="btn quiet" data-overview>看整张图</button></div></section>';
}

/* ---------------- 整个屏 ---------------- */

export function walkContext({ journey, model, view, now, pathShown, revealed = new Set() }) {
  return { journey, model, view, now, pathShown, revealed, hidden: hiddenLit(model, view) };
}

const anchorsHtml = (entries) => entries.length > 1
  ? '<nav class="walk-anchors" aria-label="按阶段跳转">' + entries.map(({ stage }, index) =>
    (index ? '<span class="walk-sep" aria-hidden="true">·</span>' : "") +
    `<button type="button" class="walk-anchor" data-jump-stage="${stage.id}">${esc(stage.id === UNDATED ? "没提具体年份" : stage.name)}</button>`).join("") + "</nav>"
  : "";

export function walkHtml(ctx, { heading, sparseHtml = "", walkerSrc }) {
  const { model, view, pathShown } = ctx;
  const cards = placedCards(model);
  const counts = { a: cards.filter((card) => card.path === "a").length, b: cards.filter((card) => card.path === "b").length };
  const switches = model.concerns.length
    ? '<div class="walk-concerns" role="group" aria-label="在意什么"><span class="assist-label">在意什么</span>' +
      model.concerns.map(({ key, label }) => `<button type="button" role="switch" class="walk-filter-btn" data-concern="${esc(key)}" ` +
        `aria-checked="${view.concernsOn.has(key)}">${esc(label)}</button>`).join("") + "</div>"
    : "";
  const anchors = anchorsHtml(mainStages(model, ctx.journey));
  const trailheads = PATHS.map((path) => `<div class="trailhead"><i class="blaze ${path}"></i><span>${esc(pathName(model, path))}</span>` +
    `<small>${counts[path]} 段经历</small></div>`).join("");
  const tabs = PATHS.map((path) => `<button type="button" data-path="${path}" title="${esc(pathName(model, path))}" ` +
    `aria-pressed="${pathShown === path}"><i class="blaze ${path}"></i><span class="tab-name">${esc(pathName(model, path))}</span>` +
    `<small class="tab-count">${counts[path]} 段</small></button>`).join("");
  const other = pathShown === "a" ? "b" : "a";
  return '<section class="walk" id="walkScreen">' +
    `<div class="walk-head"><h1 class="display">${heading}</h1>${sparseHtml}` +
    (switches || anchors ? `<div class="walk-assist">${switches}${anchors}</div>` : "") +
    `<p class="walk-filter-note" id="concernNote" role="status">${concernNote(model, view)}</p></div>` +
    // 两条路名只在路上吸顶，走到路尽头就跟着路一起滚走
    '<div class="walk-road">' +
    `<div class="trailheads" id="trailheads" data-side="${pathShown}">${trailheads}</div>` +
    `<div class="path-tabs" role="group" aria-label="选择要看的路">${tabs}</div>` +
    `<div class="journey" id="journey" data-show="${pathShown}">` +
    '<svg class="roads" id="roads" aria-hidden="true"></svg>' +
    '<div class="trunk"><p><span class="trunk-desktop">往下滚，跟着看山走。路在这里分成两条</span>' +
    '<span class="trunk-mobile">往下滚，跟着看山走完这条路 · 点上方切换另一条</span></p></div>' +
    `<div id="stages">${stagesHtml(ctx)}</div>` +
    `<div class="walker" id="walker" aria-hidden="true"><img data-kanshan="stroll" src="${walkerSrc}" alt=""></div></div>` +
    `<div class="onward">${counts[other] ? `<button type="button" class="btn quiet mobile-switch-path" data-path="${other}">换看「${esc(pathName(model, other))}」（${counts[other]} 段）</button>` : ""}</div></div>` +
    `<div id="roadEnd">${roadEndHtml(model, ctx.journey, ctx.now)}</div>` +
    '<div class="dock" id="dock" role="dialog" aria-labelledby="dockTitle" tabindex="-1" hidden></div>' +
    '<div class="dock tour-bar" id="tourBar" role="dialog" aria-label="看山带路" tabindex="-1" hidden></div>' +
    '<button type="button" class="minimap" id="minimap" data-overview aria-label="看整张图" hidden></button></section>';
}

/* ---------------- 小地图：整棵树淡淡画着，走过的、展开过的部分上色 ---------------- */

const MINI = { width: 76, road: { a: 28, b: 48 }, out: { a: -1, b: 1 }, step: 12, top: 22, maxHeight: 230 };

export function miniMapSvg(model, journey, view, reached = new Set()) {
  const visible = visibleCards(model, view);
  const lines = [];
  const dots = [];
  let tallest = 0;
  for (const path of PATHS) {
    const order = mainStages(model, journey).flatMap((entry) => entry.lanes[path].cardIds);
    let row = 0;
    let last = { x: MINI.width / 2, row: -1.4 };
    const add = (id, on, from, at, kind) => {
      lines.push({ path, on, id, from, to: at, kind });
      dots.push({ path, on, id, at, kind });
    };
    const branch = (parentId, from, depth) => {
      for (const pinId of model.childPins.get(parentId) ?? []) {
        for (const id of byVotes(model, model.pins.get(pinId).cardIds)) {
          const at = { x: MINI.road[path] + MINI.out[path] * 9 * Math.min(depth, 2), row: row += 1 };
          add(id, visible.has(id) || view.opened.has(id), from, at, "twig");
          branch(id, at, depth + 1);
        }
      }
    };
    for (const id of order) {
      const at = { x: MINI.road[path], row: row += 1 };
      add(id, reached.has(id), last, at, "main");
      last = at;
      branch(id, at, 1);
    }
    for (const node of model.userNodes.filter((item) => item.path === path)) {
      const host = dots.find((dot) => dot.id === node.afterCardId);
      const at = { x: MINI.road[path] + MINI.out[path] * 14, row: host ? host.at.row + 0.55 : (row += 1) };
      add(`mine:${node.id}`, true, host?.at ?? last, at, "mine");
    }
    tallest = Math.max(tallest, row);
  }
  const step = Math.min(MINI.step, (MINI.maxHeight - MINI.top - 8) / Math.max(1, tallest));
  const y = (row) => Math.max(5, MINI.top + row * step).toFixed(1);
  const line = ({ path, on, id, from, to, kind }) =>
    `<path class="mm-line ${path} ${kind}${on ? " on" : ""}" data-mm="${esc(id)}" pathLength="1" ` +
    `d="M${from.x} ${y(from.row)}C${from.x} ${y((from.row + to.row) / 2)} ${to.x} ${y((from.row + to.row) / 2)} ${to.x} ${y(to.row)}"/>`;
  const dot = ({ path, on, id, at, kind }) =>
    `<circle class="mm-dot ${path} ${kind}${on ? " on" : ""}" data-mm="${esc(id)}" cx="${at.x}" cy="${y(at.row)}" r="${kind === "twig" ? 2.2 : 3}"/>`;
  const height = Math.ceil(Number(y(tallest))) + 8;
  return `<svg viewBox="0 0 ${MINI.width} ${height}" width="${MINI.width}" height="${height}" aria-hidden="true">` +
    `<circle class="mm-origin" cx="${MINI.width / 2}" cy="${y(-1.4)}" r="3.2"/>` +
    lines.map(line).join("") + dots.map(dot).join("") + "</svg>";
}
