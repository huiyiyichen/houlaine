// 路尽头的问看山和圆桌：假接口按 docs/13 4.3 的约定回 SSE，在假浏览器里点一遍。
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { bootApp, sseStream } from "./fake-dom.mjs";
import { postEvents } from "./sse.js";
import { buildModel } from "./tree.js";
import { doubtOptions, guideHistory, talkError } from "./talk.js";

/* ---------------- 样例路口（和 app.test.mjs 同一个） ---------------- */

const card = (id, path, extra = {}) => ({
  id, path, author: `人${id}`, role: "", text: `${id} 先说了一句。${id} 又说了一句。`, event: { quote: `${id} 先说了一句。` },
  later: null, concerns: [], votes: 1, year: 2024, stage: 0, url: "https://www.zhihu.com/question/1/answer/2", ...extra
});
const withLater = (id, path, extra) => card(id, path, { later: { quote: `${id} 又说了一句。` }, ...extra });
const pin = (id, path, cardIds, parent = { type: "trunk" }) => ({ id, path, label: `岔口${id}`, labelByAI: true, parent, cardIds });
const under = (cardId) => ({ type: "later", cardId });

// a1 下面有一条支路（a2）；b1 在 b 路的主路上
const journey = () => ({
  id: "t", prepared: true, title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "去工作" } },
  stages: [{ id: 0, name: "第一年", narration: "" }], gaps: [], concerns: [{ key: "advisor", label: "导师" }],
  cards: [
    withLater("a1", "a", { votes: 9, concerns: [{ key: "advisor", quote: "a1 又说了一句。" }] }), withLater("a2", "a"),
    withLater("a3", "a"), withLater("b1", "b", { votes: 9 }), card("b2", "b"), card("b3", "b")
  ],
  tree: {
    pins: [pin("p1", "a", ["a1", "a3"]), pin("p2", "a", ["a2"], under("a1")), pin("q1", "b", ["b1", "b2", "b3"])],
    switches: []
  },
  map: { regrets: [] }
});

function server(data, extra = {}) {
  return (method, path, body) => {
    const own = extra[`${method} ${path}`];
    if (own) return own(body);
    if (path === `/api/journeys/${data.id}`) return structuredClone(data);
    if (path === "/api/crossroads") return { crossroads: [{ id: data.id, ready: true, title: data.title, situation: "快毕业了", questions: [] }] };
    if (path === "/api/hot-crossroad") return { item: null };
    if (path === "/api/interview") return { title: body.title, choice: body.choice, url: "", trace: null, questions: ["问题一？", "问题二？", "问题三？"] };
    return { __status: 404, error: { code: "NOT_FOUND", message: "没有这个接口" } };
  };
}

const open = (data = journey(), { extra, ...options } = {}) => bootApp({ hash: "#/t/walk", routes: server(data, extra), ...options });
const sent = (env, path) => env.calls.filter((call) => call.path === path).map((call) => call.body);
const cardsOn = (env) => env.all("#stages [data-card]").map((el) => el.dataset.card);
const focused = (env) => env.document.activeElement;
const tagOf = (el) => `<${el.localName}${[...el.attrs].map(([name, value]) => ` ${name}="${value}"`).join("")}>`;
const focusIs = (env, selector) => assert.ok(focused(env) === env.one(selector), `焦点应该在 ${selector}，现在在 ${tagOf(focused(env))}`);
const textOf = (env, selector) => env.one(selector).textContent;

const GUIDE = "POST /api/guide";
const DEBATE = "POST /api/debate";
const EXPAND = "POST /api/journeys/t/expand";
const TOLD = JSON.stringify({
  outline: { id: "t", title: "读博还是工作", situation: "我是研二学生", questions: [], prepared: true },
  switches: { t: ["advisor"] }
});

/* ---------------- 问看山 ---------------- */

