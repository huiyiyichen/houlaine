import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { sentenceAligned as referenceSentenceAligned } from "../scripts/dev/tree-spec-phd.mjs";
import { buildGraph, inferOutcome, mergeGraphPatch, OUTCOMES, verifyDualTransition } from "./graph.js";
import { assembleJourney } from "./journey.js";
import { loadPrepared } from "./prepared.js";
import { presets, stageNames } from "./presets.js";
import { plainExcerpt, sentenceAligned, verifiedQuote } from "./verify.js";
import { normalizeSources } from "./zhihu.js";

const outline = {
  title: "毕业后在哪座城工作？",
  paths: { a: { name: "留在大城市" }, b: { name: "回老家" } },
  questions: [
    { options: [{ label: "工资多少", tag: "工资" }, { label: "岗位好找吗", tag: "求职方向" }, { label: "说不清", tag: null }] },
    { options: [{ label: "租房成本", tag: "租房" }, { label: "通勤远近", tag: "通勤" }, { label: "房租", tag: "租房" }] }
  ]
};

function card(id, path, stage, text, tags, extra = {}) {
  return { id, path, stage, text, tags, ...extra };
}

const cards = [
  card("stay", "a", 1, "我留在上海工作，工资足够付租房开销，第一年就存下了一笔钱。", ["工资", "租房"]),
  card("return", "b", 1, "我回老家工作以后很后悔，工资扣掉租房开销后就所剩无几了。", ["工资", "租房"]),
  card("pressure", "a", 2, "我进公司三年，每天高压加班到半夜，焦虑得一周都失眠。", ["通勤"]),
  card("switch", "b", 2, "我留在大城市做运营四年，后来辞职回老家考上了农商行。", ["求职方向"], {
    transition: { from: "a", to: "b", summary: "从上海运营岗位辞职回乡", evidence: "我留在大城市做运营四年，后来辞职回老家考上了农商行。" }
  }),
  card("jobs", "b", 0, "我在县城面试了几轮，最后选了离爸妈近的岗位，方便照顾他们。", ["求职方向"]),
  card("commute", "a", 3, "我买房后改坐地铁通勤，虽然单程更长，但我很后悔没有早点搬家。", ["通勤"], {
    outcome: "steady",
    factors: [{ id: "fac_commute", label: "地铁通勤变化", evidence: "我买房后改坐地铁通勤，" }]
  })
];

function assertTopology(graph, graphCards) {
  const byId = new Map(graphCards.map((item) => [item.id, item]));
  const conditions = new Set(graph.conditions.map(({ id }) => id));
  const factors = new Map(graph.factors.map((factor) => [factor.id, factor]));
  const layers = new Set(graph.edges.map(({ layer }) => layer));
  assert.deepEqual(layers, new Set(["cond_to_factor", "factor_to_card", "card_to_outcome"]));
  assert.equal(new Set(graph.edges.map(({ layer, source, target }) => JSON.stringify([layer, source, target]))).size, graph.edges.length);
  assert.deepEqual(graph.outcomes, OUTCOMES);
  for (const factor of factors.values()) {
    assert.ok(factor.cardIds.length > 0);
    assert.ok(factor.expandQuery.includes(factor.label));
    const memberPaths = new Set(factor.cardIds.map((id) => byId.get(id).path));
    assert.equal(factor.pathBias, memberPaths.size === 1 ? [...memberPaths][0] : "both");
    for (const id of factor.cardIds) {
      assert.ok(byId.get(id).factors.some(({ id }) => id === factor.id));
      assert.ok(graph.edges.some((edge) => edge.layer === "factor_to_card" && edge.source === factor.id && edge.target === id));
    }
  }
  for (const edge of graph.edges) {
    assert.ok(edge.weight > 0 && edge.weight <= 1);
    if (edge.layer === "cond_to_factor") {
      assert.ok(conditions.has(edge.source) && factors.has(edge.target));
      assert.ok(factors.get(edge.target).cardIds.some((id) => byId.get(id).conditions[edge.source]?.weight > 0));
    } else if (edge.layer === "factor_to_card") {
      assert.ok(factors.get(edge.source).cardIds.includes(edge.target));
      assert.equal(edge.path, byId.get(edge.target).path);
    } else {
      assert.equal(edge.target, byId.get(edge.source).outcome);
      assert.equal(edge.path, byId.get(edge.source).path);
      assert.equal(edge.weight, 1);
    }
  }
  for (const item of graphCards) {
    assert.ok(item.outcome === null || OUTCOMES.some(({ id }) => id === item.outcome));
    assert.ok(item.factors.length);
    const counter = byId.get(item.counterExampleId);
    assert.ok(counter && counter.id !== item.id && (counter.path !== item.path ||
      (counter.outcome && item.outcome && counter.outcome !== item.outcome)), item.id);
    assert.equal(graph.edges.filter((edge) => edge.layer === "card_to_outcome" && edge.source === item.id).length,
      item.outcome === null ? 0 : 1);
  }
}

