import { saveMapImage } from "./map-export.js";
import { mountNeuralGraph } from "./graph.js";

(function () {
  "use strict";
  var D = null;
  var app = document.getElementById("app");
  var stepsEl = document.getElementById("steps");
  var toastEl = document.getElementById("toast");
  var STEPS = [["ask", "说处境"], ["search", "找过来人"], ["walk", "走一遍"], ["map", "岔路口地图"], ["later", "后来呢"]];
  var STAGE_TITLES = ["刚做决定", "一年后", "三年前后", "更久以后", "没提具体年份"];
  var NOW = new Date().getFullYear();
  var SVGNS = "http://www.w3.org/2000/svg";
  var OPENING_FALLBACK = {
    quote: "“站在岔路口，最想知道的是后来呢。”",
    lead: "知乎上有很多人写下过做决定那一刻，我们带你去看他们后来怎么样了。"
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
    walkFilter: "all",
    crossroads: [],
    hotCrossroad: null,
    opening: null,
    sliderWeights: {},
    remainingExpands: 3,
    expandBusy: false,
    expandedCards: {},
    walkCounterFor: {},
    laterStep: 0,
    userPins: {},
    pendingPinCard: null,
    live: true,
    chatReady: true,
    zhidaReady: false,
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
    chat: {
      journeyKey: "",
      messages: [],
      draft: "",
      pending: false,
      reqId: 0,
      abortCtrl: null,
      stream: null,
      error: "",
      retryQuestion: "",
      boundary: null
    },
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

  function esc(s) {
    if (s === null || s === undefined) return "";
    return String(s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  var BLOCKED_HOST_SUFFIXES = [
    ".localhost", ".local", ".internal", ".lan", ".home", ".arpa",
    ".localdomain", ".corp", ".intranet", ".private", ".test", ".invalid"
  ];

  function safePublicHttpsUrl(raw) {
    if (typeof raw !== "string") return "";
    var trimmed = raw.trim();
    if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f\s]/.test(trimmed)) return "";
    var parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return "";
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return "";
    var rawHost = parsed.hostname.toLowerCase();
    if (!rawHost || rawHost.startsWith("[") || rawHost.includes(":")) return "";
    var host = rawHost.replace(/\.+$/, "");
    if (!host || host === "localhost" || !host.includes(".")) return "";
    if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || /^(?:0x[0-9a-f]+|\d+)$/i.test(host)) return "";
    if (BLOCKED_HOST_SUFFIXES.some(function (suffix) { return host.endsWith(suffix); })) return "";
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)) {
      return "";
    }
    return parsed.href;
  }

  function safeZhihuUrl(raw) {
    if (typeof raw !== "string") return "";
    var trimmed = raw.trim();
    if (!trimmed) return "";
    try {
      var parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return "";
      var host = parsed.hostname.toLowerCase();
      if (host !== "www.zhihu.com" && host !== "zhuanlan.zhihu.com" && host !== "zhihu.com") return "";
      return parsed.href;
    } catch {
      return "";
    }
  }

  function isArticleUrl(url, kind) {
    if (kind === "article") return true;
    return typeof url === "string" && url.includes("zhuanlan.zhihu.com");
  }

  function formatQuote(text) {
    var clean = String(text || "").trim();
    if (!clean) return "";
    if ((clean.startsWith("“") && clean.endsWith("”")) || (clean.startsWith("「") && clean.endsWith("」"))) {
      return clean;
    }
    return "“" + clean + "”";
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

  function countTo(el, from, to, ms) {
    if (!el) return;
    if (el._countRaf) {
      cancelAnimationFrame(el._countRaf);
      el._countRaf = 0;
    }
    if (calm || from === to || ms <= 0) {
      el.textContent = to;
      return;
    }
    var t0 = performance.now();
    (function tick(t) {
      var p = Math.min(1, (t - t0) / ms);
      var e = 1 - Math.pow(1 - p, 4);
      el.textContent = Math.round(from + (to - from) * e);
      if (p < 1) el._countRaf = requestAnimationFrame(tick);
      else el._countRaf = 0;
    })(t0);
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
  var roadWatch = null;
  var graphCtrl = null;

  function endMap() {
    if (graphCtrl) {
      try { graphCtrl.destroy(); } catch {}
      graphCtrl = null;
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

  var STORAGE_KEY = "houlaine_session_v2";
  var storageCache = {
    liveJourneys: {},
    liveOrder: [],
    chatsByKey: {},
    chatOrder: []
  };

  function sanitizeStoredMessages(list) {
    if (!Array.isArray(list)) return [];
    var out = [];
    list.slice(-24).forEach(function (m) {
      if (!m || typeof m !== "object") return;
      if (m.role !== "user" && m.role !== "assistant") return;
      var text = typeof m.text === "string" ? m.text.trim() : "";
      if (!text) return;
      if (m.role === "user") {
        out.push({ role: "user", text: text });
      } else {
        out.push({
          role: "assistant",
          text: text,
          tracks: m.tracks && typeof m.tracks === "object" ? {
            a: typeof m.tracks.a === "string" ? m.tracks.a : "",
            b: typeof m.tracks.b === "string" ? m.tracks.b : "",
            cross: typeof m.tracks.cross === "string" ? m.tracks.cross : ""
          } : null,
          inlineCitations: Array.isArray(m.inlineCitations) ? m.inlineCitations.slice(0, 24) : [],
          capabilities: Array.isArray(m.capabilities) ? m.capabilities.filter(function (c) { return typeof c === "string" && c; }).slice(0, 6) : [],
          sources: Array.isArray(m.sources) ? m.sources.slice(0, 8) : [],
          followUps: Array.isArray(m.followUps) ? m.followUps.filter(function (q) { return typeof q === "string" && q; }).slice(0, 4) : [],
          stopped: Boolean(m.stopped)
        });
      }
    });
    return out;
  }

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

  function rememberChatForKey(key, messages) {
    if (!key) return;
    var clean = sanitizeStoredMessages(messages);
    if (!clean.length) {
      delete storageCache.chatsByKey[key];
      storageCache.chatOrder = storageCache.chatOrder.filter(function (k) { return k !== key; });
      return;
    }
    storageCache.chatsByKey[key] = clean;
    storageCache.chatOrder = storageCache.chatOrder.filter(function (k) { return k !== key; });
    storageCache.chatOrder.push(key);
    while (storageCache.chatOrder.length > 8) {
      var oldest = storageCache.chatOrder.shift();
      delete storageCache.chatsByKey[oldest];
    }
  }

  function buildPersistPayload() {
    return {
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
      liveOrder: storageCache.liveOrder,
      chatsByKey: storageCache.chatsByKey,
      chatOrder: storageCache.chatOrder
    };
  }

  function persistSession() {
    if (D && !D.prepared && D.id) rememberLiveJourney(D);
    if (state.chat.journeyKey) rememberChatForKey(state.chat.journeyKey, state.chat.messages);
    try {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(buildPersistPayload()));
      return;
    } catch {}
    // Quota fallback: progressively trim older snapshots and chats
    try {
      var activeLiveId = (D && !D.prepared && D.id) ? String(D.id) : "";
      storageCache.liveOrder = activeLiveId && storageCache.liveJourneys[activeLiveId] ? [activeLiveId] : [];
      var trimmedLive = {};
      if (activeLiveId && storageCache.liveJourneys[activeLiveId]) trimmedLive[activeLiveId] = storageCache.liveJourneys[activeLiveId];
      storageCache.liveJourneys = trimmedLive;

      var activeChatKey = state.chat.journeyKey || "";
      storageCache.chatOrder = activeChatKey && storageCache.chatsByKey[activeChatKey] ? [activeChatKey] : [];
      var trimmedChats = {};
      if (activeChatKey && storageCache.chatsByKey[activeChatKey]) {
        trimmedChats[activeChatKey] = storageCache.chatsByKey[activeChatKey].slice(-12);
      }
      storageCache.chatsByKey = trimmedChats;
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
      if (parsed.chatsByKey && typeof parsed.chatsByKey === "object") {
        var cOrder = Array.isArray(parsed.chatOrder) ? parsed.chatOrder : Object.keys(parsed.chatsByKey);
        cOrder.forEach(function (key) {
          rememberChatForKey(key, parsed.chatsByKey[key]);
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
      return { screen: liveMatch[2].toLowerCase(), journeyId: liveMatch[1], live: true, explicit: true };
    }
    var presetMatch = /^#\/([a-z0-9-]+)\/(ask|walk|map)$/i.exec(clean);
    if (presetMatch) {
      return { screen: presetMatch[2].toLowerCase(), presetId: presetMatch[1], explicit: true };
    }
    return { screen: "home", explicit: false };
  }

  function computeHashForScreen(screen) {
    if (screen === "home") return "#/";
    if (screen === "later") return "#/later";
    if (screen === "ask" && state.outline && state.outline.prepared && state.outline.id) {
      return "#/" + encodeURIComponent(state.outline.id) + "/ask";
    }
    if ((screen === "walk" || screen === "map") && D && D.id) {
      return D.prepared
        ? "#/" + encodeURIComponent(D.id) + "/" + screen
        : "#/journey/" + encodeURIComponent(D.id) + "/" + screen;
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
      if (state.screen === "map" && screen !== "map") endMap();
      if (screen !== "walk" && roadWatch) roadWatch.disconnect();
      state.screen = screen;
      syncRouteHash(screen, opts);
      render();
      window.scrollTo(0, 0);
      app.focus({ preventScroll: true });
      if (onReady) onReady();
    }
    if (activeTransition) activeTransition.skipTransition();
    if (document.startViewTransition && !calm) activeTransition = document.startViewTransition(swap);
    else swap();
  }

  function onMotionChange(e) {
    calm = e.matches;
    if (calm && finishOpening) finishOpening();
    if (state.screen === "walk") stepRoad();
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

  function clipExcerpt(text, max) {
    var clean = String(text || "").replace(/\s+/g, " ").trim();
    var charsArr = Array.from(clean);
    if (charsArr.length <= max) return clean;
    return charsArr.slice(0, Math.max(1, max - 1)).join("").trimEnd() + "…";
  }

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
    var steps = state.screen === "later" && !state.contribution && !hasJourney ? STEPS.slice(4) : STEPS;
    var order = steps.map(function (s) { return s[0]; });
    var at = order.indexOf(state.screen);
    stepsEl.innerHTML = at < 0 ? "" : steps.map(function (s, i) {
      var cls = i === at ? "now" : i < at ? "done" : "";
      var clickable = hasJourney && i !== at && (s[0] === "walk" || s[0] === "map" || s[0] === "later");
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
  function getOpeningModel() {
    var op = state.opening;
    if (op && op.quote) {
      var asks = Array.isArray(op.asks) ? op.asks.filter(Boolean) : [];
      var href = safeZhihuUrl(op.url);
      var author = String(op.author || "知乎用户").trim();
      var who = (author && author !== "知乎用户") ? "知乎用户「" + author + "」" : "一位知乎用户";
      return {
        quote: formatQuote(op.quote),
        author: author,
        url: href,
        asks: asks,
        lead: asks.length
          ? "来自" + who + "的回答，评论区有人追问后续："
          : "来自" + who + "写下的真实决定，我们带你去看走过这条路的人后来怎么样了。"
      };
    }
    return { quote: OPENING_FALLBACK.quote, author: "", url: "", asks: [], lead: OPENING_FALLBACK.lead };
  }

  function openingInnerHtml(first) {
    var m = getOpeningModel();
    var linkHtml = m.url
      ? ' <a class="link opening-source" href="' + esc(m.url) + '" target="_blank" rel="noopener noreferrer">看原文</a>'
      : "";
    var asksHtml = m.asks.length
      ? '<div class="asks" aria-hidden="true">' + m.asks.map(function (ask, index) {
        return '<span class="' + (index === 1 ? "loud" : "") + '" style="--d:' + ((first ? 1400 : 100) + index * 150) +
          "ms;--r:" + ([-3, 2, -1.5, 3][index % 4] || 0) + 'deg">' + esc(ask) + "</span>";
      }).join("") + "</div>"
      : "";
    return '<p class="unfinished" id="unfinished" aria-label="' + esc(m.quote) + '">' + (first ? "" : esc(m.quote)) + "</p>" +
      '<p class="opening-meta rise" style="--d:' + (first ? 1200 : 0) + 'ms">' + esc(m.lead) + linkHtml + "</p>" +
      asksHtml;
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
      '<div class="opening" id="homeOpening">' + openingInnerHtml(first) + "</div>" +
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

  function bindOpeningAct1(hero) {
    if (!hero) return;
    var timers = [];
    function clearTimers() {
      timers.forEach(function (id) { clearTimeout(id); });
      timers = [];
    }
    function act2() {
      if (!hero.classList.contains("act1")) return;
      hero.classList.remove("act1");
      state.seenOpening = true;
      clearTimers();
      var line = document.getElementById("unfinished");
      if (line) line.textContent = getOpeningModel().quote;
      ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) {
        window.removeEventListener(ev, act2);
      });
    }
    finishOpening = act2;
    var prevCleanup = cleanupHome;
    cleanupHome = function () {
      clearTimers();
      ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) {
        window.removeEventListener(ev, act2);
      });
      if (prevCleanup) prevCleanup();
    };
    var quote = Array.from(getOpeningModel().quote);
    var line = document.getElementById("unfinished");
    if (line) line.textContent = "";
    timers.push(setTimeout(function () {
      if (document.body.contains(hero)) act2();
    }, 3600));
    ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) {
      window.addEventListener(ev, act2, { passive: true });
    });
    if (line) {
      quote.forEach(function (_, i) {
        timers.push(setTimeout(function () {
          if (document.body.contains(line) && hero.classList.contains("act1")) {
            line.textContent = quote.slice(0, i + 1).join("");
          }
        }, 250 + i * 90));
      });
    }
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
      '<p class="dots">' + dots + "<span>回答只用来把和你相似的人排在前面</span>" +
      (state.qIndex > 0 ? '<button type="button" class="link ask-prev" data-prev-question>上一题</button>' : "") +
      "</p>" +
      "</section>";
  }

  /* ---------- 找人 ---------- */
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
    return '<section class="search is-working" id="searchScreen">' +
      '<img class="search-guide" id="searchGuide" data-kanshan="stroll" src="' + kanshan("stroll") + '" alt="">' +
      '<h1 class="display">正在找走过这两条路的人</h1>' +
      '<p class="counter is-waiting" id="counter" aria-hidden="true">0</p>' +
      '<p class="counter-label" id="clabel" role="status">' + (isPrepared ? "正在整理这个路口的经历" : "正在知乎翻找经历") + "</p>" +
      '<p class="counter-note" id="cnote"><span class="live-dot" id="searchLiveDot" aria-hidden="true"></span><span id="cnoteText">' +
      (isPrepared ? "马上就好" : "正在准备检索词，很快就能看到结果") + "</span></p>" +
      '<div class="pulse-dots" id="pulseDots" aria-hidden="true"><i></i><i></i><i></i></div>' +
      '<div class="sieve" id="sieve" aria-hidden="true"></div>' +
      '<div class="search-preview" id="searchPreview" hidden aria-live="polite">' +
      '<p class="search-preview-head">已核对通过的过来人原话（抢先看）</p>' +
      '<div class="search-preview-list" id="searchPreviewList"></div></div>' +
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

  function afterSearch() {
    if (state.searchIssue) return;
    var screenEl = document.getElementById("searchScreen");
    var guideImg = document.getElementById("searchGuide");
    var counter = document.getElementById("counter");
    var label = document.getElementById("clabel");
    var noteText = document.getElementById("cnoteText");
    var pulseDots = document.getElementById("pulseDots");
    var sieve = document.getElementById("sieve");
    var exit = document.getElementById("searchExit");
    var outline = state.outline;
    if (!outline) return go("home");

    var LIVE_PHASES = ["searching", "read", "extracting", "first_person", "verifying", "refilling", "context", "verified", "synthesizing"];
    var WORKING_SKIP_WHEN_READY = ["searching", "extracting", "verifying", "synthesizing"];
    var queue = [];
    var lastCount = 0;
    var lastLabel = "";
    var stream, timer, searchTimeout, pollTimer;
    var active = true;
    var lastPhase = "";
    var finished = false;

    cancelSearch = function () {
      active = false;
      if (stream) stream.close();
      clearTimeout(timer);
      clearTimeout(searchTimeout);
      clearTimeout(pollTimer);
      if (counter && counter._countRaf) {
        cancelAnimationFrame(counter._countRaf);
        counter._countRaf = 0;
      }
    };

    function setSearchGuide(name) {
      if (!guideImg || guideImg.dataset.kanshan === name) return;
      guideImg.dataset.kanshan = name;
      guideImg.src = kanshan(name);
    }

    function phaseText(event) {
      switch (event.phase) {
        case "searching": {
          var done = Math.max(0, Number(event.done) || 0);
          var total = Math.max(0, Number(event.total) || 0);
          var found = Math.max(0, Number(event.count) || 0);
          if (found > 0) {
            return ["条相关的知乎摘要", total
              ? "正在知乎翻找经历（已完成 " + done + "/" + total + " 组检索，已读到 " + found + " 条摘要）"
              : "正在知乎翻找经历（已读到 " + found + " 条摘要）"];
          }
          return ["正在知乎翻找经历", total
            ? (done > 0
              ? "已完成 " + done + "/" + total + " 组检索，继续翻找其他角度…"
              : "共 " + total + " 组检索词，正在知乎翻找真实经历…")
            : "看山正在翻知乎上的回答…"];
        }
        case "read":
          return ["条相关的知乎摘要", outline.prepared
            ? "这些摘要来自这个路口之前的真实搜索"
            : "已读完这批摘要，准备挑出亲身经历"];
        case "extracting":
          return ["条摘要正在逐条筛选", "看山正在通读这些摘要，挑出亲身走过这两条路的经历…"];
        case "first_person":
          return ["段第一人称的亲身经历", outline.prepared
            ? (event.skipped ? "其余 " + event.skipped + " 条摘要没有纳入这条路线" : "这些片段讲的是作者自己的经历")
            : (event.excluded ? event.excluded + " 条观点、建议等没有当作亲身经历" : "先找出写了自己经历的片段")];
        case "verifying":
          return ["段经历正在逐条核对", "看山正在核对原话、路线和发生的时间段…"];
        case "context":
          return ["段说得清前因后果", event.dropped
            ? event.dropped + " 段没能判定路线或发生的阶段"
            : "把经历放回当时走的路和对应的时间段"];
        case "verified": {
          var keptCount = Math.max(0, Number(event.count) || 0);
          var droppedCount = Math.max(0, Number(event.dropped) || 0);
          var trimmedCount = Math.max(0, Number(event.trimmed) || 0);
          if (trimmedCount > 0) {
            return ["段通过核对的经历", "从 " + (keptCount + trimmedCount) + " 段核对通过的经历里挑出最贴近你的 " + keptCount + " 段" +
              (droppedCount ? "，另有 " + droppedCount + " 段原话没对上，没有留下" : "")];
          }
          return ["段通过核对的经历", droppedCount
            ? droppedCount + " 段原话没能和知乎返回的文本对上，没有留下"
            : "保留能在知乎返回的文本里逐字找到的原话"];
        }
        case "refilling":
          return ["段通过核对的经历", "经历还偏少，看山正在换几个关键词多找几位过来人…"];
        case "synthesizing":
          return ["段经历已核对完成", "看山正在按时间整理旁白和岔路口地图…"];
        default:
          return ["", ""];
      }
    }

    function createDot(index) {
      var dot = document.createElement("i");
      dot.style.setProperty("--wave", (450 + (index % 12) * 85) + "ms");
      sieve.appendChild(dot);
      if (calm) dot.classList.add("on");
      else requestAnimationFrame(function () { dot.classList.add("on"); });
      return dot;
    }

    function updateDots(event) {
      var target = Math.min(Math.max(0, Number(event.count) || 0), 80);
      var dots = Array.from(sieve.querySelectorAll("i:not(.gone):not(.bad)"));
      var isScanning = ["searching", "read", "extracting", "verifying", "refilling", "synthesizing"].includes(event.phase) && target > 0;
      sieve.classList.toggle("scanning", isScanning);

      if (event.phase === "searching") {
        while (dots.length < target) dots.push(createDot(dots.length));
        return;
      }

      if (event.phase === "synthesizing") {
        while (dots.length < target) dots.push(createDot(dots.length));
        return;
      }

      if (event.phase === "refilling") {
        while (dots.length < target) dots.push(createDot(dots.length));
        dots.slice(target).forEach(function (dot) {
          dot.classList.add("gone");
        });
        return;
      }

      if (event.phase !== "verified") {
        dots.forEach(function (dot) { dot.classList.remove("keep-a", "keep-b"); });
      }
      while (dots.length < target) dots.push(createDot(dots.length));
      var excessDots = dots.slice(target);
      var badCount = (event.phase === "verified" && !calm)
        ? Math.min(excessDots.length, Math.max(0, Number(event.dropped) || 0))
        : 0;
      excessDots.forEach(function (dot, index) {
        if (index < badCount) {
          dot.classList.add("bad");
          setTimeout(function () { if (active) dot.classList.add("gone"); }, 480);
        } else {
          dot.classList.add("gone");
        }
      });
      if (event.phase === "verified") {
        dots.slice(0, target).forEach(function (dot, index) {
          dot.classList.remove("keep-a", "keep-b");
          dot.classList.add(index < (event.a || 0) ? "keep-a" : "keep-b");
        });
      }
    }

    function beatDelay(event) {
      if (outline.prepared) return calm ? 160 : 550;
      switch (event.phase) {
        case "searching":
        case "extracting":
        case "verifying":
        case "refilling":
        case "synthesizing":
          return 0;
        case "read":
          return calm ? 120 : 420;
        case "first_person":
          return calm ? 150 : 760;
        case "context":
          return calm ? 150 : 680;
        case "verified":
          return calm ? 220 : 1080;
        default:
          return 0;
      }
    }

    function play() {
      if (!active || timer || !queue.length) return;
      var hasResultQueued = !outline.prepared && queue.some(function (item) { return Boolean(item.result); });
      var event = queue.shift();
      while (hasResultQueued && !event.result && WORKING_SKIP_WHEN_READY.includes(event.phase) && queue.length) {
        event = queue.shift();
      }
      if (event.result) {
        if (screenEl) screenEl.classList.remove("is-working");
        sieve.classList.remove("scanning");
        if (!Array.isArray(event.result.cards) || !event.result.cards.length) {
          return showSearchIssue({ code: "EMPTY_RESULT", message: "" });
        }
        return showJourney(event.result);
      }
      lastPhase = event.phase;
      var rawCount = event.count === undefined || event.count === null ? NaN : Number(event.count);
      var words = phaseText(event);
      var nextCount;
      var nextLabel;
      var nextNote = words[1];

      if (event.phase === "refilling") {
        if (Number.isFinite(rawCount) && rawCount > 0) {
          nextCount = rawCount;
          nextLabel = words[0];
        } else {
          nextCount = lastCount;
          nextLabel = lastLabel || "看山正在换几个关键词多找几位过来人";
        }
      } else {
        nextCount = Number.isFinite(rawCount) && rawCount >= 0 ? rawCount : lastCount;
        nextLabel = words[0];
      }

      if (["extracting", "first_person", "verifying", "context", "verified", "synthesizing"].includes(event.phase)) {
        setSearchGuide("laptop");
      } else {
        setSearchGuide("stroll");
      }

      if (counter) counter.classList.toggle("is-waiting", nextCount === 0);
      if (pulseDots) pulseDots.hidden = nextCount > 0;

      label.textContent = nextLabel;
      label.setAttribute(
        "aria-label",
        event.phase === "searching" && nextCount === 0
          ? nextLabel + "，" + nextNote
          : event.phase === "refilling"
            ? ((Number.isFinite(rawCount) && rawCount > 0) || lastLabel
              ? nextCount + " " + nextLabel + "，" + nextNote
              : nextNote)
            : nextCount + " " + nextLabel
      );
      if (noteText) noteText.textContent = nextNote;

      var displayed = counter ? parseInt(counter.textContent, 10) : lastCount;
      var fromCount = Number.isFinite(displayed) ? displayed : lastCount;
      if (nextCount !== lastCount) {
        countTo(counter, fromCount, nextCount, event.phase === "searching" ? 320 : 720);
      } else if (counter) {
        counter.textContent = nextCount;
      }
      lastCount = nextCount;
      if (event.phase !== "refilling" || (Number.isFinite(rawCount) && rawCount > 0)) {
        lastLabel = nextLabel;
      }
      updateDots(Object.assign({}, event, { count: nextCount }));

      var waitMs = beatDelay(event);
      if (waitMs > 0) {
        timer = setTimeout(function () {
          timer = null;
          play();
        }, waitMs);
      } else if (queue.length) {
        play();
      }
    }

    function enqueue(event) {
      if (!active) return;
      if (!outline.prepared && event.phase === "searching") {
        var idx = queue.findIndex(function (item) { return item.phase === "searching"; });
        if (idx >= 0) {
          queue[idx] = event;
          play();
          return;
        }
      }
      queue.push(event);
      play();
    }

    async function start() {
      try {
        if (outline.prepared) {
          var preset = await api("/api/journeys/" + encodeURIComponent(outline.id));
          if (!active) return;
          var funnel = preset.funnel || { read: preset.cards.length, first_person: preset.cards.length, dropped_no_story: 0, dropped_mismatch: 0, kept: preset.cards.length };
          enqueue({ phase: "read", count: funnel.read });
          enqueue({ phase: "first_person", count: funnel.first_person, skipped: Math.max(0, funnel.read - funnel.first_person) });
          enqueue({ phase: "context", count: Math.max(0, funnel.first_person - funnel.dropped_no_story), dropped: funnel.dropped_no_story });
          enqueue({
            phase: "verified",
            count: funnel.kept,
            dropped: funnel.dropped_mismatch,
            trimmed: funnel.trimmed || 0,
            a: preset.cards.filter(function (card) { return card.path === "a"; }).length
          });
          enqueue({ result: preset });
          return;
        }

        searchTimeout = setTimeout(function () {
          if (!active) return;
          if (!lastPhase && noteText) noteText.textContent = "还在寻找，可以先回去看看准备好的路口。";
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
                enqueue({ result: result });
              }
            } catch (error) {
              if (active) showSearchIssue(error);
            }
          } else if (event.phase === "card" && event.card && event.card.text) {
            var pWrap = document.getElementById("searchPreview");
            var pList = document.getElementById("searchPreviewList");
            if (pWrap && pList) {
              var cid = String(event.card.id || pList.children.length);
              if (!pList.querySelector('[data-preview-id="' + cid.replace(/"/g, "") + '"]') && pList.children.length < 6) {
                pWrap.hidden = false;
                var pPath = event.card.path === "b" ? "b" : "a";
                var pName = (outline.paths && outline.paths[pPath] && outline.paths[pPath].name) || (pPath === "a" ? "路线一" : "路线二");
                var stIdx = Number.isInteger(event.card.stage) ? event.card.stage : 4;
                var stLbl = STAGE_TITLES[stIdx] || "";
                var cardEl = document.createElement("article");
                cardEl.className = "preview-card path-" + pPath;
                cardEl.dataset.previewId = cid;
                cardEl.innerHTML =
                  '<div class="preview-card-head">' +
                  '<span class="preview-path path-' + pPath + '">' + esc(pName) + "</span>" +
                  "<b>" + esc(event.card.author || "知乎用户") + "</b>" +
                  (stLbl ? '<span class="preview-stage">' + esc(stLbl) + "</span>" : "") +
                  '<span class="checked">原话已核对</span></div>' +
                  "<p>" + esc(clipExcerpt(event.card.text, 84)) + "</p>";
                pList.appendChild(cardEl);
              }
            }
          } else if (LIVE_PHASES.includes(event.phase) || event.count !== undefined) {
            enqueue(event);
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
              enqueue({ result: fallback });
              return;
            }
            if (fallback && fallback.state === "failed") {
              finished = true;
              clearTimeout(searchTimeout);
              showSearchIssue(fallback.error || { code: "MODEL_ERROR", message: "看山这次没能整理完，可以再试一次。" });
              return;
            }
            if (fallback && fallback.state === "running") {
              if (noteText && !lastPhase) noteText.textContent = "连接抖了一下，正在继续等看山整理完…";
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
  function findCounterCard(card) {
    if (!card || !D || !Array.isArray(D.cards)) return null;
    if (card.counterExampleId) {
      var direct = D.cards.find(function (x) { return x.id === card.counterExampleId && x.id !== card.id; });
      if (direct) return direct;
    }
    var srcTags = Array.isArray(card.tags) ? card.tags : [];
    var best = null;
    var bestScore = -1;
    D.cards.forEach(function (other) {
      if (!other || other.id === card.id) return;
      if (other.path === card.path && other.outcome && card.outcome && other.outcome === card.outcome) return;
      var otherTags = Array.isArray(other.tags) ? other.tags : [];
      var common = otherTags.filter(function (t) { return srcTags.includes(t); }).length;
      var score = common * 2 + (other.path !== card.path ? 1.5 : 0) + (other.outcome !== card.outcome ? 1 : 0);
      if (score > bestScore) { bestScore = score; best = other; }
    });
    return best;
  }

  function voice(c, tierSimilar) {
    var cardTags = Array.isArray(c.tags) ? c.tags : [];
    var like = cardTags.filter(function (t) { return state.tags.indexOf(t) >= 0; });
    var age = c.year ? NOW - c.year : 0;
    var safeUrl = safeZhihuUrl(c.url);
    var article = isArticleUrl(safeUrl);
    var author = c.author || "知乎用户";
    var initial = Array.from(author)[0] || "知";
    var useStamp = like.length > 0 && (!tierSimilar || like.length >= 2);
    var useLightMatch = like.length === 1 && tierSimilar;
    var hasCtx = Boolean((c.contextBefore && String(c.contextBefore).trim()) || (c.contextAfter && String(c.contextAfter).trim()));
    var ctxOpen = Boolean(state.expandedCards[c.id]);
    var counterId = state.walkCounterFor[c.id] || "";
    var counterCard = counterId && D && Array.isArray(D.cards) ? D.cards.find(function (x) { return x.id === counterId; }) : null;

    var transHtml = "";
    var tr = c.transition;
    if (tr && (tr.from === "a" || tr.from === "b") && (tr.to === "a" || tr.to === "b") &&
      tr.from !== tr.to && D && D.paths && D.paths[tr.from] && D.paths[tr.to]) {
      transHtml = '<span class="voice-trans">中途换了路：' +
        esc(D.paths[tr.from].name) + " → " + esc(D.paths[tr.to].name) + "</span>";
    }

    var askPrompt = "「" + author + "」提到「" + clipExcerpt(c.text, 28) + "」，结合更多经历怎么看这种情况？";
    var counterPanelHtml = "";
    if (counterCard) {
      var cUrl = safeZhihuUrl(counterCard.url);
      var cPathName = (D && D.paths && D.paths[counterCard.path] && D.paths[counterCard.path].name) || "";
      var commonTags = cardTags.filter(function (t) { return Array.isArray(counterCard.tags) && counterCard.tags.includes(t); });
      counterPanelHtml = '<div class="walk-counter" role="region" aria-label="反例对照">' +
        '<div class="walk-counter-head">' +
        '<b>反例对照</b>' +
        '<span class="walk-counter-badge path-' + esc(counterCard.path) + '">' + esc(cPathName) + "</span>" +
        '<span>' + esc(counterCard.author || "知乎用户") + "</span>" +
        (commonTags.length ? '<span class="walk-counter-shared">共同关注：' + esc(commonTags.join("、")) + "</span>" : "") +
        '<button type="button" class="link" data-walk-counter="' + esc(c.id) + '">收起</button></div>' +
        '<p class="walk-counter-text">' + esc(counterCard.text) + "</p>" +
        '<div class="walk-counter-foot"><span class="checked">原话已核对</span>' +
        (cUrl ? '<a class="link" href="' + esc(cUrl) + '" target="_blank" rel="noopener noreferrer">看原回答</a>' : "") +
        "</div></div>";
    }

    return '<article class="voice" id="card-' + esc(c.id) + '" tabindex="-1" data-stop>' +
      (useStamp ? '<span class="stamp">和你相似：' + esc(like.join("、")) + "</span>" : "") +
      (useLightMatch ? '<p class="similar-light">与你同样在意：' + esc(like[0]) + "</p>" : "") +
      '<div class="who"><span class="avatar" aria-hidden="true">' + esc(initial) + "</span>" +
      "<div><b>" + esc(author) + "</b>" + (c.role ? "<span>" + esc(c.role) + "</span>" : "") + "</div></div>" +
      (ctxOpen && c.contextBefore ? '<p class="voice-ctx">上文：' + esc(c.contextBefore) + "</p>" : "") +
      "<blockquote>" + esc(c.text) + "</blockquote>" +
      (ctxOpen && c.contextAfter ? '<p class="voice-ctx">下文：' + esc(c.contextAfter) + "</p>" : "") +
      '<div class="voice-foot">' +
      (typeof c.votes === "number" ? '<span><span class="n" data-count="' + c.votes + '">' + c.votes + "</span> 赞同</span>" : "") +
      (c.year ? '<span class="' + (age >= 5 ? "old" : "") + '">更新于 ' + esc(c.year) + " 年" + (age >= 5 ? "，情况可能变了" : "") + "</span>" : "") +
      transHtml +
      '<span class="checked" title="与知乎开放平台返回的文本逐字核对">' + (c.isUserPin ? "你的新路标 · 待发回知乎" : "原话已核对") + "</span>" +
      (hasCtx ? '<button type="button" class="link" data-toggle-ctx="' + esc(c.id) + '">' + (ctxOpen ? "收起上下文" : "展开上下文") + "</button>" : "") +
      '<button type="button" class="link" data-walk-counter="' + esc(c.id) + '">' + (counterCard ? "收起反例" : "找个反例") + "</button>" +
      (safeUrl ? '<a class="link" href="' + esc(safeUrl) + '" target="_blank" rel="noopener noreferrer">' +
        (article ? "看原文章" : "看原回答") + "</a>" : "") +
      '<button type="button" class="link" data-ask-about="' + esc(askPrompt) + '">就这段问看山</button>' +
      "</div>" + counterPanelHtml + "</article>";
  }

  function isSimilarCard(card) {
    if (!card || !Array.isArray(card.tags) || !state.tags.length) return false;
    return card.tags.some(function (tag) { return state.tags.includes(tag); });
  }

  function lane(path, stageId, counts, firstStageId, visibleCards, isFiltered, tierSimilar) {
    function similarity(card) {
      var cardTags = Array.isArray(card.tags) ? card.tags : [];
      return cardTags.filter(function (tag) { return state.tags.includes(tag); }).length;
    }
    var isUndated = stageId === 4;
    var emptyRoute = counts[path] === 0;
    if (emptyRoute) {
      if (isFiltered || isUndated || stageId !== firstStageId) return '<div class="lane ' + path + '"></div>';
      return '<div class="lane ' + path + '">' +
        '<div class="gap-card lane-empty" data-stop="gap">' +
        "<h3>这一条路，暂时还没有找到合适的亲身经历</h3>" +
        "<p>这条路目前整条都是空白。如果你走过这条路，欢迎回来补上一句后来。</p>" +
        '<button type="button" class="btn quiet" data-contribute="' + path + '">我走过，我来说</button>' +
        "</div></div>";
    }
    var cards = visibleCards.filter(function (c) { return c.path === path && c.stage === stageId; })
      .sort(function (a, b) { return similarity(b) - similarity(a) || (b.votes ?? 0) - (a.votes ?? 0); });
    var gap = (isFiltered || isUndated) ? null : (D.gaps || []).find(function (g) { return g.path === path && g.stage === stageId; });
    return '<div class="lane ' + path + '">' + cards.map(function (c) { return voice(c, tierSimilar); }).join("") +
      (gap ? '<div class="gap-card" data-stop="gap"><h3>这一段还没有找到讲述</h3>' +
        '<button type="button" class="btn quiet" data-contribute="' + path + '">我走过，我来说</button></div>' : "") + "</div>";
  }

  function walkBanner(counts) {
    var coverage = D.coverage || {};
    var singlePath = coverage.singlePath || (counts.a > 0 && counts.b === 0 ? "a" : counts.b > 0 && counts.a === 0 ? "b" : null);
    var sparse = Boolean(coverage.sparse) || (!singlePath && Math.min(counts.a, counts.b) < 2);
    if (!singlePath && !sparse) return "";

    var nearby = readyCrossroads(D.prepared ? D.id : "");
    var nearbyBtns = nearby.length
      ? '<div class="choice-row">' + nearby.map(function (c) {
        return '<button type="button" class="btn quiet" data-cross="' + esc(c.id) + '">' + esc(c.title) + "</button>";
      }).join("") + "</div>"
      : "";

    var message = singlePath
      ? "目前只找到「" + D.paths[singlePath].name + "」的亲身经历，「" + D.paths[singlePath === "a" ? "b" : "a"].name + "」整条路暂时还是空白。"
      : "这个路口，知乎上写下经历的人还很少。可以先看看已找到的讲述，也可以去看看相近的路口。";

    return '<div class="sparse-banner" role="status"><p>' + esc(message) +
      ' <button class="link" type="button" data-go="home">看看其他路口</button></p>' + nearbyBtns + "</div>";
  }

  function walk() {
    if (!D || !Array.isArray(D.cards)) {
      return '<section class="search"><p class="notice" role="status">正在加载这个路口的经历…</p></section>';
    }
    var totalCards = D.cards.length;
    var similarCards = D.cards.filter(isSimilarCard);
    var similarCount = similarCards.length;
    var singleHitCount = 0;
    var highHitCount = 0;
    if (state.tags.length > 0) {
      D.cards.forEach(function (c) {
        var hits = (Array.isArray(c.tags) ? c.tags : []).filter(function (t) { return state.tags.includes(t); }).length;
        if (hits === 1) singleHitCount++;
        else if (hits >= 2) highHitCount++;
      });
    }
    var tierSimilar = highHitCount > 0 && (singleHitCount / Math.max(1, totalCards)) > 0.5;
    var canFilterSimilar = similarCount > 0 && similarCount < totalCards;
    if (!canFilterSimilar && state.walkFilter === "similar") {
      state.walkFilter = "all";
    }
    var isFiltered = state.walkFilter === "similar" && canFilterSimilar;
    var visibleCards = isFiltered ? similarCards : D.cards;

    var allCounts = {
      a: D.cards.filter(function (c) { return c.path === "a"; }).length,
      b: D.cards.filter(function (c) { return c.path === "b"; }).length
    };
    var counts = {
      a: visibleCards.filter(function (c) { return c.path === "a"; }).length,
      b: visibleCards.filter(function (c) { return c.path === "b"; }).length
    };
    if (isFiltered && counts[state.pathShown] === 0) {
      var otherPath = state.pathShown === "a" ? "b" : "a";
      if (counts[otherPath] > 0) state.pathShown = otherPath;
    }

    var stageList = Array.isArray(D.stages) ? D.stages.slice() : [];
    var hasUndatedCards = visibleCards.some(function (c) { return c.stage === 4; });
    if (hasUndatedCards && !stageList.some(function (s) { return s.id === 4; })) {
      stageList.push({ id: 4, name: "没提具体年份的讲述", narration: "", from: [] });
    }
    var firstStageId = stageList.length ? stageList[0].id : 0;
    var activeAnchorStages = [];

    var stages = stageList.map(function (s) {
      var isUndated = s.id === 4;
      var hasA = visibleCards.some(function (c) { return c.path === "a" && c.stage === s.id; });
      var hasB = visibleCards.some(function (c) { return c.path === "b" && c.stage === s.id; });
      if (isFiltered && !hasA && !hasB) return "";
      if (isUndated && !hasA && !hasB) return "";
      if (hasA || hasB) activeAnchorStages.push(s);
      var onlyAttr = "";
      if (isUndated || isFiltered) {
        onlyAttr = hasA && !hasB ? ' data-only="a"' : !hasA && hasB ? ' data-only="b"' : "";
      }
      return '<section class="stage' + (isUndated ? " stage-undated" : "") + '" id="stage-' + s.id + '"' + onlyAttr + ">" +
        '<div class="milestone" data-reach><h2>' + esc(s.name || (isUndated ? "没提具体年份的讲述" : "")) + "</h2></div>" +
        (isUndated ? '<p class="stage-note">这些过来人分享了真实的亲身经历，但原文里没有写具体是第几年</p>' : "") +
        (s.narration && !isFiltered ? '<div class="narration" data-reach><p class="bubble">' + esc(s.narration) +
          "<small>看山的旁白，由 AI 写成</small></p></div>" : "") +
        '<div class="lanes" data-show="' + state.pathShown + '">' +
        lane("a", s.id, counts, firstStageId, visibleCards, isFiltered, tierSimilar) +
        lane("b", s.id, counts, firstStageId, visibleCards, isFiltered, tierSimilar) +
        "</div></section>";
    }).join("");

    var showAssist = totalCards >= 8 || similarCount > 0;
    var assistHtml = "";
    if (showAssist && (canFilterSimilar || activeAnchorStages.length > 1)) {
      var filterHtml = canFilterSimilar
        ? '<div class="walk-filter" role="group" aria-label="筛选经历">' +
          '<button type="button" class="walk-filter-btn' + (!isFiltered ? " active" : "") +
          '" data-walk-filter="all" aria-pressed="' + (!isFiltered) + '">全部经历 (' + totalCards + ")</button>" +
          '<button type="button" class="walk-filter-btn' + (isFiltered ? " active" : "") +
          '" data-walk-filter="similar" aria-pressed="' + isFiltered + '">只看和我相似 (' + similarCount + ")</button>" +
          "</div>"
        : "";
      var anchorsHtml = activeAnchorStages.length
        ? '<nav class="walk-anchors" aria-label="按阶段跳转">' +
          activeAnchorStages.map(function (s, idx) {
            var label = s.id === 4 ? "没提具体年份" : (s.name || "");
            return (idx ? '<span class="walk-sep" aria-hidden="true">·</span>' : "") +
              '<button type="button" class="walk-anchor" data-jump-stage="' + s.id + '">' + esc(label) + "</button>";
          }).join("") + "</nav>"
        : "";
      assistHtml = '<div class="walk-assist">' + filterHtml + anchorsHtml + "</div>" +
        (isFiltered
          ? '<p class="walk-filter-note" role="status">当前只看和你相似的 ' + similarCount +
            ' 段经历<button type="button" class="link" data-walk-filter="all">显示全部</button></p>'
          : "");
    }

    var trailheads = ["a", "b"].map(function (path) {
      return '<div class="trailhead"><i class="blaze ' + path + '"></i><span>' + esc(D.paths[path].name) +
        "</span><small>" + counts[path] + " 段经历</small></div>";
    }).join("");
    var tabs = ["a", "b"].map(function (path) {
      return '<button type="button" data-path="' + path + '" title="' + esc(D.paths[path].name) + '" aria-pressed="' + (state.pathShown === path) +
        '"><i class="blaze ' + path + '"></i><span class="tab-name">' + esc(D.paths[path].name) +
        '</span><small class="tab-count">' + counts[path] + " 段</small></button>";
    }).join("");
    var otherSide = state.pathShown === "a" ? "b" : "a";
    var mobileSwitchHtml = counts[otherSide] > 0
      ? '<button type="button" class="btn quiet mobile-switch-path" data-path="' + otherSide + '">换看「' +
        esc(D.paths[otherSide].name) + "」（" + counts[otherSide] + " 段）</button>"
      : "";
    return '<div class="walk-head"><h1 class="display">' + chars(D.title) + "</h1>" +
      (state.tags.length ? '<p class="you">和你相似的排在前面 ' + state.tags.map(function (t) { return "<b>" + esc(t) + "</b>"; }).join("") + "</p>" : "") +
      walkBanner(allCounts) +
      assistHtml +
      "</div>" +
      '<div class="trailheads" id="trailheads" data-side="' + state.pathShown + '">' + trailheads + "</div>" +
      '<div class="path-tabs" role="group" aria-label="选择要看的路">' + tabs + "</div>" +
      '<div class="journey" id="journey" data-show="' + state.pathShown + '">' +
      '<svg class="roads" id="roads" aria-hidden="true"></svg>' +
      '<div class="trunk"><p><span class="trunk-desktop">往下滚，跟着看山走。路在这里分成两条</span>' +
      '<span class="trunk-mobile">往下滚，跟着看山走完这条路 · 点上方切换另一条</span></p></div>' +
      stages +
      '<div class="walker" id="walker" aria-hidden="true"><img data-kanshan="stroll" src="' + kanshan("stroll") + '" alt=""></div>' +
      "</div>" +
      '<div class="onward">' + mobileSwitchHtml +
      '<button type="button" class="btn" data-onward>走到头了，看岔路口地图</button></div>';
  }

  var road = null;
  function buildRoads() {
    var j = document.getElementById("journey");
    if (!j) return;
    var art = document.getElementById("roads");
    var jr = j.getBoundingClientRect();
    var W = jr.width, H = jr.height, small = W < 700, T = small ? 120 : 164, forkY = small ? 36 : 48, A = small ? 6 : 20;
    art.innerHTML = "";
    var prev = road;
    road = { j: j, H: H, lines: {}, side: prev ? prev.side : state.pathShown, reached: prev ? prev.reached : 0 };
    if (small) road.side = state.pathShown;

    ["a", "b"].forEach(function (p) {
      var first = j.querySelector(".lane." + p);
      if (!first || first.offsetParent === null) return;
      var cx = first.getBoundingClientRect().left - jr.left + (small ? 26 : 44);
      var ph = p === "a" ? 0 : Math.PI;
      function f(y) {
        if (y <= forkY) return W / 2;
        var sway = A * Math.sin((y - T) / 150 + ph);
        if (y >= T) return cx + sway;
        var t = (y - forkY) / (T - forkY), s = t * t * (3 - 2 * t);
        return W / 2 + (cx - W / 2) * s + sway * s;
      }
      var d = "", len = [0], px = f(0), py = 0, total = 0;
      for (var y = 0; y <= H; y += 6) {
        var x = f(y);
        d += (y ? "L" : "M") + x.toFixed(1) + " " + y;
        if (y) { total += Math.hypot(x - px, y - py); len.push(total); }
        px = x; py = y;
      }
      art.appendChild(svg("path", { "class": "bed", d: d }));
      art.appendChild(svg("path", { "class": "dash", d: d }));
      var done = svg("path", { "class": "done " + p, d: d, "stroke-dasharray": "0 99999" });
      art.appendChild(done);
      var stops = Array.prototype.map.call(j.querySelectorAll(".lane." + p + " [data-stop]"), function (el) {
        var y = el.getBoundingClientRect().top - jr.top + 40;
        var c = svg("circle", { "class": "stop " + p + (el.dataset.stop === "gap" ? " gap" : ""), cx: f(y), cy: y, r: 8 });
        return { el: el, y: y, c: c };
      });
      road.lines[p] = { f: f, len: len, done: done, stops: stops };
    });
    Object.keys(road.lines).forEach(function (p) { road.lines[p].stops.forEach(function (s) { art.appendChild(s.c); }); });
    art.appendChild(svg("circle", { "class": "origin", cx: W / 2, cy: 0, r: 9 }));
    road.reach = Array.prototype.map.call(j.querySelectorAll("[data-reach]"), function (el) {
      return { el: el, y: el.getBoundingClientRect().top - jr.top + 30 };
    });
    if (!road.lines[road.side]) road.side = Object.keys(road.lines)[0];
    stepRoad();
  }

  function stepRoad() {
    if (!road || state.screen !== "walk" || !document.body.contains(road.j)) return;
    var top = road.j.getBoundingClientRect().top;
    var y = Math.max(0, Math.min(road.H, window.innerHeight * 0.56 - top));
    if (calm) y = road.H;
    road.reached = Math.max(road.reached, y);
    Object.keys(road.lines).forEach(function (p) {
      var L = road.lines[p];
      L.done.setAttribute("stroke-dasharray", L.len[Math.min(L.len.length - 1, Math.round(y / 6))].toFixed(1) + " 99999");
      L.stops.forEach(function (s) {
        if (road.reached < s.y || s.el.classList.contains("in")) { s.c.classList.toggle("on", y >= s.y); return; }
        s.el.classList.add("in");
        s.c.classList.add("on");
        var n = s.el.querySelector("[data-count]");
        if (n && !calm) countTo(n, 0, +n.dataset.count, 800);
      });
    });
    road.reach.forEach(function (r) { if (road.reached >= r.y) r.el.classList.add("in"); });
    var w = document.getElementById("walker");
    var line = road.lines[road.side];
    if (!line || !w) return;
    var x = line.f(y);
    w.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px)";
    w.style.display = calm ? "none" : "";
  }

  function afterWalk() {
    road = null;
    if (!D) return;
    buildRoads();
    if (roadWatch) roadWatch.disconnect();
    if (window.ResizeObserver) {
      roadWatch = new ResizeObserver(function () { buildRoads(); });
      var journeyEl = document.getElementById("journey");
      if (journeyEl) roadWatch.observe(journeyEl);
    }
  }

  window.addEventListener("scroll", stepRoad, { passive: true });
  window.addEventListener("pointermove", function (e) {
    if (!road || calm || state.screen !== "walk" || window.innerWidth < 761) return;
    var side = e.clientX < window.innerWidth / 2 ? "a" : "b";
    if (side === road.side || !road.lines[side]) return;
    road.side = side;
    var w = document.getElementById("walker"), th = document.getElementById("trailheads");
    if (th) th.dataset.side = side;
    if (w) {
      w.classList.add("hop");
      stepRoad();
      setTimeout(function () { w.classList.remove("hop"); }, 560);
    }
  }, { passive: true });

  /* ---------- 地图 ---------- */
  function sources(ids) {
    if (!Array.isArray(ids) || !ids.length) return "";
    var links = ids.map(function (id) {
      var card = D.cards.find(function (item) { return item.id === id; });
      if (!card) return "";
      return '<button type="button" class="link" data-card="' + esc(id) + '">' + esc(card.author || "知乎用户") + "</button>";
    }).filter(Boolean);
    if (!links.length) return "";
    return '<span class="from">来自 ' + links.join("、") + " 的讲述</span>";
  }

  function tipMatchedTags(fromIds) {
    if (!state.tags.length || !Array.isArray(fromIds) || !fromIds.length) return [];
    var matched = [];
    fromIds.forEach(function (id) {
      var card = D && D.cards.find(function (item) { return item.id === id; });
      if (!card || !Array.isArray(card.tags)) return;
      card.tags.forEach(function (tag) {
        if (state.tags.includes(tag) && !matched.includes(tag)) matched.push(tag);
      });
    });
    return matched;
  }

  function mapCol(path) {
    var items = Array.isArray(D.map && D.map[path]) ? D.map[path] : [];
    var hasCards = D.cards.some(function (card) { return card.path === path; });
    var emptyMsg = hasCards ? "找到的讲述还不足以整理这条路的提醒。" : "这一条路，暂时还没有找到合适的亲身经历。";
    return '<div class="map-col"><h2><i class="blaze ' + path + '"></i>' + esc(D.paths[path].name) + "</h2>" +
      (items.length ? '<ol class="tips">' + items.map(function (m, i) {
        var matched = tipMatchedTags(m.from);
        var matchHtml = matched.length ? '<span class="tip-match">贴近你在意的：' + esc(matched.join("、")) + "</span>" : "";
        return '<li class="' + path + '" id="tip-' + path + i + '" data-tip="' + path + i + '" tabindex="-1"><span class="num">' + (i + 1) +
          "</span><div><strong>" + esc(m.text) + "</strong>" + matchHtml + sources(m.from) + "</div></li>";
      }).join("") + "</ol>" : '<p class="notice">' + esc(emptyMsg) + "</p>") + "</div>";
  }

  function mapRoute(path, line, tail) {
    var hasCards = D.cards.some(function (card) { return card.path === path; });
    var missingEnd = (D.gaps || []).some(function (gap) { return gap.path === path && gap.stage === 3; });
    var id = path === "a" ? "routeA" : "routeB";
    var extension = tail.slice(tail.indexOf("C"));
    if (!hasCards) return '<path class="unknown" id="' + id + '" d="' + line + extension + '"/>';
    var known = '<path class="route r' + path + '" id="' + id + '" pathLength="1" d="' + line;
    return missingEnd ? known + '"/><path class="unknown" d="M' + tail + '"/>' : known + extension + '"/>';
  }

  var chatStreamRaf = 0;

  function abortActiveChat() {
    if (chatStreamRaf) {
      cancelAnimationFrame(chatStreamRaf);
      chatStreamRaf = 0;
    }
    if (state.chat.abortCtrl) {
      try { state.chat.abortCtrl.abort(); } catch {}
      state.chat.abortCtrl = null;
    }
  }

  function resetChatState(journeyKey) {
    abortActiveChat();
    if (state.chat.journeyKey && state.chat.messages.length) {
      rememberChatForKey(state.chat.journeyKey, state.chat.messages);
    }
    state.chat.journeyKey = journeyKey || "";
    var saved = journeyKey && storageCache.chatsByKey[journeyKey];
    state.chat.messages = Array.isArray(saved) ? sanitizeStoredMessages(saved) : [];
    state.chat.draft = "";
    state.chat.pending = false;
    state.chat.stream = null;
    state.chat.reqId++;
    state.chat.error = "";
    state.chat.retryQuestion = "";
    state.chat.boundary = null;
  }

  function ensureChatJourney() {
    var key = (D && (D.id || D.title)) || "";
    if (key !== state.chat.journeyKey) resetChatState(key);
  }

  function buildMapChatPrompts(journey) {
    var pathA = (journey && journey.paths && journey.paths.a && journey.paths.a.name || "").trim();
    var pathB = (journey && journey.paths && journey.paths.b && journey.paths.b.name || "").trim();
    if (pathA && pathB) {
      return [
        "选了「" + pathA + "」的人，后来有人后悔吗？",
        "如果「" + pathB + "」没走顺，过来人后来怎么调整的？",
        "这两条路在收入、压力或发展上真实差别大吗？"
      ];
    }
    return [
      "走过这条路的人，后来有人后悔吗？",
      "如果一开始没走顺，过来人后来怎么调整的？",
      "这两条路在长期节奏和压力上真实差别大吗？"
    ];
  }

  function compactJourneyForChat(journey) {
    if (!journey) return null;
    var cards = (Array.isArray(journey.cards) ? journey.cards : []).slice(0, 20).map(function (c) {
      return {
        id: c.id,
        path: c.path,
        stage: c.stage,
        author: c.author,
        role: c.role || null,
        year: c.year || null,
        votes: typeof c.votes === "number" ? c.votes : null,
        text: Array.from(String(c.text || "")).slice(0, 260).join(""),
        url: c.url || null
      };
    });
    var stages = (Array.isArray(journey.stages) ? journey.stages : []).slice(0, 5).map(function (s) {
      return { id: s.id, name: s.name, narration: s.narration || "" };
    });
    var mapData = journey.map || {};
    return {
      title: journey.title || "",
      paths: {
        a: { name: (journey.paths && journey.paths.a && journey.paths.a.name) || "" },
        b: { name: (journey.paths && journey.paths.b && journey.paths.b.name) || "" }
      },
      cards: cards,
      stages: stages,
      map: {
        a: Array.isArray(mapData.a) ? mapData.a.slice(0, 4) : [],
        b: Array.isArray(mapData.b) ? mapData.b.slice(0, 4) : [],
        regrets: Array.isArray(mapData.regrets) ? mapData.regrets.slice(0, 5) : []
      }
    };
  }

  function resolveCiteIndex(inlineCitations, sourcesList) {
    var extMap = {};
    var cardMap = {};
    (Array.isArray(D && D.cards) ? D.cards : []).forEach(function (c) {
      if (c && c.id) cardMap[c.id] = c;
    });
    (Array.isArray(inlineCitations) ? inlineCitations : []).forEach(function (item) {
      if (!item || typeof item !== "object") return;
      var id = String(item.id || item.extId || item.cardId || "").trim();
      if (!id) return;
      if (item.kind === "card" || item.cardId) {
        if (!cardMap[id]) cardMap[id] = { id: id, author: item.label || item.author || "过来人" };
      } else if (item.url) {
        extMap[id] = item;
      }
    });
    (Array.isArray(sourcesList) ? sourcesList : []).forEach(function (s, idx) {
      if (!s || typeof s !== "object") return;
      if (s.url) {
        var key = String(s.id || s.extId || ("ext-" + (idx + 1))).trim();
        if (!extMap[key]) extMap[key] = s;
      }
    });
    return { cards: cardMap, exts: extMap };
  }

  function formatChatInline(text, citeIdx) {
    var html = esc(text).replace(/\*\*([^*\n]{1,60})\*\*/g, "<strong>$1</strong>");
    return html.replace(/\[(c|e):([^\]]{1,80})\]/g, function (_, kind, rawId) {
      var id = String(rawId || "").trim();
      if (!id) return "";
      if (kind === "c") {
        var card = citeIdx && citeIdx.cards && citeIdx.cards[id];
        if (!card) return "";
        var label = String(card.author || "过来人").trim();
        return '<button type="button" class="cite-pill cite-card" data-cite-card="' + esc(id) + '" title="点此在上方图谱定位原话">' + esc(label) + "</button>";
      }
      var ext = citeIdx && citeIdx.exts && citeIdx.exts[id];
      var href = ext ? safePublicHttpsUrl(ext.url) : "";
      if (!href) return "";
      var title = clipExcerpt(String(ext.label || ext.title || ext.site || "来源资料").trim(), 14);
      return '<a class="cite-pill cite-ext" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + "</a>";
    });
  }

  function renderChatAnswerHtml(rawText, inlineCitations, sourcesList) {
    var normalized = String(rawText || "").replace(/\r\n?/g, "\n").trim();
    if (!normalized) return "";
    var citeIdx = resolveCiteIndex(inlineCitations, sourcesList);
    var lines = normalized.split("\n");
    var blocks = [];
    var listType = "";
    var listItems = [];
    var paraLines = [];

    function flushPara() {
      if (!paraLines.length) return;
      blocks.push("<p>" + paraLines.map(function (l) { return formatChatInline(l, citeIdx); }).join("<br>") + "</p>");
      paraLines = [];
    }
    function flushList() {
      if (!listItems.length) return;
      var tag = listType === "ol" ? "ol" : "ul";
      blocks.push("<" + tag + ">" + listItems.map(function (item) {
        return "<li>" + formatChatInline(item, citeIdx) + "</li>";
      }).join("") + "</" + tag + ">");
      listType = "";
      listItems = [];
    }

    lines.forEach(function (rawLine) {
      var line = rawLine.trim();
      if (!line) {
        flushPara();
        flushList();
        return;
      }
      var ulMatch = /^(?:[-*•·])\s+(.+)$/.exec(line);
      var olMatch = /^\d+[.、)）]\s*(.+)$/.exec(line);
      if (ulMatch) {
        flushPara();
        if (listType && listType !== "ul") flushList();
        listType = "ul";
        listItems.push(ulMatch[1].trim());
        return;
      }
      if (olMatch) {
        flushPara();
        if (listType && listType !== "ol") flushList();
        listType = "ol";
        listItems.push(olMatch[1].trim());
        return;
      }
      flushList();
      var headMatch = /^#{1,4}\s+(.+)$/.exec(line);
      if (headMatch) {
        flushPara();
        blocks.push("<p><strong>" + esc(headMatch[1].trim()) + "</strong></p>");
        return;
      }
      paraLines.push(line);
    });
    flushPara();
    flushList();
    return blocks.join("");
  }

  function renderChatSourcesHtml(sourcesList) {
    if (!Array.isArray(sourcesList) || !sourcesList.length) return "";
    var cards = (D && Array.isArray(D.cards)) ? D.cards : [];
    var items = [];
    sourcesList.forEach(function (s) {
      if (!s || typeof s !== "object") return;
      if (s.kind === "card") {
        var cardId = String(s.cardId || "").trim();
        var matched = cards.find(function (c) { return c.id === cardId; });
        if (!matched) return;
        var label = String(s.label || s.title || ((matched.author || "知乎用户") + " 的讲述")).trim();
        items.push('<button type="button" class="link chat-source-item" data-card="' + esc(matched.id) + '">' + esc(label) + "</button>");
        return;
      }
      if (s.kind === "zhihu" || s.kind === "web" || s.kind === "zhida") {
        var safeUrl = safePublicHttpsUrl(s.url);
        if (!safeUrl) return;
        var site = String(s.site || (s.kind === "zhihu" ? "知乎" : s.kind === "zhida" ? "知乎直答" : "")).trim();
        var title = String(s.title || site || "公开资料").trim();
        var suffix = site && !title.includes(site) ? '<span class="chat-source-site">（' + esc(site) + "）</span>" : "";
        items.push('<a class="link chat-source-item" href="' + esc(safeUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(title) + suffix + "</a>");
      }
    });
    if (!items.length) return "";
    return '<div class="chat-sources"><span class="chat-sources-label">参考经历与资料</span><div class="chat-source-list">' + items.join("") + "</div></div>";
  }

  function appendCaretHtml(html) {
    var caret = '<span class="chat-stream-caret" aria-hidden="true"></span>';
    if (!html) return "";
    if (/(<\/(?:p|li)>(?:<\/(?:ul|ol)>)?)$/.test(html)) {
      return html.replace(/(<\/(?:p|li)>(?:<\/(?:ul|ol)>)?)$/, caret + "$1");
    }
    return html + caret;
  }

  function renderStreamPillsHtml(stream) {
    var s = stream || {};
    var pills = [];
    var hasCards = Boolean(D && Array.isArray(D.cards) && D.cards.length > 0);
    var hasText = Boolean(s.text && s.text.length > 0);

    if (s.scope === "page_only") {
      if (hasCards) {
        pills.push('<span class="chat-pill done"><i class="chat-pill-dot" aria-hidden="true"></i>本页经历</span>');
      }
      if (!hasText) {
        pills.push('<span class="chat-stream-status"><span class="chat-thinking"><span class="chat-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>正在结合这页的经历整理…</span></span></span>');
      }
      return pills.join("");
    }

    if (s.scope === "full") {
      if (hasCards) {
        pills.push('<span class="chat-pill done"><i class="chat-pill-dot" aria-hidden="true"></i>本页经历</span>');
      }
      var prog = s.progress || {};
      var defs = [
        { key: "zhida", label: "知乎直答" },
        { key: "zhihu_search", label: "知乎搜索" },
        { key: "global_search", label: "全网搜索" }
      ];
      defs.forEach(function (def) {
        var entry = prog[def.key];
        if (!entry) {
          if (s.stage === "answering") return;
          pills.push('<span class="chat-pill pending"><i class="chat-pill-dot" aria-hidden="true"></i>' + esc(def.label) + " · 查找中</span>");
          return;
        }
        if (entry.status === "done") {
          var text = def.key === "zhida"
            ? def.label + " · 已参考"
            : (entry.count > 0 ? def.label + " · 查到 " + entry.count + " 篇" : def.label + " · 无新增");
          var cls = (def.key === "zhida" || entry.count > 0) ? "done" : "muted";
          pills.push('<span class="chat-pill ' + cls + '"><i class="chat-pill-dot" aria-hidden="true"></i>' + esc(text) + "</span>");
        } else if (entry.status === "skipped") {
          pills.push('<span class="chat-pill muted"><i class="chat-pill-dot" aria-hidden="true"></i>' + esc(def.label) + " · 已跳过</span>");
        } else {
          pills.push('<span class="chat-pill muted"><i class="chat-pill-dot" aria-hidden="true"></i>' + esc(def.label) + " · 暂未返回</span>");
        }
      });
      if (!hasText) {
        var statusText = s.stage === "answering"
          ? "资料已找齐，看山正在整理回答…"
          : "正在查找知乎直答与公开资料…";
        pills.push('<span class="chat-stream-status"><span class="chat-thinking"><span class="chat-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>' + esc(statusText) + "</span></span></span>");
      }
      return pills.join("");
    }

    if (!hasText) {
      return '<span class="chat-stream-status"><span class="chat-thinking"><span class="chat-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>看山正在翻找本页经历、知乎直答和全网资料…</span></span></span>';
    }
    return "";
  }

  function renderChatTracksHtml(tracks, inlineCitations, sourcesList, streaming) {
    if (!tracks || typeof tracks !== "object") return "";
    var aText = typeof tracks.a === "string" ? tracks.a.trim() : "";
    var bText = typeof tracks.b === "string" ? tracks.b.trim() : "";
    var cText = typeof tracks.cross === "string" ? tracks.cross.trim() : "";
    if (!aText && !bText && !cText) return "";
    var nameA = (D && D.paths && D.paths.a && D.paths.a.name) || "蓝路";
    var nameB = (D && D.paths && D.paths.b && D.paths.b.name) || "黄路";
    var cols = [];
    if (aText || streaming) {
      cols.push({ key: "a", title: nameA + " · 亲历视角", text: aText });
    }
    if (bText || streaming) {
      cols.push({ key: "b", title: nameB + " · 亲历视角", text: bText });
    }
    if (cText) {
      cols.push({ key: "cross", title: "中途改道视角", text: cText });
    }
    if (!cols.length) return "";
    return '<div class="roundtable" data-cols="' + cols.length + '">' + cols.map(function (col) {
      var body = col.text
        ? renderChatAnswerHtml(col.text, inlineCitations, sourcesList)
        : '<p class="rt-pending">正在整理这一路的亲历线索…</p>';
      if (streaming && col.text) body = appendCaretHtml(body);
      return '<section class="rt-col rt-' + col.key + '">' +
        '<header class="rt-head"><i class="rt-dot rt-' + col.key + '" aria-hidden="true"></i><span>' + esc(col.title) + "</span></header>" +
        '<div class="rt-body">' + body + "</div></section>";
    }).join("") + "</div>";
  }

  function formatChatCopyText(msg) {
    if (!msg) return "";
    var parts = [];
    if (msg.tracks && (msg.tracks.a || msg.tracks.b || msg.tracks.cross)) {
      var nA = (D && D.paths && D.paths.a && D.paths.a.name) || "路线一";
      var nB = (D && D.paths && D.paths.b && D.paths.b.name) || "路线二";
      if (msg.tracks.a) parts.push("【" + nA + " · 亲历视角】\n" + msg.tracks.a.trim());
      if (msg.tracks.b) parts.push("【" + nB + " · 亲历视角】\n" + msg.tracks.b.trim());
      if (msg.tracks.cross) parts.push("【中途改道视角】\n" + msg.tracks.cross.trim());
    } else if (typeof msg.text === "string" && msg.text.trim()) {
      parts.push(msg.text.trim());
    }
    if (!parts.length) return "";
    var lines = [parts.join("\n\n").replace(/\[(?:c|e):[^\]]+\]/g, "")];
    var srcList = Array.isArray(msg.sources) ? msg.sources : [];
    var cards = (D && Array.isArray(D.cards)) ? D.cards : [];
    var refLines = [];
    srcList.forEach(function (s) {
      if (!s || typeof s !== "object") return;
      if (s.kind === "card") {
        var card = cards.find(function (c) { return c.id === s.cardId; });
        var label = String(s.label || s.title || (card ? (card.author || "知乎用户") + " 的讲述" : "")).trim();
        var cardUrl = safeZhihuUrl((card && card.url) || s.url);
        if (label) refLines.push("- " + label + (cardUrl ? " " + cardUrl : ""));
      } else if (s.kind === "zhihu" || s.kind === "web" || s.kind === "zhida") {
        var url = safePublicHttpsUrl(s.url);
        if (!url) return;
        var site = String(s.site || (s.kind === "zhihu" ? "知乎" : s.kind === "zhida" ? "知乎直答" : "")).trim();
        var title = String(s.title || site || "公开资料").trim();
        var suffix = site && !title.includes(site) ? "（" + site + "）" : "";
        refLines.push("- " + title + suffix + " " + url);
      }
    });
    if (refLines.length) {
      lines.push("", "参考经历与资料：", refLines.join("\n"));
    }
    return lines.join("\n");
  }

  function renderMapChatInner() {
    ensureChatJourney();
    var chat = state.chat;
    var prompts = buildMapChatPrompts(D);
    var promptsHtml = (!chat.messages.length && !chat.pending)
      ? '<div class="chat-prompts" role="group" aria-label="可以先问看山的问题">' +
        prompts.map(function (q) {
          return '<button type="button" class="chat-prompt-chip" data-chat-prompt="' + esc(q) + '">' + esc(q) + "</button>";
        }).join("") + "</div>"
      : "";

    var lastAssistantIdx = -1;
    chat.messages.forEach(function (m, idx) {
      if (m.role === "assistant") lastAssistantIdx = idx;
    });

    var threadHtml = chat.messages.map(function (m, idx) {
      if (m.role === "user") {
        return '<div class="chat-msg user">' + esc(m.text) + "</div>";
      }
      var caps = Array.isArray(m.capabilities) ? m.capabilities.filter(Boolean) : [];
      var capsFootHtml = caps.length
        ? '<span class="chat-caps-foot">参考能力：' + esc(caps.join(" · ")) + "</span>"
        : "";
      var stoppedHtml = m.stopped ? '<span class="chat-stopped-tag">已停止生成</span>' : "";
      var followUps = (idx === lastAssistantIdx && !chat.pending && Array.isArray(m.followUps))
        ? m.followUps.filter(Boolean)
        : [];
      var followUpsHtml = followUps.length
        ? '<div class="chat-followups" role="group" aria-label="可以继续追问">' +
          followUps.map(function (q) {
            return '<button type="button" class="chat-followup-chip" data-chat-prompt="' + esc(q) + '">' + esc(q) + "</button>";
          }).join("") + "</div>"
        : "";
      var msgBodyHtml = renderChatTracksHtml(m.tracks, m.inlineCitations, m.sources, false) ||
        renderChatAnswerHtml(m.text, m.inlineCitations, m.sources);
      return '<article class="chat-msg assistant">' +
        '<div class="chat-msg-head"><span class="chat-author">看山</span><span class="chat-ai-mark">由 AI 写成</span>' +
        stoppedHtml + "</div>" +
        '<div class="chat-body">' + msgBodyHtml + "</div>" +
        renderChatSourcesHtml(m.sources) +
        '<div class="chat-msg-foot">' + capsFootHtml +
        '<button type="button" class="link chat-copy-btn" data-copy-chat="' + idx + '">复制这段回答</button></div>' +
        followUpsHtml +
        "</article>";
    }).join("");

    if (chat.pending) {
      var streamObj = chat.stream || {};
      var hasTrackDelta = Boolean(streamObj.tracks && (streamObj.tracks.a || streamObj.tracks.b || streamObj.tracks.cross));
      var streamBodyHtml = hasTrackDelta
        ? renderChatTracksHtml(streamObj.tracks, streamObj.inlineCitations, null, true)
        : (streamObj.text ? appendCaretHtml(renderChatAnswerHtml(streamObj.text, streamObj.inlineCitations)) : "");
      threadHtml += '<article class="chat-msg assistant is-thinking is-streaming" id="chatStreamingMsg" role="status">' +
        '<div class="chat-msg-head"><span class="chat-author">看山</span><span class="chat-ai-mark">由 AI 写成</span></div>' +
        '<div class="chat-stream-pills" id="chatStreamPills">' + renderStreamPillsHtml(streamObj) + "</div>" +
        '<div class="chat-body" id="chatStreamBody">' + streamBodyHtml + "</div></article>";
    }

    var errHtml = "";
    if (chat.error) {
      errHtml = esc(chat.error) +
        (chat.retryQuestion ? ' <button type="button" class="link" data-retry-chat>再试一次</button>' : "");
    }

    var actionBtnHtml = chat.pending
      ? '<button type="button" class="btn quiet chat-stop" data-stop-chat>停止回答</button>'
      : '<button type="submit" class="btn chat-submit">问看山</button>';

    return '<div class="map-chat-card">' +
      '<div class="chat-head">' +
      '<img class="chat-guide" data-kanshan="idle" src="' + kanshan("idle") + '" alt="">' +
      "<div><h2>还有想问的？接着问看山</h2>" +
      '<p class="chat-sub">结合这页经历、知乎直答与全网检索回答你 · <span class="chat-ai-mark">由 AI 写成</span></p></div>' +
      "</div>" +
      promptsHtml +
      '<div class="chat-thread" id="chatThread" aria-live="polite">' + threadHtml + "</div>" +
      '<div id="chatBoundary">' + renderBoundaryCard(chat.boundary, { resetAttr: "data-clear-chat-boundary" }) + "</div>" +
      '<p class="notice chat-error" id="chatError" role="status"' + (chat.error ? "" : " hidden") + ">" + errHtml + "</p>" +
      '<form class="chat-form" id="mapChatForm" novalidate>' +
      '<label class="sr-only" for="mapChatInput">接着向看山提问</label>' +
      '<div class="chat-row">' +
      '<input id="mapChatInput" name="question" type="text" maxlength="300" autocomplete="off"' +
      ' placeholder="比如：走这条路前两年最容易踩哪些坑？如果选错了怎么调整？" value="' + esc(chat.draft) + '"' +
      (chat.pending ? " disabled" : "") + ">" +
      actionBtnHtml +
      "</div></form></div>";
  }

  function refreshMapChat(opts) {
    var holder = document.getElementById("mapChat");
    if (!holder) return;
    holder.innerHTML = renderMapChatInner();
    if (opts && opts.scrollToLatest) {
      var target = holder.querySelector(".chat-msg:last-child") ||
        holder.querySelector(".boundary-card") ||
        holder.querySelector("#chatError:not([hidden])");
      if (target) {
        var scrollBlock = (
          (target.classList.contains("assistant") && !target.classList.contains("is-thinking")) ||
          target.classList.contains("boundary-card")
        ) ? "start" : "nearest";
        target.scrollIntoView({ block: scrollBlock, behavior: calm ? "auto" : "smooth" });
      }
    }
    if (opts && opts.focusInput) {
      var input = document.getElementById("mapChatInput");
      if (input && !input.disabled) input.focus({ preventScroll: true });
    }
  }

  function updateStreamingPillsDom() {
    if (state.screen !== "map" || !state.chat.pending || !state.chat.stream) return;
    var pillsEl = document.getElementById("chatStreamPills");
    if (pillsEl) pillsEl.innerHTML = renderStreamPillsHtml(state.chat.stream);
  }

  function scheduleStreamingBodyPaint() {
    if (chatStreamRaf || state.screen !== "map" || !state.chat.pending || !state.chat.stream) return;
    var paint = function () {
      chatStreamRaf = 0;
      if (state.screen !== "map" || !state.chat.pending || !state.chat.stream) return;
      var bodyEl = document.getElementById("chatStreamBody");
      if (bodyEl) {
        var s = state.chat.stream;
        var hasTracks = Boolean(s.tracks && (s.tracks.a || s.tracks.b || s.tracks.cross));
        bodyEl.innerHTML = hasTracks
          ? renderChatTracksHtml(s.tracks, s.inlineCitations, null, true)
          : appendCaretHtml(renderChatAnswerHtml(s.text, s.inlineCitations));
      }
    };
    if (calm) paint();
    else chatStreamRaf = requestAnimationFrame(paint);
  }

  function dispatchSseFrame(rawFrame, onEvent) {
    var lines = rawFrame.split(/\r?\n/);
    var eventName = "message";
    var dataLines = [];
    lines.forEach(function (line) {
      if (!line || line.startsWith(":")) return;
      var colon = line.indexOf(":");
      var field = colon === -1 ? line : line.slice(0, colon);
      var value = colon === -1 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") eventName = value || "message";
      else if (field === "data") dataLines.push(value);
    });
    if (!dataLines.length) return;
    var rawData = dataLines.join("\n");
    var parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch {}
    onEvent(eventName, parsed);
  }

  async function postChatStream(payload, signal, onEvent) {
    var response;
    try {
      response = await fetch("/api/chat/stream", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "Accept": "text/event-stream"
        },
        body: JSON.stringify(payload),
        signal: signal
      });
    } catch (error) {
      if (signal && signal.aborted) {
        var abortErr = new Error("ABORTED");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      throw makeApiError("网络连接断开，请稍后再试。", "NETWORK_ERROR", 0);
    }

    if (!response.ok) {
      var errText = "";
      try { errText = await response.text(); } catch {}
      var errJson = null;
      if (errText) {
        try { errJson = JSON.parse(errText); } catch {}
      }
      var errObj = (errJson && errJson.error) || {};
      var fallbackMsg = response.status === 429
        ? "今天和看山聊的次数已用完，可以先看看上面的经历和地图。"
        : response.status >= 500
          ? "服务暂时忙不过来，请稍后再试。"
          : "这次没能接通，请稍后再试。";
      var fallbackCode = response.status === 429 ? "VISITOR_LIMIT" : "HTTP_ERROR";
      throw makeApiError(errObj.message || fallbackMsg, errObj.code || fallbackCode, response.status, errObj.risk);
    }

    var contentType = (response.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("text/event-stream") || !response.body || !response.body.getReader) {
      var json = await response.json();
      onEvent("done", json);
      return json;
    }

    var reader = response.body.getReader();
    var decoder = new TextDecoder("utf-8");
    var buffer = "";
    var doneResult = null;
    var streamErr = null;

    function handleEvent(evName, data) {
      if (evName === "done") {
        doneResult = data;
      } else if (evName === "error") {
        var errInfo = (data && data.error) || data || {};
        streamErr = makeApiError(
          errInfo.message || "看山这次没整理完回答，请稍后再试。",
          errInfo.code || "MODEL_ERROR",
          errInfo.code === "TOPIC_BOUNDARY" ? 422 : 502,
          errInfo.risk
        );
      }
      onEvent(evName, data);
    }

    try {
      while (true) {
        var chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        var frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() || "";
        for (var i = 0; i < frames.length; i++) {
          if (frames[i].trim()) dispatchSseFrame(frames[i], handleEvent);
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) dispatchSseFrame(buffer, handleEvent);
    } catch (readErr) {
      if (signal && signal.aborted) {
        var aborted = new Error("ABORTED");
        aborted.name = "AbortError";
        throw aborted;
      }
      throw makeApiError("和看山的连接中断了，请再试一次。", "NETWORK_ERROR", 0);
    }

    if (streamErr) throw streamErr;
    return doneResult;
  }

  function stopMapChat() {
    if (!state.chat.pending) return;
    var streamObj = state.chat.stream;
    var partialText = streamObj && typeof streamObj.text === "string" ? streamObj.text.trim() : "";
    var partialCaps = streamObj && Array.isArray(streamObj.capabilities) ? streamObj.capabilities.slice() : [];
    state.chat.reqId++;
    abortActiveChat();
    state.chat.pending = false;
    state.chat.stream = null;

    if (partialText) {
      state.chat.messages.push({
        role: "assistant",
        text: partialText,
        capabilities: partialCaps,
        sources: [],
        followUps: [],
        stopped: true
      });
    } else if (state.chat.messages.length && state.chat.messages[state.chat.messages.length - 1].role === "user") {
      var popped = state.chat.messages.pop();
      state.chat.draft = popped.text || "";
    }
    persistSession();
    if (state.screen === "map") refreshMapChat({ focusInput: true });
  }

  async function sendMapChat(rawQuestion) {
    if (!D || state.chat.pending) return;
    ensureChatJourney();
    var question = String(rawQuestion || "").trim();
    state.chat.error = "";
    state.chat.retryQuestion = "";
    state.chat.boundary = null;

    var len = Array.from(question).length;
    if (!len) {
      state.chat.error = "先写一句你想问看山的话，或者直接点上面的建议问题。";
      refreshMapChat({ focusInput: true });
      return;
    }
    if (len < 2 && !CRISIS_SHORT_RE.test(question)) {
      state.chat.draft = question;
      state.chat.error = "请至少写 2 个字，说清你想继续问看山什么。";
      refreshMapChat({ focusInput: true });
      return;
    }
    if (len > 300) {
      state.chat.draft = question;
      state.chat.error = "问题请控制在 300 字以内。";
      refreshMapChat({ focusInput: true });
      return;
    }

    var history = state.chat.messages.slice(-12).map(function (m) {
      return { role: m.role, text: Array.from(String(m.text || "")).slice(0, 400).join("") };
    });

    abortActiveChat();
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    state.chat.messages.push({ role: "user", text: question });
    state.chat.draft = "";
    state.chat.pending = true;
    state.chat.abortCtrl = controller;
    state.chat.stream = {
      scope: "",
      stage: "routing",
      progress: {},
      capabilities: [],
      text: "",
      tracks: { a: "", b: "", cross: "" },
      inlineCitations: [],
      scrolledOnFirstDelta: false
    };
    var reqId = ++state.chat.reqId;
    var journeySnapshot = D;
    var profilePayload = {
      situation: state.situation || (journeySnapshot && journeySnapshot.title) || "",
      tags: Array.isArray(state.tags) ? state.tags.slice() : [],
      sliderWeights: Object.assign({}, state.sliderWeights)
    };
    refreshMapChat({ scrollToLatest: true });

    function onStreamEvent(evName, payload) {
      if (reqId !== state.chat.reqId || !state.chat.stream) return;
      var s = state.chat.stream;
      if (evName === "status" && payload && typeof payload === "object") {
        if (payload.stage) s.stage = payload.stage;
        if (payload.scope) s.scope = payload.scope;
        if (Array.isArray(payload.capabilities)) s.capabilities = payload.capabilities.slice();
        updateStreamingPillsDom();
      } else if (evName === "progress" && payload && typeof payload === "object" && payload.capability) {
        s.progress[payload.capability] = {
          label: payload.label || payload.capability,
          status: payload.status || "done",
          count: Math.max(0, Number(payload.count) || 0)
        };
        updateStreamingPillsDom();
      } else if (evName === "track_delta" && payload && typeof payload.text === "string" && payload.text) {
        var trKey = payload.track === "a" || payload.track === "b" || payload.track === "cross" ? payload.track : "";
        if (!trKey) return;
        var wasEmptyTrack = !s.text && !s.tracks.a && !s.tracks.b && !s.tracks.cross;
        s.tracks[trKey] = (s.tracks[trKey] || "") + payload.text;
        if (wasEmptyTrack) {
          updateStreamingPillsDom();
          if (state.screen === "map" && !s.scrolledOnFirstDelta) {
            s.scrolledOnFirstDelta = true;
            var streamMsgT = document.getElementById("chatStreamingMsg");
            if (streamMsgT) streamMsgT.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
          }
        }
        scheduleStreamingBodyPaint();
      } else if (evName === "delta" && payload && typeof payload.text === "string" && payload.text) {
        var wasEmpty = !s.text && !s.tracks.a && !s.tracks.b && !s.tracks.cross;
        s.text += payload.text;
        if (wasEmpty) {
          updateStreamingPillsDom();
          if (state.screen === "map" && !s.scrolledOnFirstDelta) {
            s.scrolledOnFirstDelta = true;
            var streamMsg = document.getElementById("chatStreamingMsg");
            if (streamMsg) {
              streamMsg.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
            }
          }
        }
        scheduleStreamingBodyPaint();
      }
    }

    try {
      var reply;
      var signal = controller ? controller.signal : undefined;
      if (journeySnapshot && journeySnapshot.id) {
        try {
          reply = await postChatStream({
            journeyId: journeySnapshot.id,
            question: question,
            history: history,
            profile: profilePayload
          }, signal, onStreamEvent);
        } catch (firstError) {
          if (firstError && firstError.status === 404 && firstError.code === "NOT_FOUND") {
            reply = await postChatStream({
              question: question,
              history: history,
              profile: profilePayload,
              journey: compactJourneyForChat(journeySnapshot)
            }, signal, onStreamEvent);
          } else {
            throw firstError;
          }
        }
      } else {
        reply = await postChatStream({
          question: question,
          history: history,
          profile: profilePayload,
          journey: compactJourneyForChat(journeySnapshot)
        }, signal, onStreamEvent);
      }

      if (reqId !== state.chat.reqId) return;
      if (chatStreamRaf) {
        cancelAnimationFrame(chatStreamRaf);
        chatStreamRaf = 0;
      }
      var finalStreamText = state.chat.stream ? state.chat.stream.text.trim() : "";
      var streamTracks = state.chat.stream ? state.chat.stream.tracks : null;
      var rawTracks = (reply && reply.tracks && typeof reply.tracks === "object") ? reply.tracks : streamTracks;
      var finalTracks = rawTracks && (rawTracks.a || rawTracks.b || rawTracks.cross)
        ? {
          a: String(rawTracks.a || "").trim(),
          b: String(rawTracks.b || "").trim(),
          cross: String(rawTracks.cross || "").trim()
        }
        : null;
      var finalAnswer = String((reply && reply.answer) || finalStreamText ||
        (finalTracks ? [finalTracks.a, finalTracks.b, finalTracks.cross].filter(Boolean).join("\n\n") : "")).trim() ||
        "看山暂时没整理出合适的内容，可以换个问法再试试。";
      state.chat.pending = false;
      state.chat.abortCtrl = null;
      state.chat.stream = null;
      state.chat.messages.push({
        role: "assistant",
        text: finalAnswer,
        tracks: finalTracks,
        inlineCitations: Array.isArray(reply && reply.inlineCitations) ? reply.inlineCitations : [],
        capabilities: Array.isArray(reply && reply.capabilities) ? reply.capabilities : [],
        sources: Array.isArray(reply && reply.sources) ? reply.sources : [],
        followUps: Array.isArray(reply && reply.followUps) ? reply.followUps : []
      });
      persistSession();
      if (state.screen === "map") refreshMapChat({ scrollToLatest: true });
    } catch (error) {
      if (reqId !== state.chat.reqId) return;
      if (chatStreamRaf) {
        cancelAnimationFrame(chatStreamRaf);
        chatStreamRaf = 0;
      }
      var partial = state.chat.stream ? state.chat.stream.text.trim() : "";
      var partialCaps = state.chat.stream && Array.isArray(state.chat.stream.capabilities)
        ? state.chat.stream.capabilities.slice()
        : [];
      state.chat.pending = false;
      state.chat.abortCtrl = null;
      state.chat.stream = null;

      if (error && error.name === "AbortError") {
        if (partial) {
          state.chat.messages.push({
            role: "assistant",
            text: partial,
            capabilities: partialCaps,
            sources: [],
            followUps: [],
            stopped: true
          });
        } else if (state.chat.messages.length && state.chat.messages[state.chat.messages.length - 1].role === "user") {
          state.chat.messages.pop();
          state.chat.draft = question;
        }
        persistSession();
        if (state.screen === "map") refreshMapChat({ focusInput: true });
        return;
      }

      if (error && error.code === "TOPIC_BOUNDARY") {
        if (state.chat.messages.length && state.chat.messages[state.chat.messages.length - 1].role === "user") {
          state.chat.messages.pop();
        }
        state.chat.boundary = { risk: error.risk || "", message: error.message };
        state.chat.draft = "";
      } else if (partial) {
        state.chat.messages.push({
          role: "assistant",
          text: partial,
          capabilities: partialCaps,
          sources: [],
          followUps: [],
          stopped: true
        });
        state.chat.error = (error && error.message) || "回答因连接中断提前结束，可以再试一次。";
        state.chat.retryQuestion = question;
      } else {
        if (state.chat.messages.length && state.chat.messages[state.chat.messages.length - 1].role === "user") {
          state.chat.messages.pop();
        }
        if (error && error.code === "CHAT_QUESTION_REQUIRED") {
          state.chat.draft = question;
          state.chat.error = error.message || "请用 2 到 300 字说说你想继续问看山的问题。";
        } else if (error && (isQuotaCode(error.code) || error.status === 429)) {
          state.chat.draft = question;
          state.chat.error = error.message || "今天和看山聊的次数已用完，可以先看看上面的经历和地图。";
        } else {
          state.chat.draft = question;
          state.chat.error = (error && error.message) || "看山这次没能连上，请稍后再试。";
          state.chat.retryQuestion = question;
        }
      }
      persistSession();
      if (state.screen === "map") refreshMapChat({ scrollToLatest: true });
    }
  }

  function validMapTransitions() {
    var list = Array.isArray(D && D.map && D.map.transitions) ? D.map.transitions : [];
    return list.filter(function (tr) {
      return tr && (tr.from === "a" || tr.from === "b") && (tr.to === "a" || tr.to === "b") &&
        tr.from !== tr.to && D.paths && D.paths[tr.from] && D.paths[tr.to] && tr.summary;
    }).slice(0, 4);
  }

  function renderRankedVoicesHtml(computed) {
    if (!D || !Array.isArray(D.cards) || !D.cards.length) return "";
    var cardById = new Map(D.cards.map(function (c) { return [c.id, c]; }));
    var order = (computed && Array.isArray(computed.rankedCardIds) && computed.rankedCardIds.length)
      ? computed.rankedCardIds
      : D.cards.map(function (c) { return c.id; });
    var drivers = (computed && computed.drivers) || {};
    var topCards = order.map(function (id) { return cardById.get(id); }).filter(Boolean).slice(0, 6);
    return topCards.map(function (c) {
      var pName = (D.paths && D.paths[c.path] && D.paths[c.path].name) || "";
      var stLbl = STAGE_TITLES[c.stage] || "";
      var drv = drivers[c.id];
      var hasCtx = Boolean((c.contextBefore && String(c.contextBefore).trim()) || (c.contextAfter && String(c.contextAfter).trim()));
      var ctxOpen = Boolean(state.expandedCards[c.id]);
      var href = safeZhihuUrl(c.url);
      return '<article class="ranked-card" data-ranked-id="' + esc(c.id) + '">' +
        '<div class="ranked-head">' +
        '<span class="ranked-path path-' + esc(c.path) + '">' + esc(pName) + "</span>" +
        "<b>" + esc(c.author || "知乎用户") + "</b>" +
        (stLbl ? '<span class="ranked-stage">' + esc(stLbl) + "</span>" : "") +
        '<span class="checked">' + (c.isUserPin ? "你的新路标 · 待发回知乎" : "原话已核对") + "</span></div>" +
        (drv && drv.evidence ? '<p class="ranked-driver">命中「' + esc(drv.label) + "」原话：" + esc(clipExcerpt(drv.evidence, 46)) + "</p>" : "") +
        (ctxOpen && c.contextBefore ? '<p class="voice-ctx">上文：' + esc(c.contextBefore) + "</p>" : "") +
        '<p class="ranked-quote">' + esc(clipExcerpt(c.text, 108)) + "</p>" +
        (ctxOpen && c.contextAfter ? '<p class="voice-ctx">下文：' + esc(c.contextAfter) + "</p>" : "") +
        '<div class="ranked-foot">' +
        '<button type="button" class="link" data-cite-card="' + esc(c.id) + '">在图上定位</button>' +
        '<button type="button" class="link" data-map-counter="' + esc(c.id) + '">找个反例</button>' +
        (hasCtx ? '<button type="button" class="link" data-toggle-ctx="' + esc(c.id) + '">' + (ctxOpen ? "收起上下文" : "展开上下文") + "</button>" : "") +
        (href ? '<a class="link" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">看原回答</a>' : "") +
        "</div></article>";
    }).join("");
  }

  function map() {
    if (!D || !Array.isArray(D.cards)) {
      return '<section class="search"><p class="notice" role="status">正在加载这张岔路口地图…</p></section>';
    }
    ensureChatJourney();
    var dots = Array.from({ length: D.cards.length }, function (_, i) {
      return '<i class="wrote" style="--i:' + i + '"></i>';
    }).join("");

    var regrets = ((D.map && D.map.regrets) || []).map(function (r) {
      if (!D.paths[r.path]) return "";
      var pathName = D.paths[r.path].name;
      var askRegret = "关于「" + pathName + "」里提到「" + clipExcerpt(r.text, 28) + "」的后悔经历，过来人一般是怎么应对或调整的？";
      var srcHtml = sources(r.from);
      var footLine = srcHtml
        ? srcHtml.replace(/<\/span>$/, '<span class="sep">·</span><button type="button" class="link" data-ask-about="' + esc(askRegret) + '">就这段问看山</button></span>')
        : '<span class="from"><button type="button" class="link" data-ask-about="' + esc(askRegret) + '">就这段问看山</button></span>';
      return '<div class="regret"><b>' + esc(pathName) + "</b><p>" + esc(r.text) + footLine + "</p></div>";
    }).filter(Boolean).join("");

    var transitions = validMapTransitions();
    var transitionsHtml = transitions.length
      ? '<div class="block" id="transitionsBlock"><h2>走着走着换了路的人 <small class="block-sub">由 AI 从原文中整理</small></h2>' +
        '<div class="trans-list">' + transitions.map(function (tr, idx) {
          var fromName = D.paths[tr.from].name;
          var toName = D.paths[tr.to].name;
          var card = D.cards.find(function (c) { return c.id === tr.card; });
          var author = tr.author || (card && card.author) || "知乎用户";
          var safeUrl = safeZhihuUrl(tr.url || (card && card.url));
          var article = isArticleUrl(safeUrl);
          var askTrans = "像这样从「" + fromName + "」中途换到「" + toName + "」（" + clipExcerpt(tr.summary, 24) + "），实际转型难度大吗？";
          var metaParts = [];
          if (card) {
            metaParts.push('来自 <button type="button" class="link" data-cite-card="' + esc(card.id) + '">' + esc(author) + "</button> 的讲述");
          } else {
            metaParts.push("来自 " + esc(author) + " 的讲述");
          }
          if (safeUrl) {
            metaParts.push('<a class="link" href="' + esc(safeUrl) + '" target="_blank" rel="noopener noreferrer">' +
              (article ? "看原文章" : "看原回答") + "</a>");
          }
          metaParts.push('<button type="button" class="link" data-ask-about="' + esc(askTrans) + '">就这段问看山</button>');
          return '<div class="trans-item" id="trans-' + idx + '" data-trans="' + idx + '" tabindex="-1">' +
            '<div class="trans-dir"><span class="trans-route"><i class="route-dot ' + tr.from + '" aria-hidden="true"></i>' + esc(fromName) + "</span>" +
            '<span class="trans-arrow" aria-hidden="true">→</span>' +
            '<span class="trans-route"><i class="route-dot ' + tr.to + '" aria-hidden="true"></i>' + esc(toName) + "</span></div>" +
            '<div class="trans-body"><p class="trans-summary">' + esc(tr.summary) + "</p>" +
            (tr.evidence ? '<p class="trans-evidence">' + esc(formatQuote(clipExcerpt(tr.evidence, 68))) + "</p>" : "") +
            '<span class="from">' + metaParts.join('<span class="sep">·</span>') + "</span></div></div>";
        }).join("") + "</div></div>"
      : "";

    var gaps = ["a", "b"].map(function (path) {
      var hasCards = D.cards.some(function (card) { return card.path === path; });
      var stages = (D.gaps || []).filter(function (g) { return g.path === path && g.stage !== 4; }).map(function (g) { return g.text || STAGE_TITLES[g.stage] || ""; }).filter(Boolean);
      if (!stages.length) return "";
      var gapDesc = hasCards ? stages.join("、") : "这一条路暂时还没有找到亲身经历";
      return '<div class="gap-card"><h3>' + esc(D.paths[path].name) + "</h3><p>" + esc(gapDesc) +
        '</p><button type="button" class="btn quiet" data-contribute="' + path + '">我走过，我来说</button></div>';
    }).join("");

    var mapTagsHtml = state.tags.length
      ? '<p class="map-tags">本次关注：' + state.tags.map(function (t) { return "<b>" + esc(t) + "</b>"; }).join("") + "</p>"
      : "";

    var pinNoticeHtml = (state.userPins && D.id && Array.isArray(state.userPins[D.id]) && state.userPins[D.id].length && state.draft && state.draft.text)
      ? '<div class="pin-return-bar" role="status"><p>你的新路标已落桩在图上（仅保存在本次浏览）。</p>' +
        '<a class="btn quiet" href="' + esc(safeZhihuUrl((state.trace && state.trace.url) || (state.draft.recommendedQuestions && state.draft.recommendedQuestions[0] && state.draft.recommendedQuestions[0].url)) || "https://www.zhihu.com/") +
        '" target="_blank" rel="noopener noreferrer" data-copy-publish="1">复制草稿并去知乎问题回答</a></div>'
      : "";

    return '<section class="map">' +
      '<h1 class="display">' + chars("你的岔路口地图") + "</h1>" +
      '<p class="map-topic">' + esc(D.title) + "</p>" +
      mapTagsHtml +
      pinNoticeHtml +
      '<div class="ng-shell" id="neuralGraphHost"></div>' +
      '<div class="sheet-actions"><button type="button" class="btn quiet" data-save>保存这张地图</button>' +
      '<span class="expand-status" id="expandStatus" role="status" aria-live="polite"></span></div>' +
      '<div class="sample" id="mapSample"><div class="sample-dots" aria-hidden="true">' + dots + "</div>" +
      '<p id="mapSampleText">这张地图来自 ' + D.cards.length + " 段知乎经历。</p></div>" +
      '<div class="block" id="rankedCardsBlock"><h2>随筹码实时重排的过来人</h2>' +
      '<div class="ranked-grid" id="rankedCardsList">' + renderRankedVoicesHtml(null) + "</div></div>" +
      '<h2 class="map-label">看山整理的提醒 <small>由 AI 写成</small></h2>' +
      '<div class="map-cols">' + mapCol("a") + mapCol("b") + "</div>" +
      '<div class="block"><h2>有人后悔吗</h2>' + (regrets || "<p>找到的片段里，还没有足够的讲述能回答这个问题。</p>") + "</div>" +
      transitionsHtml +
      '<section class="block map-chat" id="mapChat" aria-label="三视角圆桌追问">' + renderMapChatInner() + "</section>" +
      (gaps ? '<div class="block"><h2>地图上的空白</h2><div class="map-gaps">' + gaps + "</div></div>" : "") +
      '<div class="cta-row"><button type="button" class="btn" data-contribute-other>轮到看山问你：后来呢</button>' +
      '<button type="button" class="btn quiet" data-go="walk">回去再看一遍</button></div></section>';
  }

  function afterMap() {
    if (!D) return;
    endMap();
    var host = document.getElementById("neuralGraphHost");
    if (!host) return;

    // 合并本次会话已落桩的临时路标
    var savedPins = (state.userPins && D.id && Array.isArray(state.userPins[D.id])) ? state.userPins[D.id] : [];
    if (savedPins.length) {
      savedPins.forEach(function (pin) {
        if (!D.cards.some(function (c) { return c.id === pin.id; })) D.cards.push(pin);
      });
    }

    var rankedList = document.getElementById("rankedCardsList");
    function paintRanked(computed) {
      if (rankedList) rankedList.innerHTML = renderRankedVoicesHtml(computed);
    }

    graphCtrl = mountNeuralGraph(host, {
      data: D,
      initialWeights: Object.keys(state.sliderWeights || {}).length ? state.sliderWeights : undefined,
      selectedTags: state.tags,
      calm: calm,
      remainingExpands: state.remainingExpands,
      onWeightsChange: function (weights, computed) {
        state.sliderWeights = Object.assign({}, weights);
        paintRanked(computed);
      },
      onSelectCard: function () {},
      onFindCounterExample: function () {},
      onExpandBranch: async function (req) {
        if (state.expandBusy || !D || !D.id) return;
        if (state.remainingExpands <= 0) {
          toast("本次旅程的深挖次数已用完");
          return;
        }
        state.expandBusy = true;
        var statusEl = document.getElementById("expandStatus");
        if (statusEl) statusEl.textContent = "正在顺着「" + (req.label || "当前分支") + "」向知乎深挖…";
        try {
          var res = await api("/api/journeys/" + encodeURIComponent(D.id) + "/expand", req);
          var added = Array.isArray(res && res.addedCards) ? res.addedCards : [];
          if (Number.isFinite(res && res.remainingExpands)) state.remainingExpands = res.remainingExpands;
          if (added.length) {
            added.forEach(function (card) {
              if (!D.cards.some(function (c) { return c.id === card.id; })) D.cards.push(card);
            });
          }
          if (res && res.graph) D.graph = res.graph;
          if (res && res.map) D.map = res.map;
          if (graphCtrl) {
            graphCtrl.applyPatch({
              addedCards: added,
              graph: res && res.graph,
              map: res && res.map,
              remainingExpands: state.remainingExpands
            });
            paintRanked(graphCtrl.getSnapshotState().activations);
          }
          var sampleTxt = document.getElementById("mapSampleText");
          if (sampleTxt) sampleTxt.textContent = "这张地图来自 " + D.cards.length + " 段知乎经历。";
          toast(added.length ? "已顺着这条线新长出 " + added.length + " 段知乎亲身经历" : "这一方向暂时没有更多新的亲身经历");
        } catch (err) {
          toast((err && err.message) || "这次深挖没有成功，可以稍后再试。");
        } finally {
          state.expandBusy = false;
          if (statusEl) statusEl.textContent = "";
        }
      }
    });

    var snap0 = graphCtrl.getSnapshotState();
    state.sliderWeights = Object.assign({}, snap0.weights);
    paintRanked(snap0.activations);

    if (state.pendingPinCard) {
      var pinToDrop = state.pendingPinCard;
      state.pendingPinCard = null;
      graphCtrl.injectUserPin(pinToDrop);
      paintRanked(graphCtrl.getSnapshotState().activations);
      host.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      toast("你的新路标已落桩点亮地图");
    }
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
        '<button type="button" class="btn" data-pin-to-map>在刚才的地图上落桩看看</button>' +
        '<button type="button" class="btn quiet" data-copy>复制草稿</button>' +
        '<a class="btn quiet" href="' + esc(publishHref) + '" target="_blank" rel="noopener noreferrer" data-copy-publish="1">' +
        (hasSourceUrl ? "去知乎原页发布" : "打开知乎发布") + "</a></div>" +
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

  var SCREENS = { home: home, ask: ask, search: search, walk: walk, map: map, later: later };
  var AFTER = { home: afterHome, search: afterSearch, walk: afterWalk, map: afterMap, later: afterLater };

  function render() {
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
    state.walkFilter = "all";
    state.sliderWeights = {};
    state.remainingExpands = 3;
    state.expandedCards = {};
    state.walkCounterFor = {};
    ensureChatJourney();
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
      state.laterLead = (opts && opts.fromMap)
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
    if (!["askForm", "clarifyForm", "mapChatForm", "interviewForm", "draftForm"].includes(form.id)) return;
    e.preventDefault();
    var button = e.submitter || form.querySelector('button[type="submit"]');
    var data = new FormData(form);

    if (form.id === "askForm") {
      return submitSituation(form, button);
    }

    if (form.id === "clarifyForm") {
      return submitClarify(form, button);
    }

    if (form.id === "mapChatForm") {
      var qInput = form.elements.question;
      return sendMapChat(qInput ? qInput.value : state.chat.draft);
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
        return api("/api/interview", { title: topic, choice: choice, url: rawUrl });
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
    if (e.target.id === "mapChatInput") {
      state.chat.draft = e.target.value;
      if (state.chat.error) {
        state.chat.error = "";
        state.chat.retryQuestion = "";
        var chatErr = document.getElementById("chatError");
        if (chatErr) { chatErr.hidden = true; chatErr.innerHTML = ""; }
      }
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
      var dr = document.getElementById("draft-result");
      if (dr) dr.remove();
    }
  });

  document.addEventListener("click", function (e) {
    var copyPublish = e.target.closest("[data-copy-publish]");
    if (copyPublish && state.draft && state.draft.text) {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(state.draft.text).then(function () {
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
        return beginInterview("", false, { fromMap: state.screen === "map" });
      }
      if ((d.stepGo === "walk" || d.stepGo === "map") && D && Array.isArray(D.cards) && D.cards.length) {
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

    if (d.askAbout) {
      var prefillQuestion = String(d.askAbout || "").trim();
      if (!prefillQuestion || !D) return;
      ensureChatJourney();
      state.chat.draft = prefillQuestion;
      state.chat.error = "";
      state.chat.retryQuestion = "";
      state.chat.boundary = null;
      function focusMapChatInput() {
        var input = document.getElementById("mapChatInput");
        if (!input) return;
        input.value = state.chat.draft;
        input.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
        if (!input.disabled) {
          input.focus({ preventScroll: true });
          try { input.setSelectionRange(input.value.length, input.value.length); } catch {}
        }
      }
      if (state.screen === "map") {
        refreshMapChat();
        focusMapChatInput();
      } else {
        go("map", function () {
          focusMapChatInput();
        });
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

    if ("clearChatBoundary" in d) {
      state.chat.boundary = null;
      state.chat.draft = "";
      refreshMapChat({ focusInput: true });
      return;
    }

    if (d.chatPrompt !== undefined) {
      return sendMapChat(d.chatPrompt);
    }

    if ("retryChat" in d) {
      return sendMapChat(state.chat.retryQuestion || state.chat.draft);
    }

    if ("stopChat" in d) {
      return stopMapChat();
    }

    if (d.copyChat !== undefined) {
      var chatMsg = state.chat.messages[+d.copyChat];
      var copyText = formatChatCopyText(chatMsg);
      if (!copyText) return;
      if (navigator.clipboard) {
        navigator.clipboard.writeText(copyText).then(function () {
          toast("已复制看山的回答");
        }, function () {
          toast("请选中文字手动复制");
        });
      } else {
        toast("请选中文字手动复制");
      }
      return;
    }

    if (d.walkFilter !== undefined) {
      var nextFilter = d.walkFilter === "similar" ? "similar" : "all";
      if (state.walkFilter !== nextFilter) {
        state.walkFilter = nextFilter;
        render();
        var activeBtn = app.querySelector('[data-walk-filter="' + nextFilter + '"]');
        if (activeBtn) activeBtn.focus({ preventScroll: true });
      }
      return;
    }

    if (d.jumpStage !== undefined) {
      var targetStageId = Number(d.jumpStage);
      if (!Number.isInteger(targetStageId)) return;
      if (window.innerWidth <= 760 && D && Array.isArray(D.cards)) {
        var visibleForJump = state.walkFilter === "similar" ? D.cards.filter(isSimilarCard) : D.cards;
        var hasInCurrent = visibleForJump.some(function (c) { return c.path === state.pathShown && c.stage === targetStageId; });
        var otherSide = state.pathShown === "a" ? "b" : "a";
        var hasInOther = visibleForJump.some(function (c) { return c.path === otherSide && c.stage === targetStageId; });
        if (!hasInCurrent && hasInOther) {
          state.pathShown = otherSide;
          persistSession();
          render();
        }
      }
      var stageEl = document.getElementById("stage-" + targetStageId);
      if (stageEl) {
        stageEl.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
        stepRoad();
        if (!calm) setTimeout(stepRoad, 360);
      }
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

    if (d.path) {
      state.pathShown = d.path;
      persistSession();
      render();
      var tab = app.querySelector('.path-tabs [data-path="' + d.path + '"]');
      if (window.innerWidth <= 760) {
        var journeyTop = document.getElementById("journey");
        if (journeyTop) {
          journeyTop.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
        }
        if (tab) tab.focus({ preventScroll: true });
      } else if (tab) {
        tab.focus({ preventScroll: true });
      }
      return;
    }

    if ("onward" in d) return go("map");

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

    if (d.toggleCtx) {
      var ctxId = d.toggleCtx;
      state.expandedCards[ctxId] = !state.expandedCards[ctxId];
      if (state.screen === "map") {
        var rList = document.getElementById("rankedCardsList");
        if (rList) rList.innerHTML = renderRankedVoicesHtml(graphCtrl ? graphCtrl.getSnapshotState().activations : null);
      } else if (state.screen === "walk") {
        var keepY = window.scrollY;
        render();
        window.scrollTo(0, keepY);
      }
      return;
    }

    if (d.walkCounter) {
      var targetId = d.walkCounter;
      if (state.walkCounterFor[targetId]) {
        delete state.walkCounterFor[targetId];
      } else {
        var srcCard = D && Array.isArray(D.cards) ? D.cards.find(function (c) { return c.id === targetId; }) : null;
        var counter = findCounterCard(srcCard);
        if (!counter) {
          toast("当前样本里暂时没有同条件下的相反经历。");
          return;
        }
        state.walkCounterFor[targetId] = counter.id;
      }
      var prevY = window.scrollY;
      render();
      window.scrollTo(0, prevY);
      return;
    }

    if (d.citeCard) {
      if (state.screen === "map" && graphCtrl) {
        graphCtrl.highlightCard(d.citeCard, { scrollIntoView: true });
        return;
      }
      var citeTarget = D && Array.isArray(D.cards) ? D.cards.find(function (item) { return item.id === d.citeCard; }) : null;
      if (citeTarget) {
        state.walkFilter = "all";
        state.pathShown = citeTarget.path;
        persistSession();
        return go("walk", function () {
          var srcNode = document.getElementById("card-" + citeTarget.id);
          if (srcNode) {
            srcNode.classList.add("in");
            srcNode.scrollIntoView({ block: "center" });
            srcNode.focus({ preventScroll: true });
            stepRoad();
          }
        });
      }
      return;
    }

    if (d.mapCounter) {
      if (state.screen === "map" && graphCtrl) {
        var srcC = D && Array.isArray(D.cards) ? D.cards.find(function (c) { return c.id === d.mapCounter; }) : null;
        var foundPair = graphCtrl.showCounterExample(d.mapCounter, srcC && srcC.counterExampleId);
        if (!foundPair) {
          toast("当前样本里暂时没有可对照的反例。");
          return;
        }
        var gHost = document.getElementById("neuralGraphHost");
        if (gHost) gHost.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      }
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
          qa: qaHistory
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

    if ("pinToMap" in d) {
      if (!state.draft || !state.trace) return;
      var sections = Array.isArray(state.draft.sections) ? state.draft.sections : [];
      var joinedText = sections.map(function (s) { return s.text; }).filter(Boolean).join(" ").trim() ||
        state.answers.filter(Boolean).join(" ").trim();
      if (!joinedText) return;
      return pending(t, "正在落桩到地图…", async function () {
        if (!D || !Array.isArray(D.cards) || !D.cards.length) {
          var fallbackId = (state.trace && state.trace.presetId) ||
            (state.crossroads.find(function (c) { return c.ready; }) || {}).id || "phd";
          D = await api("/api/journeys/" + encodeURIComponent(fallbackId));
        }
        var choiceStr = String(state.trace.choice || "").trim();
        var nameA = (D.paths && D.paths.a && D.paths.a.name) || "";
        var nameB = (D.paths && D.paths.b && D.paths.b.name) || "";
        var pinPath = (choiceStr && nameB && (choiceStr.includes(nameB) || nameB.includes(choiceStr))) ? "b" : "a";
        var matchingGap = (D.gaps || []).find(function (g) { return g.path === pinPath && g.stage >= 0 && g.stage <= 3; });
        var yrNum = parseInt(String((state.trace.trace && state.trace.trace.year) || state.trace.year || state.laterYear || ""), 10);
        var inferredStage = !isNaN(yrNum) && yrNum >= 1990 && yrNum <= NOW
          ? (NOW - yrNum >= 5 ? 3 : NOW - yrNum >= 2 ? 2 : NOW - yrNum >= 1 ? 1 : 0)
          : 1;
        var pinStage = matchingGap ? matchingGap.stage : inferredStage;
        var tempCard = {
          id: "user-pin-" + Date.now(),
          path: pinPath,
          stage: pinStage,
          author: "你",
          text: clipExcerpt(joinedText, 180),
          year: NOW,
          isUserPin: true,
          badgeLabel: "你的新路标 · 待发回知乎"
        };
        var jKey = D.id || "local";
        if (!state.userPins[jKey]) state.userPins[jKey] = [];
        state.userPins[jKey].push(tempCard);
        state.pendingPinCard = tempCard;
        return tempCard;
      }, function () {
        go("map");
      });
    }

    if ("save" in d) {
      return pending(t, "正在生成图片…", function () {
        var svgNode = document.querySelector("#neuralGraphHost svg.ng-svg") || document.getElementById("mapArt");
        var snap = graphCtrl ? graphCtrl.getSnapshotState() : null;
        return saveMapImage(svgNode, D, state.tags, snap);
      }, function () {
        toast("地图已保存为图片");
      }, function () {
        toast("图片没有生成，请再试一次。");
      });
    }

    if (d.card) {
      var card = D && D.cards.find(function (item) { return item.id === d.card; });
      if (card) {
        state.walkFilter = "all";
        state.pathShown = card.path;
        persistSession();
        return go("walk", function () {
          var source = document.getElementById("card-" + card.id);
          if (source) {
            source.classList.add("in");
            source.scrollIntoView({ block: "center" });
            source.focus({ preventScroll: true });
            stepRoad();
          }
        });
      }
    }

    if ("contributeOther" in d) return beginInterview("", false, { fromMap: true });

    if ("contribute" in d) return beginInterview(d.contribute, Boolean(d.contribute), { fromMap: !d.contribute });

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

    if (d.take) {
      var choiceInput = document.getElementById("choice");
      if (choiceInput && state.contribution && state.contribution.paths && state.contribution.paths[d.take]) {
        state.laterChoiceDraft = state.contribution.paths[d.take].name;
        choiceInput.value = state.laterChoiceDraft;
        choiceInput.focus();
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
          }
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
    if ((route.screen === "walk" || route.screen === "map") && (route.presetId || route.journeyId)) {
      state.seenOpening = true;
      var targetId = route.live ? route.journeyId : route.presetId;
      if (D && D.id === targetId) {
        ensureChatJourney();
        return go(route.screen, null, { fromHash: true });
      }
      if (route.live && storageCache.liveJourneys[targetId]) {
        D = storageCache.liveJourneys[targetId];
        state.walkFilter = "all";
        ensureChatJourney();
        return go(route.screen, null, { fromHash: true });
      }
      try {
        var fetched = await api("/api/journeys/" + encodeURIComponent(targetId));
        if (seq !== routeSeq) return;
        if (fetched && Array.isArray(fetched.cards) && fetched.cards.length) {
          D = fetched;
          if (!D.id) D.id = targetId;
          if (route.presetId && D.prepared === undefined) D.prepared = true;
          state.walkFilter = "all";
          ensureChatJourney();
          persistSession();
          return go(route.screen, null, { fromHash: true });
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

    if (parsed.screen === "walk" || parsed.screen === "map") {
      state.seenOpening = true;
      if (parsed.live && parsed.journeyId && storageCache.liveJourneys[parsed.journeyId]) {
        D = storageCache.liveJourneys[parsed.journeyId];
        ensureChatJourney();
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
    if (pendingRoute && (pendingRoute.screen === "walk" || pendingRoute.screen === "map")) {
      applyHashRoute(pendingRoute, { fromHash: true });
    }
    fetchHotCrossroad();
    try {
      var config = await api("/api/crossroads");
      state.crossroads = Array.isArray(config.crossroads) ? config.crossroads : [];
      state.live = config.live !== false;
      if (typeof config.chatReady === "boolean") state.chatReady = config.chatReady;
      if (typeof config.zhidaReady === "boolean") state.zhidaReady = config.zhidaReady;
      state.oauthReady = Boolean(config.oauthReady);
      state.quotaExhausted = Boolean(config.quotaExhausted);
      if (config.opening && config.opening.quote && safeZhihuUrl(config.opening.url)) {
        state.opening = config.opening;
      } else {
        state.opening = null;
      }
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
        var openingBox = document.getElementById("homeOpening");
        var heroEl = document.getElementById("hero");
        if (openingBox && state.opening && (!heroEl || !heroEl.classList.contains("act1"))) {
          openingBox.innerHTML = openingInnerHtml(false);
        }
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