const answer = {
  type: "answer", aiLabeled: true,
  points: [{ text: "先看导师带不带人。", refs: ["a1", "nobody"] }, { text: "论文压力也要想。", refs: ["a2"] }],
  advice: { text: "先找师兄师姐聊聊。", refs: [] }
};
const ask = async (env, question) => {
  env.one("#guideInput").value = question;
  await env.submit("#guideForm");
};
const baseTree = () => journey().tree;
const grownReply = (card) => ({
  status: "grown", addedCards: [card],
  tree: { ...baseTree(), pins: baseTree().pins.map((item) => (item.id === "q1" ? { ...item, cardIds: [...item.cardIds, card.id] } : item)) }
});
const noneReply = { status: "none", addedCards: [], tree: baseTree() };

describe("问看山：回答", () => {
  test("请求带上处境和开着的开关；回答标明由 AI 写成；依据只列页面上走得到的人，点名字走回那张卡", async () => {
    const env = await open(journey(), { storage: new Map([["houlaine_session_v3", TOLD]]), extra: { [GUIDE]: () => sseStream([answer]) } });
    await ask(env, "导师不带人怎么办？");
    assert.deepEqual(sent(env, "/api/guide"), [{
      journeyId: "t", mode: "ask", question: "导师不带人怎么办？", history: [],
      profile: { situation: "我是研二学生", concernsOn: ["advisor"] }
    }]);
    const thread = textOf(env, "#guideThread");
    assert.match(thread, /看山由 AI 写成/);
    assert.match(thread, /先看导师带不带人。.*论文压力也要想。/s);
    assert.match(thread, /下一步先找师兄师姐聊聊。/);
    assert.deepEqual(env.all("#guideThread .basis-who").map((el) => el.textContent), ["人a1", "人a2"], "依据 nobody 不在页面上，不列");
    // a2 在没打开的支路里：点名字把支路打开，走到那张卡
    assert.ok(!cardsOn(env).includes("a2"));
    await env.click(env.all("#guideThread .basis-who")[1]);
    assert.ok(cardsOn(env).includes("a2"));
    focusIs(env, "#card-a2");
  });

  test("不是这个路口的处境不带；追问时带上前面的问答，只留最后几条", async () => {
    const storage = new Map([["houlaine_session_v3", JSON.stringify({ outline: { id: "x", title: "别的路口", situation: "别人的处境", questions: [] } })]]);
    const env = await open(journey(), { storage, extra: { [GUIDE]: () => sseStream([answer]) } });
    await ask(env, "第一问？");
    assert.equal(sent(env, "/api/guide")[0].profile.situation, "");
    await ask(env, "那第二问呢？");
    assert.deepEqual(sent(env, "/api/guide")[1].history, [
      { role: "user", text: "第一问？" }, { role: "assistant", text: "先看导师带不带人。 论文压力也要想。" }
    ]);
    for (const question of ["第三问？", "第四问？", "第五问？"]) await ask(env, question);
    assert.equal(sent(env, "/api/guide")[4].history.length, 4);
    assert.equal(sent(env, "/api/guide")[4].history.at(-2).text, "第四问？");
  });

  test("问题太短、太长、上一句还没答完：不发请求，说清楚", async () => {
    const stream = sseStream();
    const env = await open(journey(), { extra: { [GUIDE]: () => stream } });
    await ask(env, "嗯");
    assert.match(textOf(env, "#guideError"), /至少 2 个字/);
    await ask(env, "长".repeat(301));
    assert.match(textOf(env, "#guideError"), /300 字/);
    assert.equal(sent(env, "/api/guide").length, 0);
    await ask(env, "导师怎么样？");
    assert.equal(sent(env, "/api/guide").length, 1);
    assert.match(textOf(env, "#guideThread"), /看山在翻这张图上的人/);
    assert.ok(env.one('#guideForm button[type="submit"]').disabled, "回着的时候不能再发");
    stream.push(answer);
    stream.end();
    await env.settle();
    assert.ok(!env.one('#guideForm button[type="submit"]').disabled);
    assert.ok(!env.has(".talk-wait"));
  });

  test("没写完的字离开再回来还在", async () => {
    const env = await open(journey(), { extra: { "GET /api/journeys/u": () => ({ ...journey(), id: "u", title: "考研还是考公" }) } });
    await env.type("#guideInput", "写到一半");
    await env.goHash("#/u/walk");
    await env.goHash("#/t/walk");
    assert.equal(env.one("#guideInput").value, "写到一半");
  });
});

