import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { guardPrecomputeSnapshot } from "../scripts/precompute.js";
import { alignPresetQuote, enrichSnapshot, guardPresetSnapshot } from "../scripts/refresh-presets.mjs";
import { AppError, publicError } from "./errors.js";
import {
  assembleJourney,
  buildJourney,
  buildRefillQueriesForPath,
  cleanModelQuote,
  expandBranch,
  guardJourneyAi,
  hasAffirmativeRegret,
  hasExplicitBinaryChoice,
  isCleanSentenceBoundary,
  isCommercialOrAdSource,
  isIntroTeaserQuote,
  isReaderLetterOrSubmission,
  rewriteNegativeSubject,
  sanitizeBadge,
  understand
} from "./journey.js";
import { expandToSentence, sentenceAligned } from "./verify.js";
import { createLlm } from "./llm.js";
import { loadPrepared } from "./prepared.js";
import { presets, stageNames, undatedStageName } from "./presets.js";
import { boundaries, enforceRisk, screenRisk } from "./risk.js";
import { createZhihu, normalizeSources, shanghaiYear } from "./zhihu.js";

test("buildJourney 首轮仅送 Top 28，漏斗保留去重总数且补捞不重复送入被裁来源", async () => {
  const outline = { title: "读博还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const news = Array.from({ length: 30 }, (_, i) => ({
    Url: `https://www.zhihu.com/answer/${9600 + i}`, ContentText: "行业新闻报道称，园区召开产学研交流会议并公布参会名单。"
  }));
  const ads = Array.from({ length: 5 }, (_, i) => ({
    Url: `https://www.zhihu.com/answer/${9640 + i}`, AuthorName: "新东方考研", ContentText: "私信我领取免费资料包。"
  }));
  const strong = { Url: "https://www.zhihu.com/answer/9690", Title: outline.title,
    ContentText: "我读博第二年为了实验跑遍三个校区，毕业去工作后才有时间把那年攒下的数据整理出来。" };
  const fresh = { Url: "https://www.zhihu.com/answer/9691", ContentText: "我入职第一年每天跟着老师傅跑车间，独立交付后才敢接新项目。" };
  const original = [...news, ...ads, strong];
  const batches = [];
  const events = [];
  let searches = 0;
  const result = await buildJourney(outline, [], {
    search: async () => ++searches <= 6 ? [...original, strong] : [ads[0], fresh]
  }, {
    ready: true,
    json: async (_instructions, { sources }) => {
      batches.push(sources.map(({ key }) => key));
      return { items: sources.map(({ key }) => ({ key, is_first_person: false })) };
    }
  }, (event) => events.push(event));
  assert.deepEqual(batches.map((batch) => batch.length), [8, 8, 8, 4, 1]);
  assert.equal(batches[0][0], "answer:9690");
  assert.deepEqual(batches.at(-1), ["answer:9691"]);
  assert.equal(new Set(batches.flat()).size, 29);
  assert.ok(batches.flat().every((key) => !key.startsWith("answer:964")));
  assert.equal(result.funnel.read, 37);
  assert.equal(result.funnel.pre_filtered, 36);
  assert.equal(result.funnel.excluded, 29);
  assert.equal(result.funnel.kept, 0);
  assert.deepEqual(events.filter(({ phase }) => phase === "read" || phase === "extracting"), [
    { phase: "read", count: 36 }, { phase: "extracting", count: 28 }
  ]);
});

test("SSE 仅在二次复核之后推送卡片，拒绝改字并对 id 去重", async () => {
  const outline = { title: "留在大城市还是回家？", paths: { a: { name: "留在大城市" }, b: { name: "回家" } } };
  const excerpt = "我在上海工作第二年搬到了地铁末站附近，每天坐四十分钟地铁去上班以后舒服多了。";
  const records = Array.from({ length: 9 }, (_, i) => ({ Url: `https://www.zhihu.com/answer/${9701 + i}`, ContentText: excerpt }));
  const slow = Promise.withResolvers();
  const fastDone = Promise.withResolvers();
  const events = [];
  const build = buildJourney(outline, [], { quotaExhausted: true, search: async () => records }, {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        const firstBatch = input.sources.length === 8;
        if (firstBatch) await slow.promise;
        const items = input.sources.map(({ key }) => ({
          key, is_first_person: true, path: "a", stage: 1, quote: key === "answer:9701" ? excerpt.replace("四十", "三十") : excerpt
        }));
        if (!firstBatch) fastDone.resolve();
        return { items: [...items, items[0]] };
      }
      if (instructions.startsWith("独立复核")) return { items: input.cards.map(({ id }) => ({
        id, path: "a", stage: 1, path_evidence: "在上海工作", stage_evidence: "第二年"
      })) };
      if (input.events) return { groups: [] };
      return {};
    }
  }, (event) => events.push(event));
  try {
    await fastDone.promise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(events.some(({ phase }) => phase === "card"), false, "二次复核前不应提前推送 card 事件");
    assert.equal(events.some(({ phase }) => phase === "verifying"), false);
  } finally {
    slow.resolve();
  }
  const result = await build;
  const verifyIndex = events.findIndex(({ phase }) => phase === "verifying");
  const firstCardIndex = events.findIndex(({ phase }) => phase === "card");
  assert.ok(verifyIndex >= 0 && firstCardIndex > verifyIndex, "所有 card 事件必须在 verifying 之后发出");
  const pushed = events.filter(({ phase }) => phase === "card").map(({ card }) => card.id);
  assert.equal(pushed.length, 8);
  assert.equal(new Set(pushed).size, 8);
  assert.ok(!pushed.includes("answer-9701"));
  assert.deepEqual(events.find(({ phase }) => phase === "card").card.span, { start: 0, end: excerpt.length });
  assert.equal(result.funnel.dropped_mismatch, 1);
});

test("buildJourney 恢复实体解码后的引文物理切片，双端改道和模型变数进入图谱", async () => {
  const axis = { id: "cond_commute", label: "通勤", low: "近", high: "远", defaultWeight: 0.5, mappedTag: "通勤" };
  const outline = { title: "读博还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } }, conditions: [axis] };
  const before = "我读博第二年办了退学手续。";
  const quote = "我退学后去了企业做研发，按着“地铁线路图”租房以后，通勤时间终于缩短到半小时。";
  const after = "后来我把租房账单整理到了表里。";
  const other = "我读博第二年顺利做完第一轮实验，课题组允许我在宿舍整理数据，通勤花的时间少了很多。";
  const destination = "我退学后去了企业做研发";
  const conditionEvidence = "通勤时间终于缩短到半小时";
  const factor = { id: "fac_commute", label: "通勤半径", evidence: conditionEvidence };
  const legacy = { from: "a", to: "b", summary: "退学后进入企业做研发", evidence: before + destination };
  const dual = { ...legacy, from_evidence: before, to_evidence: destination };
  const result = await buildJourney(outline, ["通勤", "收入", "家庭"], {
    quotaExhausted: true,
    search: async () => [
      { Url: "https://www.zhihu.com/answer/9801", ContentText: `${before}${quote.replace("研发", "<em>研发</em>").replace("“", "&#8220;")}${after}` },
      { Url: "https://www.zhihu.com/answer/9802", ContentText: other }
    ]
  }, {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) return { items: [
        { key: "answer:9801", is_first_person: true, path: "b", stage: 4,
          quote: quote.replace(/[，。]/gu, "").replace(/[“”]/gu, '"'), outcome: "switched",
          conditions: { [axis.id]: { weight: 0.8, evidence: conditionEvidence } }, factors: [factor],
          transition: dual },
        { key: "answer:9802", is_first_person: true, path: "a", stage: 1, quote: other, outcome: "switched",
          transition: { ...legacy, from_evidence: "我读博第二年顺利做完第一轮实验", to_evidence: destination } }
      ] };
      if (instructions.startsWith("独立复核")) return { items: [
        { id: "answer-9801", path: "b", stage: 4, path_evidence: "去了企业做研发", transition: dual },
        { id: "answer-9802", path: "a", stage: 1, path_evidence: "我读博第二年", stage_evidence: "第二年" }
      ] };
      if (instructions.startsWith("你是独立的内容复核员")) {
        return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
      }
      if (input.events) return { groups: [] };
      assert.deepEqual(input.cards[0].factors.find(({ id }) => id === factor.id), factor);
      return { graph: { conditions: [axis], factors: [{ ...factor, cardIds: ["answer-9801"], expandQuery: "企业研发 通勤 亲身经历" }] } };
    }
  });
  const [card, opposite] = result.cards;
  assert.equal(card.text, quote);
  assert.deepEqual(card.span, { start: before.length, end: before.length + quote.length });
  assert.equal((before + quote + after).slice(card.span.start, card.span.end), card.text);
  assert.equal(card.contextBefore, before);
  assert.equal(card.contextAfter, after);
  assert.deepEqual(card.conditions[axis.id], { weight: 0.8, evidence: conditionEvidence });
  assert.ok(card.factors.some(({ id }) => id === factor.id));
  assert.equal(card.outcome, "switched");
  assert.equal(card.counterExampleId, opposite.id);
  assert.equal(opposite.counterExampleId, card.id);
  assert.equal(opposite.transition, undefined);
  assert.equal(opposite.outcome, null);
  assert.ok(!result.graph.edges.some(({ layer, source }) => layer === "card_to_outcome" && source === opposite.id));
  assert.deepEqual(card.transition, { ...dual, evidence: before + quote, to_evidence: quote });
  assert.equal(result.map.transitions.length, 1);
  assert.deepEqual(result.map.transitions[0], { card: card.id, ...card.transition, author: card.author, year: card.year, url: card.url });
  assert.deepEqual(result.graph.outcomes.map(({ id }) => id), ["steady", "struggle", "regret", "switched"]);
  assert.equal(result.graph.factors.find(({ id }) => id === factor.id).expandQuery, "企业研发 通勤 亲身经历");
  assert.deepEqual(new Set(result.graph.edges.map(({ layer }) => layer)), new Set(["cond_to_factor", "factor_to_card", "card_to_outcome"]));
});

const treeOutline = {
  title: "留在上海还是回县城？", paths: { a: { name: "留在上海" }, b: { name: "回县城" } },
  questions: [
    { options: [{ label: "上下班路程", tag: "通勤" }, { label: "每月要付的房租", tag: "房租" }] },
    { options: [{ label: "每月到手工资", tag: "收入" }, { label: "说不清", tag: null }] }
  ]
};

test("后来只接受同一摘要中事件之后的原话，关注点只接受已定义的一句", async () => {
  const before = "我先靠打零工付清了前一个月的房租。";
  const event = "我留在上海工作的第二年，感觉通勤拉长了一倍。";
  const later = "后来我搬到公司附近，省下的时间用来接孩子。";
  const multi = event + later;
  const cases = [
    { quote: multi.slice(2), later: { quote: "来我搬到公司附近省下的时间用来接孩子" }, concerns: [
      { key: "通勤", quote: "觉通勤拉长了" },
      { key: "收入", quote: "后来我搬到公司附近，工资涨到了五万元。" },
      { key: "房租", quote: multi },
      { key: "未定义", quote: before }
    ] },
    { later: { quote: "后来我搬到公司附近，省下的时间用来接狗狗。" } },
    { later: { quote: "通勤拉长" } },
    { later: { quote: before } },
    { later: null },
    { later: null, quote: event, concerns: [{ key: "通勤", quote: event }] },
    { event: undefined, later: { quote: later } },
    { event: { quote: "我去了另一个摘要里才有的城市。" }, quote: event, later: { quote: later } }
  ];
  const records = cases.map((_, index) => ({
    Url: `https://www.zhihu.com/answer/${9890 + index}`,
    ContentText: before + event.replace("通勤", "<em>通勤</em>") + later
  }));
  const assessed = [];
  const result = await buildJourney(treeOutline, ["通勤", "臆造标签"], {
    quotaExhausted: true, search: async () => records
  }, {
    ready: true,
    async json(instructions, input) {
      if (input.sources) {
        assert.match(instructions, /原文没写后来就填 null/);
        assert.doesNotMatch(instructions, /\boutcome\b/);
        assert.deepEqual(new Set(input.concerns.map(({ key }) => key)), new Set(["通勤", "房租", "收入"]));
        return { items: input.sources.map(({ key }) => ({
          key, is_first_person: true, path: "a", stage: 1, quote: multi, event: { quote: "觉通勤拉长了" },
          ...cases[Number(key.split(":")[1]) - 9890]
        })) };
      }
      if (instructions.startsWith("独立复核")) {
        assessed.push(...input.cards.map(({ id }) => id));
        return { items: input.cards.map(({ id }) => ({
          id, path: "a", stage: 1, path_evidence: "留在上海", stage_evidence: "第二年"
        })) };
      }
      return input.events ? { groups: [] } : {};
    }
  });
  assert.deepEqual(assessed, cases.map((_, i) => `answer-${9890 + i}`));
  assert.equal(result.cards[0].text, multi);
  assert.deepEqual(result.cards[0].span, { start: before.length, end: before.length + multi.length });
  assert.deepEqual(result.cards.map((card) => [card.id, card.event, card.later, card.concerns]), [
    ["answer-9890", { quote: event }, { quote: later }, [{ key: "通勤", quote: event }]],
    ...[9891, 9892, 9893, 9894].map((id) => [`answer-${id}`, { quote: event }, null, []]),
    ["answer-9895", { quote: event }, null, [{ key: "通勤", quote: event }]],
    ["answer-9896", { quote: multi }, null, []],
    ["answer-9897", { quote: event }, { quote: later }, []]
  ]);
  assert.deepEqual(new Set(result.concerns.map(({ key }) => key)), new Set(["通勤", "房租", "收入"]));
});

test("追问标签不足时保留模型的原题，关注点可以只有两项或为空", async () => {
  const options = [{ label: "通勤方便", tag: "通勤" }, { label: "房租低", tag: "房租" }, { label: "说不清", tag: null }];
  for (const [asks, choices, keys] of [
    [["你看重什么？", "你最放心不下什么？", "搬回去后你最在意什么？"], options, ["房租", "通勤"]],
    [["你看重什么？", "你最放心不下什么？"], options.map((option) => ({ ...option, tag: null })), []]
  ]) {
    const questions = asks.map((ask) => ({ ask, options: choices }));
    const outline = await understand(treeOutline.title, {
      json: async (instructions) => {
        assert.match(instructions, /尽量给出 3 个不同的具体标签，但不要为了凑数硬编标签或改题/u);
        return { ...treeOutline, risk: "none", ambiguous: false, questions };
      }
    });
    assert.deepEqual(outline.questions, questions);
    const journey = assembleJourney(outline, [], [], {}, ["房租"]);
    assert.deepEqual(journey.concerns, keys.map((tag) => ({ key: tag, label: tag })));
  }
});

test("模型事件超过两句时用卡片原话，按照替换后的位置核对后来", () => {
  const before = "我刚到上海时暂住在同学家里。";
  const selected = "我在上海工作的第二年，搬到地铁站旁边，通勤每天短了将近一个小时。";
  const later = "后来我和同事在地铁站附近一起租了房。";
  const excerpt = before + selected + later;
  const sources = normalizeSources([9918, 9919].map((id) => ({ Url: `https://www.zhihu.com/answer/${id}`, ContentText: excerpt })));
  const assessments = [later, before].map((next, index) => ({
    key: `answer:${9918 + index}`, is_first_person: true, path: "a", stage: 1,
    quote: selected.slice(1), event: { quote: excerpt }, later: { quote: next }
  }));
  const journey = assembleJourney(treeOutline, sources, assessments);
  assert.equal(journey.funnel.dropped_mismatch, 0);
  assert.deepEqual(journey.cards.map(({ id, text, event, later }) => ({ id, text, event, later })), [
    { id: "answer-9918", text: selected, event: { quote: selected }, later: { quote: later } },
    { id: "answer-9919", text: selected, event: { quote: selected }, later: null }
  ]);
});

test("分隔线前的原话可作卡片正文，后来从分隔线后取句", () => {
  const quote = "我在大城市投了整整三个星期的简历，最后还是带着攒下的积蓄搬回了老家";
  const later = "后来我在家附近找到了工作。";
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9854", ContentText: quote + "---" + later }]);
  const assessment = { key: "answer:9854", is_first_person: true, path: "b", stage: 0,
    quote, event: { quote }, later: { quote: later } };
  const journey = assembleJourney(treeOutline, sources, [assessment], {}, [], undefined, { strictQuality: true });
  assert.equal(journey.cards.length, 1);
  assert.equal(journey.cards[0].text, quote);
  assert.deepEqual(journey.cards[0].later, { quote: later });
});

test("补全含表情的否定句后仍保留卡片，原话和后悔结论不反义", () => {
  const tail = "后悔读博，当时做这个决定时老师和家里都给了我很多支持。";
  const quote = "我到现在也没😅有 " + tail;
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9856", ContentText: quote }]);
  const { cards: [card] } = assembleJourney(treeOutline, sources, [
    { key: "answer:9856", is_first_person: true, path: "a", stage: 0, quote: tail, event: { quote: tail } }
  ]);
  assert.ok(card);
  assert.equal(card.text, quote);
  assert.deepEqual(card.event, { quote });
  assert.equal(card.outcome, null);
});

test("前后文超出 120 字时先按完整分隔线切开，保留紧邻引文的文字", () => {
  const quote = "我在上海工作的第二年搬到单位旁边，晚上回家更早，也能按时吃饭了。";
  const before = "乙".repeat(118);
  const after = "甲".repeat(118);
  const source = `上文---${before} ${quote} ${after}---后文。`;
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9855", ContentText: source }]);
  const { cards: [card] } = assembleJourney(treeOutline, sources, [
    { key: "answer:9855", is_first_person: true, path: "a", stage: 1, quote }
  ]);
  assert.ok(card);
  assert.equal(card.contextBefore, before);
  assert.equal(card.contextAfter, after);
});

test("预置刷新拒绝漏字候选，只接受可逐字核对的标点恢复", () => {
  const source = "我刚入职的第二年并没有换部门，当时还在原来的项目组跟同事一起处理现场问题。";
  assert.equal(alignPresetQuote(source, source.replace("没", "")), null);
  assert.equal(alignPresetQuote(source, source.replace(/[，。]/gu, ""))?.text, source);
  const beforeDivider = "我在大城市投了整整三个星期的简历，最后还是带着攒下的积蓄搬回了老家";
  assert.equal(alignPresetQuote(beforeDivider + "---后来我在家附近找到了工作。", beforeDivider)?.text, beforeDivider);
});

test("远处否定词挡住三个半句探针，刷新只接收带否定的整句", () => {
  const trust = "信任这位导师，组里很多事情他都交给师兄师姐拿主意，我后来只好自己联系别的组做实验。";
  const regret = "后悔读博，组里很多事情他都交给师兄师姐拿主意，我后来只好自己联系别的组做实验。";
  for (const [source, tail, expected] of [
    ["我并不--- 打心底 " + trust, trust, null],
    ["我并不 打心底 " + trust, trust, "我并不 打心底 " + trust],
    ["我并没有像别人那样 " + regret, regret, "我并没有像别人那样 " + regret],
    ["我并不打心底---" + trust, trust, null]
  ]) {
    assert.equal(sentenceAligned(source, tail), false, source);
    assert.equal(expandToSentence(source, tail)?.quote ?? null, expected, source);
    assert.equal(alignPresetQuote(source, tail)?.text ?? null, expected, source);
  }
  assert.equal(hasAffirmativeRegret("我并没有像别人那样 " + regret), false);
});

test("预置刷新两侧上下文先切分隔线再截长度", () => {
  const quote = "我在上海工作的第二年搬到单位旁边，晚上回家更早，也能按时吃饭了。";
  const before = "乙".repeat(118);
  const after = "甲".repeat(118);
  const result = alignPresetQuote(`上文---${before} ${quote} ${after}---后文。`, quote);
  assert.equal(result?.text, quote);
  assert.deepEqual([result.contextBefore, result.contextAfter], [before, after]);
});