test("buildGraph 构建四层拓扑，核验卡片证据并按相似度配对反例", () => {
  const input = structuredClone(cards);
  [input[1], input[2]] = [input[2], input[1]];
  input[0].conditions = {
    cond_工资: { weight: 0.8, evidence: "工资足够付租房开销" },
    cond_通勤: { weight: 1, evidence: "我每周从月球乘火箭通勤" }
  };
  const before = structuredClone(input);
  const sourcesById = new Map(input.map(({ id, text }) => [id, { excerpt: text }]));
  const { graph, cards: enriched } = buildGraph({ outline, cards: input, sourcesById });

  assert.deepEqual(input, before);
  assert.equal(graph.conditions.length, 4);
  assert.equal(new Set(graph.conditions.map(({ id }) => id)).size, 4);
  assert.deepEqual(new Set(graph.conditions.map(({ mappedTag }) => mappedTag)), new Set(["工资", "租房", "求职方向", "通勤"]));
  assert.ok(graph.factors.length >= 5 && graph.factors.length <= 8);
  assert.ok(graph.factors.some(({ id }) => id === "fac_commute"));
  assertTopology(graph, enriched);
  assert.deepEqual(enriched.map(({ outcome }) => outcome), [null, "struggle", "regret", "switched", null, null]);
  assert.equal(enriched[0].counterExampleId, "return");
  assert.equal(enriched[0].conditions.cond_工资.weight, 0.8);
  assert.ok(!Object.hasOwn(enriched[0].conditions, "cond_通勤"));
  assert.equal(inferOutcome({ text: "虽然累，我并不后悔当初留下来。" }), null);
  assert.equal(inferOutcome({ text: "我昨天刚被裁了，今天才去办完交接。", outcome: "steady" }), null);
  assert.equal(buildGraph({ outline, cards: cards.slice(0, 1) }).cards[0].counterExampleId, null);
});

test("verifyDualTransition 将双端各自扩句，旧单段证据不拆成双端", () => {
  const from = "我在<em>上海</em>做了四年软件开发，";
  const to = "后来辞职回老家成了中学老师。";
  const excerpt = `毕业时工作并不好找。 ${from}${to} 我在学校带了三届毕业班。`;
  const raw = { from: "留在大城市", to: "回老家", summary: "从上海的软件开发转到老家教书" };
  const explicit = verifyDualTransition({
    ...raw, from_evidence: "我在上海做了四年软件开发", to_evidence: to
  }, excerpt, outline);
  const legacy = verifyDualTransition({ ...raw, evidence: from + to }, excerpt, outline);
  const whole = plainExcerpt(from + to);
  const expected = { from: "a", to: "b", summary: raw.summary };
  assert.deepEqual(explicit, { ...expected, evidence: null, from_evidence: whole, to_evidence: whole });
  assert.deepEqual(legacy, { ...expected, evidence: whole, from_evidence: null, to_evidence: null });
  assert.ok(sentenceAligned(plainExcerpt(excerpt), whole));
  assert.equal(verifiedQuote(excerpt, whole, 4), whole);
  assert.equal(verifyDualTransition({
    ...raw, evidence: from + to, from_evidence: from, to_evidence: "搬到冰岛以后我成为火山向导。"
  }, excerpt, outline), null);
  assert.equal(verifyDualTransition({
    ...raw, from_evidence: "我在上海做了四年的软件开发，", to_evidence: to
  }, excerpt, outline), null);
  assert.equal(verifyDualTransition({ ...raw, to: raw.from, evidence: from + to }, excerpt, outline), null);
  const long = "我在上海做了四年软件开发，" + "甲".repeat(240) + "。" + to;
  assert.equal(verifyDualTransition({ ...raw, from_evidence: "我在上海做了四年软件开发", to_evidence: to }, long, outline), null);
  assert.equal(verifyDualTransition({ ...raw, evidence: "我在上海做了四年软件开发" }, long, outline), null);
});

test("改道容许标点和空格差异，上屏保留原文切片", () => {
  const from = "我之前在上海做了三年产品经理,每天加班到很晚,身体越来越差。";
  const to = "后来我辞职回到了老家, 考进了县里的事业单位。";
  const summary = "从上海辞职回老家进事业单位";
  for (const candidate of [
    "后来我辞职回到了老家， 考进了县里的事业单位。",
    "后来我辞职回到了老家考进了县里的事业单位。",
    "后来我辞职回到了老家, 考进了县里的事业单位。！"
  ]) {
    assert.deepEqual(verifyDualTransition({ from: "a", to: "b", summary,
      from_evidence: from, to_evidence: candidate }, from + to, outline),
    { from: "a", to: "b", summary, evidence: null, from_evidence: from, to_evidence: to }, candidate);
  }
  const wrongWord = { from: "a", to: "b", summary, from_evidence: from,
    to_evidence: "后来我辞职回到了老家，考进了县里的国有企业。" };
  assert.equal(verifyDualTransition(wrongWord, from + to, outline), null);
});

test("改道用对齐器恢复标点后仍拒收跳过否定词的片段", () => {
  const from = "我之前在上海做了三年产品经理,每天加班到很晚,身体越来越差。";
  const to = "我并没有 搬回老家,继续做原来的工作。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家", from_evidence: from,
    to_evidence: "搬回老家，继续做原来的工作" };
  assert.equal(verifyDualTransition(raw, from + to, outline), null);
});