describe("问看山：图上没人讲过", () => {
  const gapRun = async (pinId, expand) => {
    const extra = { [GUIDE]: () => sseStream([{ type: "gap", pinId }]) };
    if (expand) extra[EXPAND] = expand;
    const env = await open(journey(), { extra });
    await ask(env, "读博后悔了怎么办");
    return env;
  };

  test("拿原问题去那一步现找；长出来了告诉你，点名字走过去", async () => {
    const env = await gapRun("q1", () => grownReply(card("b9", "b")));
    assert.deepEqual(sent(env, "/api/journeys/t/expand"), [{ from: { type: "pin", pinId: "q1" }, hint: "读博后悔了怎么办" }]);
    const thread = textOf(env, "#guideThread");
    assert.match(thread, /看山在这张图上还没找到讲这个的人/);
    assert.match(thread, /找到了 1 位，已经长到路上了/);
    assert.ok(cardsOn(env).includes("b9"), "新人长到了路上");
    await env.click('#guideThread [data-goto="b9"]');
    focusIs(env, "#card-b9");
  });

  test("没找到：留空心芽，能从这一步写起（采访第一问带这一步）", async () => {
    const env = await gapRun("q1", () => noneReply);
    assert.match(textOf(env, "#guideThread"), /还没找到走到这一步的人/);
    await env.click("[data-talk-mine]");
    await env.submit("#interviewForm");
    assert.deepEqual(sent(env, "/api/interview")[0].pin, { label: "岔口q1" });
  });

  test("看山没指出是哪一步：不去找，只留“我走过，我来说”", async () => {
    const env = await gapRun(null);
    assert.equal(sent(env, "/api/journeys/t/expand").length, 0);
    assert.match(textOf(env, "#guideThread"), /这一步还空着/);
    assert.ok(env.has("[data-talk-mine]"));
  });

  test("现找失败：照实说，能再试一次", async () => {
    let tries = 0;
    const env = await gapRun("q1", () => (tries++ ? grownReply(card("b9", "b")) : { __status: 500, error: { code: "MODEL_ERROR", message: "" } }));
    assert.match(textOf(env, "#guideThread"), /这次没能往下找/);
    await env.click("[data-talk-retry]");
    assert.match(textOf(env, "#guideThread"), /找到了 1 位/);
    assert.equal(sent(env, "/api/journeys/t/expand").length, 2);
  });

  test("现找的次数用完了：说用完了，不给重试", async () => {
    const env = await gapRun("q1", () => ({ __status: 429, error: { code: "EXPAND_LIMIT", message: "今天现场找人的次数用完了。" } }));
    assert.match(textOf(env, "#guideThread"), /今天现场找人的次数用完了/);
    assert.ok(!env.has("[data-talk-retry]"));
  });
});