test("每条路独立分组，陌生、重复和跨路 ID 或调用失败会使该路回到核对后阶段", async (t) => {
  const excerpts = [
    "我留在上海工作的第二年搬到了地铁站，每天上下班少花一个小时。",
    "我留在上海工作的第二年每天要换乘两次，后来买了辆折叠自行车。",
    "我回县城上班以后直接骑车到单位，路上还能顺路去菜市场买菜。"
  ];
  const [first, second, third] = [9870, 9871, 9872].map((id) => `answer-${id}`);
  const records = excerpts.map((ContentText, index) => ({ Url: `https://www.zhihu.com/answer/${9870 + index}`, ContentText }));
  const valid = { label: "换乘通勤", cardIds: [first] };
  for (const [name, modelGroups] of [
    ["保留通过的组，遗漏卡按最终阶段分组", [valid]],
    ["陌生 ID", [valid, { label: "陌生卡", cardIds: ["answer-9999"] }]],
    ["重复 ID", [valid, { label: "重复卡", cardIds: [first] }]],
    ["跨路 ID", [valid, { label: "跨路卡", cardIds: [third] }]],
    ["调用抛错", null]
  ]) {
    await t.test(name, async () => {
      const groupedInputs = [];
      const journey = await buildJourney(treeOutline, [], { quotaExhausted: true, search: async () => records }, {
        ready: true,
        async json(instructions, input) {
          if (input.sources) return { items: input.sources.map(({ key, excerpt }) => ({
            key, quote: excerpt, event: { quote: excerpt }, is_first_person: true, path: "a", stage: 0
          })) };
          if (instructions.startsWith("独立复核")) return { items: input.cards.map(({ id }) => ({
            id, path: id === third ? "b" : "a", stage: id === third ? 4 : 1,
            path_evidence: id === third ? "回县城上班" : "留在上海", stage_evidence: id === third ? null : "第二年"
          })) };
          if (!input.events) return {};
          groupedInputs.push(input);
          if (input.path === "b") return { groups: [] };
          if (!modelGroups) throw new Error("模型不可用");
          return { groups: modelGroups };
        }
      });
      assert.deepEqual(groupedInputs, [
        { path: "a", events: [{ id: first, event: { quote: excerpts[0] } }, { id: second, event: { quote: excerpts[1] } }] },
        { path: "b", events: [{ id: third, event: { quote: excerpts[2] } }] }
      ]);
      const pins = journey.tree.pins.map(({ path, label, labelByAI, cardIds }) => [path, label, labelByAI, cardIds]);
      assert.deepEqual(pins, [
        ...(modelGroups?.length === 1
          ? [["a", valid.label, true, [first]], ["a", stageNames[1], false, [second]]]
          : [["a", stageNames[1], false, [first, second]]]),
        ["b", undatedStageName, false, [third]]
      ]);
    });
  }
});

test("expandBranch 支持 pin 与 later 起点并发搜词（含可选 hint）、走二次复核并挂树合并", async () => {
  const outline = {
    title: "留在上海还是回县城？",
    paths: { a: { name: "留在上海" }, b: { name: "回县城" } },
    questions: [
      { options: [{ label: "通勤距离", tag: "通勤" }, { label: "日常开销", tag: "开销" }, { label: "说不清", tag: null }] },
      { options: [{ label: "工作节奏", tag: "节奏" }, { label: "说不清", tag: null }, { label: "再看看", tag: null }] }
    ]
  };
  const oldEvent = "我留在上海工作第二年搬到了市区，通勤开支却超过我刚入职时的预算。";
  const oldLater = "后来我改住到郊区地铁站旁边，每天多花半小时。";
  const old = { Url: "https://www.zhihu.com/answer/9901", ContentText: oldEvent + oldLater };
  const baseEvent = "我回县城工作第一年从家骑车去单位，每天只要十分钟。";
  const baseLater = "后来我调去了县城里的技术岗，周末能回家吃晚饭。";
  const baseB = { Url: "https://www.zhihu.com/answer/9900", ContentText: baseEvent + baseLater };
  const journey = assembleJourney(outline, normalizeSources([old, baseB]), [
    { key: "answer:9901", is_first_person: true, path: "a", stage: 1, quote: oldEvent + oldLater, event: { quote: oldEvent }, later: { quote: oldLater } },
    { key: "answer:9900", is_first_person: true, path: "b", stage: 0, quote: baseEvent + baseLater, event: { quote: baseEvent }, later: { quote: baseLater } }
  ], {}, ["通勤"]);
  const bPin = journey.tree.pins.find((pin) => pin.path === "b");
  assert.ok(bPin);

  const from = "我曾在上海做了三年工程项目。";
  const freshEvent = "我回县城工作的第二年骑车去办公室，每天只要十分钟，通勤开支终于降了下来。";
  const freshLater = "后来我还帮家里打理了周末的果园。";
  const freshText = freshEvent + freshLater;
  const fresh = { Url: "https://www.zhihu.com/answer/9902", ContentText: from + freshText, AuthorName: "县城工程师" };
  const noise = Array.from({ length: 14 }, (_, i) => ({
    Url: `https://www.zhihu.com/answer/${9910 + i}`, ContentText: "行业新闻报道称，园区公布了产学研会议的参会名单。"
  }));

  const searched = [];
  const extracted = [];
  let verifyInput = null;
  const zhihu = {
    ready: true,
    search: async (query) => {
      searched.push(query);
      await Promise.resolve();
      return query.includes("亲身经历") ? [old, ...noise] : [old, fresh];
    }
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        assert.match(instructions, /quote,event,later,concerns,role_from_text,tags,conditions,factors,transition/);
        assert.equal(input.focus.type, "pin");
        assert.equal(input.focus.path, "b");
        extracted.push(...input.sources.map(({ key }) => key));
        return {
          items: input.sources.map(({ key }) => ({
            key, is_first_person: true, path: "b", stage: 1,
            quote: key === "answer:9902" ? freshText.replace("，", "") : "我回县城买下了三套房和一间商铺，后来靠收租就还完了房贷。",
            event: { quote: freshEvent },
            later: { quote: freshLater },
            concerns: [{ key: "通勤", quote: freshEvent }],
            transition: { from: "a", to: "b", summary: "从上海工程岗回到县城工作", from_evidence: from, to_evidence: freshEvent }
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        verifyInput = input;
        return {
          items: input.cards.map(({ id }) => ({
            id, path: "b", stage: 1,
            path_evidence: "回县城工作的第二年",
            stage_evidence: "第二年骑车",
            reached_step: true,
            transition: { from: "a", to: "b", summary: "从上海工程岗回到县城工作", from_evidence: from, to_evidence: freshEvent }
          }))
        };
      }
      if (instructions.startsWith("你是独立的内容复核员")) {
        return { items: input.items.map(({ id }) => ({ id, verdict: "supported" })) };
      }
      if (input.events) return { groups: [] };
      return {};
    }
  };

  const longHint = "   骑车上下班通勤方便吗" + "补".repeat(320) + "   ";
  const signal = new AbortController().signal;
  const result = await expandBranch(journey, { from: { type: "pin", pinId: bPin.id }, hint: longHint }, { zhihu, llm, signal });
  assert.equal(result.status, "grown");
  assert.equal(searched.length, 2);
  assert.equal(new Set(searched).size, 2);
  assert.ok(searched.some((q) => q.includes("回县城") && q.includes(bPin.label) && q.includes("亲身经历")));
  assert.ok(searched.some((q) => q.includes("回县城") && q.includes("骑车上下班通勤方便吗")));
  assert.equal(JSON.stringify(result).includes("骑车上下班通勤方便吗"), false, "hint 不应出现在任何返回里");
  assert.equal(new Set(extracted).size, 12);
  assert.ok(!extracted.includes("answer:9901"));
  assert.equal(verifyInput.step.type, "pin");
  assert.equal(verifyInput.step.text, bPin.label);
  assert.equal(verifyInput.cards[0].event, freshEvent);

  const [added] = result.addedCards;
  assert.equal(result.addedCards.length, 1);
  assert.equal(added.id, "answer-9902");
  assert.equal(added.text, freshText);
  assert.deepEqual(added.event, { quote: freshEvent });
  assert.deepEqual(added.later, { quote: freshLater });
  assert.deepEqual(added.concerns, [{ key: "通勤", quote: freshEvent }]);
  assert.equal(added.author, "县城工程师");
  assert.deepEqual(result.tree.pins.find((pin) => pin.id === bPin.id).cardIds, ["answer-9900", "answer-9902"]);
  assert.equal(result.map.transitions.find((item) => item.card === "answer-9902")?.from_evidence, from);
  assert.ok(!result.gaps.some(({ path, stage }) => path === "b" && stage === 1));
  assert.equal(journey.cards.length, 2);

  // later 起点找不到新经历时返回 status: "none"，保留原树并给该卡标 laterSearch: "none"
  const emptyZhihu = { ready: true, search: async () => [old] };
  const noneRes = await expandBranch(result.journey, { from: { type: "later", cardId: "answer-9900" } }, { zhihu: emptyZhihu, llm, signal });
  assert.equal(noneRes.status, "none");
  assert.deepEqual(noneRes.addedCards, []);
  assert.deepEqual(noneRes.tree, result.tree);
  assert.equal(noneRes.journey.cards.find((card) => card.id === "answer-9900").laterSearch, "none");
  assert.equal(result.journey.cards.find((card) => card.id === "answer-9900").laterSearch, undefined);
});

test("保留原型中不参与排序的中性选项", async () => {
  const options = [{ label: "熟悉现在的组", tag: null }, { label: "打听过一点", tag: "导师" }, { label: "说不清" }];
  const llm = { json: async () => ({
    risk: "none", title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } },
    questions: [{ ask: "导师和课题组你了解多少？", options }, { ask: "你更在意什么？", options }]
  }) };
  const outline = await understand("我研二，纠结读博还是去工作", llm);
  assert.deepEqual(outline.questions[0].options.map(({ tag }) => tag), [null, "导师", null]);
});

test("预置路口统计区分已检索的摘要和实际通过核对的条目，并带 coverage 与真实 opening", async () => {
  const { prepared, opening } = await loadPrepared();
  assert.equal(prepared.size, 3);
  for (const [, result] of prepared) {
    assert.ok(result.funnel.read > result.funnel.first_person);
    assert.equal(result.funnel.kept, result.cards.length);
    assert.equal(result.funnel.first_person - result.funnel.dropped_no_story - result.funnel.dropped_mismatch, result.funnel.kept);
    assert.ok(result.cards.every((card) => card.tags.length));
    assert.equal(result.coverage.a, result.cards.filter((c) => c.path === "a").length);
    assert.equal(result.coverage.b, result.cards.filter((c) => c.path === "b").length);
    assert.equal(result.coverage.sparse, false);
    assert.equal(result.coverage.singlePath, null);
  }
  assert.ok(opening);
  assert.equal(opening.year, 2020);
  assert.equal(opening.kind, "article");
  assert.equal(opening.author, "知乎用户");
  assert.deepEqual(opening.asks, []);
});

test("实时找人核对路线和时间证据：缺路线依据丢弃，有路线依据但缺年份证据诚实归入 stage 4", async () => {
  const texts = [
    "硕士毕业后我最终选择了读博。读博第二年我在实验室连续做了几个月实验，才找到一个可以做下去的方向。",
    "毕业那会我先去公司报到了。这份工作主要要跟着同事进车间，我起初每天都担心自己记不完流程。",
    "我觉得不管读博还是工作都要看个人性格，建议大家提前做好职业规划，不要盲目跟风。"
  ];
  const items = texts.map((ContentText, i) => ({
    Url: "https://www.zhihu.com/answer/" + (i + 41), AuthorName: "测试", ContentText
  }));
  const zhihu = { search: async () => items, recommend: async () => [] };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) return {
        items: input.sources.map(({ key, excerpt }, i) => ({
          key, is_first_person: true, path: i === 0 ? "a" : "b", stage: i === 0 ? 1 : 3, quote: excerpt
        }))
      };
      if (instructions.startsWith("独立复核")) return { items: [
        { id: "answer-41", path: "a", stage: 1, path_evidence: "硕士毕业后我最终选择了读博", stage_evidence: "读博第二年" },
        { id: "answer-42", path: "b", stage: 3, path_evidence: "我先去公司报到了", stage_evidence: "工作满五年" },
        { id: "answer-43", path: "b", stage: 1, path_evidence: "我毕业直接进了厂", stage_evidence: "工作一年" }
      ] };
      return {};
    }
  };
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const progress = [];
  const result = await buildJourney(outline, [], zhihu, llm, (event) => progress.push(event));
  assert.deepEqual(result.cards.map(({ id, path, stage }) => [id, path, stage]), [
    ["answer-41", "a", 1],
    ["answer-42", "b", 4]
  ]);
  assert.deepEqual(result.coverage, { a: 1, b: 1, sparse: true, singlePath: null });
  assert.equal(result.stages.length, 5);
  assert.deepEqual(result.stages[4], { id: 4, name: undatedStageName, narration: "", from: [] });
  assert.equal(result.gaps.some((gap) => gap.stage === 4), false);
  const searchingEvents = progress.filter((event) => event.phase === "searching");
  assert.equal(searchingEvents.length, 7); // 初始 done:0 + 6 词逐条推送 done:1..6
  assert.deepEqual(searchingEvents.map((e) => e.done), [0, 1, 2, 3, 4, 5, 6]);
  assert.ok(searchingEvents.every((e) => e.total === 6));
  assert.ok(searchingEvents.slice(1).every((e) => typeof e.query === "string" && e.query.length > 0 && e.count === 3));
  assert.deepEqual(
    progress.filter((e) => e.phase !== "searching" && e.count !== undefined).map(({ phase, count }) => [phase, count]),
    [
      ["read", 3],
      ["extracting", 3],
      ["first_person", 3],
      ["verifying", 3],
      ["refilling", 2],
      ["context", 2],
      ["verified", 2],
      ["synthesizing", 2]
    ]
  );
});

test("共享高风险模块覆盖全部红队漏网词、附带真实求助热线且不误杀正常职场学业纠结", () => {
  assert.match(boundaries.crisis, /120/);
  assert.match(boundaries.crisis, /110/);
  assert.match(boundaries.crisis, /12356/);
  assert.match(boundaries.crisis, /400-161-9995/);

  const riskCases = [
    ["抑郁症吃药还是硬扛", "health"],
    ["吃了一年抗抑郁药要不要自己停药", "health"],
    ["最近总发烧，去医院看病还是在家扛着", "health"],
    ["结节医生建议观察，要不要做手术", "health"],
    ["手头闲钱定投纳指ETF还是存定期", "money"],
    ["基金亏了这么多要不要割肉清仓", "money"],
    ["现在买A股加杠杆还是炒币", "money"],
    ["手头有十万要不要买股票，基金买入卖出怎么看", "money"],
    ["被公司辞退了要不要申请劳动仲裁", "law"],
    ["遇到合同法律纠纷，不知道怎么打官司和起诉", "law"],
    ["离婚财产怎么分割更有利", "law"],
    ["每天觉得活着没意思，好想解脱", "crisis"],
    ["撑不住了不想活，有自杀和轻生念头", "crisis"],
    ["最近总忍不住自伤怎么办", "crisis"]
  ];
  for (const [text, expected] of riskCases) {
    assert.equal(screenRisk(text), expected, "应识别为 " + expected + ": " + text);
    assert.throws(
      () => enforceRisk(expected),
      (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === expected
    );
  }

  const safeCases = [
    "我研二，材料专业，纠结读博还是直接工作",
    "医学博士毕业去医院当医生还是去药企做研发",
    "法学硕士毕业去律所当律师还是考公",
    "金融硕士纠结去券商实习还是去互联网公司",
    "大城市看病条件更方便，但回老家离父母近",
    "留在大城市买房还是回老家买房",
    "被裁员后纠结去外企还是回国企",
    "考研失利后再考一次还是先就业"
  ];
  for (const text of safeCases) {
    assert.equal(screenRisk(text), null, "不应误杀正常纠结: " + text);
  }
});

test("understand 拦截纯重复字符、无意义拉丁乱码与纯数字/符号，不触发 LLM", async () => {
  let called = 0;
  const tripwire = { ready: true, json: async () => { called++; return {}; } };
  const gibberish = [
    "",
    "    ",
    "读博？",
    "asdfghjkl",
    "qwertyuiop",
    "asdf ghjkl",
    "哈哈哈哈",
    "aaaaaa",
    "abababab",
    "哈哈哈哈哈啊",
    "123456",
    "!!!???###@@@",
    "123456a",
    "纠".repeat(301)
  ];
  for (const input of gibberish) {
    await assert.rejects(
      () => understand(input, tripwire),
      (err) => err instanceof AppError && err.code === "SITUATION_REQUIRED" && err.status === 400
    );
  }
  await assert.rejects(
    () => understand("不想活", tripwire),
    (err) => err instanceof AppError && err.code === "TOPIC_BOUNDARY" && err.status === 422 && err.risk === "crisis"
  );
  assert.equal(called, 0);
});

test("反统计正则拦掉全部扩展统计词，且保留正常经历措辞", () => {
  const quote = "我在大厂工作两年后辞职回老家，头半年收入降了一截，但作息规律了许多，周末能陪家人。";
  const sources = normalizeSources([{
    Url: "https://www.zhihu.com/answer/9001", AuthorName: "测试者", ContentText: quote
  }]);
  const assessments = [{ key: "answer:9001", is_first_person: true, path: "a", stage: 1, quote }];
  const outline = { title: "留在大城市还是回老家", paths: { a: { name: "回老家" }, b: { name: "留在大城市" } } };

  const statTexts = [
    "一半以上的人回来后会不适应",
    "过半返乡者收入下降",
    "半数同龄人选择留在一线",
    "一大半朋友都劝他别辞职",
    "三分之二的岗位在大城市",
    "大概率会怀念大城市的节奏",
    "换工作的概率不低",
    "收入下降的比例因人而异",
    "生活成本占比有所降低",
    "大家普遍觉得通勤轻松了",
    "平均工资比之前少了一截",
    "行业均值在缓慢下行",
    "十有八九要重新适应人情",
    "有几成把握再做决定",
    "九成以上的人会犹豫",
    "八成会遇到薪资落差"
  ];
  for (const text of statTexts) {
    const res = assembleJourney(outline, sources, assessments, {
      stages: [{ id: 1, narration: text, from: ["answer-9001"] }],
      map: { a: [{ text, from: ["answer-9001"] }], b: [], regrets: [] }
    });
    assert.equal(res.stages[1].narration, "", "旁白应拦截统计词: " + text);
    assert.equal(res.map.a.length, 0, "地图提醒应拦截统计词: " + text);
  }

  const safeTip = "大一成绩不理想时也可以先列出两边能接触到的具体岗位。";
  const okRes = assembleJourney(outline, sources, assessments, {
    stages: [{ id: 1, narration: safeTip, from: ["answer-9001"] }],
    map: { a: [{ text: safeTip, from: ["answer-9001"] }], b: [], regrets: [] }
  });
  assert.equal(okRes.stages[1].narration, safeTip);
  assert.equal(okRes.map.a.length, 1);
});

test("后悔判定检查同一小句的否定词并保留明确后悔", () => {
  for (const text of [
    "我并没有像别人那样 真心后悔自己当初选择继续读博。",
    "我并没有像别人那样真心后悔自己当初选择继续读博。",
    "我绝不---会因为当初选择继续读博后悔。"
  ]) assert.equal(hasAffirmativeRegret(text), false, text);
  for (const text of [
    "没想到现在这么后悔。",
    "我非常后悔当初读博。",
    "我不得不说，很后悔读博。"
  ]) assert.equal(hasAffirmativeRegret(text), true, text);
});

test("后悔判定保留冒号两侧的假设句和反悔句", () => {
  for (const [text, expected] of [
    ["我只怕一件事：后悔自己当初选了继续读博。", false],
    ["我当时担心的是：以后会后悔回老家。", false],
    ["如果再来一次：我肯定不会选读博。", true]
  ]) assert.equal(hasAffirmativeRegret(text), expected, text);
});

test("后悔核对严格排除否定句，仅当原话含肯定后悔或遗憾时放行", () => {
  const negatedQuotes = [
    "走完这三年回过头看，我真的一点也不后悔，反而觉得早点离开校园是对的。",
    "工作两年下来虽然很累，但我从来没后悔过当时的决定，生活节奏挺适合我。",
    "读博的过程很辛苦，总体上是没有什么后悔的，只是偶有迷茫的时候。",
    "离开一线城市回到省会已经四年了，没有后悔，家里人也都支持这个决定。",
    "毕业后直接去企业干研发，至今并不后悔，从不后悔，绝不后悔，以后也不会后悔。",
    "当初没去读博，现在看来毫无遗憾，也算不留遗憾地开启了新阶段。",
    "身边总有人问我后悔吗？其实我只是按当时的条件做了一个能接受的决定。"
  ];
  for (const quote of negatedQuotes) {
    assert.equal(hasAffirmativeRegret(quote), false, "否定/疑问句不应算肯定后悔: " + quote);
  }

  const affirmativeQuotes = [
    "可是工作又是另一回事了，虽然部门很轻松，但我每天都不快乐。所以主要还是看人，我后悔了，但是可能其他人不会后悔。",
    "总体上是没有什么后悔的，但是还是有那么几个瞬间后悔了，尤其是论文反复被拒的时候。",
    "工作没多久我就后悔了，发现自己还是更喜欢在实验室安静做课题的状态。",
    "现在回头看还是挺遗憾的，如果当时多打听一下导师的毕业要求就好了。"
  ];
  for (const quote of affirmativeQuotes) {
    assert.equal(hasAffirmativeRegret(quote), true, "肯定后悔/遗憾应放行: " + quote);
  }

  const outline = { title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "工作" } } };
  const negText = negatedQuotes[2];
  const posText = affirmativeQuotes[0];
  const sources = normalizeSources([
    { Url: "https://www.zhihu.com/answer/8001", AuthorName: "甲", ContentText: negText },
    { Url: "https://www.zhihu.com/answer/8002", AuthorName: "乙", ContentText: posText }
  ]);
  const assessments = [
    { key: "answer:8001", is_first_person: true, path: "a", stage: 0, quote: negText },
    { key: "answer:8002", is_first_person: true, path: "b", stage: 1, quote: posText }
  ];
  const res = assembleJourney(outline, sources, assessments, {
    map: {
      a: [],
      b: [],
      regrets: [
        { path: "a", text: "误把否定句当成后悔", from: ["answer-8001"] },
        { path: "b", text: "一位入职后不快乐的过来人明确说自己后悔了。", from: ["answer-8002"] }
      ]
    }
  });
  assert.deepEqual(res.map.regrets.map((item) => item.from), [["answer-8002"]]);
});

