// 路尽头的“问看山”和圆桌：往壳里一条条加内容、接点击和提交、带路时贴在屏幕底下的那条。
// 状态放在 view.talk 里（离开这一屏再回来还在）；请求没跑完时人离开了，结果照样记进去，回来就看得到。
import { esc } from "./cards.js";
import { postEvents } from "./sse.js";
import {
  askGuide, debateEndHtml, debateShellHtml, debateStatus, guideItemHtml, guideShellHtml, lookUp, newTalk, retryGuide,
  startDebate, tourBarHtml, turnHtml
} from "./talk.js";
import { placedIds } from "./walk.js";

const GUIDE_LENGTH = [2, 300];
const DOUBT_LENGTH = [1, 500];
const size = (text) => Array.from(text).length;

/**
 * ctx: journey, view, tourBar(元素), model(), calm(), kanshan(name), goTo(cardId), seek(pinId, hint),
 *      profile(), boundaryHtml(boundary, resetAttr), contribute(pinId)
 */
export function mountTalk(host, ctx) {
  const { journey, view, tourBar } = ctx;
  const talk = (view.talk ??= newTalk());
  host.innerHTML = guideShellHtml({ journey, kanshanSrc: ctx.kanshan("idle") }) +
    debateShellHtml({ journey, model: ctx.model() });
  const guideThread = host.querySelector("#guideThread");
  const debateThread = host.querySelector("#debateThread");
  const guideInput = host.querySelector("#guideInput");
  const doubtInput = host.querySelector("#doubtInput");
  guideInput.value = talk.draft.guide;
  doubtInput.value = talk.draft.doubt;

  const shown = new Map(); // 问过的每一句现在画成什么样
  let debateShown = { debate: null, turns: 0, end: false };
  let building = true;
  let batch = 0;

  const pageCtx = () => {
    const model = ctx.model();
    return { model, journey, onPage: placedIds(model), boundaryHtml: ctx.boundaryHtml };
  };
  const guideCtx = () => ({ journeyId: journey.id, profile: ctx.profile, post: postEvents, seek: ctx.seek });
  const behavior = () => (ctx.calm() ? "auto" : "smooth");
  const nodeOf = (html, tag = "div", className = "") => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.innerHTML = html;
    return node;
  };

  // 新东西出现：同一刻到的几条一条条跟出来；人要是正看着这一块的底部，就跟着往下走
  function add(parent, node) {
    const follow = !building && parent.getBoundingClientRect().bottom <= window.innerHeight + 160;
    if (!building && !ctx.calm()) {
      node.classList.add("talk-in");
      node.style.animationDelay = `${batch * 240}ms`;
      if (!batch) setTimeout(() => { batch = 0; }, 0);
      batch += 1;
    }
    parent.appendChild(node);
    if (follow) node.scrollIntoView({ block: "nearest", behavior: behavior() });
  }

  /* ---------- 问看山 ---------- */
  function syncGuide(only = null) {
    const context = pageCtx();
    for (const item of talk.guide) {
      if (only && item !== only) continue;
      const html = guideItemHtml(context, item);
      let node = guideThread.querySelector(`#guide-${item.id}`);
      if (node && shown.get(item.id) === html) continue;
      const held = Boolean(node) && node.contains(document.activeElement);
      const fresh = !node;
      if (fresh) {
        node = nodeOf(html, "div", "talk-item");
        node.id = `guide-${item.id}`;
        node.setAttribute("tabindex", "-1");
      } else {
        node.innerHTML = html;
      }
      shown.set(item.id, html);
      if (fresh) add(guideThread, node);
      else if (!building && node.getBoundingClientRect().bottom <= window.innerHeight + 160) {
        node.scrollIntoView({ block: node.getBoundingClientRect().height > window.innerHeight * 0.8 ? "start" : "nearest", behavior: behavior() });
      }
      if (held) node.focus({ preventScroll: true });
      if (item.result?.type === "tour" && !item.started && !building) {
        item.started = true;
        startTour(item);
      }
    }
    const busy = talk.guide.some((item) => item.pending);
    host.querySelector('#guideForm button[type="submit"]').disabled = busy;
  }

  /* ---------- 圆桌 ---------- */
  function syncDebate() {
    const { debate } = talk;
    if (debateShown.debate !== debate) {
      debateThread.innerHTML = "";
      debateShown = { debate, turns: 0, end: false };
      if (debate) add(debateThread, nodeOf(`<p class="talk-me">你卡在：${esc(debate.doubt)}</p>`, "div", "talk-item"));
    }
    const running = Boolean(debate?.running);
    doubtInput.disabled = running;
    host.querySelector('#debateForm button[type="submit"]').disabled = running;
    if (!debate) return;
    const context = pageCtx();
    debateThread.querySelector("#debateStatus")?.remove();
    for (; debateShown.turns < debate.turns.length; debateShown.turns += 1) {
      add(debateThread, nodeOf(turnHtml(context, debate.turns[debateShown.turns]), "div", "talk-item"));
    }
    if (debate.end && !debateShown.end) {
      debateShown.end = true;
      const end = nodeOf(debateEndHtml(context, debate.end), "div", "talk-item");
      end.setAttribute("tabindex", "-1");
      add(debateThread, end);
    }
    if (running) {
      const status = nodeOf(`<p class="talk-wait" role="status"><i aria-hidden="true"></i>${esc(debateStatus(debate))}</p>`, "div", "talk-item");
      status.id = "debateStatus";
      debateThread.appendChild(status);
    }
  }

  /* ---------- 带路 ---------- */
  function showStop() {
    const { tour } = talk;
    tourBar.innerHTML = tourBarHtml(pageCtx(), tour);
    tourBar.hidden = false;
    tourBar.parentElement.classList.add("touring");
    ctx.goTo(tour.stops[tour.at].cardId);
    tourBar.querySelector('[data-tour="next"]').focus({ preventScroll: true });
  }

  function startTour(item) {
    const { onPage } = pageCtx();
    const stops = item.result.stops.filter((stop) => onPage.has(stop.cardId));
    if (!stops.length) return;
    talk.tour = { stops, at: 0, itemId: item.id };
    showStop();
  }

  function endTour(finished) {
    const { itemId } = talk.tour ?? {};
    talk.tour = null;
    tourBar.hidden = true;
    tourBar.innerHTML = "";
    tourBar.parentElement.classList.remove("touring");
    const item = guideThread.querySelector(`#guide-${itemId}`);
    if (!item) return;
    if (finished) item.scrollIntoView({ block: "center", behavior: behavior() });
    (finished ? item : item.querySelector("[data-talk-walk]") ?? item).focus({ preventScroll: true });
  }

  function onTourClick(event) {
    const button = event.target.closest("button");
    const step = button?.dataset.tour;
    if (!step || !talk.tour) return;
    if (step === "exit") return endTour(false);
    if (step === "prev") talk.tour.at -= 1;
    else if (talk.tour.at === talk.tour.stops.length - 1) return endTour(true);
    else talk.tour.at += 1;
    showStop();
  }
  tourBar.addEventListener("click", onTourClick);

  function onKey(event) {
    if (event.key === "Escape" && talk.tour && !document.querySelector(".overview")) endTour(false);
  }
  document.addEventListener("keydown", onKey);

  /* ---------- 点击、提交、输入 ---------- */
  const complain = (id, message) => {
    const line = host.querySelector(`#${id}`);
    line.textContent = message;
    line.hidden = !message;
  };

  function onClick(event) {
    const button = event.target.closest("button");
    if (!button || !host.contains(button)) return;
    const data = button.dataset;
    if (data.talkDoubt !== undefined) {
      doubtInput.value = data.talkDoubt;
      talk.draft.doubt = data.talkDoubt;
      complain("debateError", "");
      host.querySelectorAll("[data-talk-doubt]").forEach((chip) => chip.setAttribute("aria-pressed", String(chip === button)));
      return doubtInput.focus({ preventScroll: true });
    }
    if ("talkTour" in data) return askGuide(talk, { mode: "tour" }, guideCtx());
    if (data.talkWalk) return startTour(talk.guide.find((item) => String(item.id) === data.talkWalk));
    if (data.talkMine !== undefined) return ctx.contribute(data.talkMine);
    if (data.talkReset) return (data.talkReset === "guide" ? guideInput : doubtInput).focus({ preventScroll: true });
    if (data.talkRetry === "debate") return startDebate(talk, talk.debate.doubt, guideCtx());
    if (data.talkRetry) {
      const [kind, id] = data.talkRetry.split(":");
      const item = talk.guide.find((entry) => String(entry.id) === id);
      if (!item) return;
      return kind === "seek" ? lookUp(talk, item, ctx.seek) : retryGuide(talk, item, guideCtx());
    }
  }
  host.addEventListener("click", onClick);

  function onSubmit(event) {
    event.preventDefault();
    if (event.target.id === "guideForm") {
      const question = guideInput.value.trim();
      const [least, most] = GUIDE_LENGTH;
      if (talk.guide.some((item) => item.pending)) return complain("guideError", "看山还在回上一句，等它说完再问。");
      if (size(question) < least) return complain("guideError", `先写一句想问看山的话，至少 ${least} 个字。`);
      if (size(question) > most) return complain("guideError", `问得太长了，请控制在 ${most} 字以内。`);
      complain("guideError", "");
      guideInput.value = "";
      talk.draft.guide = "";
      return askGuide(talk, { mode: "ask", question }, guideCtx());
    }
    if (event.target.id === "debateForm") {
      const doubt = doubtInput.value.trim();
      const [least, most] = DOUBT_LENGTH;
      if (talk.debate?.running) return;
      if (size(doubt) < least) return complain("debateError", "先点一个，或者自己写一两句你卡在哪。");
      if (size(doubt) > most) return complain("debateError", `写得太长了，请控制在 ${most} 字以内。`);
      complain("debateError", "");
      return startDebate(talk, doubt, guideCtx());
    }
  }
  host.addEventListener("submit", onSubmit);

  function onInput(event) {
    if (event.target === guideInput) talk.draft.guide = guideInput.value;
    else if (event.target === doubtInput) {
      talk.draft.doubt = doubtInput.value;
      host.querySelectorAll("[data-talk-doubt]").forEach((chip) => chip.setAttribute("aria-pressed", String(chip.dataset.talkDoubt === doubtInput.value)));
    }
  }
  host.addEventListener("input", onInput);

  /* ---------- 状态变了 ---------- */
  const onChange = (what) => {
    if (what.guide) syncGuide(what.guide);
    if (what.debate) syncDebate();
  };
  talk.onChange = onChange;
  syncGuide();
  syncDebate();
  if (talk.tour) {
    tourBar.innerHTML = tourBarHtml(pageCtx(), talk.tour);
    tourBar.hidden = false;
    tourBar.parentElement.classList.add("touring");
  }
  building = false;

  return {
    // 路上长出了新的人：名字有的能点了
    refresh: () => syncGuide(),
    destroy() {
      if (talk.onChange === onChange) talk.onChange = null;
      document.removeEventListener("keydown", onKey);
    }
  };
}