describe("问看山：带我走一遍", () => {
  const tour = {
    type: "tour", aiLabeled: true,
    stops: [{ cardId: "a1", why: "他讲了导师带不带人。" }, { cardId: "a2", why: "他写了论文压力。" }, { cardId: "b2", why: "他中途改去工作。" }]
  };
  const bar = (env) => env.one("#tourBar");

  test("按顺序走过三个人，每位一句为什么（标 AI），上一位、下一位、退出", async () => {
    const env = await open(journey(), { extra: { [GUIDE]: () => sseStream([tour]) } });
    await env.click("[data-talk-tour]");
    assert.deepEqual(sent(env, "/api/guide"), [{ journeyId: "t", mode: "tour", profile: { situation: "", concernsOn: [] } }]);
    assert.ok(!bar(env).hidden);
    assert.match(bar(env).textContent, /人a1.*第 1 \/ 3 位.*他讲了导师带不带人。看山说 · 由 AI 写成/s);
    focusIs(env, '#tourBar [data-tour="next"]');
    await env.click('#tourBar [data-tour="next"]');
    assert.match(bar(env).textContent, /人a2.*第 2 \/ 3 位/s);
    assert.ok(cardsOn(env).includes("a2"), "走到支路里的人，把支路打开");
    await env.click('#tourBar [data-tour="prev"]');
    assert.match(bar(env).textContent, /第 1 \/ 3 位/);
    assert.ok(bar(env).querySelector('[data-tour="prev"]').disabled);
    await env.click('#tourBar [data-tour="next"]');
    await env.click('#tourBar [data-tour="next"]');
    assert.match(bar(env).textContent, /人b2.*第 3 \/ 3 位.*走完了/s);
    await env.click('#tourBar [data-tour="next"]');
    assert.ok(bar(env).hidden, "走完了条就收起来");
    focusIs(env, "#guideThread .talk-item");
  });

  test("随时能退出：退出键，或者 Esc", async () => {
    const env = await open(journey(), { extra: { [GUIDE]: () => sseStream([tour]) } });
    await env.click("[data-talk-tour]");
    await env.click('#tourBar [data-tour="exit"]');
    assert.ok(bar(env).hidden);
    focusIs(env, "[data-talk-walk]");
    await env.click("[data-talk-walk]");
    assert.ok(!bar(env).hidden, "从列表里能重新开始");
    env.document.emit("keydown", { key: "Escape" });
    assert.ok(bar(env).hidden);
  });

  test("看山挑的人不在页面上就不列；列表里的名字点得开", async () => {
    const odd = { ...tour, stops: [{ cardId: "ghost", why: "查无此人。" }, ...tour.stops] };
    const env = await open(journey(), { extra: { [GUIDE]: () => sseStream([odd]) } });
    await env.click("[data-talk-tour]");
    assert.match(textOf(env, "#guideThread"), /挑了 3 位/);
    assert.doesNotMatch(textOf(env, "#guideThread"), /查无此人/);
    assert.match(bar(env).textContent, /人a1.*第 1 \/ 3 位/s);
  });
});

describe("问看山：开不了口", () => {
  const run = async (events) => {
    const env = await open(journey(), { extra: { [GUIDE]: () => sseStream(events) } });
    await ask(env, "导师怎么样？");
    return env;
  };

  test("高风险问题：给边界卡，不当回答；“换个说法再写”回到输入框", async () => {
    const env = await run([{ type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "crisis", message: "先联系 12356 心理援助热线。" } }]);
    assert.match(textOf(env, "#guideThread .boundary-card"), /先联系 12356/);
    assert.doesNotMatch(textOf(env, "#guideThread"), /由 AI 写成/);
    await env.click("[data-talk-reset]");
    focusIs(env, "#guideInput");
  });

  test("没有可用经历：照实说，不给重试；核对没过：说没过核对，不说“没人讲过”，给重试", async () => {
    const none = await run([{ type: "unavailable", reason: "no-cards" }]);
    assert.match(textOf(none, "#guideThread"), /还没有能用来回答的经历/);
    assert.ok(!none.has("[data-talk-retry]"));

    const stream = [[{ type: "unavailable", reason: "check-failed" }], [answer]];
    const env = await open(journey(), { extra: { [GUIDE]: () => sseStream(stream.shift()) } });
    await ask(env, "导师怎么样？");
    assert.match(textOf(env, "#guideThread"), /没过核对/);
    assert.doesNotMatch(textOf(env, "#guideThread"), /没找到讲这个的人/);
    await env.click("[data-talk-retry]");
    assert.match(textOf(env, "#guideThread"), /先看导师带不带人/);
    assert.equal(env.all("#guideThread .talk-item").length, 1, "重试的是同一条，不多出一条");
    assert.equal(sent(env, "/api/guide").length, 2);
  });

  test("次数用完（429）说用完了；断线说断了并给重试", async () => {
    const limited = await open(journey(), { extra: { [GUIDE]: () => ({ __status: 429, error: { code: "VISITOR_LIMIT", message: "今天问看山的次数用完了。" } }) } });
    await ask(limited, "导师怎么样？");
    assert.match(textOf(limited, "#guideThread"), /今天问看山的次数用完了/);
    assert.ok(!limited.has("[data-talk-retry]"));

    const stream = sseStream();
    const env = await open(journey(), { extra: { [GUIDE]: () => stream } });
    await ask(env, "导师怎么样？");
    stream.fail();
    await env.settle();
    assert.match(textOf(env, "#guideThread"), /连接中断了/);
    assert.ok(env.has("[data-talk-retry]"));
  });
});