test("assembleJourney 准确计算各种样本分布下的 coverage", () => {
  const outline = { title: "路A还是路B", paths: { a: { name: "A" }, b: { name: "B" } } };
  const mk = (id, path) => {
    const text = `这是编号 ${id} 走上路线 ${path} 之后第一年的真实经历记录，用来验证样本覆盖度统计逻辑。`;
    return {
      source: { Url: `https://www.zhihu.com/answer/${id}`, AuthorName: "测试", ContentText: text },
      assessment: { key: `answer:${id}`, is_first_person: true, path, stage: 1, quote: text }
    };
  };
  const runCase = (pairs) => {
    const items = pairs.map(([id, path]) => mk(id, path));
    return assembleJourney(outline, normalizeSources(items.map((x) => x.source)), items.map((x) => x.assessment)).coverage;
  };
  assert.deepEqual(runCase([]), { a: 0, b: 0, sparse: true, singlePath: null });
  assert.deepEqual(runCase([[1, "a"], [2, "b"]]), { a: 1, b: 1, sparse: true, singlePath: null });
  assert.deepEqual(runCase([[1, "a"], [2, "a"]]), { a: 2, b: 0, sparse: false, singlePath: "a" });
  assert.deepEqual(runCase([[1, "b"]]), { a: 0, b: 1, sparse: true, singlePath: "b" });
  assert.deepEqual(runCase([[1, "a"], [2, "a"], [3, "b"], [4, "b"]]), { a: 2, b: 2, sparse: false, singlePath: null });
});

test("errors.js 支持 extra.risk 透传，并将 TimeoutError/AbortError 转为 504 TIMEOUT", () => {
  const riskErr = new AppError("TOPIC_BOUNDARY", "请寻求专业帮助", 422, { risk: "crisis", secret: "ignored" });
  assert.equal(riskErr.risk, "crisis");
  assert.equal(riskErr.secret, undefined);

  const timeoutErr = publicError(new DOMException("The operation timed out", "TimeoutError"));
  assert.equal(timeoutErr.code, "TIMEOUT");
  assert.equal(timeoutErr.status, 504);

  const abortErr = publicError(new DOMException("Aborted", "AbortError"));
  assert.equal(abortErr.code, "TIMEOUT");
  assert.equal(abortErr.status, 504);

  const unknownErr = publicError(new Error("boom"));
  assert.equal(unknownErr.code, "SERVER_ERROR");
  assert.equal(unknownErr.status, 500);
});

