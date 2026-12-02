import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { AI_ROLES, SELF_VOICE_PROBLEMS } from "./ai-roles.js";
import { runDebate } from "./debate.js";
import { boundaries } from "./risk.js";
import { plainExcerpt, sentenceAligned } from "./verify.js";

const QUOTED_SPAN_RE = /“([^”]+)”|「([^」]+)」|『([^』]+)』|"([^"]+)"/gu;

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
        id: "card-a-switch",
        path: "a",
        author: "甲改道许明",
        role: "工作返校读博",
        year: 2024,
        text: "硕士毕业在车企工作两年后发现研发岗卡学历，攒够积蓄后辞职回校读博。",
        event: { quote: "在车企工作两年后发现核心研发岗卡学历，决定辞职回校读博。" },
        later: { quote: "带着工程经验读博选题更顺，手里有存款心态也稳。" },
        transition: {
          from: "b",
          to: "a",
          summary: "工作两年攒下积蓄后辞职回校读博"
        }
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

function hasUnverifiedLongQuote(item, ctx) {
  if (typeof item.text !== "string") return false;
  const cardsById = new Map((Array.isArray(ctx?.cards) ? ctx.cards : []).map((card) => [card.id, card]));
  const refCards = (Array.isArray(item.refs) ? item.refs : [])
    .map((id) => cardsById.get(id))
    .filter(Boolean);

  for (const match of item.text.matchAll(QUOTED_SPAN_RE)) {
    const quoted = plainExcerpt(match[1] ?? match[2] ?? match[3] ?? match[4] ?? "");
    if (Array.from(quoted).length < 6) continue;
    const matched = refCards.some((card) =>
      [
        card.text,
        card.event?.quote,
        card.later?.quote,
        card.transition?.from_evidence,
        card.transition?.to_evidence,
        card.transition?.evidence
      ].some((raw) => {
        const source = plainExcerpt(raw);
        return source && sentenceAligned(source, quoted);
      })
    );
    if (!matched) return true;
  }
  return false;
}

function assertMatchesEventContract(event) {
  assert.equal(typeof event, "object");
  assert.ok(event !== null && !Array.isArray(event));
  const keys = Object.keys(event).sort();

  switch (event.type) {
    case "turn": {
      assert.deepEqual(keys, ["phase", "points", "speaker", "type"]);
      assert.ok(["a", "b", "c"].includes(event.speaker));
      assert.ok(Array.isArray(event.points) && event.points.length >= 1);
      if (event.speaker === "c") {
        assert.equal(event.phase, "ask");
        for (const point of event.points) {
          assert.deepEqual(Object.keys(point).sort(), ["refs", "text", "to"]);
          assert.ok(point.to === "a" || point.to === "b");
          assert.equal(typeof point.text, "string");
          assert.ok(Array.isArray(point.refs));
        }
      } else {
        assert.ok(event.phase === "open" || event.phase === "reply");
        for (const point of event.points) {
          assert.deepEqual(Object.keys(point).sort(), ["refs", "text"]);
          assert.equal(typeof point.text, "string");
          assert.ok(Array.isArray(point.refs));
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
        assert.deepEqual(keys, ["aiLabeled", "checkFirst", "flipIf", "lean", "reasons", "refs", "sentence", "type"]);
        assert.ok(["a", "b", "unsure"].includes(event.lean));
        assert.equal(typeof event.sentence, "string");
        assert.ok(Array.isArray(event.refs) && event.refs.length >= 1);
        assert.equal(typeof event.flipIf, "string");
        assert.equal(typeof event.checkFirst, "string");
        assert.equal(event.aiLabeled, true);
        assert.ok(Array.isArray(event.reasons) && event.reasons.length >= 1);
        for (const reason of event.reasons) {
          assert.deepEqual(Object.keys(reason).sort(), ["refs", "text"]);
          assert.equal(typeof reason.text, "string");
          assert.ok(Array.isArray(reason.refs));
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
      assert.ok(["no-cards-a", "no-cards-b", "no-cards", "model-unavailable", "check-failed"].includes(event.reason));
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

function assertSingleVerdict(events, { failed = false } = {}) {
  for (const event of events) assertMatchesEventContract(event);
  const verdicts = events.filter((event) => event.type === "verdict");
  assert.equal(verdicts.length, 1, "应恰好发出一条 verdict 事件");
  const verdict = verdicts[0];
  if (failed) {
    assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true });
  } else {
    assert.equal(Object.hasOwn(verdict, "failed"), false, "成功结论不应带 failed 字段");
    assert.equal(verdict.aiLabeled, true);
  }
  assert.deepEqual(events.at(-1), { type: "done" }, "最后一个事件必须是 done");
  return verdict;
}

function createScriptedLlm(handlers) {
  const calls = [];
  let inFlight = 0;
  let openPeak = 0;
  let replyPeak = 0;

  // 追问和结论都是看山发的、输入里没有 path，按提示词区分（追问被挡会重来，不能再按“第几次”猜）
  function classify(input, instructions) {
    if (input?.rewrite) return "rewrite";
    if (input.path === "a") return Object.hasOwn(input, "ownOpenPoints") ? "a-reply" : "a-open";
    if (input.path === "b") return Object.hasOwn(input, "ownOpenPoints") ? "b-reply" : "b-open";
    return String(instructions).includes("请下最终判断") ? "c-verdict" : "c-ask";
  }

  return {
    ready: true,
    calls,
    get openPeak() { return openPeak; },
    get replyPeak() { return replyPeak; },
    async json(instructions, input, signal) {
      const stage = classify(input, instructions);
      const record = { stage, instructions, input: structuredClone(input), signal };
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

function createFakeGuard(decide = null) {
  const calls = [];
  const fn = async (items, ctx) => {
    calls.push({ items: structuredClone(items), ctx });
    const kept = [];
    const dropped = [];
    for (const item of items) {
      const problems = [];
      if (typeof item.text !== "string" || !item.text.trim()) problems.push("empty");
      if (Number.isInteger(item.maxChars) && Array.from(item.text).length > item.maxChars) problems.push("too-long");
      const scopeSet = new Set(Array.isArray(item.scope) ? item.scope : []);
      if (item.requireRefs !== false && (!Array.isArray(item.refs) || item.refs.length === 0)) {
        problems.push("missing-refs");
      }
      if (Array.isArray(item.refs) && item.refs.some((id) => !scopeSet.has(id))) {
        problems.push("out-of-scope");
      }
      if (hasUnverifiedLongQuote(item, ctx)) {
        problems.push("unverified-quote");
      }
      if (typeof decide === "function") {
        const extra = await decide(item, ctx, calls.length);
        if (extra === false) problems.push("rejected-by-test");
        else if (Array.isArray(extra)) problems.push(...extra);
      }
      if (problems.length) dropped.push({ item, problems });
      else kept.push(item);
    }
    return { kept, dropped };
  };
  fn.calls = calls;
  return fn;
}

function makeHappyHandlers({ withDelay = false } = {}) {
  return {
    "a-open": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "走读博这条路的林远换对方向后顺利毕业拿到高校岗位，长期节奏稳。",
            refs: ["card-a1"]
          },
          {
            text: "走读博这条路的周宁也提醒，课题组一旦断经费就容易拖到延毕。",
            refs: ["card-a2"]
          }
        ]
      };
    },
    "b-open": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "走工作这条路的沈默进厂前期很累，但第三年就攒下首付并稳住节奏。",
            refs: ["card-b1"]
          }
        ]
      };
    },
    "c-ask": async () => ({
      points: [
        {
          to: "a",
          text: "周宁断经费延毕且改道者也因发不出文章退学，你能提前避开吗？",
          refs: ["card-a2", "card-b2-switch"]
        },
        {
          to: "b",
          text: "沈默头一年靠高强度加班才涨薪，提问者能接受这种强度吗？",
          refs: ["card-b1"]
        }
      ]
    }),
    "a-reply": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "这里要让步：若没提前摸清导师和经费，确实容易像周宁那样停摆延毕。",
            refs: ["card-a2"]
          }
        ]
      };
    },
    "b-reply": async () => {
      if (withDelay) await delay(15);
      return {
        points: [
          {
            text: "沈默升职后稳住了节奏，说明进厂高压期未必会一直持续。",
            refs: ["card-b1"]
          }
        ]
      };
    },
    "c-verdict": async () => ({
      lean: "b",
      because: "沈默入职后能较快给家里打钱，而材料组延毕和退博风险高",
      refs: ["card-b1", "card-b2-switch"],
      reasons: [
        {
          text: "走工作这条路的沈默入职后很快能给家里打钱，第三年稳住节奏。",
          refs: ["card-b1"]
        },
        {
          text: "中途换路的苏航正因材料组发不出文章，博二退学去企业后收入翻倍。",
          refs: ["card-b2-switch"]
        }
      ],
      flipIf: "如果打听清楚导师经费充足、毕业记录稳且家里不急用钱，就反过来。",
      checkFirst: "先找目标课题组近两届在读博士私聊，问清经费和毕业年限。"
    })
  };
}