/* ---------------- 圆桌 ---------------- */

const turn = (speaker, phase, points) => ({ type: "turn", speaker, phase, points });
const verdict = {
  type: "verdict", lean: "a", aiLabeled: true, refs: ["a1"],
  sentence: "按你说的情况，看山更倾向读博这条路，主要因为导师靠得住。",
  reasons: [{ text: "有人说论文能发出来。", refs: ["a2"] }],
  flipIf: "如果导师其实不带人。", checkFirst: "先问问师兄师姐。"
};
const sit = async (env, doubt) => {
  env.one("#doubtInput").value = doubt;
  await env.submit("#debateForm");
};

describe("圆桌", () => {
  test("选项用这张图上的在意事项和路牌名拼；点一个填进输入框", async () => {
    const env = await open(journey());
    const chips = env.all("[data-talk-doubt]").map((el) => el.dataset.talkDoubt);
    assert.deepEqual(chips, ["最放不下的是「导师」", "想弄清走到「岔口q1」之后会怎样", "想弄清走到「岔口p1」之后会怎样", "想弄清走到「岔口p2」之后会怎样"], "人多的路牌排前面");
    await env.click(env.all("[data-talk-doubt]")[0]);
    assert.equal(env.one("#doubtInput").value, "最放不下的是「导师」");
    assert.equal(env.all("[data-talk-doubt]")[0].getAttribute("aria-pressed"), "true");
    focusIs(env, "#doubtInput");
  });

  test("一场完整的：事件到一条出一条；阿岚在左、阿麦在右、看山居中；结论标 AI 的判断", async () => {
    const stream = sseStream();
    const env = await open(journey(), { calm: false, storage: new Map([["houlaine_session_v3", TOLD]]), extra: { [DEBATE]: () => stream } });
    await sit(env, "导师靠不靠得住？");
    assert.deepEqual(sent(env, "/api/debate"), [{ journeyId: "t", doubt: "导师靠不靠得住？", profile: { situation: "我是研二学生", concernsOn: ["advisor"] } }]);
    assert.match(textOf(env, "#debateThread"), /你卡在：导师靠不靠得住？/);
    assert.match(textOf(env, "#debateStatus"), /阿岚和阿麦在看各自那条路上的人/);
    assert.ok(env.one("#doubtInput").disabled, "开着的时候不能再开一场");

    stream.push(turn("a", "open", [{ text: "读博这边，导师是关键。", refs: ["a1"] }]));
    await env.settle();
    assert.equal(env.all("#debateThread .turn").length, 1);
    assert.equal(env.all(".turn-a").length, 1);
    assert.match(textOf(env, "#debateStatus"), /看山在挑两边的毛病/);
    stream.push(turn("b", "open", [{ text: "工作这边，先有收入。", refs: ["b1"] }]));
    stream.push(turn("c", "ask", [{ to: "a", text: "有人导师不带人，怎么看？", refs: ["b2"] }, { to: "b", text: "有人后来后悔？", refs: [] }]));
    await env.settle();
    stream.push(turn("a", "reply", [{ text: "导师不带人确实是风险。", refs: ["a1"] }]));
    stream.push(turn("b", "reply", [{ text: "后悔的人也有。", refs: ["b1"] }]));
    await env.settle();
    assert.deepEqual(env.all("#debateThread .turn").map((el) => el.classList.contains("turn-a") ? "a" : el.classList.contains("turn-b") ? "b" : "c"), ["a", "b", "c", "a", "b"]);
    const judge = env.one(".turn-c").textContent;
    assert.match(judge, /看山.*裁判.*提问.*问阿岚：有人导师不带人，怎么看？.*问阿麦：有人后来后悔/s);
    assert.match(env.all(".turn-a")[0].textContent, /阿岚.*读博这边 · 亮观点.*AI.*读博这边，导师是关键。.*依据：人a1/s);
    assert.match(env.all(".turn-b")[0].textContent, /阿麦.*去工作这边/s);
    assert.ok(!env.has(".verdict"), "结论放最后，没到不出现");
    assert.ok(env.all("#debateThread .talk-in").length > 0, "没开“减少动态效果”时，新发言带出场动画");

    stream.push(verdict);
    stream.end();
    await env.settle();
    const end = textOf(env, ".verdict");
    assert.match(end, /AI 的判断.*看山给的倾向，决定权在你.*看山更倾向读博这条路.*依据：人a1.*理由.*有人说论文能发出来。.*什么情况下反过来.*如果导师其实不带人。.*先去弄清.*先问问师兄师姐。/s);
    assert.ok(!env.has("#debateStatus"));
    assert.ok(!env.one("#doubtInput").disabled, "说完了能再开一场");
    // 依据里的名字点得开
    await env.click(env.all(".verdict .basis-who")[0]);
    focusIs(env, "#card-a1");
  });

  test("开了“减少动态效果”：发言直接出现，不带出场动画", async () => {
    const env = await open(journey(), { calm: true, extra: { [DEBATE]: () => sseStream([turn("a", "open", [{ text: "读博这边。", refs: [] }])]) } });
    await sit(env, "导师靠不靠得住？");
    assert.equal(env.all("#debateThread .turn").length, 1);
    assert.equal(env.all("#debateThread .talk-in").length, 0);
  });

  test("没写或写太长：不开，说清楚", async () => {
    const env = await open(journey(), { extra: { [DEBATE]: () => sseStream([]) } });
    await sit(env, "   ");
    assert.match(textOf(env, "#debateError"), /点一个/);
    await sit(env, "长".repeat(501));
    assert.match(textOf(env, "#debateError"), /500 字/);
    assert.equal(sent(env, "/api/debate").length, 0);
  });

  test("人离开了这一屏，圆桌照样说完；回来看得到全部", async () => {
    const stream = sseStream();
    const env = await open(journey(), { extra: { [DEBATE]: () => stream, "GET /api/journeys/u": () => ({ ...journey(), id: "u", title: "考研还是考公" }) } });
    await sit(env, "导师靠不靠得住？");
    stream.push(turn("a", "open", [{ text: "读博这边。", refs: ["a1"] }]));
    await env.settle();
    await env.goHash("#/u/walk");
    assert.equal(env.all("#debateThread .turn").length, 0, "别的路口上不出现这一场");
    stream.push(turn("b", "open", [{ text: "工作这边。", refs: ["b1"] }]));
    stream.push(verdict);
    stream.end();
    await env.settle();
    await env.goHash("#/t/walk");
    assert.equal(env.all("#debateThread .turn").length, 2);
    assert.ok(env.has(".verdict"));
    assert.match(textOf(env, "#debateThread"), /你卡在：导师靠不靠得住？/);
    assert.ok(!env.one("#doubtInput").disabled);
  });

  test("路上长出新人、路尽头的归纳重画：问看山和圆桌的对话不被抹掉", async () => {
    const env = await open(journey(), { extra: {
      [GUIDE]: () => sseStream([answer]), [DEBATE]: () => sseStream([turn("a", "open", [{ text: "读博这边。", refs: [] }])]),
      [EXPAND]: () => ({ status: "grown", addedCards: [withLater("a9", "a")], tree: { ...baseTree(), pins: [...baseTree().pins, pin("n", "a", ["a9"], under("a3"))] } })
    } });
    await ask(env, "导师怎么样？");
    await sit(env, "导师靠不靠得住？");
    env.one("#guideInput").value = "还没发的字";
    await env.type("#guideInput", "还没发的字");
    await env.click('[data-key="card:a3"] > .voice-next [data-later]');
    assert.ok(cardsOn(env).includes("a9"));
    assert.match(textOf(env, "#guideThread"), /先看导师带不带人/);
    assert.equal(env.all("#debateThread .turn").length, 1);
    assert.equal(env.one("#guideInput").value, "还没发的字");
  });
});