test("改道原话要求问号位置一致，问号对不上时找下一处，合格命中跳过否定仍整条丢弃", () => {
  const from = "我之前在上海做了三年产品经理。";
  const summary = "从上海辞职回老家工作";
  const check = (body, toEvidence) => verifyDualTransition({
    from: "a", to: "b", summary, from_evidence: from, to_evidence: toEvidence
  }, from + body, outline);
  const keep = (toEvidence) => ({
    from: "a", to: "b", summary, evidence: null, from_evidence: from, to_evidence: toEvidence
  });

  // 工单 BE-1 返工 7 第 1 条表格六行原样断言
  assert.equal(check("我后来辞职了。回老家工作？我从没考虑过。", "我后来辞职了，回老家工作。"), null);
  assert.equal(check("回老家工作？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作了吗？我从没考虑过。", "回老家工作"), null);
  assert.deepEqual(
    check("我搬回老家,在县城教书？那是他们的猜测。去年我真的搬回老家,在县城教书。", "搬回老家，在县城教书。"),
    keep("去年我真的搬回老家,在县城教书。")
  );
  assert.deepEqual(
    check("回老家工作？我从没考虑过。去年我还是回老家工作了。", "回老家工作"),
    keep("去年我还是回老家工作了。")
  );
  assert.deepEqual(
    check("我想回老家,可是能找到什么工作？", "我想回老家"),
    keep("我想回老家,可是能找到什么工作？")
  );

  // 第一处问号合格的命中如果跳过否定词，整条丢弃，不再往后找
  assert.equal(check("回老家工作？我从没考虑过。我并没有回老家工作。去年我还是回老家工作了。", "回老家工作"), null);
  // 命中后的引号、括号、空格跳过不算标点
  assert.equal(check("他说“回老家工作”？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作（今年）？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作 ？我从没考虑过。", "回老家工作"), null);
});

test("改道标点宽容命中补句末标点超 240 字且不补已在句界时不补，结尾为问号仍不丢问号", () => {
  const from = "我在上海做了四年软件开发。";
  const body = "我辞职回了老家," + "教书育人".repeat(58);
  assert.equal([...body].length, 240);
  const candidate = body.replace(",", "，");
  const raw = { from: "a", to: "b", summary: "从上海辞职回老家教书", from_evidence: from, to_evidence: candidate };
  assert.deepEqual(
    verifyDualTransition(raw, `${from}${body}。`, outline),
    { ...raw, evidence: null, to_evidence: body }
  );
  assert.equal(verifyDualTransition(raw, `${from}${body}？`, outline), null);
  assert.equal(verifyDualTransition({ ...raw, to_evidence: `${candidate}？` }, `${from}${body}？`, outline), null);
});

test("改道逐字命中优先于标点宽容，避免被前文否定句拦截", () => {
  const from = "我之前在上海做了三年产品经理。";
  const excerpt = `${from}我并没有说我搬回老家,在县城教书。去年我真的搬回老家， 在县城教书。`;
  const raw = {
    from: "a", to: "b", summary: "从上海搬回老家教书",
    from_evidence: from, to_evidence: "搬回老家，  在县城教书。"
  };
  assert.deepEqual(verifyDualTransition(raw, excerpt, outline), {
    ...raw, evidence: null, to_evidence: "去年我真的搬回老家， 在县城教书。"
  });
});

