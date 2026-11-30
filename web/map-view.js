// 岔路口地图这一屏：把 tree.js 画出来的路网接上点击、原话卡、开关、对照、整张图和现场往下长。
import { budHtml, compareHtml, esc, expandErrorHtml, personHtml, sampleHtml, youHtml } from "./cards.js";
import { saveMapPoster } from "./map-export.js";
import {
  buildModel, createRenderer, growFromLater, layoutTree, litCards, newView, otherRoadMatches, reveal
} from "./tree.js";

const NARROW = "(max-width: 760px)";
const LIMIT_CODES = ["VISITOR_LIMIT", "ZHIHU_LIMIT", "EXPAND_LIMIT", "BUSY"];

const legendHtml = (model) => {
  const aiNames = [...model.pins.values()].some((pin) => pin.labelByAI);
  const item = (cls, text) => `<li><i class="key ${cls}" aria-hidden="true"></i>${text}</li>`;
  return '<ul class="map-legend">' + item("key-later", "同一个人接着说的后来") + item("key-trail", "走到这一步的人") +
    (model.switches.length ? item("key-switch", "中途改道") : "") + item("key-bud", "还接不出下一步") +
    (aiNames ? '<li class="legend-ai">岔口名由看山归纳</li>' : "") + "</ul>";
};

export function mapScreenHtml({ journey, userNodes, view, pathShown, heading, sparseHtml, publishHref }) {
  const model = buildModel(journey, userNodes);
  const concerns = model.concerns.length
    ? '<div class="concerns" role="group" aria-label="在意什么"><span class="tools-label">在意什么</span>' +
      model.concerns.map(({ key, label }) => `<button type="button" role="switch" class="concern" data-concern="${esc(key)}" ` +
        `aria-checked="${view.concernsOn.has(key)}"><i aria-hidden="true"></i>${esc(label)}</button>`).join("") + "</div>"
    : "";
  const tabs = ["a", "b"].map((path) => `<button type="button" data-side="${path}" aria-pressed="${pathShown === path}">` +
    `<i class="blaze ${path}"></i><span>${esc(model.paths[path]?.name)}</span></button>`).join("");

  return '<section class="map" id="mapScreen">' +
    `<div class="map-head"><h1 class="display">${heading}</h1>${sparseHtml}</div>` +
    '<div class="map-tools">' + concerns +
    '<button type="button" class="btn quiet" data-overview>看整张图</button></div>' +
    '<p class="concern-note" id="concernNote" role="status"></p>' +
    `<div class="path-tabs" role="group" aria-label="选择要看的路">${tabs}</div>` +
    legendHtml(model) +
    (userNodes.length
      ? '<p class="mine-note" role="status">你的枝只在这次浏览里看得到。' +
        (publishHref ? `<a class="link" href="${esc(publishHref)}" target="_blank" rel="noopener noreferrer" data-copy-publish="1">复制草稿，去知乎发布</a>` : "") + "</p>"
      : "") +
    (model.hasTree ? "" : '<p class="notice" role="status">这段记录里没有分岔数据，画不出路网。回首页重新问一次就有了。</p>') +
    '<div class="map-stage"><p class="map-hint" id="mapHint">点图钉，看走到这一步的人</p>' +
    '<div class="tree-stage" id="treeStage"></div>' +
    '<div class="pop" id="pop" role="dialog" aria-labelledby="popTitle" tabindex="-1" hidden></div></div>' +
    `<div class="sample">${sampleHtml(model)}</div>` +
    '<div class="cta-row"><button type="button" class="btn" data-contribute-other>轮到看山问你：后来呢</button></div></section>';
}

/**
 * ctx: journey, view, userNodes(), calm(), now, side()/setSide(), api(), toast(), persist(),
 *      contribute(origin), walkerSrc(), isQuota(), replay, landing
 */
