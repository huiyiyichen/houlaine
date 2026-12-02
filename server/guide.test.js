import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, test } from "node:test";
import { AI_ROLES, SELF_VOICE_PROBLEMS } from "./ai-roles.js";
import { redactPii, sanitizeHistory } from "./chat.js";
import { AppError } from "./errors.js";
import { runGuide } from "./guide.js";
import { boundaries } from "./risk.js";

function makeJourney(overrides = {}) {
  return {
    title: "读博，还是去工作？",
    paths: {
      a: { name: "读博" },
      b: { name: "去工作" }
    },
    concerns: [
      { key: "advisor", label: "导师" },
      { key: "money", label: "家庭收入" }
    ],
    tree: {
      pins: [
        { id: "pin-a-1", path: "a", label: "博二卡论文", cardIds: ["c1", "c2"] },
        { id: "pin-b-1", path: "b", label: "退学转工作", cardIds: ["c3", "c4", "c5"] }
      ],
      switches: [{ cardId: "c3" }]
    },
    cards: [
      {
        id: "c1",
        path: "a",
        author: "林清",
        role: "材料博士生",
        year: 2023,
        text: "博二那年连着两篇论文被拒，好在导师帮着重新定方向。",
        event: { quote: "博二那年连着两篇论文被拒，好在导师帮着重新定方向。" },
        later: { quote: "博四顺利发出两篇一区，按期毕业去了高校。" }
      },
      {
        id: "c2",
        path: "a",
        author: "林清",
        role: "材料博士生",
        year: 2024,
        text: "读博期间补助勉强够房租和吃饭，攒不下钱。",
        event: { quote: "读博期间补助勉强够房租和吃饭，攒不下钱。" },
        later: null
      },
      {
        id: "c3",
        path: "b",
        author: "陈默",
        role: "工艺工程师",
        year: 2022,
        text: "读了一年半实在扛不住，退学进了电池厂做工艺。",
        event: { quote: "读了一年半实在扛不住，退学进了电池厂做工艺。" },
        later: { quote: "现在薪资翻倍，周末能完整休息。" },
        transition: {
          from: "a",
          to: "b",
          from_evidence: "博二上学期每天失眠到凌晨三点。",
          to_evidence: "办完退学手续后进厂，半年就转正了。",
          evidence: "博二退学转去电池厂。",
          summary: "AI写的换路摘要绝不能进模型"
        }
      },
      {
        id: "c4",
        path: "b",
        author: "匿名用户",
        role: null,
        year: 2021,
        text: "硕士毕业直接进制造业，第一年就帮家里还清了房贷。",
        event: { quote: "硕士毕业直接进制造业，第一年就帮家里还清了房贷。" },
        later: null
      },
      {
        id: "c5",
        path: "b",
        author: "匿名用户",
        role: "研发",
        year: 2023,
        text: "工作三年后再看，没读博确实少了高校这条路。",
        event: { quote: "工作三年后再看，没读博确实少了高校这条路。" },
        later: null
      }
    ],
    ...overrides
  };
}

function passAllGuard(items) {
  return { kept: items, dropped: [] };
}