describe("圆桌：开不成", () => {
  const run = async (events, extra = {}) => {
    const env = await open(journey(), { extra: { [DEBATE]: () => sseStream(events), ...extra } });
    await sit(env, "导师靠不靠得住？");
    return env;
  };

  test("某一边没有经历：说明是哪条路、哪位参谋没话可说，不给重试", async () => {
    const env = await run([{ type: "unavailable", reason: "no-cards-a" }]);
    assert.match(textOf(env, "#debateThread"), /「读博」这条路上还没有可用的经历，阿岚没话可说/);
    assert.ok(!env.has("[data-talk-retry]"));
    assert.ok(!env.one("#doubtInput").disabled);
  });

  test("模型没接通或开场没过核对：照实说，能重开一场（还是那个问题）", async () => {
    const replies = [[{ type: "unavailable", reason: "check-failed" }], [turn("a", "open", [{ text: "读博这边。", refs: [] }]), verdict]];
    const env = await open(journey(), { extra: { [DEBATE]: () => sseStream(replies.shift()) } });
    await sit(env, "导师靠不靠得住？");
    assert.match(textOf(env, "#debateThread"), /没过核对/);
    await env.click("[data-talk-retry]");
    assert.deepEqual(sent(env, "/api/debate").map((body) => body.doubt), ["导师靠不靠得住？", "导师靠不靠得住？"]);
    assert.ok(env.has(".verdict"));
    assert.ok(!/没过核对/.test(textOf(env, "#debateThread")), "重开一场，上一场的残留清掉");
  });

  test("结论没过核对：不放结论，上面过了核对的发言还在", async () => {
    const env = await run([turn("a", "open", [{ text: "读博这边。", refs: [] }]), { type: "verdict", failed: true, aiLabeled: true }]);
    assert.match(textOf(env, "#debateThread"), /读博这边。/);
    assert.match(textOf(env, "#debateThread"), /没给出能过核对的结论，所以不放结论/);
    assert.ok(!env.has(".verdict"));
    assert.ok(env.has("[data-talk-retry]"));
  });

  test("高风险的疑惑：给边界卡", async () => {
    const env = await run([{ type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "crisis", message: "先联系 12356 心理援助热线。" } }]);
    assert.match(textOf(env, "#debateThread .boundary-card"), /先联系 12356/);
    await env.click("[data-talk-reset]");
    focusIs(env, "#doubtInput");
  });

  test("开流前就被挡（429）：说今天的次数用完了；说到一半断线：说没说完，能重开", async () => {
    const limited = await open(journey(), { extra: { [DEBATE]: () => ({ __status: 429, error: { code: "VISITOR_LIMIT", message: "今天圆桌的次数用完了。" } }) } });
    await sit(limited, "导师靠不靠得住？");
    assert.match(textOf(limited, "#debateThread"), /今天圆桌的次数用完了/);
    assert.ok(!limited.has("[data-talk-retry]"));

    const stream = sseStream();
    const env = await open(journey(), { extra: { [DEBATE]: () => stream } });
    await sit(env, "导师靠不靠得住？");
    stream.push(turn("a", "open", [{ text: "读博这边。", refs: [] }]));
    stream.fail();
    await env.settle();
    assert.equal(env.all("#debateThread .turn").length, 1, "断线前已经到的发言留着");
    assert.match(textOf(env, "#debateThread"), /连接中断了/);
    assert.ok(env.has("[data-talk-retry]"));
  });
});

