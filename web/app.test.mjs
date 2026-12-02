// 让 app.js 和 walk-view.js 照原样在假浏览器里跑，点按钮、看页面、看发出去的请求。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { bootApp } from "./fake-dom.mjs";
import { attachExpansion } from "../server/tree.js";

/* ---------------- 样例路口 ---------------- */

const card = (id, path, extra = {}) => ({
  id, path, author: `人${id}`, role: "", text: `${id} 先说了一句。${id} 又说了一句。`, event: { quote: `${id} 先说了一句。` },
  later: null, concerns: [], votes: 1, year: 2024, stage: 0, url: "https://www.zhihu.com/question/1/answer/2", ...extra
});
const withLater = (id, path, extra) => card(id, path, { later: { quote: `${id} 又说了一句。` }, ...extra });
const pin = (id, path, cardIds, parent = { type: "trunk" }) => ({ id, path, label: `岔口${id}`, labelByAI: true, parent, cardIds });
const under = (cardId) => ({ type: "later", cardId });

// a 路：a1 下面有一条支路（a2）；a3 走到了最前沿。b 路：b1 能现场往下找；b2、b3 现场找过、没人走到
// （卡下面的“我走过，我来说”只留在这种卡上；没有后来的卡不放，那件事在路尽头集中说）。
const journey = () => ({
  id: "t", prepared: true, title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "去工作" } },
  stages: [{ id: 0, name: "第一年", narration: "" }], gaps: [], concerns: [{ key: "advisor", label: "导师" }],
  cards: [
    withLater("a1", "a", { votes: 9, concerns: [{ key: "advisor", quote: "a1 又说了一句。" }] }), withLater("a2", "a"),
    withLater("a3", "a"), withLater("b1", "b", { votes: 9 }),
    withLater("b2", "b", { laterSearch: "none" }), withLater("b3", "b", { laterSearch: "none" })
  ],
  tree: {
    pins: [pin("p1", "a", ["a1", "a3"]), pin("p2", "a", ["a2"], under("a1")), pin("q1", "b", ["b1", "b2", "b3"])],
    switches: []
  },
  map: { regrets: [] }
});

const QUESTIONS = ["问题一？", "问题二？", "问题三？"];

function server(data, extra = {}) {
  let drafts = 0;
  return (method, path, body) => {
    const own = extra[`${method} ${path}`];
    if (own) return own(body);
    if (path === `/api/journeys/${data.id}`) return structuredClone(data);
    if (path === "/api/crossroads") {
      return { crossroads: [{
        id: data.id, ready: true, title: data.title, situation: "快毕业了",
        questions: [{ ask: "你最在意什么？", options: [{ label: "怕遇到不好的导师", tag: "导师" }] }]
      }] };
    }
    if (path === "/api/hot-crossroad") return { item: null };
    if (path === "/api/interview") return { title: body.title, choice: body.choice, url: "", trace: null, questions: [...QUESTIONS] };
    if (path === "/api/interview/next") return { question: "接着问？" };
    if (path === "/api/draft") {
      drafts += 1;
      return { sections: [{ index: 0, heading: "小标题", text: `第 ${drafts} 段经历。` }], text: `第 ${drafts} 份草稿`, recommendedQuestions: [] };
    }
    return { __status: 404, error: { code: "NOT_FOUND", message: "没有这个接口" } };
  };
}

const open = (data = journey(), { extra, ...options } = {}) => bootApp({ hash: "#/t/walk", routes: server(data, extra), ...options });
const sent = (env, path) => env.calls.filter((call) => call.path === path).map((call) => call.body);
const cardsOn = (env) => env.all("#stages [data-card]").map((el) => el.dataset.card);
const focused = (env) => env.document.activeElement;
// 页面元素互相指着，用 assert.equal 比，失败时会把整页展开打印、耗尽内存。这里只比是不是同一个
const tagOf = (el) => `<${el.localName}${[...el.attrs].map(([name, value]) => ` ${name}="${value}"`).join("")}>`;
const focusIs = (env, selector) => assert.ok(focused(env) === env.one(selector), `焦点应该在 ${selector}，现在在 ${tagOf(focused(env))}`);