describe("server/debate.js - 返工第 6 轮：换路总结隔离、长路名结论、回执与年份边界、引文立场初筛、脱敏与测试补全", () => {
  test("没传 guard 或 guard 不是函数时立刻抛错，绝不默认放行", async () => {
    const journey = makeFixtureJourney();
    let llmCalls = 0;
    const tripwireLlm = {
      ready: true,
      async json() {
        llmCalls++;
        return {};
      }
    };

    for (const badGuard of [undefined, null, true, 123, "pass", {}]) {
      const events = [];
      await assert.rejects(
        () => runDebate({
          journey,
          doubt: "怕延毕",
          llm: tripwireLlm,
          guard: badGuard,
          onEvent: (e) => events.push(e)
        }),
        TypeError
      );
      assert.equal(events.length, 0);
    }

    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => runDebate({ journey, doubt: "不想活了", llm: tripwireLlm, signal: ac.signal }),
      TypeError
    );
    assert.equal(llmCalls, 0);
  });

  test("快乐路径：模型 6 次、guard 4 次，开场/回应并行，回应输入与通过核对的开场、问题及 raisedCards 一致，事件与提示词符合 docs/13 4.3", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers({ withDelay: true }));
    const guard = createFakeGuard();
    const events = [];

    await runDebate({
      journey,
      doubt: "研二材料专业，怕读博延毕又急着补贴家里",
      profile: { situation: "研二材料，家里希望尽快有收入", concernsOn: ["advisor", "money"] },
      llm,
      guard,
      onEvent: (e) => events.push(e)
    });

    assert.equal(llm.calls.length, 6);
    assert.equal(guard.calls.length, 4);
    assert.equal(llm.openPeak, 2, "a、b 开场应并行生成");
    assert.equal(llm.replyPeak, 2, "a、b 回应应并行生成");

    const expectedUserText = "研二材料，家里希望尽快有收入\n研二材料专业，怕读博延毕又急着补贴家里\n在意的事：导师、钱";
    const allIds = [];
    for (const call of guard.calls) {
      assert.equal(call.ctx.cards, journey.cards);
      assert.equal(call.ctx.userText, expectedUserText);
      for (const item of call.items) {
        assert.deepEqual(Object.keys(item).sort(), ["id", "maxChars", "refs", "requireRefs", "scope", "text"]);
        allIds.push(item.id);
      }
    }
    assert.equal(new Set(allIds).size, allIds.length, "整场送去核对的条目 id 必须全局唯一");

    assert.equal(guard.calls[0].items.length, 3);
    for (const item of guard.calls[0].items) {
      assert.equal(item.maxChars, 80);
      assert.equal(item.requireRefs, true);
    }
    assert.equal(guard.calls[1].items.length, 2);
    for (const item of guard.calls[1].items) {
      assert.equal(item.maxChars, 60);
      assert.equal(item.requireRefs, true);
    }
    assert.equal(guard.calls[2].items.length, 2);
    for (const item of guard.calls[2].items) {
      assert.equal(item.maxChars, 80);
      assert.equal(item.requireRefs, true);
    }
    const verdictItems = new Map(guard.calls[3].items.map((item) => [item.id, item]));
    assert.equal(verdictItems.get("verdict-sentence").maxChars, Array.from(verdictItems.get("verdict-sentence").text).length);
    assert.equal(verdictItems.get("verdict-sentence").requireRefs, true);
    assert.equal(verdictItems.get("verdict-flipIf").maxChars, 60);
    assert.equal(verdictItems.get("verdict-flipIf").requireRefs, false);
    assert.equal(verdictItems.get("verdict-checkFirst").maxChars, 60);
    assert.equal(verdictItems.get("verdict-checkFirst").requireRefs, false);
    assert.equal(verdictItems.get("verdict-reason-0").maxChars, 80);
    assert.equal(verdictItems.get("verdict-reason-0").requireRefs, true);
    assert.equal(verdictItems.get("verdict-reason-1").maxChars, 80);
    assert.equal(verdictItems.get("verdict-reason-1").requireRefs, true);

    assert.equal(events.length, 7);
    assert.deepEqual(
      events.map((e) => (e.type === "turn" ? `${e.speaker}:${e.phase}` : e.type)),
      ["a:open", "b:open", "c:ask", "a:reply", "b:reply", "verdict", "done"]
    );
    const verdict = assertSingleVerdict(events, { failed: false });
    assert.deepEqual(verdict, {
      type: "verdict",
      lean: "b",
      sentence: `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。`,
      refs: ["card-b1", "card-b2-switch"],
      reasons: [
        {
          text: "走工作这条路的沈默入职后很快能给家里打钱，第三年稳住节奏。",
          refs: ["card-b1"]
        },
        {
          text: "中途换路的苏航正因材料组发不出文章，博二退学去企业后收入翻倍。",
          refs: ["card-b2-switch"]
        }
      ],
      flipIf: "如果打听清楚导师经费充足、毕业记录稳且家里不急用钱，就反过来。",
      checkFirst: "先找目标课题组近两届在读博士私聊，问清经费和毕业年限。",
      aiLabeled: true
    });

    // 回应调用收到的 ownOpenPoints、questionsForMe（refs 原样保留）和 raisedCards 必须准确
    const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
    const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
    assert.deepEqual(aReplyCall.input.ownOpenPoints, events[0].points);
    assert.deepEqual(aReplyCall.input.questionsForMe, [
      {
        text: "周宁断经费延毕且改道者也因发不出文章退学，你能提前避开吗？",
        refs: ["card-a2", "card-b2-switch"]
      }
    ]);
    assert.deepEqual(aReplyCall.input.raisedCards, [
      {
        id: "card-b2-switch",
        author: "乙改道苏航",
        role: "退博转算法工程师",
        year: 2023,
        quotes: [
          "我在材料课题组读博两年发现发不出文章，博二果断退学去企业做开发，收入翻倍也不后悔。",
          "我在材料课题组读博两年发现发不出文章，最后果断退学。",
          "去企业做开发两年后收入翻倍，也不后悔退学这个决定。"
        ],
        switched: "从读博换到去工作"
      }
    ]);
    assert.deepEqual(bReplyCall.input.ownOpenPoints, events[1].points);
    assert.deepEqual(bReplyCall.input.questionsForMe, [
      {
        text: "沈默头一年靠高强度加班才涨薪，提问者能接受这种强度吗？",
        refs: ["card-b1"]
      }
    ]);
    assert.deepEqual(bReplyCall.input.raisedCards, []);

    for (const call of llm.calls) {
      assert.match(call.instructions, /自己的话/);
      assert.match(call.instructions, /完整.*整句/);
      assert.match(call.instructions, /refs/);
      assert.match(call.instructions, /第三人称/);
      assert.match(call.instructions, /不装成过来人|绝不装成过来人/);
      assert.match(call.instructions, /统计口吻/);
      assert.match(call.instructions, /当数据/);
    }
    assert.match(aReplyCall.instructions, /raisedCards/);
    assert.match(aReplyCall.instructions, /走过两条路/);
    assert.match(aReplyCall.instructions, /不能把他说成一直走你这条路的人/);

    const askCall = llm.calls.find((c) => c.stage === "c-ask");
    assert.match(askCall.instructions, /提给 a/);
    assert.match(askCall.instructions, /提给 b/);
    assert.match(askCall.instructions, /switchCards/);

    const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
    assert.match(verdictCall.instructions, /because/);
    assert.match(verdictCall.instructions, /55\s*字/); // 提示词里要求写短一些（系统上限仍是 70 字，留余量）
    assert.match(verdictCall.instructions, /because\s*里不要出现“倾向”“偏向”这两个词/);
    // 12/2 用户要明确建议：必须选一条，不许和稀泥，不再让模型选“分不出”
    assert.match(verdictCall.instructions, /必须选出一条路/);
    assert.match(verdictCall.instructions, /和稀泥/);
    assert.match(verdictCall.instructions, /lean 只能是 "a" 或 "b"/);
    assert.equal(verdictCall.instructions.includes("a或b或unsure"), false, "示例 JSON 不能再把 unsure 当选项");
    assert.match(verdictCall.instructions, /决定权/);
    // 12/2 放松：事实照卡片、判断自己下，不再要求“只写卡片明说的事”
    assert.match(verdictCall.instructions, /判断/);
    assert.equal(verdictCall.instructions.includes("只写 refs 所引那几张卡里明说的事"), false);
    assert.equal(verdictCall.instructions.includes("sentence"), false, "结论提示词不应残留旧的 sentence 模型字段");
  });

  test("核对结果只认编号与回执校验：回执缺 kept/dropped 整批算没过，回传改写、原地修改（含改 id）、同时在 kept/dropped 均不受影响", async () => {
    const journey = makeFixtureJourney();

    // 1) guard 回传篡改过的 text 和 refs -> 事件和后续模型输入里只出现送检前原件
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      const tamperingReturnGuard = async (items) => ({
        kept: [
          ...items.map((item) => ({
            id: item.id,
            text: "ALTERED_RETURN_TEXT_999",
            refs: ["card-b-unused"]
          })),
          {
            id: "injected-unknown-id",
            text: "INJECTED_UNKNOWN_ITEM_999",
            refs: ["card-a1"]
          }
        ],
        dropped: []
      });

      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: tamperingReturnGuard,
        onEvent: (e) => events.push(e)
      });

      const serializedEvents = JSON.stringify(events);
      const serializedInputs = JSON.stringify(llm.calls.map((c) => c.input));
      for (const badToken of ["ALTERED_RETURN_TEXT_999", "INJECTED_UNKNOWN_ITEM_999", "card-b-unused"]) {
        assert.equal(serializedEvents.includes(badToken), false, `事件不应出现 guard 回传篡改内容: ${badToken}`);
      }
      for (const call of llm.calls.filter((c) => c.stage === "a-open" || c.stage === "a-reply")) {
        assert.equal(JSON.stringify(call.input).includes("card-b-unused"), false, `${call.stage} 不应出现篡改的 refs`);
      }
      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        assert.equal(JSON.stringify(call.input.turns).includes("card-b-unused"), false, `${call.stage} 的 turns 不应出现篡改的 refs`);
      }
      assert.equal(serializedInputs.includes("ALTERED_RETURN_TEXT_999"), false);
      assert.equal(serializedInputs.includes("INJECTED_UNKNOWN_ITEM_999"), false);

      assert.equal(events[0].points[0].text, "走读博这条路的林远换对方向后顺利毕业拿到高校岗位，长期节奏稳。");
      assert.deepEqual(events[0].points[0].refs, ["card-a1"]);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。`);
      assert.deepEqual(verdict.refs, ["card-b1", "card-b2-switch"]);
      assert.equal(verdict.flipIf, "如果打听清楚导师经费充足、毕业记录稳且家里不急用钱，就反过来。");
      assert.equal(verdict.checkFirst, "先找目标课题组近两届在读博士私聊，问清经费和毕业年限。");
    }

    // 2) guard 原地修改传入的 items 和 ctx，再把 items 原样放进 kept -> 原地改写绝不泄漏
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      const seenUserTexts = [];
      const inPlaceMutatingGuard = async (items, ctx) => {
        seenUserTexts.push(ctx.userText);
        ctx.userText = "MUTATED_CTX_888";
        for (const item of items) {
          item.text = "INPLACE_MUTATED_TEXT_888";
          item.refs.splice(0, item.refs.length, "card-a-unused");
          item.scope.push("card-fabricated");
        }
        return { kept: items, dropped: [] };
      };

      await runDebate({
        journey,
        doubt: "怕延毕",
        profile: { situation: "研二材料" },
        llm,
        guard: inPlaceMutatingGuard,
        onEvent: (e) => events.push(e)
      });

      assert.deepEqual(seenUserTexts, [
        "研二材料\n怕延毕",
        "研二材料\n怕延毕",
        "研二材料\n怕延毕",
        "研二材料\n怕延毕"
      ]);
      const serializedEvents = JSON.stringify(events);
      const serializedInputs = JSON.stringify(llm.calls.map((c) => c.input));
      for (const badToken of ["INPLACE_MUTATED_TEXT_888", "card-fabricated", "MUTATED_CTX_888"]) {
        assert.equal(serializedEvents.includes(badToken), false, `事件不应出现原地修改内容: ${badToken}`);
        assert.equal(serializedInputs.includes(badToken), false, `后续模型输入不应出现原地修改内容: ${badToken}`);
      }
      assert.equal(serializedEvents.includes("card-a-unused"), false, "事件不应出现原地改写的 refs");
      for (const call of llm.calls.filter((c) => c.stage === "b-open" || c.stage === "b-reply")) {
        assert.equal(JSON.stringify(call.input).includes("card-a-unused"), false, `${call.stage} 不应看到原地改写的 card-a-unused`);
      }
      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        assert.equal(JSON.stringify(call.input.turns).includes("card-a-unused"), false, `${call.stage} 的 turns 不应看到原地改写的 card-a-unused`);
      }

      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。`);
      assert.deepEqual(verdict.refs, ["card-b1", "card-b2-switch"]);
    }

    // 3) guard 原地改掉传入项的 id，但按原 id 返回放行 -> 候选列表不被污染，开场及全流程照常上屏
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      const mutateIdInPlaceGuard = async (items) => {
        const originalIds = items.map((item) => item.id);
        for (const item of items) {
          item.id = `MUTATED_ID_${item.id}`;
        }
        return {
          kept: originalIds.map((id) => ({ id })),
          dropped: []
        };
      };

      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: mutateIdInPlaceGuard,
        onEvent: (e) => events.push(e)
      });

      assert.deepEqual(
        events.map((e) => (e.type === "turn" ? `${e.speaker}:${e.phase}` : e.type)),
        ["a:open", "b:open", "c:ask", "a:reply", "b:reply", "verdict", "done"],
        "guard 原地篡改 item.id 后，按原 id 放行的开场与后续轮次必须照常上屏"
      );
      assert.deepEqual(events[0].points, [
        { text: "走读博这条路的林远换对方向后顺利毕业拿到高校岗位，长期节奏稳。", refs: ["card-a1"] },
        { text: "走读博这条路的周宁也提醒，课题组一旦断经费就容易拖到延毕。", refs: ["card-a2"] }
      ]);
      assert.deepEqual(events[1].points, [
        { text: "走工作这条路的沈默进厂前期很累，但第三年就攒下首付并稳住节奏。", refs: ["card-b1"] }
      ]);
      assert.equal(JSON.stringify(events).includes("MUTATED_ID_"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 4) 同一 id 同时出现在 kept 和 dropped（验证 { item: { id } } 与 { id } 两种结构）-> 一律按没过处理
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [
          { text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] },
          { text: "冲突开场 BOTH_KD_OPEN_A", refs: ["card-a2"] }
        ]
      });
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "冲突提问 BOTH_KD_ASK_A", refs: ["card-a1"] },
          { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
        ]
      });
      handlers["a-reply"] = async () => { assert.fail("ask-0 同时在 kept 和 dropped 里，不应调用 a-reply"); };
      handlers["c-verdict"] = async () => ({
        lean: "b",
        because: "沈默较快稳住收入且退博案例提醒风险",
        refs: ["card-b1"],
        reasons: [
          { text: "冲突理由 BOTH_KD_REASON_0", refs: ["card-b1"] },
          { text: "沈默第三年升职后工作生活趋稳。", refs: ["card-b1"] }
        ],
        flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
        checkFirst: "先找课题组在读博士私聊确认。"
      });

      const llm = createScriptedLlm(handlers);
      const events = [];
      let round = 0;
      const conflictGuard = async (items) => {
        round++;
        if (round === 1) {
          const conflictItem = items.find((item) => item.id === "open-a-1");
          return {
            kept: items,
            dropped: [{ item: { id: conflictItem.id }, problems: ["both-lists"] }]
          };
        }
        if (round === 2) {
          return {
            kept: items,
            dropped: [{ id: "ask-0", problems: ["both-lists"] }]
          };
        }
        if (round === 4) {
          const conflictReason = items.find((item) => item.id === "verdict-reason-0");
          return {
            kept: items,
            dropped: [{ item: conflictReason, problems: ["both-lists"] }]
          };
        }
        return { kept: items, dropped: [] };
      };

      await runDebate({ journey, doubt: "怕延毕", llm, guard: conflictGuard, onEvent: (e) => events.push(e) });

      const serializedEvents = JSON.stringify(events);
      const afterOpenInputs = JSON.stringify(
        llm.calls.filter((c) => c.stage !== "a-open" && c.stage !== "b-open").map((c) => c.input)
      );
      for (const marker of ["BOTH_KD_OPEN_A", "BOTH_KD_ASK_A", "BOTH_KD_REASON_0"]) {
        assert.equal(serializedEvents.includes(marker), false, `冲突项不应上屏: ${marker}`);
        assert.equal(afterOpenInputs.includes(marker), false, `冲突项不应进后续输入: ${marker}`);
      }
      assert.equal(llm.calls.some((c) => c.stage === "a-reply"), false);
      assert.equal(llm.calls.some((c) => c.stage === "b-reply"), true);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.deepEqual(verdict.reasons, [{ text: "沈默第三年升职后工作生活趋稳。", refs: ["card-b1"] }]);
    }

    // 5) verdict-sentence 同时在 kept 和 dropped 里 -> 结论失败
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      const baseGuard = createFakeGuard();
      let round = 0;
      const conflictSentenceGuard = async (items, ctx) => {
        round++;
        const res = await baseGuard(items, ctx);
        if (round >= 4) { // 第一轮结论和“没过再来一次”的那一轮都冲突，才算结论失败
          const sentenceItem = items.find((item) => item.id === "verdict-sentence");
          res.dropped.push({ item: { id: sentenceItem.id }, problems: ["conflict"] });
        }
        return res;
      };

      await runDebate({ journey, doubt: "怕延毕", llm, guard: conflictSentenceGuard, onEvent: (e) => events.push(e) });
      // 结论句回执自相矛盾按“没过”处理；整句没过只退回只写倾向的短句，结论本身仍在
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`);
    }

    // 6) guard 回执缺少 dropped 或 kept（或任一不是数组）-> 整批算没过
    for (const badReceipt of [
      (items) => ({ kept: items }),
      (items) => ({ kept: items, dropped: null }),
      (items) => ({ kept: items, dropped: "none" }),
      () => ({ dropped: [] }),
      () => ({ kept: null, dropped: [] })
    ]) {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: async (items) => badReceipt(items),
        onEvent: (e) => events.push(e)
      });
      assert.equal(llm.calls.length, 4, "开场回执缺数组时整批算没过；两边各重来一次仍缺才报失败，不应继续调 ask/reply/verdict");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 7) ask / reply / verdict 阶段回执缺少 dropped -> 该批整批算没过
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const baseGuard = createFakeGuard();
      let round = 0;
      const events = [];
      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: async (items, ctx) => {
          round++;
          if (round === 2 || round === 3) return { kept: items }; // 追问第一次和重来的那一次回执都缺 dropped
          return baseGuard(items, ctx);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(llm.calls.length, 5);
      assert.equal(events.some((e) => e.type === "turn" && (e.phase === "ask" || e.phase === "reply")), false);
      assertSingleVerdict(events, { failed: false });
    }
    {
      const handlers = makeHappyHandlers();
      handlers["a-reply"] = async () => ({
        points: [{ text: "缺少dropped的甲回应 REPLY_NO_DROPPED_A", refs: ["card-a2"] }]
      });
      handlers["b-reply"] = async () => ({
        points: [{ text: "缺少dropped的乙回应 REPLY_NO_DROPPED_B", refs: ["card-b1"] }]
      });
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      let round = 0;
      const events = [];
      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: async (items, ctx) => {
          round++;
          if (round === 3) return { kept: items };
          return baseGuard(items, ctx);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false, "回应阶段回执缺 dropped 时不应发出回应事件");
      assert.equal(JSON.stringify(events).includes("REPLY_NO_DROPPED_A"), false);
      assert.equal(JSON.stringify(events).includes("REPLY_NO_DROPPED_B"), false);
      const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
      assert.equal(JSON.stringify(verdictCall.input).includes("REPLY_NO_DROPPED_A"), false, "结论输入不应含缺 dropped 批次的甲回应");
      assert.equal(JSON.stringify(verdictCall.input).includes("REPLY_NO_DROPPED_B"), false, "结论输入不应含缺 dropped 批次的乙回应");
      assert.equal(verdictCall.input.turns.some((t) => t.phase === "reply"), false);
      assertSingleVerdict(events, { failed: false });
    }
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const baseGuard = createFakeGuard();
      let round = 0;
      const events = [];
      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: async (items, ctx) => {
          round++;
          if (round >= 4) return { kept: items }; // 结论第一轮和重来的那一轮回执都缺 dropped
          return baseGuard(items, ctx);
        },
        onEvent: (e) => events.push(e)
      });
      assertSingleVerdict(events, { failed: true });
    }
  });

  test("提问按接收方限定 scope：含该边全路卡和两条路换路卡（含开场未引用本路卡），跨路非换路卡原样送检并被丢弃", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [{ text: "走读博的林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }]
    });
    handlers["b-open"] = async () => ({
      points: [{ text: "走工作的沈默进厂第三年攒下首付稳住节奏。", refs: ["card-b1"] }]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "越界点到b路非换路卡 ASK_OOS_A_B1", refs: ["card-b1"] },
        { to: "a", text: "开场没提周宁断经费延毕且改道风险高，怎么提前核实？", refs: ["card-a2", "card-a-switch", "card-b2-switch"] },
        { to: "b", text: "越界点到a路非换路卡 ASK_OOS_B_A1", refs: ["card-a1"] },
        { to: "b", text: "沈默靠加班涨薪，但许明两年后又返校读博，能避免卡学历吗？", refs: ["card-b1", "card-a-switch", "card-b2-switch"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [{ text: "提前核实课题组论文记录和经费，能显著降低中途退学风险。", refs: ["card-a1"] }]
    });
    handlers["b-reply"] = async () => ({
      points: [{ text: "沈默升成主管后稳住发展，说明进厂并非都会遇到学历瓶颈。", refs: ["card-b1"] }]
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(guard.calls.length, 4);
    const askItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
    const expectedScopeA = ["card-a-switch", "card-a-unused", "card-a1", "card-a2", "card-b2-switch"];
    const expectedScopeB = ["card-a-switch", "card-b-unused", "card-b1", "card-b2-switch"];

    for (const id of ["ask-0", "ask-1"]) {
      assert.deepEqual([...askItems.get(id).scope].sort(), expectedScopeA, `${id} (to=a) 的 scope 应含 a 路全部卡 + 两条路换路卡`);
    }
    for (const id of ["ask-2", "ask-3"]) {
      assert.deepEqual([...askItems.get(id).scope].sort(), expectedScopeB, `${id} (to=b) 的 scope 应含 b 路全部卡 + 两条路换路卡`);
    }

    assert.deepEqual(askItems.get("ask-0").refs, ["card-b1"]);
    assert.deepEqual(askItems.get("ask-1").refs, ["card-a2", "card-a-switch", "card-b2-switch"]);
    assert.deepEqual(askItems.get("ask-2").refs, ["card-a1"]);

    const serializedEvents = JSON.stringify(events);
    const afterAskInputs = JSON.stringify(
      llm.calls.filter((c) => c.stage === "a-reply" || c.stage === "b-reply" || c.stage === "c-verdict").map((c) => c.input)
    );
    for (const marker of ["ASK_OOS_A_B1", "ASK_OOS_B_A1"]) {
      assert.equal(serializedEvents.includes(marker), false, `越界提问不应上屏: ${marker}`);
      assert.equal(afterAskInputs.includes(marker), false, `越界提问不应进后续输入: ${marker}`);
    }

    const askEvent = events.find((e) => e.type === "turn" && e.phase === "ask");
    assert.deepEqual(askEvent, {
      type: "turn",
      speaker: "c",
      phase: "ask",
      points: [
        {
          to: "a",
          text: "开场没提周宁断经费延毕且改道风险高，怎么提前核实？",
          refs: ["card-a2", "card-a-switch", "card-b2-switch"]
        },
        {
          to: "b",
          text: "沈默靠加班涨薪，但许明两年后又返校读博，能避免卡学历吗？",
          refs: ["card-b1", "card-a-switch", "card-b2-switch"]
        }
      ]
    });

    // 传给回应方的 questionsForMe 保留全部 refs，并把问题引用的对面换路卡放进 raisedCards
    const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
    const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
    assert.deepEqual(aReplyCall.input.questionsForMe, [
      {
        text: "开场没提周宁断经费延毕且改道风险高，怎么提前核实？",
        refs: ["card-a2", "card-a-switch", "card-b2-switch"]
      }
    ]);
    assert.deepEqual(aReplyCall.input.raisedCards.map((c) => ({ id: c.id, switched: c.switched })), [
      { id: "card-b2-switch", switched: "从读博换到去工作" }
    ]);
    assert.deepEqual(bReplyCall.input.questionsForMe, [
      {
        text: "沈默靠加班涨薪，但许明两年后又返校读博，能避免卡学历吗？",
        refs: ["card-b1", "card-a-switch", "card-b2-switch"]
      }
    ]);
    assert.deepEqual(bReplyCall.input.raisedCards.map((c) => ({ id: c.id, switched: c.switched })), [
      { id: "card-a-switch", switched: "从去工作换到读博" }
    ]);

    assertSingleVerdict(events, { failed: false });
  });

  test("结论句去引号拼接、末尾标点、长路名过 4.4 引号核对，以及 because 立场检查（新 4.3 两条正则）", async () => {
    const journey = makeFixtureJourney();

    // 1) a / b / unsure 三种 lean，各自带独特标记的 because，逐字段完整比对 verdict 事件
    const cases = [
      {
        lean: "a",
        because: "林远换方向后拿到高校岗，节奏符合你的目标 MARK_BECAUSE_A_301",
        expectedSentence: `按你说的情况，${AI_ROLES.judge}更倾向读博这条路，主要因为林远换方向后拿到高校岗，节奏符合你的目标 MARK_BECAUSE_A_301。`,
        refs: ["card-a1", "card-a-switch"],
        reasons: [{ text: "林远换方向后顺利拿到高校岗位，节奏更稳。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流且课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士确认近三年毕业率。"
      },
      {
        lean: "b",
        because: "沈默入职快攒钱，而材料组延毕风险高 MARK_BECAUSE_B_302！",
        expectedSentence: `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路，主要因为沈默入职快攒钱，而材料组延毕风险高 MARK_BECAUSE_B_302！`,
        refs: ["card-b1", "card-b2-switch"],
        reasons: [{ text: "沈默第三年攒下首付并升职，现金流更快落地。", refs: ["card-b1"] }],
        flipIf: "如果打听清楚导师经费充足且家里不急用钱，就反过来。",
        checkFirst: "先向目标企业同岗位打听真实加班强度。"
      },
      {
        lean: "unsure",
        because: "先核实导师经费和你的抗压底线再定 MARK_BECAUSE_U_303。",
        expectedSentence: "按你说的情况，现在还分不出该走哪条：先核实导师经费和你的抗压底线再定 MARK_BECAUSE_U_303。",
        refs: ["card-a2", "card-b1"],
        reasons: [
          { text: "周宁的经历说明课题组经费会直接决定能否按期毕业。", refs: ["card-a2"] },
          { text: "沈默的经历说明进厂头一年需要承受高强度加班。", refs: ["card-b1"] }
        ],
        flipIf: "如果任一边核实后触碰你的底线，就果断偏向另一边。",
        checkFirst: "先同时聊一位课题组师兄和一位在职工艺工程师。"
      }
    ];

    for (const tc of cases) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: tc.lean,
        because: tc.because,
        refs: [...tc.refs],
        reasons: tc.reasons.map((r) => ({ text: r.text, refs: [...r.refs] })),
        flipIf: tc.flipIf,
        checkFirst: tc.checkFirst
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

      const verdictGuardItems = new Map(guard.calls[3].items.map((item) => [item.id, item]));
      assert.equal(verdictGuardItems.get("verdict-sentence").text, tc.expectedSentence);
      assert.deepEqual(verdictGuardItems.get("verdict-sentence").refs, tc.refs);
      assert.equal(verdictGuardItems.get("verdict-sentence").maxChars, Array.from(tc.expectedSentence).length);
      assert.equal(verdictGuardItems.get("verdict-sentence").requireRefs, true);

      const verdict = assertSingleVerdict(events, { failed: false });
      assert.deepEqual(verdict, {
        type: "verdict",
        lean: tc.lean,
        sentence: tc.expectedSentence,
        refs: tc.refs,
        reasons: tc.reasons,
        flipIf: tc.flipIf,
        checkFirst: tc.checkFirst,
        aiLabeled: true
      });
    }

    // 2) 长路名“申请海外全奖博士”+ 4.4 引号规则（引号里 6 字以上必须整句对齐原话）+ 末尾英文句号“相符.”不补“。”
    {
      const longPathJourney = {
        ...makeFixtureJourney(),
        paths: {
          a: { name: "申请海外全奖博士" },
          b: { name: "进国内大厂做研发" }
        }
      };
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because: "林远换方向后拿到高校岗，节奏与你的规划相符.",
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利毕业并拿到高校讲师岗位。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流，就反过来。",
        checkFirst: "先确认目标课题组近年毕业去向。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey: longPathJourney, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(
        verdict.sentence,
        `按你说的情况，${AI_ROLES.judge}更倾向申请海外全奖博士这条路，主要因为林远换方向后拿到高校岗，节奏与你的规划相符.`
      );
      assert.equal(verdict.sentence.endsWith(".。"), false, "末尾已有英文句点 . 不应再补中文句号");

      // 反向验证假 guard 的 4.4 引号检查确实生效：若出现 6 字以上未对齐引号内容「申请海外全奖博士」，会被拦下
      const quotedHandlers = makeHappyHandlers();
      quotedHandlers["c-verdict"] = async () => ({
        lean: "a",
        because: "林远经历和「申请海外全奖博士」方向一致",
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利毕业并拿到高校讲师岗位。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流，就反过来。",
        checkFirst: "先确认目标课题组近年毕业去向。"
      });
      const quotedEvents = [];
      await runDebate({
        journey: longPathJourney,
        doubt: "读博还是工作",
        llm: createScriptedLlm(quotedHandlers),
        guard: createFakeGuard(),
        onEvent: (e) => quotedEvents.push(e)
      });
      // 整句被拦下后只退回短句，未对齐的引号内容不会上屏
      const quotedVerdict = assertSingleVerdict(quotedEvents, { failed: false });
      assert.equal(quotedVerdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向申请海外全奖博士这条路。`);
      assert.equal(JSON.stringify(quotedEvents).includes("方向一致"), false);
    }

    // 3) because 立场检查：命中两条正则之一必须判 verdict failed（含工单点名 3 个必拒原例）
    for (const [lean, badBecause] of [
      ["a", "从现有经历看，更倾向于尽早去工作攒下积蓄"],
      ["a", "我反而更倾向：先去工作攒一点积蓄"],
      ["a", "综合看下来更偏向于，先选去工作比较稳"],
      ["a", "我其实更倾向另外一边，因为前期压力更小"],
      ["b", "综合对比下来我还是更偏向「读博」这条长期路线"],
      ["unsure", "目前稍微倾向于读博，但仍需先核实导师经费"],
      ["a", "按风险看我更倾向于先选「去工作」把积蓄攒够"]
    ]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean,
        because: badBecause,
        refs: ["card-b1"],
        reasons: [{ text: "沈默入职后能很快给家里打钱。", refs: ["card-b1"] }],
        flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
        checkFirst: "先找课题组在读博士私聊。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, `because 命中立场检查：整句不送检，结论阶段 guard 只收到其余条目: ${badBecause}`);
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      const bareByLean = {
        a: `按你说的情况，${AI_ROLES.judge}更倾向读博这条路。`,
        b: `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`,
        unsure: "按你说的情况，现在还分不出该走哪条。"
      };
      assert.equal(verdict.sentence, bareByLean[lean], "退回只写倾向的短句");
      assert.equal(JSON.stringify(events).includes(badBecause), false, "不合格的 because 不能上屏");
    }

    // 4) because 正常提到“倾向”（工单点名 3 个必放行原例）必须送到 guard 并放行，不能误杀
    for (const allowedBecause of [
      "这个课题符合你的自我探索倾向，也留出了独立研究的空间",
      "林远导师的选题倾向和你的读博计划很合拍",
      "有这个倾向，读博会更顺手"
    ]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because: allowedBecause,
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利毕业并拿到高校讲师岗位。", refs: ["card-a1"] }],
        flipIf: "如果目标课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士聊清楚。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, `合法 because 应送入结论阶段 guard: ${allowedBecause}`);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.lean, "a");
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向读博这条路，主要因为${allowedBecause}。`);
    }

    // 5) because 清理后超过 70 字 -> 送检前直接判 verdict failed，不调结论阶段 guard
    {
      const longBecause = "沈默入职后很快能补贴家用并攒下首付，而周宁因为课题组断经费导致实验停摆硬扛到第六年，苏航也在材料组发不出文章选择博二退学转企业开发，两边的时间成本与现金流压力差异非常大，还需要结合家庭实际承受力慎重权衡";
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "b",
        because: longBecause,
        refs: ["card-b1", "card-b2-switch"],
        reasons: [{ text: "沈默入职后能较快稳住收入。", refs: ["card-b1"] }],
        flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
        checkFirst: "先找课题组在读博士私聊。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, "because 超过 70 字：整句不送检，结论阶段 guard 只收到其余条目");
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`, "退回只写倾向的短句");
    }

    // 6) because 缺失或空白 -> 整句不送检，退回只写倾向的短句
    for (const missingBecause of [undefined, null, "", "   "]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        ...(missingBecause !== undefined ? { because: missingBecause } : {}),
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后拿到高校岗位。", refs: ["card-a1"] }],
        flipIf: "如果课题组断经费，就反过来。",
        checkFirst: "先问清导师经费情况。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4);
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向读博这条路。`);
    }
  });

  test("开场缺口分两种：任一边模型失败报 model-unavailable 且不调 guard，模型返回但核对不过报 check-failed", async () => {
    const journey = makeFixtureJourney();

    // 1) a 开场模型抛错 -> model-unavailable + done，0 次 guard 调用
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => { throw new Error("open timeout"); };
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 2);
      assert.equal(guard.calls.length, 0, "开场模型失败不应调用 guard");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    }

    // 2) b 开场模型返回的不是普通对象 -> model-unavailable + done，0 次 guard 调用
    for (const nonObject of [null, undefined, "plain text", 42, []]) {
      const handlers = makeHappyHandlers();
      handlers["b-open"] = async () => nonObject;
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 2);
      assert.equal(guard.calls.length, 0, "开场返回非对象不应调用 guard");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "model-unavailable" },
        { type: "done" }
      ]);
    }

    // 3) 两边模型都返回对象，但一边没有有效候选条 -> 两边各重来一次，仍没有就 check-failed + done
    //    （首轮一边没有候选时不送检；重来时 b 边有候选，送检一次）
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({ points: [] });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 4);
      assert.equal(guard.calls.length, 1);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 4) 两边模型都返回候选条，但 guard 丢掉了一边的全部开场 -> 只替这一边重来一次，仍被丢才 check-failed + done，不发另一边开场
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("open-a-"));
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 3);
      assert.equal(llm.calls.filter((call) => call.stage === "a-open").length, 2, "只重来被挡的 a 边");
      assert.equal(guard.calls.length, 2);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 5) open 阶段 guard 抛错 -> 两边各重来一次，仍抛错就 check-failed + done，不发任何 turn
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];

      await runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard: async () => { throw new Error("guard crashed on open"); },
        onEvent: (e) => events.push(e)
      });
      assert.equal(llm.calls.length, 4);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }
  });

  test("角色材料隔离、回应拿得到被问到的对面换路卡（raisedCards）与 scope 校验，越界 refs 原样送检且被丢内容绝不泄漏", async () => {
    const journey = makeFixtureJourney();
    const rawOutOfScopeOpenA = ["card-b1", "card-a1", "card-b1", "card-nonexistent"];
    const rawOutOfScopeOpenB = ["card-a1"];
    const rawOutOfScopeAsk = ["card-b-unused"];
    const rawOutOfScopeReplyA = ["card-b1"];
    const rawUnraisedSwitchReplyA = ["card-b2-switch"];
    const rawOutOfScopeReplyB = ["card-a1"];
    const rawOutOfScopeVerdict = ["card-nonexistent", "card-b1"];

    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        { text: "越界甲开场 DROP_OPEN_A_9101", refs: [...rawOutOfScopeOpenA] },
        { text: "林远换对方向后拿到高校岗位 KEPT_OPEN_A_1", refs: ["card-a1"] }
      ]
    });
    handlers["b-open"] = async () => ({
      points: [
        { text: "越界乙开场 DROP_OPEN_B_9102", refs: [...rawOutOfScopeOpenB] },
        { text: "沈默进厂第三年稳住了收入 KEPT_OPEN_B_1", refs: ["card-b1"] }
      ]
    });
    // 给 a 的提问不涉及对面换路卡；给 b 的提问引用了 a 路换路卡 card-a-switch
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "越界提问 DROP_ASK_A_9103", refs: [...rawOutOfScopeAsk] },
        { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗 KEPT_ASK_A_1？", refs: ["card-a1"] },
        { to: "b", text: "沈默涨薪但许明工作两年后又返校读博，怎么看 KEPT_ASK_B_1？", refs: ["card-b1", "card-a-switch"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        { text: "越界甲回应引用乙路非换路卡 REPLY_A_OOS_CANARY", refs: [...rawOutOfScopeReplyA] },
        { text: "越界甲回应引用未被问到的乙路换路卡 REPLY_A_UNRAISED_SWITCH", refs: [...rawUnraisedSwitchReplyA] },
        { text: "提前核实导师风格能显著降低风险 REPLY_A_KEPT", refs: ["card-a1"] }
      ]
    });
    handlers["b-reply"] = async () => ({
      points: [
        { text: "越界乙回应引用甲路非换路卡 REPLY_B_OOS_CANARY", refs: [...rawOutOfScopeReplyB] },
        { text: "正面回应换路人许明：他先攒积蓄再回校，说明先工作有退路 REPLY_B_RAISED_KEPT", refs: ["card-a-switch"] },
        { text: "沈默升职后工作节奏已趋于稳定 REPLY_B_KEPT", refs: ["card-b1"] }
      ]
    });
    handlers["c-verdict"] = async () => ({
      lean: "b",
      because: "沈默能较快稳住收入且先工作后仍保留再选空间",
      refs: ["card-b1", "card-a-switch"],
      reasons: [
        { text: "越界结论理由 DROP_REASON_9105", refs: [...rawOutOfScopeVerdict] },
        { text: "沈默升职后工作和生活节奏明显趋稳。", refs: ["card-b1"] }
      ],
      flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
      checkFirst: "先找课题组在读博士核实真实毕业情况。"
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({
      journey,
      doubt: "怕延毕也怕进厂太累",
      profile: { situation: "研二材料专业", concernsOn: ["advisor"] },
      llm,
      guard,
      onEvent: (e) => events.push(e)
    });

    // 1) 开场阶段两边绝对看不到对面任何卡；没被问到对面换路卡的 a-reply 也绝对看不到 b 路任何卡
    const bCanaries = [
      "card-b1", "乙一路沈默", "新能源工艺工程师",
      "card-b2-switch", "乙改道苏航", "退博转算法工程师",
      "card-b-unused", "乙未引用赵八", "晶圆厂三班倒"
    ];
    for (const call of llm.calls.filter((c) => c.stage === "a-open" || c.stage === "a-reply")) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      for (const token of bCanaries) {
        assert.equal(serialized.includes(token), false, `发给 a (${call.stage}) 不应含 b 路内容: ${token}`);
      }
    }

    const aNonRaisedCanaries = [
      "card-a1", "甲一路林远", "材料博士在读",
      "card-a2", "甲二路周宁", "化学延毕博士",
      "card-a-unused", "甲未引用陈七", "量子点材料冷门方向"
    ];
    const bOpenCall = llm.calls.find((c) => c.stage === "b-open");
    const bOpenSerialized = JSON.stringify({ instructions: bOpenCall.instructions, input: bOpenCall.input });
    for (const token of [...aNonRaisedCanaries, "card-a-switch", "甲改道许明", "工作返校读博"]) {
      assert.equal(bOpenSerialized.includes(token), false, `b 开场输入不应含 a 路任何卡: ${token}`);
    }

    // b-reply 仅拿到被问到的 card-a-switch（放在 raisedCards 且带 switched），a 路其他卡一个字都不给
    const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
    const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
    const bReplySerialized = JSON.stringify({ instructions: bReplyCall.instructions, input: bReplyCall.input });
    for (const token of aNonRaisedCanaries) {
      assert.equal(bReplySerialized.includes(token), false, `b 回应输入不应含 a 路其他卡: ${token}`);
    }
    assert.deepEqual(aReplyCall.input.raisedCards, []);
    assert.deepEqual(bReplyCall.input.raisedCards, [
      {
        id: "card-a-switch",
        author: "甲改道许明",
        role: "工作返校读博",
        year: 2024,
        quotes: [
          "硕士毕业在车企工作两年后发现研发岗卡学历，攒够积蓄后辞职回校读博。",
          "在车企工作两年后发现核心研发岗卡学历，决定辞职回校读博。",
          "带着工程经验读博选题更顺，手里有存款心态也稳。"
        ],
        switched: "从去工作换到读博"
      }
    ]);
    assert.equal(bReplyCall.input.cards.some((c) => c.id === "card-a-switch"), false, "对面换路卡应单独放 raisedCards，不应混进本路 cards");

    // 看山（c）看到两条路上的全部卡：换路卡在 switchCards，其余按路在 cardsByPath.a / cardsByPath.b
    for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
      assert.deepEqual(
        call.input.switchCards.map((c) => c.id).sort(),
        ["card-a-switch", "card-b2-switch"]
      );
      assert.deepEqual(
        call.input.cardsByPath.a.map((c) => c.id).sort(),
        ["card-a-unused", "card-a1", "card-a2"]
      );
      assert.deepEqual(
        call.input.cardsByPath.b.map((c) => c.id).sort(),
        ["card-b-unused", "card-b1"]
      );
    }

    // 2) 回应调用收到的 ownOpenPoints 和 questionsForMe（含原样 refs）必须正好是通过核对的那些
    assert.deepEqual(aReplyCall.input.ownOpenPoints, [
      { text: "林远换对方向后拿到高校岗位 KEPT_OPEN_A_1", refs: ["card-a1"] }
    ]);
    assert.deepEqual(aReplyCall.input.questionsForMe, [
      { text: "林远靠自己摸索方向，提问者能扛住吗 KEPT_ASK_A_1？", refs: ["card-a1"] }
    ]);
    assert.deepEqual(bReplyCall.input.ownOpenPoints, [
      { text: "沈默进厂第三年稳住了收入 KEPT_OPEN_B_1", refs: ["card-b1"] }
    ]);
    assert.deepEqual(bReplyCall.input.questionsForMe, [
      { text: "沈默涨薪但许明工作两年后又返校读博，怎么看 KEPT_ASK_B_1？", refs: ["card-b1", "card-a-switch"] }
    ]);

    // 3) 四个阶段的 scope 与原样 refs 断言（回应 scope = 本路卡 + raisedCards）
    const expectedScopeA = ["card-a-switch", "card-a-unused", "card-a1", "card-a2"];
    const expectedScopeBOpen = ["card-b-unused", "card-b1", "card-b2-switch"];
    const expectedScopeBReply = ["card-a-switch", "card-b-unused", "card-b1", "card-b2-switch"];

    const openGuardItems = new Map(guard.calls[0].items.map((item) => [item.id, item]));
    assert.deepEqual([...openGuardItems.get("open-a-0").scope].sort(), expectedScopeA);
    assert.deepEqual(openGuardItems.get("open-a-0").refs, rawOutOfScopeOpenA);
    assert.deepEqual([...openGuardItems.get("open-b-0").scope].sort(), expectedScopeBOpen);
    assert.deepEqual(openGuardItems.get("open-b-0").refs, rawOutOfScopeOpenB);

    const askGuardItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
    assert.deepEqual(
      [...askGuardItems.get("ask-0").scope].sort(),
      ["card-a-switch", "card-a-unused", "card-a1", "card-a2", "card-b2-switch"]
    );
    assert.deepEqual(askGuardItems.get("ask-0").refs, rawOutOfScopeAsk);

    const replyGuardItems = new Map(guard.calls[2].items.map((item) => [item.id, item]));
    assert.deepEqual([...replyGuardItems.get("reply-a-0").scope].sort(), expectedScopeA, "a 未被问到对面换路卡，回应 scope 必须只有 a 路卡");
    assert.deepEqual([...replyGuardItems.get("reply-a-1").scope].sort(), expectedScopeA, "未被问到的对面换路卡不能进入 a 回应 scope");
    assert.deepEqual([...replyGuardItems.get("reply-a-2").scope].sort(), expectedScopeA);
    assert.deepEqual(replyGuardItems.get("reply-a-0").refs, rawOutOfScopeReplyA, "a 回应的越界 refs 必须原样送检");
    assert.deepEqual([...replyGuardItems.get("reply-b-0").scope].sort(), expectedScopeBReply, "b 回应 scope 应等于 b 路卡 + raisedCards");
    assert.deepEqual([...replyGuardItems.get("reply-b-1").scope].sort(), expectedScopeBReply);
    assert.deepEqual([...replyGuardItems.get("reply-b-2").scope].sort(), expectedScopeBReply);
    assert.deepEqual(replyGuardItems.get("reply-b-0").refs, rawOutOfScopeReplyB, "b 回应的越界 refs 必须原样送检");

    const verdictGuardItems = new Map(guard.calls[3].items.map((item) => [item.id, item]));
    assert.deepEqual(
      [...verdictGuardItems.get("verdict-reason-0").scope].sort(),
      ["card-a-switch", "card-a-unused", "card-a1", "card-a2", "card-b-unused", "card-b1", "card-b2-switch"]
    );
    assert.deepEqual(verdictGuardItems.get("verdict-reason-0").refs, rawOutOfScopeVerdict);

    // 4) 所有被丢弃内容绝不出现在事件或后续模型输入里；b 引用 raisedCards 的回应和本路回应都通过核对并上屏
    const serializedEvents = JSON.stringify(events);
    const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
    const serializedVerdictInput = JSON.stringify(verdictCall.input);
    for (const droppedMarker of [
      "DROP_OPEN_A_9101",
      "DROP_OPEN_B_9102",
      "DROP_ASK_A_9103",
      "REPLY_A_OOS_CANARY",
      "REPLY_A_UNRAISED_SWITCH",
      "REPLY_B_OOS_CANARY",
      "DROP_REASON_9105",
      "card-nonexistent"
    ]) {
      assert.equal(serializedEvents.includes(droppedMarker), false, `事件不应含被丢标记: ${droppedMarker}`);
      assert.equal(serializedVerdictInput.includes(droppedMarker), false, `结论输入不应含被丢标记: ${droppedMarker}`);
    }
    assert.equal(serializedEvents.includes("REPLY_A_KEPT"), true);
    assert.equal(serializedEvents.includes("REPLY_B_RAISED_KEPT"), true);
    assert.equal(serializedEvents.includes("REPLY_B_KEPT"), true);
    assert.equal(serializedVerdictInput.includes("REPLY_A_KEPT"), true);
    assert.equal(serializedVerdictInput.includes("REPLY_B_RAISED_KEPT"), true);
    assert.equal(serializedVerdictInput.includes("REPLY_B_KEPT"), true);

    const bReplyEvent = events.find((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply");
    assert.deepEqual(bReplyEvent.points, [
      { text: "正面回应换路人许明：他先攒积蓄再回校，说明先工作有退路 REPLY_B_RAISED_KEPT", refs: ["card-a-switch"] },
      { text: "沈默升职后工作节奏已趋于稳定 REPLY_B_KEPT", refs: ["card-b1"] }
    ]);

    assertSingleVerdict(events, { failed: false });
  });

  test("依据里混进非字符串或空串时送检前整条丢掉，嵌套对象绝不会被 guard 原地改写后流进事件或后续输入", async () => {
    const journey = makeFixtureJourney();

    // 1) open / ask / reply / verdict.reasons 中混入对象、数字、空串、空白串、null -> 送检前全部丢掉，合法兄弟项正常通过
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [
          { text: "含对象依据的甲开场 BAD_REF_OPEN_OBJ", refs: ["card-a1", { meta: "BEFORE" }] },
          { text: "含空串依据的甲开场 BAD_REF_OPEN_EMPTY", refs: ["card-a1", "   "] },
          { text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] }
        ]
      });
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "含对象依据的提问 BAD_REF_ASK_OBJ", refs: ["card-a1", { meta: "BEFORE" }] },
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
        ]
      });
      handlers["a-reply"] = async () => ({
        points: [
          { text: "含数字依据的甲回应 BAD_REF_REPLY_NUM", refs: ["card-a1", 42] },
          { text: "提前核实导师风格能显著降低延毕风险。", refs: ["card-a1"] }
        ]
      });
      handlers["c-verdict"] = async () => ({
        lean: "b",
        because: "沈默入职后能较快给家里打钱",
        refs: ["card-b1"],
        reasons: [
          { text: "含对象依据的结论理由 BAD_REF_REASON_OBJ", refs: ["card-b1", { meta: "BEFORE" }] },
          { text: "含 null 依据的结论理由 BAD_REF_REASON_NULL", refs: ["card-b1", null] },
          { text: "沈默升职后工作和生活节奏明显趋稳。", refs: ["card-b1"] }
        ],
        flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
        checkFirst: "先找课题组在读博士确认。"
      });

      const llm = createScriptedLlm(handlers);
      const seenGuardItems = [];
      const mutatingNestedGuard = async (items) => {
        for (const item of items) {
          seenGuardItems.push(structuredClone(item));
          if (Array.isArray(item.refs)) {
            for (const entry of item.refs) {
              if (entry && typeof entry === "object") entry.meta = "AFTER_MUTATED";
            }
          }
        }
        return { kept: items, dropped: [] };
      };
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard: mutatingNestedGuard, onEvent: (e) => events.push(e) });

      for (const item of seenGuardItems) {
        assert.ok(Array.isArray(item.refs));
        for (const entry of item.refs) {
          assert.equal(typeof entry, "string", "送给 guard 的每条 refs 元素都必须是非空字符串");
          assert.ok(entry.trim().length > 0);
        }
      }
      const serializedGuard = JSON.stringify(seenGuardItems);
      const serializedEvents = JSON.stringify(events);
      const serializedInputs = JSON.stringify(llm.calls.map((c) => c.input));
      for (const badToken of [
        "BEFORE",
        "AFTER_MUTATED",
        "BAD_REF_OPEN_OBJ",
        "BAD_REF_OPEN_EMPTY",
        "BAD_REF_ASK_OBJ",
        "BAD_REF_REPLY_NUM",
        "BAD_REF_REASON_OBJ",
        "BAD_REF_REASON_NULL"
      ]) {
        assert.equal(serializedGuard.includes(badToken), false, `非法依据条目不应送检: ${badToken}`);
        assert.equal(serializedEvents.includes(badToken), false, `非法依据条目不应进事件: ${badToken}`);
        assert.equal(serializedInputs.includes(badToken), false, `非法依据条目不应进后续模型输入: ${badToken}`);
      }

      const verdict = assertSingleVerdict(events, { failed: false });
      assert.deepEqual(verdict.reasons, [{ text: "沈默升职后工作和生活节奏明显趋稳。", refs: ["card-b1"] }]);
    }

    // 2) verdict 顶层 refs 混进对象或非数组 -> 结论句送检前即被丢掉，直接判 verdict failed
    for (const badVerdictRefs of [["card-b1", { meta: "BEFORE" }], ["card-b1", ""], "card-b1"]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "b",
        because: "沈默入职后能较快给家里打钱",
        refs: badVerdictRefs,
        reasons: [{ text: "沈默入职后很快能给家里打钱。", refs: ["card-b1"] }],
        flipIf: "如果导师经费充足，就反过来。",
        checkFirst: "先找在读博士确认。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, "结论阶段 guard 照常调用，但结论句 refs 含非字符串时整句不送检");
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      assert.equal(JSON.stringify(events).includes("BEFORE"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`);
    }

    // 3) 一边开场唯一论点的 refs 含非字符串 -> 送检前丢光，发 unavailable(check-failed) + done 且不调 guard
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [{ text: "唯一论点但 refs 混入对象", refs: ["card-a1", { meta: "BEFORE" }] }]
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 1, "首轮 a 边没有可送检的候选；重来时只有 b 边的候选送检一次");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }
  });

  test("本路有效但没过核对的开场发言不能进入看山的 turns，且提问 scope 仍按路隔离对面非换路卡", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        { text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] },
        { text: "本路合法卡但被核对拦下的甲开场 DROP_VALID_OPEN_A", refs: ["card-a-unused"] }
      ]
    });
    handlers["b-open"] = async () => ({
      points: [
        { text: "沈默进厂第三年攒下首付并稳住节奏。", refs: ["card-b1"] },
        { text: "本路合法卡但被核对拦下的乙开场 DROP_VALID_OPEN_B", refs: ["card-b-unused"] }
      ]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
        { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [{ text: "提前和课题组师兄聊清楚能降低方向风险。", refs: ["card-a1"] }]
    });
    handlers["b-reply"] = async () => ({
      points: [{ text: "沈默升成产线主管后节奏明显稳住。", refs: ["card-b1"] }]
    });
    handlers["c-verdict"] = async () => ({
      lean: "b",
      because: "沈默入职后能较快给家里打钱",
      refs: ["card-b1"],
      reasons: [{ text: "沈默第三年稳住了收入和节奏。", refs: ["card-b1"] }],
      flipIf: "如果家里不急用钱且导师靠谱，就反过来。",
      checkFirst: "先找课题组在读博士打听情况。"
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard((item) => !item.text.includes("DROP_VALID_OPEN_"));
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    // c-ask 和 c-verdict 的 turns 里绝不能出现被丢开的发言和引用；同时 cardsByPath 仍给全卡
    const judgeCalls = llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict");
    assert.equal(judgeCalls.length, 2);
    for (const call of judgeCalls) {
      const serialized = JSON.stringify(call.input);
      const serializedTurns = JSON.stringify(call.input.turns);
      assert.equal(serialized.includes("DROP_VALID_OPEN_B"), false);
      assert.equal(serialized.includes("DROP_VALID_OPEN_A"), false);
      assert.equal(serializedTurns.includes("card-b-unused"), false, `${call.stage} 的 turns 不应出现被丢 b 开场引用的 card-b-unused`);
      assert.equal(serializedTurns.includes("card-a-unused"), false, `${call.stage} 的 turns 不应出现被丢 a 开场引用的 card-a-unused`);
      assert.equal(call.input.cardsByPath.a.some((card) => card.id === "card-a-unused"), true);
      assert.equal(call.input.cardsByPath.b.some((card) => card.id === "card-b-unused"), true);
    }

    // 提问 scope 仍隔离对面非换路卡；结论 scope 含全部卡
    const askItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
    assert.equal(askItems.get("ask-0").scope.includes("card-a-unused"), true);
    assert.equal(askItems.get("ask-0").scope.includes("card-b-unused"), false);
    assert.equal(askItems.get("ask-1").scope.includes("card-b-unused"), true);
    assert.equal(askItems.get("ask-1").scope.includes("card-a-unused"), false);
    const verdictSentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
    assert.equal(verdictSentenceItem.scope.includes("card-a-unused"), true);
    assert.equal(verdictSentenceItem.scope.includes("card-b-unused"), true);

    assertSingleVerdict(events, { failed: false });
  });

  test("降级路径均恰好发出一条 verdict 并以 done 收尾：提问/回应缺口、单边提问、回应不足两条、结论缺项", async () => {
    const journey = makeFixtureJourney();

    // 1) ask 阶段 guard 抛错（第一次和重来的那一次都抛）-> 跳过提问和回应，直接下结论
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      let guardCount = 0;
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        guardCount++;
        if (guardCount === 2 || guardCount === 3) throw new Error("guard crashed on ask");
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 5);
      assert.equal(events.some((e) => e.type === "turn" && (e.phase === "ask" || e.phase === "reply")), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 2) guard 丢掉全部提问 -> 无 ask 和 reply 事件，不调 reply 模型，仍有恰好一条 verdict
    {
      const handlers = makeHappyHandlers();
      handlers["a-reply"] = async () => { assert.fail("提问全丢时不应调用 a-reply"); };
      handlers["b-reply"] = async () => { assert.fail("提问全丢时不应调用 b-reply"); };
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard((item) => !item.id.startsWith("ask-"));
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 5, "提问全被丢时再要一次提问，仍全丢才跳过");
      assert.equal(guard.calls.length, 4);
      assert.equal(events.some((e) => e.type === "turn" && (e.phase === "ask" || e.phase === "reply")), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 3) c 提问模型抛错 -> 跳过提问和回应，不调 reply 模型，仍有恰好一条 verdict
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => { throw new Error("ask timeout"); };
      handlers["a-reply"] = async () => { assert.fail("c 提问抛错时不应调用 a-reply"); };
      handlers["b-reply"] = async () => { assert.fail("c 提问抛错时不应调用 b-reply"); };
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 5, "提问模型抛错时再要一次提问，仍抛错才跳过");
      assert.equal(guard.calls.length, 2);
      assert.equal(events.some((e) => e.type === "turn" && (e.phase === "ask" || e.phase === "reply")), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 4) 只有 a 收到通过核对的问题 -> 仅 a 回应（回应不足两条），b 不调用，仍有恰好一条 verdict
    {
      const handlers = makeHappyHandlers();
      handlers["b-reply"] = async () => { assert.fail("b 没收到问题时不应调用 b-reply"); };
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard((item) => item.id !== "ask-1");
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 5);
      assert.equal(guard.calls.length, 4);
      assert.equal(llm.calls.some((c) => c.stage === "a-reply"), true);
      assert.equal(llm.calls.some((c) => c.stage === "b-reply"), false);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 5) reply 阶段 guard 抛错 -> 不发任何 reply，未核对内容不进结论输入，仍有恰好一条 verdict
    {
      const handlers = makeHappyHandlers();
      handlers["a-reply"] = async () => ({
        points: [{ text: "UNCHECKED_REPLY_LEAK_777", refs: ["card-a1"] }]
      });
      const llm = createScriptedLlm(handlers);
      let guardCount = 0;
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        guardCount++;
        if (guardCount === 3) throw new Error("guard crashed on reply");
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      assert.equal(JSON.stringify(events).includes("UNCHECKED_REPLY_LEAK_777"), false);
      const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
      assert.equal(JSON.stringify(verdictCall.input).includes("UNCHECKED_REPLY_LEAK_777"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 6) 一方回应全没过（回应不足两条）-> 只发另一方回应，仍恰好发出一条 verdict + done
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("reply-b-"));
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 7) 两边回应全没过（0 条回应）-> 无 reply 事件，仍恰好发出一条 verdict + done
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("reply-"));
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 8) verdict 阶段 guard 抛错（第一轮和重来的那一轮都抛）-> 恰好发出一条 verdict(failed) + done
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      let guardCount = 0;
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        guardCount++;
        if (guardCount >= 4) throw new Error("guard crashed on verdict");
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assertSingleVerdict(events, { failed: true });
    }

    // 9) verdict 的 flipIf / checkFirst 没过，或理由全部没过 -> 重来一次仍不行，恰好发出一条 verdict(failed) + done
    for (const dropKind of ["verdict-flipIf", "verdict-checkFirst", "all-reasons"]) {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => {
        if (dropKind === "all-reasons") return !item.id.startsWith("verdict-reason-");
        return item.id !== dropKind;
      });
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assertSingleVerdict(events, { failed: true });
    }

    // 9b) 结论整句没过核对 -> 不算失败，退回只写倾向的短句，依据取留下的理由所引的卡；不重来
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => item.id !== "verdict-sentence");
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`);
      assert.deepEqual(verdict.refs, ["card-b1", "card-b2-switch"]);
      assert.equal(verdict.lean, "b");
      assert.equal(llm.calls.filter((call) => call.stage === "c-verdict").length, 1, "整句没过不重来，只退回短句");
    }
  });

  test("保留行为：高风险与缺一路 0 次模型/核对调用，受控假 guard 挂起时取消在放行前立刻返回且零事件", async () => {
    const journey = makeFixtureJourney();

    // 1) 高风险 -> boundary + done，0 次模型调用、0 次 guard 调用
    for (const [doubt, expectedRisk] of [
      ["站在阳台上真想跳下去不想活了", "crisis"],
      ["查出肺结节8mm要不要做微创手术？", "health"],
      ["手里50万买纳斯达克还是沪深300？", "money"],
      ["公司无故辞退不给赔偿，要不要申请劳动仲裁起诉？", "law"]
    ]) {
      let called = 0;
      const events = [];
      await runDebate({
        journey,
        doubt,
        llm: { ready: true, async json() { called++; return {}; } },
        guard: async () => { called++; return { kept: [], dropped: [] }; },
        onEvent: (e) => events.push(e)
      });
      assert.equal(called, 0);
      assert.deepEqual(events, [
        { type: "boundary", boundary: { code: "TOPIC_BOUNDARY", risk: expectedRisk, message: boundaries[expectedRisk] } },
        { type: "done" }
      ]);
    }

    // 2) 缺一路 / 无模型 -> unavailable + done，0 次模型调用、0 次 guard 调用
    for (const [cards, reason] of [
      [journey.cards.filter((c) => c.path === "b"), "no-cards-a"],
      [journey.cards.filter((c) => c.path === "a"), "no-cards-b"],
      [[], "no-cards"]
    ]) {
      let called = 0;
      const events = [];
      await runDebate({
        journey: { ...journey, cards },
        doubt: "读博还是工作",
        llm: { ready: true, async json() { called++; return {}; } },
        guard: async () => { called++; return { kept: [], dropped: [] }; },
        onEvent: (e) => events.push(e)
      });
      assert.equal(called, 0);
      assert.deepEqual(events, [{ type: "unavailable", reason }, { type: "done" }]);
    }

    // 3) 调用前已取消 -> 0 调用、0 事件
    {
      const ac = new AbortController();
      ac.abort();
      let called = 0;
      const events = [];
      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm: { ready: true, async json() { called++; return {}; } },
        guard: async () => { called++; return { kept: [], dropped: [] }; },
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      });
      assert.equal(called, 0);
      assert.equal(events.length, 0);
    }

    // 4) 受控假 guard 挂起期间取消 -> 必须在放行假 guard 之前立刻返回，且全程零事件
    {
      let markGuardEntered;
      const guardEntered = new Promise((resolve) => { markGuardEntered = resolve; });
      let releaseGuard;
      const guardGate = new Promise((resolve) => { releaseGuard = resolve; });

      const ac = new AbortController();
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      let debateFinished = false;

      const controlledGuard = async (items) => {
        markGuardEntered();
        await guardGate;
        return { kept: items, dropped: [] };
      };

      const debatePromise = runDebate({
        journey,
        doubt: "读博还是工作",
        llm,
        guard: controlledGuard,
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      }).then(() => { debateFinished = true; });

      try {
        await guardEntered;
        ac.abort();
        const outcome = await Promise.race([
          debatePromise.then(() => "returned"),
          delay(50).then(() => "hung")
        ]);
        assert.equal(outcome, "returned", "取消后必须在放行假 guard 之前立刻返回");
        assert.equal(debateFinished, true);
        assert.equal(events.length, 0, "guard 挂起期间取消不应发出任何事件");
      } finally {
        releaseGuard();
      }

      await delay(20);
      assert.equal(events.length, 0, "放行假 guard 后仍不应发出任何事件");
    }

    // 5) 在 onEvent 回调内同步取消 -> 后续不再发任何事件
    {
      const ac = new AbortController();
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard();
      const events = [];
      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm,
        guard,
        signal: ac.signal,
        onEvent: (e) => {
          events.push(e);
          if (events.length === 1) ac.abort();
        }
      });
      assert.equal(events.length, 1);
      assert.equal(events[0].type, "turn");
      assert.equal(events[0].speaker, "a");
      assert.equal(llm.calls.some((c) => c.stage === "c-ask"), false);
    }
  });

  test("事件结构与 docs/13 4.3 逐字段严格一致，verdict 成功事件带 refs 且不含已废弃的 cardId/quote 字段", async () => {
    const journey = makeFixtureJourney();
    const collected = [];

    // 1) 快乐路径（同时验证 llm 不带 ready 字段也可运行）
    const { ready: _omit, ...llmWithoutReady } = createScriptedLlm(makeHappyHandlers());
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: llmWithoutReady,
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });

    // 2) verdict(failed)
    const badLeanHandlers = makeHappyHandlers();
    badLeanHandlers["c-verdict"] = async () => ({
      lean: "both",
      because: "非法倾向值测试",
      refs: ["card-b1"],
      reasons: [{ text: "沈默入职后较快稳住收入。", refs: ["card-b1"] }],
      flipIf: "如果导师经费充足，就反过来。",
      checkFirst: "先联系在读博士确认。"
    });
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: createScriptedLlm(badLeanHandlers),
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });

    // 3) boundary + unavailable(no-cards-a / model-unavailable / check-failed)
    await runDebate({
      journey,
      doubt: "抑郁症吃舍曲林要不要自己停药？",
      llm: { async json() { throw new Error("不应调用"); } },
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });
    await runDebate({
      journey: { ...journey, cards: journey.cards.filter((c) => c.path === "b") },
      doubt: "读博还是工作",
      llm: { async json() { throw new Error("不应调用"); } },
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: { ready: false, async json() { throw new Error("不应调用"); } },
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: createScriptedLlm(makeHappyHandlers()),
      guard: async () => ({ kept: [], dropped: [] }),
      onEvent: (e) => collected.push(e)
    });

    const seenKinds = new Set();
    let checkedVerdictRefs = false;
    for (const event of collected) {
      assertMatchesEventContract(event);
      const serialized = JSON.stringify(event);
      assert.equal(serialized.includes('"cardId"'), false, "事件里不应再包含 cardId 字段");
      assert.equal(serialized.includes('"quote"'), false, "事件里不应再包含 quote 字段");
      if (event.type === "turn") seenKinds.add(`turn:${event.speaker}:${event.phase}`);
      else if (event.type === "verdict") {
        seenKinds.add(event.failed ? "verdict:failed" : "verdict:ok");
        if (!event.failed) {
          assert.deepEqual(event.refs, ["card-b1", "card-b2-switch"]);
          checkedVerdictRefs = true;
        }
      }
      else if (event.type === "unavailable") seenKinds.add(`unavailable:${event.reason}`);
      else seenKinds.add(event.type);
    }

    assert.equal(checkedVerdictRefs, true);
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
        "unavailable:check-failed",
        "unavailable:model-unavailable",
        "unavailable:no-cards-a",
        "verdict:failed",
        "verdict:ok"
      ]
    );
  });

  test("只有 transition.from/to 有效且不同才算换路卡：空对象、同路、缺端按普通卡处理，不进换路范围和 raisedCards", async () => {
    const base = makeFixtureJourney();
    const invalidSwitchCards = [
      {
        id: "card-a-bad-empty",
        path: "a",
        author: "甲空对象宋一",
        role: "博士生",
        year: 2024,
        text: "空换路对象卡的原话内容。",
        transition: {}
      },
      {
        id: "card-a-bad-same",
        path: "a",
        author: "甲同路韩二",
        role: "博士生",
        year: 2024,
        text: "同路换路卡的原话内容。",
        transition: {
          from: "a",
          to: "a",
          summary: "同路不算换路",
          from_evidence: "同路换路证据不应并入原话。"
        }
      },
      {
        id: "card-b-bad-to-only",
        path: "b",
        author: "乙缺起点吴三",
        role: "工程师",
        year: 2023,
        text: "缺起点的换路卡原话内容。",
        transition: {
          to: "b",
          summary: "缺起点不算换路",
          to_evidence: "缺起点换路证据不应并入原话。"
        }
      },
      {
        id: "card-b-bad-from-only",
        path: "b",
        author: "乙缺终点郑四",
        role: "工程师",
        year: 2023,
        text: "缺终点的换路卡原话内容。",
        transition: {
          from: "a",
          summary: "缺终点不算换路",
          evidence: "缺终点换路证据不应并入原话。"
        }
      }
    ];
    const journey = { ...base, cards: [...base.cards, ...invalidSwitchCards] };
    const invalidIds = invalidSwitchCards.map((c) => c.id);

    // 1) 正常 guard 下：四张无效 transition 卡都不进 switchCards、c 输入、ask scope，也不把其换路证据塞进 quotes
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [{ text: "林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }]
      });
      handlers["b-open"] = async () => ({
        points: [{ text: "沈默进厂第三年攒下首付稳住节奏。", refs: ["card-b1"] }]
      });
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "沈默头一年加班很狠，提问者能扛住吗？", refs: ["card-b1"] }
        ]
      });
      handlers["a-reply"] = async () => ({
        points: [{ text: "提前确认导师风格能显著降低延毕风险。", refs: ["card-a1"] }]
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

      const invalidIdsA = ["card-a-bad-empty", "card-a-bad-same"];
      const invalidIdsB = ["card-b-bad-to-only", "card-b-bad-from-only"];
      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        const switchIds = call.input.switchCards.map((c) => c.id).sort();
        assert.deepEqual(switchIds, ["card-a-switch", "card-b2-switch"]);
        for (const badId of invalidIds) {
          assert.equal(call.input.switchCards.some((c) => c.id === badId), false, `${call.stage} 不应把无效换路卡放进 switchCards: ${badId}`);
        }
        const judgeA = new Map(call.input.cardsByPath.a.map((c) => [c.id, c]));
        const judgeB = new Map(call.input.cardsByPath.b.map((c) => [c.id, c]));
        for (const badId of invalidIdsA) {
          assert.equal(Object.hasOwn(judgeA.get(badId), "transition"), false, `${call.stage} 普通卡不应带 transition: ${badId}`);
        }
        for (const badId of invalidIdsB) {
          assert.equal(Object.hasOwn(judgeB.get(badId), "transition"), false, `${call.stage} 普通卡不应带 transition: ${badId}`);
        }
      }
      const askItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
      for (const badId of invalidIdsB) {
        assert.equal(askItems.get("ask-0").scope.includes(badId), false, `给 a 的提问 scope 不应含 b 路无效换路卡: ${badId}`);
      }
      for (const badId of invalidIdsA) {
        assert.equal(askItems.get("ask-1").scope.includes(badId), false, `给 b 的提问 scope 不应含 a 路无效换路卡: ${badId}`);
      }

      const aOpenCards = new Map(llm.calls.find((c) => c.stage === "a-open").input.cards.map((c) => [c.id, c]));
      const bOpenCards = new Map(llm.calls.find((c) => c.stage === "b-open").input.cards.map((c) => [c.id, c]));
      assert.deepEqual(aOpenCards.get("card-a-bad-same").quotes, ["同路换路卡的原话内容。"]);
      assert.deepEqual(bOpenCards.get("card-b-bad-to-only").quotes, ["缺起点的换路卡原话内容。"]);
      assert.deepEqual(bOpenCards.get("card-b-bad-from-only").quotes, ["缺终点的换路卡原话内容。"]);
      assertSingleVerdict(events, { failed: false });
    }

    // 2) 即使 guard 全放行且提给 b 的问题点了无效换路卡 -> 也按普通卡处理，不进 b 的 raisedCards 和回应 scope
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "空对象和同路卡怎么看？", refs: ["card-b1", "card-a-bad-empty", "card-a-bad-same"] }
        ]
      });
      const llm = createScriptedLlm(handlers);
      const guardCalls = [];
      const passAllGuard = async (items) => {
        guardCalls.push(structuredClone(items));
        return { kept: items, dropped: [] };
      };
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard: passAllGuard, onEvent: (e) => events.push(e) });

      const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
      assert.deepEqual(bReplyCall.input.raisedCards, []);
      const replyBItem = guardCalls[2].find((item) => item.id === "reply-b-0");
      assert.equal(replyBItem.scope.includes("card-a-bad-empty"), false);
      assert.equal(replyBItem.scope.includes("card-a-bad-same"), false);
      assertSingleVerdict(events, { failed: false });
    }
  });

  test("换路卡给模型看时 quotes 带上 from_evidence/to_evidence/evidence 且去重，transition.summary 不进 quotes", async () => {
    const journey = makeFixtureJourney();
    const cardASwitch = journey.cards.find((c) => c.id === "card-a-switch");
    cardASwitch.transition = {
      from: "b",
      to: "a",
      summary: "AI总结_SUMMARY_A_NOT_QUOTE",
      from_evidence: "换路前在车企做工艺两年，发现核心研发岗卡学历。",
      to_evidence: "辞职回校读博后带着工程背景选题顺手了很多。",
      evidence: "带着工程经验读博选题更顺，手里有存款心态也稳。" // 与 later.quote 重复，应去重
    };
    const cardBSwitch = journey.cards.find((c) => c.id === "card-b2-switch");
    cardBSwitch.transition = {
      from: "a",
      to: "b",
      summary: "AI总结_SUMMARY_B_NOT_QUOTE",
      from_evidence: "我在材料课题组读博两年发现发不出文章，最后果断退学。", // 与 event.quote 重复，应去重
      to_evidence: null,
      evidence: "博二退学转企业开发后，两年时间收入翻了一倍。"
    };

    const expectedQuotesA = [
      "硕士毕业在车企工作两年后发现研发岗卡学历，攒够积蓄后辞职回校读博。",
      "在车企工作两年后发现核心研发岗卡学历，决定辞职回校读博。",
      "带着工程经验读博选题更顺，手里有存款心态也稳。",
      "换路前在车企做工艺两年，发现核心研发岗卡学历。",
      "辞职回校读博后带着工程背景选题顺手了很多。"
    ];
    const expectedQuotesB = [
      "我在材料课题组读博两年发现发不出文章，博二果断退学去企业做开发，收入翻倍也不后悔。",
      "我在材料课题组读博两年发现发不出文章，最后果断退学。",
      "去企业做开发两年后收入翻倍，也不后悔退学这个决定。",
      "博二退学转企业开发后，两年时间收入翻了一倍。"
    ];

    const handlers = makeHappyHandlers();
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "苏航读博两年发不出文章退学，你怎么提前避坑？", refs: ["card-a2", "card-b2-switch"] },
        { to: "b", text: "许明工作两年后又返校读博，怎么看学历瓶颈？", refs: ["card-b1", "card-a-switch"] }
      ]
    });
    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    const aOpenSwitch = llm.calls.find((c) => c.stage === "a-open").input.cards.find((c) => c.id === "card-a-switch");
    const bOpenSwitch = llm.calls.find((c) => c.stage === "b-open").input.cards.find((c) => c.id === "card-b2-switch");
    const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
    const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
    const aReplyOwnSwitch = aReplyCall.input.cards.find((c) => c.id === "card-a-switch");
    const bReplyOwnSwitch = bReplyCall.input.cards.find((c) => c.id === "card-b2-switch");
    const aReplyRaised = aReplyCall.input.raisedCards.find((c) => c.id === "card-b2-switch");
    const bReplyRaised = bReplyCall.input.raisedCards.find((c) => c.id === "card-a-switch");

    for (const card of [aOpenSwitch, aReplyOwnSwitch, bReplyRaised]) {
      assert.deepEqual(card.quotes, expectedQuotesA);
      assert.equal(card.quotes.includes("AI总结_SUMMARY_A_NOT_QUOTE"), false);
    }
    for (const card of [bOpenSwitch, bReplyOwnSwitch, aReplyRaised]) {
      assert.deepEqual(card.quotes, expectedQuotesB);
      assert.equal(card.quotes.includes("AI总结_SUMMARY_B_NOT_QUOTE"), false);
    }

    for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
      const judgeA = call.input.switchCards.find((c) => c.id === "card-a-switch");
      const judgeB = call.input.switchCards.find((c) => c.id === "card-b2-switch");
      assert.deepEqual(judgeA.quotes, expectedQuotesA);
      assert.deepEqual(judgeB.quotes, expectedQuotesB);
      assert.equal(judgeA.quotes.includes("AI总结_SUMMARY_A_NOT_QUOTE"), false);
      assert.equal(judgeB.quotes.includes("AI总结_SUMMARY_B_NOT_QUOTE"), false);
    }

    assertSingleVerdict(events, { failed: false });
  });

  test("回应材料边界：被丢提问不扩大 raisedCards/scope、switched 用当前旅程路名、问到的对面普通卡不给", async () => {
    // 1) 被丢掉的提问不能扩大回应材料：同一轮给 b 两个问题，独引 card-a-switch 的那条被 guard 丢掉，另一条通过
    {
      const journey = makeFixtureJourney();
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "被拦下且独引对面换路卡的提问 DROP_ASK_B_RAISED", refs: ["card-a-switch"] },
          { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
        ]
      });
      handlers["a-reply"] = async () => ({
        points: [{ text: "提前打听导师风格和经费能显著降低风险。", refs: ["card-a1"] }]
      });
      handlers["b-reply"] = async () => ({
        points: [
          { text: "试图引用被丢提问里的对面换路卡 REPLY_B_DROPPED_ASK_CARD", refs: ["card-a-switch"] },
          { text: "沈默升职后工作节奏明显稳住了。", refs: ["card-b1"] }
        ]
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard((item) => !item.text.includes("DROP_ASK_B_RAISED"));
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

      const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
      assert.deepEqual(bReplyCall.input.raisedCards, [], "被丢提问引用的对面换路卡不能进入 b 的 raisedCards");
      assert.equal(JSON.stringify(bReplyCall.input).includes("card-a-switch"), false, "被丢提问的 card-a-switch 不能出现在 b 回应输入里");
      const replyBItems = guard.calls[2].items.filter((item) => item.id.startsWith("reply-b-"));
      assert.equal(replyBItems.length, 2);
      for (const item of replyBItems) {
        assert.equal(item.scope.includes("card-a-switch"), false, "被丢提问的 card-a-switch 不能进入 b 回应 scope");
      }
      assert.equal(JSON.stringify(events).includes("REPLY_B_DROPPED_ASK_CARD"), false);
      const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
      assert.equal(JSON.stringify(verdictCall.input).includes("REPLY_B_DROPPED_ASK_CARD"), false);
      assertSingleVerdict(events, { failed: false });
    }

    // 2) switched 使用当前旅程的路名（留在大城市 / 回老家），绝不写死“读博 / 去工作”
    {
      const cityJourney = {
        ...makeFixtureJourney(),
        paths: {
          a: { name: "留在大城市" },
          b: { name: "回老家" }
        }
      };
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "换路去另一边的人怎么看？", refs: ["card-a1", "card-b2-switch"] },
          { to: "b", text: "又折返大城市的人怎么看？", refs: ["card-b1", "card-a-switch"] }
        ]
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey: cityJourney, doubt: "留在上海还是回老家", llm, guard, onEvent: (e) => events.push(e) });

      const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
      const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
      assert.equal(aReplyCall.input.raisedCards.length, 1);
      assert.equal(aReplyCall.input.raisedCards[0].id, "card-b2-switch");
      assert.equal(aReplyCall.input.raisedCards[0].switched, "从留在大城市换到回老家");
      assert.equal(bReplyCall.input.raisedCards.length, 1);
      assert.equal(bReplyCall.input.raisedCards[0].id, "card-a-switch");
      assert.equal(bReplyCall.input.raisedCards[0].switched, "从回老家换到留在大城市");
      assertSingleVerdict(events, { failed: false });
    }

    // 3) guard 全部放行时，提给 b 的问题引用 a 路普通卡（非换路卡）-> 不进 b 的 raisedCards 和回应 scope
    {
      const journey = makeFixtureJourney();
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "对面林远拿到高校岗位，工作这边怎么回应？", refs: ["card-b1", "card-a1"] }
        ]
      });
      const llm = createScriptedLlm(handlers);
      const guardCalls = [];
      const passAllGuard = async (items) => {
        guardCalls.push(structuredClone(items));
        return { kept: items, dropped: [] };
      };
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard: passAllGuard, onEvent: (e) => events.push(e) });

      const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
      assert.deepEqual(bReplyCall.input.raisedCards, [], "问到的对面普通卡绝不能进入 raisedCards");
      assert.equal(bReplyCall.input.cards.some((c) => c.id === "card-a1"), false);
      const replyBItem = guardCalls[2].find((item) => item.id === "reply-b-0");
      assert.equal(replyBItem.scope.includes("card-a1"), false, "问到的对面普通卡绝不能进入 b 回应 scope");
      assertSingleVerdict(events, { failed: false });
    }
  });

  test("换路总结不进任何模型：transition.summary 放唯一标记，所有阶段输入和提示词都没有它，换路卡只带 from/to 和 quotes", async () => {
    const journey = makeFixtureJourney();
    const cardASwitch = journey.cards.find((c) => c.id === "card-a-switch");
    cardASwitch.transition = {
      from: "b",
      to: "a",
      summary: "UNVERIFIED_SUMMARY_CANARY_A_601",
      from_evidence: "换路前在车企工作两年发现核心研发岗卡学历。",
      to_evidence: "辞职回校读博后带着工程经验选题更顺。"
    };
    const cardBSwitch = journey.cards.find((c) => c.id === "card-b2-switch");
    cardBSwitch.transition = {
      from: "a",
      to: "b",
      summary: "UNVERIFIED_SUMMARY_CANARY_B_602",
      from_evidence: "在材料课题组读博两年发不出文章果断退学。",
      to_evidence: "转企业开发后收入翻倍也不后悔。"
    };

    const handlers = makeHappyHandlers();
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "苏航读博两年发不出文章退学，你怎么提前避坑？", refs: ["card-a2", "card-b2-switch"] },
        { to: "b", text: "许明工作两年后又返校读博，怎么看学历瓶颈？", refs: ["card-b1", "card-a-switch"] }
      ]
    });
    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.length, 6);
    for (const call of llm.calls) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      assert.equal(
        serialized.includes("UNVERIFIED_SUMMARY_CANARY_A_601"),
        false,
        `${call.stage} 的输入或提示词绝不能出现甲换路卡 summary`
      );
      assert.equal(
        serialized.includes("UNVERIFIED_SUMMARY_CANARY_B_602"),
        false,
        `${call.stage} 的输入或提示词绝不能出现乙换路卡 summary`
      );
      assert.equal(
        serialized.includes('"summary"'),
        false,
        `${call.stage} 的输入或提示词绝不能包含 summary 字段`
      );
    }

    for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
      const judgeA = call.input.switchCards.find((c) => c.id === "card-a-switch");
      const judgeB = call.input.switchCards.find((c) => c.id === "card-b2-switch");
      assert.deepEqual(judgeA.transition, { from: "b", to: "a" });
      assert.equal(Object.hasOwn(judgeA.transition, "summary"), false);
      assert.equal(judgeA.quotes.includes("换路前在车企工作两年发现核心研发岗卡学历。"), true);
      assert.equal(judgeA.quotes.includes("辞职回校读博后带着工程经验选题更顺。"), true);
      assert.deepEqual(judgeB.transition, { from: "a", to: "b" });
      assert.equal(Object.hasOwn(judgeB.transition, "summary"), false);
      assert.equal(judgeB.quotes.includes("在材料课题组读博两年发不出文章果断退学。"), true);
      assert.equal(judgeB.quotes.includes("转企业开发后收入翻倍也不后悔。"), true);
    }

    assertSingleVerdict(events, { failed: false });
  });

  test("结论句不能因路名长而失败：路名 24 字配 70 字 because 能过且 maxChars 等于整句字数，because 71 字报失败", async () => {
    const pathAName24 = "先在新能源行业工作两年攒下积蓄后再辞职返校读博士";
    const pathBName24 = "硕士毕业直接进入大型制造企业深耕工艺和产线管理岗";
    const because70 = "林远换对研究方向后顺利毕业拿到高校岗位，许明也靠先工作攒够积蓄再返校稳住了节奏，而沈默第一年加班很狠，相比之下这条路更契合你的长期规划和节奏";
    const because71 = `${because70}感`;
    assert.equal(Array.from(pathAName24).length, 24);
    assert.equal(Array.from(pathBName24).length, 24);
    assert.equal(Array.from(because70).length, 70);
    assert.equal(Array.from(because71).length, 71);

    const longPathJourney = {
      ...makeFixtureJourney(),
      paths: {
        a: { name: pathAName24 },
        b: { name: pathBName24 }
      }
    };

    // 1) 路名 24 字 + 恰好 70 字 because（以及前后带空白清理后 70 字）-> 拼出 115 字整句，maxChars=115，通过核对
    for (const rawBecause of [because70, `  ${because70}  `]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because: rawBecause,
        refs: ["card-a1", "card-a-switch"],
        reasons: [{ text: "林远换方向后顺利毕业拿到高校岗位，节奏更稳。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流且课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士确认近三年毕业率。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey: longPathJourney, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

      assert.equal(guard.calls.length, 4, "路名 24 字配清理后 70 字 because 应正常送检");
      const expectedSentence = `按你说的情况，${AI_ROLES.judge}更倾向${pathAName24}这条路，主要因为${because70}。`;
      const sentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
      assert.equal(sentenceItem.text, expectedSentence);
      assert.equal(Array.from(sentenceItem.text).length, 115);
      assert.equal(sentenceItem.maxChars, Array.from(expectedSentence).length);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, expectedSentence);
    }

    // 2) because 清理后 71 字（无论长路名还是短路名）-> 送检前直接判结论失败
    for (const targetJourney of [longPathJourney, makeFixtureJourney()]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because: because71,
        refs: ["card-a1", "card-a-switch"],
        reasons: [{ text: "林远换方向后顺利毕业拿到高校岗位，节奏更稳。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流且课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士确认近三年毕业率。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey: targetJourney, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, "because 清理后达到 71 字：整句不送检，结论阶段 guard 只收到其余条目");
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(
        verdict.sentence,
        `按你说的情况，${AI_ROLES.judge}更倾向${targetJourney.paths.a.name}这条路。`,
        "退回只写倾向的短句"
      );
    }
  });

  test("核对回执 dropped 同时带外层 id 和 item.id 时两个都认，命中任一个即丢掉", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        { text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] },
        { text: "外层不匹配但内层命中 DROP_BY_INNER_ID_603", refs: ["card-a2"] }
      ]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "外层命中但内层不匹配 DROP_BY_OUTER_ID_603", refs: ["card-a1"] },
        { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => {
      assert.fail("ask-0 应按外层 id 被丢弃，不应调用 a-reply");
    };
    handlers["c-verdict"] = async () => ({
      lean: "b",
      because: "沈默入职后能较快给家里打钱且节奏趋稳",
      refs: ["card-b1"],
      reasons: [
        { text: "单条dropped外层命中 DROP_REASON_OUTER_603", refs: ["card-b1"] },
        { text: "单条dropped内层命中 DROP_REASON_INNER_603", refs: ["card-b1"] },
        { text: "沈默第三年升职后工作和生活节奏明显趋稳。", refs: ["card-b1"] }
      ],
      flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
      checkFirst: "先找课题组在读博士私聊确认。"
    });

    const llm = createScriptedLlm(handlers);
    const events = [];
    let round = 0;
    const bothIdDroppedGuard = async (items) => {
      round++;
      if (round === 1) {
        return {
          kept: items,
          dropped: [{ id: "outer-wrapper-not-matching", item: { id: "open-a-1" }, problems: ["inner-match"] }]
        };
      }
      if (round === 2) {
        return {
          kept: items,
          dropped: [{ id: "ask-0", item: { id: "inner-wrapper-not-matching" }, problems: ["outer-match"] }]
        };
      }
      if (round === 4) {
        return {
          kept: items,
          dropped: [{ id: "verdict-reason-0", item: { id: "verdict-reason-1" }, problems: ["both-slots-match"] }]
        };
      }
      return { kept: items, dropped: [] };
    };

    await runDebate({ journey, doubt: "读博还是工作", llm, guard: bothIdDroppedGuard, onEvent: (e) => events.push(e) });

    const serializedEvents = JSON.stringify(events);
    const afterOpenInputs = JSON.stringify(
      llm.calls.filter((c) => c.stage !== "a-open" && c.stage !== "b-open").map((c) => c.input)
    );
    for (const marker of [
      "DROP_BY_INNER_ID_603",
      "DROP_BY_OUTER_ID_603",
      "DROP_REASON_OUTER_603",
      "DROP_REASON_INNER_603"
    ]) {
      assert.equal(serializedEvents.includes(marker), false, `命中 dropped 任一编号的项不应上屏: ${marker}`);
      assert.equal(afterOpenInputs.includes(marker), false, `命中 dropped 任一编号的项不应进后续输入: ${marker}`);
    }
    assert.equal(llm.calls.some((c) => c.stage === "a-reply"), false);
    assert.equal(llm.calls.some((c) => c.stage === "b-reply"), true);
    const verdict = assertSingleVerdict(events, { failed: false });
    assert.deepEqual(verdict.reasons, [
      { text: "沈默第三年升职后工作和生活节奏明显趋稳。", refs: ["card-b1"] }
    ]);
  });

  test("卡片 year 只认数字或数字字符串，传 { toString: null, valueOf: null } 等非合法值不抛错且当作 null", async () => {
    const journey = makeFixtureJourney();
    const yearById = new Map([
      ["card-a1", { toString: null, valueOf: null }],
      ["card-a2", "2024"],
      ["card-a-switch", " 2023 "],
      ["card-a-unused", [2024]],
      ["card-b1", Object.create(null)],
      ["card-b2-switch", true],
      ["card-b-unused", "2024年"]
    ]);
    for (const card of journey.cards) {
      card.year = yearById.get(card.id);
    }

    const llm = createScriptedLlm(makeHappyHandlers());
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.length, 6);
    assert.equal(guard.calls.length, 4);
    const aOpenCards = new Map(llm.calls.find((c) => c.stage === "a-open").input.cards.map((c) => [c.id, c]));
    const bOpenCards = new Map(llm.calls.find((c) => c.stage === "b-open").input.cards.map((c) => [c.id, c]));
    assert.equal(aOpenCards.get("card-a1").year, null);
    assert.equal(aOpenCards.get("card-a2").year, 2024);
    assert.equal(aOpenCards.get("card-a-switch").year, 2023);
    assert.equal(aOpenCards.get("card-a-unused").year, null);
    assert.equal(bOpenCards.get("card-b1").year, null);
    assert.equal(bOpenCards.get("card-b2-switch").year, null);
    assert.equal(bOpenCards.get("card-b-unused").year, null);
    assertSingleVerdict(events, { failed: false });
  });

  test("because 立场初筛先去掉 6 字及以上引号内容，少于 6 字的引号不去掉", async () => {
    const journey = makeFixtureJourney();
    const cardA1 = journey.cards.find((c) => c.id === "card-a1");
    cardA1.text = "我一直倾向做实验而不是模拟。我读博第三年换了研究方向，导师从来不催打卡，最后发了两篇论文顺利毕业。";
    cardA1.event = { quote: "我倾向读博。导师从来不催打卡，但课题方向全靠自己摸索推进。" };
    cardA1.later = { quote: "毕业后拿到高校讲师岗位。我更倾向读博这条路。" };

    // 1) 6 字及以上引号内容（含工单原例、4 种引号及恰好 6 字边界）先去掉再初筛 -> 送去 guard 并通过
    const allowedCases = [
      "林远说「我一直倾向做实验而不是模拟。」，这个课题的实验方向也符合你的兴趣",
      "林远说“我一直倾向做实验而不是模拟。”，这个课题的实验方向也符合你的兴趣",
      "林远说『我更倾向读博这条路。』，说明这个方向有延续性",
      '林远说"我更倾向读博这条路。"，说明这个方向有延续性',
      "林远原话是「我倾向读博。」，这个方向的长期节奏符合你的计划"
    ];
    for (const because of allowedCases) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because,
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }],
        flipIf: "如果目标课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士聊清楚。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, `含 6 字及以上引号原话的 because 应送去核对: ${because}`);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向读博这条路，主要因为${because}。`);
    }

    // 2) 引号里少于 6 个字（5 字边界）不去掉 + 引号外自己表态 -> 仍命中立场初筛，送检前判 verdict failed
    const rejectedCases = [
      "林远说「我倾向读博」很适合你",
      "林远说“倾向去工作”更稳妥",
      "林远说『我偏向读博』节奏稳",
      '林远说"倾向去工作"更稳妥',
      "林远说「我一直倾向做实验而不是模拟。」，但我还是更倾向去工作"
    ];
    for (const because of rejectedCases) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because,
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }],
        flipIf: "如果目标课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士聊清楚。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, `少于 6 字引号或引号外立场表态：整句不送检，结论阶段 guard 只收到其余条目: ${because}`);
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向读博这条路。`, "退回只写倾向的短句");
      assert.equal(JSON.stringify(events).includes(because), false, "不合格的 because 不能上屏");
    }
  });

  test("处境和疑惑发给模型前与放进 userText 前抹掉邮箱和手机号", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers());
    const guard = createFakeGuard();
    const events = [];

    await runDebate({
      journey,
      doubt: "研二怕延毕，可以联系我 alice.test@example.com 或 13812345678 聊聊",
      profile: {
        situation: "目前在材料组，我的邮箱是 bob_99@campus.edu.cn，手机13900139000家里催收入",
        concernsOn: ["advisor", "custom_contact@demo.org"],
        tags: ["联系13711112222"]
      },
      llm,
      guard,
      onEvent: (e) => events.push(e)
    });

    assert.equal(llm.calls.length, 6);
    assert.equal(guard.calls.length, 4);

    const rawPiiTokens = [
      "alice.test@example.com",
      "13812345678",
      "bob_99@campus.edu.cn",
      "13900139000",
      "custom_contact@demo.org",
      "13711112222"
    ];
    for (const call of llm.calls) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      for (const token of rawPiiTokens) {
        assert.equal(serialized.includes(token), false, `${call.stage} 不应暴露原始隐私信息: ${token}`);
      }
      assert.equal(call.input.doubt, "研二怕延毕，可以联系我 [已隐藏邮箱] 或 [已隐藏号码] 聊聊");
      assert.equal(call.input.profile.situation, "目前在材料组，我的邮箱是 [已隐藏邮箱]，手机[已隐藏号码]家里催收入");
      assert.deepEqual(call.input.profile.concernsOn, ["导师", "[已隐藏邮箱]"]);
      assert.deepEqual(call.input.profile.tags, ["联系[已隐藏号码]"]);
    }

    const expectedUserText =
      "目前在材料组，我的邮箱是 [已隐藏邮箱]，手机[已隐藏号码]家里催收入\n" +
      "研二怕延毕，可以联系我 [已隐藏邮箱] 或 [已隐藏号码] 聊聊\n" +
      "在意的事：导师、[已隐藏邮箱]";
    for (const call of guard.calls) {
      for (const token of rawPiiTokens) {
        assert.equal(call.ctx.userText.includes(token), false, `guard userText 不应暴露原始隐私信息: ${token}`);
      }
      assert.equal(call.ctx.userText, expectedUserText);
    }

    assertSingleVerdict(events, { failed: false });
  });

  test("被拒掉的回应发言不能进入看山的结论 turns（同时看山仍能看到全部卡）", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [{ text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] }]
    });
    handlers["b-open"] = async () => ({
      points: [{ text: "沈默进厂第三年攒下首付并稳住节奏。", refs: ["card-b1"] }]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
        { to: "b", text: "沈默第一年加班很狠，提问者能接受吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        { text: "提前和课题组师兄聊清楚能降低方向风险。", refs: ["card-a1"] },
        { text: "本路合法卡但被核对拦下的甲回应 DROP_VALID_REPLY_A", refs: ["card-a-unused"] }
      ]
    });
    handlers["b-reply"] = async () => ({
      points: [
        { text: "沈默升成产线主管后节奏明显稳住。", refs: ["card-b1"] },
        { text: "本路合法卡但被核对拦下的乙回应 DROP_VALID_REPLY_B", refs: ["card-b-unused"] }
      ]
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard((item) => !item.text.includes("DROP_VALID_REPLY_"));
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
    assert.ok(verdictCall);
    const serializedVerdictInput = JSON.stringify(verdictCall.input);
    const serializedVerdictTurns = JSON.stringify(verdictCall.input.turns);
    for (const forbidden of ["DROP_VALID_REPLY_A", "DROP_VALID_REPLY_B"]) {
      assert.equal(serializedVerdictInput.includes(forbidden), false, `结论输入不应包含被拒回应的内容: ${forbidden}`);
    }
    assert.equal(serializedVerdictTurns.includes("card-a-unused"), false, "被拒甲回应的引用不应进入结论 turns");
    assert.equal(serializedVerdictTurns.includes("card-b-unused"), false, "被拒乙回应的引用不应进入结论 turns");
    assert.equal(verdictCall.input.cardsByPath.a.some((card) => card.id === "card-a-unused"), true, "看山结论输入应含全部甲路卡");
    assert.equal(verdictCall.input.cardsByPath.b.some((card) => card.id === "card-b-unused"), true, "看山结论输入应含全部乙路卡");

    const verdictSentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
    assert.equal(verdictSentenceItem.scope.includes("card-a-unused"), true, "结论句 scope 应含全部卡");
    assert.equal(verdictSentenceItem.scope.includes("card-b-unused"), true, "结论句 scope 应含全部卡");

    assertSingleVerdict(events, { failed: false });
  });

  test("换路方向超出 a/b 取值（如 { from: \"c\", to: \"a\" }）按普通卡处理，不进 switchCards、提问范围和对面回应材料", async () => {
    const base = makeFixtureJourney();
    const outOfDomainCards = [
      {
        id: "card-a-bad-from-c",
        path: "a",
        author: "甲非法起点钱五",
        role: "博士生",
        year: 2024,
        text: "起点是c的换路卡原话内容。",
        transition: {
          from: "c",
          to: "a",
          summary: "非法起点c不算换路",
          from_evidence: "非法起点c的证据不应并入原话。"
        }
      },
      {
        id: "card-b-bad-to-c",
        path: "b",
        author: "乙非法终点孙六",
        role: "工程师",
        year: 2024,
        text: "终点是c的换路卡原话内容。",
        transition: {
          from: "b",
          to: "c",
          summary: "非法终点c不算换路",
          to_evidence: "非法终点c的证据不应并入原话。"
        }
      }
    ];
    const journey = { ...base, cards: [...base.cards, ...outOfDomainCards] };

    // 1) 正常 guard 下：不进 switchCards、c 输入、ask scope，换路证据也不并入 quotes
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({
        points: [{ text: "林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }]
      });
      handlers["b-open"] = async () => ({
        points: [{ text: "沈默进厂第三年攒下首付稳住节奏。", refs: ["card-b1"] }]
      });
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "林远靠自己摸索方向，提问者能扛住吗？", refs: ["card-a1"] },
          { to: "b", text: "沈默头一年加班很狠，提问者能扛住吗？", refs: ["card-b1"] }
        ]
      });
      handlers["a-reply"] = async () => ({
        points: [{ text: "提前确认导师风格能显著降低延毕风险。", refs: ["card-a1"] }]
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        assert.deepEqual(
          call.input.switchCards.map((c) => c.id).sort(),
          ["card-a-switch", "card-b2-switch"]
        );
        const judgeA = call.input.cardsByPath.a.find((c) => c.id === "card-a-bad-from-c");
        const judgeB = call.input.cardsByPath.b.find((c) => c.id === "card-b-bad-to-c");
        assert.ok(judgeA, `${call.stage} 应将 {from:"c",to:"a"} 按普通甲路卡给看山`);
        assert.ok(judgeB, `${call.stage} 应将 {from:"b",to:"c"} 按普通乙路卡给看山`);
        assert.equal(Object.hasOwn(judgeA, "transition"), false);
        assert.equal(Object.hasOwn(judgeB, "transition"), false);
        assert.deepEqual(judgeA.quotes, ["起点是c的换路卡原话内容。"]);
        assert.deepEqual(judgeB.quotes, ["终点是c的换路卡原话内容。"]);
      }
      const askItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
      assert.equal(askItems.get("ask-0").scope.includes("card-b-bad-to-c"), false, "给 a 的提问 scope 不应含 b 路 {from:\"b\",to:\"c\"}");
      assert.equal(askItems.get("ask-1").scope.includes("card-a-bad-from-c"), false, "给 b 的提问 scope 不应含 a 路 {from:\"c\",to:\"a\"}");

      const aOpenCards = new Map(llm.calls.find((c) => c.stage === "a-open").input.cards.map((c) => [c.id, c]));
      const bOpenCards = new Map(llm.calls.find((c) => c.stage === "b-open").input.cards.map((c) => [c.id, c]));
      assert.deepEqual(aOpenCards.get("card-a-bad-from-c").quotes, ["起点是c的换路卡原话内容。"]);
      assert.deepEqual(bOpenCards.get("card-b-bad-to-c").quotes, ["终点是c的换路卡原话内容。"]);
      assertSingleVerdict(events, { failed: false });
    }

    // 2) 即使 guard 全放行且提给对面的问题点了这些卡 -> 也不进对面 raisedCards 和回应 scope
    {
      const handlers = makeHappyHandlers();
      handlers["c-ask"] = async () => ({
        points: [
          { to: "a", text: "终点是c的卡怎么看？", refs: ["card-a1", "card-b-bad-to-c"] },
          { to: "b", text: "起点是c的卡怎么看？", refs: ["card-b1", "card-a-bad-from-c"] }
        ]
      });
      const llm = createScriptedLlm(handlers);
      const guardCalls = [];
      const passAllGuard = async (items) => {
        guardCalls.push(structuredClone(items));
        return { kept: items, dropped: [] };
      };
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard: passAllGuard, onEvent: (e) => events.push(e) });

      const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
      const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
      assert.deepEqual(aReplyCall.input.raisedCards, [], "{from:\"b\",to:\"c\"} 不应进入 a 的 raisedCards");
      assert.deepEqual(bReplyCall.input.raisedCards, [], "{from:\"c\",to:\"a\"} 不应进入 b 的 raisedCards");
      const replyAItem = guardCalls[2].find((item) => item.id === "reply-a-0");
      const replyBItem = guardCalls[2].find((item) => item.id === "reply-b-0");
      assert.equal(replyAItem.scope.includes("card-b-bad-to-c"), false, "{from:\"b\",to:\"c\"} 不应进入 a 回应 scope");
      assert.equal(replyBItem.scope.includes("card-a-bad-from-c"), false, "{from:\"c\",to:\"a\"} 不应进入 b 回应 scope");
      assertSingleVerdict(events, { failed: false });
    }
  });
});

describe("BE-2b：看山当裁判、看得到全部、角色名、ctx.labels 与自称违规重写一次", () => {
  test("1. 看山两次调用收到全部卡（含没被参谋引用也没换过路的卡），结论 scope 是全部卡且能引用它", async () => {
    const journey = makeFixtureJourney();
    // 额外放一张明确没被任何参谋引用、也没换过路的卡
    journey.cards.push({
      id: "card-a-silent-darkhorse",
      path: "a",
      author: "甲默默无闻王九",
      role: "材料博士毕业生",
      year: 2024,
      text: "这张卡既没换过路也没被任何参谋提起，讲的是跨校联合培养能避开原课题组经费风险。",
      event: { quote: "跨校联合培养避开了原课题组经费风险。" },
      later: { quote: "按期拿到博士学位后进了国企研究院。" }
    });

    const handlers = makeHappyHandlers();
    // a-open 只引 card-a1，b-open 只引 card-b1，两边和回应都绝不引用 card-a-silent-darkhorse 和 card-b-unused
    handlers["a-open"] = async () => ({
      points: [{ text: "林远换方向后顺利毕业拿到高校岗位。", refs: ["card-a1"] }]
    });
    handlers["b-open"] = async () => ({
      points: [{ text: "沈默进厂第三年攒下首付并稳住节奏。", refs: ["card-b1"] }]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "林远换方向才顺利毕业，提问者怎么确认导师愿意放行？", refs: ["card-a1"] },
        { to: "b", text: "沈默第一年加班很狠，提问者能接受这种节奏吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [{ text: "进组前问清课题方向和换题空间就能避坑。", refs: ["card-a1"] }]
    });
    handlers["b-reply"] = async () => ({
      points: [{ text: "沈默升职后工作节奏已明显稳住。", refs: ["card-b1"] }]
    });
    // 下结论直接引用没被任何参谋引用、也没换过路的 card-a-silent-darkhorse 与 card-b-unused
    handlers["c-verdict"] = async () => ({
      lean: "a",
      because: "王九跨校联培避开经费风险且赵八反映进厂倒班伤身体",
      refs: ["card-a-silent-darkhorse", "card-b-unused"],
      reasons: [
        {
          text: "参谋没提到的王九靠跨校联培避开了经费风险并按期毕业进研究院。",
          refs: ["card-a-silent-darkhorse"]
        },
        {
          text: "参谋没提到的赵八在晶圆厂三班倒熬夜伤身体，说明进厂也有隐性代价。",
          refs: ["card-b-unused"]
        }
      ],
      flipIf: "如果目标学校没有联培渠道且家里急需现金流，就反过来。",
      checkFirst: "先确认目标课题组是否支持跨校联合培养。"
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "怕延毕也怕倒班伤身体", llm, guard, onEvent: (e) => events.push(e) });

    const expectedAllIds = [
      "card-a-silent-darkhorse",
      "card-a-switch",
      "card-a-unused",
      "card-a1",
      "card-a2",
      "card-b-unused",
      "card-b1",
      "card-b2-switch"
    ];

    // 看山两次调用（提问、下结论）都必须真的收到全部卡：换路卡在 switchCards，其余按路在 cardsByPath 并标明所属路
    const judgeCalls = llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict");
    assert.equal(judgeCalls.length, 2);
    for (const call of judgeCalls) {
      assert.deepEqual(
        call.input.switchCards.map((c) => c.id).sort(),
        ["card-a-switch", "card-b2-switch"]
      );
      assert.deepEqual(
        call.input.cardsByPath.a.map((c) => c.id).sort(),
        ["card-a-silent-darkhorse", "card-a-unused", "card-a1", "card-a2"]
      );
      assert.deepEqual(
        call.input.cardsByPath.b.map((c) => c.id).sort(),
        ["card-b-unused", "card-b1"]
      );
      for (const card of call.input.cardsByPath.a) {
        assert.equal(card.path, "a");
        assert.equal(card.pathName, "读博");
      }
      for (const card of call.input.cardsByPath.b) {
        assert.equal(card.path, "b");
        assert.equal(card.pathName, "去工作");
      }
      const darkhorse = call.input.cardsByPath.a.find((c) => c.id === "card-a-silent-darkhorse");
      assert.equal(darkhorse.author, "甲默默无闻王九");
      assert.equal(darkhorse.quotes.includes("跨校联合培养避开了原课题组经费风险。"), true);
    }

    // 结论阶段送检的所有条目 scope 都必须是全部卡
    for (const item of guard.calls[3].items) {
      assert.deepEqual([...item.scope].sort(), expectedAllIds, `${item.id} 的 scope 必须是全部卡`);
    }

    // 结论句和理由都成功引用了没被参谋引用、也没换过路的卡并上屏
    const verdict = assertSingleVerdict(events, { failed: false });
    assert.equal(verdict.lean, "a");
    assert.equal(
      verdict.sentence,
      `按你说的情况，${AI_ROLES.judge}更倾向读博这条路，主要因为王九跨校联培避开经费风险且赵八反映进厂倒班伤身体。`
    );
    assert.deepEqual(verdict.refs, ["card-a-silent-darkhorse", "card-b-unused"]);
    assert.deepEqual(
      verdict.reasons.map((r) => r.refs),
      [["card-a-silent-darkhorse"], ["card-b-unused"]]
    );
  });

  test("2. 提问与回应三种情况：给 a 的问题可引 a 路未引用卡与全部换路卡、引 b 路非换路卡仍丢、a 回应轮仍看不到 b 路非换路卡", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    // a 开场只引用 card-a1；b 开场只引用 card-b1
    handlers["a-open"] = async () => ({
      points: [{ text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] }]
    });
    handlers["b-open"] = async () => ({
      points: [{ text: "沈默进厂第三年攒下首付稳住节奏。", refs: ["card-b1"] }]
    });
    // 提问测试全部情况：
    // 1) 给 a 引 b 路非换路卡 card-b-unused -> 必须被丢
    // 2) 给 a 引 a 路开场没引用过的 card-a-unused + 两条换路卡 card-a-switch、card-b2-switch -> 必须通过
    // 3) 给 b 引 a 路非换路卡 card-a-unused -> 必须被丢
    // 4) 给 b 引 b 路开场没引用过的 card-b-unused + 两条换路卡 -> 必须通过
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "越界给a点b路普通卡 DROP_ASK_A_B_UNUSED", refs: ["card-b-unused"] },
        { to: "a", text: "冷门方向陈七等审稿一整年，加之苏航退学许明返校，读博稳吗？", refs: ["card-a-unused", "card-a-switch", "card-b2-switch"] },
        { to: "b", text: "越界给b点a路普通卡 DROP_ASK_B_A_UNUSED", refs: ["card-a-unused"] },
        { to: "b", text: "赵八在晶圆厂倒班伤身体，许明又返校读博，工作这边怎么回应？", refs: ["card-b-unused", "card-a-switch", "card-b2-switch"] }
      ]
    });
    // 回应轮：a 试图引用 b 路普通卡 card-b-unused / card-b1 -> 必须被丢；引用本路 card-a-unused 和被问到的 card-b2-switch -> 通过
    handlers["a-reply"] = async () => ({
      points: [
        { text: "试图越界引用b路普通卡 DROP_REPLY_A_B1", refs: ["card-b1"] },
        { text: "试图越界引用b路未引用卡 DROP_REPLY_A_B_UNUSED", refs: ["card-b-unused"] },
        { text: "正面回应陈七审稿周期和苏航退学：选方向前要核查投稿周期。", refs: ["card-a-unused", "card-b2-switch"] }
      ]
    });
    handlers["b-reply"] = async () => ({
      points: [
        { text: "试图越界引用a路普通卡 DROP_REPLY_B_A_UNUSED", refs: ["card-a-unused"] },
        { text: "正面回应赵八倒班和许明返校：可以优先选白班研发支持岗。", refs: ["card-b-unused", "card-a-switch"] }
      ]
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    // 验证 ask 事件只保留合法问题，跨路非换路卡问题被丢
    const askEvent = events.find((e) => e.type === "turn" && e.phase === "ask");
    assert.deepEqual(askEvent, {
      type: "turn",
      speaker: "c",
      phase: "ask",
      points: [
        {
          to: "a",
          text: "冷门方向陈七等审稿一整年，加之苏航退学许明返校，读博稳吗？",
          refs: ["card-a-unused", "card-a-switch", "card-b2-switch"]
        },
        {
          to: "b",
          text: "赵八在晶圆厂倒班伤身体，许明又返校读博，工作这边怎么回应？",
          refs: ["card-b-unused", "card-a-switch", "card-b2-switch"]
        }
      ]
    });

    // 验证回应轮隔离规矩不变：a 回应输入里绝对看不到 b 路没换过路的卡（card-b1、card-b-unused），b 同理
    const aReplyCall = llm.calls.find((c) => c.stage === "a-reply");
    const bReplyCall = llm.calls.find((c) => c.stage === "b-reply");
    const aReplyStr = JSON.stringify(aReplyCall.input);
    const bReplyStr = JSON.stringify(bReplyCall.input);
    for (const forbidden of ["card-b1", "乙一路沈默", "card-b-unused", "乙未引用赵八", "晶圆厂三班倒"]) {
      assert.equal(aReplyStr.includes(forbidden), false, `a 回应输入绝不能看到 b 路非换路卡: ${forbidden}`);
    }
    for (const forbidden of ["card-a1", "甲一路林远", "card-a2", "甲二路周宁", "card-a-unused", "甲未引用陈七"]) {
      assert.equal(bReplyStr.includes(forbidden), false, `b 回应输入绝不能看到 a 路非换路卡: ${forbidden}`);
    }
    assert.deepEqual(aReplyCall.input.raisedCards.map((c) => c.id), ["card-b2-switch"]);
    assert.deepEqual(bReplyCall.input.raisedCards.map((c) => c.id), ["card-a-switch"]);

    // 验证越界提问和越界回应都被丢掉、不进事件也不进结论 turns
    const serializedEvents = JSON.stringify(events);
    for (const marker of [
      "DROP_ASK_A_B_UNUSED",
      "DROP_ASK_B_A_UNUSED",
      "DROP_REPLY_A_B1",
      "DROP_REPLY_A_B_UNUSED",
      "DROP_REPLY_B_A_UNUSED"
    ]) {
      assert.equal(serializedEvents.includes(marker), false, `越界条目不应上屏: ${marker}`);
    }
    const aReplyEvent = events.find((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply");
    assert.deepEqual(aReplyEvent.points, [
      {
        text: "正面回应陈七审稿周期和苏航退学：选方向前要核查投稿周期。",
        refs: ["card-a-unused", "card-b2-switch"]
      }
    ]);
    assertSingleVerdict(events, { failed: false });
  });

  test("3. 角色名从 ai-roles.js 取、说话规矩齐全，所有提示词与模型数据都不再出现「较真的人」", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    let openDroppedOnce = false;
    handlers.rewrite = async ({ input }) => ({
      items: input.items.map((item) => ({
        id: item.id,
        text: "走读博这条路的林远换对方向后拿到高校岗位，长期节奏稳。"
      }))
    });

    const llm = createScriptedLlm(handlers);
    const baseGuard = createFakeGuard();
    const guard = async (items, ctx) => {
      if (!openDroppedOnce && items.some((i) => i.id === "open-a-0")) {
        openDroppedOnce = true;
        return {
          kept: items.filter((i) => i.id !== "open-a-0"),
          dropped: [{ item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
        };
      }
      return baseGuard(items, ctx);
    };

    const events = [];
    await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.length, 7);
    for (const call of llm.calls) {
      const combined = JSON.stringify({ instructions: call.instructions, input: call.input });
      assert.equal(combined.includes("较真的人"), false, `${call.stage} 的提示词和数据都不应再出现「较真的人」`);
      assert.match(call.instructions, /不用「我、我们、咱」自称/u);
      assert.match(call.instructions, /绝不用名字讲亲身经历/u);
      assert.match(call.instructions, /一起看看/u);
    }

    const aOpen = llm.calls.find((c) => c.stage === "a-open");
    const bOpen = llm.calls.find((c) => c.stage === "b-open");
    const aReply = llm.calls.find((c) => c.stage === "a-reply");
    const bReply = llm.calls.find((c) => c.stage === "b-reply");
    const cAsk = llm.calls.find((c) => c.stage === "c-ask");
    const cVerdict = llm.calls.find((c) => c.stage === "c-verdict");
    const rewriteCall = llm.calls.find((c) => c.stage === "rewrite");

    assert.equal(aOpen.instructions.includes(AI_ROLES.a), true);
    assert.equal(bOpen.instructions.includes(AI_ROLES.b), true);
    assert.equal(aReply.instructions.includes(AI_ROLES.a), true);
    assert.equal(aReply.instructions.includes(AI_ROLES.judge), true);
    assert.equal(bReply.instructions.includes(AI_ROLES.b), true);
    assert.equal(bReply.instructions.includes(AI_ROLES.judge), true);

    for (const judgeCall of [cAsk, cVerdict]) {
      assert.equal(judgeCall.instructions.includes(AI_ROLES.judge), true);
      assert.equal(judgeCall.instructions.includes(AI_ROLES.a), true);
      assert.equal(judgeCall.instructions.includes(AI_ROLES.b), true);
      assert.match(judgeCall.instructions, /裁判/u);
      assert.match(judgeCall.instructions, /没提到.*处境有关/u);
    }
    assert.equal(rewriteCall.instructions.includes(AI_ROLES.judge), true);
    assertSingleVerdict(events, { failed: false });
  });

  test("4. 结论句前缀是「看山更倾向…」，SELF_LEAN_RE 拦「看山倾向/偏向…」且不误拦名词用法或 6 字以上引号原话", async () => {
    const journey = makeFixtureJourney();
    const cardA1 = journey.cards.find((c) => c.id === "card-a1");
    cardA1.text = `${AI_ROLES.judge}倾向做实验这件事其实不成立。我读博第三年换了研究方向，导师从来不催打卡，最后发了两篇论文顺利毕业。`;

    // 1) because 写「看山倾向…」「看山更偏向…」「看山其实倾向于…」必须被初筛拦下（不送结论阶段 guard）
    for (const [lean, badBecause] of [
      ["a", `${AI_ROLES.judge}倾向这条路，因为林远换方向后顺利毕业`],
      ["b", `${AI_ROLES.judge}更偏向直接进厂，因为沈默很快攒下首付`],
      ["unsure", `${AI_ROLES.judge}其实稍微偏向于先工作，但还要看经费`]
    ]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean,
        because: badBecause,
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利拿到高校岗位。", refs: ["card-a1"] }],
        flipIf: "如果家里急用钱，就反过来。",
        checkFirst: "先找课题组在读博士聊清楚。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4, `because 含看山表态：整句不送检，结论阶段 guard 只收到其余条目: ${badBecause}`);
      assert.equal(guard.calls[3].items.some((item) => item.id === "verdict-sentence"), false);
      const verdict = assertSingleVerdict(events, { failed: false });
      const bareByLean = {
        a: `按你说的情况，${AI_ROLES.judge}更倾向读博这条路。`,
        b: `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`,
        unsure: "按你说的情况，现在还分不出该走哪条。"
      };
      assert.equal(verdict.sentence, bareByLean[lean], "退回只写倾向的短句");
      assert.equal(JSON.stringify(events).includes(badBecause), false, "不合格的 because 不能上屏");
    }

    // 2) 名词用法（后跟「和」）及 6 字以上引号原话中的看山倾向不误杀，且最终前缀是「看山更倾向…」
    for (const okBecause of [
      `${AI_ROLES.judge}倾向和提问者的关注点都在导师经费是否稳定`,
      `林远提到「${AI_ROLES.judge}倾向做实验这件事其实不成立。」，说明关键仍在课题匹配度`
    ]) {
      const handlers = makeHappyHandlers();
      handlers["c-verdict"] = async () => ({
        lean: "a",
        because: okBecause,
        refs: ["card-a1"],
        reasons: [{ text: "林远换方向后顺利拿到高校岗位。", refs: ["card-a1"] }],
        flipIf: "如果家里急用钱，就反过来。",
        checkFirst: "先找课题组在读博士聊清楚。"
      });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "读博还是工作", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(guard.calls.length, 4);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(
        verdict.sentence,
        `按你说的情况，${AI_ROLES.judge}更倾向读博这条路，主要因为${okBecause}。`
      );
    }
  });

  test("5. 送给核对函数的 ctx.labels 是两条路名（含重写复检），原地篡改 ctx.labels 不污染后续轮次", async () => {
    const journey = {
      ...makeFixtureJourney(),
      paths: {
        a: { name: "按我的节奏读博" },
        b: { name: "去企业直接工作" }
      }
    };
    const handlers = makeHappyHandlers();
    handlers.rewrite = async ({ input }) => ({
      items: input.items.map((item) => ({
        id: item.id,
        text: "走这条路的林远换对方向后拿到高校岗位，节奏稳。"
      }))
    });

    const llm = createScriptedLlm(handlers);
    const seenLabels = [];
    let droppedOnce = false;
    const baseGuard = createFakeGuard();
    const mutatingLabelsGuard = async (items, ctx) => {
      seenLabels.push(structuredClone(ctx.labels));
      ctx.labels.push("MUTATED_LABEL");
      ctx.labels[0] = "CORRUPTED_A";
      if (!droppedOnce && items.some((i) => i.id === "open-a-0")) {
        droppedOnce = true;
        return {
          kept: items.filter((i) => i.id !== "open-a-0"),
          dropped: [{ item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
        };
      }
      return baseGuard(items, ctx);
    };

    const events = [];
    await runDebate({ journey, doubt: "读博还是工作", llm, guard: mutatingLabelsGuard, onEvent: (e) => events.push(e) });

    // 4 轮正常核对 + 1 次开场重写复检 = 5 次 guard 调用，每次都必须是原样两条路名
    assert.equal(seenLabels.length, 5);
    for (const labels of seenLabels) {
      assert.deepEqual(labels, ["按我的节奏读博", "去企业直接工作"]);
    }
    assertSingleVerdict(events, { failed: false });
  });

  test("6. 重写一次：覆盖全部 3 种 SELF_VOICE_PROBLEMS、四轮合批单次调用、结论句重写 because 重拼，且二次核对篡改回传不泄漏", async () => {
    const journey = makeFixtureJourney();
    journey.cards.find((c) => c.id === "card-a-switch").transition.summary = "REWRITE_MUST_NOT_SEE_SUMMARY_A";
    journey.cards.find((c) => c.id === "card-b2-switch").transition.summary = "REWRITE_MUST_NOT_SEE_SUMMARY_B";

    const handlers = makeHappyHandlers();
    const rewriteCalls = [];
    handlers.rewrite = async ({ input }) => {
      rewriteCalls.push(structuredClone(input));
      return {
        items: input.items.map((item) => {
          if (item.id === "open-a-0") return { id: item.id, text: "重写甲开场：林远换方向后顺利拿到高校岗位。" };
          if (item.id === "open-b-0") return { id: item.id, text: "重写乙开场：沈默第三年攒下首付并稳住节奏。" };
          if (item.id === "ask-0") return { id: item.id, text: "重写提问：周宁断经费延毕，进组前如何核实经费？" };
          if (item.id === "reply-a-0") return { id: item.id, text: "重写甲回应：提前向师兄核实经费可显著降低延毕风险。" };
          if (item.id === "verdict-sentence") return { id: item.id, text: "重写结论原因：沈默较快稳住收入且退博案例提醒风险" };
          if (item.id === "verdict-checkFirst") return { id: item.id, text: "重写先核实：先找目标课题组近两届在读博士问清经费。" };
          if (item.id === "verdict-reason-0") return { id: item.id, text: "重写理由零：沈默入职后很快能给家里打钱并稳住节奏。" };
          return { id: item.id, text: item.text };
        })
      };
    };

    const llm = createScriptedLlm(handlers);
    const baseGuard = createFakeGuard();
    const guardLog = [];
    let guardRound = 0;
    const scriptedGuard = async (items, ctx) => {
      guardRound++;
      guardLog.push({ round: guardRound, items: structuredClone(items), labels: structuredClone(ctx.labels) });
      // 第 1 次（开场初检）：open-a-0 报 firstPerson，open-b-0 报 roleExperience -> 应合并为 1 次 rewrite
      if (guardRound === 1) {
        return {
          kept: items.filter((i) => i.id !== "open-a-0" && i.id !== "open-b-0"),
          dropped: [
            { item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] },
            { item: items.find((i) => i.id === "open-b-0"), problems: [SELF_VOICE_PROBLEMS.roleExperience] }
          ]
        };
      }
      // 第 2 次（开场复检）：故意篡改回传的 text 和 refs，验证上屏仍用送检前重写文字与原 refs
      if (guardRound === 2) {
        return {
          kept: items.map((i) => ({ id: i.id, text: "TAMPERED_REGUARD_TEXT", refs: ["card-b-unused"] })),
          dropped: []
        };
      }
      // 第 3 次（提问初检）：ask-0 报 identityClaim
      if (guardRound === 3) {
        return {
          kept: items.filter((i) => i.id !== "ask-0"),
          dropped: [{ item: items.find((i) => i.id === "ask-0"), problems: [SELF_VOICE_PROBLEMS.identityClaim] }]
        };
      }
      // 第 5 次（回应初检）：reply-a-0 报 firstPerson
      if (guardRound === 5) {
        return {
          kept: items.filter((i) => i.id !== "reply-a-0"),
          dropped: [{ item: items.find((i) => i.id === "reply-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
        };
      }
      // 第 7 次（结论初检）：verdict-sentence + verdict-checkFirst + verdict-reason-0 同批触发 -> 应合并为 1 次 rewrite
      if (guardRound === 7) {
        const dropIds = new Set(["verdict-sentence", "verdict-checkFirst", "verdict-reason-0"]);
        return {
          kept: items.filter((i) => !dropIds.has(i.id)),
          dropped: [
            { item: items.find((i) => i.id === "verdict-sentence"), problems: [SELF_VOICE_PROBLEMS.firstPerson] },
            { item: items.find((i) => i.id === "verdict-checkFirst"), problems: [SELF_VOICE_PROBLEMS.roleExperience] },
            { item: items.find((i) => i.id === "verdict-reason-0"), problems: [SELF_VOICE_PROBLEMS.identityClaim] }
          ]
        };
      }
      return baseGuard(items, ctx);
    };

    const events = [];
    await runDebate({ journey, doubt: "怕延毕", llm, guard: scriptedGuard, onEvent: (e) => events.push(e) });

    // 四轮各触发 1 次合批重写，共 4 次重写调用，8 次 guard 调用
    assert.equal(rewriteCalls.length, 4);
    assert.equal(guardLog.length, 8);

    // 1) 开场重写合并成一次调用，分别带各自 role 和原依据卡
    assert.deepEqual(rewriteCalls[0].items.map((i) => ({ id: i.id, role: i.role, problems: i.problems })), [
      { id: "open-a-0", role: AI_ROLES.a, problems: [SELF_VOICE_PROBLEMS.firstPerson] },
      { id: "open-b-0", role: AI_ROLES.b, problems: [SELF_VOICE_PROBLEMS.roleExperience] }
    ]);
    // 重写输入绝不携带 transition.summary
    const serializedRewrites = JSON.stringify(rewriteCalls);
    assert.equal(serializedRewrites.includes("REWRITE_MUST_NOT_SEE_SUMMARY_A"), false);
    assert.equal(serializedRewrites.includes("REWRITE_MUST_NOT_SEE_SUMMARY_B"), false);

    // 2) 结论重写合并成一次调用，且 verdict-sentence 传给重写的是 because 而非拼好的整句
    assert.deepEqual(rewriteCalls[3].items.map((i) => ({ id: i.id, kind: i.kind, maxChars: i.maxChars })), [
      { id: "verdict-sentence", kind: "verdict-because", maxChars: 70 },
      { id: "verdict-checkFirst", kind: "verdict-checkFirst", maxChars: 60 },
      { id: "verdict-reason-0", kind: "verdict-reason", maxChars: 80 }
    ]);
    assert.equal(
      rewriteCalls[3].items[0].text,
      "沈默入职后能较快给家里打钱，而材料组延毕和退博风险高",
      "结论句重写应传入原 because，而不是含前缀的整句"
    );

    // 3) 结论句重写后重新拼出「看山更倾向…」，再送二次核对且 maxChars 等于重拼后整句字数
    const verdictReguardSentence = guardLog[7].items.find((i) => i.id === "verdict-sentence");
    const expectedSentence = `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路，主要因为重写结论原因：沈默较快稳住收入且退博案例提醒风险。`;
    assert.equal(verdictReguardSentence.text, expectedSentence);
    assert.equal(verdictReguardSentence.maxChars, Array.from(expectedSentence).length);
    assert.deepEqual(verdictReguardSentence.refs, ["card-b1", "card-b2-switch"]);

    // 4) 核对最终事件：全部采用送检前重写文字与原 refs，篡改回传绝不泄漏，原有通过项保留
    assert.equal(JSON.stringify(events).includes("TAMPERED_REGUARD_TEXT"), false);
    assert.equal(events[0].points[0].text, "重写甲开场：林远换方向后顺利拿到高校岗位。");
    assert.deepEqual(events[0].points[0].refs, ["card-a1"]);
    assert.equal(events[0].points[1].text, "走读博这条路的周宁也提醒，课题组一旦断经费就容易拖到延毕。");
    assert.equal(events[1].points[0].text, "重写乙开场：沈默第三年攒下首付并稳住节奏。");
    assert.deepEqual(events[1].points[0].refs, ["card-b1"]);
    assert.equal(events[2].points[0].to, "a");
    assert.equal(events[2].points[0].text, "重写提问：周宁断经费延毕，进组前如何核实经费？");
    assert.deepEqual(events[2].points[0].refs, ["card-a2", "card-b2-switch"]);
    assert.equal(events[3].points[0].text, "重写甲回应：提前向师兄核实经费可显著降低延毕风险。");

    const verdict = assertSingleVerdict(events, { failed: false });
    assert.equal(verdict.sentence, expectedSentence);
    assert.equal(verdict.checkFirst, "重写先核实：先找目标课题组近两届在读博士问清经费。");
    assert.equal(verdict.flipIf, "如果打听清楚导师经费充足、毕业记录稳且家里不急用钱，就反过来。");
    assert.deepEqual(verdict.reasons, [
      { text: "重写理由零：沈默入职后很快能给家里打钱并稳住节奏。", refs: ["card-b1"] },
      { text: "中途换路的苏航正因材料组发不出文章，博二退学去企业后收入翻倍。", refs: ["card-b2-switch"] }
    ]);
  });

  test("7. 重写防线：只重写一次、依据/范围/字数上限不可被模型篡改、别的原因和非精确字样不重写、结论重写后的 because 重过立场初筛", async () => {
    const journey = makeFixtureJourney();

    // 7a) 重写后仍不过（再次报 SELF_VOICE_PROBLEMS）-> 只重写一次后直接丢掉，绝不再调第二次重写
    {
      const handlers = makeHappyHandlers();
      let rewriteCount = 0;
      handlers.rewrite = async ({ input }) => {
        rewriteCount++;
        return {
          items: input.items.map((item) => ({ id: item.id, text: "我还是用第一人称再说一遍。" }))
        };
      };
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        const target = items.find((i) => i.id === "open-a-0");
        if (target) {
          return {
            kept: items.filter((i) => i.id !== "open-a-0"),
            dropped: [{ item: target, problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      assert.equal(rewriteCount, 1, "同一条重写后仍不过绝不能再触发第二次重写");
      assert.equal(events[0].points.length, 1);
      assert.equal(events[0].points[0].text, "走读博这条路的周宁也提醒，课题组一旦断经费就容易拖到延毕。");
      assertSingleVerdict(events, { failed: false });
    }

    // 7b) 重写模型企图篡改 refs、scope、maxChars、to -> 全部忽略，二次核对与事件仍用原条目值
    {
      const handlers = makeHappyHandlers();
      handlers.rewrite = async ({ input }) => ({
        items: input.items.map((item) => ({
          id: item.id,
          text: "合法改写：周宁经费断档且苏航退学，怎么提前避开？",
          refs: ["card-b-unused", "card-fabricated"],
          scope: ["card-b-unused"],
          maxChars: 999,
          to: "b"
        }))
      });
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      let askDroppedOnce = false;
      let reguardAskItem = null;
      const guard = async (items, ctx) => {
        if (!askDroppedOnce && items.some((i) => i.id === "ask-0")) {
          askDroppedOnce = true;
          return {
            kept: items.filter((i) => i.id !== "ask-0"),
            dropped: [{ item: items.find((i) => i.id === "ask-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        if (askDroppedOnce && items.length === 1 && items[0].id === "ask-0") {
          reguardAskItem = structuredClone(items[0]);
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      assert.ok(reguardAskItem);
      assert.deepEqual(reguardAskItem.refs, ["card-a2", "card-b2-switch"], "重写模型篡改的 refs 必须被忽略");
      assert.deepEqual(
        [...reguardAskItem.scope].sort(),
        ["card-a-switch", "card-a-unused", "card-a1", "card-a2", "card-b2-switch"],
        "重写模型篡改的 scope 必须被忽略"
      );
      assert.equal(reguardAskItem.maxChars, 60, "重写模型篡改的 maxChars 必须被忽略");
      const askEvent = events.find((e) => e.type === "turn" && e.phase === "ask");
      assert.equal(askEvent.points[0].to, "a", "重写模型篡改的 to 必须被忽略");
      assert.deepEqual(askEvent.points[0].refs, ["card-a2", "card-b2-switch"]);
      assertSingleVerdict(events, { failed: false });
    }

    // 7c) 别的原因（unsupported/contradicts/out-of-scope）及非精确字样（如“第一人称”“出现第一人称（说明）”）不触发重写
    {
      const handlers = makeHappyHandlers();
      const rewriteBatches = [];
      handlers.rewrite = async ({ input }) => {
        rewriteBatches.push(structuredClone(input.items));
        return {
          items: input.items.map((item) => ({ id: item.id, text: "仅重写精确命中那一条：周宁提醒断经费风险。" }))
        };
      };
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      const problemsByOpenId = {
        "open-a-0": ["第一人称"],
        "open-a-1": ["出现第一人称（说明）"],
        "open-b-0": ["unsupported", "out-of-scope"]
      };
      const guard = async (items, ctx) => {
        // 开场（含被挡后重来的那一轮）：open-a-0 报子串“第一人称”，open-a-1 报带后缀“出现第一人称（说明）”，open-b-0 报 unsupported -> 全部不重写
        if (items.some((i) => Object.hasOwn(problemsByOpenId, i.id))) {
          return {
            kept: [],
            dropped: items.map((item) => ({ item, problems: problemsByOpenId[item.id] ?? ["unsupported"] }))
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      assert.equal(rewriteBatches.length, 0, "别的原因和非精确匹配字样绝不能触发重写");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 7d) 同一批里一条精确命中 SELF_VOICE_PROBLEMS、一条报 unsupported -> 只重写命中那条
    {
      const handlers = makeHappyHandlers();
      const rewriteBatches = [];
      handlers.rewrite = async ({ input }) => {
        rewriteBatches.push(structuredClone(input.items));
        return {
          items: input.items.map((item) => ({ id: item.id, text: "仅重写精确命中的林远论点。" }))
        };
      };
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      let openChecked = false;
      const guard = async (items, ctx) => {
        if (!openChecked && items.some((i) => i.id === "open-a-0")) {
          openChecked = true;
          return {
            kept: [items.find((i) => i.id === "open-b-0")],
            dropped: [
              { item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] },
              { item: items.find((i) => i.id === "open-a-1"), problems: ["unsupported"] }
            ]
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      assert.equal(rewriteBatches.length, 1);
      assert.deepEqual(rewriteBatches[0].map((i) => i.id), ["open-a-0"]);
      assert.deepEqual(events[0].points, [{ text: "仅重写精确命中的林远论点。", refs: ["card-a1"] }]);
      assertSingleVerdict(events, { failed: false });
    }

    // 7e) 结论句重写后的 because 写「看山倾向…」或超 70 字 -> 重过立场初筛与字数限制后直接丢掉（不调二次核对），发 verdict(failed)
    for (const badRewrittenBecause of [
      `${AI_ROLES.judge}倾向去工作，因为沈默入职快`,
      "沈".repeat(71)
    ]) {
      const handlers = makeHappyHandlers();
      handlers.rewrite = async () => ({
        items: [{ id: "verdict-sentence", text: badRewrittenBecause }]
      });
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      const verdictGuardCalls = [];
      const guard = async (items, ctx) => {
        if (items.some((i) => i.id === "verdict-sentence")) {
          verdictGuardCalls.push(structuredClone(items));
          // 结论句每次都先被挡（结论没过会重来一次，两轮都一样）
          return {
            kept: items.filter((i) => i.id !== "verdict-sentence"),
            dropped: [{ item: items.find((i) => i.id === "verdict-sentence"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      assert.equal(verdictGuardCalls.length, 1, `结论句只送检一次；重写后的非法 because 不应进入二次核对: ${badRewrittenBecause}`);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, `按你说的情况，${AI_ROLES.judge}更倾向去工作这条路。`, "重写不合格就退回只写倾向的短句");
    }
  });

  test("8. 重写失败、乱返回、超时与中止信号均安全收尾，不卡住流程且不留定时器或 abort 监听", async (t) => {
    const journey = makeFixtureJourney();

    // 8a) 重写抛错或返回各种乱七八糟格式 -> 当作没过，保留同批已过条目，流程照常走完
    const badRewriteOutputs = [
      async () => { throw new Error("rewrite network error"); },
      async () => null,
      async () => [],
      async () => ({ items: "not-an-array" }),
      async () => ({ items: [{ id: "unknown-id", text: "未知 id" }] }),
      async () => ({ items: [{ id: "open-a-0", text: 12345 }] }),
      async () => ({ items: [{ id: "open-a-0", text: "   " }] }),
      async () => ({
        items: [
          { id: "open-a-0", text: "重复第一条" },
          { id: "open-a-0", text: "重复第二条" }
        ]
      })
    ];
    for (const badRewrite of badRewriteOutputs) {
      const handlers = makeHappyHandlers();
      handlers.rewrite = badRewrite;
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      let droppedOnce = false;
      const guard = async (items, ctx) => {
        if (!droppedOnce && items.some((i) => i.id === "open-a-0")) {
          droppedOnce = true;
          return {
            kept: items.filter((i) => i.id !== "open-a-0"),
            dropped: [{ item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

      // open-a-0 重写失败被丢，但同批已过的 open-a-1 保留，整场圆桌照常完成
      assert.equal(events[0].type, "turn");
      assert.equal(events[0].speaker, "a");
      assert.deepEqual(events[0].points, [
        { text: "走读博这条路的周宁也提醒，课题组一旦断经费就容易拖到延毕。", refs: ["card-a2"] }
      ]);
      assertSingleVerdict(events, { failed: false });
    }

    // 8b) 重写超时（mock timers 20s）-> 中止内部信号、当作没过、流程继续到 done，不留 abort 监听
    t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const ac = new AbortController();
      let rewriteSignal = null;
      let markRewriteStarted;
      const rewriteStarted = new Promise((resolve) => { markRewriteStarted = resolve; });

      const handlers = makeHappyHandlers();
      handlers.rewrite = ({ signal }) => {
        rewriteSignal = signal;
        markRewriteStarted();
        return new Promise(() => {});
      };
      const llm = createScriptedLlm(handlers);
      const baseGuard = createFakeGuard();
      let droppedOnce = false;
      const guard = async (items, ctx) => {
        if (!droppedOnce && items.some((i) => i.id === "open-a-0")) {
          droppedOnce = true;
          return {
            kept: items.filter((i) => i.id !== "open-a-0"),
            dropped: [{ item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
          };
        }
        return baseGuard(items, ctx);
      };
      const events = [];

      const pending = runDebate({
        journey,
        doubt: "怕延毕",
        llm,
        guard,
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      });

      await rewriteStarted;
      assert.equal(rewriteSignal.aborted, false);
      t.mock.timers.tick(20000);
      await pending;

      assert.equal(rewriteSignal.aborted, true, "重写超时应中止传给模型的内部 AbortSignal");
      assert.equal(getEventListeners(ac.signal, "abort").length, 0, "重写超时后不能残留 abort 监听");
      assert.equal(events[0].points.length, 1);
      assertSingleVerdict(events, { failed: false });
    } finally {
      t.mock.timers.reset();
    }

    // 8c) 重写挂起期间外部 signal 中止 -> 立刻结束、零后续事件、定时器和 abort 监听全部清除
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

        const handlers = makeHappyHandlers();
        handlers.rewrite = ({ signal }) => {
          rewriteSignal = signal;
          markRewriteStarted();
          return new Promise(() => {});
        };
        const llm = createScriptedLlm(handlers);
        const guard = async (items) => ({
          kept: [],
          dropped: items.map((item) => ({ item, problems: [SELF_VOICE_PROBLEMS.firstPerson] }))
        });
        const events = [];

        const pending = runDebate({
          journey,
          doubt: "怕延毕",
          llm,
          guard,
          signal: ac.signal,
          onEvent: (e) => events.push(e)
        });

        await rewriteStarted;
        assert.equal(activeTimers.size, 1);
        assert.equal(getEventListeners(ac.signal, "abort").length, 1);

        ac.abort(new DOMException("Cancelled", "AbortError"));
        await pending;

        assert.equal(rewriteSignal.aborted, true);
        assert.equal(events.length, 0, "重写挂起期间中止后不应发出任何事件");
        assert.equal(activeTimers.size, 0, "中止后必须清除重写定时器");
        assert.equal(getEventListeners(ac.signal, "abort").length, 0, "中止后必须移除外部 abort 监听");
      } finally {
        for (const id of activeTimers) origClearTimeout(id);
        activeTimers.clear();
        mockSet.mock.restore();
        mockClear.mock.restore();
      }
    }

    // 8d) 正常重写完成后验证定时器与 abort 监听全部清理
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
        const handlers = makeHappyHandlers();
        handlers.rewrite = async ({ input }) => ({
          items: input.items.map((item) => ({
            id: item.id,
            text: "林远换对方向后顺利毕业拿到高校岗位，节奏稳。"
          }))
        });
        const llm = createScriptedLlm(handlers);
        const baseGuard = createFakeGuard();
        let droppedOnce = false;
        const guard = async (items, ctx) => {
          if (!droppedOnce && items.some((i) => i.id === "open-a-0")) {
            droppedOnce = true;
            return {
              kept: items.filter((i) => i.id !== "open-a-0"),
              dropped: [{ item: items.find((i) => i.id === "open-a-0"), problems: [SELF_VOICE_PROBLEMS.firstPerson] }]
            };
          }
          return baseGuard(items, ctx);
        };
        const events = [];

        await runDebate({
          journey,
          doubt: "怕延毕",
          llm,
          guard,
          signal: ac.signal,
          onEvent: (e) => events.push(e)
        });

        assert.equal(createdTimers, 1);
        assert.equal(clearedTimers, 1);
        assert.equal(activeTimers.size, 0);
        assert.equal(getEventListeners(ac.signal, "abort").length, 0);
        assertSingleVerdict(events, { failed: false });
      } finally {
        for (const id of activeTimers) origClearTimeout(id);
        activeTimers.clear();
        mockSet.mock.restore();
        mockClear.mock.restore();
      }
    }
  });
});

describe("BE-6：被核对挡掉后重来一次，提示词多要候选（12/2 起事实照卡片、判断自己下）", () => {
  test("某一边开场被核对全挡掉时，只替这一边重来一次；重来通过就照常往下走", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers());
    const baseGuard = createFakeGuard();
    let openARounds = 0;
    const guard = async (items, ctx) => {
      if (items.some((item) => item.id.startsWith("open-a-"))) {
        openARounds++;
        if (openARounds === 1) {
          // 第一轮：甲边的开场全部被挡，乙边照常通过
          const res = await baseGuard(items, ctx);
          const mine = (item) => item.id.startsWith("open-a-");
          return {
            kept: res.kept.filter((item) => !mine(item)),
            dropped: [...res.dropped, ...res.kept.filter(mine).map((item) => ({ item, problems: ["unsupported"] }))]
          };
        }
      }
      return baseGuard(items, ctx);
    };
    const events = [];

    await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.filter((call) => call.stage === "a-open").length, 2, "被挡的甲边重来一次");
    assert.equal(llm.calls.filter((call) => call.stage === "b-open").length, 1, "没被挡的乙边不重来");
    assert.deepEqual(events.slice(0, 2).map((e) => [e.type, e.speaker, e.phase]), [
      ["turn", "a", "open"],
      ["turn", "b", "open"]
    ]);
    assertSingleVerdict(events, { failed: false });
    // 提示词：多要候选（系统只取通过的前 2 个）
    const openInstructions = llm.calls.find((call) => call.stage === "a-open").instructions;
    assert.match(openInstructions, /给出 3 个论点/u);
    // 12/2 放松后：事实照卡片写，判断自己下
    assert.match(openInstructions, /要和他那张卡里写的一致/u);
    assert.match(openInstructions, /要敢下判断/u);
  });

  test("追问被核对全挡掉时重来一次；重来通过就放出追问和回应", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers());
    const baseGuard = createFakeGuard();
    let askRounds = 0;
    const guard = async (items, ctx) => {
      if (items.some((item) => item.id.startsWith("ask-"))) {
        askRounds++;
        if (askRounds === 1) {
          return { kept: [], dropped: items.map((item) => ({ item, problems: ["unsupported"] })) };
        }
      }
      return baseGuard(items, ctx);
    };
    const events = [];

    await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.filter((call) => call.stage === "c-ask").length, 2);
    assert.equal(events.some((e) => e.type === "turn" && e.speaker === "c" && e.phase === "ask"), true);
    assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), true);
    assertSingleVerdict(events, { failed: false });
  });

  test("结论没出来（如“什么情况下反过来”被挡）时重来一次；重来通过就给出结论，两次都不行才是没出结论", async () => {
    const journey = makeFixtureJourney();
    const flipIfDropped = (items) => ({
      kept: items.filter((item) => item.id !== "verdict-flipIf"),
      dropped: [{ item: items.find((item) => item.id === "verdict-flipIf"), problems: ["unsupported"] }]
    });

    // 第一轮“什么情况下反过来”被挡，第二轮通过
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const baseGuard = createFakeGuard();
      let verdictRounds = 0;
      const guard = async (items, ctx) => {
        if (items.some((item) => item.id === "verdict-flipIf") && ++verdictRounds === 1) return flipIfDropped(items);
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.filter((call) => call.stage === "c-verdict").length, 2);
      assertSingleVerdict(events, { failed: false });
    }

    // 两轮都被挡：只重来一次，不会无限重试
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        if (items.some((item) => item.id === "verdict-flipIf")) return flipIfDropped(items);
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.filter((call) => call.stage === "c-verdict").length, 2);
      assertSingleVerdict(events, { failed: true });
    }
  });
});

describe("12/2 用户要明确建议：裁决不能和稀泥", () => {
  const unsureVerdict = () => ({
    lean: "unsure",
    because: "两条路各有利弊，要看导师经费再定",
    refs: ["card-a2", "card-b1"],
    reasons: [{ text: "周宁的经历说明经费会决定能否按期毕业。", refs: ["card-a2"] }],
    flipIf: "如果经费稳定就选读博。",
    checkFirst: "先打听课题组经费。"
  });

  test("第一次还说“分不出”不收，带着提示重新要一次；第二次选了一条就用这一条", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    const happyVerdict = handlers["c-verdict"];
    let rounds = 0;
    handlers["c-verdict"] = async (record) => (++rounds === 1 ? unsureVerdict() : happyVerdict(record));
    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard();
    const events = [];

    await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });

    const verdictCalls = llm.calls.filter((call) => call.stage === "c-verdict");
    assert.equal(verdictCalls.length, 2);
    assert.equal(Object.hasOwn(verdictCalls[0].input, "retryNote"), false, "第一次不带提示");
    assert.match(verdictCalls[1].input.retryNote, /lean 必须是 a 或 b/);
    assert.equal(guard.calls.length, 4, "第一次的“分不出”不送去核对");
    const verdict = assertSingleVerdict(events, { failed: false });
    assert.equal(verdict.lean, "b");
    assert.equal(JSON.stringify(events).includes("分不出"), false, "“分不出”不能上屏");
  });

  test("两次都说“分不出”才照说（极少见），不会无限重试", async () => {
    const journey = makeFixtureJourney();
    const handlers = makeHappyHandlers();
    handlers["c-verdict"] = async () => unsureVerdict();
    const llm = createScriptedLlm(handlers);
    const events = [];

    await runDebate({ journey, doubt: "怕延毕", llm, guard: createFakeGuard(), onEvent: (e) => events.push(e) });

    assert.equal(llm.calls.filter((call) => call.stage === "c-verdict").length, 2);
    const verdict = assertSingleVerdict(events, { failed: false });
    assert.equal(verdict.lean, "unsure");
  });

  test("开着的“在意什么”和处境一起交给核对，结论里说“你在意导师”才查得到依据", async () => {
    const journey = makeFixtureJourney();
    const llm = createScriptedLlm(makeHappyHandlers());
    const guard = createFakeGuard();

    await runDebate({
      journey,
      doubt: "怕延毕",
      profile: { situation: "研二材料", concernsOn: ["advisor"] },
      llm,
      guard,
      onEvent() {}
    });

    for (const call of guard.calls) assert.match(call.ctx.userText, /在意的事：导师/);
    await runDebate({ journey, doubt: "怕延毕", llm: createScriptedLlm(makeHappyHandlers()), guard, onEvent() {} });
    assert.equal(guard.calls.at(-1).ctx.userText.includes("在意的事"), false, "没开任何在意时不加这一行");
  });
});