/* ---------------- 读 SSE 和几个小函数 ---------------- */

describe("读 SSE", () => {
  const withFetch = async (reply, run) => {
    const before = globalThis.fetch;
    globalThis.fetch = async () => reply;
    try {
      return await run();
    } finally {
      globalThis.fetch = before;
    }
  };
  // 把一串文字按指定的断法一块块交出去
  const chunks = (...parts) => {
    const queue = parts.map((part) => new TextEncoder().encode(part));
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (queue.length ? { done: false, value: queue.shift() } : { done: true }), cancel: async () => {} }) } };
  };

  test("一个事件被断在两块里、心跳、坏行：照样一条条交出来，到 done 为止", async () => {
    const got = [];
    const frame = JSON.stringify({ type: "turn", speaker: "a" });
    await withFetch(chunks(`: 心跳\n\ndata: ${frame.slice(0, 9)}`, `${frame.slice(9)}\n\ndata: 坏的\n\ndata: {"type":"done"}\n\n`),
      () => postEvents("/x", {}, (event) => got.push(event)));
    assert.deepEqual(got, [{ type: "turn", speaker: "a" }]);
  });

  test("没见到 done 就结束：当成中断", async () => {
    await withFetch(chunks('data: {"type":"turn"}\n\n'), () => assert.rejects(
      postEvents("/x", {}, () => {}), (error) => error.code === "NETWORK_ERROR"));
  });

  test("开流前的错误：带上状态、错误码、话", async () => {
    const reply = { ok: false, status: 429, text: async () => JSON.stringify({ error: { code: "VISITOR_LIMIT", message: "用完了。" } }) };
    await withFetch(reply, () => assert.rejects(postEvents("/x", {}, () => {}), (error) => error.status === 429 && error.code === "VISITOR_LIMIT" && error.message === "用完了。"));
  });
});