// 由测试决定什么时候回、回什么
function deferred() {
  const waiting = [];
  return {
    route: (body) => new Promise((resolve) => waiting.push({ body, resolve })),
    async reply(env, match, value) {
      const at = waiting.findIndex((item) => JSON.stringify(item.body.from) === JSON.stringify(match));
      assert.ok(at >= 0, `没有在等的请求：${JSON.stringify(match)}`);
      waiting.splice(at, 1)[0].resolve(value);
      await env.settle();
    }
  };
}

// 深挖在 parent 下面长出一个新人：回包里带的是“发出请求时的那棵树”再加上这一支
const grownReply = (newId, path, parentId, base = journey()) => ({
  status: "grown", addedCards: [withLater(newId, path, { stage: 0 })],
  tree: { ...base.tree, pins: [...base.tree.pins, pin(`new-${newId}`, path, [newId], under(parentId))] }
});
const laterOf = (cardId) => ({ type: "later", cardId });
const laterButton = (cardId) => `[data-key="card:${cardId}"] > .voice-next [data-later]`;
const expandPath = "POST /api/journeys/t/expand";

// 进采访页 → 交表单 → 答一问 → 整理草稿
async function writeDraft(env) {
  await env.submit("#interviewForm");
  await env.type("#ans0", "我后来换了方向。");
  await env.submit("#draftForm");
}

describe("返工 1 · 第 2 条：路上的“你”卡只复制它自己的稿子", () => {
  test("点哪张复制哪张；没有当前草稿时也能复制；写作页的按钮复制眼前这份", async () => {
    const env = await open();
    await env.click('[data-bud="b2"]');
    await writeDraft(env);
    await env.click("[data-copy]");
    assert.equal(env.copied.at(-1), "第 1 份草稿");
    await env.click("[data-pin-origin]");

    await env.click('[data-bud="b3"]');
    await writeDraft(env);
    await env.click("[data-copy-publish]");
    assert.equal(env.copied.at(-1), "第 2 份草稿");
    await env.click("[data-pin-origin]");

    const links = env.all(".voice.mine [data-copy-mine]");
    assert.equal(links.length, 2);
    // 页面上 b2 的卡排在 b3 前面
    await env.click(links[0]);
    assert.equal(env.copied.at(-1), "第 1 份草稿");
    await env.click(links[1]);
    assert.equal(env.copied.at(-1), "第 2 份草稿");

    // 又进了一次采访页（当前草稿清空了）再回来
    await env.click('[data-bud="b2"]');
    await env.goHash("#/t/walk");
    const before = env.copied.length;
    await env.click(env.all(".voice.mine [data-copy-mine]")[0]);
    assert.deepEqual(env.copied.slice(before), ["第 1 份草稿"]);
  });
});

