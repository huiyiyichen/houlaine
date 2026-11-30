import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runDebate } from "./debate.js";
import { boundaries } from "./risk.js";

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
        assert.deepEqual(keys, ["aiLabeled", "checkFirst", "flipIf", "lean", "reasons", "sentence", "type"]);
        assert.ok(["a", "b", "unsure"].includes(event.lean));
        assert.equal(typeof event.sentence, "string");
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
          text: "改道的苏航同样在材料组却发不出文章退学，提问者能提前避开吗？",
          refs: ["card-b2-switch"]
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
      sentence: "按你眼下急着用钱又没摸清导师的情况，我更倾向先去工作，主要因为沈默入职后能较快给家里打钱，而材料组退博风险高，决定权在你手里。",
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
      flipIf: "如果你打听清楚导师经费充足、毕业记录稳且家里不急用钱，就反过来。",
      checkFirst: "先找目标课题组近两届在读博士私聊，问清经费和毕业年限。"
    })
  };
}

describe("server/debate.js - 自由发言加依据与外部 guard 核对", () => {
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

    // 即使高风险或已取消，没传 guard 也必须先抛错
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => runDebate({ journey, doubt: "不想活了", llm: tripwireLlm, signal: ac.signal }),
      TypeError
    );
    assert.equal(llmCalls, 0);
  });

  test("快乐路径：模型 6 次、guard 4 次，开场/回应并行，字数上限与 ctx 准确，事件符合 docs/13 4.3", async () => {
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

    // 校验 4 次 guard 调用的 ctx、唯一 id、maxChars 与 requireRefs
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

    // 第 1 次 guard：open（a、b 合在一次里，每点 maxChars=80，requireRefs=true）
    assert.equal(guard.calls[0].items.length, 3);
    for (const item of guard.calls[0].items) {
      assert.equal(item.maxChars, 80);
      assert.equal(item.requireRefs, true);
    }
    // 第 2 次 guard：ask（每点 maxChars=60，requireRefs=true）
    assert.equal(guard.calls[1].items.length, 2);
    for (const item of guard.calls[1].items) {
      assert.equal(item.maxChars, 60);
      assert.equal(item.requireRefs, true);
    }
    // 第 3 次 guard：reply（a、b 合在一次里，每点 maxChars=80，requireRefs=true）
    assert.equal(guard.calls[2].items.length, 2);
    for (const item of guard.calls[2].items) {
      assert.equal(item.maxChars, 80);
      assert.equal(item.requireRefs, true);
    }
    // 第 4 次 guard：verdict（sentence=100/true, flipIf=60/false, checkFirst=60/false, reasons=80/true）
    const verdictItems = new Map(guard.calls[3].items.map((item) => [item.id, item]));
    assert.equal(verdictItems.get("verdict-sentence").maxChars, 100);
    assert.equal(verdictItems.get("verdict-sentence").requireRefs, true);
    assert.equal(verdictItems.get("verdict-flipIf").maxChars, 60);
    assert.equal(verdictItems.get("verdict-flipIf").requireRefs, false);
    assert.equal(verdictItems.get("verdict-checkFirst").maxChars, 60);
    assert.equal(verdictItems.get("verdict-checkFirst").requireRefs, false);
    assert.equal(verdictItems.get("verdict-reason-0").maxChars, 80);
    assert.equal(verdictItems.get("verdict-reason-0").requireRefs, true);
    assert.equal(verdictItems.get("verdict-reason-1").maxChars, 80);
    assert.equal(verdictItems.get("verdict-reason-1").requireRefs, true);

    // 事件顺序与结构严格符合 docs/13 4.3
    assert.equal(events.length, 7);
    for (const event of events) assertMatchesEventContract(event);
    assert.deepEqual(
      events.map((e) => (e.type === "turn" ? `${e.speaker}:${e.phase}` : e.type)),
      ["a:open", "b:open", "c:ask", "a:reply", "b:reply", "verdict", "done"]
    );
    assert.equal(events[5].lean, "b");
    assert.equal(events[5].reasons.length, 2);
    assert.equal(events[5].aiLabeled, true);

    // 提示词满足返工 2 要求
    for (const call of llm.calls) {
      assert.match(call.instructions, /自己的话/);
      assert.match(call.instructions, /完整.*整句/);
      assert.match(call.instructions, /refs/);
      assert.match(call.instructions, /第三人称/);
      assert.match(call.instructions, /不装成过来人|绝不装成过来人/);
      assert.match(call.instructions, /统计口吻/);
      assert.match(call.instructions, /当数据/);
    }
    const verdictCall = llm.calls.find((call) => call.stage === "c-verdict");
    assert.match(verdictCall.instructions, /unsure/);
    assert.match(verdictCall.instructions, /决定权/);
  });

  test("假 guard 丢掉带独特标记的发言后，该标记不出现在任何事件和之后任何一次模型输入里", async () => {
    const journey = makeFixtureJourney();
    const DROP_OPEN_A = "CANARY_DROP_OPEN_A_9101";
    const DROP_OPEN_B = "CANARY_DROP_OPEN_B_9102";
    const DROP_ASK_A = "CANARY_DROP_ASK_A_9103";
    const DROP_REPLY_A = "CANARY_DROP_REPLY_A_9104";
    const DROP_REASON = "CANARY_DROP_REASON_9105";

    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        { text: "林远换对方向后拿到高校岗位。", refs: ["card-a1"] },
        { text: `要被丢弃的开场 ${DROP_OPEN_A}`, refs: ["card-a2"] }
      ]
    });
    handlers["b-open"] = async () => ({
      points: [
        { text: "沈默进厂第三年稳住了收入。", refs: ["card-b1"] },
        { text: `要被丢弃的乙路开场 ${DROP_OPEN_B}`, refs: ["card-b-unused"] }
      ]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: `要被丢弃的提问 ${DROP_ASK_A}`, refs: ["card-a1"] },
        { to: "a", text: "改道的苏航博二退学了，你的导师靠谱吗？", refs: ["card-b2-switch"] },
        { to: "b", text: "沈默第一年加班很狠，你能扛住吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        { text: "如果提前打听好课题组，风险会小很多。", refs: ["card-a1"] },
        { text: `要被丢弃的回应 ${DROP_REPLY_A}`, refs: ["card-a-unused"] }
      ]
    });
    handlers["c-verdict"] = async () => ({
      lean: "b",
      sentence: "按你的处境我更倾向先去工作，因为沈默能很快稳住收入，决定权在你手里。",
      refs: ["card-b1"],
      reasons: [
        { text: `要被丢弃的结论理由 ${DROP_REASON}`, refs: ["card-b1"] },
        { text: "沈默第三年升职后收入与节奏都稳住了。", refs: ["card-b1"] }
      ],
      flipIf: "如果目标导师经费充足且家里不急用钱，就反过来。",
      checkFirst: "先找课题组在读博士打听真实毕业情况。"
    });

    const llm = createScriptedLlm(handlers);
    const guard = createFakeGuard((item) => !item.text.includes("CANARY_DROP_"));
    const events = [];

    await runDebate({
      journey,
      doubt: "怕延毕又急用钱",
      profile: { situation: "研二材料" },
      llm,
      guard,
      onEvent: (e) => events.push(e)
    });

    const serializedEvents = JSON.stringify(events);
    for (const marker of [DROP_OPEN_A, DROP_OPEN_B, DROP_ASK_A, DROP_REPLY_A, DROP_REASON]) {
      assert.equal(serializedEvents.includes(marker), false, `被丢弃标记不应出现在任何事件里: ${marker}`);
    }

    // 开场被丢的发言（含仅由它引用的 card-a2、card-b-unused）绝不能进入后续任何模型输入
    const afterOpenCalls = llm.calls.filter((c) => c.stage !== "a-open" && c.stage !== "b-open");
    assert.equal(afterOpenCalls.length, 4);
    for (const call of afterOpenCalls) {
      const serializedInput = JSON.stringify(call.input);
      assert.equal(serializedInput.includes(DROP_OPEN_A), false, `${call.stage} 输入不应含被丢弃的 a 开场`);
      assert.equal(serializedInput.includes(DROP_OPEN_B), false, `${call.stage} 输入不应含被丢弃的 b 开场`);
    }

    // c-ask 和 c-verdict 的输入及 scope 里不应含仅在被丢弃论点中引用过的 card-a2 / card-b-unused / card-a-unused
    const cCalls = llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict");
    for (const call of cCalls) {
      const serializedInput = JSON.stringify(call.input);
      assert.equal(serializedInput.includes("card-a2"), false, `${call.stage} 不应看到仅被丢弃开场引用的 card-a2`);
      assert.equal(serializedInput.includes("card-b-unused"), false, `${call.stage} 不应看到 card-b-unused`);
      assert.equal(serializedInput.includes("card-a-unused"), false, `${call.stage} 不应看到仅被丢弃回应引用的 card-a-unused`);
    }

    // 被丢弃的提问绝不能进入 reply 和 verdict 的模型输入
    for (const stage of ["a-reply", "b-reply", "c-verdict"]) {
      const call = llm.calls.find((c) => c.stage === stage);
      assert.equal(JSON.stringify(call.input).includes(DROP_ASK_A), false, `${stage} 输入不应含被丢弃的提问`);
    }

    // 被丢弃的回应绝不能进入 verdict 的模型输入
    const verdictCall = llm.calls.find((c) => c.stage === "c-verdict");
    assert.equal(JSON.stringify(verdictCall.input).includes(DROP_REPLY_A), false, "c-verdict 输入不应含被丢弃的回应");
  });

  test("各角色材料隔离、guard 条目 scope 正确，且模型给的越界 refs 原样送到 guard 不改不删不补", async () => {
    const journey = makeFixtureJourney();
    const rawOutOfScopeA = ["card-b1", "card-a1", "card-b1", "card-nonexistent"];
    const rawOutOfScopeB = ["card-a1"];
    const rawOutOfScopeAsk = ["card-a-unused"];
    const rawOutOfScopeVerdict = ["card-b-unused", "card-b1"];

    const handlers = makeHappyHandlers();
    handlers["a-open"] = async () => ({
      points: [
        { text: "这条带越界和重复依据。", refs: [...rawOutOfScopeA] },
        { text: "走读博的林远换对方向后拿到高校岗位。", refs: ["card-a1"] }
      ]
    });
    handlers["b-open"] = async () => ({
      points: [
        { text: "这条越界引了甲路卡。", refs: [...rawOutOfScopeB] },
        { text: "走工作的沈默第三年攒下首付并稳住节奏。", refs: ["card-b1"] }
      ]
    });
    handlers["c-ask"] = async () => ({
      points: [
        { to: "a", text: "这条越界引了未引用的甲路非改道卡。", refs: [...rawOutOfScopeAsk] },
        { to: "a", text: "改道的苏航同样在材料组却选择退学，你能避开吗？", refs: ["card-b2-switch"] },
        { to: "b", text: "沈默第一年加班很狠，你能接受吗？", refs: ["card-b1"] }
      ]
    });
    handlers["a-reply"] = async () => ({
      points: [
        { text: "如果提前确认导师风格和课题组经费，风险会低一些。", refs: ["card-a1"] }
      ]
    });
    handlers["c-verdict"] = async () => ({
      lean: "b",
      sentence: "按你的情况更倾向先去工作，决定权在你手里。",
      refs: ["card-b1"],
      reasons: [
        { text: "这条结论理由越界引了未引用乙路卡。", refs: [...rawOutOfScopeVerdict] },
        { text: "沈默入职后很快稳住了收入和节奏。", refs: ["card-b1"] }
      ],
      flipIf: "如果导师经费充足且家里不急用钱，就反过来。",
      checkFirst: "先联系课题组在读博士了解毕业年限。"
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

    // 1) 角色材料程序隔离（直接检查传给假 llm 的参数）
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

    const aCanaries = [
      "card-a1", "甲一路林远", "材料博士在读",
      "card-a2", "甲二路周宁", "化学延毕博士",
      "card-a-unused", "甲未引用陈七", "量子点材料冷门方向"
    ];
    for (const call of llm.calls.filter((c) => c.stage === "b-open" || c.stage === "b-reply")) {
      const serialized = JSON.stringify({ instructions: call.instructions, input: call.input });
      for (const token of aCanaries) {
        assert.equal(serialized.includes(token), false, `发给 b (${call.stage}) 不应含 a 路内容: ${token}`);
      }
    }

    // c 的输入不含未引用非改道卡
    for (const call of llm.calls.filter((c) => c.stage === "c-ask" || c.stage === "c-verdict")) {
      const serialized = JSON.stringify(call.input);
      assert.equal(serialized.includes("card-b2-switch"), true);
      assert.equal(serialized.includes("card-a1"), true);
      assert.equal(serialized.includes("card-b1"), true);
      for (const forbidden of ["card-a2", "card-a-unused", "card-b-unused"]) {
        assert.equal(serialized.includes(forbidden), false, `发给 c (${call.stage}) 不应含未引用非改道卡: ${forbidden}`);
      }
    }

    // 2) 检查送给 guard 的 scope 与原样 refs
    const openGuardItems = new Map(guard.calls[0].items.map((item) => [item.id, item]));
    assert.deepEqual(openGuardItems.get("open-a-0").scope, ["card-a1", "card-a2", "card-a-unused"]);
    assert.deepEqual(openGuardItems.get("open-a-0").refs, rawOutOfScopeA, "a 的越界/重复 refs 必须原样送给 guard");
    assert.deepEqual(openGuardItems.get("open-b-0").scope, ["card-b1", "card-b2-switch", "card-b-unused"]);
    assert.deepEqual(openGuardItems.get("open-b-0").refs, rawOutOfScopeB, "b 的越界 refs 必须原样送给 guard");

    const askGuardItems = new Map(guard.calls[1].items.map((item) => [item.id, item]));
    assert.deepEqual(askGuardItems.get("ask-0").scope.sort(), ["card-a1", "card-b1", "card-b2-switch"]);
    assert.deepEqual(askGuardItems.get("ask-0").refs, rawOutOfScopeAsk, "c 提问的越界 refs 必须原样送给 guard");

    const verdictGuardItems = new Map(guard.calls[3].items.map((item) => [item.id, item]));
    assert.deepEqual(verdictGuardItems.get("verdict-reason-0").scope.sort(), ["card-a1", "card-b1", "card-b2-switch"]);
    assert.deepEqual(verdictGuardItems.get("verdict-reason-0").refs, rawOutOfScopeVerdict, "c 结论理由的越界 refs 必须原样送给 guard");

    // 3) 越界项经 guard 丢弃后均未出现在事件里
    const serializedEvents = JSON.stringify(events);
    assert.equal(serializedEvents.includes("card-nonexistent"), false);
    assert.equal(serializedEvents.includes("card-a-unused"), false);
    assert.equal(serializedEvents.includes("card-b-unused"), false);
    for (const event of events) assertMatchesEventContract(event);
  });

  test("guard 抛错与各类核对缺口：未核对内容绝不上屏，均按规则收尾并以 done 结束", async () => {
    const journey = makeFixtureJourney();

    // 1) open 阶段 guard 抛错 -> 不发任何 turn，发 unavailable(check-failed) + done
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
      assert.equal(llm.calls.length, 2, "open 核对失败后不应继续调用 ask/reply/verdict");
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 2) 有一边亮观点一条没过 -> 发 unavailable(check-failed) + done，不发另一边的 open turn
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("open-a-"));
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(llm.calls.length, 2);
      assert.deepEqual(events, [
        { type: "unavailable", reason: "check-failed" },
        { type: "done" }
      ]);
    }

    // 3) ask 阶段 guard 抛错 -> 跳过提问和回应，直接下结论，以 done 收尾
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
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
      assert.deepEqual(events.at(-1), { type: "done" });
      for (const event of events) assertMatchesEventContract(event);
    }

    // 4) reply 阶段 guard 抛错 -> 不发任何 reply 事件，且被拦回应不进 verdict 输入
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
      assert.deepEqual(events.at(-1), { type: "done" });
      for (const event of events) assertMatchesEventContract(event);
    }

    // 5) verdict 阶段 guard 抛错 -> 发 verdict(failed) + done，无未核对结论上屏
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
      assert.deepEqual(events.at(-2), { type: "verdict", failed: true, aiLabeled: true });
      assert.deepEqual(events.at(-1), { type: "done" });
    }

    // 6) verdict 的 sentence / flipIf / checkFirst 任一没过，或理由全部没过 -> verdict(failed)
    for (const dropKind of ["verdict-sentence", "verdict-flipIf", "verdict-checkFirst", "all-reasons"]) {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => {
        if (dropKind === "all-reasons") return !item.id.startsWith("verdict-reason-");
        return item.id !== dropKind;
      });
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      const verdict = events.find((e) => e.type === "verdict");
      assert.deepEqual(verdict, { type: "verdict", failed: true, aiLabeled: true }, `${dropKind} 没过应判 verdict failed`);
      assert.deepEqual(events.at(-1), { type: "done" });
    }

    // 7) 一方回应全没过 -> 不发它的回应事件，另一方照常发出
    {
      const llm = createScriptedLlm(makeHappyHandlers());
      const guard = createFakeGuard((item) => !item.id.startsWith("reply-b-"));
      const events = [];
      await runDebate({ journey, doubt: "怕延毕", llm, guard, onEvent: (e) => events.push(e) });
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "a" && e.phase === "reply"), true);
      assert.equal(events.some((e) => e.type === "turn" && e.speaker === "b" && e.phase === "reply"), false);
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
      assert.deepEqual(events.at(-1), { type: "done" });
    }
  });

  test("提问全丢时跳过提问和回应（无 reply 事件和回应调用），单边收到问题仅该方回应", async () => {
    const journey = makeFixtureJourney();

    // 1) guard 丢掉全部提问 -> 模型 4 次、guard 3 次、无 ask 和 reply 事件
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
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "ask"), false);
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
      assert.deepEqual(events.at(-1), { type: "done" });
      for (const event of events) assertMatchesEventContract(event);
    }

    // 2) c 提问模型抛错 -> 模型 4 次、guard 2 次、无 reply 事件和回应调用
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
      assert.equal(events.some((e) => e.type === "turn" && e.phase === "reply"), false);
      assert.equal(events.find((e) => e.type === "verdict")?.failed, undefined);
      assert.deepEqual(events.at(-1), { type: "done" });
    }

    // 3) 只有 a 收到通过核对的问题 -> 仅 a 回应，b 不调用也不发 reply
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
      for (const event of events) assertMatchesEventContract(event);
    }
  });

  test("保留行为：高风险与缺一路 0 次模型/核对调用，中途取消（含 guard 挂起时）后零事件", async () => {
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

    // 4) guard 挂起期间异步取消 -> 立刻停止，取消后再也不发任何事件
    {
      const ac = new AbortController();
      const llm = createScriptedLlm(makeHappyHandlers());
      const events = [];
      const guard = async (items) => {
        setTimeout(() => ac.abort(), 10);
        await delay(80);
        return { kept: items, dropped: [] };
      };
      await runDebate({
        journey,
        doubt: "读博还是工作",
        llm,
        guard,
        signal: ac.signal,
        onEvent: (e) => events.push(e)
      });
      await delay(100);
      assert.equal(events.length, 0, "open guard 期间取消不应发出任何 turn/unavailable/done");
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

  test("事件结构与 docs/13 4.3 逐字段严格一致，不含已废弃的 cardId/quote 字段", async () => {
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
      sentence: "非法倾向",
      refs: ["card-b1"],
      reasons: [{ text: "理由", refs: ["card-b1"] }],
      flipIf: "反过来",
      checkFirst: "先确认"
    });
    await runDebate({
      journey,
      doubt: "读博还是工作",
      llm: createScriptedLlm(badLeanHandlers),
      guard: createFakeGuard(),
      onEvent: (e) => collected.push(e)
    });

    // 3) boundary + unavailable(no-cards-a / check-failed / model-unavailable)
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
    for (const event of collected) {
      assertMatchesEventContract(event);
      const serialized = JSON.stringify(event);
      assert.equal(serialized.includes('"cardId"'), false, "事件里不应再包含 cardId 字段");
      assert.equal(serialized.includes('"quote"'), false, "事件里不应再包含 quote 字段");
      if (event.type === "turn") seenKinds.add(`turn:${event.speaker}:${event.phase}`);
      else if (event.type === "verdict") seenKinds.add(event.failed ? "verdict:failed" : "verdict:ok");
      else if (event.type === "unavailable") seenKinds.add(`unavailable:${event.reason}`);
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
        "unavailable:check-failed",
        "unavailable:model-unavailable",
        "unavailable:no-cards-a",
        "verdict:failed",
        "verdict:ok"
      ]
    );
  });
});