describe("问看山和圆桌的小函数", () => {
  test("追问带前面的问答，最多 4 条；问过没答上的也带上问题，让看山读懂“那另一条呢”", () => {
    const answered = (text) => ({ type: "answer", points: [{ text }] });
    const history = guideHistory([
      { question: "二？", result: { type: "unavailable", reason: "check-failed" } },
      { question: "", result: { type: "tour" } },
      { question: "三？", result: answered("丙") },
      { question: "四？", result: null }
    ]);
    assert.deepEqual(history, [
      { role: "user", text: "二？" }, { role: "user", text: "三？" }, { role: "assistant", text: "丙" }
    ]);
    const long = Array.from({ length: 4 }, (_, i) => ({ question: `${i}？`, result: answered(`答${i}`) }));
    assert.deepEqual(guideHistory(long).map((entry) => entry.text), ["2？", "答2", "3？", "答3"]);
  });

  test("次数用完和请求不合格不给重试；断线和服务出错给重试", () => {
    assert.equal(talkError({ status: 429, message: "用完了" }).retry, false);
    assert.equal(talkError({ status: 400, message: "太短" }).retry, false);
    assert.equal(talkError({ status: 404 }).retry, false);
    assert.equal(talkError({ status: 0, code: "NETWORK_ERROR", message: "断了" }).retry, true);
    assert.equal(talkError({ status: 502, message: "" }).retry, true);
  });

  test("开场选项只拿在意事项和看山归纳的路牌名；阶段名兜底的路牌不拿", () => {
    const data = journey();
    data.tree.pins[0].labelByAI = false;
    assert.deepEqual(doubtOptions(buildModel(data)), ["最放不下的是「导师」", "想弄清走到「岔口q1」之后会怎样", "想弄清走到「岔口p2」之后会怎样"]);
  });
});