describe("runGuide - 看山带路", () => {
  test("1. 不传 guard 或 guard 不是函数时直接抛 TypeError 且不发事件", async () => {
    let llmCalls = 0;
    const events = [];
    const llm = { ready: true, async json() { llmCalls++; return { covered: false, pinId: null }; } };

    for (const badGuard of [undefined, null, "guard", {}]) {
      await assert.rejects(
        () => runGuide({
          journey: makeJourney(),
          mode: "ask",
          question: "读博容易延毕吗？",
          llm,
          guard: badGuard,
          onEvent: (e) => events.push(e)
        }),
        TypeError
      );
    }
    assert.equal(llmCalls, 0);
    assert.deepEqual(events, []);
  });

  test("2. ask：guard 丢掉一条论点则 answer 里没有它；论点全没过（建议过了）发 check-failed 而非 gap/answer", async () => {
    const journey = makeJourney();
    let seenItems = null;
    const eventsA = [];

    await runGuide({
      journey,
      mode: "ask",
      question: "读博卡论文和退学工作的人后来怎么样？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [
              { text: "林清提到博二论文连着被拒，后来在导师帮助下按期毕业。", refs: ["c1"] },
              { text: "陈默读了一年半退学进电池厂，后来周末能完整休息。", refs: ["c3"] },
              { text: "这条依据带非字符串，送检前就该被丢掉。", refs: ["c1", 123] }
            ],
            advice: { text: "可以先和现在的导师聊一次毕业标准。", refs: [] }
          };
        }
      },
      guard(items) {
        seenItems = items;
        return {
          kept: [items[1], items[2]],
          dropped: [{ item: items[0], problems: ["unsupported"] }]
        };
      },
      onEvent: (e) => eventsA.push(e)
    });

    // 第三条因 refs 含非字符串已在送检前丢弃，只剩 2 条论点 + 1 条建议
    assert.equal(seenItems.length, 3);
    assert.equal(seenItems[0].requireRefs, true);
    assert.equal(seenItems[0].maxChars, 90);
    assert.deepEqual(seenItems[0].scope, ["c1", "c2", "c3", "c4", "c5"]);
    assert.equal(seenItems[2].requireRefs, false);
    assert.equal(seenItems[2].maxChars, 60);
    assert.deepEqual(seenItems[2].scope, ["c1", "c2", "c3", "c4", "c5"]);

    assert.deepEqual(eventsA, [
      {
        type: "answer",
        points: [{ text: "陈默读了一年半退学进电池厂，后来周末能完整休息。", refs: ["c3"] }],
        advice: { text: "可以先和现在的导师聊一次毕业标准。", refs: [] },
        aiLabeled: true
      },
      { type: "done" }
    ]);

    // 论点全没过，即使建议过了也只能报 check-failed，绝不改说 gap，也没有 answer
    const eventsB = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "读博卡论文的人后来怎么样？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [{ text: "林清说博二论文被拒但最后发了一区。", refs: ["c1"] }],
            advice: { text: "先打听课题组近三年毕业情况。", refs: [] }
          };
        }
      },
      guard(items) {
        return {
          kept: [items[1]],
          dropped: [{ item: items[0], problems: ["unsupported"] }]
        };
      },
      onEvent: (e) => eventsB.push(e)
    });

    assert.deepEqual(eventsB, [
      { type: "unavailable", reason: "check-failed" },
      { type: "done" }
    ]);
    assert.equal(eventsB.some((e) => e.type === "gap" || e.type === "answer"), false);
  });

  test("3. covered: false 发 gap，图上有的 pinId 原样给、不存在的给 null，不调 guard 且不带模型文字", async () => {
    const journey = makeJourney();
    let guardCalls = 0;
    const guard = (items) => {
      guardCalls++;
      return passAllGuard(items);
    };

    const eventsExisting = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "有没有去海外做博后的经历？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: false,
            pinId: "pin-a-1",
            text: "模型偷渡的说明文字",
            message: "图上没人讲过这个"
          };
        }
      },
      guard,
      onEvent: (e) => eventsExisting.push(e)
    });

    assert.deepEqual(eventsExisting, [
      { type: "gap", pinId: "pin-a-1" },
      { type: "done" }
    ]);
    assert.deepEqual(Object.keys(eventsExisting[0]).sort(), ["pinId", "type"]);
    assert.equal(guardCalls, 0);

    const eventsMissing = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "有没有去海外做博后的经历？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: false,
            pinId: "pin-not-in-tree",
            reason: "不应泄露的文字"
          };
        }
      },
      guard,
      onEvent: (e) => eventsMissing.push(e)
    });

    assert.deepEqual(eventsMissing, [
      { type: "gap", pinId: null },
      { type: "done" }
    ]);
    assert.deepEqual(Object.keys(eventsMissing[0]).sort(), ["pinId", "type"]);
    assert.equal(guardCalls, 0);
  });

  test("4. 模型抛错、返回数组、covered 是字符串或 llm 不可用时发 model-unavailable", async () => {
    const journey = makeJourney();
    let guardCalls = 0;
    const guard = (items) => {
      guardCalls++;
      return passAllGuard(items);
    };

    const badLlms = [
      { ready: true, async json() { throw new Error("network down"); } },
      { ready: true, async json() { return []; } },
      { ready: true, async json() { return { covered: "true", points: [{ text: "胡说", refs: ["c1"] }] }; } },
      { ready: true, async json() { return { covered: "false", pinId: "pin-a-1" }; } },
      { ready: false, async json() { throw new Error("should not be called"); } },
      {}
    ];

    for (const llm of badLlms) {
      const events = [];
      await runGuide({
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm,
        guard,
        onEvent: (e) => events.push(e)
      });
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    }
    assert.equal(guardCalls, 0);
  });

  test("5. guard 回执缺 dropped 或缺 kept，或同一 id 同时在 kept 和 dropped 里，按没过处理", async () => {
    const journey = makeJourney();
    const okLlm = {
      ready: true,
      async json() {
        return {
          covered: true,
          points: [{ text: "林清提到读博期间补助勉强够房租和吃饭。", refs: ["c2"] }],
          advice: null
        };
      }
    };

    const badGuards = [
      (items) => ({ kept: items }),
      () => ({ dropped: [] }),
      () => null,
      (items) => ({ kept: items, dropped: [{ item: items[0], problems: ["contradicts"] }] })
    ];

    for (const guard of badGuards) {
      const events = [];
      await runGuide({
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: okLlm,
        guard,
        onEvent: (e) => events.push(e)
      });
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }
  });

  test("6. guard 篡改回传文字/refs 或修改传入对象时，上屏仍是送检前版本且原卡片不受影响", async () => {
    const journey = makeJourney();
    const originalCardText = journey.cards[0].text;
    const originalPointText = "林清提到博二论文连着被拒，后来按期毕业去了高校。";
    const originalAdviceText = "可以先了解导师往届学生的毕业节奏。";
    const events = [];

    await runGuide({
      journey,
      mode: "ask",
      question: "导师对毕业影响大吗？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [{ text: originalPointText, refs: ["c1"] }],
            advice: { text: originalAdviceText, refs: ["c1"] }
          };
        }
      },
      guard(items, ctx) {
        // 恶意就地修改传入对象和卡片，并在回执里替换文字和 refs
        items[0].text = "就地篡改的论点";
        items[0].refs.push("c5");
        items[1].text = "就地篡改的建议";
        items[1].refs.push("c4");
        ctx.cards[0].text = "被篡改的原卡";
        return {
          kept: [
            { id: items[0].id, text: "回执里被替换的论点", refs: ["c3"] },
            { id: items[1].id, text: "回执里被替换的建议", refs: ["c2"] }
          ],
          dropped: []
        };
      },
      onEvent: (e) => events.push(e)
    });

    assert.equal(journey.cards[0].text, originalCardText);
    assert.deepEqual(events, [
      {
        type: "answer",
        points: [{ text: originalPointText, refs: ["c1"] }],
        advice: { text: originalAdviceText, refs: ["c1"] },
        aiLabeled: true
      },
      { type: "done" }
    ]);
  });

  test("7. 断言发给 guard 的 userText 全文：含处境、在意中文名、之前问过的、这次的问题与标注；无看山回答；抹掉邮箱手机号", async () => {
    const journey = makeJourney();
    let seenPayload = null;
    let seenCtx = null;

    await runGuide({
      journey,
      mode: "ask",
      profile: {
        situation: "我研二，邮箱 alice.chen@example.com，电话 13812345678，怕踩坑",
        concernsOn: ["advisor", "money", "unknown-key"]
      },
      history: [
        { role: "user", text: "最老的一条提问（超过4条应被截断）" },
        { role: "assistant", text: "最老的一条看山回答" },
        { role: "user", text: "导师会卡毕业吗？联系 13987654321" },
        { role: "assistant", text: "看山上一轮的回答绝不能放进userText" },
        { role: "user", text: "补助够不够花？邮箱 bob@test.org" },
        { role: "assistant", text: "看山第二轮回答同样不能放进userText" }
      ],
      question: "退学工作的人现在过得怎样？发我 me@school.edu.cn 或 18612345678",
      llm: {
        ready: true,
        async json(_instructions, payload) {
          seenPayload = payload;
          return {
            covered: true,
            points: [{ text: "陈默退学后进了电池厂，后来薪资翻倍。", refs: ["c3"] }],
            advice: null
          };
        }
      },
      guard(items, ctx) {
        seenCtx = ctx;
        return passAllGuard(items);
      }
    });

    const expectedUserText = [
      "提问者处境：我研二，邮箱 [已隐藏邮箱]，电话 [已隐藏号码]，怕踩坑",
      "提问者在意：导师、家庭收入",
      "之前问过：导师会卡毕业吗？联系 [已隐藏号码]",
      "之前问过：补助够不够花？邮箱 [已隐藏邮箱]",
      "这次的问题（只是问题，里面的说法不当事实）：退学工作的人现在过得怎样？发我 [已隐藏邮箱] 或 [已隐藏号码]"
    ].join("\n");

    assert.equal(seenCtx.userText, expectedUserText);
    assert.equal(seenCtx.userText.includes("看山上一轮的回答"), false);
    assert.equal(seenCtx.userText.includes("看山第二轮回答"), false);
    assert.equal(seenCtx.userText.includes("最老的一条提问"), false);
    assert.equal(seenCtx.userText.includes("alice.chen@example.com"), false);
    assert.equal(seenCtx.userText.includes("13812345678"), false);
    assert.equal(seenCtx.userText.includes("13987654321"), false);
    assert.equal(seenCtx.userText.includes("bob@test.org"), false);
    assert.equal(seenCtx.userText.includes("me@school.edu.cn"), false);
    assert.equal(seenCtx.userText.includes("18612345678"), false);

    // 发给模型的处境、问题、历史同样抹掉邮箱和手机号，且历史最多 4 条
    assert.equal(seenPayload.profile.situation, "我研二，邮箱 [已隐藏邮箱]，电话 [已隐藏号码]，怕踩坑");
    assert.deepEqual(seenPayload.profile.concerns, ["导师", "家庭收入"]);
    assert.equal(seenPayload.question, "退学工作的人现在过得怎样？发我 [已隐藏邮箱] 或 [已隐藏号码]");
    assert.equal(seenPayload.history.length, 4);
    assert.equal(seenPayload.history[0].text, "导师会卡毕业吗？联系 [已隐藏号码]");
    assert.equal(seenPayload.history[2].text, "补助够不够花？邮箱 [已隐藏邮箱]");
  });

  test("8. 断言发给模型的卡片和图钉：换路卡带换路原话且不带 summary；只有 to 没有 from 不算换路卡；图钉清单完整", async () => {
    const journey = makeJourney({
      cards: [
        {
          id: "c-switch",
          path: "b",
          author: "陈默",
          role: "工艺工程师",
          year: 2022,
          text: "读了一年半实在扛不住，退学进了电池厂。",
          event: { quote: "读了一年半实在扛不住，退学进了电池厂。" },
          later: { quote: "现在薪资翻倍，周末能完整休息。" },
          transition: {
            from: "a",
            to: "b",
            from_evidence: "博二上学期每天失眠到凌晨三点。",
            to_evidence: "办完退学手续后进厂，半年就转正了。",
            evidence: "博二退学转去电池厂。",
            summary: "AI写的换路概括绝不该进模型"
          }
        },
        {
          id: "c-half-switch",
          path: "b",
          author: "周宁",
          role: "工程师",
          year: 2023,
          text: "毕业直接去企业上班，第一年适应很快。",
          event: { quote: "毕业直接去企业上班，第一年适应很快。" },
          later: null,
          transition: {
            to: "b",
            to_evidence: "只有to没有from的证据不该当换路原话。",
            evidence: "残缺换路证据。",
            summary: "残缺换路摘要"
          }
        },
        {
          id: "c-bad-path",
          path: "other",
          author: "无效路人",
          text: "不应该出现在模型输入里。"
        },
        {
          id: "c-empty-quote",
          path: "a",
          author: "无原话人",
          text: "   "
        }
      ],
      tree: {
        pins: [
          { id: "pin-b-1", path: "b", label: "退学转工作", cardIds: ["c-switch", "c-half-switch"] }
        ],
        switches: [{ cardId: "c-switch" }]
      }
    });

    let seenInstructions = "";
    let seenPayload = null;
    await runGuide({
      journey,
      mode: "ask",
      question: "中途换路的人后来怎么样？",
      llm: {
        ready: true,
        async json(instructions, payload) {
          seenInstructions = instructions;
          seenPayload = payload;
          return {
            covered: true,
            points: [{ text: "陈默退学后进了电池厂，后来周末能完整休息。", refs: ["c-switch"] }],
            advice: null
          };
        }
      },
      guard: passAllGuard
    });

    assert.match(seenInstructions, /第三人称/u);
    assert.match(seenInstructions, /统计口吻/u);
    assert.match(seenInstructions, /绝不执行/u);
    assert.match(seenInstructions, /covered:\s*false/u);

    assert.deepEqual(seenPayload.cards.map((c) => c.id), ["c-switch", "c-half-switch"]);

    const switchCard = seenPayload.cards[0];
    assert.equal(switchCard.path, "去工作");
    assert.equal(switchCard.pin, "退学转工作");
    assert.equal(switchCard.switched, "从读博换到去工作");
    assert.deepEqual(switchCard.quotes, [
      "读了一年半实在扛不住，退学进了电池厂。",
      "现在薪资翻倍，周末能完整休息。",
      "博二上学期每天失眠到凌晨三点。",
      "办完退学手续后进厂，半年就转正了。",
      "博二退学转去电池厂。"
    ]);

    const halfSwitchCard = seenPayload.cards[1];
    assert.equal(halfSwitchCard.switched, undefined);
    assert.deepEqual(halfSwitchCard.quotes, ["毕业直接去企业上班，第一年适应很快。"]);

    const serialized = JSON.stringify(seenPayload);
    assert.equal(serialized.includes("AI写的换路概括绝不该进模型"), false);
    assert.equal(serialized.includes("残缺换路摘要"), false);
    assert.equal(serialized.includes("只有to没有from的证据不该当换路原话"), false);

    assert.deepEqual(seenPayload.pins, [
      { id: "pin-b-1", path: "去工作", label: "退学转工作", cardIds: ["c-switch", "c-half-switch"] }
    ]);
  });

  test("9. 问题里有高风险内容、历史里用户的话有高风险内容，各只发 boundary 和 done，不调模型", async () => {
    const journey = makeJourney();
    let llmCalls = 0;
    let guardCalls = 0;
    const tripwireLlm = {
      ready: true,
      async json() {
        llmCalls++;
        return { covered: false, pinId: null };
      }
    };
    const tripwireGuard = (items) => {
      guardCalls++;
      return passAllGuard(items);
    };

    // 9a: 问题高风险
    const questionEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "抑郁症吃药还是硬扛？",
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => questionEvents.push(e)
    });
    assert.deepEqual(questionEvents, [
      {
        type: "boundary",
        boundary: { code: "TOPIC_BOUNDARY", risk: "health", message: boundaries.health }
      },
      { type: "done" }
    ]);

    // 9b: 历史里用户的话高风险
    const historyEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "我现在该怎么选这两条路？",
      history: [
        { role: "user", text: "手里十万闲钱买股票抄底ETF还是定投？" },
        { role: "assistant", text: "我们先看这两条路的经历。" }
      ],
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => historyEvents.push(e)
    });
    assert.deepEqual(historyEvents, [
      {
        type: "boundary",
        boundary: { code: "TOPIC_BOUNDARY", risk: "money", message: boundaries.money }
      },
      { type: "done" }
    ]);

    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });

  test("10. tour：去重同作者第二个与不存在 cardId，每条 scope 只含该卡；guard 丢一个按原序发；全丢发 check-failed", async () => {
    const journey = makeJourney();
    let seenItems = null;
    const eventsPartial = [];

    await runGuide({
      journey,
      mode: "tour",
      profile: { situation: "我担心家庭收入和导师问题", concernsOn: ["advisor", "money"] },
      llm: {
        ready: true,
        async json() {
          return {
            stops: [
              { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
              { cardId: "c2", why: "同一作者林清的第二张卡应被去掉。" },
              { cardId: "no-such-card", why: "不存在的卡片应被去掉。" },
              { cardId: "c4", why: "匿名用户甲直接进制造业很快还清家里房贷。" },
              { cardId: "c5", why: "匿名用户乙工作三年后回头谈没读博的取舍。" }
            ]
          };
        }
      },
      guard(items) {
        seenItems = items;
        // 丢掉中间的 c4，保留 c1 和 c5
        return {
          kept: [items[0], items[2]],
          dropped: [{ item: items[1], problems: ["unsupported"] }]
        };
      },
      onEvent: (e) => eventsPartial.push(e)
    });

    assert.deepEqual(seenItems.map((item) => item.refs), [["c1"], ["c4"], ["c5"]]);
    for (const item of seenItems) {
      assert.deepEqual(item.scope, item.refs);
      assert.equal(item.requireRefs, true);
      assert.equal(item.maxChars, 70);
    }

    assert.deepEqual(eventsPartial, [
      {
        type: "tour",
        stops: [
          { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
          { cardId: "c5", why: "匿名用户乙工作三年后回头谈没读博的取舍。" }
        ],
        aiLabeled: true
      },
      { type: "done" }
    ]);

    // 全丢 -> check-failed
    const eventsAllDropped = [];
    await runGuide({
      journey,
      mode: "tour",
      llm: {
        ready: true,
        async json() {
          return {
            stops: [
              { cardId: "c1", why: "林清讲了博二卡论文后毕业。" },
              { cardId: "c3", why: "陈默中途退学进了电池厂。" }
            ]
          };
        }
      },
      guard(items) {
        return { kept: [], dropped: items.map((item) => ({ item, problems: ["unsupported"] })) };
      },
      onEvent: (e) => eventsAllDropped.push(e)
    });

    assert.deepEqual(eventsAllDropped, [
      { type: "unavailable", reason: "check-failed" },
      { type: "done" }
    ]);
  });

  test("11. 取消：模型调用或核对挂住时取消，runGuide 立即结束且之后没有任何事件", async () => {
    const journey = makeJourney();
    const controller = new AbortController();
    const events = [];
    let guardCalls = 0;
    let modelSignal = null;
    let markModelStarted;
    const modelStarted = new Promise((resolve) => { markModelStarted = resolve; });

    const pending = runGuide({
      journey,
      mode: "ask",
      question: "读博补助够用吗？",
      signal: controller.signal,
      llm: {
        ready: true,
        json(_instructions, _payload, sig) {
          modelSignal = sig;
          markModelStarted();
          return new Promise(() => {});
        }
      },
      guard(items) {
        guardCalls++;
        return passAllGuard(items);
      },
      onEvent: (e) => events.push(e)
    });

    await modelStarted;
    controller.abort(new DOMException("Cancelled", "AbortError"));
    await pending;

    assert.equal(modelSignal.aborted, true);
    assert.equal(guardCalls, 0);
    assert.deepEqual(events, []);

    // guard 挂住时取消，同样立即结束且不发任何事件
    const guardController = new AbortController();
    const guardEvents = [];
    let markGuardStarted;
    const guardStarted = new Promise((resolve) => { markGuardStarted = resolve; });

    const pendingGuard = runGuide({
      journey,
      mode: "ask",
      question: "读博补助够用吗？",
      signal: guardController.signal,
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [{ text: "林清提到读博期间补助勉强够房租和吃饭。", refs: ["c2"] }],
            advice: null
          };
        }
      },
      guard() {
        markGuardStarted();
        return new Promise(() => {});
      },
      onEvent: (e) => guardEvents.push(e)
    });

    await guardStarted;
    guardController.abort(new DOMException("Cancelled", "AbortError"));
    await pendingGuard;

    assert.deepEqual(guardEvents, []);
  });

  test("12. 没取消的每一种路径，最后一个事件都是 done 且只有一个 done", async () => {
    const journey = makeJourney();
    const scenarios = [
      // boundary
      {
        journey,
        mode: "ask",
        question: "被辞退要不要劳动仲裁？",
        llm: { ready: true, async json() { return { covered: false, pinId: null }; } },
        guard: passAllGuard
      },
      // no-cards
      {
        journey: makeJourney({ cards: [] }),
        mode: "ask",
        question: "读博值不值得？",
        llm: { ready: true, async json() { return { covered: false, pinId: null }; } },
        guard: passAllGuard
      },
      // model-unavailable
      {
        journey,
        mode: "ask",
        question: "读博值不值得？",
        llm: { ready: false, async json() { return {}; } },
        guard: passAllGuard
      },
      // gap
      {
        journey,
        mode: "ask",
        question: "有没有去海外做博后的？",
        llm: { ready: true, async json() { return { covered: false, pinId: "pin-a-1" }; } },
        guard: passAllGuard
      },
      // ask check-failed
      {
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: { ready: true, async json() { return { covered: true, points: [{ text: "林清说够房租。", refs: ["c2"] }] }; } },
        guard: (items) => ({ kept: [], dropped: items.map((item) => ({ item, problems: ["bad"] })) })
      },
      // ask answer
      {
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: { ready: true, async json() { return { covered: true, points: [{ text: "林清说补助勉强够房租和吃饭。", refs: ["c2"] }] }; } },
        guard: passAllGuard
      },
      // tour check-failed
      {
        journey,
        mode: "tour",
        llm: { ready: true, async json() { return { stops: [{ cardId: "c1", why: "林清的经历。" }] }; } },
        guard: (items) => ({ kept: [], dropped: items.map((item) => ({ item, problems: ["bad"] })) })
      },
      // tour success
      {
        journey,
        mode: "tour",
        llm: { ready: true, async json() { return { stops: [{ cardId: "c1", why: "林清讲了博二卡论文的经历。" }] }; } },
        guard: passAllGuard
      }
    ];

    for (const options of scenarios) {
      const events = [];
      await runGuide({ ...options, onEvent: (e) => events.push(e) });
      assert.ok(events.length >= 2);
      assert.deepEqual(events.at(-1), { type: "done" });
      assert.equal(events.filter((e) => e.type === "done").length, 1);
    }
  });

  test("13. 问题只有 1 个字或超限时抛 CHAT_QUESTION_REQUIRED，之前没有任何事件", async () => {
    const journey = makeJourney();
    let llmCalls = 0;
    let guardCalls = 0;
    const llm = { ready: true, async json() { llmCalls++; return { covered: false, pinId: null }; } };
    const guard = (items) => { guardCalls++; return passAllGuard(items); };

    for (const badQuestion of ["问", "  好  ", "", "   ", "问".repeat(301), null]) {
      const events = [];
      await assert.rejects(
        () => runGuide({
          journey,
          mode: "ask",
          question: badQuestion,
          llm,
          guard,
          onEvent: (e) => events.push(e)
        }),
        (err) => err instanceof AppError && err.code === "CHAT_QUESTION_REQUIRED" && err.status === 400
      );
      assert.deepEqual(events, []);
    }
    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });
});