export function mountMapScreen(root, ctx) {
  const { journey, view } = ctx;
  const stage = root.querySelector("#treeStage");
  const pop = root.querySelector("#pop");
  const hint = root.querySelector("#mapHint");
  const narrow = window.matchMedia(NARROW);
  let model = buildModel(journey, ctx.userNodes());
  let spec = null; // 当前打开的卡片
  let overview = null;
  let alive = true;
  let landingTimer = 0;

  const layout = () => layoutTree(model, view, {
    width: Math.max(300, stage.clientWidth), side: narrow.matches ? ctx.side() : null
  });
  const renderer = createRenderer(stage, {
    getModel: () => model, getLayout: layout, calm: ctx.calm, onActivate, walkerSrc: ctx.walkerSrc
  });

  function draw(options) {
    if (!alive) return;
    renderer.update(options);
    if (hint) hint.hidden = view.openPins.size > 0;
    if (spec) placePop();
  }

  function rebuild() {
    model = buildModel(journey, ctx.userNodes());
  }

  const behavior = () => (ctx.calm() ? "auto" : "smooth");

  // 长出来的东西如果在屏幕外，把它带进视野
  function bringIntoView(key, ratio = 0.3) {
    const point = renderer.point(key);
    if (!point) return;
    const y = stage.getBoundingClientRect().top + point.y;
    if (y < 90 || y > window.innerHeight * 0.62) window.scrollBy({ top: y - window.innerHeight * ratio, behavior: behavior() });
  }

  /* ---------- 卡片 ---------- */
  function popContent() {
    if (spec.kind === "person") {
      return personHtml(model, spec.cardId, { now: ctx.now, focus: spec.focus, contextOpen: spec.contextOpen, concernsOn: view.concernsOn });
    }
    if (spec.kind === "bud") return budHtml(model, spec.node);
    if (spec.kind === "you") {
      const mine = model.userNodes.find((item) => item.id === spec.userId);
      return youHtml(mine, mine.publishHref);
    }
    if (spec.kind === "compare") return compareHtml(model, spec, { now: ctx.now, canSwap: spec.total > 1 });
    return expandErrorHtml(spec.message);
  }

  function placePop() {
    if (!spec || spec.kind === "compare" || narrow.matches) {
      pop.style.left = "";
      pop.style.top = "";
      return;
    }
    const point = renderer.point(spec.anchor);
    if (!point) return;
    const width = pop.offsetWidth;
    const room = stage.clientWidth;
    // 卡片放在点的旁边，不盖住它自己长出来的这根枝
    const rightSide = point.x + 56 + width <= room;
    const left = rightSide && (point.dir > 0 || point.x - 56 - width < 0) ? point.x + 56 : point.x - 56 - width;
    pop.style.left = `${Math.max(0, Math.min(room - width, left))}px`;
    pop.style.top = `${stage.offsetTop + Math.max(0, point.y - 60)}px`;
  }

  function openPop(next, { focus = true } = {}) {
    spec = next;
    pop.className = "pop pop-" + spec.kind;
    pop.innerHTML = popContent();
    pop.hidden = false;
    pop.scrollTop = 0;
    placePop();
    if (focus) pop.focus({ preventScroll: true });
    if (!narrow.matches && spec.kind !== "compare") pop.scrollIntoView({ block: "nearest", behavior: behavior() });
  }

  function closePop({ restore = false } = {}) {
    if (!spec) return;
    const { anchor, kind } = spec;
    spec = null;
    pop.hidden = true;
    pop.innerHTML = "";
    if (kind === "compare") {
      view.compare = null;
      draw({ animate: false });
    }
    if (restore) renderer.element(anchor)?.focus({ preventScroll: true });
  }

  const openPerson = (cardId, focus = "event", anchor = `person:${cardId}`) =>
    openPop({ kind: "person", cardId, focus, contextOpen: false, anchor });

  /* ---------- 对照另一条路 ---------- */
  function compare(cardId, index) {
    const matches = otherRoadMatches(model, cardId);
    if (!matches.length) return;
    const match = matches[index % matches.length];
    const mineFirst = model.cards.get(cardId).path === "a";
    const left = mineFirst ? cardId : match.cardId;
    const right = mineFirst ? match.cardId : cardId;
    closePop();
    reveal(view, model, cardId);
    reveal(view, model, match.cardId);
    view.compare = { left, right };
    draw();
    openPop({ kind: "compare", key: match.key, left, right, cardId, index, total: matches.length, anchor: `person:${cardId}` });
    // 下面要停对照面板，两个点里靠上的那个滚到屏幕顶部附近，尽量两头都露出来
    const higher = Math.min(...[left, right].map((id) => renderer.point(`person:${id}`)?.y ?? Infinity));
    if (Number.isFinite(higher)) {
      // 手机上顶栏和切换按钮占掉一截，要再靠下一点弧线才露得出来
      window.scrollBy({ top: stage.getBoundingClientRect().top + higher - (narrow.matches ? 250 : 150), behavior: behavior() });
    }
  }

  /* ---------- 走到最前沿：现场往下找 ---------- */
  async function expand(from) {
    const id = from.type === "pin" ? from.pinId : from.cardId;
    const busyKey = `${from.type}:${id}`;
    const anchor = from.type === "pin" ? `more:${id}` : `chip:${id}`;
    if (view.busy.has(busyKey)) return;
    closePop();
    view.busy.add(busyKey);
    draw({ animate: false });
    let failure = null;
    try {
      const result = await ctx.api(`/api/journeys/${encodeURIComponent(journey.id)}/expand`, { from });
      if (result?.status === "grown" && Array.isArray(result.tree?.pins)) {
        const before = new Set(model.pins.keys());
        for (const card of result.addedCards ?? []) {
          if (!journey.cards.some((item) => item.id === card.id)) journey.cards.push(card);
        }
        journey.tree = result.tree;
        rebuild();
        for (const pinId of model.pins.keys()) if (!before.has(pinId)) view.openPins.add(pinId);
        if (from.type === "later") view.openLaters.add(id);
        else view.openPins.add(id);
        ctx.persist();
        const sample = root.querySelector(".sample");
        if (sample) sample.innerHTML = sampleHtml(model);
      } else if (result?.status === "none") {
        if (from.type === "later") model.cards.get(id).laterSearch = "none";
        else {
          view.noMore.add(id);
          ctx.toast("这一步暂时没有找到更多人。");
        }
        ctx.persist();
      } else {
        failure = "地图保持原样，没有新增任何内容。可以稍后再试。";
      }
    } catch (error) {
      failure = LIMIT_CODES.includes(error.code) && error.message
        ? error.message
        : "地图保持原样，没有新增任何内容。可以稍后再试。";
    } finally {
      view.busy.delete(busyKey);
    }
    if (!alive) return;
    draw();
    if (failure) openPop({ kind: "error", message: failure, from, anchor });
  }

  function onActivate(node, element) {
    const byKeyboard = document.activeElement === element;
    if (node.type === "pin") {
      closePop();
      if (view.openPins.has(node.pinId)) view.openPins.delete(node.pinId);
      else view.openPins.add(node.pinId);
      draw();
      if (view.openPins.has(node.pinId)) bringIntoView(node.key);
      return;
    }
    if (node.type === "chip") {
      if (!growFromLater(view, model, node.cardId)) return expand({ type: "later", cardId: node.cardId });
      closePop();
      draw();
      const first = `pin:${model.childPins.get(node.cardId)[0]}`;
      if (byKeyboard) renderer.element(first)?.focus({ preventScroll: true });
      bringIntoView(first);
      return;
    }
    if (node.type === "more") return expand({ type: "pin", pinId: node.pinId });
    if (spec?.kind === "compare") closePop();
    if (node.type === "person") return openPerson(node.cardId);
    if (node.type === "later") return openPerson(node.cardId, "later", node.key);
    if (node.type === "switch") return openPerson(node.cardId, "event", node.key);
    if (node.type === "bud") return openPop({ kind: "bud", node, anchor: node.key });
    if (node.type === "you") return openPop({ kind: "you", userId: node.userId, anchor: node.key });
  }

  function contributeFrom() {
    // 记住是从哪个空心芽进来的：写完就长回那个图钉上
    const node = spec.kind === "bud" ? spec.node : null;
    const cardId = node ? node.cardId : spec.from?.type === "later" ? spec.from.cardId : null;
    const pinId = cardId ? model.pinOf.get(cardId) : spec.from?.pinId ?? null;
    const pin = pinId ? model.pins.get(pinId) : null;
    const path = pin?.path ?? node?.path;
    const card = cardId ? model.cards.get(cardId) : null;
    ctx.contribute({
      journeyId: journey.id, title: journey.title, path, pinId,
      pinLabel: pin?.label ?? "", quote: card?.later?.quote || card?.event?.quote || ""
    });
  }

  /* ---------- 在意什么 ---------- */
  function noteConcerns() {
    const note = root.querySelector("#concernNote");
    if (!note) return;
    if (!view.concernsOn.size) {
      note.textContent = "";
      return;
    }
    const lit = [...litCards(model, view.concernsOn)].map((id) => model.cards.get(id));
    const names = model.concerns.filter(({ key }) => view.concernsOn.has(key)).map(({ label }) => `「${label}」`).join("");
    if (!lit.length) {
      note.textContent = `这张图上还没有人的原话提到${names}。`;
      return;
    }
    const here = narrow.matches ? lit.filter((card) => card.path === ctx.side()).length : lit.length;
    note.textContent = `${lit.length} 个人的原话提到${names}，点亮着的点能看到那一句。` +
      (here < lit.length ? `其中 ${lit.length - here} 个在另一条路上。` : "");
  }

  function toggleConcern(button) {
    const key = button.dataset.concern;
    closePop();
    if (view.concernsOn.has(key)) view.concernsOn.delete(key);
    else {
      view.concernsOn.add(key);
      for (const cardId of litCards(model, new Set([key]))) reveal(view, model, cardId);
    }
    button.setAttribute("aria-checked", String(view.concernsOn.has(key)));
    noteConcerns();
    draw();
  }

  /* ---------- 看整张图 ---------- */
  const overviewLayout = () => layoutTree(model, { ...newView(), concernsOn: view.concernsOn }, {
    width: narrow.matches ? 760 : 1480, expandAll: true
  });

  function openOverview(trigger) {
    closePop();
    const box = document.createElement("div");
    box.className = "overview";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.setAttribute("aria-label", "整张图");
    box.innerHTML = '<div class="overview-bar"><p class="overview-roads">' +
      ["a", "b"].map((path) => `<span><i class="blaze ${path}"></i>${esc(model.paths[path]?.name)}</span>`).join("") +
      '</p><button type="button" class="btn quiet" data-poster>存成海报</button>' +
      '<button type="button" class="btn" data-overview-close>回到地图</button></div><div class="overview-art"></div>';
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
    overview = { close };
    box.querySelector("[data-overview-close]").focus();
  }

  /* ---------- 事件 ---------- */
  root.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) {
      // 点在空白处收起卡片
      if (spec && !event.target.closest("#pop, [data-key], a")) closePop();
      return;
    }
    const data = button.dataset;
    if ("popClose" in data) return closePop({ restore: true });
    if ("popContext" in data) {
      const index = [...pop.querySelectorAll("[data-pop-context]")].indexOf(button);
      spec.contextOpen = !spec.contextOpen;
      pop.innerHTML = popContent();
      pop.querySelectorAll("[data-pop-context]")[index]?.focus({ preventScroll: true });
      return;
    }
    if ("popCompare" in data) return compare(spec.cardId, 0);
    if ("popSwap" in data) return compare(spec.cardId, spec.index + 1);
    if ("popPerson" in data) return openPerson(spec.node.cardId);
    if ("popContribute" in data) return contributeFrom();
    if ("popRetry" in data) return expand(spec.from);
    if (data.concern) return toggleConcern(button);
    if ("overview" in data) return openOverview(button);
    if (data.side) {
      closePop();
      ctx.setSide(data.side);
      root.querySelectorAll("[data-side]").forEach((tab) => tab.setAttribute("aria-pressed", String(tab.dataset.side === data.side)));
      noteConcerns();
      draw({ animate: false });
    }
  });

  function onKey(event) {
    if (event.key !== "Escape") return;
    if (overview) overview.close();
    else closePop({ restore: true });
  }
  document.addEventListener("keydown", onKey);

  let lastWidth = stage.clientWidth;
  const resize = new ResizeObserver(() => {
    if (stage.clientWidth === lastWidth) return;
    lastWidth = stage.clientWidth;
    draw({ animate: false });
  });
  resize.observe(stage);
  const onNarrow = () => draw({ animate: false });
  narrow.addEventListener("change", onNarrow);

  noteConcerns();
  if (ctx.landing) {
    // 先画出没有“你”的图，再让你的那一枝当面长出来
    model = buildModel(journey, ctx.userNodes().filter((item) => item.id !== ctx.landing));
    draw({ animate: false });
    landingTimer = setTimeout(() => {
      rebuild();
      draw();
      const key = `you:${ctx.landing}`;
      bringIntoView(key, 0.45);
      renderer.element(key)?.classList.add("landing");
      ctx.toast("你的这一段长到图上了。");
    }, ctx.calm() ? 0 : 500);
  } else {
    draw({ replay: ctx.replay });
  }

  return {
    destroy() {
      alive = false;
      clearTimeout(landingTimer);
      overview?.close();
      resize.disconnect();
      narrow.removeEventListener("change", onNarrow);
      document.removeEventListener("keydown", onKey);
      renderer.destroy();
    }
  };
}
