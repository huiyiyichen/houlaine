// 走一遍这一屏：画路、让看山跟着滚动走、支路开合和现场往下找、对照、小地图、看整张图。
// 页面上排什么由 walk.js 决定，这里只管把它放上去、画线、接点击。
import { compareHtml, esc } from "./cards.js";
import { saveMapPoster } from "./map-export.js";
import { buildModel, createRenderer, layoutTree, otherRoadMatches } from "./tree.js";
import { mountTalk } from "./talk-view.js";
import {
  applyExpansion, closeLater, concernNote, laterState, miniMapSvg, openLater, roadFactsHtml, showCard, stagesHtml, trunkCards,
  walkContext
} from "./walk.js";

const NARROW = "(max-width: 760px)";
const LIMIT_CODES = ["VISITOR_LIMIT", "ZHIHU_LIMIT", "EXPAND_LIMIT", "BUSY"];
const EXPAND_FAILED = "这次没能往下找，页面上没有新增任何内容。可以稍后再试。";
const MINI_ROOM = 84;
const SVGNS = "http://www.w3.org/2000/svg";
// 路上和路尽头能拿到焦点、重画后要认回来的东西
const FOCUS_MARKS = ["data-later", "data-more", "data-bud", "data-compare", "data-goto", "data-gap", "data-context", "data-copy-mine",
  "data-contribute-other", "data-overview"];
const FOCUS_PARTS = ["next-busy", "walk-bud", "sign-none"];

const smooth = (t) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };

/**
 * ctx: journey, view, userNodes(), calm(), now, side(), setSide(), api(), toast(), persist(),
 *      contribute(origin), settled(outcome), isQuota?, landing
 */
