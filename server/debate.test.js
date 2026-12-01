import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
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

  function classify(input) {
    if (input.path === "a") return Object.hasOwn(input, "ownOpenPoints") ? "a-reply" : "a-open";
    if (input.path === "b") return Object.hasOwn(input, "ownOpenPoints") ? "b-reply" : "b-open";
    return calls.some((call) => call.stage === "c-ask") ? "c-verdict" : "c-ask";
  }

  return {
    ready: true,
    calls,
    get openPeak() { return openPeak; },
    get replyPeak() { return replyPeak; },
    async json(instructions, input, signal) {
      const stage = classify(input);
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

    const expectedUserText = "研二材料，家里希望尽快有收入\n研二材料专业，怕读博延毕又急着补贴家里";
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
      sentence: "按你说的情况，我更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。",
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
    assert.match(verdictCall.instructions, /70\s*字/);
    assert.match(verdictCall.instructions, /because\s*里不要出现“倾向”“偏向”这两个词/);
    assert.match(verdictCall.instructions, /unsure/);
    assert.match(verdictCall.instructions, /决定权/);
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
      for (const call of llm.calls.filter((c) => c.stage !== "b-open" && c.stage !== "b-reply")) {
        assert.equal(JSON.stringify(call.input).includes("card-b-unused"), false, `${call.stage} 不应出现篡改的 refs`);
      }
      assert.equal(serializedInputs.includes("ALTERED_RETURN_TEXT_999"), false);
      assert.equal(serializedInputs.includes("INJECTED_UNKNOWN_ITEM_999"), false);

      assert.equal(events[0].points[0].text, "走读博这条路的林远换对方向后顺利毕业拿到高校岗位，长期节奏稳。");
      assert.deepEqual(events[0].points[0].refs, ["card-a1"]);
      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, "按你说的情况，我更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。");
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
      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        assert.equal(JSON.stringify(call.input).includes("card-a-unused"), false, `${call.stage} 不应看到原地改写的 card-a-unused`);
      }

      const verdict = assertSingleVerdict(events, { failed: false });
      assert.equal(verdict.sentence, "按你说的情况，我更倾向去工作这条路，主要因为沈默入职后能较快给家里打钱，而材料组延毕和退博风险高。");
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
        if (round === 4) {
          const sentenceItem = items.find((item) => item.id === "verdict-sentence");
          res.dropped.push({ item: { id: sentenceItem.id }, problems: ["conflict"] });
        }
        return res;
      };

      await runDebate({ journey, doubt: "怕延毕", llm, guard: conflictSentenceGuard, onEvent: (e) => events.push(e) });
      assertSingleVerdict(events, { failed: true });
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
      assert.equal(llm.calls.length, 2, "开场回执缺数组时整批算没过，不应继续调 ask/reply/verdict");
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
          if (round === 2) return { kept: items };
          return baseGuard(items, ctx);
        },
        onEvent: (e) => events.push(e)
      });
      assert.equal(llm.calls.length, 4);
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
          if (round === 4) return { kept: items };
          return baseGuard(items, ctx);
        },
        onEvent: (e) => events.push(e)
      });
      assertSingleVerdict(events, { failed: true });
    }
  });

  test("提问按接收方限定 scope：只含该边开场引用卡和两条路换路卡，跨路非换路卡原样送检并被丢弃", async () => {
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
        { to: "a", text: "越界点到a路未引用卡 ASK_OOS_A_A2", refs: ["card-a2"] },
        { to: "a", text: "林远靠换方向毕业，但两条换路经历风险不同，怎么提前核实？", refs: ["card-a1", "card-a-switch", "card-b2-switch"] },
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
    const expectedScopeA = ["card-a-switch", "card-a1", "card-b2-switch"];
    const expectedScopeB = ["card-a-switch", "card-b1", "card-b2-switch"];

    for (const id of ["ask-0", "ask-1", "ask-2"]) {
      assert.deepEqual([...askItems.get(id).scope].sort(), expectedScopeA, `${id} (to=a) 的 scope 应仅含 a 开场引用卡 + 两条路换路卡`);
    }
    for (const id of ["ask-3", "ask-4"]) {
      assert.deepEqual([...askItems.get(id).scope].sort(), expectedScopeB, `${id} (to=b) 的 scope 应仅含 b 开场引用卡 + 两条路换路卡`);
    }

    assert.deepEqual(askItems.get("ask-0").refs, ["card-b1"]);
    assert.deepEqual(askItems.get("ask-1").refs, ["card-a2"]);
    assert.deepEqual(askItems.get("ask-3").refs, ["card-a1"]);

    const serializedEvents = JSON.stringify(events);
    const afterAskInputs = JSON.stringify(
      llm.calls.filter((c) => c.stage === "a-reply" || c.stage === "b-reply" || c.stage === "c-verdict").map((c) => c.input)
    );
    for (const marker of ["ASK_OOS_A_B1", "ASK_OOS_A_A2", "ASK_OOS_B_A1"]) {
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
          text: "林远靠换方向毕业，但两条换路经历风险不同，怎么提前核实？",
          refs: ["card-a1", "card-a-switch", "card-b2-switch"]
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
        text: "林远靠换方向毕业，但两条换路经历风险不同，怎么提前核实？",
        refs: ["card-a1", "card-a-switch", "card-b2-switch"]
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
        expectedSentence: "按你说的情况，我更倾向读博这条路，主要因为林远换方向后拿到高校岗，节奏符合你的目标 MARK_BECAUSE_A_301。",
        refs: ["card-a1", "card-a-switch"],
        reasons: [{ text: "林远换方向后顺利拿到高校岗位，节奏更稳。", refs: ["card-a1"] }],
        flipIf: "如果家里急需现金流且课题组经费不稳，就反过来。",
        checkFirst: "先找目标课题组在读博士确认近三年毕业率。"
      },
      {
        lean: "b",
        because: "沈默入职快攒钱，而材料组延毕风险高 MARK_BECAUSE_B_302！",
        expectedSentence: "按你说的情况，我更倾向去工作这条路，主要因为沈默入职快攒钱，而材料组延毕风险高 MARK_BECAUSE_B_302！",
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
        "按你说的情况，我更倾向申请海外全奖博士这条路，主要因为林远换方向后拿到高校岗，节奏与你的规划相符."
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
      assertSingleVerdict(quotedEvents, { failed: true });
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
      assert.equal(guard.calls.length, 3, `because 命中立场检查应在送检前直接判结论失败: ${badBecause}`);
      assertSingleVerdict(events, { failed: true });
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
      assert.equal(verdict.sentence, `按你说的情况，我更倾向读博这条路，主要因为${allowedBecause}。`);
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
      assert.equal(guard.calls.length, 3, "because 超过 70 字应在送检前直接判结论失败");
      assertSingleVerdict(events, { failed: true });
    }

    // 6) because 缺失或空白 -> verdict failed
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
      assert.equal(guard.calls.length, 3);
      assertSingleVerdict(events, { failed: true });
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

    // 3) 两边模型都返回对象，但一边没有有效候选条 -> check-failed + done
    {
      const handlers = makeHappyHandlers();
      handlers["a-open"] = async () => ({ points: [] });
      const llm = createScriptedLlm(handlers);
      const guard = createFakeGuard();
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 2);
      assert.equal(guard.calls.length, 0);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 4) 两边模型都返回候选条，但 guard 丢掉了一边的全部开场 -> check-failed + done，不发另一边开场
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("open-a-"));
      const events = [];

      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 2);
      assert.equal(guard.calls.length, 1);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 5) open 阶段 guard 抛错 -> check-failed + done，不发任何 turn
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
      assert.equal(llm.calls.length, 2);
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
    const rawOutOfScopeAsk = ["card-a-unused"];
    const rawOutOfScopeReplyA = ["card-b1"];
    const rawUnraisedSwitchReplyA = ["card-b2-switch"];
    const rawOutOfScopeReplyB = ["card-a1"];
    const rawOutOfScopeVerdict = ["card-b-unused", "card-b1"];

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

    // c 只看到两条路的换路卡和已通过核对的引用卡，不含未引用非改道卡
    for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
      const serialized = JSON.stringify(call.input);
      assert.equal(serialized.includes("card-a-switch"), true);
      assert.equal(serialized.includes("card-b2-switch"), true);
      assert.equal(serialized.includes("card-a1"), true);
      assert.equal(serialized.includes("card-b1"), true);
      for (const forbidden of ["card-a2", "card-a-unused", "card-b-unused"]) {
        assert.equal(serialized.includes(forbidden), false, `发给 c (${call.stage}) 不应含未引用非改道卡: ${forbidden}`);
      }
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
    assert.deepEqual([...askGuardItems.get("ask-0").scope].sort(), ["card-a-switch", "card-a1", "card-b2-switch"]);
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
      ["card-a-switch", "card-a1", "card-b1", "card-b2-switch"]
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
      assert.equal(guard.calls.length, 3, "结论句 refs 含非字符串时不应送入结论阶段 guard");
      assert.equal(JSON.stringify(events).includes("BEFORE"), false);
      assertSingleVerdict(events, { failed: true });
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
      assert.equal(guard.calls.length, 0);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }
  });

  test("本路有效但没过核对的开场发言不能把依据卡带进较真的人的任何输入和提问 scope", async () => {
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

    // c-ask 和 c-verdict 的任何输入里都绝不能出现 card-b-unused 和 card-a-unused
    const judgeCalls = llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict");
    assert.equal(judgeCalls.length, 2);
    for (const call of judgeCalls) {
      const serialized = JSON.stringify(call.input);
      assert.equal(serialized.includes("card-b-unused"), false, `${call.stage} 不应出现被丢 b 开场引用的 card-b-unused`);
      assert.equal(serialized.includes("乙未引用赵八"), false, `${call.stage} 不应出现 card-b-unused 的作者`);
      assert.equal(serialized.includes("card-a-unused"), false, `${call.stage} 不应出现被丢 a 开场引用的 card-a-unused`);
      assert.equal(serialized.includes("甲未引用陈七"), false, `${call.stage} 不应出现 card-a-unused 的作者`);
      assert.equal(serialized.includes("DROP_VALID_OPEN_B"), false);
      assert.equal(serialized.includes("DROP_VALID_OPEN_A"), false);
      assert.equal(call.input.citedCards.some((card) => card.id === "card-b-unused"), false);
      assert.equal(call.input.citedCards.some((card) => card.id === "card-a-unused"), false);
    }

    // 提问和结论阶段送检的 scope 也不得包含 card-b-unused / card-a-unused
    const askItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
    assert.equal(askItems.get("ask-0").scope.includes("card-a-unused"), false);
    assert.equal(askItems.get("ask-1").scope.includes("card-b-unused"), false);
    const verdictSentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
    assert.equal(verdictSentenceItem.scope.includes("card-a-unused"), false);
    assert.equal(verdictSentenceItem.scope.includes("card-b-unused"), false);

    assertSingleVerdict(events, { failed: false });
  });

  test("降级路径均恰好发出一条 verdict 并以 done 收尾：提问/回应缺口、单边提问、回应不足两条、结论缺项", async () => {
    const journey = makeFixtureJourney();

    // 1) ask 阶段 guard 抛错 -> 跳过提问和回应，直接下结论
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      let guardCount = 0;
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        guardCount++;
        if (guardCount === 2) throw new Error("guard crashed on ask");
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 4);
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
      assert.equal(llm.calls.length, 4);
      assert.equal(guard.calls.length, 3);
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
      assert.equal(llm.calls.length, 4);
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

    // 8) verdict 阶段 guard 抛错 -> 恰好发出一条 verdict(failed) + done
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      let guardCount = 0;
      const baseGuard = createFakeGuard();
      const guard = async (items, ctx) => {
        guardCount++;
        if (guardCount === 4) throw new Error("guard crashed on verdict");
        return baseGuard(items, ctx);
      };
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assertSingleVerdict(events, { failed: true });
    }

    // 9) verdict 的 sentence / flipIf / checkFirst 任一没过，或理由全部没过 -> 恰好发出一条 verdict(failed) + done
    for (const dropKind of ["verdict-sentence", "verdict-flipIf", "verdict-checkFirst", "all-reasons"]) {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => {
        if (dropKind === "all-reasons") return !item.id.startsWith("verdict-reason-");
        return item.id !== dropKind;
      });
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assertSingleVerdict(events, { failed: true });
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

      for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
        const switchIds = call.input.switchCards.map((c) => c.id).sort();
        assert.deepEqual(switchIds, ["card-a-switch", "card-b2-switch"]);
        const serialized = JSON.stringify(call.input);
        for (const badId of invalidIds) {
          assert.equal(serialized.includes(badId), false, `${call.stage} 不应把无效换路卡当换路卡纳入: ${badId}`);
        }
      }
      for (const item of guard.calls[1].items) {
        for (const badId of invalidIds) {
          assert.equal(item.scope.includes(badId), false, `提问 scope 不应含无效换路卡: ${badId}`);
        }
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

    // 1) 路名 24 字 + 恰好 70 字 because（以及前后带空白清理后 70 字）-> 拼出 114 字整句，maxChars=114，通过核对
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
      const expectedSentence = `按你说的情况，我更倾向${pathAName24}这条路，主要因为${because70}。`;
      const sentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
      assert.equal(sentenceItem.text, expectedSentence);
      assert.equal(Array.from(sentenceItem.text).length, 114);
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
      assert.equal(guard.calls.length, 3, "because 清理后达到 71 字应在送检前直接判结论失败");
      assertSingleVerdict(events, { failed: true });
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
      assert.equal(verdict.sentence, `按你说的情况，我更倾向读博这条路，主要因为${because}。`);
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
      assert.equal(guard.calls.length, 3, `少于 6 字引号或引号外立场表态应在送检前拦截: ${because}`);
      assertSingleVerdict(events, { failed: true });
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
      "研二怕延毕，可以联系我 [已隐藏邮箱] 或 [已隐藏号码] 聊聊";
    for (const call of guard.calls) {
      for (const token of rawPiiTokens) {
        assert.equal(call.ctx.userText.includes(token), false, `guard userText 不应暴露原始隐私信息: ${token}`);
      }
      assert.equal(call.ctx.userText, expectedUserText);
    }

    assertSingleVerdict(events, { failed: false });
  });

  test("只被拒掉的回应引用的本路卡不能进结论 citedCards 和结论句 scope", async () => {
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
    assert.equal(verdictCall.input.citedCards.some((card) => card.id === "card-a-unused"), false, "仅被拒掉的甲回应引用的卡不能进结论 citedCards");
    assert.equal(verdictCall.input.citedCards.some((card) => card.id === "card-b-unused"), false, "仅被拒掉的乙回应引用的卡不能进结论 citedCards");
    const serializedVerdictInput = JSON.stringify(verdictCall.input);
    for (const forbidden of ["card-a-unused", "card-b-unused", "DROP_VALID_REPLY_A", "DROP_VALID_REPLY_B"]) {
      assert.equal(serializedVerdictInput.includes(forbidden), false, `结论输入不应包含被拒回应的内容或独引卡: ${forbidden}`);
    }

    const verdictSentenceItem = guard.calls[3].items.find((item) => item.id === "verdict-sentence");
    assert.equal(verdictSentenceItem.scope.includes("card-a-unused"), false, "仅被拒掉的甲回应引用的卡不能进结论句 scope");
    assert.equal(verdictSentenceItem.scope.includes("card-b-unused"), false, "仅被拒掉的乙回应引用的卡不能进结论句 scope");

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
        const serialized = JSON.stringify(call.input);
        assert.equal(serialized.includes("card-a-bad-from-c"), false, `${call.stage} 不应把 {from:"c",to:"a"} 纳入换路卡`);
        assert.equal(serialized.includes("card-b-bad-to-c"), false, `${call.stage} 不应把 {from:"b",to:"c"} 纳入换路卡`);
      }
      for (const item of guard.calls[1].items) {
        assert.equal(item.scope.includes("card-a-bad-from-c"), false, "提问 scope 不应含 {from:\"c\",to:\"a\"}");
        assert.equal(item.scope.includes("card-b-bad-to-c"), false, "提问 scope 不应含 {from:\"b\",to:\"c\"}");
      }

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
