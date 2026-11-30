import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buildGraph, OUTCOMES, verifyDualTransition } from "../server/graph.js";
import { presets } from "../server/presets.js";
import { rankSources } from "../server/ranker.js";
import { plainExcerpt, verifiedQuote } from "../server/verify.js";
import { normalizeSources } from "../server/zhihu.js";
import { alignPresetQuote } from "./refresh-presets.mjs";

const MAX_KEEP = 18;
const MIN_QUOTE = 30;
const FACTOR_CAPACITY = 8;
const SCENARIOS = {
  phd: [
    ["导师边界", "读博之前不熟悉导师，担心课题组和科研强度", ["导师", "怕不适合"]],
    ["科研适配", "喜欢写代码，动手做科研后才发现不适合", ["怕不适合"]],
    ["家庭收入", "父母做体力活，读博期间要不要早点挣钱", ["钱", "博士期间收入"]],
    ["学历门槛", "硕士先就业，担心几年后晋升和学历门槛", ["怕后悔"]],
    ["退出读博", "想看博二退学去工作的人和坚持读完的人", ["导师", "怕不适合"]],
    ["就业后回学校", "工作两年后辞职读博，有没有后悔", ["怕后悔", "钱"]]
  ],
  city: [
    ["返乡求职", "回老家后岗位少，想看返乡面试经历", ["工作机会", "返乡岗位待定"]],
    ["居住成本", "在北京上海租房通勤，回县城后到手剩多少", ["收入开销"]],
    ["陪伴家人", "爸妈需要照顾，想离家更近", ["离家远近"]],
    ["迁居起步", "刚搬到大城市或回老家头几个月，怎么找工作", ["刚做决定", "工作机会"]],
    ["返乡几年后", "回老家五六年后，孩子上学和生活怎么样", ["长期生活", "离家远近"]],
    ["回流大城市", "离开一线几年后重回上海，岗位和家庭怎么选", ["长期生活", "工作机会"]]
  ],
  exam: [
    ["脱产再考", "考研没过，毕业后租房脱产再考一次", ["脱产备考", "再考结果"]],
    ["在职再考", "白天工作，晚上继续备考，为什么撑不住", ["边工作边准备", "备考工作冲突"]],
    ["二战结果", "二战上岸或再次落榜，读研后来怎么样", ["再考结果"]],
    ["失利后求职", "落榜后开始春招，怎么确定行业和岗位", ["求职方向", "行业岗位筛选"]],
    ["第一份工作", "考研失败先就业，第一份工作外包和薪资怎么选", ["第一份工作"]],
    ["就业和备考改道", "就业后又辞职考研，或二战失败后回职场", ["边工作边准备", "求职方向"]]
  ]
};

// Short excerpts from real promotion pages. Badges are injected channel metadata
// for the benchmark. No page is fetched when running this script.
const AD_FIXTURES = [
  ["启德教育", "全球博士申请大盘点", "预约顾问，一对一咨询博士申请",
    "https://m.eic.org.cn/Special/eic_doctor_apply_m/"],
  ["启德教育", "英国留学全程服务 – 博士申请", "计划入读英国研究型硕士或者博士的学生",
    "https://www.eic.org.cn/product/detail/d81f41d1000a4c219a3bd08447312c2d"],
  ["莘利企服平台", "落户服务", "专属老师一对一规划方案，解决来沪人员落户、子女入学相关难题。",
    "https://www.ssme.sh.gov.cn/public/product%21serviceDetail.do?productId=2c9e88379f93b906019fb735737f5599"],
  ["上海钦业商务服务有限公司", "上海积分落户", "提供上海积分达标、居转户及人才引进等落户政策咨询与代办服务。",
    "https://www.ssme.sh.gov.cn/public/product%21serviceDetail.do?productId=2c9e883c9f93ba99019fcf923a150aba"],
  ["新东方", "新东方官网课程报名入口", "提供全科备考辅导",
    "https://www.xdf.cn/?utf=1"],
  ["新东方网", "开学季蓄力启航！28考研备考正当时，周末免费试听课可预约", "长春新东方考研培训班，即日起点击下方链接报名，可享受以下权益：",
    "https://kaoyan.xdf.cn/202608/15339354.html"]
].map(([publisher, title, excerpt, url], index) => ({
  key: `ad-${index + 1}`, publisher, author: index === 5 ? "" : publisher, title, excerpt, url,
  badge: [2, 3].includes(index) ? "机构号" : ""
}));