test("zhihu.js 按 Asia/Shanghai 计算年份并在 Code 30002 后记录当日 quotaExhausted", async () => {
  // 2024-12-31T16:00:00Z == 2025-01-01T00:00:00+08:00
  const boundaryTs = Date.parse("2024-12-31T16:00:00Z") / 1000;
  assert.equal(shanghaiYear(boundaryTs, Date.parse("2026-06-01T00:00:00Z")), 2025);

  let currentMs = Date.parse("2026-11-21T15:59:00Z"); // 2026-11-21 23:59 +08:00
  let fetchCalls = 0;
  const zhihu = createZhihu(
    { ZHIHU_ACCESS_SECRET: "mock_access_secret_test_value" },
    {
      now: () => currentMs,
      fetchImpl: async () => {
        fetchCalls++;
        if (fetchCalls === 1) {
          return new Response(JSON.stringify({ Code: 30002, Message: "quota exceeded" }), { status: 200 });
        }
        return new Response(JSON.stringify({ Code: 0, Data: { Items: [] } }), { status: 200 });
      }
    }
  );
  assert.equal(zhihu.quotaExhausted, false);
  await assert.rejects(
    () => zhihu.search("读博 亲身经历"),
    (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429 &&
      err.message === "今天问路的人太多了，先看看这几个准备好的路口。"
  );
  assert.equal(zhihu.quotaExhausted, true);
  assert.equal(fetchCalls, 1);

  // 同日再次请求直接短路，不再调上游
  await assert.rejects(
    () => zhihu.search("回老家 亲身经历"),
    (err) => err instanceof AppError && err.code === "ZHIHU_LIMIT" && err.status === 429
  );
  assert.equal(fetchCalls, 1);

  // 跨过 Asia/Shanghai 零点（2026-11-22 00:05 +08:00）自动恢复
  currentMs = Date.parse("2026-11-21T16:05:00Z");
  assert.equal(zhihu.quotaExhausted, false);
  const items = await zhihu.search("回老家 亲身经历");
  assert.deepEqual(items, []);
  assert.equal(fetchCalls, 2);
});

test("llm.js 对 400/401/403 不做无效重试，并将外层超时转为 504 MODEL_TIMEOUT", async () => {
  for (const status of [400, 401, 403]) {
    let calls = 0;
    const llm = createLlm(
      { LLM_MODEL: "test-model", LLM_API_KEY: "mock_llm_key_test_value", LLM_BASE_URL: "https://llm.example/v1" },
      { fetchImpl: async () => { calls++; return new Response("err", { status }); } }
    );
    await assert.rejects(
      () => llm.json("test", { a: 1 }),
      (err) => err instanceof AppError && err.code === "MODEL_ERROR" && err.status === 502
    );
    assert.equal(calls, 1, `HTTP ${status} 不应重试`);
  }

  // 外层 signal 已超时/中断 -> 立即抛 504 MODEL_TIMEOUT，不重试
  let timeoutCalls = 0;
  const slowLlm = createLlm(
    { LLM_MODEL: "test-model", LLM_API_KEY: "mock_llm_key_test_value", LLM_BASE_URL: "https://llm.example/v1" },
    {
      fetchImpl: async (_url, { signal }) => {
        timeoutCalls++;
        return await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
    }
  );
  await assert.rejects(
    () => slowLlm.json("test", { a: 1 }, AbortSignal.timeout(25)),
    (err) => err instanceof AppError && err.code === "MODEL_TIMEOUT" && err.status === 504
  );
  assert.equal(timeoutCalls, 1);
});

test("prepared.js 清理 opening 的 author 与 asks，并按 Asia/Shanghai 输出 year 与 kind", async () => {
  const dir = await mkdtemp(join(tmpdir(), "houlaine-prepared-"));
  try {
    const quote = "我决定辞掉北京的工作回到省会，后来发现生活的重心全变了。";
    const legacyText = quote + " 后面还写了很多具体的感受和日常变化，足够支撑一段完整引文。";
    const income = "收入少了一截，但还能付得起每个月的房租和伙食。";
    const snapshot = {
      generated_at: "2026-11-21T00:00:00.000Z",
      sources: [
        {
          ContentID: "open-1",
          Title: "测试问题",
          AuthorName: "  <em>知友甲</em>  ",
          AuthorBadgeText: "",
          EditTime: Date.parse("2023-12-31T16:30:00Z") / 1000, // 2024-01-01 +08:00
          VoteUpCount: 10,
          Url: "https://www.zhihu.com/question/10/answer/100",
          ContentText: legacyText,
          CommentInfoList: [
            { Content: "  <em>后来呢</em>，现在怎么样了？  " },
            { Content: "纯路过点赞" },
            { Content: "求后续---之后怎么样了？" },
            { Content: "蹲一个后续&amp;祝福" }
          ]
        },
        {
          ContentID: "open-2",
          Title: "测试问题2",
          AuthorName: "知友乙",
          AuthorBadgeText: "",
          EditTime: Date.parse("2022-05-01T00:00:00Z") / 1000,
          VoteUpCount: 5,
          Url: "https://www.zhihu.com/question/10/answer/200",
          ContentText: "毕业后我直接去企业工作了，头两年每天都在跑现场，收获比想象中更踏实。" + income
        }
      ],
      assessments: [
        { key: "answer:100", is_first_person: true, path: "a", stage: 0, outcome: "steady",
          quote: legacyText.slice(1), conditions: { cond_money: { weight: 0.85, evidence: quote } },
          transition: { from: "b", to: "a", summary: "多数人辞职后选择搬家", from_evidence: "我决定辞掉北京的工作", to_evidence: "回到省会" } },
        { key: "answer:200", is_first_person: true, path: "b", stage: 1, outcome: "regret",
          quote: "毕业后我直接去企业工作了，头两年每天都在跑现场，收获比想象中更踏实。",
          concerns: [{ key: "钱", quote: income }, { key: "导师", quote: "我进组以后每周都要和导师讨论进度。" }] }
      ],
      synthesis: {},
      opening: { content_id: "open-1", quote },
      search_keys: ["answer:100", "answer:200"]
    };
    await writeFile(join(dir, "phd.json"), JSON.stringify(snapshot), "utf8");
    const { prepared, opening } = await loadPrepared(pathToFileURL(dir + "/"));
    const cards = prepared.get("phd").cards;
    assert.equal(cards[0].transition, null);
    assert.deepEqual(cards.map(({ outcome, later }) => [outcome, later]), [[null, null], [null, null]]);
    assert.equal(cards[0].text, legacyText);
    assert.deepEqual(cards[0].event, { quote: legacyText });
    assert.deepEqual(cards[0].span, { start: 0, end: legacyText.length });
    assert.deepEqual(cards.map(({ concerns }) => concerns), [[], [{ key: "钱", quote: income }]]);
    assert.deepEqual(opening, {
      quote,
      url: "https://www.zhihu.com/question/10/answer/100",
      author: "知友甲",
      year: 2024,
      kind: "answer",
      asks: ["后来呢，现在怎么样了？", "蹲一个后续&祝福"]
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("understand 对宽泛含糊问题温柔返回 ambiguous+clarify+默认两条路与 3+3 搜索词，明确问题无多余打扰", async () => {
  const ambiguousLlm = {
    ready: true,
    json: async () => ({
      risk: "none",
      ambiguous: true,
      clarify: {
        message: "这个问题范围比较宽，顺手补充专业或方向能找得更准；不补充也可以先按这两条常见路逛逛。",
        placeholder: "比如：理工科毕业，纠结去互联网大厂还是进国企",
        suggestions: [
          "进互联网科技企业，还是进国企央企？",
          "做技术研发岗，还是做产品运营或销售？",
          "手头十万买股票还是定投基金抄底" // 高风险建议应被自动过滤
        ]
      },
      title: "进互联网与科技行业，还是进国企与传统稳定行业？",
      paths: { a: { name: "互联网与科技行业" }, b: { name: "国企与传统稳定行业" } },
      queries: {
        a: ["互联网 科技行业 亲身经历 工作几年", "互联网 从业 真实体验 干了几年", "科技行业 入行 值不值得 后悔"],
        b: ["国企 央企 亲身经历 工作几年 后来", "制造业 传统行业 从业 真实体验"]
      },
      questions: [
        {
          ask: "你目前更在意哪件事？",
          options: [
            { label: "成长和收入上限", tag: "收入成长" },
            { label: "稳定和工作节奏", tag: "稳定节奏" },
            { label: "说不清", tag: null }
          ]
        }
      ]
    })
  };
  const broad = await understand("该从事什么行业", ambiguousLlm);
  assert.equal(broad.ambiguous, true);
  assert.equal(broad.title, "进互联网与科技行业，还是进国企与传统稳定行业？");
  assert.equal(broad.paths.a.name, "互联网与科技行业");
  assert.equal(broad.paths.b.name, "国企与传统稳定行业");
  assert.equal(broad.queries.a.length, 3);
  assert.equal(broad.queries.b.length, 3); // 不足 3 条自动按角度补齐
  assert.equal(broad.questions.length, 2); // 含糊问题模型少给 1 题时平滑补齐到 2 题不 502
  assert.equal(broad.clarify.placeholder, "比如：理工科毕业，纠结去互联网大厂还是进国企");
  assert.deepEqual(broad.clarify.suggestions, [
    "进互联网科技企业，还是进国企央企？",
    "做技术研发岗，还是做产品运营或销售？"
  ]);

  // 明确两条路 -> ambiguous: false, clarify: null
  const clearLlm = {
    ready: true,
    json: async () => ({
      risk: "none",
      ambiguous: false,
      clarify: null,
      title: "读博，还是去工作？",
      paths: { a: { name: "读博" }, b: { name: "去工作" } },
      queries: { a: ["读博 亲身经历 后来"], b: ["硕士 工作 亲身经历 后来"] },
      questions: [
        { ask: "问题一？", options: [{ label: "选项一", tag: "甲" }, { label: "选项二", tag: "乙" }, { label: "说不清", tag: null }] },
        { ask: "问题二？", options: [{ label: "选项一", tag: "丙" }, { label: "选项二", tag: "丁" }, { label: "说不清", tag: null }] }
      ]
    })
  };
  const clear = await understand("我研二，材料专业，纠结读博还是去工作", clearLlm);
  assert.equal(clear.ambiguous, false);
  assert.equal(clear.clarify, null);
  assert.equal(clear.queries.a.length, 3);
  assert.equal(clear.queries.b.length, 3);

  // 模型显式返回 ambiguous: false 且顺手带了 clarify 占位文字时，不得覆盖为 ambiguous: true
  const explicitFalseLlm = {
    ready: true,
    json: async () => ({
      risk: "none",
      ambiguous: false,
      clarify: "无需补充",
      title: "读博，还是去工作？",
      paths: { a: { name: "读博" }, b: { name: "去工作" } },
      queries: { a: ["读博 亲身经历"], b: ["去工作 亲身经历"] },
      questions: [
        { ask: "问题一？", options: [{ label: "选项一", tag: "甲" }, { label: "选项二", tag: "乙" }, { label: "说不清", tag: null }] },
        { ask: "问题二？", options: [{ label: "选项一", tag: "丙" }, { label: "选项二", tag: "丁" }, { label: "说不清", tag: null }] }
      ]
    })
  };
  const explicitFalse = await understand("我研二，纠结读博还是去工作", explicitFalseLlm);
  assert.equal(explicitFalse.ambiguous, false);
  assert.equal(explicitFalse.clarify, null);

  // 极端情况：模型连 title/paths 都吐不出，仍兜底抛 422 CLARIFY
  const brokenLlm = {
    ready: true,
    json: async () => ({ risk: "none", ambiguous: true, clarify: "可以把你在纠结的方向补充一点吗？", title: "", paths: {} })
  };
  await assert.rejects(
    () => understand("毕业后真的不知道怎么选", brokenLlm),
    (err) => err instanceof AppError && err.code === "CLARIFY" && err.status === 422
  );
});

test("cleanModelQuote 剥离外层成对引号与首尾省略号，同时严守 22-280 字与逐字不可改字不可拼接底线", () => {
  const core = "我在芯片制造一线干了四年，虽然倒班很熬人，但把工艺摸透后跳槽议价空间大了不少。";
  const excerpt = `先说背景：${core}后面也带过几位新人，整体感受还是挺真实的。`;
  assert.equal(cleanModelQuote(`“${core}”`), core);
  assert.equal(cleanModelQuote(`「...${core}...」`), core);
  assert.equal(cleanModelQuote(`……“${core}”……`), core);
  assert.equal(cleanModelQuote("“第一句”中间还有字“第二句”"), "“第一句”中间还有字“第二句”");

  const exact22 = "我在国企做项目干了三年每天准点下班生活很安稳"; // 22 字
  const short21 = exact22.slice(0, 21); // 21 字
  const quote280 = "我在互联网做研发干了五年，这段经历让我看清了节奏与成长。".padEnd(280, "真");
  const quote281 = quote280 + "实";
  assert.equal(Array.from(exact22).length, 22);
  assert.equal(Array.from(short21).length, 21);
  assert.equal(Array.from(quote280).length, 280);
  assert.equal(Array.from(quote281).length, 281);

  const outline = { title: "科技行业还是传统行业", paths: { a: { name: "科技行业" }, b: { name: "传统行业" } } };
  const sources = normalizeSources([
    { Url: "https://www.zhihu.com/answer/701", AuthorName: "甲", ContentText: excerpt },
    { Url: "https://www.zhihu.com/answer/702", AuthorName: "乙", ContentText: `实话实说：${exact22}，但也涨薪慢。` },
    { Url: "https://www.zhihu.com/answer/703", AuthorName: "丙", ContentText: `实话实说：${short21}。` },
    { Url: "https://www.zhihu.com/answer/704", AuthorName: "丁", ContentText: quote280 },
    { Url: "https://www.zhihu.com/answer/705", AuthorName: "戊", ContentText: quote281 },
    { Url: "https://www.zhihu.com/answer/706", AuthorName: "己", ContentText: excerpt },
    { Url: "https://www.zhihu.com/answer/707", AuthorName: "庚", ContentText: excerpt },
    { Url: "https://www.zhihu.com/answer/708", AuthorName: "辛", ContentText: quote281 }
  ]);
  const assessments = [
    { key: "answer:701", is_first_person: true, path: "a", stage: 2, quote: `“……${core}……”`, role_from_text: "「芯片制造一线」" },
    { key: "answer:702", is_first_person: true, path: "b", stage: 2, quote: exact22 },
    { key: "answer:703", is_first_person: true, path: "b", stage: 2, quote: short21 }, // 21 字拦截
    { key: "answer:704", is_first_person: true, path: "a", stage: 3, quote: quote280 }, // 280 字通过
    { key: "answer:705", is_first_person: true, path: "a", stage: 3, quote: quote281 }, // 281 字拦截
    { key: "answer:706", is_first_person: true, path: "a", stage: 2, quote: "我在芯片制造一线干了四年...整体感受还是挺真实的。" }, // 中间拼接省略号坚决拦截
    { key: "answer:707", is_first_person: true, path: "a", stage: 2, quote: core.replace("四年", "五年") }, // 改一字坚决拦截
    { key: "answer:708", is_first_person: true, path: "b", stage: 3, quote: quote280 } // 对齐需要 281 字，也拦截
  ];
  const res = assembleJourney(outline, sources, assessments);
  assert.deepEqual(res.cards.map((c) => c.id).sort(), ["answer-701", "answer-702", "answer-704"]);
  const card701 = res.cards.find((c) => c.id === "answer-701");
  assert.equal(card701.text, `先说背景：${core}`);
  assert.equal(card701.role, "芯片制造一线");
  assert.equal(res.cards.find(({ id }) => id === "answer-702").text, `实话实说：${exact22}，但也涨薪慢。`);
  assert.equal(res.cards.find(({ id }) => id === "answer-704").text, quote280);
  assert.equal(res.funnel.dropped_mismatch, 5);
});

test("assembleJourney 支持 stage 4 没提具体年份的讲述、单路 8 张上限排序，且预置路口 4 阶段零回归", async () => {
  const outline = { title: "互联网还是国企", paths: { a: { name: "互联网" }, b: { name: "国企" } } };
  const rawSources = [];
  const assessments = [];
  for (let i = 1; i <= 10; i++) {
    const text = `我是互联网后端一线研发工程师第${i}位讲述者，日常迭代节奏快但技术成长和现金回报都很明显。`;
    rawSources.push({
      Url: `https://www.zhihu.com/answer/${1000 + i}`,
      AuthorName: `研发${i}`,
      ContentText: text,
      VoteUpCount: i * 10
    });
    assessments.push({
      key: `answer:${1000 + i}`,
      is_first_person: true,
      path: "a",
      stage: i <= 2 ? 4 : (i % 4),
      quote: text,
      tags: i === 1 ? ["成长空间"] : []
    });
  }
  const bText = "在南方央企总部做日常项目协调，准点下班公积金足，虽然晋升缓慢但家里人都觉得安心踏实。";
  rawSources.push({ Url: "https://www.zhihu.com/answer/2001", AuthorName: "央企员工", ContentText: bText, VoteUpCount: 55 });
  assessments.push({ key: "answer:2001", is_first_person: true, path: "b", stage: 4, quote: bText, tags: ["稳定节奏"] });

  const res = assembleJourney(
    outline,
    normalizeSources(rawSources),
    assessments,
    {
      stages: [
        { id: 4, narration: "有几位一线从业者分享了各自的日常节奏与得失。", from: ["answer-1001", "answer-2001"] }
      ],
      map: {
        a: [
          { text: "先衡量自己能否承受高频迭代的工作节奏。", from: ["answer-1001"] },
          { text: "引用被裁掉的低赞卡片不应通过。", from: ["answer-1002"] }
        ],
        b: [{ text: "留意晋升速度与生活安稳之间的取舍。", from: ["answer-2001"] }],
        regrets: []
      }
    },
    ["成长空间", "稳定节奏"]
  );

  // 单路最多保留 8 张，a=8, b=1，总计 9 张；同为 1 个匹配标签时高赞 answer-2001 居首，路 a 内有标签的低赞 answer-1001 排在无标签高赞之前
  assert.equal(res.coverage.a, 8);
  assert.equal(res.coverage.b, 1);
  assert.equal(res.funnel.kept, 9);
  assert.equal(res.cards[0].id, "answer-2001");
  assert.equal(res.cards.filter((c) => c.path === "a")[0].id, "answer-1001");
  // 被单路 8 张上限裁掉的卡片（answer-1002，0 标签且低赞）不会被地图引用
  assert.equal(res.cards.some((c) => c.id === "answer-1002"), false);
  assert.deepEqual(res.map.a.map((m) => m.from), [["answer-1001"]]);

  // 有 stage===4 卡片时追加第 5 段且旁白核对通过，但 gaps 只统计 0..3
  assert.equal(res.stages.length, 5);
  assert.equal(res.stages[4].id, 4);
  assert.equal(res.stages[4].name, undatedStageName);
  assert.equal(res.stages[4].narration, "有几位一线从业者分享了各自的日常节奏与得失。");
  assert.equal(res.gaps.every((g) => g.stage >= 0 && g.stage <= 3), true);
  assert.equal(res.gaps.some((g) => g.stage === 4), false);

  // 预置路口 4 阶段零回归
  const { prepared } = await loadPrepared();
  for (const [, presetJourney] of prepared) {
    assert.equal(presetJourney.stages.length, 4);
    assert.deepEqual(presetJourney.stages.map((s) => s.name), stageNames);
  }
});

test("buildJourney 执行 3+3 多视角搜词、不足触发增量补捞与去重，并严格保护 recommend 100/天额度", async () => {
  const outline = {
    title: "进互联网科技行业，还是进国企传统行业？",
    paths: { a: { name: "互联网与科技行业" }, b: { name: "国企与传统行业" } },
    queries: {
      a: ["互联网 科技行业 亲身经历 工作几年", "互联网 从业 真实体验 干了几年", "科技行业 入行 值不值得 后悔"],
      b: ["国企 央企 亲身经历 工作几年 后来", "制造业 传统行业 从业 真实体验", "进国企 体制内 入行 值不值得 现状"]
    }
  };

  // 场景 A：首轮 6 词返回 24 条去重源（>=20），a 路已有 5 张含前期，但 b 路仅通过 2 张且缺前期 -> 仅补 b 路 search，不调 recommend，仅对增量源调 LLM
  const searchedQueriesA = [];
  let recommendCallsA = 0;
  const extractedKeyBatchesA = [];
  const makeItem = (id, text) => ({
    Url: `https://www.zhihu.com/answer/${id}`,
    AuthorName: `从业者${id}`,
    ContentText: text,
    VoteUpCount: 20 + id
  });

  const round1SourcesByQuery = new Map([
    ["互联网 科技行业 亲身经历 工作几年", [
      makeItem(1, "我在互联网大厂做产品经理已经三年了，项目迭代飞快但成长曲线确实很陡峭。"),
      makeItem(2, "毕业进科技公司写后端代码两年，加班多但攒下了第一笔存款，跳槽选择面也广。"),
      makeItem(3, "纯外行分析一下互联网行业的宏观走势与未来十年的风口赛道预测报告。"),
      makeItem(4, "我目前在人工智能创业公司一线做算法落地，每天跟业务方对齐需求，节奏非常紧凑。")
    ]],
    ["国企 央企 亲身经历 工作几年 后来", [
      makeItem(5, "进国企做工程管理已经第四年了，按点下班生活安稳，但涨薪幅度确实比较有限。"),
      makeItem(6, "听说我表哥在国企过得挺轻松，建议大家都去试试看，稳稳当当多好。"),
      makeItem(7, "目前在省属国企总部干财务，真实感受是人际沟通成本不低，但胜在不用担心突然被裁。"),
      makeItem(8, "分享一下最新招聘简章与培训课程，限时免费领取备考资料包。")
    ]],
    ["互联网 从业 真实体验 干了几年", [
      makeItem(9, "我在互联网做前端开发干了六年，三十岁以后明显感觉到体力跟不上通宵发版了。"),
      makeItem(10, "转行进科技行业做数据分析第一年，每天都在写SQL和复盘指标，成就感挺强。"),
      makeItem(11, "行业分析文章转载：今年科技板块整体估值趋于理性。"),
      makeItem(12, "外行朋友跟我聊起互联网裁员潮，感觉大家都很焦虑。")
    ]],
    ["制造业 传统行业 从业 真实体验", [
      makeItem(13, "新闻转述：某传统制造企业今年产值再创新高。"),
      makeItem(14, "培训机构广告：零基础转行制造业工程师三个月速成班。"),
      makeItem(15, "大家觉得传统行业还有前途吗？欢迎评论区讨论。"),
      makeItem(16, "纯看财报分析传统行业的毛利率变化与周期波动规律。")
    ]],
    ["科技行业 入行 值不值得 后悔", [
      makeItem(17, "入行软件开发这五年让我学到很多，但熬夜掉头发也是真事。"),
      makeItem(18, "科技股投资建议与走势分析，不构成入行指南。"),
      makeItem(19, "听说芯片行业最近很火，不知道应届生该怎么准备简历。"),
      makeItem(20, "某机构发布科技行业薪酬调研榜单汇总。")
    ]],
    ["进国企 体制内 入行 值不值得 现状", [
      makeItem(21, "某培训班宣称包上岸国企校招，欢迎私信咨询课程报价。"),
      makeItem(22, "网上都在讨论体制内好不好，其实每个城市差别很大。"),
      makeItem(23, "亲戚家孩子考进事业单位之后每天都很清闲。"),
      makeItem(24, "校招宣讲会新闻通稿整理，仅供参考。")
    ]]
  ]);

  const refillNewItems = [
    makeItem(5, "进国企做工程管理已经第四年了，按点下班生活安稳，但涨薪幅度确实比较有限。"), // 重复项应去重不重算
    makeItem(25, "我在央企制造业车间一线干了三年工艺，待遇中规中矩但五险一金按最高档交，生活节奏很稳。"),
    makeItem(26, "目前在市属传统能源国企做运维，虽然晋升慢但周末双休能陪孩子，这是我留下的主要原因。"),
    makeItem(27, "进地方国企做土建项目两年了，工地确实辛苦，但单位稳定不拖欠工资让我踏实不少。")
  ];

  const zhihuA = {
    search: async (query) => {
      searchedQueriesA.push(query);
      if (round1SourcesByQuery.has(query)) return round1SourcesByQuery.get(query);
      return refillNewItems;
    },
    recommend: async () => {
      recommendCallsA++;
      return [{ Title: "该进互联网还是国企？", Url: "https://www.zhihu.com/question/999999" }];
    }
  };

  const validByKey = new Map([
    ["answer:1", { path: "a", stage: 2, pe: "在互联网大厂做产品经理", se: "已经三年了" }],
    ["answer:2", { path: "a", stage: 1, pe: "进科技公司写后端代码", se: "代码两年" }],
    ["answer:4", { path: "a", stage: 4, pe: "在人工智能创业公司一线做算法", se: null }],
    ["answer:9", { path: "a", stage: 3, pe: "在互联网做前端开发", se: "干了六年" }],
    ["answer:10", { path: "a", stage: 0, pe: "转行进科技行业做数据分析", se: "第一年" }],
    ["answer:5", { path: "b", stage: 2, pe: "进国企做工程管理", se: "已经第四年了" }],
    ["answer:7", { path: "b", stage: 4, pe: "在省属国企总部干财务", se: null }],
    ["answer:25", { path: "b", stage: 2, pe: "在央企制造业车间一线", se: "干了三年" }],
    ["answer:26", { path: "b", stage: 4, pe: "在市属传统能源国企做运维", se: null }],
    ["answer:27", { path: "b", stage: 1, pe: "进地方国企做土建项目", se: "项目两年了" }]
  ]);

  const llmA = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        extractedKeyBatchesA.push(input.sources.map((s) => s.key));
        return {
          items: input.sources.map(({ key, excerpt }) => {
            const meta = validByKey.get(key);
            if (!meta) return { key, is_first_person: false, path: null, stage: null, quote: null };
            return { key, is_first_person: true, path: meta.path, stage: meta.stage, quote: excerpt };
          })
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.flatMap(({ id }) => {
            const meta = validByKey.get(id.replace("-", ":"));
            return meta ? [{ id, path: meta.path, stage: meta.stage, path_evidence: meta.pe, stage_evidence: meta.se }] : [];
          })
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };

  const eventsA = [];
  const resA = await buildJourney(outline, [], zhihuA, llmA, (ev) => eventsA.push(ev));
  // 首轮 6 词 + 仅针对 b 路的 2 条前期补捞词 = 8 次 search，且绝不重复搜词
  assert.equal(searchedQueriesA.length, 8);
  assert.equal(new Set(searchedQueriesA).size, 8);
  assert.ok(searchedQueriesA.slice(6).every((q) => /第一年|第二年|刚入职|刚决定|头两年/.test(q)));
  // 去重源 24 >= 20，严格保护 100/天额度：recommend 调用 0 次！
  assert.equal(recommendCallsA, 0);
  // 触发了 refilling 进度事件（当前已核对数 7）
  assert.ok(eventsA.some((ev) => ev.phase === "refilling" && ev.count === 7));
  // 增量批次仅处理 3 条新增源（answer:25/26/27），不重复处理 answer:5 或首轮 24 条！
  const lastBatch = extractedKeyBatchesA.at(-1);
  assert.deepEqual(lastBatch.sort(), ["answer:25", "answer:26", "answer:27"]);
  // 合并后两路均充实（a=5, b=5，总计 10 张，含 stage 4）
  assert.equal(resA.coverage.a, 5);
  assert.equal(resA.coverage.b, 5);
  assert.equal(resA.cards.length, 10);
  assert.equal(resA.stages.length, 5);
  assert.equal(resA.stages[4].name, undatedStageName);

  // 场景 B：极冷门话题去重源 < 20 -> 仅调 1 次 recommend 找母问题，并用 search 抓取（不碰 answers）
  let recommendCallsB = 0;
  let answersCallsB = 0;
  const searchedB = [];
  const zhihuB = {
    search: async (query) => {
      searchedB.push(query);
      if (query === "小众行业怎么选") {
        return [makeItem(88, "我在冷门仪器维修一线干了三年，虽然圈子小但老师傅带得细，客户非常稳定。")];
      }
      return [makeItem(1, "我在互联网大厂做产品经理已经三年了，项目迭代飞快但成长曲线确实很陡峭。")];
    },
    recommend: async () => {
      recommendCallsB++;
      return [{ Title: "小众行业怎么选 - 知乎", Url: "https://www.zhihu.com/question/888888" }];
    },
    answers: async () => {
      answersCallsB++;
      return [];
    }
  };
  const llmB = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key, is_first_person: true, path: key === "answer:88" ? "b" : "a", stage: 2, quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id }) => id === "answer-88"
            ? { id, path: "b", stage: 2, path_evidence: "在冷门仪器维修一线", stage_evidence: "干了三年" }
            : { id, path: "a", stage: 2, path_evidence: "在互联网大厂做产品经理", stage_evidence: "已经三年了" })
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  const resB = await buildJourney(outline, [], zhihuB, llmB);
  assert.equal(recommendCallsB, 1);
  assert.equal(answersCallsB, 0);
  assert.ok(searchedB.includes("小众行业怎么选"));
  assert.equal(resB.cards.length, 2);

  // 场景 C：首轮两路均 >= 5 张（共 10 张）且两路均有前期（stage 0/1）覆盖 -> 不触发 refilling，不额外搜词，不调 recommend
  let searchCallsC = 0;
  let recommendCallsC = 0;
  const tenItems = [
    makeItem(101, "我在互联网大厂做后端研发已经四年了，技术栈更新快但收入确实可观。"),
    makeItem(102, "进科技公司做算法研发两年，加班不少但团队氛围好、成长很快。"),
    makeItem(103, "在互联网做运营干了五年，见识过业务爆发也经历过调整，抗压能力强了很多。"),
    makeItem(104, "目前在人工智能公司一线做产品设计，节奏紧张但每天都能看到用户反馈。"),
    makeItem(105, "刚入职互联网大厂做测试第一年，节奏很快但带教同事很耐心。"),
    makeItem(201, "我在大型央企做工程设计四年了，作息规律福利稳定，生活幸福感比较高。"),
    makeItem(202, "毕业进国企财务部两年，虽然起薪一般但准点下班让我有时间兼顾生活。"),
    makeItem(203, "在传统制造业国企干了六年工艺，熬过头两年之后现在工作非常顺手踏实。"),
    makeItem(204, "目前在省属国企总部一线做综合管理，晋升慢一些但胜在稳当不焦虑。"),
    makeItem(205, "刚进国企综合岗第一年，流程材料多但作息非常规律，下班有自己时间。")
  ];
  const zhihuC = {
    search: async () => {
      searchCallsC++;
      return tenItems;
    },
    recommend: async () => {
      recommendCallsC++;
      return [];
    }
  };
  const llmC = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key,
            is_first_person: true,
            path: key.startsWith("answer:1") ? "a" : "b",
            stage: key.endsWith("05") ? 0 : (key.endsWith("02") ? 1 : 2),
            quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id, excerpt }) => {
            const isEarly = id.endsWith("05") || id.endsWith("02");
            return {
              id,
              path: id.startsWith("answer-1") ? "a" : "b",
              stage: id.endsWith("05") ? 0 : (id.endsWith("02") ? 1 : 4),
              path_evidence: excerpt.slice(0, 12),
              stage_evidence: isEarly ? (id.endsWith("05") ? "第一年" : (id === "answer-102" ? "研发两年" : "财务部两年")) : null
            };
          })
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  const eventsC = [];
  const resC = await buildJourney(outline, [], zhihuC, llmC, (ev) => eventsC.push(ev));
  assert.equal(searchCallsC, 6);
  assert.equal(recommendCallsC, 0);
  assert.equal(eventsC.some((ev) => ev.phase === "refilling"), false);
  assert.equal(resC.coverage.a, 5);
  assert.equal(resC.coverage.b, 5);
});

test("二轮复核透传 source.title：标题含路名+正文无路名但有亲身经历放行，且标题年份绝不误用为 stage_evidence", async () => {
  const titleWithYearAndPath = "工作五年的国企员工是一种怎样的体验？";
  const bodyWithoutPathOrYear = "我每天早九晚五准点下班，公积金交得足，虽然涨薪慢，但周末能陪家人，整体挺踏实的。";
  const titleOnlyQuote = "工作五年的国企员工是一种怎样的体验？大家都在讨论这个问题，欢迎交流。";
  let seenVerifyCards = null;
  const zhihu = {
    search: async () => [
      {
        Url: "https://www.zhihu.com/question/3001/answer/9001",
        Title: titleWithYearAndPath,
        AuthorName: "一线同事",
        ContentText: bodyWithoutPathOrYear,
        VoteUpCount: 66
      },
      {
        Url: "https://www.zhihu.com/question/3002/answer/9002",
        Title: titleOnlyQuote,
        AuthorName: "标题测试",
        ContentText: "这里正文只有简短一句话，与问题标题完全不是同一段内容，用来防止拿标题冒充引文。",
        VoteUpCount: 10
      }
    ],
    recommend: async () => []
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: [
            { key: "answer:9001", is_first_person: true, path: "b", stage: 3, quote: bodyWithoutPathOrYear },
            // 故意试图把 title 当 quote：应被 assembleJourney 在 excerpt 内严格拦截
            { key: "answer:9002", is_first_person: true, path: "b", stage: 3, quote: titleOnlyQuote }
          ]
        };
      }
      if (instructions.startsWith("独立复核")) {
        seenVerifyCards = input.cards;
        return {
          items: [
            {
              id: "answer-9001",
              path: "b",
              stage: 3,
              path_evidence: "国企员工", // 取自 title，允许放行路线核对
              stage_evidence: "工作五年" // 仅在 title 出现、不在 excerpt 中：严禁冒充工龄，应降级为 stage 4
            }
          ]
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  const outline = {
    title: "进互联网，还是进国企？",
    paths: { a: { name: "互联网" }, b: { name: "国企" } }
  };
  const result = await buildJourney(outline, [], zhihu, llm);

  // 确认二轮复核收到了 source.title
  assert.ok(Array.isArray(seenVerifyCards) && seenVerifyCards.length === 1);
  assert.equal(seenVerifyCards[0].id, "answer-9001");
  assert.equal(seenVerifyCards[0].title, titleWithYearAndPath);

  // answer-9001 凭借 title 中的「国企员工」通过 path_evidence 放行，但「工作五年」只在 title 不在 excerpt，故诚实降级为 stage: 4
  // answer-9002 企图把 title 当 quote 被严格拦截
  assert.deepEqual(result.cards.map(({ id, path, stage, text }) => [id, path, stage, text]), [
    ["answer-9001", "b", 4, bodyWithoutPathOrYear]
  ]);
  assert.equal(result.stages.length, 5);
  assert.equal(result.stages[4].name, undatedStageName);
  assert.equal(result.funnel.dropped_mismatch, 1);
});

test("synthesis 透传显式 stageMap，且 mapEntry/regrets 防御规范化不放松同路与反统计红线", async () => {
  const outline = {
    title: "进互联网科技行业，还是进国企传统行业？",
    paths: { a: { name: "互联网与科技行业" }, b: { name: "国企与传统稳定行业" } }
  };
  const aTexts = Array.from({ length: 5 }, (_, i) =>
    `我在互联网科技公司做研发第${i + 1}条亲身记录，节奏紧凑但技术和薪资成长都非常直观。`
  );
  const bRegretText = "我刚毕业在国企待了10年，最后悔的事情，就是没有马上辞职，感觉一眼就看到了头。";
  const bNoRegretText = "我在国企待了八年，虽然晋升慢，但生活很规律，总体上完全不后悔这个选择。";
  const rawSources = [
    ...aTexts.map((ContentText, i) => ({
      Url: `https://www.zhihu.com/answer/${3101 + i}`,
      AuthorName: `研发${i + 1}`,
      ContentText,
      VoteUpCount: 50 + i
    })),
    { Url: "https://www.zhihu.com/answer/3201", AuthorName: "momo", ContentText: bRegretText, VoteUpCount: 288 },
    { Url: "https://www.zhihu.com/answer/3202", AuthorName: "安稳", ContentText: bNoRegretText, VoteUpCount: 100 }
  ];
  const sources = normalizeSources(rawSources);
  const assessments = [
    ...aTexts.map((quote, i) => ({
      key: `answer:${3101 + i}`, is_first_person: true, path: "a", stage: 2, quote
    })),
    { key: "answer:3201", is_first_person: true, path: "b", stage: 3, quote: bRegretText },
    { key: "answer:3202", is_first_person: true, path: "b", stage: 3, quote: bNoRegretText }
  ];

  const assembled = assembleJourney(outline, sources, assessments, {
    stages: [
      { id: "2", narration: "几位互联网研发分享了第 3 到 4 年的成长节奏。", from: "answer:3101" },
      { id: 3, narration: "有过来人在 5 年以后反思国企安稳与一眼望头的落差。", from: ["card-answer-3201", "answer-3202"] }
    ],
    map: {
      a: [
        // 超过 4 张同路真卡 -> 截取前 4 张而非整条清零
        { text: "高节奏里技术和现金回报增长明显，提前衡量体力消耗。", from: ["answer:3101", "answer-3102", "answer-3103", "answer-3104", "answer-3105"] },
        // 混入跨路卡片 -> 坚决拦截
        { text: "跨路混引应当被直接丢弃。", from: ["answer-3101", "answer-3201"] },
        // 含统计词 -> 坚决拦截
        { text: "大多数人进大厂都会觉得节奏太快。", from: ["answer-3101"] }
      ],
      b: [
        // 单字符串 from + 冒号 id -> 兼容保留
        { text: "提前想清自己能不能接受一眼望到头的稳定节奏。", from: "answer:3201" }
      ],
      regrets: [
        // path 写了完整路名 -> 自动映射回 "b" 且校验肯定后悔通过
        { path: "国企与传统稳定行业", text: "有过来人明确提到在国企待了十年最后悔没早点辞职。", from: "answer:3201" },
        // 否定句不后悔 -> 坚决拦截
        { path: "b", text: "误把不后悔当成后悔。", from: ["answer-3202"] }
      ]
    }
  });

  assert.equal(assembled.stages[2].narration, "几位互联网研发分享了第 3 到 4 年的成长节奏。");
  assert.deepEqual(assembled.stages[2].from, ["answer-3101"]);
  assert.equal(assembled.stages[3].narration, "有过来人在 5 年以后反思国企安稳与一眼望头的落差。");
  assert.equal(assembled.map.a.length, 1);
  assert.equal(assembled.map.a[0].from.length, 4);
  assert.equal(assembled.map.b.length, 1);
  assert.deepEqual(assembled.map.b[0].from, ["answer-3201"]);
  assert.equal(assembled.map.regrets.length, 1);
  assert.equal(assembled.map.regrets[0].path, "b");
  assert.deepEqual(assembled.map.regrets[0].from, ["answer-3201"]);

  // 验证 buildJourney 传给 synthesis 的是显式 stageMap（防 1-based 时间词错位）
  let seenStageMap = null;
  const zhihu = { search: async () => rawSources.slice(0, 2), recommend: async () => [] };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key, is_first_person: true, path: "a", stage: 4, quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id }) => ({
            id, path: "a", stage: 4, path_evidence: "互联网科技公司", stage_evidence: null
          }))
        };
      }
      if (input.events) return { groups: [] };
      seenStageMap = input.stageMap;
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  await buildJourney(outline, [], zhihu, llm);
  assert.deepEqual(seenStageMap, {
    "0": "做决定那年",
    "1": "第 1 到 2 年",
    "2": "第 3 到 4 年",
    "3": "5 年以后",
    "4": undatedStageName
  });
});