test("改道问号核对覆盖连续标点、空白句界与语气词、延伸保留及逐字继续找下一处", () => {
  const from = "我之前在上海做了三年产品经理。";
  const summary = "从上海辞职回老家工作";
  const check = (body, toEvidence) => verifyDualTransition({
    from: "a", to: "b", summary, from_evidence: from, to_evidence: toEvidence
  }, from + body, outline);
  const keep = (toEvidence) => ({
    from: "a", to: "b", summary, evidence: null, from_evidence: from, to_evidence: toEvidence
  });

  // 工单 BE-1 返工 8 表格十行原样断言
  assert.equal(check("回老家工作……？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作！？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作～？我从没考虑过。", "回老家工作"), null);
  assert.deepEqual(check("回老家工作……？我从没考虑过。", "回老家工作？"), keep("回老家工作……？"));
  assert.equal(check("回老家工作 吗？我从没考虑过。", "回老家工作"), null);
  assert.deepEqual(
    check("后来我辞职回老家教书了 为什么不留在上海？因为离家太远了。", "后来我辞职回老家教书了"),
    keep("后来我辞职回老家教书了")
  );
  const spacedQuestionBody = "我后来辞职回了老家,在县城教书，早知道能这么顺利 ？";
  const spacedQuestion = check(spacedQuestionBody, "我后来辞职回了老家，在县城教书，早知道能这么顺利？");
  assert.deepEqual(spacedQuestion, keep(spacedQuestionBody));
  assert.deepEqual(verifyDualTransition(spacedQuestion, from + spacedQuestionBody, outline), spacedQuestion);
  assert.deepEqual(
    check("回老家工作？我从没考虑过。我并没说回老家,工作。去年我还是回老家工作了。", "回老家工作"),
    keep("去年我还是回老家工作了。")
  );
  assert.equal(check("我辞职回老家教书？这些都是猜测。", "我辞职回老家教书，这些都是猜测。"), null);
  assert.equal(check("我辞职回老家教书？这些都是猜测。", "我辞职回老家教书，这些都是猜测？"), null);

  // 额外边角：连续标点/语气词/引号括号/空白句界（5 条丢、5 条保留）
  assert.equal(check("回老家工作 了吧！？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("回老家工作 了 呢 ？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("他说“回老家工作！” ？我从没考虑过。", "回老家工作！"), null);
  assert.equal(check("回老家工作（今年年底）……？我从没考虑过。", "回老家工作"), null);
  assert.equal(check("我压根没打算 搬回老家吗？我只是随口问问。", "我压根没打算"), null);

  assert.deepEqual(
    check("后来我辞职回老家教书了\n“为什么不留在上海？”", "后来我辞职回老家教书了"),
    keep("后来我辞职回老家教书了")
  );
  assert.deepEqual(
    check("后来我辞职回老家教书了（在县城中学） 难道不该早点回来吗？", "后来我辞职回老家教书了"),
    keep("后来我辞职回老家教书了（在县城中学）")
  );
  const multiQBody = "我辞职回了老家,在县城教书…… ？？后来也没后悔。";
  const multiQ = check(multiQBody, "我辞职回了老家，在县城教书？");
  assert.deepEqual(multiQ, keep("我辞职回了老家,在县城教书…… ？？"));
  assert.deepEqual(verifyDualTransition(multiQ, from + multiQBody, outline), multiQ);
  assert.deepEqual(check("我辞职回了老家……！谁说小城没机会？", "我辞职回了老家"), keep("我辞职回了老家"));
  assert.deepEqual(
    check("后来我辞职回老家教书了 了解当地行情吗？其实早打听过了。", "后来我辞职回老家教书了"),
    keep("后来我辞职回老家教书了")
  );
});

test("改道 240 字回退遇到连续标点含问号时拒收，且查找跳过过短命中保留后一处合格旧单段", () => {
  const from = "我在上海做了四年软件开发。";
  const body = "我辞职回了老家," + "教书育人".repeat(58);
  const candidate = body.replace(",", "，");
  const rawLong = { from: "a", to: "b", summary: "从上海辞职回老家教书", from_evidence: from, to_evidence: candidate };
  assert.equal(verifyDualTransition(rawLong, `${from}${body}……？现在我还留在上海。`, outline), null);
  assert.equal(
    verifyDualTransition({ ...rawLong, to_evidence: `${candidate}？` }, `${from}${body}……？现在我还留在上海。`, outline),
    null
  );

  const legacyExcerpt = "后来我辞职回老家教书了。后来我辞职,回老家教书了。";
  const legacyRaw = { from: "a", to: "b", summary: "从上海辞职回老家教书", evidence: "后来我辞职，回老家教书了" };
  assert.deepEqual(
    verifyDualTransition(legacyRaw, legacyExcerpt, outline, { minimumEvidence: 12 }),
    { ...legacyRaw, evidence: "后来我辞职,回老家教书了。", from_evidence: null, to_evidence: null }
  );
  assert.equal(
    verifyDualTransition(legacyRaw, `我并没有 ${legacyExcerpt}`, outline, { minimumEvidence: 12 }),
    null
  );
});

test("旧图谱条件和变数丢弃删掉否定词后才找到的次优证据", () => {
  const text = "我读博第二年开始跟师兄一起写论文，当时每周需要交一篇阅读笔记。";
  const negative = "我并不---信任这位导师，组里很多事情他都交给师兄师姐拿主意。";
  const noRegret = "我到现在也没😅有 后悔读博，这个决定当时得到很多人的支持。";
  const edited = negative.replace("---", "");
  const input = card("lab", "a", 1, text, [], {
    conditions: {
      cond_导师: { weight: 0.97, evidence: edited },
      cond_信任: { weight: 0.95, evidence: negative.split("---")[1] },
      cond_后悔: { weight: 0.91, evidence: "后悔读博，这个决定当时得到很多人的支持。" },
      cond_论文: { weight: 0.82, evidence: "我读博第二年开始跟师兄一起写论文当时每周需要交一篇阅读笔记" }
    },
    factors: [{ id: "fac_advisor_trust", label: "信任导师", evidence: edited }]
  });
  const customOutline = { ...outline, questions: [
    { options: ["导师", "信任", "后悔", "论文"].map((tag) => ({ label: tag, tag })) }
  ] };
  const { cards: [result] } = buildGraph({
    outline: customOutline, cards: [input], sourcesById: new Map([[input.id, text + negative + noRegret]])
  });
  assert.equal(result.conditions.cond_导师, undefined);
  assert.equal(result.conditions.cond_信任, undefined);
  assert.equal(result.conditions.cond_后悔, undefined);
  assert.equal(result.factors.find(({ id }) => id === "fac_advisor_trust"), undefined);
  assert.deepEqual(result.conditions.cond_论文, { weight: 0.82, evidence: text.slice(0, -1) });
});

test("旧图谱拒绝在否定句的空白处结束的条件原话", () => {
  const text = "我读博第二年开始跟同组师兄一起写论文，当时每周要交一篇阅读笔记。";
  const evidence = "我对选导师这件事并没有";
  const source = text + evidence + " 后悔过，后来又向学弟推荐了这位老师。";
  const input = card("lab", "a", 1, text, [], {
    conditions: { cond_导师: { weight: 0.97, evidence } }
  });
  const customOutline = { ...outline, questions: [{ options: [{ label: "导师", tag: "导师" }] }] };
  const { cards: [result] } = buildGraph({
    outline: customOutline, cards: [input], sourcesById: new Map([[input.id, source]])
  });
  assert.equal(result.conditions.cond_导师, undefined);
});

test("改道探针的否定句不能被切成肯定证据", () => {
  const unsafe = "我并不---真心信任这位导师，组里很多事情他都交给师兄师姐拿主意。";
  const denial = "我并没有真的搬回老家，还是留在上海做原来的工作。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家",
    from_evidence: "信任这位导师，组里很多事情他都交给师兄师姐拿主意", to_evidence: "搬回老家，" };
  assert.equal(verifyDualTransition(raw, unsafe + denial, outline), null);
  const unseparated = "我原本一直留在上海工作，平时下班还要赶地铁回住处。";
  // 终点片段跳过了同一小句的“并没有”，扩成整句后也不能证明改道。
  assert.equal(verifyDualTransition({ ...raw, from_evidence: "一直留在上海工作" }, unseparated + denial, outline), null);
});

