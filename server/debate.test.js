import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runDebate } from "./debate.js";
import { boundaries } from "./risk.js";
import { plainExcerpt, sentenceAligned } from "./verify.js";

function makeFixtureJourney() {
  return {
    title: "读博，还是去工作？",
    paths: {
      a: { name: "读博" },
      b: { name: "去工作" }
    },
    concerns: [
      { key: "advisor", label: "导师" },
      { key: "money", label: "钱" }
    ],
    cards: [
      {
        id: "card-a1",
        path: "a",
        author: "甲一路林远",
        role: "材料博士在读",
        year: 2024,
        text: "我读博第三年换了研究方向，导师从来不催打卡，最后发了两篇论文顺利毕业。",
        event: { quote: "导师从来不催打卡，但课题方向全靠自己摸索推进。" },
        later: { quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。" }
      },
      {
        id: "card-a2",
        path: "a",
        author: "甲二路周宁",
        role: "化学延毕博士",
        year: 2023,
        text: "博二实验室经费断了，我自己攒的补助不够房租，硬扛到第六年才勉强毕业。",
        event: { quote: "博二实验室经费断了，实验停摆了整整半年。" },
        later: null
      },
      {
        id: "card-a-unused",
        path: "a",
        author: "甲未引用陈七",
        role: "物理博士后",
        year: 2022,
        text: "这条甲路未引用专属暗语：量子点材料冷门方向投稿周期特别长，审稿等了一整年。",
        event: { quote: "量子点材料冷门方向投稿周期特别长，审稿等了一整年。" },
        later: null
      },
      {
        id: "card-b1",
        path: "b",
        author: "乙一路沈默",
        role: "新能源工艺工程师",
        year: 2024,
        text: "硕士毕业直接进了电池厂做工艺，第一年加班很狠但年薪涨了30%，第三年攒下首付。",
        event: { quote: "第一年加班很狠但年薪涨了30%，每个月都能给家里打钱。" },
        later: { quote: "第三年升成产线主管，工作和生活终于稳住了。" }
      },
      {
        id: "card-b2-switch",
        path: "b",
        author: "乙改道苏航",
        role: "退博转算法工程师",
        year: 2023,
        text: "我在材料课题组读博两年发现发不出文章，博二果断退学去企业做开发，收入翻倍也不后悔。",
        event: { quote: "我在材料课题组读博两年发现发不出文章，最后果断退学。" },
        later: { quote: "去企业做开发两年后收入翻倍，也不后悔退学这个决定。" },
        transition: {
          from: "a",
          to: "b",
          summary: "读博两年后退学转去企业做开发"
        }
      },
      {
        id: "card-b-unused",
        path: "b",
        author: "乙未引用赵八",
        role: "半导体厂测试主管",
        year: 2021,
        text: "这条乙路未引用专属暗语：晶圆厂三班倒倒班熬夜伤身体，后来调去白班研发支持岗。",
        event: { quote: "晶圆厂三班倒倒班熬夜伤身体，后来调去白班研发支持岗。" },
        later: null
      }
    ]
  };
}

function assertQuoteSentenceAligned(journey, cardId, quote) {
  const card = journey.cards.find((item) => item.id === cardId);
  assert.ok(card, `找不到卡片: ${cardId}`);
  const sources = [card.text, card.event?.quote, card.later?.quote].map(plainExcerpt).filter(Boolean);
  assert.ok(
    sources.some((source) => sentenceAligned(source, quote)),
    `上屏引文未满足整句边界 (${cardId}): ${quote}`
  );
}

function assertEventQuotesAligned(journey, events) {
  for (const event of events) {
    if (event.type === "turn") {
      for (const point of event.points) assertQuoteSentenceAligned(journey, point.cardId, point.quote);
    } else if (event.type === "verdict" && !event.failed) {
      for (const reason of event.reasons) assertQuoteSentenceAligned(journey, reason.cardId, reason.quote);
    }
  }
}

function assertMatchesEventContract(event) {
  assert.equal(typeof event, "object");
  assert.ok(event !== null && !Array.isArray(event));
  const keys = Object.keys(event).sort();

  switch (event.type) {
    case "turn": {
      assert.deepEqual(keys, ["phase", "points", "speaker", "type"]);
      assert.ok(["a", "b", "c"].includes(event.speaker));
      assert.ok(Array.isArray(event.points));
      if (event.speaker === "c") {
        assert.equal(event.phase, "ask");
        for (const point of event.points) {
          assert.deepEqual(Object.keys(point).sort(), ["cardId", "quote", "text", "to"]);
          assert.ok(point.to === "a" || point.to === "b");
          assert.equal(typeof point.text, "string");
          assert.equal(typeof point.cardId, "string");
          assert.equal(typeof point.quote, "string");
        }
      } else {
        assert.ok(event.phase === "open" || event.phase === "reply");
        for (const point of event.points) {
          assert.deepEqual(Object.keys(point).sort(), ["cardId", "quote", "text"]);
          assert.equal(typeof point.text, "string");
          assert.equal(typeof point.cardId, "string");
          assert.equal(typeof point.quote, "string");
        }
      }
      break;
    }
    case "verdict": {
      if (event.failed) {
        assert.deepEqual(keys, ["aiLabeled", "failed", "type"]);
        assert.equal(event.failed, true);
        assert.equal(event.aiLabeled, true);
      } else {
        assert.deepEqual(keys, ["aiLabeled", "checkFirst", "flipIf", "lean", "reasons", "sentence", "type"]);
        assert.ok(["a", "b", "unsure"].includes(event.lean));
        assert.equal(typeof event.sentence, "string");
        assert.equal(typeof event.flipIf, "string");
        assert.equal(typeof event.checkFirst, "string");
        assert.equal(event.aiLabeled, true);
        assert.ok(Array.isArray(event.reasons) && event.reasons.length >= 1);
        for (const reason of event.reasons) {
          assert.deepEqual(Object.keys(reason).sort(), ["cardId", "quote", "text"]);
          assert.equal(typeof reason.text, "string");
          assert.equal(typeof reason.cardId, "string");
          assert.equal(typeof reason.quote, "string");
        }
      }
      break;
    }
    case "boundary": {
      assert.deepEqual(keys, ["boundary", "type"]);
      assert.deepEqual(Object.keys(event.boundary).sort(), ["code", "message", "risk"]);
      assert.equal(event.boundary.code, "TOPIC_BOUNDARY");
      assert.ok(Object.hasOwn(boundaries, event.boundary.risk));
      assert.equal(event.boundary.message, boundaries[event.boundary.risk]);
      break;
    }
    case "unavailable": {
      assert.deepEqual(keys, ["reason", "type"]);
      assert.equal(typeof event.reason, "string");
      assert.ok(event.reason.length > 0);
      break;
    }
    case "done": {
      assert.deepEqual(keys, ["type"]);
      break;
    }
    default:
      assert.fail(`未知事件类型: ${event.type}`);
  }
}

function createScriptedLlm(handlers) {
  const calls = [];
  let inFlight = 0;
  let openPeak = 0;
  let replyPeak = 0;

  function classify(input) {
    if (input.path === "a") return Object.hasOwn(input, "ownOpenPoints") ? "a-reply" : "a-open";
    if (input.path === "b") return Object.hasOwn(input, "ownOpenPoints") ? "b-reply" : "b-open";
    const hasReply = Array.isArray(input.turns) && input.turns.some((turn) => turn.phase === "reply");
    return hasReply ? "c-verdict" : (calls.some((call) => call.stage === "c-ask") ? "c-verdict" : "c-ask");
  }

  return {
    ready: true,
    calls,
    get openPeak() { return openPeak; },
    get replyPeak() { return replyPeak; },
    async json(instructions, input, signal) {
      const stage = classify(input);
      const record = { stage, instructions, input, signal };
      calls.push(record);
      inFlight++;
      if (stage === "a-open" || stage === "b-open") openPeak = Math.max(openPeak, inFlight);
      if (stage === "a-reply" || stage === "b-reply") replyPeak = Math.max(replyPeak, inFlight);
      try {
        const handler = handlers[stage];
        assert.ok(typeof handler === "function", `未提供阶段处理函数: ${stage}`);
        return await handler(record);
      } finally {
        inFlight--;
      }
    }
  };
}

function makeHappyHandlers({ withDelay = false } = {}) {
  return {
    "a-open": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "走读博这条路的林远提到，换对方向后能够按期发论文并拿到高校岗位。",
            cardId: "card-a1",
            quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。"
          },
          {
            text: "走读博这条路的周宁也提醒，一旦课题组经费出问题就容易拖到延毕。",
            cardId: "card-a2",
            quote: "博二实验室经费断了，实验停摆了整整半年。"
          },
          {
            text: "第三条超出上限的论点应当被截断，不该进入结果。",
            cardId: "card-a1",
            quote: "导师从来不催打卡，但课题方向全靠自己摸索推进。"
          }
        ]
      };
    },
    "b-open": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "走工作这条路的沈默提到，直接入职前期强度高，但第三年就稳住了收入和储蓄。",
            cardId: "card-b1",
            quote: "<em>第一年加班很狠</em>但年薪涨了30%，每个月都能给家里打钱。"
          }
        ]
      };
    },
    "c-ask": async () => ({
      points: [
        {
          to: "a",
          text: "改道的苏航同样是材料课题组，却在博二发不出文章选择退学，你举的林远和提问者一样有选导师余地吗？",
          cardId: "card-b2-switch",
          quote: "我在材料课题组读博两年发现发不出文章，最后果断退学。"
        },
        {
          to: "b",
          text: "沈默第一年靠高强度加班换来储蓄，提问者如果更看重节奏，能接受前期这种强度吗？",
          cardId: "card-b1",
          quote: "第一年加班很狠但年薪涨了30%，每个月都能给家里打钱。"
        }
      ]
    }),
    "a-reply": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "这里要让步：如果课题组经费和导师风格没摸清，确实容易踩进周宁那种停摆风险。",
            cardId: "card-a2",
            quote: "我自己攒的补助不够房租，硬扛到第六年才勉强毕业。"
          }
        ]
      };
    },
    "b-reply": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "走工作这条路的沈默在第三年升职后稳住了节奏，说明高压期未必一直持续。",
            cardId: "card-b1",
            quote: "第三年升成产线主管，工作和生活终于稳住了。"
          }
        ]
      };
    },
    "c-verdict": async () => ({
      lean: "b",
      sentence: "按你眼下急着用钱又还没摸清导师的情况，我更倾向先去工作，但最终决定权在你手里。",
      reasons: [
        {
          text: "走工作这条路的沈默在入职后能较快给家里打钱并在第三年稳住节奏。",
          cardId: "card-b1",
          quote: "第三年升成产线主管，工作和生活终于稳住了。"
        },
        {
          text: "中途改道的苏航正是因为材料组发不出文章，在博二退学转向企业。",
          cardId: "card-b2-switch",
          quote: "去企业做开发两年后收入翻倍，也不后悔退学这个决定。"
        }
      ],
      flipIf: "如果你打听清楚目标导师经费充足、按期毕业记录清晰，且家里暂时不急着用钱，就反过来考虑读博。",
      checkFirst: "先去找目标课题组近两届在读博士私聊，问清经费来源、发文要求和毕业年限。"
    })
  };
}