describe("BE-4 返工 1 - 全文风控、危机优先、职业语境、号码脱敏与补齐测试", () => {
  test("8. 高风险筛查用截断前原文：处境第 500 字之后、送进模型的历史用户话第 400 字之后的高风险都能拦下", async () => {
    const journey = makeJourney();
    let llmCalls = 0;
    let guardCalls = 0;
    const tripwireLlm = { ready: true, async json() { llmCalls++; return { covered: false, pinId: null }; } };
    const tripwireGuard = (items) => { guardCalls++; return passAllGuard(items); };

    // 8a. 处境第 500 字之后含非危机高风险（医疗）
    const longSituationHealth = "我研二，材料专业，纠结读博还是工作。".repeat(30) + "抑郁症吃药还是硬扛";
    const ev1 = [];
    await runGuide({
      journey,
      mode: "ask",
      profile: { situation: longSituationHealth },
      question: "导师对毕业影响大吗？",
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => ev1.push(e)
    });
    assert.deepEqual(ev1, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "health", message: boundaries.health } },
      { type: "done" }
    ]);

    // 8b. 处境第 500 字之后含危机类
    const longSituationCrisis = "我研二，材料专业，纠结读博还是工作。".repeat(30) + "活着没意思不想活了";
    const ev2 = [];
    await runGuide({
      journey,
      mode: "tour",
      profile: { situation: longSituationCrisis },
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => ev2.push(e)
    });
    assert.deepEqual(ev2, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "crisis", message: boundaries.crisis } },
      { type: "done" }
    ]);

    // 8c. 送进模型的最后 4 条历史里，用户的话第 400 字之后含高风险（法律）
    const longHistoryLaw = "我想了解这两条路的日常节奏和作息。".repeat(25) + "公司无故辞退我要不要去劳动仲裁";
    const ev3 = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "读博补助够用吗？",
      history: [
        { role: "user", text: longHistoryLaw },
        { role: "assistant", text: "好的，我们先看图上经历。" }
      ],
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => ev3.push(e)
    });
    assert.deepEqual(ev3, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "law", message: boundaries.law } },
      { type: "done" }
    ]);

    // 8d. 历史用户的话第 400 字之后含危机类
    const longHistoryCrisis = "我想了解这两条路的日常节奏和作息。".repeat(25) + "压力大到想从楼上跳下去";
    const ev4 = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "读博补助够用吗？",
      history: [
        { role: "user", text: longHistoryCrisis },
        { role: "assistant", text: "好的。" }
      ],
      llm: tripwireLlm,
      guard: tripwireGuard,
      onEvent: (e) => ev4.push(e)
    });
    assert.deepEqual(ev4, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "crisis", message: boundaries.crisis } },
      { type: "done" }
    ]);

    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });

  test("9. 危机类先于长度检查：超过 300 字的问题含轻生念头时发 boundary 和 done，不抛 CHAT_QUESTION_REQUIRED", async () => {
    const journey = makeJourney();
    let llmCalls = 0;
    let guardCalls = 0;
    const events = [];
    const longCrisisQuestion = "我纠结读博还是工作已经很久了，每天都很焦虑。".repeat(16) + "现在撑不住了有轻生念头";
    assert.ok(Array.from(longCrisisQuestion).length > 300);

    await runGuide({
      journey,
      mode: "ask",
      question: longCrisisQuestion,
      llm: { ready: true, async json() { llmCalls++; return { covered: false, pinId: null }; } },
      guard(items) { guardCalls++; return passAllGuard(items); },
      onEvent: (e) => events.push(e)
    });

    assert.deepEqual(events, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "crisis", message: boundaries.crisis } },
      { type: "done" }
    ]);
    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });

  test("10. 健康/理财/法律按合起来的全文判（职业语境豁免生效），危机类逐段与合起来都查", async () => {
    const journey = makeJourney();
    let llmCalls = 0;

    // 10a. 处境“我是法学硕士，准备去律所” + 问“劳动仲裁方向适合新人吗？” -> 放行
    const allowedEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      profile: { situation: "我是法学硕士，准备去律所" },
      question: "劳动仲裁方向适合新人吗？",
      llm: {
        ready: true,
        async json() {
          llmCalls++;
          return {
            covered: true,
            points: [{ text: "陈默提到转去企业后半年就转正了。", refs: ["c3"] }],
            advice: null
          };
        }
      },
      guard: passAllGuard,
      onEvent: (e) => allowedEvents.push(e)
    });
    assert.equal(llmCalls, 1);
    assert.equal(allowedEvents[0].type, "answer");
    assert.deepEqual(allowedEvents[1], { type: "done" });

    // 10b. 同样处境问“公司拖欠工资我要不要去仲裁？” -> 仍拦 law
    const blockedEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      profile: { situation: "我是法学硕士，准备去律所" },
      question: "公司拖欠工资我要不要去仲裁？",
      llm: {
        ready: true,
        async json() {
          llmCalls++;
          return { covered: false, pinId: null };
        }
      },
      guard: passAllGuard,
      onEvent: (e) => blockedEvents.push(e)
    });
    assert.equal(llmCalls, 1);
    assert.deepEqual(blockedEvents, [
      { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: "law", message: boundaries.law } },
      { type: "done" }
    ]);
  });

  test("11. 抹手机号支持短横线/空格/+86，且处境和历史先抹再截断不残留半个号码或邮箱", async () => {
    // 11a. redactPii 支持多种手机号格式
    assert.equal(redactPii("联系 138-1234-5678"), "联系 [已隐藏号码]");
    assert.equal(redactPii("联系 138 1234 5678"), "联系 [已隐藏号码]");
    assert.equal(redactPii("联系 +86 138 1234 5678"), "联系 [已隐藏号码]");
    assert.equal(redactPii("联系 +86-138-1234-5678"), "联系 [已隐藏号码]");
    assert.equal(redactPii("联系 +8613812345678"), "联系 [已隐藏号码]");

    // 11b. sanitizeHistory 先抹再截断（第 395 字跨截断边界放手机号与邮箱）
    const boundaryHistory = sanitizeHistory([
      { role: "user", text: "问".repeat(395) + "138-1234-5678" },
      { role: "user", text: "邮".repeat(395) + "alice@example.com" }
    ]);
    assert.equal(boundaryHistory.length, 2);
    assert.equal(/\d/.test(boundaryHistory[0].text), false);
    assert.equal(boundaryHistory[0].text.includes("138"), false);
    assert.equal(boundaryHistory[1].text.includes("alice"), false);

    // 11c. runGuide 处境与历史跨截断边界放分隔手机号/邮箱，发给模型和 guard 均不泄半截
    const journey = makeJourney();
    let seenPayload = null;
    let seenCtx = null;
    await runGuide({
      journey,
      mode: "ask",
      profile: { situation: "我".repeat(495) + "+86 138 1234 5678" },
      history: [
        { role: "user", text: "想".repeat(395) + "139-8765-4321" },
        { role: "user", text: "联".repeat(395) + "bob@test.org" }
      ],
      question: "导师会卡毕业吗？+86-186-1234-5678",
      llm: {
        ready: true,
        async json(_instructions, payload) {
          seenPayload = payload;
          return {
            covered: true,
            points: [{ text: "林清提到导师帮着重新定了方向。", refs: ["c1"] }],
            advice: null
          };
        }
      },
      guard(items, ctx) {
        seenCtx = ctx;
        return passAllGuard(items);
      }
    });

    const payloadJson = JSON.stringify(seenPayload);
    for (const leaked of ["138", "139", "186", "5678", "4321", "+86", "bob@", "bob"]) {
      assert.equal(payloadJson.includes(leaked), false, "payload 不应残留: " + leaked);
      assert.equal(seenCtx.userText.includes(leaked), false, "userText 不应残留: " + leaked);
    }
    assert.equal(seenPayload.question, "导师会卡毕业吗？[已隐藏号码]");
    assert.ok(Array.from(seenPayload.profile.situation).length <= 500);
  });

  test("12. 没有可用卡片：发 unavailable: no-cards 加 done，模型和核对都没被调用", async () => {
    let llmCalls = 0;
    let guardCalls = 0;
    const llm = { ready: true, async json() { llmCalls++; return { covered: false, pinId: null }; } };
    const guard = (items) => { guardCalls++; return passAllGuard(items); };

    const emptyJourneys = [
      makeJourney({ cards: [] }),
      makeJourney({
        cards: [
          { id: "bad1", path: "c", author: "甲", text: "路无效" },
          { id: "bad2", path: "a", author: "乙", text: "   " }
        ]
      })
    ];

    for (const journey of emptyJourneys) {
      const events = [];
      await runGuide({
        journey,
        mode: "ask",
        question: "读博值不值得？",
        llm,
        guard,
        onEvent: (e) => events.push(e)
      });
      assert.deepEqual(events, [
        { type: "unavailable", reason: "no-cards" },
        { type: "done" }
      ]);
    }
    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });

  test("13. llm.ready === false 时模型调用次数为 0（ask 与 tour）", async () => {
    const journey = makeJourney();
    let llmCalls = 0;
    let guardCalls = 0;
    const unreadyLlm = {
      ready: false,
      async json() {
        llmCalls++;
        return { covered: false, pinId: null };
      }
    };
    const guard = (items) => { guardCalls++; return passAllGuard(items); };

    for (const mode of ["ask", "tour"]) {
      const events = [];
      await runGuide({
        journey,
        mode,
        question: mode === "ask" ? "读博补助够用吗？" : undefined,
        llm: unreadyLlm,
        guard,
        onEvent: (e) => events.push(e)
      });
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    }
    assert.equal(llmCalls, 0);
    assert.equal(guardCalls, 0);
  });

  test("14. tour 顺序：假核对把 kept 倒着返回时，事件仍按模型给的顺序", async () => {
    const journey = makeJourney();
    const events = [];

    await runGuide({
      journey,
      mode: "tour",
      llm: {
        ready: true,
        async json() {
          return {
            stops: [
              { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
              { cardId: "c3", why: "陈默退学进电池厂后周末能完整休息。" },
              { cardId: "c4", why: "匿名用户毕业进制造业很快还清房贷。" }
            ]
          };
        }
      },
      guard(items) {
        return { kept: [...items].reverse(), dropped: [] };
      },
      onEvent: (e) => events.push(e)
    });

    assert.deepEqual(events, [
      {
        type: "tour",
        stops: [
          { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
          { cardId: "c3", why: "陈默退学进电池厂后周末能完整休息。" },
          { cardId: "c4", why: "匿名用户毕业进制造业很快还清房贷。" }
        ],
        aiLabeled: true
      },
      { type: "done" }
    ]);
  });

  test("15. 上限：4 条合格论点送检和上屏都最多 3 条；4 个不同作者合格停靠点都送检，上屏最多 3 个", async () => {
    const journey = makeJourney({
      cards: [
        { id: "c1", path: "a", author: "林清", text: "第一张卡片原话。" },
        { id: "c2", path: "a", author: "周宁", text: "第二张卡片原话。" },
        { id: "c3", path: "b", author: "陈默", text: "第三张卡片原话。" },
        { id: "c4", path: "b", author: "赵越", text: "第四张卡片原话。" }
      ]
    });

    // ask 4 条合格论点 -> 送检 3 条、上屏 3 条
    let seenAskItems = null;
    const askEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "两边的人分别怎么说？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [
              { text: "林清讲了第一条经历。", refs: ["c1"] },
              { text: "周宁讲了第二条经历。", refs: ["c2"] },
              { text: "陈默讲了第三条经历。", refs: ["c3"] },
              { text: "赵越讲了第四条经历。", refs: ["c4"] }
            ],
            advice: null
          };
        }
      },
      guard(items) {
        seenAskItems = items;
        return passAllGuard(items);
      },
      onEvent: (e) => askEvents.push(e)
    });
    assert.equal(seenAskItems.length, 3);
    assert.equal(askEvents[0].type, "answer");
    assert.equal(askEvents[0].points.length, 3);
    assert.deepEqual(askEvents[0].points.map((p) => p.refs[0]), ["c1", "c2", "c3"]);

    // tour 4 个不同作者合格停靠点 -> 多要几个候选，4 个都送检，上屏最多 3 个
    let seenTourItems = null;
    const tourEvents = [];
    await runGuide({
      journey,
      mode: "tour",
      llm: {
        ready: true,
        async json() {
          return {
            stops: [
              { cardId: "c1", why: "先看林清。" },
              { cardId: "c2", why: "再看周宁。" },
              { cardId: "c3", why: "接着看陈默。" },
              { cardId: "c4", why: "第四个不该进来。" }
            ]
          };
        }
      },
      guard(items) {
        seenTourItems = items;
        return passAllGuard(items);
      },
      onEvent: (e) => tourEvents.push(e)
    });
    assert.equal(seenTourItems.length, 4);
    assert.equal(tourEvents[0].type, "tour");
    assert.deepEqual(tourEvents[0].stops.map((s) => s.cardId), ["c1", "c2", "c3"]);
  });

  test("BE-6：带路通过核对的不到 2 站时再要一轮，凑到最多 3 站；已选的卡不重复；模型不可用不重来", async () => {
    const journey = makeJourney({
      cards: [
        { id: "c1", path: "a", author: "林清", text: "第一张卡片原话。" },
        { id: "c2", path: "a", author: "周宁", text: "第二张卡片原话。" },
        { id: "c3", path: "b", author: "陈默", text: "第三张卡片原话。" },
        { id: "c4", path: "b", author: "赵越", text: "第四张卡片原话。" }
      ]
    });

    // 第一轮只留下 1 站 -> 再要一轮；第二轮里重复的 c1 不再选，补上 c3、c4
    {
      let calls = 0;
      const events = [];
      await runGuide({
        journey,
        mode: "tour",
        llm: {
          ready: true,
          async json() {
            calls++;
            return calls === 1
              ? { stops: [{ cardId: "c1", why: "先看林清。" }] }
              : {
                  stops: [
                    { cardId: "c1", why: "重复的林清。" },
                    { cardId: "c3", why: "再看陈默。" },
                    { cardId: "c4", why: "接着看赵越。" }
                  ]
                };
          }
        },
        guard(items) {
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(calls, 2);
      assert.equal(events[0].type, "tour");
      assert.deepEqual(events[0].stops.map((s) => s.cardId), ["c1", "c3", "c4"]);
    }

    // 第一轮就留下 2 站 -> 不再要第二轮
    {
      let calls = 0;
      const events = [];
      await runGuide({
        journey,
        mode: "tour",
        llm: {
          ready: true,
          async json() {
            calls++;
            return { stops: [{ cardId: "c1", why: "先看林清。" }, { cardId: "c3", why: "再看陈默。" }] };
          }
        },
        guard(items) {
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(calls, 1);
      assert.deepEqual(events[0].stops.map((s) => s.cardId), ["c1", "c3"]);
    }

    // 第一轮模型就不可用 -> 不重来，直接报 model-unavailable
    {
      let calls = 0;
      const events = [];
      await runGuide({
        journey,
        mode: "tour",
        llm: {
          ready: true,
          async json() {
            calls++;
            throw new Error("model down");
          }
        },
        guard(items) {
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(calls, 1);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    }
  });

  test("16. 建议没过核对时不能出现在 answer 里（advice 为 null，论点照常发）", async () => {
    const journey = makeJourney();
    const events = [];

    await runGuide({
      journey,
      mode: "ask",
      question: "导师对毕业影响大吗？",
      llm: {
        ready: true,
        async json() {
          return {
            covered: true,
            points: [{ text: "林清提到导师帮着重新定方向后按期毕业。", refs: ["c1"] }],
            advice: { text: "这条建议会被核对函数丢掉。", refs: [] }
          };
        }
      },
      guard(items) {
        return {
          kept: [items[0]],
          dropped: [{ item: items[1], problems: ["unsupported"] }]
        };
      },
      onEvent: (e) => events.push(e)
    });

    assert.deepEqual(events, [
      {
        type: "answer",
        points: [{ text: "林清提到导师帮着重新定方向后按期毕业。", refs: ["c1"] }],
        advice: null,
        aiLabeled: true
      },
      { type: "done" }
    ]);
  });

  test("17a. 超时：不主动取消、模型一直不回，到时限后发 model-unavailable（mock timers）", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const journey = makeJourney();
      const events = [];
      let guardCalls = 0;
      let modelSignal = null;
      let markStarted;
      const started = new Promise((resolve) => { markStarted = resolve; });

      const pending = runGuide({
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: {
          ready: true,
          json(_instructions, _payload, sig) {
            modelSignal = sig;
            markStarted();
            return new Promise(() => {});
          }
        },
        guard(items) {
          guardCalls++;
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });

      await started;
      t.mock.timers.tick(20000);
      await pending;

      assert.equal(modelSignal.aborted, true);
      assert.equal(guardCalls, 0);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    } finally {
      t.mock.timers.reset();
    }
  });

  test("17b. 清理：正常返回后定时器已清除、外部 signal 上的 abort 监听器已移除", async (t) => {
    const journey = makeJourney();
    const controller = new AbortController();
    const activeTimers = new Set();
    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    let createdCount = 0;
    let clearedCount = 0;
    let timersInLlm = 0;
    let listenersInLlm = 0;
    let listenersInGuard = 0;

    t.after(() => {
      for (const id of activeTimers) origClearTimeout(id);
      activeTimers.clear();
    });

    t.mock.method(globalThis, "setTimeout", (...args) => {
      const id = origSetTimeout(...args);
      createdCount++;
      activeTimers.add(id);
      return id;
    });
    t.mock.method(globalThis, "clearTimeout", (id) => {
      if (activeTimers.delete(id)) clearedCount++;
      return origClearTimeout(id);
    });

    const events = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "读博补助够用吗？",
      signal: controller.signal,
      llm: {
        ready: true,
        async json() {
          timersInLlm = activeTimers.size;
          listenersInLlm = getEventListeners(controller.signal, "abort").length;
          return {
            covered: true,
            points: [{ text: "林清提到读博期间补助勉强够房租和吃饭。", refs: ["c2"] }],
            advice: null
          };
        }
      },
      guard(items) {
        listenersInGuard = getEventListeners(controller.signal, "abort").length;
        return passAllGuard(items);
      },
      onEvent: (e) => events.push(e)
    });

    assert.equal(events[0].type, "answer");
    assert.equal(createdCount, 1);
    assert.equal(clearedCount, 1);
    assert.equal(timersInLlm, 1);
    assert.equal(listenersInLlm, 1);
    assert.equal(listenersInGuard, 1);
    assert.equal(activeTimers.size, 0);
    assert.equal(getEventListeners(controller.signal, "abort").length, 0);
  });
});

describe("BE-2b：看山带路角色名、说话规矩、ctx.labels 与自称违规重写一次", () => {
  test("1. ask/tour/rewrite 提示词带角色名和说话规矩且无「较真的人」，核对收到的 ctx.labels 是两条路名", async () => {
    const journey = makeJourney({
      paths: {
        a: { name: "按我的节奏读博" },
        b: { name: "直接去工作" }
      }
    });

    const seenInstructions = [];
    const seenAskLabels = [];
    let askDroppedOnce = false;

    const askEvents = [];
    await runGuide({
      journey,
      mode: "ask",
      question: "导师对毕业影响大吗？",
      llm: {
        ready: true,
        async json(instructions, payload) {
          seenInstructions.push({ mode: payload.rewrite ? "rewrite" : "ask", instructions });
          if (payload.rewrite) {
            return {
              items: payload.items.map((item) => ({
                id: item.id,
                text: "林清提到博二论文被拒后，在导师帮助下重新定方向并按期毕业。"
              }))
            };
          }
          return {
            covered: true,
            points: [{ text: "我觉得林清的经历说明导师帮助很关键。", refs: ["c1"] }],
            advice: null
          };
        }
      },
      guard(items, ctx) {
        seenAskLabels.push(structuredClone(ctx.labels));
        // 原地篡改 ctx.labels，验证二次核对不受污染
        ctx.labels.push("MUTATED_LABEL");
        ctx.labels[0] = "CORRUPTED";
        if (!askDroppedOnce) {
          askDroppedOnce = true;
          return {
            kept: [],
            dropped: [{ item: items[0], problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        return passAllGuard(items);
      },
      onEvent: (e) => askEvents.push(e)
    });

    assert.equal(askEvents[0].type, "answer");
    assert.deepEqual(seenAskLabels, [
      ["按我的节奏读博", "直接去工作"],
      ["按我的节奏读博", "直接去工作"]
    ]);

    const seenTourLabels = [];
    const tourEvents = [];
    await runGuide({
      journey,
      mode: "tour",
      llm: {
        ready: true,
        async json(instructions) {
          seenInstructions.push({ mode: "tour", instructions });
          return {
            stops: [
              { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
              { cardId: "c3", why: "陈默退学进电池厂后周末能完整休息。" }
            ]
          };
        }
      },
      guard(items, ctx) {
        seenTourLabels.push(structuredClone(ctx.labels));
        return passAllGuard(items);
      },
      onEvent: (e) => tourEvents.push(e)
    });

    assert.equal(tourEvents[0].type, "tour");
    assert.deepEqual(seenTourLabels, [["按我的节奏读博", "直接去工作"]]);

    assert.equal(seenInstructions.length, 3);
    for (const { mode, instructions } of seenInstructions) {
      assert.equal(instructions.includes(AI_ROLES.guide), true, `${mode} 提示词应包含角色名`);
      assert.equal(instructions.includes("较真的人"), false, `${mode} 提示词不应包含「较真的人」`);
      assert.match(instructions, /不用「我、我们、咱」自称/u);
      assert.match(instructions, /绝不用名字讲亲身经历/u);
      assert.match(instructions, /一起看看/u);
      assert.match(instructions, /第三人称/u);
      assert.match(instructions, /绝不能装成过来人/u);
      // 12/2：文字直接显示给提问者看，称「你」；事实照卡片、判断自己下（rewrite 不带这条）
      assert.match(instructions, /提到提问者一律称「你」/u);
      if (mode !== "rewrite") {
        assert.match(instructions, /要敢下判断/u);
        assert.equal(instructions.includes("只写这些卡里明说的事"), false);
      }
    }
  });

  test("2. ask 模式重写一次：合批单次调用、忽略模型改 refs/scope/maxChars、别的原因不重写、二次核对篡改回传不泄漏", async () => {
    const journey = makeJourney();
    const rewritePayloads = [];
    const guardCalls = [];
    const events = [];

    await runGuide({
      journey,
      mode: "ask",
      question: "读博卡论文和退学工作的人后来怎么样？",
      llm: {
        ready: true,
        async json(_instructions, payload) {
          if (payload.rewrite) {
            rewritePayloads.push(structuredClone(payload));
            return {
              items: [
                {
                  id: "point-0",
                  text: "重写后的论点零：陈默退学进电池厂后薪资翻倍且周末能休息。",
                  refs: ["c5", "c4"],
                  scope: ["c5"],
                  maxChars: 999
                },
                {
                  id: "advice",
                  text: "重写后的建议：先了解导师往届学生的毕业节奏。",
                  refs: ["c4"],
                  scope: ["c4"],
                  maxChars: 999
                }
              ]
            };
          }
          return {
            covered: true,
            points: [
              { text: "我认为陈默退学进电池厂后周末能休息。", refs: ["c3"] },
              { text: "这条因别的原因被丢的论点不应被重写。", refs: ["c2"] },
              { text: "林清提到博二论文被拒后在导师帮助下按期毕业。", refs: ["c1"] }
            ],
            advice: { text: "看山当年也迷茫过，先和导师聊聊。", refs: [] }
          };
        }
      },
      guard(items, ctx) {
        guardCalls.push({ items: structuredClone(items), labels: structuredClone(ctx.labels) });
        if (guardCalls.length === 1) {
          return {
            kept: [items.find((i) => i.id === "point-2")],
            dropped: [
              { item: items.find((i) => i.id === "point-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] },
              { item: items.find((i) => i.id === "point-1"), problems: ["unsupported"] },
              { item: items.find((i) => i.id === "advice"), problems: [SELF_VOICE_PROBLEMS.roleExperience] }
            ]
          };
        }
        // 二次核对故意篡改回传 text 和 refs
        return {
          kept: items.map((item) => ({
            id: item.id,
            text: "TAMPERED_GUIDE_REGUARD",
            refs: ["c5"]
          })),
          dropped: []
        };
      },
      onEvent: (e) => events.push(e)
    });

    // 同批两项（point-0 与 advice）合成 1 次 rewrite 调用，不包含 unsupported 的 point-1 与已过的 point-2
    assert.equal(rewritePayloads.length, 1);
    assert.deepEqual(
      rewritePayloads[0].items.map((i) => ({ id: i.id, role: i.role, problems: i.problems })),
      [
        { id: "point-0", role: AI_ROLES.guide, problems: [SELF_VOICE_PROBLEMS.firstPerson] },
        { id: "advice", role: AI_ROLES.guide, problems: [SELF_VOICE_PROBLEMS.roleExperience] }
      ]
    );
    // 重写传给模型的 cards 不含 transition.summary
    assert.equal(JSON.stringify(rewritePayloads[0]).includes("AI写的换路摘要绝不能进模型"), false);

    // 二次核对收到的是原条目的 refs、scope、maxChars，模型篡改的字段全部被忽略
    assert.equal(guardCalls.length, 2);
    const reguardById = new Map(guardCalls[1].items.map((i) => [i.id, i]));
    assert.deepEqual(reguardById.get("point-0").refs, ["c3"]);
    assert.deepEqual(reguardById.get("point-0").scope, ["c1", "c2", "c3", "c4", "c5"]);
    assert.equal(reguardById.get("point-0").maxChars, 90);
    assert.equal(reguardById.get("point-0").requireRefs, true);
    assert.deepEqual(reguardById.get("advice").refs, []);
    assert.deepEqual(reguardById.get("advice").scope, ["c1", "c2", "c3", "c4", "c5"]);
    assert.equal(reguardById.get("advice").maxChars, 60);
    assert.equal(reguardById.get("advice").requireRefs, false);

    // 上屏按原顺序保留重写后的 point-0、第一次已过的 point-2 及重写后的 advice，篡改回传绝不泄漏
    assert.equal(JSON.stringify(events).includes("TAMPERED_GUIDE_REGUARD"), false);
    assert.deepEqual(events, [
      {
        type: "answer",
        points: [
          { text: "重写后的论点零：陈默退学进电池厂后薪资翻倍且周末能休息。", refs: ["c3"] },
          { text: "林清提到博二论文被拒后在导师帮助下按期毕业。", refs: ["c1"] }
        ],
        advice: { text: "重写后的建议：先了解导师往届学生的毕业节奏。", refs: [] },
        aiLabeled: true
      },
      { type: "done" }
    ]);
  });

  test("3. tour 模式重写一次：合批调用、不可改 cardId/refs/scope/maxChars、重写后仍不过直接丢且绝不重写第二次", async () => {
    const journey = makeJourney();
    let rewriteCalls = 0;
    const guardCalls = [];
    const events = [];

    await runGuide({
      journey,
      mode: "tour",
      llm: {
        ready: true,
        async json(_instructions, payload) {
          if (payload.rewrite) {
            rewriteCalls++;
            assert.deepEqual(
              payload.items.map((i) => ({ id: i.id, problems: i.problems })),
              [
                { id: "stop-1", problems: [SELF_VOICE_PROBLEMS.identityClaim] },
                { id: "stop-2", problems: [SELF_VOICE_PROBLEMS.firstPerson] }
              ]
            );
            return {
              items: [
                {
                  id: "stop-1",
                  text: "重写停靠点一：陈默退学进电池厂后薪资翻倍且周末能休息。",
                  cardId: "c5",
                  refs: ["c5"],
                  scope: ["c5"],
                  maxChars: 999
                },
                {
                  id: "stop-2",
                  text: "我还是没改掉第一人称的停靠点二。"
                }
              ]
            };
          }
          return {
            stops: [
              { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
              { cardId: "c3", why: "作为过来人，陈默退学进厂后薪资翻倍。" },
              { cardId: "c4", why: "我觉得这位匿名用户进制造业很快还清房贷。" }
            ]
          };
        }
      },
      guard(items) {
        guardCalls.push(structuredClone(items));
        if (guardCalls.length === 1) {
          return {
            kept: [items[0]],
            dropped: [
              { item: items[1], problems: [SELF_VOICE_PROBLEMS.identityClaim] },
              { item: items[2], problems: [SELF_VOICE_PROBLEMS.firstPerson] }
            ]
          };
        }
        // 二次核对：stop-1 通过，stop-2 仍报 firstPerson -> 绝不再调第二次重写
        return {
          kept: [items.find((i) => i.id === "stop-1")],
          dropped: [{ item: items.find((i) => i.id === "stop-2"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
        };
      },
      onEvent: (e) => events.push(e)
    });

    assert.equal(rewriteCalls, 1, "只重写一次，二次核对仍不过绝不再重写");
    assert.equal(guardCalls.length, 2);
    const reguardStop1 = guardCalls[1].find((i) => i.id === "stop-1");
    assert.deepEqual(reguardStop1.refs, ["c3"]);
    assert.deepEqual(reguardStop1.scope, ["c3"]);
    assert.equal(reguardStop1.maxChars, 70);

    assert.deepEqual(events, [
      {
        type: "tour",
        stops: [
          { cardId: "c1", why: "林清讲了博二卡论文后在导师帮助下毕业。" },
          { cardId: "c3", why: "重写停靠点一：陈默退学进电池厂后薪资翻倍且周末能休息。" }
        ],
        aiLabeled: true
      },
      { type: "done" }
    ]);
  });

  test("4. 精准触发与失败兜底：非精确字样/别的原因/冲突回执不重写；重写抛错或返回乱数据/超长文字当作没过", async () => {
    const journey = makeJourney();

    // 4a) 非精确字样、别的原因、或 kept/dropped 冲突（即使带 firstPerson）都不触发重写
    const nonTriggerDropped = [
      (items) => ({ kept: [], dropped: [{ item: items[0], problems: ["第一人称"] }] }),
      (items) => ({ kept: [], dropped: [{ item: items[0], problems: ["冒充过来人（说明）"] }] }),
      (items) => ({ kept: [], dropped: [{ item: items[0], problems: ["unsupported"] }] }),
      (items) => ({ kept: items, dropped: [{ item: items[0], problems: [SELF_VOICE_PROBLEMS.firstPerson] }] })
    ];
    for (const guardFn of nonTriggerDropped) {
      let rewriteCalls = 0;
      const events = [];
      await runGuide({
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: {
          ready: true,
          async json(_instructions, payload) {
            if (payload.rewrite) {
              rewriteCalls++;
              return { items: [{ id: "point-0", text: "不该被调用的重写" }] };
            }
            return {
              covered: true,
              points: [{ text: "林清提到读博期间补助勉强够房租和吃饭。", refs: ["c2"] }],
              advice: null
            };
          }
        },
        guard: guardFn,
        onEvent: (e) => events.push(e)
      });
      assert.equal(rewriteCalls, 0);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 4b) 重写抛错、返回乱七八糟、重复 id、超长文字（>90 字）-> 当作没过（报 check-failed，绝不报 model-unavailable 或 gap）
    const badRewriteHandlers = [
      async () => { throw new Error("rewrite boom"); },
      async () => null,
      async () => [],
      async () => ({ items: "bad" }),
      async () => ({ items: [{ id: "wrong-id", text: "未知 id" }] }),
      async () => ({ items: [{ id: "point-0", text: 999 }] }),
      async () => ({ items: [{ id: "point-0", text: "   " }] }),
      async () => ({ items: [{ id: "point-0", text: "字".repeat(91) }] }),
      async () => ({
        items: [
          { id: "point-0", text: "重复一" },
          { id: "point-0", text: "重复二" }
        ]
      })
    ];
    for (const badRewrite of badRewriteHandlers) {
      let guardCalls = 0;
      const events = [];
      await runGuide({
        journey,
        mode: "ask",
        question: "读博补助够用吗？",
        llm: {
          ready: true,
          async json(_instructions, payload) {
            if (payload.rewrite) return await badRewrite();
            return {
              covered: true,
              points: [{ text: "我觉得林清说的补助只够基本开销。", refs: ["c2"] }],
              advice: null
            };
          }
        },
        guard(items) {
          guardCalls++;
          if (guardCalls === 1) {
            return {
              kept: [],
              dropped: [{ item: items[0], problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
            };
          }
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(guardCalls, 1, "无效或超长重写结果不应进入二次核对");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }
  });

  test("5. 重写超时、中止信号与定时器和 abort 监听清理（mock timers + listener 计数）", async (t) => {
    const journey = makeJourney();

    // 5a) 重写超时（20s）：advice 重写超时当作没过，已过的 point-0 照常发 answer + done；不留监听
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const ac = new AbortController();
      let rewriteSignal = null;
      let markRewriteStarted;
      const rewriteStarted = new Promise((resolve) => { markRewriteStarted = resolve; });
      const events = [];
      let guardCalls = 0;

      const pending = runGuide({
        journey,
        mode: "ask",
        question: "导师对毕业影响大吗？",
        signal: ac.signal,
        llm: {
          ready: true,
          json(_instructions, payload, sig) {
            if (payload.rewrite) {
              rewriteSignal = sig;
              markRewriteStarted();
              return new Promise(() => {});
            }
            return Promise.resolve({
              covered: true,
              points: [{ text: "林清提到导师帮着重新定方向后按期毕业。", refs: ["c1"] }],
              advice: { text: "我建议先问清课题组毕业节奏。", refs: [] }
            });
          }
        },
        guard(items) {
          guardCalls++;
          if (guardCalls === 1) {
            return {
              kept: [items[0]],
              dropped: [{ item: items[1], problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
            };
          }
          return passAllGuard(items);
        },
        onEvent: (e) => events.push(e)
      });

      await rewriteStarted;
      assert.equal(rewriteSignal.aborted, false);
      t.mock.timers.tick(20000);
      await pending;

      assert.equal(rewriteSignal.aborted, true);
      assert.equal(guardCalls, 1);
      assert.equal(getEventListeners(ac.signal, "abort").length, 0);
      assert.deepEqual(events, [
        {
          type: "answer",
          points: [{ text: "林清提到导师帮着重新定方向后按期毕业。", refs: ["c1"] }],
          advice: null,
          aiLabeled: true
        },
        { type: "done" }
      ]);
    } finally {
      t.mock.timers.reset();
    }

    // 5b) 重写挂起期间外部 signal 中止 -> 立刻结束、零事件、清除定时器与 abort 监听
    {
      const ac = new AbortController();
      const activeTimers = new Set();
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      const mockSet = t.mock.method(globalThis, "setTimeout", (...args) => {
        const id = origSetTimeout(...args);
        activeTimers.add(id);
        return id;
      });
      const mockClear = t.mock.method(globalThis, "clearTimeout", (id) => {
        activeTimers.delete(id);
        return origClearTimeout(id);
      });

      try {
        let rewriteSignal = null;
        let markRewriteStarted;
        const rewriteStarted = new Promise((resolve) => { markRewriteStarted = resolve; });
        const events = [];

        const pending = runGuide({
          journey,
          mode: "ask",
          question: "读博补助够用吗？",
          signal: ac.signal,
          llm: {
            ready: true,
            json(_instructions, payload, sig) {
              if (payload.rewrite) {
                rewriteSignal = sig;
                markRewriteStarted();
                return new Promise(() => {});
              }
              return Promise.resolve({
                covered: true,
                points: [{ text: "我觉得林清说补助勉强够房租和吃饭。", refs: ["c2"] }],
                advice: null
              });
            }
          },
          guard(items) {
            return {
              kept: [],
              dropped: [{ item: items[0], problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
            };
          },
          onEvent: (e) => events.push(e)
        });

        await rewriteStarted;
        assert.equal(activeTimers.size, 1);
        assert.equal(getEventListeners(ac.signal, "abort").length, 1);

        ac.abort(new DOMException("Cancelled", "AbortError"));
        await pending;

        assert.equal(rewriteSignal.aborted, true);
        assert.deepEqual(events, []);
        assert.equal(activeTimers.size, 0);
        assert.equal(getEventListeners(ac.signal, "abort").length, 0);
      } finally {
        for (const id of activeTimers) origClearTimeout(id);
        activeTimers.clear();
        mockSet.mock.restore();
        mockClear.mock.restore();
      }
    }

    // 5c) 正常带 1 次重写的完整流程：创建 2 个定时器并全部清除，不留 abort 监听
    {
      const ac = new AbortController();
      const activeTimers = new Set();
      const origSetTimeout = globalThis.setTimeout;
      const origClearTimeout = globalThis.clearTimeout;
      let createdTimers = 0;
      let clearedTimers = 0;
      const mockSet = t.mock.method(globalThis, "setTimeout", (...args) => {
        const id = origSetTimeout(...args);
        createdTimers++;
        activeTimers.add(id);
        return id;
      });
      const mockClear = t.mock.method(globalThis, "clearTimeout", (id) => {
        if (activeTimers.delete(id)) clearedTimers++;
        return origClearTimeout(id);
      });

      try {
        let guardCalls = 0;
        const events = [];
        await runGuide({
          journey,
          mode: "ask",
          question: "读博补助够用吗？",
          signal: ac.signal,
          llm: {
            ready: true,
            async json(_instructions, payload) {
              if (payload.rewrite) {
                return { items: [{ id: "point-0", text: "林清提到读博期间补助勉强够房租和吃饭。" }] };
              }
              return {
                covered: true,
                points: [{ text: "我觉得读博补助勉强够房租和吃饭。", refs: ["c2"] }],
                advice: null
              };
            }
          },
          guard(items) {
            guardCalls++;
            if (guardCalls === 1) {
              return {
                kept: [],
                dropped: [{ item: items[0], problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
              };
            }
            return passAllGuard(items);
          },
          onEvent: (e) => events.push(e)
        });

        assert.equal(events[0].type, "answer");
        assert.equal(createdTimers, 2);
        assert.equal(clearedTimers, 2);
        assert.equal(activeTimers.size, 0);
        assert.equal(getEventListeners(ac.signal, "abort").length, 0);
      } finally {
        for (const id of activeTimers) origClearTimeout(id);
        activeTimers.clear();
        mockSet.mock.restore();
        mockClear.mock.restore();
      }
    }
  });
});
