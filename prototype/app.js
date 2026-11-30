(function () {
  "use strict";
  var D = window.HOULAI;
  var app = document.getElementById("app");
  var stepsEl = document.getElementById("steps");
  var toastEl = document.getElementById("toast");
  var STEPS = [["ask", "说处境"], ["search", "找过来人"], ["walk", "走一遍"], ["map", "岔路口地图"], ["later", "后来呢"]];
  var NOW = 2026;
  var calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var SVGNS = "http://www.w3.org/2000/svg";

  var state = {
    screen: "home", situation: "", qIndex: 0, tags: ["材料"],
    pathShown: "a",
    signedIn: false, trace: null, answers: ["", "", ""], drafted: false
  };

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function chars(text, delay) {
    return '<span class="chars" aria-label="' + esc(text) + '" style="--d:' + (delay || 0) + 'ms">' +
      Array.from(text).map(function (ch, i) { return '<span aria-hidden="true" style="--i:' + i + '">' + esc(ch) + "</span>"; }).join("") + "</span>";
  }
  function svg(tag, attrs) {
    var el = document.createElementNS(SVGNS, tag);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    return el;
  }
  function countTo(el, from, to, ms) {
    if (calm) { el.textContent = to; return; }
    var t0 = performance.now();
    (function tick(t) {
      var p = Math.min(1, (t - t0) / ms);
      var e = 1 - Math.pow(1 - p, 4);
      el.textContent = Math.round(from + (to - from) * e);
      if (p < 1) requestAnimationFrame(tick);
    })(t0);
  }

  var toastTimer;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 3200);
  }

  function go(screen) {
    function swap() {
      state.screen = screen;
      render();
      window.scrollTo(0, 0);
    }
    if (document.startViewTransition && !calm) document.startViewTransition(swap);
    else swap();
    app.focus({ preventScroll: true });
  }

  function renderSteps() {
    var order = STEPS.map(function (s) { return s[0]; });
    var at = order.indexOf(state.screen);
    stepsEl.innerHTML = at < 0 ? "" : STEPS.map(function (s, i) {
      var cls = i === at ? "now" : i < at ? "done" : "";
      return '<span class="' + cls + '"' + (i === at ? ' aria-current="step"' : "") + ">" + s[1] + "</span>";
    }).join("");
  }

  /* ---------- 首页 ---------- */
  function home() {
    var signs = D.crossroads.map(function (c, i) {
      return '<button type="button" class="sign' + (c.ready ? " ready" : "") + '" style="--i:' + i + '" data-cross="' + c.id + '">' +
        esc(c.title) + "<small>" + (c.ready ? "已找到 " + c.people + " 位过来人" : "原型里还没准备") + "</small></button>";
    }).join("");
    var first = state.first = !state.seenOpening && !calm;
    return '<section class="hero' + (first ? " act1" : "") + '" id="hero">' +
      '<div class="opening">' +
      '<p class="unfinished" id="unfinished" aria-label="' + esc(D.opening.quote) + '"></p>' +
      '<p class="opening-meta rise" style="--d:' + (first ? 1200 : 0) + 'ms">' + esc(D.opening.meta) + "</p>" +
      '<div class="asks" aria-hidden="true">' + D.opening.asks.map(function (a, i) {
        return '<span class="' + (i === 1 ? "loud" : "") + '" style="--d:' + ((first ? 1400 : 100) + i * 150) + "ms;--r:" + [-3, 2, -1.5, 3][i % 4] + 'deg">' + esc(a) + "</span>";
      }).join("") + "</div></div>" +
      '<h1 class="display after-open"><span class="row">' + chars("站在岔路口，先问问走过的人。", 200) + "</span></h1>" +
      '<p class="lede rise" style="--d:' + (500) + 'ms">说出你正在纠结的事。看山带你去看知乎上真的走过这两条路的人，以及他们后来怎么样了。</p>' +
      '<form class="ask-box rise" style="--d:' + (700) + 'ms" id="askForm">' +
      '<label for="situation">你在纠结什么？</label>' +
      '<div class="ask-row"><input id="situation" name="situation" autocomplete="off" placeholder="比如：我研二，材料专业，纠结读不读博" value="' + esc(state.situation) + '">' +
      '<button class="btn" type="submit">去找过来人</button></div>' +
      '<p class="hint">原型只准备了“读博还是工作”这一个示例，输入别的内容也会进入它。</p>' +
      "</form>" +
      '<div class="fork" id="fork">' +
      '<img class="guide-hero rise" style="--d:300ms" id="guideHero" src="assets/kanshan/wave.gif" alt="刘看山在挥手">' +
      '<svg class="fork-art" id="forkArt" viewBox="0 0 1200 620" aria-hidden="true">' +
      '<path class="ghost" pathLength="1" d="M600 0V36C600 120 300 60 200 170S90 420 30 620"/>' +
      '<path class="ghost" pathLength="1" d="M600 0V36C600 120 900 60 1000 170S1110 420 1170 620"/>' +
      '<path class="pa" id="forkA" pathLength="1" d="M600 0V36C600 120 300 60 200 170S90 420 30 620"/>' +
      '<path class="pb" id="forkB" pathLength="1" d="M600 0V36C600 120 900 60 1000 170S1110 420 1170 620"/>' +
      "</svg>" +
"</div>" +
      '<section class="signpost"><h2>别人正站在这些路口</h2><i class="pole" aria-hidden="true"></i>' + signs + "</section>" +
      '<p class="also">你已经走过某条路了？<button type="button" class="link" data-go="later">回来说一句后来</button></p>' +
      "</section>";
  }
  function afterHome() {
    var art = document.getElementById("forkArt");
    var line = document.getElementById("unfinished"), quote = Array.from(D.opening.quote);
    var hero = document.getElementById("hero");
    function act2() {
      if (!hero.classList.contains("act1")) return;
      hero.classList.remove("act1");
      state.seenOpening = true;
      line.textContent = D.opening.quote;
      ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) { window.removeEventListener(ev, act2); });
    }
    if (state.first) {
      setTimeout(function () { if (document.body.contains(hero)) act2(); }, 3600);
      ["wheel", "touchstart", "keydown", "pointerdown"].forEach(function (ev) { window.addEventListener(ev, act2, { passive: true }); });
    }
    if (!state.first) line.textContent = D.opening.quote;
    else quote.forEach(function (_, i) {
      setTimeout(function () { if (document.body.contains(line)) line.textContent = quote.slice(0, i + 1).join(""); }, 250 + i * 90);
    });
    var fork = document.getElementById("fork");
    new IntersectionObserver(function (en, ob) {
      if (en[0].isIntersecting) { fork.classList.add("go"); ob.disconnect(); }
    }, { threshold: 0.2 }).observe(fork);
    [["forkA", "a", -1], ["forkB", "b", 1]].forEach(function (cfg) {
      var p = document.getElementById(cfg[0]);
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
        art.appendChild(svg("circle", { "class": "walker", cx: pt.x + (i % 2 ? 16 : -16) * cfg[2], cy: pt.y - 6, r: 6,
          fill: cfg[1] === "a" ? "var(--a)" : "var(--b)", style: "--d:" + (1700 + i * 220) + "ms" }));
      });
    });
  }

  /* ---------- 追问 ---------- */
  function ask() {
    var q = D.questions[state.qIndex];
    var opts = q.options.map(function (o, i) {
      return '<button type="button" class="option" style="--i:' + i + '" data-opt="' + i + '">' + esc(o.label) + "</button>";
    }).join("");
    var dots = D.questions.map(function (_, i) { return '<i class="' + (i <= state.qIndex ? "on" : "") + '"></i>'; }).join("");
    return '<section class="dialog">' +
      '<p class="said">你说：<b>' + esc(state.situation) + "</b></p>" +
      '<div class="guide-line"><img src="assets/kanshan/idle.gif" alt=""><h1 class="display">' + chars(q.ask) + "</h1></div>" +
      '<div class="options">' + opts + "</div>" +
      '<p class="dots">' + dots + "<span>回答只用来把和你相似的人排在前面</span></p>" +
      "</section>";
  }

  /* ---------- 找人：从 312 个回答筛到 9 个人 ---------- */
  var KEEP = [2, 7, 11, 16, 20, 25, 29, 34, 38], BAD = [5, 18, 31];
  var FUNNEL = [
    { n: 312, label: "个相关回答的摘要", note: "看山正在一条条读" },
    { n: 41, label: "段第一人称的亲身经历", note: "只有观点、没有经历的先放一边" },
    { n: 12, label: "段说得清前因后果", note: "丢掉了广告和只有一句话的" },
    { n: 9, label: "位过来人", note: "另外 3 段的引用和原文对不上，没有留下" }
  ];
  function search() {
    var dots = "";
    for (var i = 0; i < 41; i++) dots += "<i></i>";
    return '<section class="search">' +
      '<h1 class="display">正在找走过这两条路的人</h1>' +
      '<p class="counter" id="counter">0</p>' +
      '<p class="counter-label" id="clabel" aria-live="polite"></p>' +
      '<p class="counter-note" id="cnote"></p>' +
      '<div class="sieve" id="sieve" aria-hidden="true">' + dots + "</div>" +
      "</section>";
  }
  function afterSearch() {
    var counter = document.getElementById("counter");
    var label = document.getElementById("clabel");
    var note = document.getElementById("cnote");
    var dots = Array.prototype.slice.call(document.querySelectorAll("#sieve i"));
    var beat = calm ? 500 : 1500;
    function alive() { return state.screen === "search" && document.body.contains(counter); }
    function say(i) { label.textContent = FUNNEL[i].label; note.textContent = FUNNEL[i].note; }
    var acts = [
      function () { say(0); countTo(counter, 0, 312, 1100); },
      function () {
        say(1); countTo(counter, 312, 41, 900);
        dots.forEach(function (d, i) { setTimeout(function () { d.classList.add("on"); }, calm ? 0 : i * 18); });
      },
      function () {
        say(2); countTo(counter, 41, 12, 800);
        dots.forEach(function (d, i) { if (KEEP.indexOf(i) < 0 && BAD.indexOf(i) < 0) setTimeout(function () { d.classList.add("gone"); }, calm ? 0 : i * 14); });
      },
      function () {
        say(3); countTo(counter, 12, 9, 700);
        BAD.forEach(function (i) { dots[i].classList.add("bad"); setTimeout(function () { dots[i].classList.add("gone"); }, calm ? 0 : 520); });
        KEEP.forEach(function (i, k) { setTimeout(function () { dots[i].classList.add(k < 5 ? "keep-a" : "keep-b"); }, calm ? 0 : 650 + k * 70); });
      },
      function () { go("walk"); }
    ];
    acts.forEach(function (fn, i) {
      setTimeout(function () { if (alive()) fn(); }, 250 + i * beat + (i === 4 ? 500 : 0));
    });
  }

  /* ---------- 走一遍 ---------- */
  function voice(c) {
    var like = c.tags.filter(function (t) { return state.tags.indexOf(t) >= 0; });
    var age = NOW - c.year;
    return '<article class="voice" data-stop>' +
      (like.length ? '<span class="stamp">和你相似：' + esc(like.join("、")) + "</span>" : "") +
      '<div class="who"><span class="avatar" aria-hidden="true">' + esc(Array.from(c.author)[0]) + "</span>" +
      "<div><b>" + esc(c.author) + "</b><span>" + esc(c.role) + "</span></div></div>" +
      "<blockquote>" + esc(c.text) + "</blockquote>" +
      '<div class="voice-foot">' +
      '<span><span class="n" data-count="' + c.votes + '">0</span> 赞同</span>' +
      '<span class="' + (age >= 5 ? "old" : "") + '">写于 ' + c.year + " 年" + (age >= 5 ? "，情况可能变了" : "") + "</span>" +
      '<span class="checked">原话已核对</span>' +
      '<button type="button" class="link" data-source="' + c.id + '">看原回答</button>' +
      "</div></article>";
  }
  function lane(path, stageId) {
    var cards = D.cards.filter(function (c) { return c.path === path && c.stage === stageId; })
      .sort(function (x, y) {
        var lx = x.tags.some(function (t) { return state.tags.indexOf(t) >= 0; }) ? 1 : 0;
        var ly = y.tags.some(function (t) { return state.tags.indexOf(t) >= 0; }) ? 1 : 0;
        return ly - lx || y.votes - x.votes;
      });
    var gaps = D.gaps.filter(function (g) { return g.path === path && g.stage === stageId; });
    return '<div class="lane ' + path + '">' + cards.map(voice).join("") +
      gaps.map(function (g) {
        return '<div class="gap-card" data-stop="gap"><h3>这一段还没有人讲过</h3><p>' + esc(g.text) + " 有 " + g.waiting + " 个人在等。</p>" +
          '<button type="button" class="btn quiet" data-go="later">我走过，我来说</button></div>';
      }).join("") + "</div>";
  }
  function walk() {
    var stages = D.stages.map(function (s) {
      return '<section class="stage">' +
        '<div class="milestone" data-reach><h2>' + esc(s.name) + "</h2></div>" +
        '<div class="narration" data-reach><p class="bubble">' + esc(s.narration) + "<small>看山的旁白，由 AI 写成</small></p></div>" +
        '<div class="lanes" data-show="' + state.pathShown + '">' + lane("a", s.id) + lane("b", s.id) + "</div>" +
        "</section>";
    }).join("");
    return '<div class="walk-head"><h1 class="display">' + chars("读博，还是去工作？") + "</h1>" +
      '<p class="you">和你相似的排在前面 ' + state.tags.map(function (t) { return "<b>" + esc(t) + "</b>"; }).join("") + "</p></div>" +
      '<div class="trailheads" id="trailheads" data-side="a">' +
      '<div class="trailhead"><i class="blaze a"></i>读博<small>5 位过来人</small></div>' +
      '<div class="trailhead"><i class="blaze b"></i>去工作<small>4 位过来人</small></div></div>' +
      '<div class="path-tabs" role="group" aria-label="选择要看的路">' +
      '<button type="button" data-path="a" aria-pressed="' + (state.pathShown === "a") + '"><i class="blaze a"></i>读博</button>' +
      '<button type="button" data-path="b" aria-pressed="' + (state.pathShown === "b") + '"><i class="blaze b"></i>去工作</button></div>' +
      '<div class="journey" id="journey">' +
      '<svg class="roads" id="roads" aria-hidden="true"></svg>' +
      '<div class="trunk"><p>往下滚，跟着看山走。路在这里分成两条</p></div>' +
      stages +
      '<div class="walker" id="walker" aria-hidden="true"><img src="assets/kanshan/stroll.gif" alt=""></div>' +
      "</div>" +
      '<p class="onward"><button type="button" class="btn" data-onward>走到头了，看岔路口地图</button></p>';
  }

  var road = null;
  function buildRoads() {
    var j = document.getElementById("journey");
    if (!j) return;
    var art = document.getElementById("roads");
    var jr = j.getBoundingClientRect();
    var W = jr.width, H = jr.height, T = 240, small = W < 700, A = small ? 9 : 20;
    art.innerHTML = "";
    var prev = road;
    road = { j: j, H: H, lines: {}, side: prev ? prev.side : state.pathShown, reached: prev ? prev.reached : 0 };
    if (small) road.side = state.pathShown;

    ["a", "b"].forEach(function (p) {
      var first = j.querySelector(".lane." + p);
      if (!first || first.offsetParent === null) return;
      var cx = first.getBoundingClientRect().left - jr.left + (small ? 30 : 44);
      var ph = p === "a" ? 0 : Math.PI;
      function f(y) {
        if (y <= 70) return W / 2;
        var sway = A * Math.sin((y - T) / 150 + ph);
        if (y >= T) return cx + sway;
        var t = (y - 70) / (T - 70), s = t * t * (3 - 2 * t);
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
        if (n) countTo(n, 0, +n.dataset.count, 1100);
      });
    });
    road.reach.forEach(function (r) { if (road.reached >= r.y) r.el.classList.add("in"); });
    var w = document.getElementById("walker");
    var x = road.lines[road.side].f(y);
    w.style.transform = "translate(" + x.toFixed(1) + "px," + y.toFixed(1) + "px)";
    w.style.display = calm ? "none" : "";
  }
  var roadWatch;
  function afterWalk() {
    road = null;
    buildRoads();
    if (roadWatch) roadWatch.disconnect();
    if (window.ResizeObserver) {
      roadWatch = new ResizeObserver(function () { buildRoads(); });
      roadWatch.observe(document.getElementById("journey"));
    }
  }
  window.addEventListener("scroll", stepRoad, { passive: true });
  window.addEventListener("pointermove", function (e) {
    if (!road || state.screen !== "walk" || window.innerWidth < 761) return;
    var side = e.clientX < window.innerWidth / 2 ? "a" : "b";
    if (side === road.side || !road.lines[side]) return;
    road.side = side;
    var w = document.getElementById("walker"), th = document.getElementById("trailheads");
    if (th) th.dataset.side = side;
    w.classList.add("hop");
    stepRoad();
    setTimeout(function () { w.classList.remove("hop"); }, 560);
  }, { passive: true });

  /* ---------- 地图 ---------- */
  function names(ids) {
    return ids.map(function (id) {
      var c = D.cards.filter(function (x) { return x.id === id; })[0];
      return c ? c.author : "";
    }).join("、");
  }
  function mapCol(path) {
    return '<div class="map-col"><h2><i class="blaze ' + path + '"></i>' + D.paths[path].name + "这条路上的提醒</h2><ol class=\"tips\">" +
      D.map[path].map(function (m, i) {
        return '<li class="' + path + '" data-tip="' + path + i + '"><span class="num">' + (i + 1) + "</span><div><strong>" + esc(m.text) +
          '</strong><span class="from">来自 ' + esc(names(m.from)) + " 的讲述</span></div></li>";
      }).join("") + "</ol></div>";
  }
  function map() {
    var g = D.gaps[0];
    var dots = "";
    for (var i = 0; i < 66; i++) dots += '<i class="' + (i < 9 ? "wrote" : i < 30 ? "" : i < 48 ? "f1" : "f2") + '" style="--i:' + i + '"></i>';
    return '<section class="map">' +
      '<h1 class="display">' + chars("你的岔路口地图") + "</h1>" +
      '<div class="sheet"><svg id="mapArt" viewBox="0 0 1000 430" role="img" aria-label="两条路线的示意图，每条路上有三个提醒">' +
      '<path class="contour" d="M40 90C200 30 380 140 560 80S860 20 980 90"/><path class="contour" d="M40 130C210 70 390 185 570 122S870 62 980 132"/>' +
      '<path class="contour" d="M300 400c90-50 260-40 420 10"/><path class="contour" d="M260 420c120-60 320-50 500 10"/>' +
      '<path class="route rs" pathLength="1" d="M60 330C130 330 170 300 220 270"/>' +
      '<path class="route ra" id="routeA" pathLength="1" d="M220 270C300 220 380 120 520 110S780 150 930 70"/>' +
      '<path class="route rb" id="routeB" pathLength="1" d="M220 270C320 320 420 390 560 350S700 300 760 330"/>' +
      '<path class="unknown" d="M760 330C820 355 880 340 930 352"/>' +
      '<circle cx="60" cy="330" r="9" fill="var(--ink)"/><text x="46" y="364" font-size="17">你在这里</text>' +
      '<text x="944" y="62" font-size="22">读博</text><text x="700" y="296" font-size="22">去工作</text>' +
      '<text x="846" y="392" font-size="16" fill-opacity=".7">这一段没人讲过</text>' +
      "</svg></div>" +
      '<div class="sample"><div class="sample-dots" aria-hidden="true">' + dots + "</div>" +
      "<p>9 个人把经历写了下来。没写的人，这张地图上看不见。<small>所以这是讲述，不是统计。过得好和过得不好的人，都可能没有来写。</small></p></div>" +
      '<div class="map-cols">' + mapCol("a") + mapCol("b") + "</div>" +
      '<div class="block"><h2>有人后悔吗</h2>' +
      D.map.regrets.map(function (r) {
        return '<div class="regret"><b>' + D.paths[r.path].name + "</b><p>" + esc(r.text) + '<span class="from">来自 ' + esc(names(r.from)) + " 的讲述</span></p></div>";
      }).join("") + "</div>" +
      '<div class="block"><h2>地图上的空白</h2>' +
      '<div class="gap-card" style="max-width:36em"><h3>' + esc(g.text) + "</h3><p>还没有人讲过。有 " + g.waiting + " 个人在等这一段。</p>" +
      '<button type="button" class="btn quiet" data-go="later">我走过，我来说</button></div></div>' +
      '<div class="cta-row"><button type="button" class="btn" data-go="later">轮到看山问你：后来呢</button>' +
      '<button type="button" class="btn quiet" data-save>保存这张地图</button>' +
      '<button type="button" class="btn quiet" data-go="walk">回去再看一遍</button></div>' +
      "</section>";
  }
  function afterMap() {
    var art = document.getElementById("mapArt");
    [["routeA", "a", [.25, .56, .86]], ["routeB", "b", [.22, .58, .94]]].forEach(function (cfg) {
      var p = document.getElementById(cfg[0]);
      var len = p.getTotalLength();
      cfg[2].forEach(function (f, i) {
        var pt = p.getPointAtLength(len * f);
        var g = svg("g", { "class": "pin " + cfg[1], "data-tip": cfg[1] + i, style: "--d:" + (1300 + i * 260 + (cfg[1] === "b" ? 130 : 0)) + "ms" });
        g.appendChild(svg("circle", { cx: pt.x, cy: pt.y, r: 17, fill: cfg[1] === "a" ? "var(--a)" : "var(--b)" }));
        var t = svg("text", { x: pt.x, y: pt.y + 1 });
        t.textContent = i + 1;
        g.appendChild(t);
        art.appendChild(g);
      });
    });
    function hot(id, on) {
      app.querySelectorAll('[data-tip="' + id + '"]').forEach(function (el) { el.classList.toggle("hot", on); });
    }
    app.querySelectorAll("[data-tip]").forEach(function (el) {
      el.addEventListener("mouseenter", function () { hot(el.dataset.tip, true); });
      el.addEventListener("mouseleave", function () { hot(el.dataset.tip, false); });
    });
  }

  /* ---------- 后来呢 ---------- */
  function later() {
    if (!state.signedIn) {
      return '<section class="later">' +
        '<div class="guide-line"><img src="assets/kanshan/stroll.gif" alt=""><h1 class="display">' + chars("你也是某条路上的过来人。") + "</h1></div>" +
        '<p class="lede rise" style="margin-top:20px;--d:700ms">用知乎账号登录后，看山会翻一翻你写过的回答和收藏过的问题，找出那些只讲到一半的事，再问你一句后来。</p>' +
        '<div class="cta-row rise" style="--d:900ms"><button type="button" class="btn" data-signin>用知乎账号登录</button>' +
        '<button type="button" class="btn quiet" data-go="home">先不登录</button></div>' +
        '<p class="hint" style="text-align:left">原型不会真的登录，点击后显示一位示例用户的内容。</p></section>';
    }
    if (!state.trace) {
      return '<section class="later"><h1 class="display">' + chars("这两件事，后来呢？") + "</h1>" +
        '<p class="lede rise" style="margin-top:14px;--d:500ms">看山在你的知乎足迹里找到了两处没有下文的地方。</p>' +
        D.traces.map(function (t, i) {
          return '<article class="trace" style="--i:' + i + '"><span class="year">' + t.year + "</span>" +
            '<p class="kind">' + esc(t.kind) + "</p><h3>" + esc(t.title) + '</h3><p class="hook">' + esc(t.hook) +
            (t.waiting ? ' <span class="waiting">有 ' + t.waiting + " 个人在等后续。</span>" : "") + "</p>" +
            '<button type="button" class="btn' + (t.id === "t1" ? "" : " quiet") + '" data-trace="' + t.id + '">说说后来</button></article>';
        }).join("") + "</section>";
    }
    var qa = D.interview.map(function (q, i) {
      return '<div class="qa" style="--i:' + i + '"><p class="q">' + esc(q) + '</p><label class="skip" for="ans' + i + '">回答</label>' +
        '<textarea id="ans' + i + '" data-ans="' + i + '" placeholder="用自己的话说，一两句就够">' + esc(state.answers[i]) + "</textarea></div>";
    }).join("");
    var draft = "";
    if (state.drafted) {
      var heads = ["后来怎么样了", "当时没想到的事", "给现在站在路口的人"];
      draft = '<div class="draft" id="draft"><h2>更新：五年以后</h2>' +
        state.answers.map(function (a, i) {
          return a.trim() ? "<h3>" + heads[i] + '</h3><p class="mine" style="--i:' + i + '">' + esc(a.trim()) + "</p>" : "";
        }).join("") +
        '<p class="legend">正文每个字都是你刚才写的。<i>绿色小标题</i>是看山加的，发布前可以删。</p></div>' +
        '<div class="cta-row"><button type="button" class="btn" data-publish>去知乎发布这段更新</button>' +
        '<button type="button" class="btn quiet" data-copy>复制草稿</button></div>';
    }
    return '<section class="later">' +
      '<p class="said">' + esc(state.trace.kind) + "，" + state.trace.year + " 年：<b>" + esc(state.trace.title) + "</b></p>" +
      '<div class="guide-line"><img src="assets/kanshan/laptop.gif" alt=""><h1 class="display">三个问题，大约五分钟。</h1></div>' +
      qa +
      '<div class="cta-row"><button type="button" class="btn" data-draft>整理成回答草稿</button>' +
      '<button type="button" class="btn quiet" data-fill>填入示例回答</button></div>' +
      draft + "</section>";
  }

  var SCREENS = { home: home, ask: ask, search: search, walk: walk, map: map, later: later };
  var AFTER = { home: afterHome, search: afterSearch, walk: afterWalk, map: afterMap };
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
  function start(text) {
    state.situation = text || "我研二，材料专业，纠结读不读博";
    state.qIndex = 0; state.tags = ["材料"];
    go("ask");
  }

  document.addEventListener("submit", function (e) {
    if (e.target.id === "askForm") { e.preventDefault(); start(e.target.situation.value.trim()); }
  });
  document.addEventListener("input", function (e) {
    var i = e.target.getAttribute && e.target.getAttribute("data-ans");
    if (i !== null && i !== undefined) state.answers[+i] = e.target.value;
  });

  document.addEventListener("click", function (e) {
    var t = e.target.closest("button");
    if (!t) return;
    var d = t.dataset;

    if (d.go) {
      if (d.go === "home") { state.trace = null; state.drafted = false; }
      return go(d.go);
    }
    if (d.cross) {
      var c = D.crossroads.filter(function (x) { return x.id === d.cross; })[0];
      if (!c.ready) return toast("这个路口原型里还没准备，先看看“读博，还是去工作？”");
      return start("");
    }
    if (d.opt !== undefined) {
      if (t.classList.contains("picked")) return;
      t.classList.add("picked");
      var tag = D.questions[state.qIndex].options[+d.opt].tag;
      if (tag && state.tags.indexOf(tag) < 0) state.tags.push(tag);
      return setTimeout(function () {
        if (state.qIndex < D.questions.length - 1) { state.qIndex++; render(); }
        else go("search");
      }, calm ? 0 : 380);
    }
    if (d.path) { state.pathShown = d.path; return render(); }
    if ("onward" in d) return go("map");
    if (d.source) return toast("原型没有接入知乎。正式版会在这里打开这条回答的原文。");
    if ("save" in d) return toast("原型暂不能保存。正式版会生成一张可以分享的图片。");
    if ("signin" in d) { state.signedIn = true; return go("later"); }
    if (d.trace) {
      state.trace = D.traces.filter(function (x) { return x.id === d.trace; })[0];
      state.answers = ["", "", ""]; state.drafted = false;
      return go("later");
    }
    if ("fill" in d) { state.answers = D.sampleAnswers.slice(); return render(); }
    if ("draft" in d) {
      if (!state.answers.some(function (a) { return a.trim(); })) return toast("先回答至少一个问题，看山才有东西可整理。");
      state.drafted = true; render();
      var dr = document.getElementById("draft");
      if (dr) dr.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
      return;
    }
    if ("copy" in d) {
      var text = state.answers.filter(function (a) { return a.trim(); }).join("\n\n");
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { toast("草稿已复制"); }, function () { toast("复制失败，请手动选中文字复制"); });
      else toast("这个浏览器不支持一键复制，请手动选中文字复制");
      return;
    }
    if ("publish" in d) return toast("原型没有接入知乎。正式版会带着草稿跳到这条回答的编辑页。");
  });

  render();
})();