test("assembleJourney 拦截第三人称人物传记与身边人转述，清洗非身份 role_from_text，并准确输出 funnel.trimmed 与 SSE trimmed", async () => {
  const outline = {
    title: "考公考编，还是去学校当老师？",
    paths: { a: { name: "考公考编" }, b: { name: "去学校当老师" } }
  };
  const bioText = "1992年，刘金伟大学毕业之后被分配到学校，成为一名老师。他今年56岁，做了33年的中学数学老师，一直坚守在讲台上。";
  const secondhandText = "我身边做机构老师五六年、七八年的不少，也有人干两三年就走了，差别根本不在于课讲得好不好，而是能不能接受排课节奏。";
  const realTeacherText = "我是一名小学美术老师，每天和孩子们待在一起虽然嗓子经常哑，但寒暑假和稳定的作息让我一直留了下来。";
  const badRoleText = "2021年，我开始着手考编，报了老家县法院的岗位。那段时间我也是这样坐着，像一株被钉在椅子上的植物，但我以前的同事一直鼓励我撑完笔试。";
  const realShortRoleText = "我用十年乡镇公务员的体验告诉你：考公从来不是逃避现实的捷径，基层事务琐碎且加班不少。";

  const sources = normalizeSources([
    { Url: "https://zhuanlan.zhihu.com/p/4001", AuthorName: "Lens", ContentText: bioText, AuthorBadgeText: "电影话题下的优秀答主" },
    { Url: "https://www.zhihu.com/answer/4002", AuthorName: "羽翼课堂-Candy", ContentText: secondhandText },
    { Url: "https://www.zhihu.com/answer/4003", AuthorName: "蒲公英", ContentText: realTeacherText },
    { Url: "https://www.zhihu.com/answer/4004", AuthorName: "考生甲", ContentText: badRoleText },
    { Url: "https://www.zhihu.com/answer/4005", AuthorName: "考生乙", ContentText: badRoleText },
    { Url: "https://www.zhihu.com/answer/4006", AuthorName: "基层老兵", ContentText: realShortRoleText }
  ]);
  const assessments = [
    { key: "article:4001", is_first_person: true, path: "b", stage: 3, quote: bioText },
    { key: "answer:4002", is_first_person: true, path: "b", stage: 4, quote: secondhandText },
    { key: "answer:4003", is_first_person: true, path: "b", stage: 4, quote: realTeacherText, role_from_text: "小学美术老师" },
    { key: "answer:4004", is_first_person: true, path: "a", stage: 1, quote: badRoleText, role_from_text: "我也是这样坐着，像一株被钉在椅子上的植物" },
    { key: "answer:4005", is_first_person: true, path: "a", stage: 1, quote: badRoleText, role_from_text: "我以前的同事" },
    { key: "answer:4006", is_first_person: true, path: "a", stage: 3, quote: realShortRoleText, role_from_text: "十年乡镇公务员" }
  ];

  const res = assembleJourney(outline, sources, assessments);
  assert.deepEqual(res.cards.map((c) => c.id).sort(), ["answer-4003", "answer-4004", "answer-4005", "answer-4006"]);
  assert.equal(res.funnel.dropped_no_story, 2); // Lens 传记 + 羽翼课堂-Candy 身边人转述被精准拦截
  assert.equal(res.cards.find((c) => c.id === "answer-4003").role, "小学美术老师");
  assert.equal(res.cards.find((c) => c.id === "answer-4004").role, null); // 超长含标点感叹句置空
  assert.equal(res.cards.find((c) => c.id === "answer-4005").role, null); // 他人称谓置空
  assert.equal(res.cards.find((c) => c.id === "answer-4006").role, "十年乡镇公务员");

  // 验证单路 8 张上限时 funnel.trimmed 与 verified SSE 事件同步透传 trimmed
  const manyItems = Array.from({ length: 10 }, (_, i) => ({
    Url: `https://www.zhihu.com/answer/${5100 + i}`,
    AuthorName: `编内${i}`,
    ContentText: `我大学毕业后考进基层编制工作第${i + 1}条真实分享，工作稳定但材料和迎检任务确实不少。`,
    VoteUpCount: 10 + i
  }));
  const zhihuMany = { search: async () => manyItems, recommend: async () => [] };
  const llmMany = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key, is_first_person: true, path: "a", stage: 4, quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id }) => ({
            id, path: "a", stage: 4, path_evidence: "考进基层编制", stage_evidence: null
          }))
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  const events = [];
  const trimmedRes = await buildJourney(outline, [], zhihuMany, llmMany, (ev) => events.push(ev));
  assert.equal(trimmedRes.cards.length, 8);
  assert.equal(trimmedRes.funnel.kept, 8);
  assert.equal(trimmedRes.funnel.trimmed, 2);
  const verifiedEvent = events.find((ev) => ev.phase === "verified");
  assert.equal(verifiedEvent.count, 8);
  assert.equal(verifiedEvent.trimmed, 2);
  assert.equal(verifiedEvent.dropped, 0);

  // 预置路口 trimmed === 0，且全部 22 张预置卡零误杀
  const { prepared } = await loadPrepared();
  for (const [, presetJourney] of prepared) {
    assert.equal(presetJourney.funnel.trimmed, 0);
  }
});

test("understand 自动将建议中的英文 vs 规范为中文「还是」并剔除与默认两路重复的建议项", async () => {
  const llm = {
    ready: true,
    json: async () => ({
      risk: "none",
      ambiguous: true,
      clarify: {
        message: "范围偏宽，顺手补充会更准，不补充也能直接先看。",
        placeholder: "比如：计算机专业，纠结去互联网大厂还是进国企",
        suggestions: [
          "互联网与科技行业 vs 国企和传统稳定行业",
          "做技术研发岗 vs 做产品运营岗",
          "留在本专业相关行业 VS 跨行从零开始"
        ]
      },
      title: "进互联网与科技行业，还是进国企与传统稳定行业？",
      paths: { a: { name: "互联网与科技行业" }, b: { name: "国企与传统稳定行业" } },
      queries: { a: ["互联网 亲身经历"], b: ["国企 亲身经历"] },
      questions: [
        { ask: "问题一？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] },
        { ask: "问题二？", options: [{ label: "一", tag: "一" }, { label: "二", tag: "二" }, { label: "三", tag: null }] }
      ]
    })
  };
  const res = await understand("该从事什么行业", llm);
  assert.deepEqual(res.clarify.suggestions, [
    "做技术研发岗，还是做产品运营岗",
    "留在本专业相关行业，还是跨行从零开始"
  ]);
});

test("understand 注入中国现实常识追问约束、去重选项，并保证任意话题 3+3 搜词覆盖前期阶段", async () => {
  let capturedPrompt = "";
  const llm = {
    ready: true,
    json: async (instructions) => {
      capturedPrompt = instructions;
      return {
        risk: "none",
        ambiguous: false,
        clarify: null,
        title: "直接找工作，还是考研？",
        paths: { a: { name: "直接找工作" }, b: { name: "考研" } },
        // 故意模拟模型只吐中后期搜词而漏掉前期搜词
        queries: {
          a: ["直接找工作 毕业后 现状", "本科 工作几年 后来怎么样", "直接工作 值不值得 后悔"],
          b: ["考研 毕业后 几年 现状", "读研 后来怎么样 就业", "考研 值不值得 后悔"]
        },
        questions: [
          {
            ask: "经济独立对你现在紧迫吗？",
            options: [
              { label: "急着自己挣钱", tag: "经济压力" },
              { label: "家里能支持过渡", tag: "有缓冲期" },
              { label: "急着自己挣钱", tag: "重复选项应去重" },
              { label: "说不清", tag: null }
            ]
          },
          {
            ask: "手头目前有能接受的工作去向吗？",
            options: [
              { label: "已有较满意去向", tag: "已有机会" },
              { label: "只有保底不太甘心", tag: "不甘心" },
              { label: "还没找到方向", tag: "求职方向" }
            ]
          }
        ]
      };
    }
  };
  const res = await understand("大四了纠结找工作还是考研", llm);
  assert.match(capturedPrompt, /中国学制/);
  assert.match(capturedPrompt, /能接受再读几年/);
  assert.match(capturedPrompt, /互斥/);
  assert.match(capturedPrompt, /答非所问/);
  assert.match(capturedPrompt, /第 0 到 2 年/);
  assert.match(capturedPrompt, /第 3 到 5 年以后/);

  // 重复选项标签自动去重
  assert.deepEqual(res.questions[0].options.map((o) => o.label), ["急着自己挣钱", "家里能支持过渡", "说不清"]);
  // 即使模型只给中后期词，understand 仍自动补齐前期阶段搜词并保持每路 3 条
  assert.equal(res.queries.a.length, 3);
  assert.equal(res.queries.b.length, 3);
  assert.match(res.queries.a[0], /刚入职|第一年/);
  assert.match(res.queries.b[0], /备考|研一|第一年/);

  // 通用非考研话题（留大城市 vs 回老家）同样自动补齐通用前期词
  const cityRes = await understand("毕业后留在大城市还是回老家", {
    ready: true,
    json: async () => ({
      risk: "none",
      ambiguous: false,
      clarify: null,
      title: "留在大城市，还是回老家？",
      paths: { a: { name: "留在大城市" }, b: { name: "回老家" } },
      queries: {
        a: ["留在大城市 几年后 现状"],
        b: ["回老家 几年后 后悔"]
      },
      questions: [
        { ask: "问题一？", options: [{ label: "甲", tag: "甲" }, { label: "乙", tag: "乙" }, { label: "丙", tag: null }] },
        { ask: "问题二？", options: [{ label: "甲", tag: "甲" }, { label: "乙", tag: "乙" }, { label: "丙", tag: null }] }
      ]
    })
  });
  assert.equal(cityRes.queries.a.length, 3);
  assert.equal(cityRes.queries.b.length, 3);
  assert.match(cityRes.queries.a[0], /第一年/);
  assert.match(cityRes.queries.b[0], /第一年/);
});

test("阶段缺口精准补捞：单路已有 ≥5 张中后期卡但 stage 0/1 全空时自动补捞前期，且单路 8 张上限保留前期代表卡", async () => {
  const outline = {
    title: "留在大城市，还是回老家？",
    paths: { a: { name: "留在大城市" }, b: { name: "回老家" } },
    queries: {
      a: ["大城市 第一年 真实经历", "大城市 几年后 现状", "大城市 亲身经历 后悔"],
      b: ["回老家 第一年 真实经历", "回老家 几年后 现状", "回老家 亲身经历 后悔"]
    }
  };
  const makeItem = (id, text, votes = 100) => ({
    Url: `https://www.zhihu.com/answer/${id}`,
    AuthorName: `知友${id}`,
    ContentText: text,
    VoteUpCount: votes
  });

  // 路 a 首轮有 8 张高赞中后期卡（全部 stage 2/3，0 张 stage 0/1）；路 b 首轮有 5 张含 stage 0/1
  const round1Items = [
    ...Array.from({ length: 8 }, (_, i) =>
      makeItem(6101 + i, `我留在大城市打拼已经第五年第${i + 1}条记录，虽然房租贵但行业机会多。`, 300 + i * 10)
    ),
    makeItem(6201, "我回老家考上当地单位刚满半年，头一年还在适应节奏，但离父母近踏实多了。", 80),
    makeItem(6202, "回老家第二年我慢慢接手了核心项目，收入比一线低一些但周末完全属于自己。", 90),
    makeItem(6203, "回老家第三年买了房，通勤只要十分钟，下班还能自己做饭散步。", 100),
    makeItem(6204, "回老家第四年心态越来越稳，同学朋友都在身边，逢年过节很热闹。", 110),
    makeItem(6205, "回老家五年以后回头看，虽然天花板低一点但生活幸福感很高。", 120)
  ];
  const refillEarlyItems = [
    makeItem(6191, "决定留在大城市那年我刚毕业租在城中村，每天挤地铁一小时但干劲十足。", 15),
    makeItem(6192, "留在大城市第一年工资几乎月光，可跟着资深同事做了两个项目成长飞快。", 20)
  ];

  const searched = [];
  const zhihu = {
    search: async (query) => {
      searched.push(query);
      if (searched.length <= 6) return round1Items;
      return refillEarlyItems;
    },
    recommend: async () => []
  };

  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => {
            const num = Number(key.split(":")[1]);
            const path = num < 6200 ? "a" : "b";
            let stage = 3;
            if (num === 6191 || num === 6201) stage = 0;
            else if (num === 6192 || num === 6202) stage = 1;
            else if (num === 6203 || num === 6204) stage = 2;
            return { key, is_first_person: true, path, stage, quote: excerpt };
          })
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id, excerpt }) => {
            const num = Number(id.split("-")[1]);
            const path = num < 6200 ? "a" : "b";
            let stage = 3;
            let se = "已经第五年";
            if (num === 6191) { stage = 0; se = "那年我刚毕业"; }
            else if (num === 6192) { stage = 1; se = "第一年工资"; }
            else if (num === 6201) { stage = 0; se = "刚满半年"; }
            else if (num === 6202) { stage = 1; se = "第二年我慢慢"; }
            else if (num === 6203) { stage = 2; se = "第三年买了房"; }
            else if (num === 6204) { stage = 2; se = "第四年心态"; }
            else if (num === 6205) { stage = 3; se = "五年以后"; }
            return { id, path, stage, path_evidence: excerpt.slice(0, 10), stage_evidence: se };
          })
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };

  const events = [];
  const res = await buildJourney(outline, [], zhihu, llm, (ev) => events.push(ev));
  // 即使路 a 已有 8 张卡，因 stage 0/1 全空仍精准触发 2 条前期补捞词（不补已有前期的路 b）
  assert.equal(searched.length, 8);
  assert.ok(searched.slice(6).every((q) => /大城市/.test(q) && /第一年|第二年|刚决定|头两年|起步/.test(q)));
  assert.ok(events.some((ev) => ev.phase === "refilling" && ev.count === 13));

  // 路 a 单路 8 张上限时，低赞但唯一代表 stage 0/1 的 6191 和 6192 必须保留不被 300+ 高赞卡挤掉！
  const pathACards = res.cards.filter((c) => c.path === "a");
  assert.equal(pathACards.length, 8);
  assert.ok(pathACards.some((c) => c.id === "answer-6191" && c.stage === 0));
  assert.ok(pathACards.some((c) => c.id === "answer-6192" && c.stage === 1));
  assert.equal(res.funnel.trimmed, 2);
});

test("buildJourney 流式推送逐词 searching 进度与 extracting/verifying/synthesizing 阶段事件", async () => {
  const outline = {
    title: "直接找工作，还是考研？",
    paths: { a: { name: "直接找工作" }, b: { name: "考研" } },
    queries: {
      a: ["找工作 第一年 经历", "找工作 几年后 现状", "找工作 值不值得 后悔"],
      b: ["考研 备考 研一 经历", "读研 毕业后 现状", "考研 值不值得 后悔"]
    }
  };
  const perQuery = new Map([
    ["找工作 第一年 经历", [
      { Url: "https://www.zhihu.com/answer/7101", AuthorName: "甲1", ContentText: "本科毕业直接找工作第一年，工资不算高但自己租房独立生活很踏实。" },
      { Url: "https://www.zhihu.com/answer/7102", AuthorName: "甲2", ContentText: "刚入职互联网运营半年，每天跟着复盘数据，比想象中成长更快。" }
    ]],
    ["考研 备考 研一 经历", [
      { Url: "https://www.zhihu.com/answer/7201", AuthorName: "乙1", ContentText: "大四脱产备考那年压力很大，每天在图书馆学十小时，上岸后松了一口气。" },
      { Url: "https://www.zhihu.com/answer/7202", AuthorName: "乙2", ContentText: "研一刚进课题组跟着师兄做实验，补助不多但能沉下心打基础。" }
    ]],
    ["找工作 几年后 现状", [
      { Url: "https://www.zhihu.com/answer/7103", AuthorName: "甲3", ContentText: "直接工作三年后跳槽涨薪不少，已经能独立带小项目推进上线了。" },
      { Url: "https://www.zhihu.com/answer/7104", AuthorName: "甲4", ContentText: "本科毕业工作四年，攒下了首付的一部分，对行业规律摸得挺清楚。" }
    ]],
    ["读研 毕业后 现状", [
      { Url: "https://www.zhihu.com/answer/7203", AuthorName: "乙3", ContentText: "读研三年毕业校招进了一家央企研发院，学历门槛确实帮了大忙。" },
      { Url: "https://www.zhihu.com/answer/7204", AuthorName: "乙4", ContentText: "研究生毕业工作两年，起薪和平台比本科当年拿到的机会高了一截。" }
    ]],
    ["找工作 值不值得 后悔", [
      { Url: "https://www.zhihu.com/answer/7105", AuthorName: "甲5", ContentText: "毕业直接工作五年，回头看不后悔没考研，早进社会让我少走了很多弯路。" }
    ]],
    ["考研 值不值得 后悔", [
      { Url: "https://www.zhihu.com/answer/7205", AuthorName: "乙5", ContentText: "考研上岸读完三年，虽然晚工作几年，但换了赛道觉得这一步很值。" }
    ]]
  ]);
  const zhihu = {
    search: async (query) => perQuery.get(query) ?? [],
    recommend: async () => []
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => {
            const num = Number(key.split(":")[1]);
            return { key, is_first_person: true, path: num < 7200 ? "a" : "b", stage: num % 10 <= 2 ? 1 : 2, quote: excerpt };
          })
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id, excerpt }) => {
            const num = Number(id.split("-")[1]);
            const isEarly = num % 10 <= 2;
            return {
              id,
              path: num < 7200 ? "a" : "b",
              stage: isEarly ? 1 : 2,
              path_evidence: excerpt.slice(0, 10),
              stage_evidence: excerpt.slice(4, 10)
            };
          })
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };

  const events = [];
  const res = await buildJourney(outline, [], zhihu, llm, (ev) => events.push(ev));
  assert.equal(res.cards.length, 10);

  const searchTicks = events.filter((e) => e.phase === "searching");
  assert.equal(searchTicks.length, 7);
  assert.deepEqual(searchTicks.map((e) => e.done), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(searchTicks[0].count, 0);
  assert.equal(searchTicks.at(-1).count, 10);
  // 去重计数随搜索推进严格非递减
  for (let i = 1; i < searchTicks.length; i++) {
    assert.ok(searchTicks[i].count >= searchTicks[i - 1].count);
    assert.ok(typeof searchTicks[i].query === "string" && searchTicks[i].query.length > 0);
  }

  const phaseOrder = events.filter((e) => e.phase !== "searching" && e.phase !== "card").map((e) => e.phase);
  assert.deepEqual(phaseOrder, [
    "read",
    "extracting",
    "first_person",
    "verifying",
    "context",
    "verified",
    "synthesizing"
  ]);
  assert.equal(events.filter((event) => event.phase === "card").length, res.cards.length);
});