test("改道拒绝三段中任何跳过同小句否定词的证据", () => {
  const from = "我在上海做了四年软件开发。";
  const to = "后来辞职回老家成了中学老师。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家", from_evidence: from, to_evidence: to };
  const cases = [
    ["我并没有 搬回老家继续做原来的工作。", "搬回老家继续做原来的工作。"],
    ["我并没有真的搬回老家，还是留在上海做原来的工作。", "搬回老家，"],
    ["我并不--- 打心底 想搬回老家过日子。", "想搬回老家过日子"]
  ];
  for (const [denial, evidence] of cases) {
    for (const field of ["evidence", "from_evidence", "to_evidence"]) {
      assert.equal(verifyDualTransition({ ...raw, [field]: evidence }, from + to + denial, outline),
        null, `${field} 跳过否定词：${denial}`);
    }
  }
  const split = "我并---没 有 搬回老家继续做原来的工作。";
  assert.equal(verifyDualTransition({ ...raw, evidence: cases[0][1] }, from + to + split, outline), null);
});

test("改道逐词拒收每一个被跳过的否定词", () => {
  const from = "我在上海做了四年软件开发。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家发展", from_evidence: from,
    to_evidence: "搬回老家发展" };
  for (const word of [
    "并没", "并未", "并不", "并非", "没有", "没能", "没打算", "没想", "没考虑", "不打算", "不想", "不是",
    "从未", "从没", "从来没", "从来不", "未曾", "不曾", "绝不", "决不", "不会", "无法", "没法", "不敢",
    "没敢", "舍不得", "没舍得"
  ]) {
    const sentence = `那几年我${word} 搬回老家发展。`;
    assert.equal(verifyDualTransition(raw, from + sentence, outline), null, sentence);
  }
});

test("改道保留未跳过否定词的三个片段并补齐整句", () => {
  const from = "我在上海做了四年软件开发。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家", from_evidence: from };
  for (const [whole, part] of [
    ["没过多久我就辞职回了老家。", "辞职回了老家"],
    ["二战没考上，直接工作了两年。", "直接工作了两年"],
    ["没想到两年后我又辞职回了老家。", "辞职回了老家"],
    ["辞职回了老家后我舍不得走。", "辞职回了老家"],
    ["在上海不是一般的忙，但我还是辞职回了老家。", "辞职回了老家"],
    ["在上海不是一般的忙我还是辞职回了老家。", "辞职回了老家"]
  ]) {
    assert.deepEqual(verifyDualTransition({ ...raw, to_evidence: part }, from + whole, outline),
      { ...raw, evidence: null, to_evidence: whole }, whole);
  }
});

test("改道用只解码一次的摘要同时匹配片段与扩句", () => {
  const rawPrefix = "我整理档案时看到 &amp;amp;amp; 的旧写法。";
  const from = "我在上海做了四年软件开发。";
  const to = "后来辞职回老家成了中学老师，讲义上又遇到了&amp;amp;amp;的旧写法。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家任教",
    from_evidence: from, to_evidence: "辞职回老家成了中学老师，讲义上又遇到了&amp;amp;的旧写法" };
  const onceDecoded = "后来辞职回老家成了中学老师，讲义上又遇到了&amp;amp;的旧写法。";
  const expected = { ...raw, evidence: null, from_evidence: from, to_evidence: onceDecoded };
  assert.deepEqual(verifyDualTransition(raw, rawPrefix + from + to, outline), expected);
  assert.deepEqual(verifyDualTransition(expected, rawPrefix + from + to, outline), expected);
});

test("改道的标点对齐使用只解码一次的摘要和原文位置", () => {
  const prefix = "我整理档案时看到 &amp;amp;amp; 的旧写法。";
  const from = "我在上海做了四年软件开发。";
  const to = "后来辞职回老家成了中学老师,讲义上又遇到了&amp;amp;amp;的旧写法。";
  const raw = { from: "a", to: "b", summary: "从上海搬回老家任教", from_evidence: from,
    to_evidence: "辞职回老家成了中学老师，讲义上又遇到了&amp;amp;的旧写法" };
  const expected = "后来辞职回老家成了中学老师,讲义上又遇到了&amp;amp;的旧写法。";
  assert.equal(verifyDualTransition(raw, prefix + from + to, outline)?.to_evidence, expected);
});