describe("返工 1 · 第 12 条：从某一步进来，出题接口要知道是哪一步", () => {
  const stepOf = { label: "岔口p1" };

  test("第一问和追问都带 pin，只传节点名，不传别人的原话", async () => {
    const data = journey();
    // a3 现场找过、没人走到：卡下面是能自己来说的空心芽
    data.cards.find((item) => item.id === "a3").laterSearch = "none";
    const env = await open(data);
    await env.click('[data-bud="a3"]');
    await env.submit("#interviewForm");
    assert.deepEqual(sent(env, "/api/interview")[0].pin, stepOf);
    assert.doesNotMatch(env.one("#app").textContent, /a3 又说了一句|你写道/);
    await env.type("#ans0", "我后来换了方向。");
    await env.click("[data-later-next]");
    assert.deepEqual(sent(env, "/api/interview/next")[0].pin, stepOf);
  });

  test("节点名删掉引号后是 1 到 20 字才带 pin，否则整个不带", async () => {
    for (const [label, expected] of [
      ["长".repeat(20), { label: "长".repeat(20) }],
      ["长".repeat(21), undefined],
      ["𠮷".repeat(20), { label: "𠮷".repeat(20) }],
      [`“${"长".repeat(20)}”`, { label: "长".repeat(20) }],
      ["「劝退」『之后』\"＂", { label: "劝退之后" }],
      ["“”「」", undefined]
    ]) {
      const data = journey();
      data.tree.pins.find((item) => item.id === "q1").label = label;
      const env = await open(data);
      await env.click('[data-bud="b2"]');
      await env.submit("#interviewForm");
      await env.type("#ans0", "写一句。");
      await env.click("[data-later-next]");
      for (const body of [sent(env, "/api/interview")[0], sent(env, "/api/interview/next")[0]]) {
        assert.deepEqual(body.pin, expected, label);
        assert.equal("pin" in body, expected !== undefined, label);
      }
    }
  });

  test("返工 2：改成第三种选择（哪怕只差一个字）就不带 pin，也不自动挂回，让用户自己挑", async () => {
    for (const choice of ["在家备考", "去工作了"]) {
      const env = await open();
      await env.click('[data-bud="b2"]');
      env.one("#choice").value = choice;
      await writeDraft(env);
      assert.equal("pin" in sent(env, "/api/interview")[0], false, choice);
      assert.ok(!env.has("[data-pin-origin]"), `${choice}：还是自动挂回原处`);
      await env.click("[data-pin-choose]");
      assert.ok(env.has('#pinChooser [data-pin-pick="q1"]'));
    }
    const env = await open();
    await env.click('[data-bud="b2"]');
    await writeDraft(env);
    assert.ok(env.has("[data-pin-origin]"), "路名一字不差时照旧自动挂回");
  });

  test("改成另一条路、换了岔路口、或不是从某个人那里进来的，都不带 pin", async () => {
    const env = await open();
    await env.click('[data-bud="b2"]');
    env.one("#choice").value = "读博";
    await env.submit("#interviewForm");
    await env.type("#ans0", "写一句。");
    await env.click("[data-later-next]");

    await env.goHash("#/t/walk");
    await env.click('[data-bud="b2"]');
    env.one("#topic").value = "考研还是考公";
    await env.submit("#interviewForm");

    await env.goHash("#/t/walk");
    await env.click("[data-contribute-other]");
    env.one("#topic").value = "读博还是工作";
    env.one("#choice").value = "去工作";
    await env.submit("#interviewForm");

    const bodies = [...sent(env, "/api/interview"), ...sent(env, "/api/interview/next")];
    assert.equal(bodies.length, 4);
    for (const body of bodies) assert.equal("pin" in body, false, JSON.stringify(body));
  });
});

describe("返工 1 · 第 4、11 条：开关跟着会话走", () => {
  const ask = (storage) => bootApp({ hash: "#/t/ask", storage, routes: server(journey()) });
  const walk = (storage) => open(journey(), { storage });
  const switchOf = (env) => env.one('[data-concern="advisor"]').getAttribute("aria-checked");
  const lit = (env) => env.all(".voice.lit").map((el) => el.dataset.card);

  test("追问页说“回答会打开路上你在意的开关”；刷新后开着的还开着，手动关掉的还关着", async () => {
    const storage = new Map();
    let env = await ask(storage);
    assert.equal(env.one("#askNote").textContent, "回答会打开路上你在意的开关");
    await env.click('[data-opt="0"]');
    assert.equal(switchOf(env), "true");
    assert.deepEqual(lit(env), ["a1"]);

    env = await walk(storage);
    assert.equal(switchOf(env), "true", "刷新后开关关上了");
    assert.deepEqual(lit(env), ["a1"]);

    await env.click('[data-concern="advisor"]');
    env = await walk(storage);
    assert.equal(switchOf(env), "false", "手动关掉的开关刷新后又开了");
    assert.deepEqual(lit(env), []);

    await env.click('[data-concern="advisor"]');
    env = await walk(storage);
    assert.equal(switchOf(env), "true");
  });
});