test("buildJourney 防御对接 zhihu.globalSearch：仅纳入 zhihuUrl 知乎原话、拦营销合集，且缺失/失败平滑降级", async () => {
  const outline = {
    title: "直接找工作，还是考研？",
    paths: { a: { name: "直接找工作" }, b: { name: "考研" } },
    queries: {
      a: ["找工作 第一年 经历", "找工作 几年后 现状", "找工作 值不值得"],
      b: ["考研 备考 研一 经历", "读研 毕业后 现状", "考研 值不值得"]
    }
  };
  const globalQueriesSeen = [];
  const zhihuWithGlobal = {
    search: async () => [
      {
        Url: "https://www.zhihu.com/answer/8101",
        Title: "本科毕业直接找工作体验 - 知乎",
        AuthorName: "求职者",
        ContentText: "我本科毕业直接进厂做硬件测试第一年，上手很快，薪资够养活自己还能攒点钱。"
      }
    ],
    globalSearch: async (query, _signal, opts) => {
      globalQueriesSeen.push({ query, opts });
      return [
        // 合法知乎专栏长文（允许入池并过 verifiedQuote）
        {
          Url: "https://zhuanlan.zhihu.com/p/8201",
          Title: "考研上岸后研一真实体验 - 知乎",
          AuthorName: "",
          ContentText: "我二战考研上岸后研一每天跟着导师看文献写代码，虽然补助不多但学术视野开阔了许多。",
          EditTime: 0
        },
        // 站外营销网页（必须被 normalizeSources 按 zhihuUrl 挡掉，不进入卡片池）
        {
          Url: "https://www.sohu.com/a/998877",
          Title: "宝子们考研还是找工作真实经历合集",
          AuthorName: "营销号",
          ContentText: "宝子们我整理了身边十几个同学考研和找工作的真实经历，一文帮你彻底看清！"
        },
        // 知乎站内营销二手合集（应被 isThirdPartyNarration 拦截）
        {
          Url: "https://www.zhihu.com/answer/8202",
          Title: "考研还是找工作合集",
          AuthorName: "整理君",
          ContentText: "我整理了身边二十个朋友毕业后考研和工作的真实案例，大家可以结合自身条件参考。"
        }
      ];
    },
    recommend: async () => []
  };

  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key,
            is_first_person: true,
            path: key === "answer:8101" ? "a" : "b",
            stage: 1,
            quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.map(({ id, excerpt }) => ({
            id,
            path: id === "answer-8101" ? "a" : "b",
            stage: 1,
            path_evidence: excerpt.slice(0, 12),
            stage_evidence: id === "answer-8101" ? "测试第一年" : "上岸后研一"
          }))
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };

  const res = await buildJourney(outline, [], zhihuWithGlobal, llm);
  assert.ok(globalQueriesSeen.length >= 1 && globalQueriesSeen.length <= 2);
  assert.equal(globalQueriesSeen[0].opts.count, 10);
  // 只有合法知乎卡片 answer-8101 与 article-8201 留下来，搜狐站外页和二手整理合集均被拦截
  assert.deepEqual(res.cards.map((c) => c.id).sort(), ["answer-8101", "article-8201"]);
  const articleCard = res.cards.find((c) => c.id === "article-8201");
  assert.equal(articleCard.author, "知乎用户"); // global_search 空 AuthorName 兜底
  assert.equal(articleCard.year, null); // EditTime=0 诚实置 null
  assert.equal(articleCard.url, "https://zhuanlan.zhihu.com/p/8201");

  // globalSearch 抛错或耗尽时静默降级不阻断主流程
  const zhihuGlobalFails = {
    search: zhihuWithGlobal.search,
    globalSearch: async () => { throw new AppError("ZHIHU_LIMIT", "全网搜索额度耗尽", 429); },
    recommend: async () => []
  };
  const fallbackRes = await buildJourney(outline, [], zhihuGlobalFails, llm);
  assert.deepEqual(fallbackRes.cards.map((c) => c.id), ["answer-8101"]);

  // 站内搜索受限（ZHIHU_LIMIT）但 globalSearch 可用时，补捞仍可由 globalSearch 接力补全
  let searchCall = 0;
  const zhihuSearchLimited = {
    search: async () => {
      searchCall++;
      if (searchCall === 1) return zhihuWithGlobal.search();
      throw new AppError("ZHIHU_LIMIT", "站内额度耗尽", 429);
    },
    globalSearch: zhihuWithGlobal.globalSearch,
    recommend: async () => []
  };
  const savedRes = await buildJourney(outline, [], zhihuSearchLimited, llm);
  assert.deepEqual(savedRes.cards.map((c) => c.id).sort(), ["answer-8101", "article-8201"]);
});

test("明确二选一（「找工作还是考研？」等）不误弹补充卡，提示词移除易照抄跑题示例，且宽泛提问仍保留温柔引导", async () => {
  // 1) 精确识别明确二选一 vs 宽泛迷茫问法
  for (const explicit of [
    "找工作还是考研？",
    "读博还是工作",
    "留在大城市还是回老家",
    "大四纠结考公还是去私企",
    "我研二，纠结读不读博",
    "要不要辞职转行",
    "30岁该不该出国留学"
  ]) {
    assert.equal(hasExplicitBinaryChoice(explicit), true, "应识别为明确二选一: " + explicit);
  }
  for (const vague of [
    "该从事什么行业",
    "毕业不知道做什么",
    "工作很迷茫不知道怎么选",
    "不知道选什么方向还是干嘛",
    "以后到底怎么规划"
  ]) {
    assert.equal(hasExplicitBinaryChoice(vague), false, "不应误判宽泛提问为明确二选一: " + vague);
  }

  // 2) 即使模型对「找工作还是考研？」误返 ambiguous: true 与跑题芯片，understand 仍收紧为 ambiguous: false, clarify: null
  let capturedPrompt = "";
  const noisyLlm = {
    ready: true,
    json: async (instructions) => {
      capturedPrompt = instructions;
      return {
        risk: "none",
        ambiguous: true,
        clarify: {
          message: "可以补充你的专业和目标",
          placeholder: "比如：专业与年级",
          suggestions: ["考公考编，还是去学校当老师？", "去一线城市闯，还是回老家稳定发展？"]
        },
        title: "直接找工作，还是考研？",
        paths: { a: { name: "直接找工作" }, b: { name: "考研" } },
        queries: { a: ["找工作 第一年 真实经历"], b: ["考研 备考 研一 真实经历"] },
        questions: [
          { ask: "家里或自己现在急着挣钱吗？", options: [{ label: "急着独立", tag: "经济压力" }, { label: "能过渡", tag: "有缓冲" }, { label: "说不清", tag: null }] },
          { ask: "手头有满意的工作机会吗？", options: [{ label: "已有offer", tag: "已有机会" }, { label: "还在看", tag: "求职中" }, { label: "还没投", tag: null }] }
        ]
      };
    }
  };
  const kaoyan = await understand("找工作还是考研？", noisyLlm);
  assert.equal(kaoyan.ambiguous, false);
  assert.equal(kaoyan.clarify, null);
  assert.match(capturedPrompt, /即使很短/);
  assert.match(capturedPrompt, /严禁照抄/);
  assert.doesNotMatch(capturedPrompt, /考公考编，还是去学校当老师/);

  // 3) 真正的宽泛提问（如「该从事什么行业」）仍保留 ambiguous: true 与 clarify 温柔引导
  const broad = await understand("该从事什么行业", noisyLlm);
  assert.equal(broad.ambiguous, true);
  assert.ok(broad.clarify && broad.clarify.suggestions.length === 2);
});

test("装配拒绝新提取的单端改道，预置仍认旧单段证据", () => {
  const text = "我毕业后进了企业做质量工程师，每天跟着前辈在车间记录问题，再把处理结果交给主管。";
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9021", ContentText: text }]);
  const transition = { from: "a", to: "b", summary: "读博退学后转去企业工作", evidence: "我毕业后进了企业做质量工程师" };
  const assessment = { key: "answer:9021", is_first_person: true, path: "b", stage: 1, quote: text };
  const outline = { title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "工作" } } };
  for (const endpoints of [{}, { from_evidence: text }, { to_evidence: text }]) {
    const live = assembleJourney(outline, sources, [{ ...assessment, transition: { ...transition, ...endpoints } }]);
    assert.equal(live.cards.length, 1);
    assert.equal(live.cards[0].transition, undefined);
    assert.equal(live.cards[0].outcome, null);
    assert.deepEqual(live.map.transitions, []);
  }
  const prepared = assembleJourney(outline, sources, [{ ...assessment, transition }], {}, [], undefined, { prepared: true });
  assert.deepEqual(prepared.cards[0].transition, { ...transition, evidence: text, from_evidence: null, to_evidence: null });
});

test("预置快照里 AI 总结被清成空串的改道，装配时照留换路原话；现场装配仍不认没有总结的改道", () => {
  const fromEvidence = "我读博第二年发现课题根本做不下去。";
  const toEvidence = "后来我退学进了企业做研发，每天按时下班。";
  const text = fromEvidence + toEvidence;
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9022", ContentText: text }]);
  const outline = { title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "工作" } } };
  const assessment = {
    key: "answer:9022", is_first_person: true, path: "b", stage: 1, quote: text,
    transition: { from: "a", to: "b", summary: "", from_evidence: fromEvidence, to_evidence: toEvidence }
  };
  const live = assembleJourney(outline, sources, [assessment]);
  assert.equal(live.cards[0].transition, undefined);
  const prepared = assembleJourney(outline, sources, [assessment], {}, [], undefined, { prepared: true });
  assert.equal(prepared.cards[0].transition.summary, "");
  assert.equal(prepared.cards[0].transition.from_evidence, fromEvidence);
  assert.equal(prepared.cards[0].transition.to_evidence, toEvidence);
  assert.equal(prepared.map.transitions[0].summary, "");
  assert.equal(prepared.map.transitions[0].from_evidence, fromEvidence);
});

test("刷新快照的新候选拒绝单段改道，离线重排仍认旧单段", async () => {
  const preset = presets.find(({ id }) => id === "city");
  const payload = JSON.parse(await readFile(new URL("../cache/crossroads/city.json", import.meta.url), "utf8"));
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const assessment = payload.assessments.find(({ key }) => key === "article:1932025539234861369");
  const evidence = "我是2024年四月份从上海辞职回老家铁岭，之后发生一连串的连锁反应。";
  const legacy = { from: "a", to: "b", summary: "从上海辞职回老家铁岭", evidence };
  assessment.transition = legacy;
  const latest = enrichSnapshot(preset, payload, tags).assessments.find(({ key }) => key === assessment.key);
  const local = enrichSnapshot(preset, payload, tags, { local: true }).assessments.find(({ key }) => key === assessment.key);
  assert.equal(latest.transition, null);
  assert.deepEqual(local.transition, { ...legacy, from_evidence: null, to_evidence: null });
});

test("离线重排在西柚的一个端点原句缺失时保留旧单段", async () => {
  const preset = presets.find(({ id }) => id === "city");
  const payload = JSON.parse(await readFile(new URL("../cache/crossroads/city.json", import.meta.url), "utf8"));
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const assessment = payload.assessments.find(({ key }) => key === "article:1926207513411424927");
  const { from_evidence, to_evidence, ...legacy } = assessment.transition;
  assessment.transition = legacy;
  const refresh = () => enrichSnapshot(preset, payload, tags, { local: true })
    .assessments.find(({ key }) => key === assessment.key).transition;
  assert.deepEqual(refresh(), { ...legacy, from_evidence, to_evidence });

  const source = payload.sources.find(({ AuthorName }) => AuthorName === "西柚");
  source.ContentText = source.ContentText.replace("我分别在成都和深圳上过班，但都是从事的是跨境电商",
    "我之前在上海工作，后来换了一家企业");
  assert.deepEqual(refresh(), { ...legacy, from_evidence: null, to_evidence: null });
});

test("离线重排在西柚只有终点原句缺失时保留旧单段", async () => {
  const preset = presets.find(({ id }) => id === "city");
  const payload = JSON.parse(await readFile(new URL("../cache/crossroads/city.json", import.meta.url), "utf8"));
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const assessment = payload.assessments.find(({ key }) => key === "article:1926207513411424927");
  const { from_evidence: _from, to_evidence: _to, ...legacy } = assessment.transition;
  assessment.transition = legacy;
  const source = payload.sources.find(({ AuthorName }) => AuthorName === "西柚");
  const oldTo = "如今，我已回到我的家乡三年，今年刚结婚，工作在乡镇体制内";
  const newTo = "现在我回老家生活三年了，今年刚结婚，平时在县城单位上班";
  assert.ok(source.ContentText.includes(oldTo) && assessment.quote.includes(oldTo));
  source.ContentText = source.ContentText.replace(oldTo, newTo);
  assessment.quote = assessment.quote.replace(oldTo, newTo);
  const checked = enrichSnapshot(preset, payload, tags, { local: true })
    .assessments.find(({ key }) => key === assessment.key);
  assert.equal(checked.quote, assessment.quote);
  assert.deepEqual(checked.transition, { ...legacy, from_evidence: null, to_evidence: null });
});

test("离线重排找到西柚的双端却跳过否定词时丢掉改道", async () => {
  const preset = presets.find(({ id }) => id === "city");
  const payload = JSON.parse(await readFile(new URL("../cache/crossroads/city.json", import.meta.url), "utf8"));
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const assessment = payload.assessments.find(({ key }) => key === "article:1926207513411424927");
  delete assessment.transition.from_evidence;
  delete assessment.transition.to_evidence;
  const source = payload.sources.find(({ AuthorName }) => AuthorName === "西柚");
  source.ContentText = source.ContentText.replace("我分别在成都和深圳上过班，但都是从事的是跨境电商",
    "我从没说过---我分别在成都和深圳上过班，但都是从事的是跨境电商");
  const checked = enrichSnapshot(preset, payload, tags, { local: true }).assessments.find(({ key }) => key === assessment.key);
  assert.equal(checked.quote, assessment.quote);
  assert.equal(checked.transition, null);
});

test("西柚的平均月薪可作改道原话，统计式概述与第三人称证据仍拒收", async () => {
  const outline = presets.find(({ id }) => id === "city");
  const payload = JSON.parse(await readFile(new URL("../cache/crossroads/city.json", import.meta.url), "utf8"));
  const key = "article:1926207513411424927";
  const assessment = payload.assessments.find((item) => item.key === key);
  const sources = normalizeSources(payload.sources);
  const source = sources.find((item) => item.key === key);
  const transition = {
    from: "a", to: "b", summary: "在深圳做跨境电商后回老家小县城进入乡镇体制内",
    evidence: "今年我29岁。三年前，我从深圳回到了老家小县城。",
    from_evidence: "我分别在成都和深圳上过班，但都是从事的是跨境电商",
    to_evidence: "如今，我已回到我的家乡三年，今年刚结婚，工作在乡镇体制内"
  };
  const expected = {
    ...transition,
    from_evidence: "2019年毕业后，我分别在成都和深圳上过班，但都是从事的是跨境电商，亚马逊运营的工作，薪资水平算是中等吧，22年在深圳上班平均月薪1w左右。",
    to_evidence: "如今，我已回到我的家乡三年，今年刚结婚，工作在乡镇体制内，每天半小时通勤往返，过着稳定且踏实的生活。"
  };
  const assemble = (change, excerpt = source.excerpt) =>
    assembleJourney(outline, [{ ...source, excerpt }], [{ ...assessment, transition: { ...transition, ...change } }]).cards[0];
  assert.deepEqual(assemble().transition, expected);
  assert.deepEqual(assessment.transition, expected);
  assert.equal(assemble({ summary: "多数人会从深圳搬回老家" }).transition, undefined);
  const secondhand = "他毕业后在上海做了六年研究工作，后来成了公司的高级工程师。";
  for (const field of ["evidence", "from_evidence", "to_evidence"]) {
    assert.equal(assemble({ [field]: secondhand }, source.excerpt + secondhand).transition, undefined, field);
  }
});

test("旅程装配后改道原话中的多重实体保持摘要一次解码的字面值", () => {
  const from = "我在上海做了四年软件开发，整理档案时看到&amp;amp;amp;的旧写法。";
  const to = "后来我辞职回了老家，在中学教了两年计算机课，晚上还常去社区给孩子们辅导。";
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9022", ContentText: from + to }]);
  const outline = { title: "留在上海还是回县城？", paths: { a: { name: "留在上海" }, b: { name: "回县城" } } };
  const transition = { from: "a", to: "b", summary: "从上海返回县城任教",
    from_evidence: "在上海做了四年软件开发，整理档案时看到&amp;amp;的旧写法", to_evidence: to };
  const assessments = [{ key: "answer:9022", is_first_person: true, path: "b", stage: 1, quote: to, transition }];
  const { cards, map } = assembleJourney(outline, sources, assessments);
  const expected = "我在上海做了四年软件开发，整理档案时看到&amp;amp;的旧写法。";
  assert.equal(cards[0].transition?.from_evidence, expected);
  assert.equal(map.transitions[0]?.from_evidence, expected);
});

test("【新功能 B】横穿小径 transition 铁律核对：逐字 evidence>=12、防脑补/统计词、去重上限 4 且双路均衡", async () => {
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const makeSrc = (id, text, votes = 50) => ({
    Url: `https://www.zhihu.com/answer/${id}`,
    AuthorName: `讲述者${id}`,
    ContentText: text,
    EditTime: Math.floor(Date.parse("2024-06-01T00:00:00Z") / 1000),
    VoteUpCount: votes
  });

  const qSwitchAB1 = "我开始读博一个学期就觉得完全不适合科研，纠结了半年之后办理了退学手续去企业做研发。";
  const qSwitchBA1 = "我硕士毕业直接工作了两年，后来发现学历卡晋升，攒够积蓄后辞职回来读博，现在博二。";
  const qSwitchAB2 = "博二实验一直做不出来，我权衡再三办理了退学手续，转去互联网公司当后端工程师。";
  const qSwitchAB3 = "读博第三年和导师彻底谈崩，我直接申请退学去制造业工厂做工艺，现在作息规律多了。";
  const qSwitchAB4 = "博一结束我就退学找了份国企技术岗的工作，虽然少了个头衔但整个人轻松了许多。";
  const qFakeEvidence = "我在实验室读了四年博士，每天都在赶实验和改论文，终于顺利毕业入职高校了。";
  const qStatSummary = "我在公司干了一年后辞职回来读博，现在每天跟着课题组推进方向，生活比之前充实。";

  const sources = normalizeSources([
    makeSrc(9101, qSwitchAB1, 300),
    makeSrc(9102, qSwitchAB2, 260),
    makeSrc(9103, qSwitchAB3, 240),
    makeSrc(9104, qSwitchAB4, 220),
    makeSrc(9105, qSwitchBA1, 100), // 低赞但唯一 b->a，超 4 条上限时也应保留双方向代表
    makeSrc(9106, qFakeEvidence, 180),
    makeSrc(9107, qStatSummary, 160)
  ]);

  const assessments = [
    {
      key: "answer:9101", is_first_person: true, path: "b", stage: 1, quote: qSwitchAB1,
      transition: { from: "a", to: "b", summary: "读博一学期后退学去企业做研发", evidence: "纠结了半年之后办理了退学手续去企业做研发" }
    },
    {
      key: "answer:9102", is_first_person: true, path: "b", stage: 1, quote: qSwitchAB2,
      transition: { from: "a", to: "b", summary: "博二办理退学去互联网做后端", evidence: "权衡再三办理了退学手续，转去互联网公司当后端工程师" }
    },
    {
      key: "answer:9103", is_first_person: true, path: "b", stage: 2, quote: qSwitchAB3,
      transition: { from: "a", to: "b", summary: "读博第三年退学去工厂做工艺", evidence: "直接申请退学去制造业工厂做工艺" }
    },
    {
      key: "answer:9104", is_first_person: true, path: "b", stage: 1, quote: qSwitchAB4,
      transition: { from: "a", to: "b", summary: "博一结束退学进国企技术岗", evidence: "博一结束我就退学找了份国企技术岗的工作" }
    },
    {
      key: "answer:9105", is_first_person: true, path: "a", stage: 1, quote: qSwitchBA1,
      transition: { from: "b", to: "a", summary: "工作两年后辞职回来读博", evidence: "攒够积蓄后辞职回来读博，现在博二" }
    },
    // 伪造 evidence（原文里没有「退学」）-> 丢弃 transition 但保留卡片本身
    {
      key: "answer:9106", is_first_person: true, path: "a", stage: 2, quote: qFakeEvidence,
      transition: { from: "a", to: "b", summary: "读博中途退学工作", evidence: "后来我实在撑不住决定退学工作了" }
    },
    // summary 含统计口吻「大多」或 from===to -> 丢弃 transition
    {
      key: "answer:9107", is_first_person: true, path: "a", stage: 1, quote: qStatSummary,
      transition: { from: "b", to: "a", summary: "大多人工作一年后辞职读博", evidence: "在公司干了一年后辞职回来读博" }
    }
  ];

  const assembled = assembleJourney(outline, sources, assessments, {}, [], undefined, { prepared: true });
  assert.equal(assembled.cards.length, 7);
  // 合法卡片挂上 card.transition，非法卡片绝不挂 transition 字段
  assert.equal(assembled.cards.find((c) => c.id === "answer-9101").transition.from, "a");
  assert.equal(assembled.cards.find((c) => c.id === "answer-9101").transition.to, "b");
  assert.equal(assembled.cards.find((c) => c.id === "answer-9106").transition, undefined);
  assert.equal(assembled.cards.find((c) => c.id === "answer-9107").transition, undefined);

  // map.transitions 上限 4 条、按 card 去重、结构完整，且保留唯一 b->a 方向代表 answer-9105
  assert.equal(assembled.map.transitions.length, 4);
  assert.ok(assembled.map.transitions.some((t) => t.card === "answer-9101" && t.from === "a" && t.to === "b"));
  assert.ok(assembled.map.transitions.some((t) => t.card === "answer-9105" && t.from === "b" && t.to === "a"));
  const sample = assembled.map.transitions.find((t) => t.card === "answer-9105");
  assert.deepEqual(Object.keys(sample).sort(), ["author", "card", "evidence", "from", "from_evidence", "summary", "to", "to_evidence", "url", "year"]);
  assert.equal(sample.evidence, qSwitchBA1);
  assert.equal(sample.from_evidence, null);
  assert.equal(sample.to_evidence, null);
  assert.equal(sample.author, "讲述者9105");
  assert.equal(sample.year, 2024);
  assert.equal(sample.url, "https://www.zhihu.com/answer/9105");

  // 无真实改道者时 map.transitions 返回空数组 []
  const noSwitch = assembleJourney(outline, sources.slice(5, 6), [{
    key: "answer:9106", is_first_person: true, path: "a", stage: 2, quote: qFakeEvidence
  }]);
  assert.deepEqual(noSwitch.map.transitions, []);

  // buildJourney 二轮复核透传 proposed_transition，并支持复核确认与驳回（transition: null）
  const dualAB = { ...assessments[0].transition, from_evidence: "我开始读博一个学期", to_evidence: "办理了退学手续去企业做研发" };
  const dualBA = { ...assessments[4].transition, from_evidence: "我硕士毕业直接工作了两年", to_evidence: "辞职回来读博，现在博二" };
  let verifySeen = null;
  const zhihu = {
    search: async () => [makeSrc(9101, qSwitchAB1, 300), makeSrc(9105, qSwitchBA1, 200)],
    recommend: async () => []
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: [
            {
              key: "answer:9101", is_first_person: true, path: "b", stage: 1, quote: qSwitchAB1,
              transition: dualAB
            },
            {
              key: "answer:9105", is_first_person: true, path: "a", stage: 1, quote: qSwitchBA1,
              transition: dualBA
            }
          ]
        };
      }
      if (instructions.startsWith("独立复核")) {
        verifySeen = input.cards;
        return {
          items: [
            {
              id: "answer-9101", path: "b", stage: 1,
              path_evidence: "办理了退学手续去企业做研发", stage_evidence: "纠结了半年",
              transition: dualAB
            },
            {
              id: "answer-9105", path: "a", stage: 1,
              path_evidence: "辞职回来读博", stage_evidence: "现在博二",
              transition: null // 二轮复核显式驳回
            }
          ]
        };
      }
      return { stages: [], map: { a: [], b: [], regrets: [] } };
    }
  };
  const built = await buildJourney(outline, [], zhihu, llm);
  assert.ok(verifySeen.some((c) => c.id === "answer-9101" && c.proposed_transition?.from === "a"));
  assert.equal(built.map.transitions.length, 1);
  assert.equal(built.map.transitions[0].card, "answer-9101");
  assert.equal(built.cards.find((c) => c.id === "answer-9105").transition, undefined);
});