test("三个预置路口复制卡片后连续合并两次仍原样保留改道", async () => {
  const { prepared } = await loadPrepared();
  for (const preset of presets) {
    const journey = prepared.get(preset.id);
    const expected = journey.cards.filter(({ transition }) => transition).map(({ id, transition }) => [id, transition]);
    assert.ok(expected.length > 0);
    let cards = structuredClone(journey.cards);
    let graph = journey.graph;
    for (const id of ["new1", "new2"]) {
      const text = "我换了新的住处，现在每天走路去上班，晚上经常在家自己做饭。";
      const patched = mergeGraphPatch({
        outline: preset, existingCards: cards, existingGraph: graph,
        addedCards: [card(id, "a", 1, text, [])], sourcesById: new Map([[id, text]])
      });
      assert.deepEqual(patched.addedCardIds, [id]);
      assert.deepEqual(patched.cards.filter(({ transition }) => transition).map(({ id, transition }) => [id, transition]), expected);
      ({ cards, graph } = patched);
    }
  }
});

test("新增卡没有来源摘要时不能从卡片短引文复核改道", () => {
  const from = "我在上海做了四年软件开发。";
  const to = "后来辞职回老家成了中学老师。";
  const transition = { from: "a", to: "b", summary: "从上海搬回老家任教",
    evidence: null, from_evidence: from, to_evidence: to };
  const added = card("teacher", "b", 1, from + to, [], { transition });
  const input = { outline, existingCards: [], addedCards: [added] };
  const withoutSource = mergeGraphPatch(input);
  assert.deepEqual(withoutSource.addedCardIds, [added.id]);
  assert.equal(withoutSource.cards[0].transition, null);
  assert.equal(withoutSource.cards[0].outcome, null);
  assert.deepEqual(mergeGraphPatch({ ...input, sourcesById: new Map([[added.id, from + to]]) }).cards[0].transition, transition);
});

test("预置装载只显示工单列出的改道者，城市剔除北漂的稳妈", async () => {
  const { prepared } = await loadPrepared();
  const expected = {
    phd: ["汤圆子", "很菜的鸟", "啊啦啦", "夏庆"],
    city: ["沪漂返乡银行人", "蔚蓝", "西柚"],
    exam: ["GIS叮当", "泽风", "考拉", "Mole"]
  };
  for (const [id, authors] of Object.entries(expected)) {
    const { cards, map } = prepared.get(id);
    assert.deepEqual(cards.filter(({ transition }) => transition).map(({ author }) => author).sort(), authors.sort(), id);
    assert.deepEqual(map.transitions.map(({ author }) => author).sort(), authors, id);
  }
  const city = prepared.get("city");
  const removed = city.cards.find(({ author }) => author === "北漂的稳妈");
  assert.equal(removed.transition, null);
  assert.ok(!city.graph.edges.some(({ source, target }) => source === removed.id && target === "switched"));
});

test("预置考研路口考拉带反问结尾的起点原句完整保留", async () => {
  const { prepared } = await loadPrepared();
  const exam = prepared.get("exam");
  const koala = exam.cards.find(({ author }) => author === "考拉");
  const expectedFrom = "然后我就成了一家大公司里的外包员工，带着对未来的忐忑，我踏入了职场之中，我明白我是想考研的，于是在工作之余，我会用尽时间学习，我报考了一所211，可是我还是不明白我在为了什么努力，我想找到一个理由，一个能让我去继续考研的理由，但是我真的找不到，难道上岸=成功吗？";
  assert.equal(koala?.transition?.from_evidence, expectedFrom);
  assert.ok(koala.transition.from_evidence.endsWith("难道上岸=成功吗？"));
  assert.equal(exam.map.transitions.find(({ author }) => author === "考拉")?.from_evidence, expectedFrom);
});

test("mergeGraphPatch 稳定去重、保留原节点并长出一组可达的新边", async () => {
  const { cards: existingCards, graph: existingGraph } = buildGraph({ outline, cards: cards.slice(0, 2) });
  const updatedOutline = { ...outline, conditions: [
    { id: "cond_override", label: "区位", low: "较远", high: "较近", mappedTag: "区位", defaultWeight: 0.5 }
  ] };
  const newCard = card("apprentice", "b", 2, "我在县城跟师傅学了两年电工，工资和租房支出都能稳定下来。", ["工资"], {
    factors: [{ id: "fac_apprentice", label: "师徒带教", evidence: "我在县城跟师傅学了两年电工，" }]
  });
  const addedCards = [{ ...cards[0], text: "这条同 ID 记录不应覆盖已有卡片。" }, newCard, { ...newCard, tags: [] }];
  const merged = mergeGraphPatch({ outline: updatedOutline, existingCards, addedCards, existingGraph });

  assert.deepEqual(merged.addedCardIds, ["apprentice"]);
  assert.deepEqual(merged.cards.map(({ id }) => id), ["stay", "return", "apprentice"]);
  assert.equal(merged.cards[0].text, existingCards[0].text);
  assert.deepEqual(merged.cards.at(-1).tags, ["工资"]);
  assert.deepEqual(merged.graph.conditions, existingGraph.conditions);
  assert.deepEqual(merged.graph.factors.slice(0, existingGraph.factors.length).map(({ id }) => id), existingGraph.factors.map(({ id }) => id));
  assert.ok(merged.graph.edges.some(({ layer, source, target }) => layer === "cond_to_factor" && source === "cond_工资" && target === "fac_apprentice"));
  assert.ok(merged.graph.edges.some(({ layer, source, target }) => layer === "factor_to_card" && source === "fac_apprentice" && target === newCard.id));
  assert.equal(merged.cards.at(-1).outcome, null);
  assert.ok(!merged.graph.edges.some(({ layer, source }) => layer === "card_to_outcome" && source === newCard.id));
  assertTopology(merged.graph, merged.cards);
  const repeated = mergeGraphPatch({ outline, existingCards: merged.cards, addedCards, existingGraph: merged.graph });
  assert.deepEqual(repeated, { ...merged, addedCardIds: [] });

  const { prepared } = await loadPrepared();
  const phd = prepared.get("phd");
  const quote = "我读博后在档案馆跟着师傅修古籍，才发现自己愿意留在这个方向。";
  const branch = card("archive", "a", 0, quote, [], {
    factors: [{ id: "fac_archive", label: "古籍修复实践", evidence: quote }]
  });
  assert.equal(phd.graph.factors.length, 8);
  const expanded = mergeGraphPatch({
    outline: presets[0], existingCards: phd.cards, existingGraph: phd.graph, addedCards: [branch]
  });
  assert.deepEqual(expanded.graph.factors.slice(0, 8).map(({ id }) => id), phd.graph.factors.map(({ id }) => id));
  assert.ok(expanded.graph.edges.some(({ source, target }) => source === "fac_archive" && target === branch.id));
  assertTopology(expanded.graph, expanded.cards);
});

