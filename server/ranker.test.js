import assert from "node:assert/strict";
import { test } from "node:test";
import { rankSources, tokenizeZh } from "./ranker.js";

test("分词保留中文重叠二元组、单字、英文与数字，并清掉常见停用词", () => {
  assert.deepEqual(
    tokenizeZh("读博转行！<em>ＧＡＰ</em>2026，钱？的、还是、The and；读博"),
    ["读博", "博转", "转行", "gap", "2026", "钱", "读博"]
  );
});

test("一手经历排在相同检索主题的观点前，机构、营销和投稿全部计入剔除", () => {
  const title = "读博退学后去工作";
  const story = "我毕业后去读博，第一年每周做两次实验。第三年我退学去了苏州工作，后来靠着组里同学帮忙搬家，才把周末的时间空出来。";
  const opinion = "读博和工作各有利弊。是否退学取决于研究方向和就业形势，毕业后收入、工作稳定性和个人发展都值得权衡。";
  const sources = [
    { key: "opinion", title, excerpt: opinion, votes: 6000 },
    { key: "marketing", title, excerpt: story + "私信我领取免费资料。", votes: 9000 },
    { key: "letter", title: "读者来信：" + title, excerpt: story, votes: 9500 },
    { key: "institution", title, excerpt: story, badge: "机构号", votes: 10000 },
    { key: "story", title, excerpt: story, votes: 5 }
  ];
  const { kept, dropped, stats } = rankSources(sources, { title, tags: ["退学", "毕业"] });
  assert.deepEqual(kept.map(({ key }) => key), ["story", "opinion"]);
  assert.deepEqual(dropped.map(({ key }) => key), ["marketing", "letter", "institution"]);
  assert.equal(stats.adDropped, 3);
});

test("BM25 使用语料 IDF、词频饱和和文档长度，匹配完整词而非子串", () => {
  const excerpt = "Neutral material describing practical details without timing indicators or personal statements.";
  const sources = [
    { key: "once", title: "common delta beta filler" },
    { key: "rare", title: "common rare beta filler" },
    { key: "repeated", title: "common common beta filler" },
    { key: "long", title: "common delta beta filler" + " filler".repeat(12) },
    { key: "substring", title: "uncommon rarity beta filler" }
  ].map((source) => ({ ...source, excerpt }));
  const { kept } = rankSources(sources, { title: "common rare" });
  assert.deepEqual(kept.map(({ key }) => key), ["rare", "repeated", "once", "long", "substring"]);

  const average = sources.reduce((sum, source) => sum + tokenizeZh(source.title + " " + excerpt).length, 0) / sources.length;
  const withoutRelevance = kept.at(-1).rankScore;
  for (const [key, common, rare] of [["rare", 1, 1], ["repeated", 2, 0], ["once", 1, 0], ["long", 1, 0]]) {
    const { title } = sources.find((source) => source.key === key);
    const length = tokenizeZh(title + " " + excerpt).length;
    const norm = 1.5 * (0.25 + 0.75 * length / average);
    const expected = Math.log1p(1.5 / 4.5) * common * 2.5 / (common + norm) +
      Math.log1p(4.5 / 1.5) * rare * 2.5 / (rare + norm);
    const actual = kept.find((source) => source.key === key).rankScore - withoutRelevance;
    assert.ok(Math.abs(expected - actual) < 1e-10, key);
  }
});

test("处境、双路名称、单字标签和检索词都能参与匹配", () => {
  const excerpt = "单位里会统一登记档案，日常往返班车从广场出发，轮班记录每周核对一次。";
  const titles = ["甲地 柴油 柚树 睡觉", "乙地 无钱 柚树 睡觉", "乙地 柴油 预算 睡觉", "乙地 柴油 柚树 翻译", "乙地 柴油 柚树 睡觉"];
  const sources = titles.map((title, i) => ({ key: i, title, excerpt }));
  const { kept } = rankSources(sources, {
    situation: "甲地",
    paths: { a: { name: "预算" }, b: { name: "通勤" } },
    tags: ["钱"],
    queries: ["翻译"]
  });
  const unrelated = kept.at(-1);
  assert.equal(unrelated.key, 4);
  assert.ok(kept.slice(0, -1).every(({ rankScore }) => rankScore > unrelated.rankScore));
});

test("默认与指定上限、广告及裁剪统计准确，排序稳定且只给副本添加只读得分", () => {
  const details = { year: 2024 };
  const sources = Object.freeze(Array.from({ length: 33 }, (_, i) => Object.freeze({
    key: i,
    title: "在苏州工作的感受",
    excerpt: "我入职第一年在园区办公，后来搬到公司附近，省下的路上时间用来学做饭。",
    badge: i === 0 ? "企业官方" : "",
    details
  })));
  assert.equal(rankSources(sources).kept.length, 28);
  const started = performance.now();
  const { kept, dropped, stats } = rankSources(sources, { maxKeep: 3 });
  assert.deepEqual(kept.map(({ key }) => key), [1, 2, 3]);
  assert.deepEqual(dropped, [sources[0], ...sources.slice(4)]);
  const { elapsedMs, ...counts } = stats;
  assert.deepEqual(counts, { total: 33, keptCount: 3, droppedCount: 30, adDropped: 1 });
  assert.ok(Number.isFinite(elapsedMs) && elapsedMs > 0 && elapsedMs <= performance.now() - started);
  assert.notEqual(kept[0], sources[1]);
  assert.equal(kept[0].details, details);
  assert.ok(!Object.hasOwn(sources[1], "rankScore"));
  assert.throws(() => { kept[0].rankScore = 0; }, TypeError);
});