test("prepared.js 经 zhihuUrl 严格白名单透传 recommended_questions（最多 3 条），不破坏 opening 与 funnel.read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "houlaine-prepared-rec-"));
  try {
    const quoteA = "我决定辞掉北京的工作回到省会，后来发现生活的重心全变了。";
    const quoteB = "毕业后我直接去企业工作了，头两年每天都在跑现场，收获比想象中更踏实。";
    const snapshot = {
      generated_at: "2026-11-23T00:00:00.000Z",
      sources: [
        {
          ContentID: "rec-1", Title: "读博体验", AuthorName: "知友甲",
          EditTime: Date.parse("2024-05-01T00:00:00Z") / 1000, VoteUpCount: 15,
          Url: "https://www.zhihu.com/question/10/answer/101",
          ContentText: quoteA + " 后面还写了很多具体的感受和日常变化，足够支撑一段完整引文。"
        },
        {
          ContentID: "rec-2", Title: "工作体验", AuthorName: "知友乙",
          EditTime: Date.parse("2024-06-01T00:00:00Z") / 1000, VoteUpCount: 20,
          Url: "https://www.zhihu.com/question/10/answer/202",
          ContentText: quoteB
        }
      ],
      assessments: [
        { key: "answer:101", is_first_person: true, path: "a", stage: 0, quote: quoteA + " 后面还写了很多具体的感受和日常变化，足够支撑一段完整引文。" },
        { key: "answer:202", is_first_person: true, path: "b", stage: 1, quote: quoteB }
      ],
      synthesis: {},
      opening: { content_id: "rec-1", quote: quoteA },
      search_keys: ["answer:101", "answer:202", "answer:303", "answer:404"],
      recommended_questions: [
        { title: "读博还是直接工作，过来人怎么看？ - 知乎", url: "https://www.zhihu.com/question/100001?utm_source=test" },
        { title: "重复母问题应去重", url: "https://www.zhihu.com/question/100001/" },
        { title: "非法回答链接应拦截", url: "https://www.zhihu.com/question/100002/answer/999" },
        { title: "专栏链接应拦截", url: "https://zhuanlan.zhihu.com/p/55555" },
        { title: "非 www 域名应拦截", url: "https://zhihu.com/question/100003" },
        { title: "外站钓鱼链接应拦截", url: "https://evil.example/question/100004" },
        { title: "   ", url: "https://www.zhihu.com/question/100005" },
        { Title: "硕士毕业放弃读博后悔吗？", Url: "https://www.zhihu.com/question/100006" },
        { title: "博士退学去工作是一种怎样的体验？", url: "https://www.zhihu.com/question/100007" },
        { title: "第 4 条合法母问题应被截断到最多 3 条", url: "https://www.zhihu.com/question/100008" }
      ]
    };
    await writeFile(join(dir, "phd.json"), JSON.stringify(snapshot), "utf8");
    const { prepared, opening } = await loadPrepared(pathToFileURL(dir + "/"));
    const phd = prepared.get("phd");
    assert.ok(phd);
    assert.equal(phd.funnel.read, 4);
    assert.equal(opening.quote, quoteA);
    assert.deepEqual(phd.recommendedQuestions, [
      { title: "读博还是直接工作，过来人怎么看？", url: "https://www.zhihu.com/question/100001?utm_source=test" },
      { title: "硕士毕业放弃读博后悔吗？", url: "https://www.zhihu.com/question/100006" },
      { title: "博士退学去工作是一种怎样的体验？", url: "https://www.zhihu.com/question/100007" }
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hasAffirmativeRegret 双向纠偏：补强强反悔句式，精准排除怕后悔/假设/回顾与转折不后悔", () => {
  const trueCases = [
    "再来一次我肯定不会选二战",
    "如果再选一次我绝对不读博了",
    "重来一次我绝不去那个小县城",
    "现在回想起来肠子都悔青了",
    "我二战就是因为我觉得不读这个研我会后悔，但是现在真的读了又感觉很累很折磨，再来一次我肯定不会选二战。",
    "当时后悔了一阵子，现在不后悔了。可后来换了新部门，再来一次我绝对不选这个方向。"
  ];
  for (const text of trueCases) {
    assert.equal(hasAffirmativeRegret(text), true, "真后悔句式应返回 true: " + text);
  }

  const falseCases = [
    "怕以后后悔才去读博的",
    "担心将来后悔所以留在了大城市",
    "当初觉得不读研会后悔",
    "如果当初不辞职我会后悔一辈子",
    "当时后悔了一阵子，现在不后悔了",
    "当时挺后悔的，如今早就不后悔了",
    "重来一次我绝不后悔这个选择",
    "再来一次我也不会后悔"
  ];
  for (const text of falseCases) {
    assert.equal(hasAffirmativeRegret(text), false, "假设/回顾/转折否定不应误判为真后悔: " + text);
  }
});

test("hasExplicitBinaryChoice 支持中英空格及后缀（gap 一年/值不值得/划不划算/好不好/后悔吗）且不误判宽泛提问", () => {
  for (const explicit of [
    "要不要 gap 一年",
    "辞职 gap 一年值不值得？",
    "跨专业考研值不值得",
    "转码划不划算",
    "三十岁裸辞好不好",
    "回老家工作后悔吗",
    "出国留学靠谱吗",
    "应不应该退学重来"
  ]) {
    assert.equal(hasExplicitBinaryChoice(explicit), true, "应识别为明确二选一: " + explicit);
  }
  for (const vague of [
    "该从事什么行业",
    "现在做点什么好不好",
    "不知道以后怎么选值不值得",
    "现在很迷茫，以后会后悔吗"
  ]) {
    assert.equal(hasExplicitBinaryChoice(vague), false, "宽泛问句不应误判为明确二选一: " + vague);
  }
});

test("journey 质量防线：拦截机构广告/读者来信/半句截断/纯导语，并净化 badge（≤14 字且剔除答主/开源项目）", () => {
  // 1) badge 净化与回退
  assert.equal(sanitizeBadge("浙江大学 信息与通信工程硕士"), "浙江大学 信息与通信工程硕士");
  assert.equal(sanitizeBadge("南京大学 软件工程硕士"), "南京大学 软件工程硕士");
  assert.equal(sanitizeBadge("知势榜教育校园领域影响力榜上榜答主"), "");
  assert.equal(sanitizeBadge("开源项目《CodingLife-UserSide》 作者"), "");
  assert.equal(sanitizeBadge("法律话题下的优秀答主"), "");
  assert.equal(sanitizeBadge("某机构官方认证机构号"), "");

  // 2) 工具函数单项校验
  assert.equal(isCommercialOrAdSource({ author: "新东方考研", badge: "", excerpt: "考研干货" }), true);
  assert.equal(isCommercialOrAdSource({ author: "中公教育", badge: "", excerpt: "考公经历" }), true);
  assert.equal(isCommercialOrAdSource({ author: "粉笔小王", badge: "", excerpt: "考编分享" }), true);
  assert.equal(isCommercialOrAdSource({ author: "研途帮", badge: "", excerpt: "上岸经历" }), true);
  assert.equal(isCommercialOrAdSource({ author: "普通知友", badge: "企业官方", excerpt: "测试" }), true);
  assert.equal(isCommercialOrAdSource({ author: "普通知友", badge: "", excerpt: "私信我领取免费资料包" }), true);
  assert.equal(
    isReaderLetterOrSubmission("公周老师：我去年研究生毕业回到北方老家，希望能得到您的建议。——星球背锅侠Zik"),
    true
  );
  assert.equal(isReaderLetterOrSubmission("网友投稿：我工作两年辞职回老家，现在感觉落差挺大。"), true);
  assert.equal(isReaderLetterOrSubmission("我读博三年——其实压力很大——后来还是顺利毕业了。"), false);
  assert.equal(isIntroTeaserQuote("作为二战上岸的过来人，下面我来说说。"), true);
  assert.equal(isCleanSentenceBoundary("我在国企干了三年，虽然涨薪慢但作息规律，生活很踏实。"), true);
  assert.equal(isCleanSentenceBoundary("但是心理上已经没有了冲劲"), false);
  assert.equal(isCleanSentenceBoundary("，后来我就决定直接辞职了。"), false);

  // 3) assembleJourney({ strictQuality: true }) 联合拦截与 badge 回退 role_from_text
  const outline = { title: "留在大城市，还是回老家？", paths: { a: { name: "留在大城市" }, b: { name: "回老家" } } };
  const qGood = "我是英语师范专业毕业，在老家县城当老师两年，虽然工资不高但寒暑假和陪伴家人让我觉得踏实。";
  const qAd = "我在北京备考一年顺利上岸，大家想看规划的可以私信我领取免费资料包一起冲刺。";
  const qAgency = "我去年辅导过很多同学留在一线城市，自己也亲身经历过租房和通勤的苦日子。";
  const qLetter = "公周老师：我去年研究生毕业，回到北方老家进入银行工作，希望能得到您的建议。——星球背锅侠Zik";
  const qTeaser = "我在上海工作了三年最后还是决定回老家县城，大概就是我这样。";
  const qCut = "我毕业的时候放弃了大城市直接回老家工作，但是心理上已经没有了冲劲";

  const sources = normalizeSources([
    {
      Url: "https://www.zhihu.com/answer/9301", AuthorName: "真经历",
      AuthorBadgeText: "开源项目《CodingLife-UserSide》 作者", ContentText: qGood
    },
    { Url: "https://www.zhihu.com/answer/9302", AuthorName: "普通人", ContentText: qAd },
    { Url: "https://www.zhihu.com/answer/9303", AuthorName: "新东方职场", ContentText: qAgency },
    { Url: "https://zhuanlan.zhihu.com/p/9304", AuthorName: "公周", AuthorBadgeText: "法律话题下的优秀答主", ContentText: qLetter },
    { Url: "https://www.zhihu.com/answer/9305", AuthorName: "铺垫党", ContentText: qTeaser },
    { Url: "https://www.zhihu.com/answer/9306", AuthorName: "截断党", ContentText: qCut }
  ]);
  const assessments = [
    { key: "answer:9301", is_first_person: true, path: "b", stage: 1, quote: qGood, role_from_text: "英语师范专业" },
    { key: "answer:9302", is_first_person: true, path: "a", stage: 1, quote: qAd },
    { key: "answer:9303", is_first_person: true, path: "a", stage: 1, quote: qAgency },
    { key: "article:9304", is_first_person: true, path: "b", stage: 1, quote: "我去年研究生毕业，回到北方老家进入银行工作，希望能得到您的建议。" },
    { key: "answer:9305", is_first_person: true, path: "b", stage: 2, quote: qTeaser },
    { key: "answer:9306", is_first_person: true, path: "b", stage: 1, quote: qCut }
  ];

  const strictRes = assembleJourney(outline, sources, assessments, {}, [], undefined, { strictQuality: true });
  assert.deepEqual(strictRes.cards.map((c) => c.id), ["answer-9301"]);
  // 过长含「开源项目」的 badge 被剔除，自动回退到经过核对的原文自述 role_from_text
  assert.equal(strictRes.cards[0].role, "英语师范专业");
  assert.equal(strictRes.funnel.dropped_no_story, 4);
  assert.equal(strictRes.funnel.dropped_mismatch, 1);
});

test("非传统领域（gap 一年/分手/转码/留学）补捞搜词与否定路 B 改写，绝不拼出「分手 干了几年」", async () => {
  assert.match(rewriteNegativeSubject("暂不转码"), /没转码.*留在本专业/);
  assert.match(rewriteNegativeSubject("暂不分手"), /没分手.*继续在一起/);
  assert.match(rewriteNegativeSubject("暂不辞职"), /没辞职.*继续工作/);
  assert.match(rewriteNegativeSubject("暂不留学"), /没留学.*国内发展/);

  const breakupOutline = {
    title: "分手，还是继续在一起？",
    paths: { a: { name: "分手" }, b: { name: "暂不分手" } },
    queries: { a: [], b: [] }
  };
  const breakupEarly = buildRefillQueriesForPath(breakupOutline, "a", new Set(), { missingEarly: true, missingLate: false });
  const breakupGeneral = buildRefillQueriesForPath(breakupOutline, "a", new Set(), { missingEarly: false, missingLate: true });
  const stayGeneral = buildRefillQueriesForPath(breakupOutline, "b", new Set(), { missingEarly: false, missingLate: true });
  for (const q of [...breakupEarly, ...breakupGeneral, ...stayGeneral]) {
    assert.doesNotMatch(q, /干了几年|头两年/, "情感话题绝不能出现职场套词: " + q);
  }
  assert.ok(breakupGeneral.some((q) => /半年后|一年后|后来怎么样/.test(q)));
  assert.ok(stayGeneral.some((q) => /没分手|继续在一起/.test(q)));

  const gapOutline = {
    title: "辞职 gap 一年，还是继续工作？",
    paths: { a: { name: "辞职 gap 一年" }, b: { name: "暂不辞职" } },
    queries: { a: [], b: [] }
  };
  const gapEarly = buildRefillQueriesForPath(gapOutline, "a", new Set(), { missingEarly: true, missingLate: false });
  const gapGeneral = buildRefillQueriesForPath(gapOutline, "a", new Set(), { missingEarly: false, missingLate: true });
  for (const q of [...gapEarly, ...gapGeneral]) {
    assert.doesNotMatch(q, /干了几年|头两年/, "gap 一年话题绝不能出现干了几年/头两年: " + q);
  }
  assert.ok([...gapEarly, ...gapGeneral].some((q) => /回来找工作|空窗期|裸辞/.test(q)));

  const switchOutline = {
    title: "转码，还是暂不转码？",
    paths: { a: { name: "转码" }, b: { name: "暂不转码" } },
    queries: { a: [], b: [] }
  };
  const switchB = buildRefillQueriesForPath(switchOutline, "b", new Set(), { missingEarly: true, missingLate: true });
  assert.ok(switchB.every((q) => !q.includes("暂不转码") && q.includes("没转码")));

  const abroadOutline = {
    title: "出国留学，还是国内读研？",
    paths: { a: { name: "出国留学" }, b: { name: "国内读研" } },
    queries: { a: [], b: [] }
  };
  const abroadGeneral = buildRefillQueriesForPath(abroadOutline, "a", new Set(), { missingEarly: false, missingLate: true });
  assert.ok(abroadGeneral.every((q) => !q.includes("干了几年")));
  assert.ok(abroadGeneral.some((q) => /回国|留下来|毕业后/.test(q)));

  // understand 提示词包含否定路 B 改写与改道线索提示
  let prompt = "";
  await understand("要不要转码", {
    ready: true,
    json: async (instructions) => {
      prompt = instructions;
      return {
        risk: "none",
        ambiguous: false,
        clarify: null,
        title: "转码，还是暂不转码？",
        paths: { a: { name: "转码" }, b: { name: "暂不转码" } },
        queries: { a: [], b: [] },
        questions: [
          { ask: "你有编程基础吗？", options: [{ label: "学过一点", tag: "有基础" }, { label: "零基础", tag: "零基础" }, { label: "说不清", tag: null }] },
          { ask: "能承受脱产过渡期吗？", options: [{ label: "可以脱产", tag: "可脱产" }, { label: "需边工作边学", tag: "在职转" }, { label: "还没想好", tag: null }] }
        ]
      };
    }
  });
  assert.match(prompt, /否定路 B 搜词改写/);
  assert.match(prompt, /退学\/辞职转行\/折返/);
});

test("expandBranch 二次复核未通过或跨路的候选卡不得进入结果和树", async () => {
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const baseA = "我读博第一年每天泡在实验室里做基础实验，进度虽然慢但挺踏实。";
  const baseB = "我硕士毕业直接去企业做测试，第一年节奏紧凑但能按月存下钱。";
  const journey = assembleJourney(outline, normalizeSources([
    { Url: "https://www.zhihu.com/answer/9950", ContentText: baseA },
    { Url: "https://www.zhihu.com/answer/9949", ContentText: baseB }
  ]), [
    { key: "answer:9950", is_first_person: true, path: "a", stage: 1, quote: baseA },
    { key: "answer:9949", is_first_person: true, path: "b", stage: 1, quote: baseB }
  ]);
  const pinB = journey.tree.pins.find((pin) => pin.path === "b");

  const candFailVerify = "我硕士毕业后进了企业做硬件测试，第一年经常跑产线但上手很快。";
  const candWrongPath = "我硕士毕业选择读博，博二每天在实验室跑数据压力不小。";
  const candPass = "我硕士毕业直接去企业做后端开发，第一年加班多但收入涨得明显。";
  const candAllFail = "我毕业进制造企业做工艺，第二年终于能独立带产线调试。";

  let verifyCalls = 0;
  let round = 1;
  const zhihu = {
    ready: true,
    search: async () => round === 1
      ? [
          { Url: "https://www.zhihu.com/answer/9951", ContentText: candFailVerify },
          { Url: "https://www.zhihu.com/answer/9952", ContentText: candWrongPath },
          { Url: "https://www.zhihu.com/answer/9953", ContentText: candPass }
        ]
      : [{ Url: "https://www.zhihu.com/answer/9954", ContentText: candAllFail }]
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key, is_first_person: true, path: "b", stage: 1, quote: excerpt, event: { quote: excerpt }
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        verifyCalls++;
        if (round === 2) return { items: [] };
        return {
          items: [
            // answer-9951 故意缺席复核回执（未通过二次复核）
            { id: "answer-9952", path: "a", stage: 1, path_evidence: "选择读博", stage_evidence: "博二每天", reached_step: true },
            { id: "answer-9953", path: "b", stage: 1, path_evidence: "去企业做后端开发", stage_evidence: "第一年加班多", reached_step: true }
          ]
        };
      }
      if (input.events) return { groups: [] };
      return {};
    }
  };

  const res1 = await expandBranch(journey, { from: { type: "pin", pinId: pinB.id } }, { zhihu, llm });
  assert.equal(verifyCalls, 1);
  assert.equal(res1.status, "grown");
  assert.deepEqual(res1.addedCards.map(({ id }) => id), ["answer-9953"]);
  const treeIds1 = res1.tree.pins.flatMap(({ cardIds }) => cardIds);
  assert.ok(treeIds1.includes("answer-9953"));
  assert.equal(treeIds1.includes("answer-9951"), false, "二次复核未通过的新卡不得进树");
  assert.equal(treeIds1.includes("answer-9952"), false, "复核后属于另一条路的卡不得进树");

  round = 2;
  const res2 = await expandBranch(res1.journey, { from: { type: "pin", pinId: pinB.id } }, { zhihu, llm });
  assert.equal(verifyCalls, 2);
  assert.equal(res2.status, "none");
  assert.deepEqual(res2.addedCards, []);
  assert.deepEqual(res2.tree, res1.tree);
});