test("三个预置路口的选项标签互斥，并保留旧快照使用的全部标签", () => {
  const legacy = {
    phd: ["怕不适合", "怕后悔", "导师", "钱"],
    city: ["工作机会", "收入开销", "离家远近", "刚做决定", "长期生活"],
    exam: ["再考结果", "脱产备考", "边工作边准备", "求职方向", "第一份工作"]
  };
  assert.deepEqual(presets.map(({ id }) => id), Object.keys(legacy));
  for (const { id, questions, conditions } of presets) {
    const tags = questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter((tag) => tag !== null));
    assert.equal(new Set(tags).size, tags.length, id);
    for (const tag of legacy[id]) assert.ok(tags.includes(tag), `${id} 缺少 ${tag}`);
    assert.equal(conditions.length, 4);
    assert.equal(new Set(conditions.map(({ id }) => id)).size, 4);
    assert.equal(new Set(conditions.map(({ mappedTag }) => mappedTag)).size, 4);
    for (const axis of conditions) {
      assert.ok(tags.includes(axis.mappedTag));
      assert.notEqual(axis.low, axis.high);
      assert.equal(axis.defaultWeight, 0.5);
    }
  }
});

test("loadPrepared 从三个真实快照补齐拓扑和物理上下文，保留原卡片引文", async () => {
  const { prepared } = await loadPrepared();
  assert.deepEqual([...prepared.keys()], ["phd", "city", "exam"]);
  for (const preset of presets) {
    const snapshot = JSON.parse(await readFile(new URL(`../cache/crossroads/${preset.id}.json`, import.meta.url), "utf8"));
    const sources = normalizeSources(snapshot.sources);
    const excerpts = new Map(sources.map(({ key, excerpt }) => [key.replace(":", "-"), excerpt]));
    const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
    const baseline = assembleJourney(preset, sources, snapshot.assessments, snapshot.synthesis, tags, snapshot.generated_at);
    const { graph, cards: loaded } = prepared.get(preset.id);
    assert.deepEqual(loaded.map(({ id, text }) => [id, text]), baseline.cards.map(({ id, text }) => [id, text]));
    assert.deepEqual(graph.conditions, preset.conditions);
    assert.ok(graph.factors.length >= 5 && graph.factors.length <= 8);
    assert.ok(graph.edges.length >= 45 && graph.edges.length <= 120);
    assertTopology(graph, loaded);
    assert.ok(loaded.some(({ contextBefore }) => contextBefore) && loaded.some(({ contextAfter }) => contextAfter));

    for (const [index, item] of loaded.entries()) {
      const excerpt = plainExcerpt(excerpts.get(item.id));
      const { start, end } = item.span;
      assert.equal(excerpt.slice(start, end), item.text, item.id);
      assert.equal(verifiedQuote(excerpt, item.text, 22), item.text);
      assert.ok(referenceSentenceAligned(excerpt, item.text), `${preset.id}/${item.id} 正文句界`);
      assert.ok([...item.text].length >= 30 && [...item.text].length <= 240, item.id);
      assert.equal(typeof item.contextBefore, "string");
      assert.equal(typeof item.contextAfter, "string");
      assert.ok(excerpt.slice(0, start).trimEnd().endsWith(item.contextBefore));
      assert.ok(excerpt.slice(end).trimStart().startsWith(item.contextAfter));
      for (const quote of [item.text, item.contextBefore, item.contextAfter, item.event.quote, item.later?.quote,
        ...item.concerns.map(({ quote }) => quote), item.transition?.evidence, item.transition?.from_evidence,
        item.transition?.to_evidence, ...[...Object.values(item.conditions), ...item.factors].map(({ evidence }) => evidence)]) {
        assert.doesNotMatch(quote ?? "", /([-=_*·—－])\1{2,}/u, `${preset.id}/${item.id} 上屏引文`);
      }
      for (const { evidence } of [...Object.values(item.conditions), ...item.factors]) {
        assert.equal(verifiedQuote(excerpt, evidence, 4), evidence);
      }
      assert.deepEqual(item.transition ?? null, baseline.cards[index].transition ?? null);
      if (!item.transition) continue;
      const { evidence, from_evidence, to_evidence } = item.transition;
      assert.ok((from_evidence && to_evidence) || (from_evidence === null && to_evidence === null && evidence));
      for (const quote of [evidence, from_evidence, to_evidence].filter(Boolean)) {
        assert.equal(verifiedQuote(excerpt, quote, 4), quote);
        assert.ok(sentenceAligned(excerpt, quote), item.id);
        assert.ok([...quote].length <= 240, item.id);
      }
    }
    for (const { card, evidence, from_evidence, to_evidence } of prepared.get(preset.id).map.transitions) {
      const transition = loaded.find(({ id }) => id === card)?.transition;
      assert.deepEqual([evidence, from_evidence, to_evidence],
        [transition?.evidence, transition?.from_evidence, transition?.to_evidence]);
    }
  }
});

