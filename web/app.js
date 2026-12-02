import { esc, isArticleUrl, safeZhihuUrl, voiceHtml } from "./cards.js";
import { mountWalk } from "./walk-view.js";
import { buildModel, concernsFromAnswers, createRenderer, layoutFinding } from "./tree.js";
import { applyExpansion, newWalkView, trunkCards, walkContext, walkHtml } from "./walk.js";

(function () {
  "use strict";
  var D = null;
  var app = document.getElementById("app");
  var stepsEl = document.getElementById("steps");
  var toastEl = document.getElementById("toast");
  var STEPS = [["ask", "说处境"], ["walk", "走一遍"], ["later", "后来呢"]];
  var NOW = new Date().getFullYear();
  var SVGNS = "http://www.w3.org/2000/svg";
  // 全站唯一一处不经原话核对的引号内容：演示文案，页面上不带标记（docs/12 第二节）。
  var OPENING = {
    quote: "“我决定再考一年。”",
    lead: "一条 2021 年的回答，写到这里就停了。评论区里：",
    asks: ["蹲一个后续", "后来呢？", "答主考上了吗", "三年了，还好吗"]
  };

  var motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  var calm = motionQuery.matches;

  function kanshan(name) {
    return "assets/kanshan/" + name + (calm ? "-still" : "") + ".webp";
  }

  var state = {
    screen: "home",
    situation: "",
    qIndex: 0,
    tags: [],
    tagHistory: [],
    pathShown: "a",
    journeys: {},     // 走过的路口这次浏览里一直拿着同一份：离开再回来，长出来的人和在等的请求都对得上
    views: {},        // 每个路口走到哪了：开着哪条支路、哪些开关
    switches: {},     // 每个路口开着的开关，存进会话，刷新后照原样
    previews: {},     // 预置路口的数据：追问页要先知道回答能不能打开开关
    myNodes: {},      // 你自己长上去的枝，只在本次浏览里
    replay: false,
    landing: null,
    pinOrigin: null,  // 从哪个空心芽进来写后来的
    pinChoice: null,  // 没有来路时，正在让用户挑挂在哪一步的那个路口
    crossroads: [],
    hotCrossroad: null,
    laterStep: 0,
    live: true,
    oauthReady: false,
    quotaExhausted: false,
    ready: false,
    error: "",
    askRetryable: false,
    askBoundary: null,
    searchIssue: null,
    outline: null,
    clarifyCollapsed: false,
    clarifyInput: "",
    clarifyError: "",
    clarifyBoundary: null,
    clarifyRefined: false,
    contribution: null,
    laterLead: "",
    laterYear: "",
    laterShowUrl: false,
    laterTopicDraft: "",
    laterChoiceDraft: "",
    laterUrlDraft: "",
    laterPresetId: "",
    laterPresetChoices: null,
    trace: null,
    answers: ["", "", ""],
    draft: null,
    laterError: "",
    laterBoundary: null,
    draftBoundary: null,
    seenOpening: false,
    first: false,
    auth: {
      loaded: false,
      authenticated: false,
      expired: false,
      user: null,
      notice: "",
      tracesState: "idle",
      traces: [],
      aiRanked: false,
      scanned: null,
      tracesError: ""
    }
  };

  function makeApiError(message, code, status, risk) {
    var err = new Error(message || "这次没能接通，请稍后再试。");
    err.code = code || "NETWORK_ERROR";
    err.status = status || 0;
    if (risk) err.risk = risk;
    return err;
  }

  async function api(path, data, opts) {
    var method = (opts && opts.method) || (data === undefined ? "GET" : "POST");
    var init = { method: method, credentials: "same-origin" };
    if (data !== undefined) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(data);
    }
    var response;
    try {
      response = await fetch(path, init);
    } catch {
      throw makeApiError("网络连接断开，请稍后再试。", "NETWORK_ERROR", 0);
    }
    var text = "";
    try {
      text = await response.text();
    } catch {
      throw makeApiError("这次没能收到完整回复，请稍后再试。", "NETWORK_ERROR", response.status);
    }
    var json = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        if (!response.ok) {
          throw makeApiError(
            response.status === 429
              ? "今天问路的人太多了，先看看这几个准备好的路口。"
              : response.status >= 500
                ? "服务暂时忙不过来，请稍后再试。"
                : "这次请求没有成功，请稍后再试。",
            response.status === 429 ? "ZHIHU_LIMIT" : response.status === 401 ? "OAUTH_REQUIRED" : "HTTP_ERROR",
            response.status
          );
        }
        throw makeApiError("返回的数据格式不太对，请刷新后再试。", "BAD_RESPONSE", response.status);
      }
    }
    if (!response.ok) {
      var errObj = (json && json.error) || {};
      var fallbackMsg = response.status === 429
        ? "今天问路的人太多了，先看看这几个准备好的路口。"
        : response.status === 401
          ? "知乎登录已过期，可以重新登录，或直接不登录说一句后来。"
          : "这次没能接通，请稍后再试。";
      var fallbackCode = response.status === 401
        ? "OAUTH_REQUIRED"
        : response.status === 429
          ? "ZHIHU_LIMIT"
          : "HTTP_ERROR";
      throw makeApiError(errObj.message || fallbackMsg, errObj.code || fallbackCode, response.status, errObj.risk);
    }
    return json || {};
  }

  function chars(text, delay) {
    var safeText = String(text || "");
    return '<span class="chars" style="--d:' + (delay || 0) + 'ms"><span class="sr-only">' + esc(safeText) + "</span>" +
      Array.from(safeText).map(function (ch, i) {
        return '<span aria-hidden="true" style="--i:' + i + '">' + esc(ch) + "</span>";
      }).join("") + "</span>";
  }

  function svg(tag, attrs) {
    var el = document.createElementNS(SVGNS, tag);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }

  var toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 3200);
  }

  var cleanupHome = null;
  var finishOpening = null;
  var cancelSearch = null;
  var walkController = null;

  function endWalk() {
    if (walkController) {
      walkController.destroy();
      walkController = null;
    }
  }

  function endHome() {
    if (cleanupHome) {
      cleanupHome();
      cleanupHome = null;
    }
    finishOpening = null;
  }

  function endSearch() {
    if (cancelSearch) {
      cancelSearch();
      cancelSearch = null;
    }
  }

  var STORAGE_KEY = "houlaine_session_v3";
  var storageCache = {
    liveJourneys: {},
    liveOrder: []
  };

  function rememberLiveJourney(journey) {
    if (!journey || journey.prepared || !journey.id || !Array.isArray(journey.cards)) return;
    var id = String(journey.id);
    storageCache.liveJourneys[id] = journey;
    storageCache.liveOrder = storageCache.liveOrder.filter(function (k) { return k !== id; });
    storageCache.liveOrder.push(id);
    while (storageCache.liveOrder.length > 3) {
      var oldest = storageCache.liveOrder.shift();
      delete storageCache.liveJourneys[oldest];
    }
  }

  function buildPersistPayload() {
    Object.keys(state.views).forEach(function (id) { state.switches[id] = Array.from(state.views[id].concernsOn); });
    return {
      switches: state.switches,
      situation: state.situation || "",
      tags: Array.isArray(state.tags) ? state.tags.slice(0, 10) : [],
      pathShown: state.pathShown === "b" ? "b" : "a",
      outline: state.outline ? {
        id: state.outline.id,
        title: state.outline.title,
        situation: state.outline.situation || "",
        paths: state.outline.paths,
        questions: state.outline.questions,
        prepared: Boolean(state.outline.prepared),
        ambiguous: Boolean(state.outline.ambiguous),
        clarify: state.outline.clarify || null
      } : null,
      liveJourneys: storageCache.liveJourneys,
      liveOrder: storageCache.liveOrder
    };
  }

  function persistSession() {
    if (D && !D.prepared && D.id) rememberLiveJourney(D);
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(buildPersistPayload()));
      return;
    } catch {}
    // 存不下时只留眼前这张
    try {
      var activeId = (D && !D.prepared && D.id) ? String(D.id) : "";
      var active = storageCache.liveJourneys[activeId];
      storageCache.liveOrder = active ? [activeId] : [];
      storageCache.liveJourneys = {};
      if (active) storageCache.liveJourneys[activeId] = active;
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(buildPersistPayload()));
    } catch {}
  }

  function hydrateSession() {
    try {
      var raw = window.sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      if (typeof parsed.situation === "string") state.situation = parsed.situation;
      if (Array.isArray(parsed.tags)) state.tags = parsed.tags.filter(function (t) { return typeof t === "string" && t; }).slice(0, 10);
      if (parsed.pathShown === "a" || parsed.pathShown === "b") state.pathShown = parsed.pathShown;
      Object.entries(parsed.switches || {}).forEach(function (entry) {
        if (Array.isArray(entry[1])) state.switches[entry[0]] = entry[1].filter(function (key) { return typeof key === "string"; });
      });
      if (parsed.outline && typeof parsed.outline === "object" && parsed.outline.id && Array.isArray(parsed.outline.questions)) {
        state.outline = parsed.outline;
      }
      if (parsed.liveJourneys && typeof parsed.liveJourneys === "object") {
        var order = Array.isArray(parsed.liveOrder) ? parsed.liveOrder : Object.keys(parsed.liveJourneys);
        order.forEach(function (id) {
          var item = parsed.liveJourneys[id];
          if (item && typeof item === "object" && item.id && Array.isArray(item.cards)) {
            rememberLiveJourney(item);
          }
        });
      }
    } catch {}
  }

  function parseHashRoute(rawHash) {
    var clean = String(rawHash || "").trim();
    if (!clean || clean === "#" || clean === "#/") return { screen: "home", explicit: clean === "#/" };
    if (clean === "#later" || clean === "#/later") return { screen: "later", explicit: true };
    var liveMatch = /^#\/journey\/([a-z0-9-]+)\/(walk|map)$/i.exec(clean);
    if (liveMatch) {
      return { screen: "walk", journeyId: liveMatch[1], live: true, explicit: true };
    }
    var presetMatch = /^#\/([a-z0-9-]+)\/(ask|walk|map)$/i.exec(clean);
    if (presetMatch) {
      return { screen: presetMatch[2].toLowerCase() === "ask" ? "ask" : "walk", presetId: presetMatch[1], explicit: true };
    }
    return { screen: "home", explicit: false };
  }

  function computeHashForScreen(screen) {
    if (screen === "home") return "#/";
    if (screen === "later") return "#/later";
    if (screen === "ask" && state.outline && state.outline.prepared && state.outline.id) {
      return "#/" + encodeURIComponent(state.outline.id) + "/ask";
    }
    if (screen === "walk" && D && D.id) {
      return D.prepared
        ? "#/" + encodeURIComponent(D.id) + "/walk"
        : "#/journey/" + encodeURIComponent(D.id) + "/walk";
    }
    return null;
  }

  var lastSyncedHash = "";
  function syncRouteHash(screen, opts) {
    if (opts && opts.fromHash) {
      lastSyncedHash = window.location.hash || "";
      return;
    }
    var targetHash = computeHashForScreen(screen);
    if (!targetHash) return;
    if (screen === "home" && !window.location.hash && !(opts && opts.forceHomeHash)) return;
    if (window.location.hash === targetHash) {
      lastSyncedHash = targetHash;
      return;
    }
    try {
      var nextUrl = window.location.pathname + window.location.search + targetHash;
      if (opts && opts.replace) window.history.replaceState(null, "", nextUrl);
      else window.history.pushState(null, "", nextUrl);
      lastSyncedHash = window.location.hash || targetHash;
    } catch {}
  }

  var activeTransition;
  function go(screen, onReady, opts) {
    function swap() {
      if (state.screen === "home" && screen !== "home") endHome();
      if (state.screen === "search" && screen !== "search") endSearch();
      state.screen = screen;
      syncRouteHash(screen, opts);
      render();
      window.scrollTo(0, 0);
      app.focus({ preventScroll: true });
      if (onReady) onReady();
    }
    if (activeTransition) activeTransition.skipTransition();
    if (document.startViewTransition && !calm) {
      activeTransition = document.startViewTransition(swap);
      // 页面在后台时浏览器会取消换屏动画，内容照样换好，不用报错
      activeTransition.ready.catch(function () {});
    } else swap();
  }

  function onMotionChange(e) {
    calm = e.matches;
    if (calm && finishOpening) finishOpening();
    if (walkController) walkController.refresh();
    document.querySelectorAll("img[data-kanshan]").forEach(function (img) {
      var name = img.dataset.kanshan;
      if (name === "wave") img.src = kanshan("wave");
      else if (name === "idle") img.src = kanshan("idle");
      else if (name === "stroll") img.src = kanshan("stroll");
      else if (name === "laptop") img.src = kanshan("laptop");
    });
  }
  if (motionQuery.addEventListener) motionQuery.addEventListener("change", onMotionChange);
  else if (motionQuery.addListener) motionQuery.addListener(onMotionChange);

  var displayFontLoaded = false;
  function loadDisplayFontAsync() {
    if (displayFontLoaded) return;
    displayFontLoaded = true;
    try {
      var head = document.head;
      if (!head) return;
      var pc1 = document.createElement("link");
      pc1.rel = "preconnect";
      pc1.href = "https://fonts.googleapis.cn";
      var pc2 = document.createElement("link");
      pc2.rel = "preconnect";
      pc2.href = "https://fonts.gstatic.cn";
      pc2.crossOrigin = "anonymous";
      var sheet = document.createElement("link");
      sheet.rel = "stylesheet";
      sheet.href = "https://fonts.googleapis.cn/css2?family=Noto+Serif+SC:wght@700;900&display=swap";
      head.appendChild(pc1);
      head.appendChild(pc2);
      head.appendChild(sheet);
    } catch {}
  }

  function renderSteps() {
    var hasJourney = Boolean(D && Array.isArray(D.cards) && D.cards.length);
    var steps = state.screen === "later" && !state.contribution && !hasJourney ? STEPS.slice(2) : STEPS;
    var order = steps.map(function (s) { return s[0]; });
    var at = order.indexOf(state.screen === "search" ? "walk" : state.screen);
    stepsEl.innerHTML = at < 0 ? "" : steps.map(function (s, i) {
      var cls = i === at ? "now" : i < at ? "done" : "";
      var clickable = hasJourney && i !== at && (s[0] === "walk" || s[0] === "later");
      if (clickable) {
        return '<button type="button" class="step-btn ' + cls + '" data-step-go="' + s[0] + '">' + s[1] + "</button>";
      }
      return '<span class="' + cls + '"' + (i === at ? ' aria-current="step"' : "") + ">" + s[1] + "</span>";
    }).join("");
  }

  function readyCrossroads(excludeId) {
    var list = state.crossroads.filter(function (c) { return c.ready && c.id !== excludeId; });
    var query = (state.situation || (state.outline && state.outline.title) || (D && D.title) || "").trim();
    if (!query || list.length <= 1) return list;
    return list.slice().sort(function (a, b) {
      return scoreCrossroadMatch(b, query) - scoreCrossroadMatch(a, query);
    });
  }

  function scoreCrossroadMatch(cross, query) {
    var hay = (cross.title || "") + " " + (cross.situation || "");
    var score = 0;
    Array.from(query).forEach(function (ch) {
      if (/\p{Script=Han}/u.test(ch) && hay.includes(ch)) score++;
    });
    return score;
  }

  function renderBoundaryCard(boundary, opts) {
    if (!boundary) return "";
    var risk = boundary.risk || "";
    var titles = {
      crisis: "你现在可能正在经历很难熬的时刻",
      health: "看病和用药，别人的经历不能替代医生",
      money: "具体的投资买卖，别人的经历不能当依据",
      law: "法律纠纷怎么处理，建议先咨询专业律师"
    };
    var title = titles[risk] || "这个话题不适合参考别人的经历";
    var msg = boundary.message || "这件事涉及专业判断或人身安全，建议直接寻求专业人士或机构帮助。";
    var hasHotline = /12356|120|110|400-161-9995/.test(msg);
    var hotlineHtml = risk === "crisis" && !hasHotline
      ? '<p class="boundary-hotlines">紧急情况请立即拨打 <strong>120</strong> 或 <strong>110</strong>；需要倾诉与心理支持，可拨打全国心理援助热线 <strong>12356</strong>。</p>'
      : "";
    var resetAttr = opts && opts.resetAttr ? opts.resetAttr : "data-clear-boundary";
    var showPresets = opts && opts.showPresets && readyCrossroads().length > 0;
    return '<aside class="boundary-card" role="alert">' +
      "<h3>" + esc(title) + "</h3>" +
      "<p>" + esc(msg) + "</p>" +
      hotlineHtml +
      '<div class="boundary-actions">' +
      '<button type="button" class="link" ' + resetAttr + ">换个说法再写</button>" +
      (showPresets ? '<button type="button" class="link" data-jump-signpost>看看准备好的路口</button>' : "") +
      "</div></aside>";
  }

  var CRISIS_SHORT_RE = /自杀|轻生|自伤|自残|割腕|不想(?:再)?活|活不下去|想(?:去)?死|想解脱|一了百了|跳楼|跳江|上吊|服毒|烧炭/u;

  function isQuotaCode(code) {
    return code === "ZHIHU_LIMIT" || code === "VISITOR_LIMIT";
  }

  /* ---------- 首页 ---------- */
  function openingInnerHtml(first) {
    var asksHtml = OPENING.asks.map(function (ask, index) {
      return '<span class="' + (index === 1 ? "loud" : "") + '" style="--d:' + ((first ? 1400 : 100) + index * 150) +
        "ms;--r:" + [-3, 2, -1.5, 3][index] + 'deg">' + esc(ask) + "</span>";
    }).join("");
    return '<p class="unfinished" id="unfinished" aria-label="' + esc(OPENING.quote) + '">' + (first ? "" : esc(OPENING.quote)) + "</p>" +
      '<p class="opening-meta rise" style="--d:' + (first ? 1200 : 0) + 'ms">' + esc(OPENING.lead) + "</p>" +
      '<div class="asks" aria-hidden="true">' + asksHtml + "</div>";
  }

  function homeQuotaNote() {
    if (state.quotaExhausted) {
      return '<div class="quota-note" id="quotaNote" role="status"><p>今天问路的人太多了，先看看这几个准备好的路口。' +
        (readyCrossroads().length ? '<button type="button" class="link" data-jump-signpost>去选路口</button>' : "") +
        "</p></div>";
    }
    if (state.ready && !state.live) {
      return '<div class="quota-note" id="quotaNote" role="status"><p>实时问路暂未开放，先看看下面这几个准备好的路口。' +
        (readyCrossroads().length ? '<button type="button" class="link" data-jump-signpost>去选路口</button>' : "") +
        "</p></div>";
    }
    return '<div id="quotaNote" hidden></div>';
  }

  function homeCrossroads() {
    var hot = state.hotCrossroad;
    var hotHtml = (hot && hot.title && hot.situation)
      ? '<button type="button" class="sign ready hot-sign" style="--i:0" data-hot-cross="1">' +
        '<span class="hot-badge">今日热议</span>' + esc(hot.title) +
        '<small>知乎热榜岔路口 · 点此实时问路</small></button>'
      : "";
    var offset = hotHtml ? 1 : 0;
    var signs = state.crossroads.filter(function (c) { return c.ready; }).map(function (c, i) {
      return '<button type="button" class="sign ready" style="--i:' + (i + offset) + '" data-cross="' + esc(c.id) + '">' +
        esc(c.title) + "<small>" + c.people + " 段真实经历</small></button>";
    }).join("");
    if (hotHtml || signs) {
      return '<section class="signpost" id="signpost"><h2>选一个岔路口</h2><i class="pole" aria-hidden="true"></i>' + hotHtml + signs + "</section>";
    }
    return '<p class="also" role="status">' + (state.ready ? "路口还在准备中。" : "正在加载路口…") + "</p>";
  }

  function home() {
    var first = state.first = !state.seenOpening && !calm;
    var errHtml = "";
    if (state.error) {
      errHtml = esc(state.error) +
        (state.askRetryable ? ' <button type="button" class="link" data-retry-understand>再试一次</button>' : "");
    }
    return '<section class="hero' + (first ? " act1" : "") + '" id="hero">' +
      '<div class="opening">' + openingInnerHtml(first) + "</div>" +
      '<h1 class="display after-open"><span class="row">' + chars("站在岔路口，先问问走过的人。", 200) + "</span></h1>" +
      '<p class="lede rise" style="--d:500ms">说出你正在纠结的事。看山带你去看知乎上真的走过这两条路的人，以及他们后来怎么样了。</p>' +
      '<form class="ask-box rise" style="--d:700ms" id="askForm" novalidate>' +
      '<label for="situation">你在纠结什么？</label>' +
      '<div class="ask-row"><input id="situation" name="situation" required minlength="4" maxlength="300" autocomplete="off" placeholder="比如：我研二，材料专业，纠结读不读博" value="' + esc(state.situation) + '">' +
      '<button class="btn" type="submit">去找过来人</button></div>' +
      '<p class="notice ask-error" id="askError" role="status"' + (state.error ? "" : " hidden") + ">" + errHtml + "</p>" +
      '<div id="askBoundary">' + renderBoundaryCard(state.askBoundary, { showPresets: true }) + "</div>" +
      homeQuotaNote() +
      "</form>" +
      '<div class="fork' + (calm ? " go" : "") + '" id="fork">' +
      '<img class="guide-hero rise" style="--d:300ms" id="guideHero" data-kanshan="wave" src="' + kanshan("wave") + '" alt="刘看山在挥手">' +
      '<svg class="fork-art" id="forkArt" viewBox="0 0 1200 620" aria-hidden="true">' +
      '<path class="ghost" pathLength="1" d="M600 0V36C600 120 300 60 200 170S90 420 30 620"/>' +
      '<path class="ghost" pathLength="1" d="M600 0V36C600 120 900 60 1000 170S1110 420 1170 620"/>' +
      '<path class="pa" id="forkA" pathLength="1" d="M600 0V36C600 120 300 60 200 170S90 420 30 620"/>' +
      '<path class="pb" id="forkB" pathLength="1" d="M600 0V36C600 120 900 60 1000 170S1110 420 1170 620"/>' +
      "</svg>" +
      "</div>" +
      '<div id="homeCrossroads">' + homeCrossroads() + "</div>" +
      '<p class="also">你已经走过某条路了？<button type="button" class="link" data-go="later">回来说一句后来</button></p>' +
      "</section>";
  }

  var SKIP_EVENTS = ["wheel", "scroll", "touchstart", "keydown", "pointerdown"];

  function bindOpeningAct1(hero) {
    if (!hero) return;
    state.seenOpening = true; // 一次访问只播一次：开播就算播过
    var timers = [];
    function stop() {
      timers.forEach(function (id) { clearTimeout(id); });
      timers = [];
      SKIP_EVENTS.forEach(function (ev) { window.removeEventListener(ev, act2); });
    }
    function act2() {
      stop();
      hero.classList.remove("act1");
      var line = document.getElementById("unfinished");
      if (line) line.textContent = OPENING.quote;
    }
    finishOpening = act2;
    var prevCleanup = cleanupHome;
    cleanupHome = function () {
      stop();
      if (prevCleanup) prevCleanup();
    };
    var quote = Array.from(OPENING.quote);
    var line = document.getElementById("unfinished");
    timers.push(setTimeout(act2, 3600));
    SKIP_EVENTS.forEach(function (ev) { window.addEventListener(ev, act2, { passive: true }); });
    quote.forEach(function (_, i) {
      timers.push(setTimeout(function () {
        line.textContent = quote.slice(0, i + 1).join("");
      }, 250 + i * 90));
    });
  }

  function afterHome() {
    endHome();
    var art = document.getElementById("forkArt");
    var hero = document.getElementById("hero");
    var observer = null;

    cleanupHome = function () {
      if (observer) observer.disconnect();
    };

    if (state.first) {
      bindOpeningAct1(hero);
    }

    var fork = document.getElementById("fork");
    if (fork && !calm && window.IntersectionObserver) {
      observer = new IntersectionObserver(function (en, ob) {
        if (en[0].isIntersecting) { fork.classList.add("go"); ob.disconnect(); }
      }, { threshold: 0.15 });
      observer.observe(fork);
    } else if (fork) {
      fork.classList.add("go");
    }

    if (art) {
      [["forkA", "a", -1], ["forkB", "b", 1]].forEach(function (cfg) {
        var p = document.getElementById(cfg[0]);
        if (!p) return;
        var len = p.getTotalLength();
        [[.36, "第 1 年"], [.62, "第 3 年"], [.88, "5 年后"]].forEach(function (m, i) {
          var pt = p.getPointAtLength(len * m[0]);
          var g = svg("g", { "class": "ms", style: "--d:" + (1200 + i * 380) + "ms" });
          g.appendChild(svg("circle", { cx: pt.x, cy: pt.y, r: 9, stroke: cfg[1] === "a" ? "var(--a)" : "var(--b)" }));
          var t = svg("text", { x: pt.x - cfg[2] * 20, y: pt.y + 6, "text-anchor": cfg[2] < 0 ? "start" : "end" });
          t.textContent = m[1];
          g.appendChild(t);
          art.appendChild(g);
        });
        [.24, .47, .5, .74].forEach(function (f, i) {
          var pt = p.getPointAtLength(len * f);
          art.appendChild(svg("circle", {
            "class": "walker",
            cx: pt.x + (i % 2 ? 16 : -16) * cfg[2],
            cy: pt.y - 6,
            r: 6,
            fill: cfg[1] === "a" ? "var(--a)" : "var(--b)",
            style: "--d:" + (1700 + i * 220) + "ms"
          }));
        });
      });
    }
  }

  function refreshHomeQuota() {
    var holder = document.getElementById("quotaNote");
    if (!holder) return;
    holder.outerHTML = homeQuotaNote();
  }

  /* ---------- 追问 ---------- */
  function resetClarifyState(keepRefined) {
    state.clarifyCollapsed = false;
    state.clarifyInput = "";
    state.clarifyError = "";
    state.clarifyBoundary = null;
    if (!keepRefined) state.clarifyRefined = false;
  }

  function getClarifySuggestions(clarify) {
    if (!clarify || !Array.isArray(clarify.suggestions)) return [];
    var seen = [];
    clarify.suggestions.forEach(function (item) {
      var text = typeof item === "string" ? item.trim() : "";
      if (text && !seen.includes(text)) seen.push(text);
    });
    return seen.slice(0, 4);
  }

  function buildClarifiedSituation(base, extra) {
    var cleanBase = String(base || "").trim();
    var cleanExtra = String(extra || "").trim();
    if (!cleanBase) return Array.from(cleanExtra).slice(0, 300).join("");
    if (!cleanExtra) return Array.from(cleanBase).slice(0, 300).join("");
    if (cleanExtra.includes(cleanBase)) return Array.from(cleanExtra).slice(0, 300).join("");
    var sep = /[。！？!?，,；;]$/.test(cleanBase) ? "" : "，";
    var merged = cleanBase + sep + cleanExtra;
    if (Array.from(merged).length <= 300) return merged;
    var extraLen = Array.from(cleanExtra).length;
    var baseBudget = Math.max(0, 300 - extraLen - sep.length);
    if (baseBudget < 8) return Array.from(cleanExtra).slice(0, 300).join("");
    return Array.from(cleanBase).slice(0, baseBudget).join("") + sep + cleanExtra;
  }

  function routePairHtml(paths, prefix) {
    var nameA = paths && paths.a && paths.a.name ? String(paths.a.name).trim() : "";
    var nameB = paths && paths.b && paths.b.name ? String(paths.b.name).trim() : "";
    if (!nameA || !nameB) return "";
    return '<p class="clarify-routes">' +
      (prefix ? '<span class="clarify-routes-label">' + esc(prefix) + "</span>" : "") +
      '<span class="route-chip"><i class="route-dot a" aria-hidden="true"></i>' + esc(nameA) + "</span>" +
      '<span class="route-sep" aria-hidden="true">与</span>' +
      '<span class="route-chip"><i class="route-dot b" aria-hidden="true"></i>' + esc(nameB) + "</span>" +
      "</p>";
  }

  function renderClarifySection() {
    var outline = state.outline;
    if (!outline || state.qIndex !== 0) return "";
    var showClarify = Boolean(outline.ambiguous && outline.clarify);
    if (!showClarify) {
      if (state.clarifyRefined && outline.paths && outline.paths.a && outline.paths.b) {
        return '<div class="clarify-refined" role="status">' +
          routePairHtml(outline.paths, "已按你的补充整理为：") +
          "</div>";
      }
      return "";
    }

    var clarify = outline.clarify || {};
    var message = (typeof clarify.message === "string" && clarify.message.trim())
      ? clarify.message.trim()
      : "你的处境可以往很多方向拆，看山先按下面两条路来找。如果想更贴近你的真实纠结，可以补充一两句。";
    var placeholder = (typeof clarify.placeholder === "string" && clarify.placeholder.trim())
      ? clarify.placeholder.trim()
      : "比如：纠结哪两个具体行业、岗位或选择";
    var suggestions = getClarifySuggestions(clarify);

    if (state.clarifyCollapsed) {
      return '<div class="clarify-mini">' +
        (routePairHtml(outline.paths, "先按这两条路找：") || '<span class="clarify-routes-label">想更贴近你的处境，可以随时补充细节</span>') +
        '<button type="button" class="link clarify-toggle" id="clarifyToggle" data-toggle-clarify aria-expanded="false">展开补充</button>' +
        "</div>";
    }

    var chipsHtml = suggestions.length
      ? '<div class="clarify-suggestions" role="group" aria-label="可以直接点选的具体方向">' +
        suggestions.map(function (item, idx) {
          var active = state.clarifyInput.trim() === item;
          return '<button type="button" class="clarify-chip' + (active ? " active" : "") +
            '" data-clarify-idx="' + idx + '" aria-pressed="' + (active ? "true" : "false") + '">' +
            esc(item) + "</button>";
        }).join("") + "</div>"
      : "";

    return '<aside class="clarify-card" aria-label="可选补充细节">' +
      '<div class="clarify-head">' +
      '<p class="clarify-msg">' + esc(message) + "</p>" +
      '<button type="button" class="link clarify-toggle" id="clarifyToggle" data-toggle-clarify aria-expanded="true">收起补充</button>' +
      "</div>" +
      routePairHtml(outline.paths, "现在先按这两条路找：") +
      chipsHtml +
      '<form class="clarify-form" id="clarifyForm" novalidate>' +
      '<label class="sr-only" for="clarifyInput">补充更具体的纠结方向</label>' +
      '<div class="clarify-row">' +
      '<input id="clarifyInput" name="detail" type="text" maxlength="200" autocomplete="off" placeholder="' +
      esc(placeholder) + '" value="' + esc(state.clarifyInput) + '">' +
      '<button type="submit" class="btn quiet clarify-submit">补充一下</button>' +
      "</div>" +
      '<p class="notice clarify-error" id="clarifyError" role="status"' + (state.clarifyError ? "" : " hidden") + ">" +
      esc(state.clarifyError) + "</p>" +
      '<div id="clarifyBoundary">' + renderBoundaryCard(state.clarifyBoundary, { resetAttr: "data-clear-clarify-boundary" }) + "</div>" +
      "</form>" +
      '<p class="clarify-note">不补充也没关系，直接选下面问题就能继续</p>' +
      "</aside>";
  }

  function refreshClarifySection(focusSelector) {
    var holder = document.getElementById("clarifyArea");
    if (!holder) return;
    holder.innerHTML = renderClarifySection();
    if (focusSelector) {
      var target = holder.querySelector(focusSelector);
      if (target) target.focus({ preventScroll: true });
    }
  }

  // 只有这道题里某个回答真能打开一个开关时才这么说。实时问路的人还没找到，没法知道，就不说。
  function askNote() {
    var outline = state.outline;
    var question = outline && outline.questions && outline.questions[state.qIndex];
    var preview = outline && outline.prepared && state.previews[outline.id];
    if (!question || !preview) return "";
    var tags = question.options.map(function (option) { return option.tag; });
    return concernsFromAnswers(buildModel(preview), tags).length ? "回答会打开路上你在意的开关" : "";
  }

  function afterAsk() {
    var outline = state.outline;
    if (!outline || !outline.prepared || state.previews[outline.id]) return;
    api("/api/journeys/" + encodeURIComponent(outline.id)).then(function (journey) {
      state.previews[outline.id] = journey;
      var note = document.getElementById("askNote");
      if (note && state.outline && state.outline.id === outline.id) note.textContent = askNote();
    }, function () {});
  }

  function ask() {
    var questions = (state.outline && state.outline.questions) || [];
    var q = questions[state.qIndex];
    if (!q) return '<section class="dialog"><p class="notice">正在准备问题…</p></section>';
    var opts = q.options.map(function (o, i) {
      return '<button type="button" class="option" style="--i:' + i + '" data-opt="' + i + '">' + esc(o.label) + "</button>";
    }).join("");
    var dots = questions.map(function (_, i) { return '<i class="' + (i <= state.qIndex ? "on" : "") + '"></i>'; }).join("");
    return '<section class="dialog">' +
      '<p class="said"><span>你说：<b>' + esc(state.outline.situation || state.situation) + "</b></span>" +
      '<button type="button" class="link said-edit" data-edit-situation>修改处境</button></p>' +
      '<div id="clarifyArea">' + renderClarifySection() + "</div>" +
      '<div class="guide-line"><img data-kanshan="idle" src="' + kanshan("idle") + '" alt=""><h1 class="display">' + chars(q.ask) + "</h1></div>" +
      '<div class="options">' + opts + "</div>" +
      '<p class="dots">' + dots + '<span id="askNote">' + esc(askNote()) + "</span>" +
      (state.qIndex > 0 ? '<button type="button" class="link ask-prev" data-prev-question>上一题</button>' : "") +
      "</p>" +
      "</section>";
  }

  /* ---------- 找人：核对通过的人一个个冒到路上 ---------- */
  function nearbyButtonsHtml(excludeId) {
    var nearby = readyCrossroads(excludeId);
    if (!nearby.length) return "";
    return '<div class="nearby-list">' + nearby.map(function (c) {
      return '<button type="button" class="btn quiet" data-cross="' + esc(c.id) + '">' + esc(c.title) + "</button>";
    }).join("") + "</div>";
  }

  function searchIssuePanel(issue) {
    var nearby = nearbyButtonsHtml(state.outline && state.outline.prepared ? state.outline.id : "");
    var title = "看山这次没能把路找完";
    var desc = issue.message || "稍后再试一次，或者先看看准备好的路口。";
    var showRetry = true;

    if (issue.code === "EMPTY_RESULT") {
      title = "这个路口，知乎上写下经历的人还很少。";
      desc = "看山翻了相关内容，暂时没找到能逐字核对的亲身经历。可以换个说法再问，或先看看这些相近的路口。";
      showRetry = false;
    } else if (issue.code === "ZHIHU_AUTH") {
      title = "实时问路正在等待知乎数据连接，先看看这几个准备好的路口。";
      desc = issue.message || "下面这些路口都已提前准备好，随时能走一遍。";
      showRetry = false;
    } else if (isQuotaCode(issue.code)) {
      title = "今天问路的人太多了，先看看这几个准备好的路口。";
      desc = issue.message || "实时找人的知乎额度今天已经用完，下面这些路口都已提前准备好，随时能走一遍。";
      showRetry = false;
    }

    return '<section class="search"><div class="state-panel" role="alert">' +
      '<img data-kanshan="idle" src="' + kanshan("idle") + '" alt="">' +
      "<h2>" + esc(title) + "</h2>" +
      "<p>" + esc(desc) + "</p>" +
      nearby +
      '<div class="cta-row center">' +
      (showRetry ? '<button type="button" class="btn" data-retry-search>再试一次</button>' : "") +
      '<button type="button" class="btn' + (showRetry ? " quiet" : "") + '" data-edit-situation>' +
      (issue.code === "EMPTY_RESULT" ? "换个说法再问" : "回首页") + "</button>" +
      "</div></div></section>";
  }

  function search() {
    if (state.searchIssue) return searchIssuePanel(state.searchIssue);
    var isPrepared = Boolean(state.outline && state.outline.prepared);
    return '<section class="map is-finding" id="searchScreen">' +
      '<div class="find-head"><img class="search-guide" id="searchGuide" data-kanshan="stroll" src="' + kanshan("stroll") + '" alt="">' +
      '<h1 class="display">' + (isPrepared ? "正在打开这个路口" : "正在找走过这两条路的人") + "</h1></div>" +
      (isPrepared ? "" :
        '<p class="find-count" id="findCount" role="status"></p>' +
        '<p class="find-note"><span class="live-dot" aria-hidden="true"></span><span id="findNote" aria-live="polite">正在准备检索词</span></p>' +
        '<div class="map-stage"><div class="tree-stage" id="treeStage"></div>' +
        '<div class="pop" id="pop" role="dialog" aria-labelledby="popTitle" tabindex="-1" hidden></div></div>') +
      '<button class="btn quiet" type="button" id="searchExit" data-go="home" hidden>先看准备好的路口</button>' +
      "</section>";
  }

  function showSearchIssue(err) {
    endSearch();
    var code = (err && err.code) || "MODEL_ERROR";
    var message = (err && err.message) || (typeof err === "string" ? err : "这次没能整理完，请稍后再试。");
    if (isQuotaCode(code)) state.quotaExhausted = true;
    else if (code === "ZHIHU_AUTH") state.live = false;
    state.searchIssue = { code: code, message: message };
    render();
    app.focus({ preventScroll: true });
  }

  // 找人过程只说正在做什么，不报丢掉了多少
  var PHASE_NOTES = {
    searching: "正在知乎翻找经历",
    read: "看山正在读这批摘要",
    extracting: "看山正在读这批摘要",
    first_person: "看山正在读这批摘要",
    verifying: "正在逐条核对原话",
    context: "正在逐条核对原话",
    verified: "正在逐条核对原话",
    refilling: "人还少，换几个关键词再找一遍",
    synthesizing: "正在整理两条路上的岔口"
  };

  function afterSearch() {
    if (state.searchIssue) return;
    var outline = state.outline;
    if (!outline) return go("home");
    var note = document.getElementById("findNote");
    var countEl = document.getElementById("findCount");
    var guideImg = document.getElementById("searchGuide");
    var exit = document.getElementById("searchExit");
    var stage = document.getElementById("treeStage");
    var pop = document.getElementById("pop");
    var stream, searchTimeout, pollTimer, renderer = null;
    var active = true;
    var finished = false;
    var lastPhase = "";
    var found = [];
    var model = { cards: new Map(), pins: new Map(), pinOf: new Map(), switches: [], concerns: [], paths: outline.paths };
    var openedCard = null;

    cancelSearch = function () {
      active = false;
      if (stream) stream.close();
      clearTimeout(searchTimeout);
      clearTimeout(pollTimer);
      if (renderer) renderer.destroy();
      renderer = null;
    };

    if (outline.prepared) {
      api("/api/journeys/" + encodeURIComponent(outline.id)).then(function (preset) {
        if (active) showJourney(preset);
      }, function (error) {
        if (active) showSearchIssue(error);
      });
      return;
    }

    renderer = createRenderer(stage, {
      getModel: function () { return model; },
      getLayout: function () { return layoutFinding(found, outline.paths, { width: Math.max(300, stage.clientWidth) }); },
      calm: function () { return calm; },
      onActivate: function (node) {
        openedCard = node.cardId;
        paintFound(false);
        pop.focus({ preventScroll: true });
      }
    });
    renderer.update();

    function paintFound(contextOpen) {
      pop.className = "pop pop-found";
      pop.innerHTML = '<button type="button" class="pop-close" data-pop-close aria-label="关掉">×</button>' +
        voiceHtml(model, model.cards.get(openedCard), { now: NOW, context: contextOpen });
      pop.hidden = false;
    }

    function toggleFoundContext() {
      paintFound(pop.querySelector("[data-context]").getAttribute("aria-expanded") !== "true");
      pop.querySelector("[data-context]").focus({ preventScroll: true });
    }

    pop.addEventListener("click", function (e) {
      if (e.target.closest("[data-pop-close]")) {
        pop.hidden = true;
        renderer.element("found:" + openedCard).focus({ preventScroll: true });
      } else if (e.target.closest("[data-context]") && !e.target.closest("a")) {
        toggleFoundContext();
      }
    });
    pop.addEventListener("keydown", function (e) {
      if (e.target.closest("[data-context]") && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        toggleFoundContext();
      }
    });

    // 核对通过一个，就在它那条路上冒出一个
    function addFound(card) {
      if (!card || !card.id || !card.text || (card.path !== "a" && card.path !== "b") || model.cards.has(card.id)) return;
      model.cards.set(card.id, card);
      found.push(card);
      renderer.update();
      countEl.textContent = "已经冒出来 " + found.length + " 位过来人";
    }

    function finish(result) {
      if (!result || !Array.isArray(result.cards) || !result.cards.length) {
        return showSearchIssue({ code: "EMPTY_RESULT", message: "" });
      }
      showJourney(result);
    }

    async function start() {
      try {
        searchTimeout = setTimeout(function () {
          if (!active) return;
          if (!lastPhase) note.textContent = "还在寻找，可以先回去看看准备好的路口。";
          exit.hidden = false;
        }, 30000);

        var job = await api("/api/journeys", { outlineId: outline.id, tags: state.tags });
        if (!active) return;
        var url = "/api/journeys/" + encodeURIComponent(job.id);
        stream = new EventSource(url + "/progress");
        stream.onmessage = async function (message) {
          if (!active || finished) return;
          var event;
          try {
            event = JSON.parse(message.data);
          } catch {
            return;
          }
          if (event.phase === "failed") {
            finished = true;
            stream.close();
            clearTimeout(searchTimeout);
            showSearchIssue(event.error || { code: "MODEL_ERROR", message: "看山这次没能整理完，可以再试一次。" });
          } else if (event.phase === "ready") {
            finished = true;
            stream.close();
            clearTimeout(searchTimeout);
            try {
              var result = await api(url);
              if (!active) return;
              if (result && result.state === "failed") {
                showSearchIssue(result.error || { code: "MODEL_ERROR", message: "看山这次没能整理完，可以再试一次。" });
              } else {
                finish(result);
              }
            } catch (error) {
              if (active) showSearchIssue(error);
            }
          } else if (event.phase === "card") {
            addFound(event.card);
          } else if (PHASE_NOTES[event.phase]) {
            lastPhase = event.phase;
            note.textContent = PHASE_NOTES[event.phase];
            var pose = event.phase === "searching" || event.phase === "refilling" ? "stroll" : "laptop";
            if (guideImg.dataset.kanshan !== pose) {
              guideImg.dataset.kanshan = pose;
              guideImg.src = kanshan(pose);
            }
          }
        };
        var pollAttempts = 0;
        var pollErrors = 0;
        async function pollJourneyResult() {
          if (!active || finished) return;
          pollAttempts++;
          if (pollAttempts > 75) {
            finished = true;
            clearTimeout(searchTimeout);
            showSearchIssue({ code: "TIMEOUT", message: "看山找得有点久了，可以再试一次，或先看准备好的路口。" });
            return;
          }
          try {
            var fallback = await api(url);
            if (!active || finished) return;
            pollErrors = 0;
            if (fallback && Array.isArray(fallback.cards)) {
              finished = true;
              clearTimeout(searchTimeout);
              finish(fallback);
              return;
            }
            if (fallback && fallback.state === "failed") {
              finished = true;
              clearTimeout(searchTimeout);
              showSearchIssue(fallback.error || { code: "MODEL_ERROR", message: "看山这次没能整理完，可以再试一次。" });
              return;
            }
            if (fallback && fallback.state === "running") {
              if (!lastPhase) note.textContent = "连接抖了一下，正在继续等看山整理完…";
              pollTimer = setTimeout(pollJourneyResult, 1500);
              return;
            }
          } catch (pollErr) {
            if (!active || finished) return;
            pollErrors++;
            if (pollErr && pollErr.status === 404) {
              finished = true;
              clearTimeout(searchTimeout);
              showSearchIssue(pollErr);
              return;
            }
            if (pollErrors < 3) {
              pollTimer = setTimeout(pollJourneyResult, 1500);
              return;
            }
          }
          if (active && !finished) {
            finished = true;
            clearTimeout(searchTimeout);
            showSearchIssue({ code: "NETWORK_ERROR", message: "和看山的连接断开了，可以再试一次，或先看准备好的路口。" });
          }
        }

        stream.onerror = function () {
          if (!active || finished) return;
          stream.close();
          clearTimeout(pollTimer);
          pollJourneyResult();
        };
      } catch (error) {
        if (active) showSearchIssue(error);
      }
    }
    start();
  }

  /* ---------- 走一遍 ---------- */
  function viewFor(id) {
    if (!state.views[id]) {
      state.views[id] = newWalkView();
      (state.switches[id] || []).forEach(function (key) { state.views[id].concernsOn.add(key); });
    }
    return state.views[id];
  }

  // 人太少时照实说，并给相近的路口
  function walkBanner() {
    var coverage = D.coverage || {};
    var counts = { a: 0, b: 0 };
    D.cards.forEach(function (c) { if (c.path === "a" || c.path === "b") counts[c.path]++; });
    var singlePath = coverage.singlePath || (counts.a > 0 && counts.b === 0 ? "a" : counts.b > 0 && counts.a === 0 ? "b" : null);
    var sparse = Boolean(coverage.sparse) || (!singlePath && Math.min(counts.a, counts.b) < 2);
    if (!singlePath && !sparse) return "";
    var nearby = readyCrossroads(D.prepared ? D.id : "");
    var message = singlePath
      ? "目前只找到「" + D.paths[singlePath].name + "」的亲身经历，「" + D.paths[singlePath === "a" ? "b" : "a"].name + "」整条路暂时还是空白。"
      : "这个路口，知乎上写下经历的人还很少。可以先看看已找到的讲述，也可以去看看相近的路口。";
    return '<div class="sparse-banner" role="status"><p>' + esc(message) +
      ' <button class="link" type="button" data-go="home">看看其他路口</button></p>' +
      (nearby.length ? '<div class="choice-row">' + nearby.map(function (c) {
        return '<button type="button" class="btn quiet" data-cross="' + esc(c.id) + '">' + esc(c.title) + "</button>";
      }).join("") + "</div>" : "") + "</div>";
  }

  function walk() {
    if (!D || !Array.isArray(D.cards)) {
      return '<section class="search"><p class="notice" role="status">正在加载这个路口的经历…</p></section>';
    }
    var model = buildModel(D, state.myNodes[D.id] || []);
    var view = viewFor(D.id);
    // 刷新或换过数据以后：这个路口已经没有、或一个人都点不亮的开关丢掉。
    // 不然所有卡都变暗，页面上却没有开关能关
    view.concernsOn.forEach(function (key) {
      if (!model.concerns.some(function (c) { return c.key === key; })) view.concernsOn.delete(key);
    });
    return walkHtml(walkContext({ journey: D, model: model, view: view, now: NOW, pathShown: state.pathShown }), {
      heading: chars(D.title), sparseHtml: walkBanner(), walkerSrc: kanshan("stroll")
    });
  }

  // 问看山和圆桌带上你的处境和打开着的“在意什么”。处境就是追问页上“你说”那一行，不是这个路口就不带
  function guideProfile(journey) {
    var outline = state.outline;
    var said = outline && outline.title === journey.title ? (outline.situation || state.situation || "") : "";
    return {
      situation: Array.from(String(said)).slice(0, 500).join(""),
      concernsOn: Array.from(viewFor(journey.id).concernsOn)
    };
  }

  function afterWalk() {
    var root = document.getElementById("walkScreen");
    if (!D || !root) return;
    var journey = D;
    var landing = state.landing;
    state.landing = null;
    state.journeys[journey.id] = journey;
    walkController = mountWalk(root, {
      journey: journey,
      view: viewFor(journey.id),
      userNodes: function () { return state.myNodes[journey.id] || []; },
      calm: function () { return calm; },
      now: NOW,
      side: function () { return state.pathShown; },
      setSide: function (side) { state.pathShown = side; persistSession(); },
      api: api,
      toast: toast,
      persist: persistSession,
      kanshan: kanshan,
      profile: function () { return guideProfile(journey); },
      boundaryHtml: function (boundary, resetAttr) { return renderBoundaryCard(boundary, { resetAttr: resetAttr }); },
      // 深挖回来时发起它的那个画面已经收掉了：此刻要是还在这个路口上，结果记到眼前这一份上，让现在的画面重画
      settled: function (outcome) {
        if (!D || D.id !== journey.id) return;
        if (D !== journey && outcome.result) {
          applyExpansion(D, viewFor(D.id), outcome.from, outcome.result);
          persistSession();
        }
        if (walkController) walkController.settle(outcome);
      },
      contribute: function (origin) {
        if (!origin) return beginInterview("", false, { fromWalk: true });
        beginInterview(origin.path, true, { origin: origin });
      },
      landing: landing
    });
  }

  /* ---------- 把你写的后来长回路上 ---------- */
  // 写的是不是还是进来时那条路：岔路口名对得上，选的路名一字不差
  function onOriginRoad(origin, title, choice) {
    if (!origin || origin.title !== title) return false;
    var road = origin.journey.paths && origin.journey.paths[origin.path];
    return Boolean(road) && choice === road.name;
  }

  // 从某个人那一步进来的，出题接口要知道是哪一步。只传节点名（docs/13 4.3）：
  // 去掉引号后要有 1 到 20 个字，不然整个不带，带了接口会拒绝整个采访
  function pinFor(title, choice) {
    var origin = state.pinOrigin;
    if (!onOriginRoad(origin, title, choice)) return undefined;
    var label = String(origin.pinLabel || "").replace(/[「」『』“”"＂]/g, "").trim();
    var length = Array.from(label).length;
    return length >= 1 && length <= 20 ? { label: label } : undefined;
  }

  // 找出这段后来能长到哪个路口上。对不上任何一个就返回 null，不借别的路口顶替。
  function pinTarget() {
    if (!state.trace) return null;
    var origin = state.pinOrigin;
    // 还是那个路口：改了选的路就不自动挂回原处，让用户自己挑挂在哪
    if (origin && origin.title === state.trace.title) {
      return { journeyId: origin.journeyId, origin: onOriginRoad(origin, state.trace.title, state.trace.choice) ? origin : null };
    }
    var journeyId = state.trace.presetId || (D && D.title === state.trace.title ? D.id : "");
    return journeyId ? { journeyId: journeyId, origin: null } : null;
  }

  function draftPublishHref() {
    var recommended = state.draft && state.draft.recommendedQuestions && state.draft.recommendedQuestions[0];
    return safeZhihuUrl(state.trace && state.trace.url) || safeZhihuUrl(recommended && recommended.url) || "https://www.zhihu.com/";
  }

  // 没有来路时让用户自己挑：主路和支路上的每个岔口都可以挂
  function pinChooserHtml(journey) {
    var model = buildModel(journey);
    var pins = Array.from(model.pins.values());
    return '<div class="pin-choose" id="pinChooser" tabindex="-1"><h3>你这段经历，接在哪一步？</h3>' +
      ["a", "b"].map(function (path) {
        var name = (model.paths[path] && model.paths[path].name) || "";
        var own = pins.filter(function (pin) { return pin.path === path; });
        return '<div class="pin-choose-road"><p><i class="blaze ' + path + '"></i>' + esc(name) + "</p><div>" +
          (own.length ? own.map(function (pin) {
            return '<button type="button" class="pin-option" data-pin-pick="' + esc(pin.id) + '">' +
              '<span class="pin-name' + (pin.labelByAI ? " ai" : "") + '">' + esc(pin.label) + "</span></button>";
          }).join("") : '<button type="button" class="pin-option" data-pin-road="' + path + '">直接接在「' + esc(name) + "」这条路上</button>") +
          "</div></div>";
      }).join("") +
      (pins.some(function (pin) { return pin.labelByAI; }) ? '<p class="pin-choose-note">绿色的岔口名由看山归纳</p>' : "") +
      "</div>";
  }

  // 你的卡长在哪：有来路就接在那个人下面（或顶掉那张空白卡），挑了岔口就接在那一组最后一个人下面
  function placeFor(journey, spot) {
    var model = buildModel(journey);
    if (spot.afterCardId && model.cards.has(spot.afterCardId)) {
      return { afterCardId: spot.afterCardId, stage: null, pinId: model.pinOf.get(spot.afterCardId) || null };
    }
    var pin = spot.pinId ? model.pins.get(spot.pinId) : null;
    var lastPinId = model.trunkPins[spot.path][model.trunkPins[spot.path].length - 1] || null;
    if (pin) {
      var ordered = pin.cardIds.slice().sort(function (l, r) {
        var a = model.cards.get(l), b = model.cards.get(r);
        return (a.stage - b.stage) || ((b.votes || 0) - (a.votes || 0));
      });
      return { afterCardId: ordered[ordered.length - 1], stage: null, pinId: pin.id };
    }
    var stages = (journey.stages || []).map(function (s) { return s.id; });
    var used = trunkCards(model)[spot.path].map(function (id) { return model.cards.get(id).stage; });
    var stage = typeof spot.stage === "number" ? spot.stage
      : used.length ? Math.max.apply(null, used) : (stages.length ? stages[0] : 0);
    return { afterCardId: null, stage: stage, pinId: lastPinId };
  }

  function landOnRoad(journey, spot) {
    D = journey;
    var paragraphs = (Array.isArray(state.draft.sections) ? state.draft.sections : []).map(function (s) { return s.text; }).filter(Boolean);
    if (!paragraphs.length) paragraphs = state.answers.filter(Boolean);
    // draft 是这一次的稿子：以后点这张卡上的复制，拿到的就是它
    var mine = Object.assign({ id: "mine-" + Date.now(), path: spot.path, paragraphs: paragraphs, publishHref: draftPublishHref(),
      draft: state.draft.text }, placeFor(journey, spot));
    if (!state.myNodes[D.id]) state.myNodes[D.id] = [];
    state.myNodes[D.id].push(mine);
    state.pathShown = spot.path;
    state.landing = mine.id;
    state.pinChoice = null;
    persistSession();
    go("walk");
  }

  /* ---------- 后来呢（含知乎 OAuth 闭环 + 免登录采访） ---------- */
  function renderAuthSection() {
    var auth = state.auth;
    var noticeHtml = auth.notice
      ? '<div class="auth-notice" role="status">' + esc(auth.notice) +
        (state.oauthReady && !auth.authenticated ? '<a class="link" href="/auth/zhihu/login">重新登录</a>' : "") +
        "</div>"
      : "";

    if (!state.oauthReady) {
      return noticeHtml;
    }

    if (!auth.authenticated || !auth.user) {
      return noticeHtml +
        '<section class="oauth-panel">' +
        "<h2>从你的知乎记录里，找一条没说完的话</h2>" +
        "<p>用知乎账号登录后，看山会从你的创作和公开收藏夹里，找出超过一年没写后续的线索。记录只在当前会话读取，用完即丢，不会长期保存。</p>" +
        '<div class="cta-row"><a class="btn" href="/auth/zhihu/login">用知乎账号登录</a></div>' +
        "</section>";
    }

    var name = auth.user.fullname || "知乎用户";
    var initial = Array.from(name)[0] || "知";
    var accountHtml = '<div class="account-bar">' +
      '<div class="account-who"><span class="account-avatar" aria-hidden="true">' + esc(initial) + "</span>" +
      "<div><b>" + esc(name) + "</b>" +
      (auth.user.headline ? "<span>" + esc(auth.user.headline) + "</span>" : "<span>已连接知乎账号 · 记录用完即丢</span>") +
      "</div></div>" +
      '<button type="button" class="btn quiet" data-logout>退出登录</button></div>';

    var tracesBody = "";
    if (auth.tracesState === "loading" || auth.tracesState === "idle") {
      tracesBody = '<p class="notice" role="status">看山正在翻看你一年多前的创作和公开收藏夹…</p>';
    } else if (auth.tracesState === "error") {
      tracesBody = '<p class="notice" role="status">' + esc(auth.tracesError || "暂时没能读取到你的知乎记录，可以直接用下面的表单写一句后来。") +
        '<button type="button" class="link" data-reload-traces>重新找一次</button></p>';
    } else if (!auth.traces.length) {
      tracesBody = '<p class="notice">翻看了你一年多前的创作和公开收藏夹，暂时没找到停在半截的人生选择线索。你可以直接在下面手动填一个走过的路口。</p>';
    } else {
      var metaParts = [];
      if (auth.aiRanked) metaParts.push("线索排序由看山（AI）挑选，标题和片段均来自你的知乎原文");
      else metaParts.push("标题和片段均来自你的知乎原文");
      tracesBody = '<p class="traces-meta">' + esc(metaParts.join(" · ")) + "</p>" +
        auth.traces.map(function (t, i) {
          var safeUrl = safeZhihuUrl(t.url);
          var article = isArticleUrl(safeUrl, t.kind);
          return '<article class="trace" style="--i:' + i + '">' +
            '<span class="year">' + esc(t.year || "") + "</span>" +
            '<span class="kind">' + esc(t.sourceLabel || "你的知乎记录") + "</span>" +
            "<h3>" + esc(t.title) + "</h3>" +
            (t.excerpt ? '<p class="hook">' + esc(t.excerpt) + "</p>" : "") +
            (t.choiceHint ? '<p class="trace-hint">看山整理的当时选择（由 AI 写成）：' + esc(t.choiceHint) + "</p>" : "") +
            '<div class="trace-actions">' +
            '<button type="button" class="btn" data-pick-trace="' + i + '">回答这条的后来</button>' +
            (safeUrl ? '<a class="link" href="' + esc(safeUrl) + '" target="_blank" rel="noopener noreferrer">' +
              (article ? "看原文章" : "看原回答") + "</a>" : "") +
            "</div></article>";
        }).join("");
    }

    return noticeHtml + accountHtml +
      '<section class="traces-block"><h2>你当年停在半截的线索</h2>' + tracesBody + "</section>";
  }

  function refreshAuthSection() {
    var holder = document.getElementById("laterAuthArea");
    if (holder) holder.innerHTML = renderAuthSection();
    var wrap = document.getElementById("manualLaterWrap");
    var head = document.getElementById("manualLaterHead");
    if (wrap) wrap.classList.toggle("manual-later", Boolean(state.oauthReady));
    if (head) head.hidden = !state.oauthReady;
  }

  async function loadTraces() {
    if (!state.auth.authenticated) return;
    state.auth.tracesState = "loading";
    state.auth.tracesError = "";
    refreshAuthSection();
    try {
      var res = await api("/api/me/traces");
      state.auth.traces = Array.isArray(res.traces) ? res.traces : [];
      state.auth.aiRanked = Boolean(res.aiRanked);
      state.auth.scanned = res.scanned || null;
      state.auth.tracesState = "ready";
    } catch (error) {
      if (error.code === "OAUTH_EXPIRED" || error.code === "OAUTH_REQUIRED" || error.status === 401) {
        state.auth.authenticated = false;
        state.auth.expired = true;
        state.auth.user = null;
        state.auth.traces = [];
        state.auth.tracesState = "idle";
        state.auth.notice = error.message || "知乎登录已过期，请重新登录；也可以直接用下面不登录的方式写一段后来。";
      } else {
        state.auth.tracesState = "error";
        state.auth.tracesError = error.message || "暂时没能读取到你的知乎记录，可以直接用下面的表单写一句后来。";
      }
    }
    refreshAuthSection();
  }

  async function loadMe(opts) {
    try {
      var res = await api("/api/me");
      if (typeof res.oauthReady === "boolean") state.oauthReady = res.oauthReady;
      state.auth.loaded = true;
      if (res.authenticated && res.user) {
        state.auth.authenticated = true;
        state.auth.expired = false;
        state.auth.user = res.user;
        state.auth.notice = "";
        refreshAuthSection();
        if (opts && opts.notifyOk) toast("已用知乎账号登录");
        if ((opts && opts.fetchTraces) || state.screen === "later") {
          await loadTraces();
        }
      } else {
        state.auth.authenticated = false;
        state.auth.user = null;
        state.auth.traces = [];
        state.auth.tracesState = "idle";
        if (res.expired) {
          state.auth.expired = true;
          state.auth.notice = "知乎登录已过期，可以重新登录，或者直接用下面不登录的方式写一段后来。";
        }
        refreshAuthSection();
      }
    } catch {
      state.auth.loaded = true;
      refreshAuthSection();
    }
  }

  var LATER_PRESETS = [
    { id: "phd", label: "读博还是工作", title: "读博，还是去工作？", choices: ["读博", "去工作"] },
    { id: "city", label: "留大城市还是回老家", title: "留在大城市，还是回老家？", choices: ["留在大城市", "回到老家"] },
    { id: "exam", label: "考研再考还是先就业", title: "考研失利后，再考一次，还是先就业？", choices: ["再考一次", "先就业"] },
    { id: "", label: "留在原行业还是转行", title: "留在原行业，还是转行试试？", choices: ["留在原行业", "转行试试"] }
  ];
  var LATER_YEARS = ["2025", "2024", "2023", "2022", "2021", "更早"];

  function renderBigYearHtml(yearVal) {
    var raw = String(yearVal || "").trim();
    if (!raw) return "";
    var num = parseInt(raw, 10);
    var sub = "好几年过去了";
    if (!isNaN(num) && num >= 1990 && num <= NOW) {
      var diff = NOW - num;
      sub = diff <= 0 ? "这一年里的选择" : diff + " 年过去了";
    }
    return '<span class="big-year">' + esc(raw) + '</span><span class="big-year-sub">' + esc(sub) + "</span>";
  }

  function later() {
    var prompt = state.contribution || {};
    if (!state.trace) {
      var topicVal = state.laterTopicDraft || "";
      var choiceVal = state.laterChoiceDraft || "";
      var urlVal = state.laterUrlDraft || "";
      var showUrl = state.laterShowUrl || Boolean(urlVal);
      var ledeText = state.laterLead || "当年怎么选的？后来发生了什么？和看山聊三句，把这段事留给下一个站在路口的人。";

      var presetChipsHtml = '<div class="later-presets" role="group" aria-label="常见岔路口">' +
        LATER_PRESETS.map(function (p, i) {
          var active = topicVal.trim() === p.title;
          return '<button type="button" class="later-preset-chip' + (active ? " active" : "") +
            '" data-later-preset="' + i + '" aria-pressed="' + (active ? "true" : "false") + '">' +
            esc(p.label) + "</button>";
        }).join("") + "</div>";

      var choiceList = prompt.paths
        ? [prompt.paths.a && prompt.paths.a.name, prompt.paths.b && prompt.paths.b.name].filter(Boolean)
        : (Array.isArray(state.laterPresetChoices) ? state.laterPresetChoices : []);
      var choices = choiceList.length
        ? '<div class="choice-row">' + choiceList.map(function (cName) {
          return '<button type="button" class="btn quiet" data-later-choice="' + esc(cName) + '">' + esc(cName) + "</button>";
        }).join("") + "</div>"
        : "";

      var yearRowHtml = '<label id="laterYearLabel">大概是哪一年选的？<span>可选</span></label>' +
        '<div class="later-year-row" role="group" aria-labelledby="laterYearLabel">' +
        LATER_YEARS.map(function (yr) {
          var active = state.laterYear === yr;
          return '<button type="button" class="later-year-btn' + (active ? " active" : "") +
            '" data-later-year="' + esc(yr) + '" aria-pressed="' + (active ? "true" : "false") + '">' +
            esc(yr) + "</button>";
        }).join("") + "</div>";

      var urlFieldHtml = showUrl
        ? '<label for="publishUrl">想补写的知乎链接 <span>可选</span></label>' +
          '<input id="publishUrl" name="url" type="url" placeholder="https://www.zhihu.com/…" maxlength="1500" value="' + esc(urlVal) + '">'
        : '<p class="later-url-toggle"><button type="button" class="link" data-toggle-later-url>想补写某条旧回答？点这里贴链接</button></p>';

      var yearStampHtml = state.laterYear
        ? '<aside class="later-year-stamp" aria-label="当年选路的时间">' + renderBigYearHtml(state.laterYear) + "</aside>"
        : "";

      return '<section class="later">' +
        '<div class="guide-line"><img data-kanshan="stroll" src="' + kanshan("stroll") + '" alt=""><h1 class="display">' + chars("你也是某条路上的过来人。") + "</h1></div>" +
        '<p class="lede">' + esc(ledeText) + "</p>" +
        '<div id="laterAuthArea">' + renderAuthSection() + "</div>" +
        '<div id="laterBoundary">' + renderBoundaryCard(state.laterBoundary, { resetAttr: "data-clear-later-boundary" }) + "</div>" +
        '<div id="manualLaterWrap" class="' + (state.oauthReady ? "manual-later" : "") + '">' +
        '<h2 id="manualLaterHead"' + (state.oauthReady ? "" : " hidden") + ">或者，不用登录直接写</h2>" +
        '<div class="later-form-wrap' + (state.laterYear ? "" : " no-year") + '">' +
        '<form class="interview-form" id="interviewForm" novalidate>' +
        '<label for="topic">当时的岔路口</label>' + presetChipsHtml +
        '<input id="topic" name="topic" maxlength="150" required placeholder="比如：毕业后留在大城市，还是回老家" value="' + esc(topicVal) + '">' +
        '<label for="choice">你走了哪条路？</label>' + choices +
        '<input id="choice" name="choice" maxlength="40" required placeholder="比如：回到老家" value="' + esc(choiceVal) + '">' +
        yearRowHtml +
        urlFieldHtml +
        '<p class="notice" id="laterError" role="status"' + (state.laterError ? "" : " hidden") + ">" + esc(state.laterError) + "</p>" +
        '<button type="submit" class="btn">开始采访</button></form>' +
        yearStampHtml +
        "</div></div></section>";
    }

    var traceMeta = state.trace.trace;
    var traceExcerptHtml = traceMeta && traceMeta.excerpt
      ? '<div class="trace-quote"><b>' + esc(traceMeta.year ? "你 " + traceMeta.year + " 年留下的线索" : "当年留下的线索") + "</b>" +
        esc(traceMeta.excerpt) + "</div>"
      : "";
    var totalQs = Array.isArray(state.trace.questions) ? state.trace.questions.length : 0;
    var visibleCount = Math.min(totalQs, Math.max(1, (state.laterStep || 0) + 1));
    var qa = state.trace.questions.slice(0, visibleCount).map(function (q, i) {
      return '<div class="qa" style="--i:' + i + '"><label class="q" for="ans' + i + '">' + esc(q) + "</label>" +
        '<textarea id="ans' + i + '" data-ans="' + i + '" maxlength="2000" placeholder="用自己的话说，一两句就够">' + esc(state.answers[i]) + "</textarea></div>";
    }).join("");
    var hasMoreSteps = visibleCount < totalQs;
    var stepHintHtml = '<p class="later-step-hint">第 ' + visibleCount + " / " + totalQs + " 问" +
      (hasMoreSteps ? " · 答完这一句，看山会根据你的细节接着追问" : " · 三问已齐，随时可以整理成草稿") + "</p>";

    var draftHtml = "";
    if (state.draft) {
      var target = pinTarget();
      var pinButton = !target ? ""
        : target.origin
          ? '<button type="button" class="btn" data-pin-origin>长到刚才那条路上</button>'
          : '<button type="button" class="btn" data-pin-choose aria-expanded="' + Boolean(state.pinChoice) + '">在路上给它找个位置</button>';
      var publishHref = safeZhihuUrl(state.trace.url) || "https://www.zhihu.com/";
      var hasSourceUrl = Boolean(safeZhihuUrl(state.trace.url));
      var activeYear = (traceMeta && traceMeta.year) || state.trace.year || state.laterYear || "";
      var draftYearHtml = activeYear ? '<div class="draft-year-head">' + renderBigYearHtml(activeYear) + "</div>" : "";
      var recQuestions = (!hasSourceUrl && Array.isArray(state.draft.recommendedQuestions))
        ? state.draft.recommendedQuestions.map(function (q) {
          var href = safeZhihuUrl(q && q.url);
          var qTitle = String((q && q.title) || "").trim();
          return href && qTitle ? { title: qTitle, url: href } : null;
        }).filter(Boolean).slice(0, 3)
        : [];
      var recQuestionsHtml = recQuestions.length
        ? '<div class="draft-questions"><h3>去这些知乎问题下，写下你的「后来呢」</h3>' +
          '<p class="draft-questions-sub">点一下就会先帮你复制好草稿，直接去问题页粘贴发布。</p>' +
          '<div class="draft-q-list">' +
          recQuestions.map(function (q) {
            return '<div class="draft-q-item"><span class="draft-q-title">' + esc(q.title) + "</span>" +
              '<a class="btn quiet draft-q-btn" href="' + esc(q.url) +
              '" target="_blank" rel="noopener noreferrer" data-copy-publish="1">复制草稿并去这个问题回答</a></div>';
          }).join("") + "</div></div>"
        : "";

      draftHtml = '<div id="draft-result"><div class="draft" id="draft" tabindex="-1">' +
        draftYearHtml +
        "<h2>后来，我走了这条路</h2>" +
        state.draft.sections.map(function (section, i) {
          return "<h3>" + esc(section.heading) + '</h3><p class="mine" style="--i:' + i + '">' + esc(section.text) + "</p>";
        }).join("") +
        '<p class="legend">正文逐字保留了你的回答，<i>绿色小标题由看山（AI）添加</i>。</p></div>' +
        '<div class="cta-row">' +
        pinButton +
        '<button type="button" class="btn quiet" data-copy>复制草稿</button>' +
        '<a class="btn quiet" href="' + esc(publishHref) + '" target="_blank" rel="noopener noreferrer" data-copy-publish="1">' +
        (hasSourceUrl ? "去知乎原页发布" : "打开知乎发布") + "</a></div>" +
        (state.pinChoice ? pinChooserHtml(state.pinChoice) : "") +
        recQuestionsHtml + "</div>";
    }

    return '<section class="later">' +
      '<p class="said"><span>' + esc(state.trace.title) + "</span>" +
      (state.trace.choice ? " <b>" + esc(state.trace.choice) + "</b>" : "") + "</p>" +
      '<div class="guide-line"><img data-kanshan="laptop" src="' + kanshan("laptop") + '" alt=""><h1 class="display">聊三句，一两分钟就够。</h1></div>' +
      traceExcerptHtml +
      (state.trace.generatedByAi ? '<p class="ai-note">采访问题由看山（AI）结合你的线索动态生成</p>' : "") +
      stepHintHtml +
      '<form id="draftForm" novalidate>' + qa +
      '<div id="draftBoundary">' + renderBoundaryCard(state.draftBoundary, { resetAttr: "data-clear-draft-boundary" }) + "</div>" +
      '<div class="cta-row">' +
      (hasMoreSteps ? '<button type="button" class="btn" data-later-next>回答下一问</button>' : "") +
      '<button type="submit" class="btn' + (hasMoreSteps ? " quiet" : "") + '">整理成回答草稿</button>' +
      '<button type="button" class="btn quiet" data-new-interview>换个路口</button></div></form>' + draftHtml + "</section>";
  }

  function afterLater() {
    if (!state.trace && state.oauthReady && !state.auth.loaded) {
      loadMe({ fetchTraces: true });
    } else if (!state.trace && state.auth.authenticated && state.auth.tracesState === "idle") {
      loadTraces();
    }
  }

  var SCREENS = { home: home, ask: ask, search: search, walk: walk, later: later };
  var AFTER = { home: afterHome, ask: afterAsk, search: afterSearch, walk: afterWalk, later: afterLater };

  function render() {
    endWalk();
    endSearch();
    // 旧的 #/<id>/map 链接改写成走一遍
    if (state.screen === "walk" && /\/map$/.test(window.location.hash)) {
      window.history.replaceState(null, "", window.location.pathname + window.location.search + window.location.hash.replace(/map$/, "walk"));
      lastSyncedHash = window.location.hash;
    }
    app.innerHTML = SCREENS[state.screen]();
    renderSteps();
    if (AFTER[state.screen]) AFTER[state.screen]();
  }

  /* 首页：看山跟着鼠标轻轻歪头 */
  window.addEventListener("pointermove", function (e) {
    var g = document.getElementById("guideHero");
    if (!g || calm) return;
    var dx = (e.clientX / window.innerWidth - .5), dy = (e.clientY / window.innerHeight - .5);
    g.style.transform = "translate(" + dx * 18 + "px," + dy * 10 + "px) rotate(" + dx * 5 + "deg)";
  }, { passive: true });

  /* ---------- 事件 ---------- */
  function showJourney(result) {
    D = result;
    var view = state.views[D.id] = newWalkView();
    // 进走一遍时，追问里回答过、又能点亮人的开关先替用户打开（docs/13 4.3）。只点亮，不替他展开支路
    concernsFromAnswers(buildModel(D), state.tags).forEach(function (key) { view.concernsOn.add(key); });
    var countA = (result.cards || []).filter(function (c) { return c.path === "a"; }).length;
    var countB = (result.cards || []).filter(function (c) { return c.path === "b"; }).length;
    state.pathShown = countA === 0 && countB > 0 ? "b" : "a";
    state.searchIssue = null;
    persistSession();
    go("walk");
  }

  async function pending(control, label, request, done, failed) {
    if (!control || control.disabled) return;
    var original = control.innerHTML;
    control.disabled = true;
    control.classList.add("is-loading");
    control.setAttribute("aria-busy", "true");
    control.textContent = label;
    try {
      var result = await request();
      if (app.contains(control)) done(result);
    } catch (error) {
      if (app.contains(control)) {
        if (failed) failed(error);
        else toast(error.message || "这次没能接通，请稍后再试。");
      }
    } finally {
      control.disabled = false;
      control.classList.remove("is-loading");
      control.removeAttribute("aria-busy");
      control.innerHTML = original;
    }
  }

  function beginInterview(path, useJourney, opts) {
    var origin = opts && opts.origin;
    state.pinOrigin = origin && D ? Object.assign({ journey: D }, origin) : null;
    state.pinChoice = null;
    if (useJourney && D && path) {
      var choiceName = (D.paths && D.paths[path] && D.paths[path].name) || "";
      state.contribution = {
        title: D.title,
        paths: D.paths,
        choice: choiceName,
        presetId: D.prepared ? D.id : ""
      };
      state.laterTopicDraft = D.title || "";
      state.laterChoiceDraft = choiceName;
      state.laterPresetId = D.prepared ? D.id : "";
      state.laterPresetChoices = D.paths
        ? [D.paths.a && D.paths.a.name, D.paths.b && D.paths.b.name].filter(Boolean)
        : null;
      state.laterLead = "";
    } else {
      state.contribution = null;
      state.laterTopicDraft = "";
      state.laterChoiceDraft = "";
      state.laterPresetId = "";
      state.laterPresetChoices = null;
      state.laterLead = (opts && opts.fromWalk)
        ? "眼前这条路你还在想，但你一定也走过别的岔路口"
        : "";
    }
    state.laterYear = "";
    state.laterShowUrl = false;
    state.laterUrlDraft = "";
    state.trace = null;
    state.laterStep = 0;
    state.answers = ["", "", ""];
    state.draft = null;
    state.laterError = "";
    state.laterBoundary = null;
    state.draftBoundary = null;
    state.auth.notice = "";
    go("later");
  }

  function submitSituation(form, button) {
    if (!form || !button || button.disabled) return;
    var input = form.elements.situation;
    var message = document.getElementById("askError");
    var boundaryBox = document.getElementById("askBoundary");
    var situation = input.value.trim();
    state.situation = situation;
    state.error = "";
    state.askRetryable = false;
    state.askBoundary = null;
    if (message) {
      message.hidden = true;
      message.innerHTML = "";
    }
    if (boundaryBox) boundaryBox.innerHTML = "";

    var len = Array.from(situation).length;
    if (!len || (len < 4 && !CRISIS_SHORT_RE.test(situation))) {
      state.error = "请至少写 4 个字，说清你正在纠结的两条路。";
      if (message) {
        message.textContent = state.error;
        message.hidden = false;
      }
      input.focus();
      return;
    }
    if (len > 300) {
      state.error = "请把处境控制在 300 字以内，说清你最纠结的两条路就够了。";
      if (message) {
        message.textContent = state.error;
        message.hidden = false;
      }
      input.focus();
      return;
    }

    input.readOnly = true;
    return pending(button, "看山正在听", function () {
      return api("/api/understand", { situation: situation });
    }, function (outline) {
      state.outline = outline;
      state.qIndex = 0;
      state.tags = [];
      state.tagHistory = [];
      state.searchIssue = null;
      resetClarifyState(false);
      persistSession();
      go("ask");
    }, function (error) {
      if (error.code === "TOPIC_BOUNDARY") {
        state.askBoundary = { risk: error.risk || "", message: error.message };
        if (boundaryBox) {
          boundaryBox.innerHTML = renderBoundaryCard(state.askBoundary, { showPresets: true });
          boundaryBox.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (error.code === "ZHIHU_AUTH") {
        state.live = false;
        refreshHomeQuota();
        state.error = "实时问路正在等待知乎数据连接，先看看这几个准备好的路口。";
        if (message) {
          message.textContent = state.error;
          message.hidden = false;
        }
        return;
      }
      if (isQuotaCode(error.code)) {
        state.quotaExhausted = true;
        refreshHomeQuota();
        state.error = error.message || "今天问路的人太多了，先看看这几个准备好的路口。";
        if (message) {
          message.textContent = state.error;
          message.hidden = false;
        }
        return;
      }
      state.error = error.message || "这次没能接通，请稍后再试。";
      state.askRetryable = ["MODEL_ERROR", "MODEL_TIMEOUT", "TIMEOUT", "NETWORK_ERROR", "HTTP_ERROR"].includes(error.code);
      if (message) {
        message.innerHTML = esc(state.error) +
          (state.askRetryable ? ' <button type="button" class="link" data-retry-understand>再试一次</button>' : "");
        message.hidden = false;
      }
    }).finally(function () {
      input.readOnly = false;
    });
  }

  function submitClarify(form, button) {
    if (!form || !button || button.disabled) return;
    var input = form.elements.detail;
    var errEl = document.getElementById("clarifyError");
    var boundaryBox = document.getElementById("clarifyBoundary");
    var detail = String((input && input.value) || "").trim();
    state.clarifyInput = detail;
    state.clarifyError = "";
    state.clarifyBoundary = null;
    if (errEl) {
      errEl.hidden = true;
      errEl.textContent = "";
    }
    if (boundaryBox) boundaryBox.innerHTML = "";

    var isCrisis = CRISIS_SHORT_RE.test(detail);
    var detailCoreLen = Array.from(detail.replace(/[\s\p{P}\p{S}]/gu, "")).length;
    if (!detail || (!isCrisis && (!/\p{L}/u.test(detail) || Array.from(detail).length < 2 || detailCoreLen < 2))) {
      state.clarifyError = detail
        ? "请至少补充 2 个有效字词（比如具体行业、岗位或方向），或者直接选下面问题继续。"
        : "先写一两句你想补充的方向，或者直接点上面的建议。";
      if (errEl) {
        errEl.textContent = state.clarifyError;
        errEl.hidden = false;
      }
      if (input) input.focus();
      return;
    }

    var base = (state.outline && state.outline.situation) || state.situation || "";
    var merged = isCrisis ? detail : buildClarifiedSituation(base, detail);
    if (input) input.readOnly = true;
    return pending(button, "看山正在听", function () {
      return api("/api/understand", { situation: merged });
    }, function (outline) {
      if (state.screen !== "ask") return;
      state.situation = merged;
      state.outline = outline;
      state.qIndex = 0;
      state.tags = [];
      state.tagHistory = [];
      state.searchIssue = null;
      resetClarifyState(false);
      state.clarifyRefined = true;
      persistSession();
      render();
      app.focus({ preventScroll: true });
      toast(outline && outline.ambiguous ? "已按你的补充重新整理，也可以直接选下面问题" : "已按你的补充整理好两条路");
    }, function (error) {
      if (error.code === "TOPIC_BOUNDARY") {
        state.clarifyBoundary = { risk: error.risk || "", message: error.message };
        if (boundaryBox) {
          boundaryBox.innerHTML = renderBoundaryCard(state.clarifyBoundary, { resetAttr: "data-clear-clarify-boundary" });
          boundaryBox.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (isQuotaCode(error.code)) {
        state.quotaExhausted = true;
        state.clarifyError = "今天的实时问路次数已用完，可以直接选下面问题继续，或回首页看准备好的路口。";
      } else if (error.code === "ZHIHU_AUTH") {
        state.live = false;
        state.clarifyError = "实时问路正在等待知乎数据连接，可以直接选下面问题，或回首页看准备好的路口。";
      } else {
        state.clarifyError = error.message || "这次没能重新整理，可以直接选下面问题继续，或稍后再试。";
      }
      if (errEl) {
        errEl.textContent = state.clarifyError;
        errEl.hidden = false;
      }
    }).finally(function () {
      if (input) input.readOnly = false;
    });
  }

  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!["askForm", "clarifyForm", "interviewForm", "draftForm"].includes(form.id)) return;
    e.preventDefault();
    var button = e.submitter || form.querySelector('button[type="submit"]');
    var data = new FormData(form);

    if (form.id === "askForm") {
      return submitSituation(form, button);
    }

    if (form.id === "clarifyForm") {
      return submitClarify(form, button);
    }

    if (form.id === "interviewForm") {
      var topic = String(data.get("topic") || "").trim();
      var choice = String(data.get("choice") || "").trim();
      var rawUrl = String(data.get("url") || "").trim();
      var errEl = document.getElementById("laterError");
      var boundaryEl = document.getElementById("laterBoundary");

      state.laterTopicDraft = topic;
      state.laterChoiceDraft = choice;
      state.laterUrlDraft = rawUrl;
      state.laterError = "";
      state.laterBoundary = null;
      if (errEl) { errEl.hidden = true; errEl.textContent = ""; }
      if (boundaryEl) boundaryEl.innerHTML = "";

      if (!topic) {
        state.laterError = "请填上当时的岔路口。";
        if (errEl) { errEl.textContent = state.laterError; errEl.hidden = false; }
        form.elements.topic.focus();
        return;
      }
      if (!choice) {
        state.laterError = "请填上你最后选的那条路。";
        if (errEl) { errEl.textContent = state.laterError; errEl.hidden = false; }
        form.elements.choice.focus();
        return;
      }
      if (rawUrl && !safeZhihuUrl(rawUrl)) {
        state.laterError = "请填写知乎问题、回答或文章的完整链接（以 https:// 开头），或者先留空。";
        if (errEl) { errEl.textContent = state.laterError; errEl.hidden = false; }
        if (form.elements.url) form.elements.url.focus();
        return;
      }

      var matchedPreset = LATER_PRESETS.find(function (p) { return p.id && p.title === topic; });
      var resolvedPresetId = state.laterPresetId ||
        (matchedPreset ? matchedPreset.id : "") ||
        (D && D.prepared && D.title === topic ? D.id : "");
      var selectedYear = state.laterYear || "";

      return pending(button, "准备问题…", function () {
        return api("/api/interview", { title: topic, choice: choice, url: rawUrl, pin: pinFor(topic, choice) });
      }, function (trace) {
        state.trace = trace;
        state.laterStep = 0;
        if (state.trace && typeof state.trace === "object") {
          state.trace.presetId = resolvedPresetId;
          state.trace.year = selectedYear;
        }
        state.answers = ["", "", ""];
        state.draft = null;
        state.draftBoundary = null;
        go("later");
      }, function (error) {
        if (error.code === "TOPIC_BOUNDARY") {
          state.laterBoundary = { risk: error.risk || "", message: error.message };
          if (boundaryEl) {
            boundaryEl.innerHTML = renderBoundaryCard(state.laterBoundary, { resetAttr: "data-clear-later-boundary" });
            boundaryEl.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        state.laterError = error.message || "暂时没能准备好问题，请稍后再试。";
        if (errEl) { errEl.textContent = state.laterError; errEl.hidden = false; }
      });
    }

    var submittedAnswers = state.answers.slice();
    if (!submittedAnswers.some(function (a) { return a.trim().length > 0; })) {
      toast("先回答至少一个问题，看山才能整理草稿。");
      var firstAns = document.getElementById("ans0");
      if (firstAns) firstAns.focus();
      return;
    }
    var draftBoundaryEl = document.getElementById("draftBoundary");
    state.draftBoundary = null;
    if (draftBoundaryEl) draftBoundaryEl.innerHTML = "";

    var draftPresetId = (state.trace && state.trace.presetId) ||
      (D && D.prepared && state.trace && D.title === state.trace.title ? D.id : "");

    return pending(button, "整理草稿…", function () {
      return api("/api/draft", {
        answers: submittedAnswers,
        title: state.trace && state.trace.title,
        choice: state.trace && state.trace.choice,
        url: (state.trace && state.trace.url) || "",
        presetId: draftPresetId
      });
    }, function (draft) {
      if (state.answers.some(function (answer, i) { return answer !== submittedAnswers[i]; })) return;
      state.draft = draft;
      render();
      var result = document.getElementById("draft");
      if (result) {
        result.focus({ preventScroll: true });
        result.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
      }
    }, function (error) {
      if (error.code === "TOPIC_BOUNDARY") {
        state.draftBoundary = { risk: error.risk || "", message: error.message };
        if (draftBoundaryEl) {
          draftBoundaryEl.innerHTML = renderBoundaryCard(state.draftBoundary, { resetAttr: "data-clear-draft-boundary" });
          draftBoundaryEl.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      toast(error.message || "暂时没能整理好草稿，请再试一次。");
    });
  });

  document.addEventListener("input", function (e) {
    if (e.target.id === "topic") {
      state.laterTopicDraft = e.target.value;
      var trimmedTopic = e.target.value.trim();
      var matchedPreset = LATER_PRESETS.find(function (p) { return p.title === trimmedTopic; });
      if (matchedPreset) {
        state.laterPresetId = matchedPreset.id || "";
      } else if (state.contribution && state.contribution.title === trimmedTopic) {
        state.laterPresetId = state.contribution.presetId || "";
      } else {
        state.laterPresetId = "";
      }
      app.querySelectorAll("[data-later-preset]").forEach(function (chip) {
        var item = LATER_PRESETS[+chip.dataset.laterPreset];
        var active = Boolean(item && item.title === trimmedTopic);
        chip.classList.toggle("active", active);
        chip.setAttribute("aria-pressed", active ? "true" : "false");
      });
      return;
    }
    if (e.target.id === "choice") {
      state.laterChoiceDraft = e.target.value;
      return;
    }
    if (e.target.id === "publishUrl") {
      state.laterUrlDraft = e.target.value;
      return;
    }
    if (e.target.id === "clarifyInput") {
      state.clarifyInput = e.target.value;
      if (state.clarifyError) {
        state.clarifyError = "";
        var clarifyErr = document.getElementById("clarifyError");
        if (clarifyErr) { clarifyErr.hidden = true; clarifyErr.textContent = ""; }
      }
      var trimmed = state.clarifyInput.trim();
      var suggestions = getClarifySuggestions(state.outline && state.outline.clarify);
      app.querySelectorAll("[data-clarify-idx]").forEach(function (chip) {
        var match = suggestions[+chip.dataset.clarifyIdx] === trimmed;
        chip.classList.toggle("active", match);
        chip.setAttribute("aria-pressed", match ? "true" : "false");
      });
      return;
    }
    var index = e.target.dataset.ans;
    if (index === undefined) return;
    state.answers[+index] = e.target.value;
    if (state.draft) {
      state.draft = null;
      state.pinChoice = null;
      var dr = document.getElementById("draft-result");
      if (dr) dr.remove();
    }
  });

  document.addEventListener("click", function (e) {
    // 路上“你”卡的复制拿那张卡自己的稿子；写作页上的拿眼前这份
    var copyMine = e.target.closest("[data-copy-mine]");
    var publishText = "";
    if (copyMine) {
      publishText = [].concat.apply([], Object.values(state.myNodes))
        .find(function (node) { return node.id === copyMine.dataset.copyMine; }).draft;
    } else if (e.target.closest("[data-copy-publish]") && state.draft) {
      publishText = state.draft.text;
    }
    if (publishText) {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(publishText).then(function () {
          toast("草稿已复制，去知乎粘贴就能发");
        }, function () {
          toast("请先点「复制草稿」或选中草稿文字手动复制");
        });
      } else {
        toast("请先点「复制草稿」或选中草稿文字手动复制");
      }
      return;
    }

    var t = e.target.closest("button");
    if (!t || t.disabled) return;
    var d = t.dataset;

    if (d.stepGo) {
      if (d.stepGo === "later") {
        return beginInterview("", false, { fromWalk: state.screen === "walk" });
      }
      if (d.stepGo === "walk" && D && Array.isArray(D.cards) && D.cards.length) {
        return go(d.stepGo);
      }
      return;
    }

    if (d.go === "later") return beginInterview("", false);
    if (d.go) {
      if (d.go === "home") {
        state.searchIssue = null;
      }
      return go(d.go);
    }

    if ("prevQuestion" in d) {
      if (state.qIndex > 0) {
        state.qIndex--;
        if (state.tagHistory.length > state.qIndex) {
          state.tagHistory = state.tagHistory.slice(0, state.qIndex);
        }
        state.tags = [];
        state.tagHistory.forEach(function (tg) {
          if (tg && !state.tags.includes(tg)) state.tags.push(tg);
        });
        persistSession();
        render();
        app.focus({ preventScroll: true });
      }
      return;
    }

    if ("editSituation" in d) {
      state.searchIssue = null;
      state.error = "";
      state.askBoundary = null;
      resetClarifyState(false);
      return go("home", function () {
        var input = document.getElementById("situation");
        if (input) {
          input.focus();
          input.scrollIntoView({ block: "center" });
        }
      });
    }

    if ("toggleClarify" in d) {
      state.clarifyCollapsed = !state.clarifyCollapsed;
      refreshClarifySection(state.clarifyCollapsed ? "#clarifyToggle" : "#clarifyInput");
      return;
    }

    if (d.clarifyIdx !== undefined) {
      var clarifyInputEl = document.getElementById("clarifyInput");
      if (clarifyInputEl && clarifyInputEl.readOnly) return;
      var suggestions = getClarifySuggestions(state.outline && state.outline.clarify);
      var pickedText = suggestions[+d.clarifyIdx];
      if (!pickedText) return;
      state.clarifyInput = pickedText;
      state.clarifyError = "";
      state.clarifyBoundary = null;
      var clarifyErrEl = document.getElementById("clarifyError");
      var clarifyBoundaryEl = document.getElementById("clarifyBoundary");
      if (clarifyErrEl) { clarifyErrEl.hidden = true; clarifyErrEl.textContent = ""; }
      if (clarifyBoundaryEl) clarifyBoundaryEl.innerHTML = "";
      app.querySelectorAll("[data-clarify-idx]").forEach(function (chip) {
        var isSame = chip === t;
        chip.classList.toggle("active", isSame);
        chip.setAttribute("aria-pressed", isSame ? "true" : "false");
      });
      if (clarifyInputEl) {
        clarifyInputEl.value = pickedText;
        clarifyInputEl.focus();
        try { clarifyInputEl.setSelectionRange(pickedText.length, pickedText.length); } catch {}
      }
      return;
    }

    if ("clearClarifyBoundary" in d) {
      state.clarifyBoundary = null;
      state.clarifyInput = "";
      var cb = document.getElementById("clarifyBoundary");
      if (cb) cb.innerHTML = "";
      var ci = document.getElementById("clarifyInput");
      if (ci) {
        ci.value = "";
        ci.focus();
      }
      return;
    }

    if ("clearBoundary" in d) {
      state.askBoundary = null;
      state.situation = "";
      var box = document.getElementById("askBoundary");
      if (box) box.innerHTML = "";
      var input = document.getElementById("situation");
      if (input) {
        input.value = "";
        input.focus();
      }
      return;
    }

    if ("clearLaterBoundary" in d) {
      state.laterBoundary = null;
      var lb = document.getElementById("laterBoundary");
      if (lb) lb.innerHTML = "";
      var topicInput = document.getElementById("topic");
      if (topicInput) topicInput.focus();
      return;
    }

    if ("clearDraftBoundary" in d) {
      state.draftBoundary = null;
      var db = document.getElementById("draftBoundary");
      if (db) db.innerHTML = "";
      var ans0 = document.getElementById("ans0");
      if (ans0) ans0.focus();
      return;
    }

    if ("jumpSignpost" in d) {
      var sp = document.getElementById("signpost") || document.getElementById("homeCrossroads");
      if (sp) sp.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
      return;
    }

    if ("retryUnderstand" in d) {
      var form = document.getElementById("askForm");
      var submitBtn = form && form.querySelector('button[type="submit"]');
      if (form && submitBtn) submitSituation(form, submitBtn);
      return;
    }

    if ("retrySearch" in d) {
      state.searchIssue = null;
      render();
      app.focus({ preventScroll: true });
      return;
    }

    if (d.cross) {
      var preset = state.crossroads.find(function (item) { return item.id === d.cross && item.ready; });
      if (!preset) return;
      state.outline = { id: preset.id, title: preset.title, situation: preset.situation, questions: preset.questions, prepared: true };
      state.qIndex = 0;
      state.tags = [];
      state.tagHistory = [];
      state.error = "";
      state.askBoundary = null;
      state.searchIssue = null;
      resetClarifyState(false);
      persistSession();
      return go("ask");
    }

    if (d.opt !== undefined) {
      if (t.parentElement.querySelector(".picked")) return;
      t.classList.add("picked");
      var q = state.outline.questions[state.qIndex];
      var opt = q && q.options[+d.opt];
      var tag = opt && opt.tag;
      state.tagHistory[state.qIndex] = tag || null;
      state.tagHistory = state.tagHistory.slice(0, state.qIndex + 1);
      state.tags = [];
      state.tagHistory.forEach(function (tg) {
        if (tg && !state.tags.includes(tg)) state.tags.push(tg);
      });
      persistSession();
      return setTimeout(function () {
        if (!app.contains(t)) return;
        if (state.qIndex < state.outline.questions.length - 1) {
          state.qIndex++;
          render();
          app.focus({ preventScroll: true });
          return;
        }
        state.searchIssue = null;
        go("search");
      }, calm ? 0 : 380);
    }

    if ("hotCross" in d) {
      var hot = state.hotCrossroad;
      if (!hot || !hot.situation) return;
      state.situation = hot.situation;
      var askFormEl = document.getElementById("askForm");
      var sitInput = document.getElementById("situation");
      var submitBtnEl = askFormEl && askFormEl.querySelector('button[type="submit"]');
      if (sitInput) sitInput.value = hot.situation;
      if (askFormEl && submitBtnEl) return submitSituation(askFormEl, submitBtnEl);
      return;
    }

    if ("laterNext" in d) {
      if (!state.trace || !Array.isArray(state.trace.questions)) return;
      var curStep = Math.max(0, state.laterStep || 0);
      var curAns = String(state.answers[curStep] || "").trim();
      if (!curAns) {
        toast("先写一两句回答，看山再顺着你的细节往下问。");
        var curField = document.getElementById("ans" + curStep);
        if (curField) curField.focus();
        return;
      }
      var nextStep = curStep + 1;
      if (nextStep >= state.trace.questions.length) return;
      var qaHistory = state.trace.questions.slice(0, nextStep).map(function (q, idx) {
        return { q: q, a: String(state.answers[idx] || "").trim() };
      });
      return pending(t, "看山正在接着追问…", function () {
        return api("/api/interview/next", {
          title: state.trace.title,
          choice: state.trace.choice,
          trace: state.trace.trace || undefined,
          step: nextStep,
          qa: qaHistory,
          pin: pinFor(state.trace.title, state.trace.choice)
        });
      }, function (res) {
        if (res && typeof res.question === "string" && res.question.trim()) {
          state.trace.questions[nextStep] = res.question.trim();
        }
        state.laterStep = nextStep;
        render();
        var nextField = document.getElementById("ans" + nextStep);
        if (nextField) {
          nextField.focus({ preventScroll: true });
          nextField.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
        }
      }, function () {
        // 超时或不可用时秒切本地预置下一问，不卡用户
        state.laterStep = nextStep;
        render();
        var nextField = document.getElementById("ans" + nextStep);
        if (nextField) nextField.focus({ preventScroll: true });
      });
    }

    if ("pinOrigin" in d) {
      var target = pinTarget();
      if (!state.draft || !target || !target.origin) return;
      return landOnRoad(target.origin.journey, target.origin);
    }

    if ("pinChoose" in d) {
      var chooseTarget = pinTarget();
      if (!state.draft || !chooseTarget) return;
      return pending(t, "正在打开那个路口…", async function () {
        if (D && D.id === chooseTarget.journeyId) return D;
        return state.journeys[chooseTarget.journeyId] || storageCache.liveJourneys[chooseTarget.journeyId] ||
          api("/api/journeys/" + encodeURIComponent(chooseTarget.journeyId));
      }, function (journey) {
        state.pinChoice = journey;
        render();
        var chooser = document.getElementById("pinChooser");
        if (chooser) {
          chooser.focus({ preventScroll: true });
          chooser.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
        }
      });
    }

    if (d.pinPick !== undefined && state.pinChoice && state.draft) {
      var pickedPin = buildModel(state.pinChoice).pins.get(d.pinPick);
      if (pickedPin) landOnRoad(state.pinChoice, { pinId: pickedPin.id, path: pickedPin.path });
      return;
    }

    if (d.pinRoad !== undefined && state.pinChoice && state.draft) {
      return landOnRoad(state.pinChoice, { pinId: null, path: d.pinRoad });
    }

    if (d.laterPreset !== undefined) {
      var presetItem = LATER_PRESETS[+d.laterPreset];
      if (!presetItem) return;
      state.laterTopicDraft = presetItem.title;
      state.laterPresetId = presetItem.id || "";
      state.laterPresetChoices = presetItem.choices ? presetItem.choices.slice() : null;
      if (!presetItem.choices || !presetItem.choices.includes(state.laterChoiceDraft)) {
        state.laterChoiceDraft = "";
      }
      state.contribution = null;
      state.laterError = "";
      render();
      var choiceEl = document.getElementById("choice");
      if (choiceEl) choiceEl.focus({ preventScroll: true });
      return;
    }

    if (d.laterChoice !== undefined) {
      state.laterChoiceDraft = d.laterChoice;
      var cInput = document.getElementById("choice");
      if (cInput) {
        cInput.value = d.laterChoice;
        cInput.focus();
      }
      return;
    }

    if (d.laterYear !== undefined) {
      state.laterYear = state.laterYear === d.laterYear ? "" : d.laterYear;
      render();
      var yrBtn = app.querySelector('[data-later-year="' + d.laterYear + '"]');
      if (yrBtn) yrBtn.focus({ preventScroll: true });
      return;
    }

    if ("toggleLaterUrl" in d) {
      state.laterShowUrl = !state.laterShowUrl;
      render();
      if (state.laterShowUrl) {
        var urlEl = document.getElementById("publishUrl");
        if (urlEl) urlEl.focus({ preventScroll: true });
      }
      return;
    }

    if ("newInterview" in d) return beginInterview("", false);

    if ("logout" in d) {
      return pending(t, "正在退出…", function () {
        return api("/auth/logout", undefined, { method: "POST" });
      }, function () {
        state.auth.authenticated = false;
        state.auth.expired = false;
        state.auth.user = null;
        state.auth.traces = [];
        state.auth.tracesState = "idle";
        state.auth.notice = "";
        refreshAuthSection();
        toast("已退出知乎账号");
      });
    }

    if ("reloadTraces" in d) {
      loadTraces();
      return;
    }

    if (d.pickTrace !== undefined) {
      var picked = state.auth.traces[+d.pickTrace];
      if (!picked) return;
      return pending(t, "准备问题…", function () {
        return api("/api/interview", {
          title: picked.title,
          choice: picked.choiceHint || "",
          url: picked.url,
          trace: {
            title: picked.title,
            excerpt: picked.excerpt,
            year: picked.year,
            url: picked.url,
            kind: picked.kind,
            choiceHint: picked.choiceHint || ""
          },
          pin: pinFor(picked.title, picked.choiceHint || "")
        });
      }, function (trace) {
        state.trace = trace;
        state.laterStep = 0;
        state.answers = ["", "", ""];
        state.draft = null;
        state.laterBoundary = null;
        state.draftBoundary = null;
        go("later");
      }, function (error) {
        if (error.code === "TOPIC_BOUNDARY") {
          state.laterBoundary = { risk: error.risk || "", message: error.message };
          var lb = document.getElementById("laterBoundary");
          if (lb) {
            lb.innerHTML = renderBoundaryCard(state.laterBoundary, { resetAttr: "data-clear-later-boundary" });
            lb.scrollIntoView({ block: "nearest" });
          }
          return;
        }
        toast(error.message || "暂时没能准备好问题，请稍后再试。");
      });
    }

    if ("copy" in d && state.draft) {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(state.draft.text).then(function () {
          toast("草稿已复制");
        }, function () {
          toast("请选中草稿文字手动复制");
        });
      } else {
        toast("请选中草稿文字手动复制");
      }
    }
  });

  var routeSeq = 0;
  var crossroadsReadyResolve;
  var crossroadsReadyPromise = new Promise(function (resolve) { crossroadsReadyResolve = resolve; });

  async function applyHashRoute(route, opts) {
    var seq = ++routeSeq;
    lastSyncedHash = window.location.hash || "";
    if (!route || route.screen === "home") {
      state.searchIssue = null;
      return go("home", null, { fromHash: true });
    }
    if (route.screen === "later") {
      state.seenOpening = true;
      return go("later", null, { fromHash: true });
    }
    if (route.screen === "ask" && route.presetId) {
      state.seenOpening = true;
      if (!state.ready) await crossroadsReadyPromise;
      if (seq !== routeSeq) return;
      var preset = state.crossroads.find(function (item) { return item.id === route.presetId && item.ready; });
      if (!preset) {
        go("home", null, { replace: true });
        toast("没有找到这个岔路口，已回到首页。");
        return;
      }
      var keepOutline = state.outline && state.outline.prepared && state.outline.id === preset.id;
      if (!keepOutline) {
        state.outline = { id: preset.id, title: preset.title, situation: preset.situation, questions: preset.questions, prepared: true };
        state.qIndex = 0;
        state.tags = [];
        state.tagHistory = [];
        resetClarifyState(false);
        persistSession();
      }
      return go("ask", null, { fromHash: true });
    }
    if (route.screen === "walk" && (route.presetId || route.journeyId)) {
      state.seenOpening = true;
      var targetId = route.live ? route.journeyId : route.presetId;
      if (D && D.id === targetId) return go("walk", null, { fromHash: true });
      var known = state.journeys[targetId] || (route.live && storageCache.liveJourneys[targetId]);
      if (known) {
        D = known;
        return go("walk", null, { fromHash: true });
      }
      try {
        var fetched = await api("/api/journeys/" + encodeURIComponent(targetId));
        if (seq !== routeSeq) return;
        if (fetched && Array.isArray(fetched.cards) && fetched.cards.length) {
          D = fetched;
          if (!D.id) D.id = targetId;
          if (route.presetId && D.prepared === undefined) D.prepared = true;
          persistSession();
          return go("walk", null, { fromHash: true });
        }
      } catch {}
      if (seq !== routeSeq) return;
      go("home", null, { replace: true });
      toast(route.live ? "这段实时问路记录已过期，可以回首页重新问一次。" : "没有找到这个岔路口，已回到首页。");
      return;
    }
    return go("home", null, { fromHash: true });
  }

  function onHistoryHashChange() {
    var currentHash = window.location.hash || "";
    if (currentHash === lastSyncedHash) return;
    lastSyncedHash = currentHash;
    applyHashRoute(parseHashRoute(currentHash), { fromHash: true });
  }
  window.addEventListener("hashchange", onHistoryHashChange);
  window.addEventListener("popstate", onHistoryHashChange);

  function readInitialRoute() {
    var params = new URLSearchParams(window.location.search);
    var authFlag = params.get("auth");
    var parsed = parseHashRoute(window.location.hash);

    if (authFlag) {
      try {
        var cleanHash = parsed.screen === "later" || authFlag ? "#/later" : window.location.hash;
        window.history.replaceState(null, "", window.location.pathname + cleanHash);
        lastSyncedHash = window.location.hash || cleanHash;
      } catch {}
    } else {
      lastSyncedHash = window.location.hash || "";
    }

    if (authFlag === "failed") {
      state.screen = "later";
      state.seenOpening = true;
      state.auth.notice = "知乎登录没能完成，可以重新登录，或者直接用下面不登录的方式写一段后来。";
      return { authFlag: authFlag, pendingRoute: null };
    }
    if (authFlag === "unavailable") {
      state.screen = "later";
      state.seenOpening = true;
      state.auth.notice = "知乎账号登录暂未开启，你可以直接用下面不登录的方式写一段后来。";
      return { authFlag: authFlag, pendingRoute: null };
    }
    if (authFlag === "ok" || parsed.screen === "later") {
      state.screen = "later";
      state.seenOpening = true;
      return { authFlag: authFlag, pendingRoute: null };
    }

    if (parsed.screen === "walk") {
      state.seenOpening = true;
      if (parsed.live && parsed.journeyId && storageCache.liveJourneys[parsed.journeyId]) {
        D = storageCache.liveJourneys[parsed.journeyId];
        state.screen = parsed.screen;
        return { authFlag: null, pendingRoute: null };
      }
      state.screen = parsed.screen;
      return { authFlag: null, pendingRoute: parsed };
    }

    if (parsed.screen === "ask" && parsed.presetId) {
      state.seenOpening = true;
      state.screen = "ask";
      if (state.outline && state.outline.prepared && state.outline.id === parsed.presetId) {
        return { authFlag: null, pendingRoute: null };
      }
      return { authFlag: null, pendingRoute: parsed };
    }

    state.screen = "home";
    return { authFlag: null, pendingRoute: null };
  }

  async function fetchHotCrossroad() {
    try {
      var res = await api("/api/hot-crossroad");
      var item = res && res.item;
      if (item && item.title && item.situation) {
        state.hotCrossroad = item;
        if (state.screen === "home") {
          var holder = document.getElementById("homeCrossroads");
          if (holder) holder.innerHTML = homeCrossroads();
        }
      }
    } catch {
      // 静默忽略，不阻塞首页
    }
  }

  async function loadHome(boot) {
    var authFlag = boot && boot.authFlag;
    var pendingRoute = boot && boot.pendingRoute;
    if (pendingRoute && pendingRoute.screen === "walk") {
      applyHashRoute(pendingRoute, { fromHash: true });
    }
    fetchHotCrossroad();
    try {
      var config = await api("/api/crossroads");
      state.crossroads = Array.isArray(config.crossroads) ? config.crossroads : [];
      state.live = config.live !== false;
      state.oauthReady = Boolean(config.oauthReady);
      state.quotaExhausted = Boolean(config.quotaExhausted);
    } catch {
      state.error = "路口暂时加载不了，可以刷新页面再试。";
      var message = document.getElementById("askError");
      if (message) {
        message.textContent = state.error;
        message.hidden = false;
      }
    } finally {
      state.ready = true;
      if (crossroadsReadyResolve) {
        crossroadsReadyResolve();
        crossroadsReadyResolve = null;
      }
      if (pendingRoute && pendingRoute.screen === "ask") {
        applyHashRoute(pendingRoute, { fromHash: true });
      } else if (state.screen === "home") {
        refreshHomeQuota();
        var crossroads = document.getElementById("homeCrossroads");
        if (crossroads) crossroads.innerHTML = homeCrossroads();
      } else if (state.screen === "later") {
        if (state.oauthReady || authFlag === "ok") {
          loadMe({ fetchTraces: true, notifyOk: authFlag === "ok" });
        } else {
          refreshAuthSection();
        }
      }
    }
  }

  hydrateSession();
  var bootState = readInitialRoute();
  render();
  loadHome(bootState);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(function () { setTimeout(loadDisplayFontAsync, 0); });
  } else {
    setTimeout(loadDisplayFontAsync, 0);
  }
})();