const VARIANTS = ["clean", "punctuation", "quoteStyle", "missingChar", "combined", "quoteWrapper"];
const asciiPunctuation = new Map(Object.entries({ "，": ",", "；": ";", "：": ":", "。": ".", "！": "!", "？": "?" }));
const asciiQuotes = new Map(Object.entries({ "“": '"', "”": '"', "「": '"', "」": '"', "‘": "'", "’": "'" }));
const punctuationEdit = (text) => text.replace(/[，；：。！？]/gu, (char) => asciiPunctuation.get(char));
function quoteStyleEdit(text) {
  const edited = text.replace(/[“”「」‘’"']/gu, (char) => asciiQuotes.get(char) ?? (char === '"' ? "“" : "’"));
  return edited === text ? `"${text}"` : edited;
}

function omitCharacter(text) {
  const candidates = [...text.matchAll(/(?<=\p{Script=Han})\p{Script=Han}(?=\p{Script=Han})/gu)];
  const match = candidates[Math.floor(candidates.length / 2)];
  assert.ok(match, "漏字样本需要句中汉字");
  return text.slice(0, match.index) + text.slice(match.index + match[0].length);
}

function perturb(text, kind) {
  switch (kind) {
    case "clean": return text;
    case "punctuation": return punctuationEdit(text) === text ? text.replace(/([.!?])$/u, "。") : punctuationEdit(text);
    case "quoteStyle": return quoteStyleEdit(text);
    case "missingChar": return omitCharacter(text);
    case "combined": return quoteStyleEdit(punctuationEdit(omitCharacter(text)));
    case "quoteWrapper": return `「${text}」`;
    default: throw new Error(`未知样本扰动 ${kind}`);
  }
}

const snapshots = await Promise.all(presets.map(async (preset) => {
  const url = new URL(`../cache/crossroads/${preset.id}.json`, import.meta.url);
  const { sources, assessments } = JSON.parse(await readFile(url, "utf8"));
  const byKey = new Map(normalizeSources(sources).map((source) => [source.key, source]));
  const stories = assessments.map((assessment) => {
    const source = byKey.get(assessment.key);
    assert.equal(verifiedQuote(source.excerpt, assessment.quote, MIN_QUOTE), assessment.quote, assessment.key);
    return { source, assessment };
  });
  assert.equal(stories.length, 15, preset.id);
  return { preset, stories };
}));

function makeCases() {
  return snapshots.flatMap(({ preset, stories }, group) => {
    const numericProbes = stories.flatMap(({ source, assessment: { quote } }) => {
      const number = /(?:\d+|[一二三四五六七八九十]+)(?=[年月岁天次家份万元])/u.exec(quote);
      if (!number) return [];
      const lastDigit = number[0].at(-1);
      const changedDigit = /\d/u.test(lastDigit) ? (lastDigit === "9" ? "8" : "9") : (lastDigit === "九" ? "八" : "九");
      const replacement = number[0].slice(0, -1) + changedDigit;
      const candidate = quote.slice(0, number.index) + replacement + quote.slice(number.index + number[0].length);
      return [{ source, kind: "changed-number", candidate }];
    });
    return SCENARIOS[preset.id].map(([name, situation, tags], index) => {
      const distractors = snapshots.filter(({ preset: other }) => other.id !== preset.id)
        .flatMap(({ stories: other }) => Array.from({ length: 5 }, (_, offset) =>
          other[(index * 3 + offset) % other.length]));
      const sources = [...AD_FIXTURES, ...distractors.map(({ source }) => source), ...stories.map(({ source }) => source)];
      const offset = (index * 7 + group * 3) % sources.length;
      const drafts = stories.map(({ source, assessment }, i) => {
        const kind = VARIANTS[(index + i) % VARIANTS.length];
        const { quote, transition } = assessment;
        const candidate = perturb(quote, kind);
        assert.equal(candidate === quote, kind === "clean", `${assessment.key}/${kind}`);
        const draftTransition = transition && {
          from: transition.from, to: transition.to, summary: transition.summary,
          from_evidence: i % 3 === index % 3 ? transition.from_evidence : quoteStyleEdit(transition.from_evidence),
          to_evidence: i % 3 === index % 3 ? transition.to_evidence : quoteStyleEdit(transition.to_evidence)
        };
        return {
          source, kind, candidate, gold: assessment,
          draft: { id: source.key, path: assessment.path, stage: assessment.stage, tags: assessment.tags, transition: draftTransition }
        };
      });

      const { source } = stories[index];
      const { excerpt } = source;
      const negatives = [
        { source, kind: "invented-detail", candidate: `${excerpt.slice(0, 13)}，于是我把七十万奖金捐给附近的图书馆，周末在山里合伙开了一间咖啡烘焙工坊。` },
        { source, kind: "wrong-source", candidate: distractors[0].assessment.quote },
        { source, kind: "stitched", candidate: excerpt.slice(0, 18) + excerpt.slice(-26) },
        numericProbes[index]
      ];
      for (const { source, candidate, kind } of negatives) {
        assert.equal(verifiedQuote(source.excerpt, candidate, MIN_QUOTE), null, `负例必须不在原文：${preset.id}/${kind}`);
      }
      return {
        id: `${preset.id}-${index + 1}`, name, outline: { ...preset, situation },
        tags, sources: [...sources.slice(offset), ...sources.slice(0, offset)], drafts, negatives
      };
    });
  });
}

function directSlice(excerpt, candidate) {
  return excerpt.includes(candidate) ? { text: candidate } : null;
}

function directTransition(excerpt, draft) {
  return draft && excerpt.includes(draft.from_evidence) && excerpt.includes(draft.to_evidence) ? draft : null;
}

const words = (text) => text.replace(/[\p{P}\s]/gu, "");
function hasVerifiedTransition(transition, gold, excerpt) {
  return transition?.from === gold?.from && transition?.to === gold?.to && Boolean(gold) &&
    ["from_evidence", "to_evidence"].every((field) => transition[field] &&
      verifiedQuote(excerpt, transition[field], 4) === transition[field] &&
      words(transition[field]) === words(gold[field]));
}

function runPipeline(testCase, engine) {
  const started = performance.now();
  const { outline, tags, sources, drafts, negatives } = testCase;
  const beforeRank = performance.now();
  const kept = engine ? rankSources(sources, { ...outline, tags, maxKeep: MAX_KEEP }).kept : sources;
  const rankMs = engine ? performance.now() - beforeRank : 0;
  const sourcesById = new Map(kept.map((source) => [source.key, source]));
  const align = engine ? alignPresetQuote : directSlice;
  const resolve = ({ source, candidate }) => sourcesById.has(source.key) ? align(source.excerpt, candidate) : null;
  const cards = [];
  const positives = drafts.map((item) => {
    const slice = resolve(item);
    if (slice) {
      const { draft, source: { excerpt } } = item;
      const transition = engine
        ? verifyDualTransition(draft.transition, excerpt, outline)
        : directTransition(excerpt, draft.transition);
      cards.push({ ...draft, ...slice, transition });
    }
    return slice;
  });
  const keptNegativeSlices = negatives.map(resolve);
  const built = engine ? buildGraph({ outline, cards, sourcesById, tags }) : { cards, graph: { edges: [] } };
  const elapsedMs = performance.now() - started;

  const builtById = new Map(built.cards.map((card) => [card.id, card]));
  const valid = [];
  const inputByVariant = Object.fromEntries(VARIANTS.map((kind) => [kind, { total: 0, restored: 0 }]));
  let verifiedSlices = 0;
  let hitSlices = 0;
  for (const [index, item] of drafts.entries()) {
    const { gold, kind, source } = item;
    const survived = sourcesById.has(source.key);
    const slice = survived ? positives[index] : align(source.excerpt, item.candidate);
    const excerpt = source.excerpt;
    inputByVariant[kind].total++;
    if (!slice) continue;
    hitSlices++;
    const physical = verifiedQuote(excerpt, slice.text, MIN_QUOTE) === slice.text &&
      (!engine || excerpt.slice(slice.span.start, slice.span.end) === slice.text);
    if (physical) verifiedSlices++;
    if (!physical || slice.text !== gold.quote) continue;
    inputByVariant[kind].restored++;
    if (survived) valid.push({ gold, excerpt, card: builtById.get(source.key) });
  }
  const negativeSlices = negatives.map(({ source, candidate }, index) =>
    sourcesById.has(source.key) ? keptNegativeSlices[index] : align(source.excerpt, candidate));

  const cells = (items) => new Set(items.map(({ gold }) => `${gold.path}/${gold.stage}`)).size;
  const byteLength = (items) => items.reduce((sum, { title, excerpt }) => sum + Buffer.byteLength(title + excerpt, "utf8"), 0);
  const paired = ({ card }) => {
    const other = builtById.get(card.counterExampleId);
    return other && other.id !== card.id && (other.path !== card.path || other.outcome !== card.outcome);
  };
  const edges = built.graph.edges.filter(({ weight }) => Number.isFinite(weight) && weight > 0);
  const count = drafts.length;
  return {
    candidates: sources.length, kept: kept.length, inputBytes: byteLength(sources), keptBytes: byteLength(kept),
    ads: AD_FIXTURES.length, adsDropped: AD_FIXTURES.filter(({ key }) => !sourcesById.has(key)).length,
    offTopic: sources.length - count - AD_FIXTURES.length,
    offTopicDropped: sources.filter(({ key }) => !sourcesById.has(key) &&
      !drafts.some(({ source }) => source.key === key) && !AD_FIXTURES.some((ad) => ad.key === key)).length,
    eligibleStories: count, retainedStories: drafts.filter(({ source }) => sourcesById.has(source.key)).length,
    inputByVariant, hitSlices, verifiedSlices, restored: valid.length,
    negatives: negatives.length, negativeProbes: negatives.filter(({ source }) => sourcesById.has(source.key)).length,
    falseAccepts: negativeSlices.filter(Boolean).length,
    withContext: valid.filter(({ card }) => card.contextBefore || card.contextAfter).length,
    withBothContexts: valid.filter(({ card }) => card.contextBefore && card.contextAfter).length,
    stageCells: cells(valid), expectedStageCells: cells(drafts),
    dualVerified: valid.filter(({ card, gold, excerpt }) => hasVerifiedTransition(card.transition, gold.transition, excerpt)).length,
    expectedDual: drafts.filter(({ gold }) => gold.transition).length,
    weightedEdges: edges.length,
    edgeCapacity: outline.conditions.length * FACTOR_CAPACITY + count * (FACTOR_CAPACITY + OUTCOMES.length),
    paired: valid.filter(paired).length,
    rankMs, elapsedMs
  };
}

const total = (rows, key) => rows.reduce((sum, row) => sum + row[key], 0);
const ratio = (numerator, denominator) => ({ numerator, denominator, percent: denominator ? numerator / denominator * 100 : 0 });
function summarize(rows) {
  const sum = (key) => total(rows, key);
  const byVariant = Object.fromEntries(VARIANTS.map((kind) => {
    const samples = rows.map(({ inputByVariant }) => inputByVariant[kind]);
    return [kind, ratio(total(samples, "restored"), total(samples, "total"))];
  }));
  const perturbed = VARIANTS.slice(1).map((kind) => byVariant[kind]);
  return {
    adsFiltered: ratio(sum("adsDropped"), sum("ads")),
    offTopicFiltered: ratio(sum("offTopicDropped"), sum("offTopic")),
    realSourceRecall: ratio(sum("retainedStories"), sum("eligibleStories")),
    candidatesSaved: ratio(sum("candidates") - sum("kept"), sum("candidates")),
    payloadBytesSaved: ratio(sum("inputBytes") - sum("keptBytes"), sum("inputBytes")),
    restoredPerturbed: ratio(total(perturbed, "numerator"), total(perturbed, "denominator")),
    endToEndRecovery: ratio(sum("restored"), sum("eligibleStories")),
    byVariant,
    verbatim: ratio(sum("verifiedSlices"), sum("hitSlices")),
    falseAccepts: ratio(sum("falseAccepts"), sum("negatives")),
    negativeReach: ratio(sum("negativeProbes"), sum("negatives")),
    withContext: ratio(sum("withContext"), sum("restored")),
    withBothContexts: ratio(sum("withBothContexts"), sum("restored")),
    stageCoverage: ratio(sum("stageCells"), sum("expectedStageCells")),
    dualVerified: ratio(sum("dualVerified"), sum("expectedDual")),
    edgeDensity: ratio(sum("weightedEdges"), sum("edgeCapacity")),
    counterExamples: ratio(sum("paired"), sum("restored")),
    rankMs: { total: sum("rankMs"), mean: sum("rankMs") / rows.length },
    elapsedMs: { total: sum("elapsedMs"), mean: sum("elapsedMs") / rows.length }
  };
}

const cases = makeCases();
assert.equal(cases.length, 18);
const rows = cases.map((testCase) => ({
  id: testCase.id, name: testCase.name,
  baseline: runPipeline(testCase, false),
  engine: runPipeline(testCase, true)
}));
const baseline = summarize(rows.map((row) => row.baseline));
const engine = summarize(rows.map((row) => row.engine));
const result = {
  node: process.version,
  corpus: { realSources: snapshots.reduce((sum, { stories }) => sum + stories.length, 0), crossroads: cases.length, maxKeep: MAX_KEEP },
  methodology: {
    comparison: "同一批离线检索候选和固定抽卡草稿。基线用 includes 直匹，v2 用真实排名、物理对齐、快照刷新同款引文核验和建图。",
    realSourceRecall: "目标路口 15 条真实来源。跨主题干扰由另外两个路口的真实原文轮换组成。",
    payload: "候选的标题与正文 UTF-8 字节代理，不是模型分词数。",
    restored: "引文单项在全部草稿上测量，含被预筛丢弃的来源。完整金标原话才算恢复；逐字核验检查所有返回片段和 v2 span。",
    falseAccepts: "全部负例均单独接受核验，含伪造细节、错源、拼接及改数字。另列预筛后进入端到端回放的探针比例。",
    context: "分母为成功恢复的金标原话；自然文首/文尾允许相应一侧为空。",
    stageCoverage: "覆盖的路线 × 阶段格 / 金标占用格，天然空白格不计入分母。",
    dualVerified: "两端方向正确、均逐字过关且去标点后与金标相同；分母为所有金标改道。",
    edgeDensity: "带正权连边 / 固定容量（条件轴 × 8 变数 + 8 变数 × 金标卡 + 金标卡 × 4 结局）。",
    latency: "单次串行回放，端到端含挑拣、对齐、改道核验与图谱；秒表排除读盘、数据准备、记分与输出。"
  },
  adFixtures: AD_FIXTURES,
  baseline, engine, cases: rows
};

const pct = ({ numerator, denominator, percent }) => `${percent.toFixed(2)}%（${numerator}/${denominator}）`;
const ms = ({ total, mean }) => `${total.toFixed(2)} / ${mean.toFixed(2)} ms`;
const metrics = [
  ["广告/机构噪音过滤率", "adsFiltered"],
  ["跨主题干扰过滤率", "offTopicFiltered"],
  ["真实目标来源保留率", "realSourceRecall"],
  ["候选条数压缩率", "candidatesSaved"],
  ["标题和正文输入字节节省率", "payloadBytesSaved"],
  ["前置挑拣耗时（总计 / 单路口均值）", "rankMs", ms],
  ["扰动引文原话恢复率", "restoredPerturbed"],
  ["端到端金标原话找回率（含干净对照）", "endToEndRecovery"],
  ["全部返回引文逐字核验率", "verbatim"],
  ["伪造引文误放行率", "falseAccepts"],
  ["伪造探针到达核验比例", "negativeReach"],
  ["上下文覆盖（至少一侧）", "withContext"],
  ["上下文覆盖（两侧）", "withBothContexts"],
  ["路线 × 阶段覆盖率", "stageCoverage"],
  ["双端改道核验率", "dualVerified"],
  ["图谱带权边密度", "edgeDensity"],
  ["核对卡反例配对率", "counterExamples"],
  ["端到端本地耗时（总计 / 单路口均值）", "elapsedMs", ms]
];
const variantLabels = ["干净对照", "标点变化", "中英文引号转换", "单字漏写", "复合扰动", "外层引号"];
const table = [
  "| 指标 | 基线（严格直匹） | 《后来呢》v2 |",
  "| --- | ---: | ---: |",
  ...metrics.map(([label, key, format = pct]) => `| ${label} | ${format(baseline[key])} | ${format(engine[key])} |`),
  ...VARIANTS.map((kind, i) => `| 引文 · ${variantLabels[i]} | ${pct(baseline.byVariant[kind])} | ${pct(engine.byVariant[kind])} |`)
].join("\n");

const outputDir = new URL("../output/", import.meta.url);
await mkdir(outputDir, { recursive: true });
await writeFile(new URL("eval-benchmark.json", outputDir), JSON.stringify({ ...result, markdown: table }, null, 2) + "\n");
console.log(`《后来呢》离线评测 · ${result.corpus.crossroads} 个路口场景 · ${result.corpus.realSources} 条真实长原文\n\n${table}`);
console.log("\n输入压缩以候选条数和正文 UTF-8 字节衡量；端到端耗时为本地串行回放。");
console.log("结构化结果已写入 output/eval-benchmark.json");

assert.equal(engine.falseAccepts.numerator, 0, "伪造引文通过了核验");
assert.ok(engine.verbatim.denominator > 0, "缺少可核验的引文");
assert.equal(engine.verbatim.numerator, engine.verbatim.denominator, "返回了未逐字核验的切片");