test("三个预置快照：每张卡有原话事件，后来和关注点有原话依据，路牌分组合法，裁员卡无结局", async () => {
  const { prepared } = await loadPrepared();
  for (const preset of presets) {
    const snapshot = JSON.parse(await readFile(new URL(`../cache/crossroads/${preset.id}.json`, import.meta.url), "utf8"));
    const journey = prepared.get(preset.id);
    const excerpts = new Map(normalizeSources(snapshot.sources).map(({ key, excerpt }) => [key.replace(":", "-"), excerpt]));
    assert.equal(journey.cards.length, 15, preset.id);
    assert.equal(snapshot.assessments.length, journey.cards.length, preset.id);
    assert.ok(snapshot.assessments.every((assessment) => !Object.hasOwn(assessment, "outcome")));
    assert.deepEqual(journey.concerns, preset.conditions.map(({ mappedTag }) => ({ key: mappedTag, label: mappedTag })));
    const assessments = new Map(snapshot.assessments.map((assessment) => [assessment.key.replace(":", "-"), assessment]));
    for (const card of journey.cards) {
      const assessment = assessments.get(card.id);
      if (assessment.event === undefined) assert.ok(card.event.quote.includes(card.text));
      assert.ok(sentenceAligned(excerpts.get(card.id), card.event.quote));
      assert.ok(referenceSentenceAligned(excerpts.get(card.id), card.event.quote), `${preset.id}/${card.id} 事件句界`);
      if (assessment.later == null) assert.equal(card.later, null);
      else assert.ok(sentenceAligned(excerpts.get(card.id), card.later.quote), `${preset.id}/${card.id} 后来句界`);
      if (!Array.isArray(assessment.concerns)) assert.deepEqual(card.concerns, [], `${preset.id}/${card.id} 没有模型关注点的旧缓存`);
    }
    // 路牌：每张卡恰好在一个同路的路牌里；阶段名路牌的名字和卡片阶段一致
    const placedIn = new Map(journey.tree.pins.flatMap((pin) => pin.cardIds.map((id) => [id, pin])));
    assert.equal(placedIn.size, journey.cards.length, preset.id);
    for (const card of journey.cards) {
      const pin = placedIn.get(card.id);
      assert.equal(pin.path, card.path);
      if (!pin.labelByAI) assert.equal(pin.label, stageNames[card.stage]);
    }
    for (const pin of journey.tree.pins) {
      assert.equal(pin.origin, "preset");
      assert.ok(["trunk", "later"].includes(pin.parent.type));
    }
    assert.deepEqual(journey.tree.switches, journey.cards.filter(({ transition }) => transition).map(({ id }) => ({ cardId: id })));
    const cachedOutcomes = snapshot.graph.edges.filter(({ layer }) => layer === "card_to_outcome");
    assert.deepEqual(new Map(cachedOutcomes.map(({ source, target }) => [source, target])),
      new Map(journey.cards.filter(({ outcome }) => outcome !== null).map(({ id, outcome }) => [id, outcome])));
  }

  const laidOff = prepared.get("city").cards.find(({ id }) => id === "article-1932025539234861369");
  assert.match(laidOff.text, /我被裁了/);
  assert.equal(laidOff.outcome, null);
  const exam = prepared.get("exam").cards;
  const gaosong = exam.find(({ id }) => id === "article-1890527633663579813");
  assert.match(gaosong.event.quote, /^之后是熟悉的“触底反弹”展开/u);
  assert.match(gaosong.event.quote, /属于 2023 届考研，我2025 届考研二战上岸/u);
  assert.match(exam.find(({ id }) => id === "answer-2757148285").text, /^现状：毕业的时候/u);
  const city = prepared.get("city").cards;
  const teacher = city.find(({ id }) => id === "answer-2047074672055957289");
  assert.match(teacher.text, /^你问我现在后悔嘛，我很后悔/u);
  assert.match(teacher.contextBefore, /考上了教师/u);
  const codinglife = city.find(({ id }) => id === "answer-174052772");
  const quote = "我2013年6月上大学，2017年年初，大四下学期来上海。现在是2018年十月份了，在上海也呆了近两年了。";
  assert.equal(codinglife.text, quote);
  assert.ok(codinglife.event?.quote);
  assert.deepEqual(codinglife.span, { start: 696, end: 749 });
  assert.equal(codinglife.contextBefore, "");
  assert.equal(codinglife.contextAfter,
    "两年里感情上经历了大学末尾暗恋的小悸动、暧昧的酸甜苦辣、暧昧破碎后的撕心裂肺，空窗期好朋友的关爱，新恋情的发展，带女朋友回家。");
});