describe("返工 1 · 第 5、6 条：深挖的回包", () => {
  test("两处同时找、回包顺序反过来，两边新长出来的都在", async () => {
    const pending = deferred();
    const env = await open(journey(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    await env.click(laterButton("b1"));
    // 两个回包各自只有自己那一支
    await pending.reply(env, laterOf("b1"), grownReply("b9", "b", "b1"));
    await pending.reply(env, laterOf("a3"), grownReply("a9", "a", "a3"));
    assert.ok(cardsOn(env).includes("a9"), "a 路新长出的人没了");
    assert.ok(cardsOn(env).includes("b9"), "先回来的那一支被晚到的旧树抹掉了");
  });

  const leaveAndReturn = async (answer) => {
    const pending = deferred();
    const env = await open(journey(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    await env.click('[data-bud="b2"]');
    assert.ok(env.has("#interviewForm"));
    await env.goHash("#/t/walk");
    assert.ok(env.has(".next-busy"));
    await pending.reply(env, laterOf("a3"), answer);
    return env;
  };

  test("离开又回来，找到了：当前画面直接画出来", async () => {
    const env = await leaveAndReturn(grownReply("a9", "a", "a3"));
    assert.ok(!env.has(".next-busy"), "还停在“看山正在去知乎找”");
    assert.ok(cardsOn(env).includes("a9"));
  });

  test("离开又回来，没找成：当前画面给出“再试一次”", async () => {
    const env = await leaveAndReturn({ __status: 500, error: { code: "MODEL_ERROR", message: "模型超时" } });
    assert.ok(!env.has(".next-busy"));
    assert.equal(env.one(".next-error button[data-later]").textContent, "再试一次");
  });

  test("请求回来时人在别的屏上：不往那一屏上画", async () => {
    const pending = deferred();
    const env = await open(journey(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    await env.click('[data-bud="b2"]');
    await pending.reply(env, laterOf("a3"), grownReply("a9", "a", "a3"));
    assert.ok(env.has("#interviewForm"));
    await env.goHash("#/t/walk");
    assert.ok(cardsOn(env).includes("a9"));
  });
});

describe("返工 2 · 第 2 条：两个回包造出同号的图钉", () => {
  // a1、a2 都走到了最前沿
  const base = () => ({
    ...journey(),
    cards: [withLater("a1", "a", { votes: 9 }), withLater("a2", "a"), card("b1", "b")],
    tree: { pins: [pin("p1", "a", ["a1", "a2"]), pin("q1", "b", ["b1"])], switches: [] }
  });
  // 用后端自己的拼树函数，从同一棵旧树长出一支
  const replyFor = (parentId, newId) => {
    const data = base();
    const added = withLater(newId, "a");
    const tree = attachExpansion(data.tree, laterOf(parentId), [...data.cards, added], [{ label: "换组", path: "a", cardIds: [newId] }]);
    return { status: "grown", addedCards: [added], tree };
  };

  test("先回 a2 的、后回 a1 的：两个新人各在自己父卡的支路里", async () => {
    const first = replyFor("a2", "n2");
    const second = replyFor("a1", "n1");
    const newPin = (reply) => reply.tree.pins.find((item) => item.parent.type === "later");
    assert.equal(newPin(first).id, newPin(second).id, "前提：两个回包的新图钉撞号");
    const pending = deferred();
    const env = await open(base(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a2"));
    await env.click(laterButton("a1"));
    await pending.reply(env, laterOf("a2"), first);
    await pending.reply(env, laterOf("a1"), second);
    const branchOf = (parentId) => env.all(`.branch[data-branch="${parentId}"] [data-card]`).map((el) => el.dataset.card);
    assert.deepEqual(branchOf("a1"), ["n1"]);
    await env.click(laterButton("a2"));
    assert.deepEqual(branchOf("a2"), ["n2"], "a2 的支路没了，或者人挪到了别处");
    await env.click(laterButton("a1"));
    assert.deepEqual(branchOf("a1"), ["n1"]);
    assert.equal(sent(env, "/api/journeys/t/expand").length, 2, "两条支路都在手上，不该再去找");
  });
});

describe("返工 2 · 第 3 条：离开到别的路口再回来", () => {
  const other = () => ({ ...journey(), id: "u", title: "考研还是考公" });
  const start = async () => {
    const pending = deferred();
    const env = await open(journey(), { extra: {
      [expandPath]: pending.route, "GET /api/journeys/u": () => other(),
      "POST /api/journeys/u/expand": () => ({ status: "none" })
    } });
    await env.click(laterButton("a3"));
    await env.goHash("#/u/walk");
    assert.match(env.one("#app").textContent, /考研还是考公/);
    return { env, pending };
  };
  const answer = () => grownReply("a9", "a", "a3");

  test("回包到之前回来：眼前的画面收到结果，不再停在等待", async () => {
    const { env, pending } = await start();
    await env.goHash("#/t/walk");
    await pending.reply(env, laterOf("a3"), answer());
    assert.ok(!env.has(".next-busy"), "还停在“看山正在去知乎找”");
    assert.ok(cardsOn(env).includes("a9"), "新卡没出现");
  });

  test("回包到的时候人还在别的路口：回来能看到结果，别的路口不受影响", async () => {
    const { env, pending } = await start();
    await pending.reply(env, laterOf("a3"), answer());
    // 别的路口上同一个编号的卡还没找过：点它要自己去找，不能冒出这边找到的人
    await env.click(laterButton("a3"));
    assert.equal(sent(env, "/api/journeys/u/expand").length, 1);
    assert.ok(!cardsOn(env).includes("a9"), "别的路口混进了这边找到的人");
    await env.goHash("#/t/walk");
    assert.ok(!env.has(".next-busy"));
    assert.ok(cardsOn(env).includes("a9"), "找到的人丢了");
  });

  test("在别的路口停过、回头挑岔口：挑的是手上这份，刚长出来的岔口在里面", async () => {
    const env = await open(journey(), { extra: {
      [expandPath]: () => grownReply("a9", "a", "a3"), "GET /api/journeys/u": () => other()
    } });
    await env.click(laterButton("a3"));
    await env.click('[data-bud="b2"]');
    env.one("#choice").value = "在家备考";
    await writeDraft(env);
    await env.goHash("#/u/walk");
    await env.goHash("#/later");
    await env.click("[data-pin-choose]");
    assert.ok(env.has('#pinChooser [data-pin-pick="new-a9"]'), "刚长出来的岔口不在里面");
    assert.equal(sent(env, "/api/journeys/t").length, 1, "手上有这份，不该重新去拿");
  });

  const askAgain = async (reply) => {
    const pending = deferred();
    const env = await open(journey(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    await env.goHash("#/t/ask");
    await env.click('[data-opt="0"]');
    assert.ok(env.has("#walkScreen"));
    // 在空白处点一下：焦点不在任何元素上
    focused(env).blur();
    assert.ok(focused(env) === env.document.body, `前提：焦点没落在哪个元素上，现在在 ${tagOf(focused(env))}`);
    await pending.reply(env, laterOf("a3"), reply);
    assert.ok(!env.has(".next-busy"));
    assert.ok(focused(env) === env.document.body, `这一遍里没人在等，不该把焦点拽过去：现在在 ${tagOf(focused(env))}`);
    return env;
  };

  test("等的时候重新问了一遍同一个路口（换了一份数据）：结果记到眼前这份上", async () => {
    const env = await askAgain(answer());
    assert.equal(env.one(laterButton("a3")).getAttribute("aria-expanded"), "false");
    await env.click(laterButton("a3"));
    assert.ok(cardsOn(env).includes("a9"), "眼前这份数据没拿到结果");
    assert.equal(sent(env, "/api/journeys/t/expand").length, 1);
  });

  test("换了一份数据以后没找成：新的这一遍里不冒出报错", async () => {
    const env = await askAgain({ __status: 500, error: { code: "MODEL_ERROR" } });
    assert.ok(!env.has(".next-error"));
  });
});

describe("返工 2 · 第 6 条：重画后焦点还给同一个链接", () => {
  const data = () => {
    const value = journey();
    value.cards.find((item) => item.id === "b2").transition = {
      from: "a", to: "b", summary: "不读了。", from_evidence: "读了一年。", to_evidence: "去上班了。"
    };
    value.tree.switches = [{ cardId: "b2" }];
    return value;
  };
  const kept = async (pick) => {
    const pending = deferred();
    const env = await open(data(), { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    pick(env).focus();
    assert.ok(focused(env) === pick(env), "前提：焦点放上去了");
    await pending.reply(env, laterOf("a3"), grownReply("a9", "a", "a3", data()));
    const now = pick(env);
    assert.ok(focused(env) === now, `焦点应该还在 ${tagOf(now)}，现在在 ${tagOf(focused(env))}`);
  };

  test("某张卡的“看原回答”", () => kept((env) => env.one('[data-key="card:b2"] .voice-foot a')));
  test("路尽头同一个人第二段原话下面的“看原回答”", () => kept((env) => env.all("#roadEnd .turn-evidence a")[1]));
  test("路尽头的依据人名", () => kept((env) => env.one("#roadEnd .basis-who")));
  test("路尽头的按钮", () => kept((env) => env.one("#roadEnd [data-contribute-other]")));
});

describe("返工 2 · 第 7 条：只恢复用得上的开关", () => {
  const restore = async (saved) => {
    const data = journey();
    data.concerns.push({ key: "city", label: "城市" });
    const storage = new Map([["houlaine_session_v3", JSON.stringify({ switches: { t: saved } })]]);
    return open(data, { storage });
  };

  test("不存在的、一个人都点不亮的开关丢掉，卡不会莫名其妙全变暗", async () => {
    const env = await restore(["ghost", "city"]);
    assert.equal(env.all(".voice.dim").length, 0, "页面上没有开着的开关，卡却变暗了");
    assert.equal(env.one("#concernNote").textContent, "");
    await env.click('[data-concern="advisor"]');
    assert.deepEqual(JSON.parse(env.storage.get("houlaine_session_v3")).switches.t, ["advisor"]);
  });

  test("还能用的照样恢复", async () => {
    const env = await restore(["ghost", "advisor"]);
    assert.equal(env.one('[data-concern="advisor"]').getAttribute("aria-checked"), "true");
    assert.deepEqual(env.all(".voice.lit").map((el) => el.dataset.card), ["a1"]);
    assert.doesNotMatch(env.one("#concernNote").textContent, /城市|「」/);
  });
});

describe("返工 1 · 第 10 条：深挖时键盘焦点不丢", () => {
  const start = async (data = journey()) => {
    const pending = deferred();
    const env = await open(data, { extra: { [expandPath]: pending.route } });
    await env.click(laterButton("a3"));
    return { env, pending };
  };

  test("等待时在等待提示上；长出来以后在新路牌上", async () => {
    const { env, pending } = await start();
    focusIs(env, ".next-busy");
    await pending.reply(env, laterOf("a3"), grownReply("a9", "a", "a3"));
    focusIs(env, '.branch-sign[data-from="a3"]');
    assert.equal(focused(env).getAttribute("tabindex"), "-1");
  });

  test("没人走到：在空心芽上；没找成：在“再试一次”上", async () => {
    let { env, pending } = await start();
    await pending.reply(env, laterOf("a3"), { status: "none" });
    focusIs(env, '[data-key="card:a3"] .walk-bud');
    ({ env, pending } = await start());
    await pending.reply(env, laterOf("a3"), { __status: 500, error: { code: "MODEL_ERROR" } });
    focusIs(env, ".next-error button[data-later]");
  });

  test("路牌下的“再找几个”：等待、找到、没找到、没找成都有落点", async () => {
    const more = { type: "pin", pinId: "p2" };
    for (const [answer, target] of [
      [{ status: "grown", addedCards: [card("a8", "a")], tree: { ...journey().tree, pins: [journey().tree.pins[0], pin("p2", "a", ["a2", "a8"], under("a1")), journey().tree.pins[2]] } }, '[data-sign="p2"]'],
      [{ status: "none" }, '[data-sign="p2"] .sign-none'],
      [{ __status: 429, error: { code: "BUSY", message: "忙" } }, '[data-sign="p2"] .next-error button']
    ]) {
      const pending = deferred();
      const env = await open(journey(), { extra: { [expandPath]: pending.route } });
      await env.click(laterButton("a1"));
      await env.click('[data-more="p2"]');
      focusIs(env, '[data-sign="p2"] .next-busy');
      await pending.reply(env, more, answer);
      focusIs(env, target);
    }
  });

  test("等的时候已经去看别处了，结果回来不把焦点抢走", async () => {
    const { env, pending } = await start();
    env.one('[data-bud="b2"]').focus();
    await pending.reply(env, laterOf("a3"), grownReply("a9", "a", "a3"));
    focusIs(env, '[data-bud="b2"]');
  });
});

/* ---------------- 样式表读成规则 ---------------- */

function cssRules() {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [];
  const stack = [];
  let text = "";
  for (const char of css) {
    if (char === "{") {
      stack.push({ head: text.trim(), at: stack.at(-1)?.head ?? "" });
      text = "";
    } else if (char === "}") {
      const rule = stack.pop();
      if (!rule.head.startsWith("@")) {
        const media = stack.map((item) => item.head).find((head) => head.startsWith("@media")) ?? "";
        const declared = Object.fromEntries(text.split(";").map((line) => line.split(/:(.*)/s).map((part) => part?.trim())).filter(([name, value]) => name && value));
        rules.push({ media, selectors: rule.head.split(",").map((item) => item.trim()), declared });
      }
      text = "";
    } else text += char;
  }
  return rules;
}

describe("返工 1 · 第 9 条：换了人不画实线", () => {
  test("支路上每一段连的都是两张不同的卡，画出来全是点线", async () => {
    const env = await open();
    await env.click(laterButton("a1"));
    const lines = env.all("#roads path.br");
    const ends = lines.map((line) => [line.dataset.from, line.dataset.to]);
    assert.deepEqual(ends, [["person:a1", "pin:p2"], ["pin:p2", "person:a2"]]);
    const rules = cssRules();
    for (const line of lines) {
      const kind = line.dataset.kind;
      const dashes = rules.filter((rule) => rule.selectors.includes(`.roads .br.${kind}`)).map((rule) => rule.declared["stroke-dasharray"]);
      assert.deepEqual(dashes.filter(Boolean), [".1 10"], `${kind} 这种线不是点线`);
      assert.equal(line.getAttribute("pathLength"), null, "点线做长度归一化会挤成实线");
    }
    for (const rule of rules) {
      if (!rule.selectors.some((selector) => /\.br\b/.test(selector))) continue;
      assert.ok(!rule.declared["stroke-dasharray"] || rule.declared["stroke-dasharray"] === ".1 10",
        `${rule.selectors} 把点线改成了别的样子`);
    }
  });
});

describe("返工 1 · 第 14 条：动画做到一半打开“减少动态效果”", () => {
  test("正在描的线当场描完，排队等着露面的人当场露面", async () => {
    const env = await open(journey(), { calm: false });
    await env.click(laterButton("a1"));
    const waiting = () => env.all(".branch > [data-key]").filter((el) => !el.classList.contains("in"));
    assert.ok(env.all("#roads path.growing").length > 0, "前提：线还在描");
    assert.ok(waiting().length > 0, "前提：支路上的人还没露面");
    assert.ok(env.one("#walker").classList.contains("hop"), "前提：看山还在跳");
    await env.setCalm(true);
    assert.equal(env.all("#roads path.growing").length, 0);
    assert.equal(waiting().length, 0);
    assert.ok(!env.one("#walker").classList.contains("hop"));
  });
});

describe("返工 2 · 第 8 条：整张图正在长的时候打开“减少动态效果”", () => {
  test("排着队的点当场全部出现", async () => {
    const env = await open(journey(), { calm: false });
    await env.click(".end-cta [data-overview]");
    const hidden = () => env.all(".overview-art .tn").filter((el) => el.classList.contains("waiting")).length;
    assert.ok(hidden() > 0, "前提：还有点没出现");
    await env.setCalm(true);
    assert.equal(hidden(), 0);
  });
});

describe("返工 1 · 第 8 条：看整张图时深层支路不被切掉", () => {
  test("手机上连开六层，每个点都在画布里", async () => {
    const data = journey();
    for (const path of ["a", "b"]) {
      let parent = path === "a" ? "a2" : "b1";
      for (let level = 1; level <= 6; level += 1) {
        const id = `${path}-deep${level}`;
        data.cards.push(withLater(id, path));
        data.tree.pins.push(pin(`pin-${id}`, path, [id], under(parent)));
        parent = id;
      }
    }
    const env = await open(data, { width: 375 });
    await env.click(".end-cta [data-overview]");
    const svg = env.one(".overview-art svg");
    const [left, , width] = svg.getAttribute("viewBox").split(" ").map(Number);
    const xs = env.all(".overview-art .tn").map((el) => Number(el.getAttribute("transform").match(/translate\((-?[\d.]+)/)[1]));
    assert.ok(xs.length > 20);
    assert.ok(Math.min(...xs) >= left + 19, `最左边的点在 ${Math.min(...xs)}，画布从 ${left} 开始`);
    assert.ok(Math.max(...xs) <= left + width - 19, `最右边的点在 ${Math.max(...xs)}，画布到 ${left + width}`);
    // “你在这儿”还在两条路分开的地方
    const fork = env.one(".overview-art .fork-origin").getAttribute("transform");
    assert.equal(fork, "translate(470 40)");
  });
});

describe("返工 1 · 第 15 条：两处只靠样式表的效果", () => {
  const rules = cssRules();
  const declared = (selector, media = "") => Object.assign({}, ...rules
    .filter((rule) => rule.selectors.includes(selector) && (media ? rule.media.includes(media) : !rule.media)).map((rule) => rule.declared));

  test("两条路名吸顶：电脑上是路名条，手机上是切换按钮条", () => {
    assert.equal(declared(".trailheads").position, "sticky");
    assert.ok(declared(".trailheads").top);
    assert.equal(declared(".path-tabs", "max-width: 760px").position, "sticky");
    assert.ok(declared(".path-tabs", "max-width: 760px").top);
  });

  test("减少动态效果：所有动画和过渡都压到接近 0", () => {
    const all = declared("*", "prefers-reduced-motion: reduce");
    const ms = (value) => {
      const [, number, unit] = String(value).match(/^([\d.]+)(ms|s)\b/) ?? [];
      return number === undefined ? Infinity : Number(number) * (unit === "s" ? 1000 : 1);
    };
    assert.ok(ms(all["animation-duration"]) <= 1, `动画时长 ${all["animation-duration"]}`);
    assert.ok(ms(all["animation-delay"]) <= 1, `动画延迟 ${all["animation-delay"]}`);
    assert.match(String(all["animation-iteration-count"]), /^1\b/);
    assert.ok(/^none\b/.test(all.transition) || ms(all["transition-duration"]) <= 1, `过渡 ${all.transition}`);
    for (const key of ["animation-duration", "animation-delay", "transition"]) assert.match(String(all[key]), /!important/, key);
  });
});