export function mountWalk(root, ctx) {
  const { journey, view } = ctx;
  const narrow = window.matchMedia(NARROW);
  const journeyEl = root.querySelector("#journey");
  const art = root.querySelector("#roads");
  const stagesEl = root.querySelector("#stages");
  const walker = root.querySelector("#walker");
  const dock = root.querySelector("#dock");
  const mini = root.querySelector("#minimap");

  let model = buildModel(journey, ctx.userNodes());
  let road = null;
  let alive = true;
  let overview = null;
  let docked = null;
  let miniDrawn = "";
  let drawing = null; // 刚打开、正在描出来的支路
  let talkView = null; // 路尽头的问看山和圆桌
  const revealed = new Set();
  const timers = new Map();
  const later = (fn, ms) => {
    const id = setTimeout(() => { timers.delete(id); if (alive) fn(); }, ms);
    timers.set(id, fn);
  };
  const behavior = () => (ctx.calm() ? "auto" : "smooth");
  const find = (key) => root.querySelector(`[data-key="${CSS.escape(key)}"]`);

  function reveal(element) {
    element.classList.add("in");
    if (element.dataset.key) revealed.add(element.dataset.key);
  }

  /* ---------- 路 ---------- */
  function addPath(attrs) {
    const el = document.createElementNS(SVGNS, attrs.r ? "circle" : "path");
    for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, value);
    art.appendChild(el);
    return el;
  }

  // 元素在路这张画布上的排版位置。不用屏幕坐标：还在滑进来的卡带着位移，线会画偏
  function layoutBox(element) {
    let left = 0;
    let top = 0;
    for (let node = element; node && node !== journeyEl; node = node.offsetParent) {
      left += node.offsetLeft;
      top += node.offsetTop;
    }
    return { left, top, width: element.offsetWidth, height: element.offsetHeight };
  }

  // 支路：从卡下面的“后来呢”分出去。人到路牌、路牌到各人都是点线：换了人，不画实线。
  function drawBranch(branch, line, box) {
    const rootId = branch.dataset.branch;
    const path = branch.closest(".lane").classList.contains("a") ? "a" : "b";
    const branchLeft = layoutBox(branch).left;
    const small = box.width < 700;
    const stem = branchLeft + (small ? 4 : 12);
    const twig = branchLeft + (small ? 11 : 28);
    const bend = small ? 8 : 14;
    const grow = drawing?.root === rootId ? performance.now() - drawing.at : null;
    let order = 0;
    const stroke = (kind, d, from, to) => {
      // 点线不能设 pathLength 做长度归一化，否则短的一截点会挤成实线
      const el = addPath({ class: `br ${path} ${kind}`, d, "data-kind": kind, "data-from": from, "data-to": to });
      if (grow !== null && !ctx.calm()) {
        el.classList.add("growing");
        el.style.animationDelay = `${order * 120 - grow}ms`;
        order += 1;
      }
    };
    let bottom = null;
    let forkTop = null;
    for (const sign of branch.querySelectorAll(":scope > .branch-sign")) {
      const parentId = sign.dataset.from;
      const next = find(`card:${parentId}`)?.querySelector(".voice-next");
      if (!next) continue;
      const label = layoutBox(sign.querySelector(".way-sign"));
      const nextBox = layoutBox(next);
      const forkY = nextBox.top + Math.min(36, nextBox.height / 2);
      const signY = label.top + label.height / 2;
      let start;
      if (parentId === rootId) {
        // 第一层从主路上分出来
        const x = line.f(forkY);
        start = `M${x} ${forkY}C${x} ${forkY + 24} ${stem} ${forkY + 4} ${stem} ${forkY + 30}`;
        if (forkTop === null) forkTop = forkY;
      } else {
        // 往下接的那个人：从他自己“后来呢”的位置出发
        const x = layoutBox(next.firstElementChild).left;
        start = `M${x} ${forkY}Q${stem} ${forkY} ${stem} ${forkY + 18}`;
      }
      stroke("fork", `${start}L${stem} ${signY - bend}Q${stem} ${signY} ${Math.min(label.left, stem + bend)} ${signY}L${label.left} ${signY}`,
        `person:${parentId}`, `pin:${sign.dataset.sign}`);
      const from = label.top + label.height;
      for (const stop of branch.querySelectorAll(`:scope > .stop[data-pin="${CSS.escape(sign.dataset.sign)}"]`)) {
        const voice = layoutBox(stop.querySelector(".voice"));
        const stopBox = layoutBox(stop);
        const y = stopBox.top + 40;
        stroke("trail", `M${twig} ${from}L${twig} ${y - bend}Q${twig} ${y} ${twig + bend} ${y}L${voice.left} ${y}`,
          `pin:${sign.dataset.sign}`, `person:${stop.dataset.key.slice(5)}`);
        bottom = Math.max(bottom ?? 0, stopBox.top + stopBox.height - 30);
      }
    }
    if (forkTop !== null && bottom !== null) line.branch = { top: forkTop, bottom, x: stem };
  }

  function buildRoads() {
    if (!alive) return;
    const box = journeyEl.getBoundingClientRect();
    const W = box.width;
    const H = box.height;
    const small = W < 700;
    const T = small ? 120 : 164;
    const forkY = small ? 36 : 48;
    const A = small ? 6 : 20;
    art.innerHTML = "";
    const previous = road;
    road = { W, H, lines: {}, side: previous ? previous.side : ctx.side(), reached: previous ? previous.reached : 0, override: previous?.override ?? null };
    if (small) road.side = ctx.side();

    for (const p of ["a", "b"]) {
      const lane = [...journeyEl.querySelectorAll(`.lane.${p}`)].find((item) => item.offsetParent !== null);
      if (!lane) continue;
      const cx = lane.getBoundingClientRect().left - box.left + (small ? 26 : 44);
      const phase = p === "a" ? 0 : Math.PI;
      const f = (y) => {
        if (y <= forkY) return W / 2;
        const sway = A * Math.sin((y - T) / 150 + phase);
        if (y >= T) return cx + sway;
        const s = smooth((y - forkY) / (T - forkY));
        return W / 2 + (cx - W / 2) * s + sway * s;
      };
      let d = "";
      const length = [0];
      let px = f(0);
      let py = 0;
      let total = 0;
      for (let y = 0; y <= H; y += 6) {
        const x = f(y);
        d += `${y ? "L" : "M"}${x.toFixed(1)} ${y}`;
        if (y) { total += Math.hypot(x - px, y - py); length.push(total); }
        px = x;
        py = y;
      }
      addPath({ class: "bed", d });
      addPath({ class: "dash", d });
      const done = addPath({ class: `done ${p}`, d, "stroke-dasharray": "0 99999" });
      road.lines[p] = { f, length, done, stops: [], branch: null };
    }

    for (const branch of journeyEl.querySelectorAll(".branch")) {
      const lane = branch.closest(".lane");
      const line = road.lines[lane.classList.contains("a") ? "a" : "b"];
      if (line && lane.offsetParent !== null) drawBranch(branch, line, box);
    }

    for (const [p, line] of Object.entries(road.lines)) {
      line.stops = [...journeyEl.querySelectorAll(`.lane.${p} [data-stop]`)].filter((el) => el.offsetParent !== null).map((el) => {
        const y = el.getBoundingClientRect().top - box.top + 40;
        const circle = addPath({ class: `stop-mark ${p}${el.dataset.stop === "gap" ? " gap" : ""}`, cx: line.f(y), cy: y, r: 8 });
        return { el, y, circle };
      });
    }
    addPath({ class: "origin", cx: W / 2, cy: 0, r: 9 });
    road.reach = [...journeyEl.querySelectorAll("[data-reach]")].map((el) => ({ el, y: el.getBoundingClientRect().top - box.top + 30 }));
    if (!road.lines[road.side]) road.side = Object.keys(road.lines)[0];
    stepRoad();
  }

  // 看山所在的横坐标：走到打开的支路那一段时拐进支路里
  function walkerX(line, y) {
    const branch = line.branch;
    if (!branch || y < branch.top || y > branch.bottom) return { x: line.f(y), weight: 0 };
    const weight = Math.min(smooth((y - branch.top) / 70), smooth((branch.bottom - y) / 70));
    return { x: line.f(y) * (1 - weight) + branch.x * weight, weight };
  }

  function stepRoad() {
    if (!road || !alive) return;
    const top = journeyEl.getBoundingClientRect().top;
    let y = Math.max(0, Math.min(road.H, window.innerHeight * 0.56 - top));
    if (ctx.calm()) y = road.H;
    road.reached = Math.max(road.reached, y);
    for (const line of Object.values(road.lines)) {
      line.done.setAttribute("stroke-dasharray", `${line.length[Math.min(line.length.length - 1, Math.round(y / 6))].toFixed(1)} 99999`);
      for (const stop of line.stops) {
        if (road.reached >= stop.y && !stop.el.classList.contains("in")) reveal(stop.el);
        stop.circle.classList.toggle("on", y >= stop.y || (road.reached >= stop.y && stop.el.classList.contains("in")));
      }
    }
    for (const item of road.reach) if (road.reached >= item.y) reveal(item.el);
    // 减少动态效果：不用等看山走到，全部直接排出来，看山不出现
    if (ctx.calm()) journeyEl.querySelectorAll("[data-key]").forEach(reveal);
    if (road.override && Math.abs(window.scrollY - road.override.scrollY) > 4) road.override = null;
    const line = road.lines[road.side];
    if (line) {
      const at = road.override ? road.override.y : y;
      const { x, weight } = road.override ? { x: line.branch?.x ?? line.f(at), weight: line.branch ? 1 : 0 } : walkerX(line, at);
      walker.style.transform = `translate(${x.toFixed(1)}px,${at.toFixed(1)}px)`;
      walker.classList.toggle("in-branch", weight > 0.4);
      walker.style.display = ctx.calm() ? "none" : "";
    }
    drawMini();
  }

  function hop(change) {
    walker.classList.add("hop");
    change();
    stepRoad();
    later(() => walker.classList.remove("hop"), 560);
  }

  function faceSide(side) {
    if (!road?.lines[side]) return;
    road.side = side;
    root.querySelector("#trailheads").dataset.side = side;
  }

  /* ---------- 重排 ---------- */
  const keepInPlace = (selector) => {
    const element = selector ? root.querySelector(selector) : null;
    return element ? { selector, top: element.getBoundingClientRect().top } : null;
  };

  // 支路上新出现的东西：先出路牌，人一个个跟出来
  function revealBranches() {
    const waiting = [...stagesEl.querySelectorAll(".branch > [data-key]")].filter((el) => !el.classList.contains("in"));
    waiting.forEach((el, index) => {
      if (ctx.calm()) return reveal(el);
      revealed.add(el.dataset.key);
      later(() => find(el.dataset.key)?.classList.add("in"), 240 + index * 230);
    });
    // 重排时已经在页面上露过面的直接保持露面
    revealed.forEach((key) => { if (!find(key)) revealed.delete(key); });
  }

  // 整段重画会把焦点所在的元素换掉：先记下它是谁。同样的东西在一处有几个时，再记是第几个
  function focusMemo(areas) {
    const element = document.activeElement;
    const area = element && areas.find((item) => item.contains(element));
    if (!area) return null;
    if (element.id) return { selector: `#${CSS.escape(element.id)}`, nth: 0 };
    const holder = element.closest("[data-key]");
    const scope = holder ? `[data-key="${CSS.escape(holder.dataset.key)}"]` : `#${area.id}`;
    if (element === holder) return { selector: scope, nth: 0 };
    const mark = FOCUS_MARKS.find((name) => element.hasAttribute(name));
    const part = FOCUS_PARTS.find((name) => element.classList.contains(name));
    let tail = "";
    if (mark) tail = ` [${mark}="${CSS.escape(element.getAttribute(mark))}"]`;
    else if (element.matches("a[href]")) tail = ` a[href="${CSS.escape(element.getAttribute("href"))}"]`;
    else if (part) tail = ` .${part}`;
    const selector = scope + tail;
    return { selector, nth: Math.max(0, [...root.querySelectorAll(selector)].indexOf(element)) };
  }

  // focus：重画完把焦点放到哪（选择器）。不给就还给重画前拿着焦点的那一个
  function rerender({ anchor = null, focus = null, data = false } = {}) {
    if (!alive) return;
    const facts = root.querySelector("#roadFacts");
    // 路尽头的归纳只在数据变了时重画；下面问看山和圆桌的对话不跟着重画
    const keep = focus ? { selector: focus, nth: 0 } : focusMemo(data ? [stagesEl, facts] : [stagesEl]);
    model = buildModel(journey, ctx.userNodes());
    const context = walkContext({ journey, model, view, now: ctx.now, pathShown: ctx.side(), revealed });
    stagesEl.innerHTML = stagesHtml(context);
    if (anchor) {
      const element = root.querySelector(anchor.selector);
      if (element) window.scrollBy({ top: element.getBoundingClientRect().top - anchor.top, behavior: "instant" });
    }
    revealBranches();
    buildRoads();
    noteConcerns();
    if (data) {
      facts.innerHTML = roadFactsHtml(model, journey, ctx.now);
      countCards();
      talkView?.refresh();
    }
    if (keep) root.querySelectorAll(keep.selector)[keep.nth]?.focus({ preventScroll: true });
  }

  function countCards() {
    const ids = model.hasTree ? [...model.pinOf.keys()] : [...model.cards.keys()];
    for (const path of ["a", "b"]) {
      const count = ids.filter((id) => model.cards.get(id).path === path).length;
      const head = root.querySelectorAll(".trailhead small")[path === "a" ? 0 : 1];
      if (head) head.textContent = `${count} 段经历`;
      const tab = root.querySelector(`.path-tabs [data-path="${path}"] .tab-count`);
      if (tab) tab.textContent = `${count} 段`;
    }
  }

  function noteConcerns() {
    root.querySelector("#concernNote").innerHTML = concernNote(model, view, { side: narrow.matches ? ctx.side() : null });
  }

  function setSide(path) {
    ctx.setSide(path);
    journeyEl.dataset.show = path;
    stagesEl.querySelectorAll(".lanes").forEach((lanes) => { lanes.dataset.show = path; });
    root.querySelectorAll(".path-tabs [data-path]").forEach((tab) => tab.setAttribute("aria-pressed", String(tab.dataset.path === path)));
    const onward = root.querySelector(".mobile-switch-path");
    if (onward) {
      const other = path === "a" ? "b" : "a";
      const count = root.querySelector(`.path-tabs [data-path="${other}"] .tab-count`)?.textContent.replace(" 段", "") ?? "";
      onward.dataset.path = other;
      onward.textContent = `换看「${journey.paths?.[other]?.name ?? ""}」（${count} 段）`;
    }
    if (road) road.side = path;
    root.querySelector("#trailheads").dataset.side = path;
    noteConcerns();
    buildRoads();
  }

  /* ---------- 支路开合 ---------- */
  // 看山拐进刚打开的支路；路牌在屏幕外就带进视野
  function walkInto(cardId) {
    const sign = stagesEl.querySelector(`.branch-sign[data-from="${CSS.escape(cardId)}"]`);
    if (!sign) return;
    const label = sign.querySelector(".way-sign").getBoundingClientRect();
    if (label.top > window.innerHeight * 0.72) {
      window.scrollBy({ top: label.top - window.innerHeight * 0.5, behavior: behavior() });
      return;
    }
    hop(() => {
      faceSide(model.cards.get(cardId).path);
      road.override = { y: label.top + label.height / 2 - journeyEl.getBoundingClientRect().top, scrollY: window.scrollY };
    });
  }

  function toggleLater(cardId) {
    const state = laterState(model, view, cardId);
    const anchor = keepInPlace(`[data-key="card:${CSS.escape(cardId)}"]`);
    const focus = `.voice-next [data-later="${CSS.escape(cardId)}"]`;
    if (state === "open") {
      closeLater(view, model, cardId);
      return rerender({ anchor, focus });
    }
    openLater(view, model, cardId);
    if (state === "closed") {
      const rootId = view.open[model.cards.get(cardId).path];
      drawing = { root: rootId, at: performance.now() };
      rerender({ anchor, focus });
      return walkInto(cardId);
    }
    // 走到最前沿：现场去知乎找
    return expand({ type: "later", cardId }, anchor);
  }

  const fromId = (from) => (from.type === "pin" ? from.pinId : from.cardId);
  // 深挖的是哪一处：一块支路路牌，或某张卡下面的“后来呢”
  const spotOf = (from) => (from.type === "pin" ? `[data-sign="${CSS.escape(from.pinId)}"]` : `[data-key="card:${CSS.escape(from.cardId)}"]`);
  const inSpot = (from, tail) => `${spotOf(from)}${from.type === "pin" ? "" : " > .voice-next"} ${tail}`;

  async function expand(from, anchor) {
    const id = fromId(from);
    const key = `${from.type}:${id}`;
    if (view.busy.has(key)) return;
    view.busy.add(key);
    view.errors.delete(key);
    rerender({ anchor, focus: inSpot(from, ".next-busy") });
    const { grown, usable, failure } = await fetchExpansion(from, key);
    if (failure) view.errors.set(key, failure);
    // 请求回来时可能已经离开过这一屏：交给此刻页面上的那个画面去画
    if (!alive) return ctx.settled({ from, grown, result: usable });
    settle({ from, grown });
    if (grown && from.type === "later") walkInto(id);
  }

  // 去后端现找，结果记到旅程上。hint 是问看山时的原问题，只用来多搜一路
  async function fetchExpansion(from, key, hint) {
    let failure = "";
    let limited = false;
    let grown = false;
    let usable = null;
    try {
      const result = await ctx.api(`/api/journeys/${encodeURIComponent(journey.id)}/expand`, hint ? { from, hint } : { from });
      if (result?.status === "none" || (result?.status === "grown" && Array.isArray(result.tree?.pins))) {
        usable = result;
        grown = applyExpansion(journey, view, from, result);
        ctx.persist();
      } else {
        failure = EXPAND_FAILED;
      }
    } catch (error) {
      limited = LIMIT_CODES.includes(error.code) && Boolean(error.message);
      failure = limited ? error.message : EXPAND_FAILED;
    }
    view.busy.delete(key);
    return { grown, usable, failure, limited };
  }

  // 问看山时图上没人讲过：拿原问题去那一步现找。人还在路尽头，长出新人时别让页面跳走
  async function seek(pinId, hint) {
    const from = { type: "pin", pinId };
    const key = `pin:${pinId}`;
    if (view.busy.has(key)) return { status: "failed", message: "这一步正在找，等它找完再试。", retry: true };
    const before = new Set(journey.cards.map((card) => card.id));
    view.busy.add(key);
    view.errors.delete(key);
    rerender({ anchor: keepInPlace("#endTalk") });
    const { grown, usable, failure, limited } = await fetchExpansion(from, key, hint);
    if (alive) rerender({ anchor: keepInPlace("#endTalk"), data: grown });
    else ctx.settled({ from, grown, result: usable });
    if (failure) return { status: "failed", message: failure, retry: !limited };
    const added = journey.cards.filter((card) => !before.has(card.id)).map((card) => card.id);
    return added.length ? { status: "grown", added } : { status: "none" };
  }

  // 问看山说图上没人讲这一步：你走过的话，从这一步写起
  function talkMine(pinId) {
    const pin = model.pins.get(pinId);
    ctx.contribute(pin
      ? { journeyId: journey.id, title: journey.title, path: pin.path, pinId: pin.id, pinLabel: pin.label, afterCardId: null, stage: null }
      : null);
  }

  // 深挖有了结果，画出来
  function settle({ from, grown }) {
    // 这个画面上排着这次的等待提示，焦点还停在它上面（或已经落空）才挪；人去看别处了就不抢
    const held = document.activeElement;
    const waiting = root.querySelector(inSpot(from, ".next-busy"));
    const move = Boolean(waiting) && (held === document.body || held === waiting);
    const parent = from.type === "later" && journey.cards.find((card) => card.id === from.cardId);
    if (grown && parent) drawing = { root: view.open[parent.path], at: performance.now() };
    rerender({ anchor: keepInPlace(spotOf(from)), data: grown });
    if (!move) return;
    // 依次是：新长出的路牌、“再试一次”、空心芽、没找到更多人
    const sign = from.type === "pin" ? spotOf(from) : `.branch-sign[data-from="${CSS.escape(from.cardId)}"]`;
    const targets = [...(grown ? [sign] : []), inSpot(from, ".next-error button"), inSpot(from, ".walk-bud"),
      inSpot(from, ".sign-none"), inSpot(from, "button")];
    targets.map((selector) => root.querySelector(selector)).find(Boolean)?.focus({ preventScroll: true });
  }

  // 走回某个人那里：他在支路里就把支路开到他那儿
  function goTo(cardId) {
    const card = model.cards.get(cardId);
    if (!card) return;
    showCard(view, model, cardId);
    if (ctx.side() !== card.path) setSide(card.path);
    rerender();
    const stop = find(`card:${cardId}`);
    if (!stop) return;
    for (const el of stop.closest(".branch")?.querySelectorAll(":scope > [data-key]") ?? []) reveal(el);
    reveal(stop);
    faceSide(card.path);
    const voice = stop.querySelector(".voice");
    stop.scrollIntoView({ block: stop.getBoundingClientRect().height > window.innerHeight * 0.6 ? "start" : "center", behavior: behavior() });
    voice.focus({ preventScroll: true });
    voice.classList.add("flash");
    later(() => voice.classList.remove("flash"), 1900);
  }

  /* ---------- 对照另一条路 ---------- */
  function openDock(cardId, index, trigger) {
    const matches = otherRoadMatches(model, cardId).filter(({ key }) => view.concernsOn.has(key));
    if (!matches.length) return;
    const match = matches[index % matches.length];
    const mineFirst = model.cards.get(cardId).path === "a";
    docked = { cardId, index, trigger: trigger ?? docked?.trigger };
    dock.innerHTML = compareHtml(model, {
      key: match.key, left: mineFirst ? cardId : match.cardId, right: mineFirst ? match.cardId : cardId
    }, { now: ctx.now, canSwap: matches.length > 1 });
    dock.hidden = false;
    dock.scrollTop = 0;
    dock.focus({ preventScroll: true });
  }

  function closeDock({ restore = false } = {}) {
    if (!docked) return;
    const { cardId } = docked;
    docked = null;
    dock.hidden = true;
    dock.innerHTML = "";
    if (restore) root.querySelector(`[data-compare="${CSS.escape(cardId)}"]`)?.focus({ preventScroll: true });
  }

  /* ---------- 小地图和看整张图 ---------- */
  function drawMini() {
    const room = document.documentElement.clientWidth - journeyEl.getBoundingClientRect().right;
    const fits = !narrow.matches && room >= MINI_ROOM;
    mini.hidden = !fits || Boolean(overview);
    if (mini.hidden) return;
    const reached = new Set(trunkCards(model).a.concat(trunkCards(model).b).filter((id) => revealed.has(`card:${id}`)));
    const svg = miniMapSvg(model, journey, view, reached);
    if (svg === miniDrawn) return;
    const before = new Set([...mini.querySelectorAll(".on")].map((el) => `${el.tagName}:${el.dataset.mm}`));
    const first = !miniDrawn;
    miniDrawn = svg;
    mini.innerHTML = `${svg}<span>看整张图</span>`;
    if (first || ctx.calm()) return;
    mini.querySelectorAll(".on").forEach((el) => {
      if (!before.has(`${el.tagName}:${el.dataset.mm}`)) el.classList.add("grow");
    });
  }

  const overviewLayout = () => layoutTree(model, { concernsOn: view.concernsOn }, { width: narrow.matches ? 940 : 1480 });

  function openOverview(trigger) {
    closeDock();
    const box = document.createElement("div");
    box.className = "overview";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "整张图");
    box.innerHTML = '<div class="overview-bar"><p class="overview-roads">' +
      ["a", "b"].map((path) => `<span><i class="blaze ${path}"></i>${esc(model.paths[path]?.name)}</span>`).join("") +
      '</p><button type="button" class="btn quiet" data-poster>存成海报</button>' +
      '<button type="button" class="btn" data-overview-close>回到路上</button></div><div class="overview-art"></div>';
    document.body.appendChild(box);
    const background = [...document.body.children].filter((child) => child !== box && !child.inert && child.id !== "toast");
    background.forEach((child) => { child.inert = true; });
    const full = createRenderer(box.querySelector(".overview-art"), {
      getModel: () => model, getLayout: overviewLayout, calm: ctx.calm, plain: true
    });
    full.update({ replay: true });

    const close = () => {
      full.destroy();
      box.remove();
      background.forEach((child) => { child.inert = false; });
      overview = null;
      drawMini();
      trigger?.focus({ preventScroll: true });
    };
    box.addEventListener("click", async (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.hasAttribute("data-overview-close")) return close();
      if (button.hasAttribute("data-poster")) {
        button.disabled = true;
        // 海报用一张不带动画的副本来画，避免存到长到一半的样子
        const holder = document.createElement("div");
        holder.className = "poster-holder";
        box.appendChild(holder);
        const still = createRenderer(holder, { getModel: () => model, getLayout: overviewLayout, calm: ctx.calm, plain: true });
        still.update({ animate: false });
        try {
          await saveMapPoster(still.svg, { title: journey.title, paths: model.paths, count: model.cards.size });
          ctx.toast("海报已保存为图片");
        } catch {
          ctx.toast("图片没有生成，请再试一次。");
        } finally {
          still.destroy();
          holder.remove();
          button.disabled = false;
        }
      }
    });
    overview = { close, finish: () => full.update({ animate: false }) };
    drawMini();
    box.querySelector("[data-overview-close]").focus();
  }

  /* ---------- 点击和键盘 ---------- */
  function toggleContext(words) {
    const id = words.dataset.context;
    if (!view.context.delete(id)) view.context.add(id);
    rerender({ anchor: keepInPlace(`[data-key="card:${CSS.escape(id)}"]`), focus: `[data-context="${CSS.escape(id)}"]` });
  }

  function jumpToStage(stageId) {
    const stage = root.querySelector(`#stage-${stageId}`);
    if (!stage) return;
    if (narrow.matches && stage.dataset.only && stage.dataset.only !== ctx.side()) setSide(stage.dataset.only);
    stage.scrollIntoView({ block: "start", behavior: behavior() });
    stepRoad();
    if (!ctx.calm()) later(stepRoad, 360);
  }

  function fromCard(cardId) {
    const card = model.cards.get(cardId);
    const pin = model.pins.get(model.pinOf.get(cardId));
    ctx.contribute({
      journeyId: journey.id, title: journey.title, path: card.path, pinId: pin?.id ?? null, pinLabel: pin?.label ?? "",
      afterCardId: cardId, stage: null
    });
  }

  function onClick(event) {
    const words = event.target.closest("[data-context]");
    if (words && !event.target.closest("a, button") && !String(window.getSelection())) return toggleContext(words);
    const button = event.target.closest("button");
    if (!button) {
      if (docked && !event.target.closest("#dock")) closeDock();
      return;
    }
    const data = button.dataset;
    if (data.later) return toggleLater(data.later);
    if (data.more) return expand({ type: "pin", pinId: data.more }, keepInPlace(`[data-sign="${CSS.escape(data.more)}"]`));
    if (data.bud) return fromCard(data.bud);
    if ("contributeOther" in data) return ctx.contribute(null);
    if (data.gap) {
      const [path, stage] = data.gap.split(":");
      return ctx.contribute({
        journeyId: journey.id, title: journey.title, path, pinId: null, pinLabel: "", afterCardId: null, stage: Number(stage)
      });
    }
    if (data.goto) {
      closeDock();
      return goTo(data.goto);
    }
    if (data.compare) return openDock(data.compare, 0, button);
    if ("dockClose" in data) return closeDock({ restore: true });
    if ("dockSwap" in data) return openDock(docked.cardId, docked.index + 1);
    if (data.concern) {
      if (!view.concernsOn.delete(data.concern)) view.concernsOn.add(data.concern);
      button.setAttribute("aria-checked", String(view.concernsOn.has(data.concern)));
      ctx.persist();
      closeDock();
      return rerender();
    }
    if (data.jumpStage !== undefined) return jumpToStage(data.jumpStage);
    if (data.path) {
      setSide(data.path);
      if (narrow.matches) journeyEl.scrollIntoView({ block: "start", behavior: behavior() });
      root.querySelector(`.path-tabs [data-path="${data.path}"]`)?.focus({ preventScroll: true });
      return;
    }
    if ("overview" in data) return openOverview(button);
  }
  root.addEventListener("click", onClick);

  function onKey(event) {
    if (event.key === "Escape") {
      if (overview) overview.close();
      else closeDock({ restore: true });
      return;
    }
    const words = event.target.closest?.("[data-context]");
    if (words && root.contains(words) && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      toggleContext(words);
    }
  }
  document.addEventListener("keydown", onKey);

  const onScroll = () => stepRoad();
  window.addEventListener("scroll", onScroll, { passive: true });

  // 鼠标移到哪边，看山就跳到哪条路
  function onPointer(event) {
    if (!road || ctx.calm() || narrow.matches) return;
    const side = event.clientX < window.innerWidth / 2 ? "a" : "b";
    if (side === road.side || !road.lines[side]) return;
    hop(() => {
      faceSide(side);
      road.override = null;
    });
  }
  window.addEventListener("pointermove", onPointer, { passive: true });

  const resize = new ResizeObserver(() => {
    const box = journeyEl.getBoundingClientRect();
    if (!road || box.width !== road.W || box.height !== road.H) buildRoads();
  });
  const onResize = () => { buildRoads(); noteConcerns(); };
  window.addEventListener("resize", onResize);

  buildRoads();
  resize.observe(journeyEl);
  talkView = mountTalk(root.querySelector("#endTalk"), {
    journey, view, tourBar: root.querySelector("#tourBar"), model: () => model, calm: ctx.calm, kanshan: ctx.kanshan,
    goTo: (cardId) => { closeDock(); goTo(cardId); }, seek, contribute: talkMine, profile: ctx.profile, boundaryHtml: ctx.boundaryHtml
  });

  if (ctx.landing) {
    const node = ctx.userNodes().find((item) => item.id === ctx.landing);
    if (node) {
      if (node.afterCardId) showCard(view, model, node.afterCardId);
      if (ctx.side() !== node.path) setSide(node.path);
      rerender();
      later(() => {
        const stop = find(`mine:${node.id}`);
        if (!stop) return;
        for (const el of stop.closest(".branch")?.querySelectorAll(":scope > [data-key]") ?? []) reveal(el);
        reveal(stop);
        faceSide(node.path);
        stop.scrollIntoView({ block: "center", behavior: behavior() });
        stop.querySelector(".voice").classList.add("landing");
        ctx.toast("你的这一段长到路上了。");
      }, ctx.calm() ? 0 : 500);
    }
  }

  // 动画做到一半打开了“减少动态效果”：排着队的当场做完，正在描的线、正在长的图直接画完
  function finishNow() {
    const waiting = [...timers];
    timers.clear();
    for (const [id, fn] of waiting) {
      clearTimeout(id);
      fn();
    }
    walker.classList.remove("hop");
    drawing = null;
    overview?.finish();
    buildRoads();
  }

  return {
    // 系统的动效开关变了
    refresh: () => (ctx.calm() ? finishNow() : stepRoad()),
    settle,
    destroy() {
      alive = false;
      talkView?.destroy();
      timers.forEach((_, id) => clearTimeout(id));
      overview?.close();
      resize.disconnect();
      root.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("resize", onResize);
    }
  };
}