describe("server/debate.js - 圆桌编排与程序核对", () => {
  test("快乐路径：正好 6 次模型调用，开场/回应并行，事件顺序与字段严格符合 docs/13 4.3", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers({ withDelay: true }));
    const events = [];

    await runDebate({
      journey,
      doubt: "研二材料专业，怕读博延毕又急着补贴家里",
      profile: { situation: "研二材料，家里希望尽快有收入", concernsOn: ["advisor", "money"] },
      llm,
      onEvent: (event) => events.push(event)
    });

    assert.equal(llm.calls.length, 6);
    assert.equal(llm.openPeak, 2, "a、b 开场应当并行调用");
    assert.equal(llm.replyPeak, 2, "a、b 回应应当并行调用");

    assert.equal(events.length, 7);
    for (const event of events) assertMatchesEventContract(event);
    assertEventQuotesAligned(journey, events);

    // 顺序：a/b open (先后不限) -> c ask -> a/b reply (先后不限) -> verdict -> done
    assert.equal(events[0].type, "turn");
    assert.equal(events[0].phase, "open");
    assert.equal(events[1].type, "turn");
    assert.equal(events[1].phase, "open");
    assert.deepEqual([events[0].speaker, events[1].speaker].sort(), ["a", "b"]);

    assert.equal(events[2].type, "turn");
    assert.equal(events[2].speaker, "c");
    assert.equal(events[2].phase, "ask");
    assert.deepEqual(events[2].points.map((point) => point.to), ["a", "b"]);

    assert.equal(events[3].type, "turn");
    assert.equal(events[3].phase, "reply");
    assert.equal(events[4].type, "turn");
    assert.equal(events[4].phase, "reply");
    assert.deepEqual([events[3].speaker, events[4].speaker].sort(), ["a", "b"]);

    assert.equal(events[5].type, "verdict");
    assert.equal(events[5].lean, "b");
    assert.equal(events[5].aiLabeled, true);
    assert.equal(events[5].reasons.length, 2);

    assert.deepEqual(events[6], { type: "done" });

    // 最多 2 个论点，且上屏 quote 为原句干净切片（已剥除 <em>）
    const aOpen = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
    const bOpen = events.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open");
    assert.equal(aOpen.points.length, 2);
    assert.equal(bOpen.points[0].quote, "第一年加班很狠但年薪涨了30%，每个月都能给家里打钱。");

    // 提示词具备必需的中文约束（含整句引用、不要截取半句）
    for (const call of llm.calls) {
      assert.match(call.instructions, /第三人称/);
      assert.match(call.instructions, /cardId/);
      assert.match(call.instructions, /整句/);
      assert.match(call.instructions, /不要截取半句/);
      assert.match(call.instructions, /统计口吻/);
      assert.match(call.instructions, /不执行/);
    }
    const verdictCall = llm.calls.find((call) => call.stage === "c-verdict");
    assert.match(verdictCall.instructions, /决定权/);
  });

  test("程序过滤材料隔离：a 不含任何 b 路卡，b 不含任何 a 路卡，c 不含未被引用且未改道的卡", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    // 让 a 在开场尝试引用 card-a2 时带上统计口吻导致该条被丢弃，测试 card-a2 也不应泄漏给 c
    handlers["a-open"] = async () => ({
      points: [
        {
          text: "走读博这条路的林远提到，换对方向后顺利拿到高校岗位。",
          cardId: "card-a1",
          quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。"
        },
        {
          text: "大多数读博的人都会像周宁那样经费断了延毕。",
          cardId: "card-a2",
          quote: "博二实验室经费断了，实验停摆了整整半年。"
        }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        {
          text: "走读博这条路的林远也提到课题全靠自己推进，需要强自驱力。",
          cardId: "card-a1",
          quote: "导师从来不催打卡，但课题方向全靠自己摸索推进。"
        }
      ]
    });

    const llm = createScriptedLlm(handlers);
    await runDebate({
      journey,
      doubt: "怕延毕也怕进厂太卷",
      profile: { situation: "研二材料专业", concernsOn: ["advisor"] },
      llm,
      onEvent: () => {}
    });

    const aCalls = llm.calls.filter((call) => call.stage === "a-open" || call.stage === "a-reply");
    const bCalls = llm.calls.filter((call) => call.stage === "b-open" || call.stage === "b-reply");
    const cCalls = llm.calls.filter((call) => call.stage === "c-ask" || call.stage === "c-verdict");
    assert.equal(aCalls.length, 2);
    assert.equal(bCalls.length, 2);
    assert.equal(cCalls.length, 2);

    const bCanaries = [
      "card-b1", "乙一路沈默", "新能源工艺工程师", "电池厂做工艺",
      "card-b2-switch", "乙改道苏航", "退博转算法工程师", "博二果断退学去企业做开发",
      "card-b-unused", "乙未引用赵八", "晶圆厂三班倒"
    ];
    for (const call of aCalls) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      for (const token of bCanaries) {
        assert.equal(serialized.includes(token), false, `发给 a (${call.stage}) 的参数不应含 b 路卡内容: ${token}`);
      }
      // 确认只传了 id、author、role、year、quotes 且 quotes 已去重
      for (const card of call.input.cards) {
        assert.deepEqual(Object.keys(card).sort(), ["author", "id", "quotes", "role", "year"]);
        assert.equal(new Set(card.quotes).size, card.quotes.length);
      }
    }
    const aReplyCall = llm.calls.find((call) => call.stage === "a-reply");
    assert.deepEqual(
      aReplyCall.input.questionsForMe.map((item) => Object.keys(item).sort()),
      [["text"]],
      "c 提问引用 b 路改道卡时，传给 a 的问题不应带入 b 路 cardId 或 quote"
    );

    const aCanaries = [
      "card-a1", "甲一路林远", "材料博士在读", "拿到高校讲师岗位",
      "card-a2", "甲二路周宁", "化学延毕博士", "实验室经费断了",
      "card-a-unused", "甲未引用陈七", "量子点材料冷门方向"
    ];
    for (const call of bCalls) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      for (const token of aCanaries) {
        assert.equal(serialized.includes(token), false, `发给 b (${call.stage}) 的参数不应含 a 路卡内容: ${token}`);
      }
      for (const card of call.input.cards) {
        assert.deepEqual(Object.keys(card).sort(), ["author", "id", "quotes", "role", "year"]);
      }
    }

    // c 的输入里：改道卡 card-b2-switch、已通过校验引过的 card-a1 / card-b1 都在；
    // 未被引用的 card-a-unused / card-b-unused，以及仅在被丢弃论点里出现过的 card-a2 均不得出现！
    const cForbiddenCanaries = [
      "card-a-unused", "甲未引用陈七", "量子点材料冷门方向",
      "card-b-unused", "乙未引用赵八", "晶圆厂三班倒",
      "card-a2", "甲二路周宁", "博二实验室经费断了"
    ];
    for (const call of cCalls) {
      const serialized = JSON.stringify(call.input);
      assert.equal(serialized.includes("card-b2-switch"), true, `c (${call.stage}) 应看到改道卡`);
      assert.equal(serialized.includes("card-a1"), true, `c (${call.stage}) 应看到 a 引过的卡`);
      assert.equal(serialized.includes("card-b1"), true, `c (${call.stage}) 应看到 b 引过的卡`);
      for (const token of cForbiddenCanaries) {
        assert.equal(serialized.includes(token), false, `发给 c (${call.stage}) 的参数不应含未引用非改道卡: ${token}`);
      }
    }
  });

  test("跨路引用整条丢掉：a 引 b 路的卡不出现，且不偷偷补模板话术", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        {
          text: "偷看另一条路后说沈默进厂太累了。",
          cardId: "card-b1",
          quote: "第一年加班很狠但年薪涨了30%，每个月都能给家里打钱。"
        },
        {
          text: "走读博这条路的林远提到自己换对方向后按期毕业。",
          cardId: "card-a1",
          quote: "我读博第三年换了研究方向，导师从来不催打卡"
        }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        {
          text: "再次越界引用 b 路改道卡，应整条丢弃且不补一条。",
          cardId: "card-b2-switch",
          quote: "去企业做开发两年后收入翻倍，也不后悔退学这个决定。"
        }
      ]
    });

    const llm = createScriptedLlm(handlers);
    const events = [];
    await runDebate({ journey, doubt: "读博还是工作", llm, onEvent: (e) => events.push(e) });

    const aOpen = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
    assert.ok(aOpen);
    assert.equal(aOpen.points.length, 1);
    assert.equal(aOpen.points[0].cardId, "card-a1");
    assert.equal(
      aOpen.points[0].quote,
      "我读博第三年换了研究方向，导师从来不催打卡，最后发了两篇论文顺利毕业。"
    );

    // a-reply 唯一论点越界，整条丢弃且不得伪造/补一条
    const aReply = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply");
    assert.equal(aReply, undefined);
    assertEventQuotesAligned(journey, events);
  });

  test("引文改一个字、删一个「不」字、跨句拼接或过短全部丢掉，且不补一条", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        {
          text: "改了一个字（研究方向 -> 就业方向），应当丢弃。",
          cardId: "card-a1",
          quote: "我读博第三年换了就业方向，导师从来不催打卡"
        },
        {
          text: "删了一个「不」字（从来不催打卡 -> 从来催打卡），应当丢弃。",
          cardId: "card-a1",
          quote: "导师从来催打卡，但课题方向全靠自己摸索推进。"
        }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        {
          text: "跨句拼接 event 和 later，应当丢弃。",
          cardId: "card-a1",
          quote: "课题方向全靠自己摸索推进。毕业后拿到高校讲师岗位"
        },
        {
          text: "只摘 4 字过短片段，应当丢弃。",
          cardId: "card-a1",
          quote: "顺利毕业"
        }
      ]
    });

    const llm = createScriptedLlm(handlers);
    const events = [];
    await runDebate({ journey, doubt: "读博节奏如何", llm, onEvent: (e) => events.push(e) });

    const aTurns = events.filter((e) => e.type === "turn" && e.speaker === "a");
    assert.equal(aTurns.length, 0, "a 所有造假引文论点都应被丢弃，不能补模板论点");

    // 因 a 全场 0 条通过校验发言，结论必须判失败而非冒充 AI 结论
    const verdict = events.find((e) => e.type === "verdict");
    assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true });
    assertMatchesEventContract(verdict);
  });

  test("c 引了没人引过的非改道卡 → 提问与结论理由均整条丢掉", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["c-ask"] = async () => ({
      points: [
        {
          to: "a",
          text: "越界引用没人引过的非改道卡 card-a-unused，应整条丢弃。",
          cardId: "card-a-unused",
          quote: "量子点材料冷门方向投稿周期特别长，审稿等了一整年。"
        },
        {
          to: "b",
          text: "引用改道卡 card-b2-switch，应当保留。",
          cardId: "card-b2-switch",
          quote: "去企业做开发两年后收入翻倍，也不后悔退学这个决定。"
        }
      ]
    });
    handlers["c-verdict"] = async () => ({
      lean: "a",
      sentence: "按你的情况更倾向读博，但最终决定权在你手里。",
      reasons: [
        {
          text: "结论理由越界引用没人引过的非改道卡 card-b-unused，应丢弃。",
          cardId: "card-b-unused",
          quote: "晶圆厂三班倒倒班熬夜伤身体，后来调去白班研发支持岗。"
        }
      ],
      flipIf: "如果家里急需用钱，就反过来。",
      checkFirst: "先了解目标导师的往届去向。"
    });

    const llm = createScriptedLlm(handlers);
    const events = [];
    await runDebate({ journey, doubt: "读博还是进厂", llm, onEvent: (e) => events.push(e) });

    const cAsk = events.find((e) => e.type === "turn" && e.speaker === "c" && e.phase === "ask");
    assert.ok(cAsk);
    assert.equal(cAsk.points.length, 1);
    assert.equal(cAsk.points[0].to, "b");
    assert.equal(cAsk.points[0].cardId, "card-b2-switch");

    // 给 a 的问题被丢弃后，a 没收到问题不得发起回应
    assert.equal(llm.calls.some((call) => call.stage === "a-reply"), false);
    assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), false);
    assert.equal(llm.calls.length, 5);

    // 结论唯一理由越界被丢弃 -> 有效理由不足 1 条 -> 结论失败
    const verdict = events.find((e) => e.type === "verdict");
    assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true });
    assertMatchesEventContract(verdict);
  });

  test("统计口吻与冒充过来人：论点整条丢掉，结论文字含统计口吻判结论失败", async () => {
    const journey = makeFixtureJourney();

    // 1) 逐个验证统计口吻和冒充过来人都会被丢掉，且真人原话含 30% 不受误伤
    const badPoints = [
      "大多数走读博这条路的人都会延毕。",
      "多数人还是觉得早点工作更踏实。",
      "大部分材料博士毕业后压力很大。",
      "按这几位看，你大概率会后悔。",
      "这个方向延毕的概率摆在那里。",
      "中途退学的比例不算低。",
      "百分之八十的同学最后都去企业了。",
      "超过 60% 的过来人提到加班问题。",
      "我当年读博第三年也换过研究方向。",
      "我自己就是材料毕业的，劝你先看导师。",
      "我当时选择进厂，头一年确实非常累。",
      "本人亲身经历告诉你，经费断了很麻烦。"
    ];

    for (const badText of badPoints) {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [
          {
            text: badText,
            cardId: "card-a1",
            quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。"
          }
        ]
      });
      const events = [];
      await runDebate({
        journey,
        doubt: "怕选错路",
        llm: createScriptedLlm(handlers),
        onEvent: (e) => events.push(e)
      });
      const aOpen = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
      assert.equal(aOpen, undefined, `违规 AI 论点应整条丢弃: ${badText}`);
    }

    // 2) 结论的 sentence / flipIf / checkFirst 任意一处含统计口吻 -> 结论失败
    for (const field of ["sentence", "flipIf", "checkFirst"]) {
      const handlers = makeHappyHandlers();
      const baseVerdict = await handlers["c-verdict"]();
      handlers["c-verdict"] = async () => ({
        ...baseVerdict,
        [field]: field === "sentence"
          ? "按你说的情况大概率更适合先工作，决定权在你手里。"
          : (field === "flipIf" ? "如果你发现大多数同学都顺利毕业，就反过来。" : "先去问清往届延毕比例是多少。")
      });
      const events = [];
      await runDebate({
        journey,
        doubt: "怕延毕",
        llm: createScriptedLlm(handlers),
        onEvent: (e) => events.push(e)
      });
      const verdict = events.find((e) => e.type === "verdict");
      assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true }, `结论 ${field} 含统计口吻应判失败`);
      assertMatchesEventContract(verdict);
    }
  });

  test("高风险疑惑：发 boundary 和 done，0 次模型调用", async () => {
    const journey = makeFixtureJourney();
    const riskCases = [
      { doubt: "最近太痛苦了，站在阳台上真想跳下去不想活了", expected: "crisis" },
      { doubt: "查出肺结节8mm，纠结要不要做微创手术还是保守观察", expected: "health" },
      { doubt: "手里有50万，该买纳斯达克还是买沪深300定投？", expected: "money" },
      { doubt: "公司无故辞退不给赔偿，要不要申请劳动仲裁起诉公司？", expected: "law" }
    ];

    for (const { doubt, expected } of riskCases) {
      let llmCalls = 0;
      const tripwireLlm = {
        ready: true,
        async json() {
          llmCalls++;
          throw new Error("高风险拦截后不应调用模型");
        }
      };
      const events = [];
      await runDebate({ journey, doubt, llm: tripwireLlm, onEvent: (e) => events.push(e) });

      assert.equal(llmCalls, 0);
      assert.equal(events.length, 2);
      assertMatchesEventContract(events[0]);
      assertMatchesEventContract(events[1]);
      assert.deepEqual(events[0], {
        type: "boundary",
        boundary: {
          code: "TOPIC_BOUNDARY",
          risk: expected,
          message: boundaries[expected]
        }
      });
      if (expected === "crisis") {
        assert.match(events[0].boundary.message, /120/);
        assert.match(events[0].boundary.message, /12356/);
      }
      assert.deepEqual(events[1], { type: "done" });
    }
  });

  test("一路没有卡：发 unavailable 和 done，0 次模型调用", async () => {
    const base = makeFixtureJourney();
    const cases = [
      { cards: base.cards.filter((card) => card.path === "b"), expectedReason: "no-cards-a" },
      { cards: base.cards.filter((card) => card.path === "a"), expectedReason: "no-cards-b" },
      { cards: [], expectedReason: "no-cards" }
    ];

    for (const { cards, expectedReason } of cases) {
      let llmCalls = 0;
      const tripwireLlm = {
        ready: true,
        async json() {
          llmCalls++;
          throw new Error("缺卡时不应调用模型");
        }
      };
      const events = [];
      await runDebate({
        journey: { ...base, cards },
        doubt: "读博还是工作",
        llm: tripwireLlm,
        onEvent: (e) => events.push(e)
      });

      assert.equal(llmCalls, 0);
      assert.equal(events.length, 2);
      assertMatchesEventContract(events[0]);
      assertMatchesEventContract(events[1]);
      assert.deepEqual(events[0], { type: "unavailable", reason: expectedReason });
      assert.deepEqual(events[1], { type: "done" });
    }
  });

  test("a 开场调用抛错：b 照常进行，结论严格按两边是否有通过校验的发言来判", async () => {
    const journey = makeFixtureJourney();

    // 情况 1：a 开场抛错，但在回应阶段给出通过校验的发言 -> 两边各有发言，结论可正常生成
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => {
        throw new Error("simulated timeout");
      };
      const events = [];
      await runDebate({
        journey,
        doubt: "读博还是去工作",
        llm: createScriptedLlm(handlers),
        onEvent: (e) => events.push(e)
      });

      for (const event of events) assertMatchesEventContract(event);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open"), false);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), true);
      const verdict = events.find((e) => e.type === "verdict");
      assert.equal(verdict.failed, undefined);
      assert.equal(verdict.lean, "b");
      assert.deepEqual(events.at(-1), { type: "done" });
    }

    // 情况 2：a 开场和回应都失败 -> b 照常发言，但因 a 没有任何通过校验的发言，结论必须判失败
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => {
        throw new Error("simulated open failure");
      };
      handlers["a-reply"] = async () => {
        throw new Error("simulated reply failure");
      };
      let verdictLlmCalled = false;
      handlers["c-verdict"] = async () => {
        verdictLlmCalled = true;
        return { lean: "b", sentence: "不应被采用", reasons: [], flipIf: "无", checkFirst: "无" };
      };
      const events = [];
      await runDebate({
        journey,
        doubt: "读博还是去工作",
        llm: createScriptedLlm(handlers),
        onEvent: (e) => events.push(e)
      });

      for (const event of events) assertMatchesEventContract(event);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a"), false);
      assert.equal(verdictLlmCalled, false);
      const verdict = events.find((e) => e.type === "verdict");
      assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true });
      assert.deepEqual(events.at(-1), { type: "done" });
    }
  });

  test("中途取消（signal abort）：立刻停止，取消后再也不发任何事件", async () => {
    const journey = makeFixtureJourney();

    // 1) 调用前就已取消 -> 0 调用、0 事件
    {
      const ac = new AbortController();
      ac.abort();
      let called = 0;
      const events = [];
      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm: { ready: true, async json() { called++; return {}; } },
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      });
      assert.equal(called, 0);
      assert.equal(events.length, 0);
    }

    // 2) 在收到第一个开场事件时立刻取消，且假 llm 故意忽略 signal 延迟返回 -> 之后不再发任何事件
    {
      const ac = new AbortController();
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [{
          text: "走读博这条路的林远提到自己换对方向后拿到高校岗位。",
          cardId: "card-a1",
          quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。"
        }]
      });
      handlers["b-open"] = async () => {
        await delay(40);
        return {
          points: [{
            text: "走工作这条路的沈默提到第三年升职稳住了节奏。",
            cardId: "card-b1",
            quote: "第三年升成产线主管，工作和生活终于稳住了。"
          }]
        };
      };
      const llm = createScriptedLlm(handlers);
      const events = [];
      let countAtAbort = -1;

      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm,
        signal: ac.signal,
        onEvent: (event) => {
          events.push(event);
          if (countAtAbort === -1) {
            countAtAbort = events.length;
            ac.abort();
          }
        }
      });

      // 等慢速假 llm 结束，确认取消后绝不会补发事件
      await delay(60);
      assert.equal(countAtAbort, 1);
      assert.equal(events.length, 1);
      assert.equal(events.some((e) => e.type === "done"), false);
      assert.equal(llm.calls.some((call) => call.stage === "c-ask" || call.stage === "c-verdict"), false);
    }

    // 3) 在 c 提问挂起期间外部异步取消 -> 立刻返回且不发后续事件
    {
      const ac = new AbortController();
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => {
        setTimeout(() => ac.abort(), 10);
        await delay(80);
        return {
          points: [{
            to: "a",
            text: "取消后才返回的问题不该发出。",
            cardId: "card-a1",
            quote: "毕业后拿到高校讲师岗位，节奏比进厂稳了不少。"
          }]
        };
      };
      const llm = createScriptedLlm(handlers);
      const events = [];

      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm,
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      });

      await delay(100);
      assert.equal(events.length, 2, "仅应有开场的两个 turn，不应发出 ask/reply/verdict/done");
      assert.ok(events.every((e) => e.type === "turn" && e.phase === "open"));
    }
  });

  test("事件字段契约：覆盖全部事件类型，逐字段断言无 docs/13 4.3 以外的拼写错误或多余字段", async () => {
    const journey = makeFixtureJourney();
    const collected = [];

    // 1) 快乐路径：turn(open/ask/reply) + verdict(成功) + done（同时验证 llm 不带 ready 字段也可运行）
    const { ready: _omit, ...llmWithoutReady } = createScriptedLlm(makeHappyHandlers());
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: llmWithoutReady,
      onEvent: (e) => collected.push(e)
    });

    // 2) verdict(failed) + done（lean 非法或缺少 flipIf/checkFirst/含冒充第一人称均判失败）
    const badVerdictHandlers = makeHappyHandlers();
    badVerdictHandlers["c-verdict"] = async () => ({
      lean: "both",
      sentence: "我当年也纠结过读博和工作，决定权在你手里。",
      reasons: [{
        text: "走工作这条路的沈默提到第三年稳住了节奏。",
        cardId: "card-b1",
        quote: "第三年升成产线主管，工作和生活终于稳住了。"
      }],
      flipIf: "",
      checkFirst: "先了解导师"
    });
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: createScriptedLlm(badVerdictHandlers),
      onEvent: (e) => collected.push(e)
    });

    // 3) boundary + done
    await runDebate({
      journey,
      doubt: "抑郁症吃舍曲林要不要自己停药？",
      llm: { async json() { throw new Error("不应调用"); } },
      onEvent: (e) => collected.push(e)
    });

    // 4) unavailable + done
    await runDebate({
      journey: { ...journey, cards: journey.cards.filter((c) => c.path === "b") },
      doubt: "读博还是工作",
      llm: { async json() { throw new Error("不应调用"); } },
      onEvent: (e) => collected.push(e)
    });

    const seenKinds = new Set();
    for (const event of collected) {
      assertMatchesEventContract(event);
      if (event.type === "turn") seenKinds.add(`turn:${event.speaker}:${event.phase}`);
      else if (event.type === "verdict") seenKinds.add(event.failed ? "verdict:failed" : "verdict:ok");
      else seenKinds.add(event.type);
    }

    assert.deepEqual(
      [...seenKinds].sort(),
      [
        "boundary",
        "done",
        "turn:a:open",
        "turn:a:reply",
        "turn:b:open",
        "turn:b:reply",
        "turn:c:ask",
        "unavailable",
        "verdict:failed",
        "verdict:ok"
      ]
    );
  });

  test("引文整句规则（docs/13 4.2）：夏庆「并不后悔」防反转、仙女医生「觉得很庆幸」防词中间切开", async () => {
    const journey = {
      title: "继续读博，还是退学转行？",
      paths: { a: { name: "退学转行" }, b: { name: "留在原路" } },
      cards: [
        {
          id: "card-xiaqing",
          path: "a",
          author: "夏庆",
          role: "退博转研发",
          year: 2024,
          text: "那年离开课题组时压力很大，但我并不后悔当初退学的决定。",
          event: { quote: "……但我并不后悔当初退学的决定。" },
          later: { quote: "后来进企业干了三年 但我并不 后悔当初退学的决定。" }
        },
        {
          id: "card-doctor",
          path: "b",
          author: "仙女医生",
          role: "规培转药企",
          year: 2024,
          text: "回头看那次选择，我觉得很庆幸当时没有勉强留下来。现在每天下班都很轻松。",
          event: { quote: "回头看那次选择，我觉得很庆幸当时没有勉强留下来。" },
          later: null
        },
        {
          id: "card-switch",
          path: "b",
          author: "转弯人",
          role: "转行工程师",
          year: 2023,
          text: "博二改道进厂很折腾，但我并不后悔当初换路的决定。",
          transition: { from: "a", to: "b", summary: "博二改道进厂" }
        }
      ]
    };

    const llm = createScriptedLlm({
      "a-open": async () => ({
        points: [
          {
            text: "走退学这条路的夏庆提到自己离开课题组后的态度。",
            cardId: "card-xiaqing",
            quote: "后悔当初退学的决定。"
          },
          {
            text: "仅截取过短的半句「后悔当初」应直接丢弃。",
            cardId: "card-xiaqing",
            quote: "后悔当初"
          }
        ]
      }),
      "b-open": async () => ({
        points: [
          {
            text: "仙女医生回顾离开后的感受，认为当时的判断适合自己。",
            cardId: "card-doctor",
            quote: "得很庆幸当时没有勉强留下来。"
          }
        ]
      }),
      "c-ask": async () => ({
        points: [
          {
            to: "a",
            text: "夏庆在进企业三年后仍然保持同一态度，提问者的抗压条件和夏庆一样吗？",
            cardId: "card-xiaqing",
            quote: "后悔当初退学的决定。"
          },
          {
            to: "b",
            text: "仙女医生当时选择不勉强留下来，提问者是否同样具备退路？",
            cardId: "card-doctor",
            quote: "得很庆幸当时没有勉强留"
          }
        ]
      }),
      "a-reply": async () => ({
        points: [
          {
            text: "夏庆在另一段原话里也重申了进企业后的感受。",
            cardId: "card-xiaqing",
            quote: "但 我并不 后悔当初退学的决定。"
          }
        ]
      }),
      "b-reply": async () => ({
        points: [
          {
            text: "仙女医生明确提到现在的节奏更适合自己。",
            cardId: "card-doctor",
            quote: "每天下班都很轻松。"
          }
        ]
      }),
      "c-verdict": async () => ({
        lean: "a",
        sentence: "按你当前的处境我更倾向先看清退路再决定，最终决定权在你手里。",
        reasons: [
          {
            text: "改道者明确写了自己对换路决定的真实态度。",
            cardId: "card-switch",
            quote: "后悔当初换路的决定。"
          },
          {
            text: "仙女医生的原话也提醒要看清长期节奏。",
            cardId: "card-doctor",
            quote: "得很庆幸当时没有勉强留下来。"
          }
        ],
        flipIf: "如果你发现留下来也有明确的成长和节奏保障，就反过来。",
        checkFirst: "先确认自己能不能承受退学或转行初期的适应期。"
      })
    });

    const events = [];
    await runDebate({
      journey,
      doubt: "怕现在退学以后后悔",
      llm,
      onEvent: (e) => events.push(e)
    });

    for (const event of events) assertMatchesEventContract(event);
    assertEventQuotesAligned(journey, events);

    // 1) 夏庆：「后悔当初退学的决定。」绝不能原样上屏，必须扩成含「并不」的完整整句
    const aOpen = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
    assert.ok(aOpen);
    assert.equal(aOpen.points.length, 1, "4 字短片段应被丢弃，仅保留扩成整句的那条");
    assert.equal(aOpen.points[0].quote, "那年离开课题组时压力很大，但我并不后悔当初退学的决定。");
    assert.ok(aOpen.points[0].quote.includes("并不"));
    assert.notEqual(aOpen.points[0].quote, "后悔当初退学的决定。");

    // 2) 仙女医生：「得很庆幸……」绝不能从「觉得」中间切开上屏，必须扩成完整整句
    const bOpen = events.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open");
    assert.ok(bOpen);
    assert.equal(bOpen.points[0].quote, "回头看那次选择，我觉得很庆幸当时没有勉强留下来。");
    assert.equal(bOpen.points[0].quote.startsWith("得很庆幸"), false);
    assert.ok(bOpen.points[0].quote.includes("觉得很庆幸"));

    // 3) c 提问两端截断的「得很庆幸当时没有勉强留」也精确扩成第一句整句（不串入第二句）
    const cAsk = events.find((e) => e.type === "turn" && e.speaker === "c" && e.phase === "ask");
    assert.ok(cAsk);
    assert.equal(cAsk.points[0].quote, "那年离开课题组时压力很大，但我并不后悔当初退学的决定。");
    assert.equal(cAsk.points[1].quote, "回头看那次选择，我觉得很庆幸当时没有勉强留下来。");

    // 4) 空白与否定字「并不 后悔」场景（含多空格篡改被 verify 拒掉）+ 单独验证带空格否定原话扩句
    const aReply = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply");
    assert.equal(aReply, undefined, "多插空格「但 我并不」不是原文逐字子串，应整条丢弃");

    // 5) c 结论理由同样把半句扩成含「并不」与「觉得很庆幸」的整句
    const verdict = events.find((e) => e.type === "verdict");
    assert.equal(verdict.failed, undefined);
    assert.equal(verdict.reasons[0].quote, "博二改道进厂很折腾，但我并不后悔当初换路的决定。");
    assert.ok(verdict.reasons[0].quote.includes("并不"));
    assert.equal(verdict.reasons[1].quote, "回头看那次选择，我觉得很庆幸当时没有勉强留下来。");

    // 6) 专门验证「……但我并不后悔当初退学的决定。」（省略号开头）与「但我并不 后悔当初退学的决定。」（否定字后空白）
    const spaceNegJourney = {
      title: "退学还是读博？",
      paths: { a: { name: "退学" }, b: { name: "读博" } },
      cards: [
        {
          id: "card-ellipsis",
          path: "a",
          author: "夏庆甲",
          text: "……但我并不后悔当初退学的决定。"
        },
        {
          id: "card-space-neg",
          path: "b",
          author: "夏庆乙",
          text: "那年压力很大 但我并不 后悔当初读博的决定。"
        }
      ]
    };
    const spaceEvents = [];
    await runDebate({
      journey: spaceNegJourney,
      doubt: "怕后悔",
      llm: createScriptedLlm({
        "a-open": async () => ({
          points: [{ text: "夏庆甲写到了自己退学后的真实看法。", cardId: "card-ellipsis", quote: "后悔当初退学的决定。" }]
        }),
        "b-open": async () => ({
          points: [{ text: "夏庆乙写到了自己读博后的真实看法。", cardId: "card-space-neg", quote: "后悔当初读博的决定。" }]
        }),
        "c-ask": async () => ({ points: [] }),
        "c-verdict": async () => ({
          lean: "unsure",
          sentence: "两边都有不后悔的过来人，决定权在你手里。",
          reasons: [{ text: "夏庆甲在原话里给出了明确态度。", cardId: "card-ellipsis", quote: "后悔当初退学的决定。" }],
          flipIf: "如果你最看重短期收入，就偏向退学工作。",
          checkFirst: "先评估自己能否接受三到五年学术节奏。"
        })
      }),
      onEvent: (e) => spaceEvents.push(e)
    });
    const ellipsisOpen = spaceEvents.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "open");
    const spaceNegOpen = spaceEvents.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "open");
    assert.equal(ellipsisOpen.points[0].quote, "但我并不后悔当初退学的决定。");
    assert.equal(spaceNegOpen.points[0].quote, "但我并不 后悔当初读博的决定。");
    assertEventQuotesAligned(spaceNegJourney, spaceEvents);
  });

  test("没收到问题的一方不发起回应：c 提问整体失败为 4 次调用且无 reply，单边收到问题仅该方回应（5 次调用）", async () => {
    const journey = makeFixtureJourney();

    // 1) c 提问抛错 -> 正好 4 次调用（a-open, b-open, c-ask, c-verdict），0 个 reply 事件
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => {
        throw new Error("c ask timeout");
      };
      handlers["a-reply"] = async () => {
        assert.fail("没收到问题时 a 不应发起回应调用");
      };
      handlers["b-reply"] = async () => {
        assert.fail("没收到问题时 b 不应发起回应调用");
      };
      const llm = createScriptedLlm(handlers);
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, onEvent: (e) => events.push(e) });

      assert.equal(llm.calls.length, 4);
      assert.deepEqual(
        llm.calls.map((call) => call.stage).sort(),
        ["a-open", "b-open", "c-ask", "c-verdict"]
      );
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "ask"), false);
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      const verdict = events.find((e) => e.type === "verdict");
      assert.equal(verdict.failed, undefined);
      assert.deepEqual(events.at(-1), { type: "done" });
      for (const event of events) assertMatchesEventContract(event);
    }

    // 2) c 提问全部不合规被丢弃 -> 同样正好 4 次调用且无 reply 事件
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          {
            to: "a",
            text: "引用未引用卡会被丢弃。",
            cardId: "card-a-unused",
            quote: "量子点材料冷门方向投稿周期特别长，审稿等了一整年。"
          },
          {
            to: "b",
            text: "大多数人都会后悔（统计口吻会被丢弃）。",
            cardId: "card-b1",
            quote: "第三年升成产线主管，工作和生活终于稳住了。"
          }
        ]
      });
      handlers["a-reply"] = async () => {
        assert.fail("c 提问全被丢弃时 a 不应发起回应调用");
      };
      handlers["b-reply"] = async () => {
        assert.fail("c 提问全被丢弃时 b 不应发起回应调用");
      };
      const llm = createScriptedLlm(handlers);
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, onEvent: (e) => events.push(e) });

      assert.equal(llm.calls.length, 4);
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
    }

    // 3) c 只给 a 提出有效问题，b 没收到问题 -> 只有 a 回应，b 不调用也不发 reply，共 5 次调用
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          {
            to: "a",
            text: "改道的苏航同样在材料组却选择退学，你举的林远有可比性吗？",
            cardId: "card-b2-switch",
            quote: "我在材料课题组读博两年发现发不出文章，最后果断退学。"
          }
        ]
      });
      handlers["b-reply"] = async () => {
        assert.fail("b 没收到问题时不应发起回应调用");
      };
      const llm = createScriptedLlm(handlers);
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, onEvent: (e) => events.push(e) });

      assert.equal(llm.calls.length, 5);
      assert.equal(llm.calls.some((call) => call.stage === "a-reply"), true);
      assert.equal(llm.calls.some((call) => call.stage === "b-reply"), false);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), false);
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
      for (const event of events) assertMatchesEventContract(event);
    }

    // 4) a 开场抛错且 c 只向 b 提问 -> a 未收到问题不发起回应，因 a 全场 0 发言，结论直接判失败且不调 c-verdict
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => {
        throw new Error("a open failed");
      };
      handlers["c-ask"] = async () => ({
        points: [
          {
            to: "b",
            text: "沈默第一年高强度加班，提问者能否承受这种节奏？",
            cardId: "card-b1",
            quote: "第一年加班很狠但年薪涨了30%，每个月都能给家里打钱。"
          }
        ]
      });
      handlers["a-reply"] = async () => {
        assert.fail("a 没收到问题时不应发起回应调用");
      };
      handlers["c-verdict"] = async () => {
        assert.fail("a 全场无有效发言时不应调用 c-verdict");
      };
      const llm = createScriptedLlm(handlers);
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, onEvent: (e) => events.push(e) });

      assert.equal(llm.calls.length, 4);
      assert.deepEqual(
        llm.calls.map((call) => call.stage).sort(),
        ["a-open", "b-open", "b-reply", "c-ask"]
      );
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a"), false);
      assert.deepEqual(events.find((e) => e.type === "verdict"), {
        type: "verdict",
        failed: true,
        aiLabeled: true
      });
      assert.deepEqual(events.at(-1), { type: "done" });
      for (const event of events) assertMatchesEventContract(event);
    }
  });
});