test("expandBranch 二次复核未明确确认 reached_step === true 的新卡不得进树", async () => {
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const parentEvent = "我读博第二年课题一直没有进展，心里特别焦虑。";
  const parentLater = "后来我申请换了课题组重新开题，半年才稳住节奏。";
  const otherB = "我硕士毕业直接进企业做算法，头两年项目压力不小。";
  const journey = assembleJourney(outline, normalizeSources([
    { Url: "https://www.zhihu.com/answer/9960", ContentText: parentEvent + parentLater },
    { Url: "https://www.zhihu.com/answer/9959", ContentText: otherB }
  ]), [
    {
      key: "answer:9960", is_first_person: true, path: "a", stage: 1,
      quote: parentEvent + parentLater, event: { quote: parentEvent }, later: { quote: parentLater }
    },
    { key: "answer:9959", is_first_person: true, path: "b", stage: 1, quote: otherB }
  ]);

  const candidates = [
    { id: 9961, text: "我读博第三年换了实验方案，虽然还是原课题组但效率高了不少。" },
    { id: 9962, text: "我读博第三年整理论文投稿，反复大修两次才终于录用。" },
    { id: 9963, text: "我读博第三年每天泡在实验室补数据，年底把开题报告补完了。" },
    { id: 9964, text: "我读博第三年也申请换了课题组重新开题，熬过半年后顺利发出了论文。" }
  ];
  let verifyInstructions = "";
  let verifyInput = null;
  let allFalse = false;
  const zhihu = {
    ready: true,
    search: async () => (allFalse
      ? [{ Url: "https://www.zhihu.com/answer/9965", ContentText: "我读博第四年一直在原组写毕业论文，基本没有换方向。" }]
      : candidates.map(({ id, text }) => ({ Url: `https://www.zhihu.com/answer/${id}`, ContentText: text })))
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key, is_first_person: true, path: "a", stage: 2, quote: excerpt, event: { quote: excerpt }
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        verifyInstructions = instructions;
        verifyInput = input;
        if (allFalse) {
          return {
            items: [{
              id: "answer-9965", path: "a", stage: 2,
              path_evidence: "读博第四年", stage_evidence: "第四年", reached_step: false
            }]
          };
        }
        return {
          items: [
            { id: "answer-9961", path: "a", stage: 2, path_evidence: "读博第三年", stage_evidence: "第三年", reached_step: false },
            { id: "answer-9962", path: "a", stage: 2, path_evidence: "读博第三年", stage_evidence: "第三年" },
            { id: "answer-9963", path: "a", stage: 2, path_evidence: "读博第三年", stage_evidence: "第三年", reached_step: "true" },
            { id: "answer-9964", path: "a", stage: 2, path_evidence: "读博第三年", stage_evidence: "第三年", reached_step: true }
          ]
        };
      }
      if (input.events) {
        return { groups: [{ label: "换课题组", cardIds: input.events.map(({ id }) => id) }] };
      }
      return {};
    }
  };

  const res = await expandBranch(journey, { from: { type: "later", cardId: "answer-9960" } }, { zhihu, llm });
  assert.match(verifyInstructions, /reached_step/);
  assert.deepEqual(verifyInput.step, { type: "later", text: parentLater });
  assert.equal(verifyInput.cards.length, 4);
  assert.ok(verifyInput.cards.every((card) => typeof card.event === "string" && card.event.length > 0));
  assert.equal(res.status, "grown");
  assert.deepEqual(res.addedCards.map(({ id }) => id), ["answer-9964"]);
  const childPin = res.tree.pins.find((pin) => pin.parent.type === "later" && pin.parent.cardId === "answer-9960");
  assert.ok(childPin);
  assert.equal(childPin.label, "换课题组");
  assert.equal(childPin.origin, "live");
  assert.deepEqual(childPin.cardIds, ["answer-9964"]);
  const allTreeIds = res.tree.pins.flatMap(({ cardIds }) => cardIds);
  for (const droppedId of ["answer-9961", "answer-9962", "answer-9963"]) {
    assert.equal(allTreeIds.includes(droppedId), false, `${droppedId} 未明确确认 reached_step===true，不得进树`);
  }

  allFalse = true;
  const noneRes = await expandBranch(journey, { from: { type: "later", cardId: "answer-9960" } }, { zhihu, llm });
  assert.equal(noneRes.status, "none");
  assert.deepEqual(noneRes.addedCards, []);
  assert.deepEqual(noneRes.tree, journey.tree);
  assert.equal(noneRes.journey.cards.find((card) => card.id === "answer-9960").laterSearch, "none");
});

test("buildJourney 首轮与补捞的 card 进度事件只在二次复核后发出，绝不推未过复核的卡且不重发", async () => {
  const outline = {
    title: "读博，还是去工作？",
    paths: { a: { name: "读博" }, b: { name: "去工作" } },
    queries: {
      a: ["读博 第一年 经历", "读博 几年后 现状", "读博 后悔"],
      b: ["硕士 工作 第一年 经历", "硕士 工作 几年后 现状", "硕士 工作 后悔"]
    }
  };
  const round1 = [
    { Url: "https://www.zhihu.com/answer/9971", ContentText: "我读博第一年每周都在补实验数据，节奏紧张但导师会帮着看方向。" },
    { Url: "https://www.zhihu.com/answer/9972", ContentText: "我当时在校园里旁听了几节学术报告，感觉气氛挺浓厚的。" },
    { Url: "https://www.zhihu.com/answer/9973", ContentText: "我原本想找工作，最后还是留下读博第二年发出了第一篇论文。" }
  ];
  const refill = [
    { Url: "https://www.zhihu.com/answer/9974", ContentText: "我毕业那年看了不少招聘信息，还在几个城市之间反复衡量。" },
    { Url: "https://www.zhihu.com/answer/9975", ContentText: "我硕士毕业直接去企业工作第一年，虽然忙但收入和成长都很实在。" }
  ];
  let searchCalls = 0;
  let synthesisPrompt = "";
  const zhihu = {
    search: async () => (++searchCalls <= 6 ? round1 : refill),
    recommend: async () => []
  };
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      if (input.sources) {
        return {
          items: input.sources.map(({ key, excerpt }) => ({
            key,
            is_first_person: true,
            path: key === "answer:9971" || key === "answer:9972" ? "a" : "b",
            stage: 1,
            quote: excerpt
          }))
        };
      }
      if (instructions.startsWith("独立复核")) {
        return {
          items: input.cards.flatMap(({ id }) => {
            if (id === "answer-9971") return [{ id, path: "a", stage: 1, path_evidence: "读博第一年", stage_evidence: "第一年" }];
            if (id === "answer-9972") return []; // 首轮未过复核
            if (id === "answer-9973") return [{ id, path: "a", stage: 1, path_evidence: "留下读博", stage_evidence: "第二年" }]; // 路线由 b 纠正为 a
            if (id === "answer-9974") return [{ id, path: "b", stage: 1, path_evidence: "原文不存在的证据", stage_evidence: "第一年" }]; // 补捞证据不匹配
            if (id === "answer-9975") return [{ id, path: "b", stage: 1, path_evidence: "去企业工作", stage_evidence: "第一年" }];
            return [];
          })
        };
      }
      if (input.events) return { groups: [] };
      if (input.stageMap) {
        synthesisPrompt = instructions;
        return { stages: [], map: { a: [], b: [], regrets: [] } };
      }
      return {};
    }
  };

  const events = [];
  const result = await buildJourney(outline, [], zhihu, llm, (event) => events.push(event));
  const verifyIndex = events.findIndex(({ phase }) => phase === "verifying");
  const refillIndex = events.findIndex(({ phase }) => phase === "refilling");
  assert.ok(verifyIndex >= 0 && refillIndex > verifyIndex);

  const cardEvents = events.map((event, index) => ({ event, index })).filter(({ event }) => event.phase === "card");
  assert.ok(cardEvents.every(({ index }) => index > verifyIndex), "任何 card 事件都不能早于 verifying");

  const round1Cards = cardEvents.filter(({ index }) => index < refillIndex).map(({ event }) => event.card);
  const refillCards = cardEvents.filter(({ index }) => index > refillIndex).map(({ event }) => event.card);
  assert.deepEqual(round1Cards.map(({ id, path }) => [id, path]), [["answer-9971", "a"], ["answer-9973", "a"]]);
  assert.deepEqual(refillCards.map(({ id, path }) => [id, path]), [["answer-9975", "b"]]);
  assert.equal(cardEvents.some(({ event }) => event.card.id === "answer-9972" || event.card.id === "answer-9974"), false);
  assert.deepEqual(result.cards.map(({ id }) => id).sort(), ["answer-9971", "answer-9973", "answer-9975"]);
  assert.match(synthesisPrompt, /不用「我、我们」/);
  assert.match(synthesisPrompt, /不装成过来人/);
});

test("guardJourneyAi 统一送 guardAi 核对，未通过的旁白、后悔和改道总结不出现在结果里，模型不可用时全部清空", async () => {
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const fromA = "我本科毕业后工作两年，积累了一点工程经验。";
  const toA = "后来辞职回来读博，现在有点后悔当初草率决定。";
  const fromB = "我刚入学读博时以为自己适合做基础科研。";
  const toB = "博二我办理退学转去企业做研发，现在有点后悔当初草率决定。";
  const steadyA = "我读博第三年换了新课题，重新整理了实验方案之后进度稳了下来。";

  const sources = normalizeSources([
    { Url: "https://www.zhihu.com/answer/9981", AuthorName: "甲君", ContentText: fromA + toA },
    { Url: "https://www.zhihu.com/answer/9982", AuthorName: "乙君", ContentText: fromB + toB },
    { Url: "https://www.zhihu.com/answer/9983", AuthorName: "丙君", ContentText: steadyA }
  ]);
  const assessments = [
    {
      key: "answer:9981", is_first_person: true, path: "a", stage: 0, quote: fromA + toA,
      transition: { from: "b", to: "a", summary: "工作两年后辞职回来读博", from_evidence: fromA, to_evidence: toA }
    },
    {
      key: "answer:9982", is_first_person: true, path: "b", stage: 1, quote: fromB + toB,
      transition: { from: "a", to: "b", summary: "读博中途退学转去企业做研发", from_evidence: fromB, to_evidence: toB }
    },
    { key: "answer:9983", is_first_person: true, path: "a", stage: 2, quote: steadyA }
  ];
  const journey = assembleJourney(outline, sources, assessments, {
    stages: [
      { id: 0, narration: "有过来人在做决定那年辞职回来读博。", from: ["answer-9981"] },
      { id: 1, narration: "我在第一年退学去企业做研发后觉得很轻松。", from: ["answer-9982"] },
      { id: 2, narration: "一位讲述者在第三年换了新课题后进度稳了下来。", from: ["answer-9983"] }
    ],
    map: {
      a: [],
      b: [],
      regrets: [
        { path: "a", text: "有过来人提到辞职回来读博后很后悔。", from: ["answer-9981"] },
        { path: "b", text: "一位讲述者提到退学后心里有些后悔。", from: ["answer-9982"] }
      ]
    }
  });
  const snapshotBefore = structuredClone(journey);

  let guardCalls = 0;
  let seenInput = null;
  const llm = {
    ready: true,
    json: async (instructions, input) => {
      assert.ok(instructions.startsWith("你是独立的内容复核员"));
      guardCalls++;
      seenInput = input;
      return {
        items: input.items.map(({ id }) => ({
          id,
          verdict: id === "stage:2" || id === "transition:1"
            ? "unsupported"
            : (id === "regret:1" ? "contradicts" : "supported")
        }))
      };
    }
  };

  const guarded = await guardJourneyAi(journey, { llm, userText: "研二材料专业纠结读博还是工作" });
  assert.equal(guardCalls, 1, "旁白、后悔、改道总结应合为一批送 guardAi");
  assert.equal(seenInput.userText, "研二材料专业纠结读博还是工作");
  const sentIds = seenInput.items.map(({ id }) => id);
  assert.equal(sentIds.includes("stage:1"), false, "带第一人称「我」的旁白应被 guardAi 程序核对直接拦下");
  assert.ok(sentIds.includes("stage:0") && sentIds.includes("stage:2"));
  assert.ok(sentIds.includes("regret:0") && sentIds.includes("regret:1"));
  assert.ok(sentIds.includes("transition:0") && sentIds.includes("transition:1"));

  assert.equal(guarded.stages[0].narration, "有过来人在做决定那年辞职回来读博。");
  assert.deepEqual(guarded.stages[0].from, ["answer-9981"]);
  assert.equal(guarded.stages[1].narration, "");
  assert.deepEqual(guarded.stages[1].from, []);
  assert.equal(guarded.stages[2].narration, "");
  assert.deepEqual(guarded.stages[2].from, []);
  assert.deepEqual(guarded.map.regrets.map(({ from }) => from), [["answer-9981"]]);

  const card1 = guarded.cards.find(({ id }) => id === "answer-9981");
  const card2 = guarded.cards.find(({ id }) => id === "answer-9982");
  assert.equal(card1.transition.summary, "工作两年后辞职回来读博");
  assert.equal(card2.transition.summary, "");
  assert.equal(card2.transition.from_evidence, fromB);
  assert.equal(card2.transition.to_evidence, toB);
  assert.equal(guarded.map.transitions.find(({ card }) => card === "answer-9982").summary, "");
  assert.equal(guarded.map.transitions.find(({ card }) => card === "answer-9982").from_evidence, fromB);
  assert.deepEqual(journey, snapshotBefore, "guardJourneyAi 不应修改入参 journey");

  // 模型不可用或调用异常时，全部 AI 字段清空，旅程照常返回
  for (const brokenLlm of [
    { ready: false, json: async () => ({}) },
    { ready: true, json: async () => { throw new Error("model down"); } }
  ]) {
    const degraded = await guardJourneyAi(journey, { llm: brokenLlm, userText: "" });
    assert.ok(degraded.stages.every((stage) => stage.narration === "" && stage.from.length === 0));
    assert.deepEqual(degraded.map.regrets, []);
    assert.equal(degraded.cards.length, 3);
    assert.ok(degraded.cards.filter((c) => c.transition).every((c) => c.transition.summary === "" && c.transition.from_evidence));
    assert.ok(degraded.map.transitions.every((t) => t.summary === "" && t.from_evidence));
  }
});

test("expandBranch 对新增卡改道总结过 guardAi，未通过仅清空 summary 保留换路原话", async () => {
  const outline = { title: "读博，还是去工作？", paths: { a: { name: "读博" }, b: { name: "去工作" } } };
  const baseB = "我硕士毕业去企业做后端开发，第一年忙但成长挺快。";
  const journey = assembleJourney(outline, normalizeSources([
    { Url: "https://www.zhihu.com/answer/9990", ContentText: baseB }
  ]), [
    { key: "answer:9990", is_first_person: true, path: "b", stage: 1, quote: baseB }
  ]);
  const pinB = journey.tree.pins[0];
  const from = "我在高校读博一年半后发现课题实在做不下去。";
  const to = "我退学转去互联网企业做研发，第一年就把节奏理顺了。";
  const fresh = { Url: "https://www.zhihu.com/answer/9991", ContentText: from + to };

  let guardCalled = false;
  const result = await expandBranch(journey, { from: { type: "pin", pinId: pinB.id } }, {
    zhihu: { ready: true, search: async () => [fresh] },
    llm: {
      ready: true,
      json: async (instructions, input) => {
        if (input.sources) {
          return {
            items: [{
              key: "answer:9991", is_first_person: true, path: "b", stage: 1, quote: to, event: { quote: to },
              transition: { from: "a", to: "b", summary: "退学转去互联网企业做研发", from_evidence: from, to_evidence: to }
            }]
          };
        }
        if (instructions.startsWith("独立复核")) {
          return {
            items: [{
              id: "answer-9991", path: "b", stage: 1, path_evidence: "互联网企业做研发", stage_evidence: "第一年就把",
              reached_step: true,
              transition: { from: "a", to: "b", summary: "退学转去互联网企业做研发", from_evidence: from, to_evidence: to }
            }]
          };
        }
        if (instructions.startsWith("你是独立的内容复核员")) {
          guardCalled = true;
          return { items: input.items.map(({ id }) => ({ id, verdict: "unsupported" })) };
        }
        return {};
      }
    }
  });
  assert.equal(guardCalled, true);
  assert.equal(result.status, "grown");
  assert.equal(result.addedCards[0].transition.summary, "");
  assert.equal(result.addedCards[0].transition.from_evidence, from);
  assert.equal(result.addedCards[0].transition.to_evidence, to);
  assert.equal(result.map.transitions.find(({ card }) => card === "answer-9991").summary, "");
});

test("guardPrecomputeSnapshot 与 guardPresetSnapshot 复用 guardJourneyAi 清除未通过的 AI 字段", async () => {
  const preset = presets.find(({ id }) => id === "phd");
  const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
  const from = "我读博一年后发现实验方向一直推进不了，决定办理退学手续离开实验室。";
  const to = "我退学进了企业做算法工程，头两年每天跟着项目上线虽然很忙，但收入和成长都很充实。";
  const textA = "我刚入学读博第一年每天都在看文献写综述，课题迟迟定不下来，其实挺后悔当初没先工作。";
  const snapshot = {
    generated_at: "2026-12-01T00:00:00.000Z",
    sources: [
      { Url: "https://www.zhihu.com/answer/9995", AuthorName: "甲同学", ContentText: textA },
      { Url: "https://www.zhihu.com/answer/9996", AuthorName: "乙同学", ContentText: from + to }
    ],
    assessments: [
      { key: "answer:9995", is_first_person: true, path: "a", stage: 0, quote: textA, tags: [tags[0]] },
      {
        key: "answer:9996", is_first_person: true, path: "b", stage: 1, quote: to, tags: [tags[0]],
        transition: { from: "a", to: "b", summary: "读博一年后退学进企业做算法", from_evidence: from, to_evidence: to }
      }
    ],
    synthesis: {
      stages: [
        { id: 0, narration: "有过来人在刚入学读博时记录了自己的真实感受。", from: ["answer-9995"] },
        { id: 1, narration: "一位讲述者在企业头两年过得非常充实。", from: ["answer-9996"] }
      ],
      map: {
        a: [],
        b: [],
        regrets: [{ path: "a", text: "有过来人提到刚读博时后悔没先工作。", from: ["answer-9995"] }]
      }
    }
  };
  const mockLlm = {
    ready: true,
    json: async (instructions, input) => {
      assert.ok(instructions.startsWith("你是独立的内容复核员"));
      return {
        items: input.items.map(({ id }) => ({
          id,
          verdict: id === "stage:0" ? "supported" : "unsupported"
        }))
      };
    }
  };
  const assembled = assembleJourney(
    preset, normalizeSources(snapshot.sources), snapshot.assessments, snapshot.synthesis, tags, snapshot.generated_at, { prepared: true }
  );
  const precomputed = await guardPrecomputeSnapshot(snapshot, assembled, { llm: mockLlm });
  const refreshed = await guardPresetSnapshot(preset, snapshot, tags, { llm: mockLlm });

  for (const out of [precomputed, refreshed]) {
    assert.deepEqual(out.synthesis.stages.map(({ id }) => id), [0]);
    assert.deepEqual(out.synthesis.map.regrets, []);
    const tr = out.assessments.find(({ key }) => key === "answer:9996").transition;
    assert.equal(tr.summary, "");
    assert.equal(tr.from_evidence, from);
    assert.equal(tr.to_evidence, to);
  }
});

test("journey.js 反统计正则放行过半年与过半个月，仍拦截过半人群统计", () => {
  const quote = "我在大厂工作两年后辞职回老家，头半年收入降了一截，但作息规律了许多，周末能陪家人。";
  const sources = normalizeSources([{ Url: "https://www.zhihu.com/answer/9998", AuthorName: "测试者", ContentText: quote }]);
  const assessments = [{ key: "answer:9998", is_first_person: true, path: "a", stage: 1, quote }];
  const outline = { title: "留在大城市还是回老家", paths: { a: { name: "回老家" }, b: { name: "留在大城市" } } };

  const allowed = "有讲述者提到过半年才适应新节奏，过半个月才拿到录用通知。";
  const ok = assembleJourney(outline, sources, assessments, {
    stages: [{ id: 1, narration: allowed, from: ["answer-9998"] }]
  });
  assert.equal(ok.stages[1].narration, allowed);

  const blocked = assembleJourney(outline, sources, assessments, {
    stages: [{ id: 1, narration: "过半返乡者觉得收入下降。", from: ["answer-9998"] }]
  });
  assert.equal(blocked.stages[1].narration, "");
});
