import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { rebuildPresets } from "../scripts/rebuild-presets.mjs";
import { assembleJourney } from "./journey.js";
import { loadPrepared } from "./prepared.js";
import { presets } from "./presets.js";
import { groupByStage } from "./tree.js";
import { normalizeSources } from "./zhihu.js";

const cacheDir = fileURLToPath(new URL("../cache/", import.meta.url));
const originalDir = join(cacheDir, "crossroads");
const phd = presets.find(({ id }) => id === "phd");
const event = "我研二那年决定留在原来的实验室读博，继续做材料试验。";
const oldText = event + "当时我每天早上到实验室整理上一天的记录。";
const later = "到第五年，我终于把反复失败的材料试验做出来了。";
const concern = "我每个月只能拿到两千元补贴，交完房租就剩不下多少钱了。";
const otherEvent = "我刚进博士课题组的时候，连实验用的显微镜都得自己联系隔壁课题组的师兄借来用。";
const fromEvidence = "我硕士毕业那年先去公司做材料研发，工作中主要负责试验和客户反馈。";
const toEvidence = "上班两年后我辞职回到学校读博，进了专门研究电池材料的课题组。";
const missedQuote = "我毕业那年放弃直博去了企业，负责材料测试，每天都在整理检测报告。";
const nonexistent = "我后来被选成了南极考察站的站长。";

function fixture() {
  const sources = [
    oldText + later + concern,
    otherEvent + "后来我学会了自己维护这套实验设备。",
    fromEvidence + toEvidence,
    missedQuote + "我很后悔当初没有多打听一下岗位。"
  ].map((ContentText, i) => ({
    ContentID: String(101 + i), ContentText, Title: "我走过的那条路",
    AuthorName: `讲述者${i + 1}`, Url: `https://www.zhihu.com/question/90/answer/${101 + i}`
  }));
  const quotes = [oldText, otherEvent, fromEvidence, sources[3].ContentText];
  const assessments = quotes.map((quote, i) => ({
    key: `answer:${101 + i}`, is_first_person: true, path: i < 2 ? "a" : "b",
    stage: i === 1 ? 1 : 0, quote, tags: []
  }));
  assessments[2].transition = {
    from: "b", to: "a", summary: "先去公司做研发，后来辞职读博",
    evidence: fromEvidence + toEvidence, from_evidence: fromEvidence, to_evidence: toEvidence
  };
  return {
    generated_at: "2026-11-23T00:00:00.000Z",
    sources, assessments, search_keys: assessments.map(({ key }) => key),
    opening: { content_id: "101", quote: event },
    recommended_questions: [{ title: "读博是什么体验？", url: "https://www.zhihu.com/question/90" }],
    synthesis: {
      stages: [{ id: 0, narration: "有人留在实验室继续做材料试验。", from: ["answer-101"] }],
      map: { regrets: [{ path: "b", text: "有人后悔当初没有多打听岗位。", from: ["answer-104"] }] }
    }
  };
}

async function tempCache(t) {
  const dir = await mkdtemp(join(cacheDir, "be5-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function saveFixture(dir, input) {
  return writeFile(join(dir, "phd.json"), JSON.stringify(input), "utf8");
}

function readFixture(dir) {
  return loadPrepared(pathToFileURL(dir + sep));
}

function originalCards(cards) {
  return cards.map(({ id, text, path, stage, transition }) => ({ id, text, path, stage, transition: transition ?? null }));
}

test("假模型走现场装配后，重建和回读保留原卡及旧文案，只补已核对的引文和路牌", async (t) => {
  const dir = await tempCache(t);
  const inputDir = join(dir, "original");
  const out = join(dir, "next");
  await mkdir(inputDir);
  const input = fixture();
  await saveFixture(inputDir, input);
  const before = await readFixture(inputDir);
  const log = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("禁止网络请求"); });
  const calls = [];
  const llm = {
    ready: true,
    async json(_instructions, payload) {
      if (payload.sources) {
        calls.push("extract");
        assert.deepEqual(payload.sources, input.sources.map((source, i) => ({
          key: input.assessments[i].key, title: source.Title, excerpt: source.ContentText
        })));
        assert.ok(payload.concerns.some(({ key }) => key === "钱"));
        return { items: input.assessments.slice(0, 3).map(({ transition, ...item }, i) => ({
          ...item, ...(i === 0 ? {
            quote: later, event: { quote: event }, later: { quote: later }, concerns: [{ key: "钱", quote: concern }]
          } : i === 1 ? { event: { quote: otherEvent }, later: { quote: nonexistent } } : {})
        })) };
      }
      if (payload.events) {
        calls.push("group");
        return { groups: payload.path === "a" ? [{ label: "材料试验", cardIds: ["answer-101"] }] : [] };
      }
      if (payload.cards?.[0]?.excerpt) {
        calls.push("review");
        return { items: payload.cards.map(({ id, quote }) => {
          const item = input.assessments.find(({ key }) => key.replace(":", "-") === id);
          return {
            id, path: item.path, stage: id === "answer-101" ? 3 : item.stage,
            path_evidence: quote, stage_evidence: quote, transition: null
          };
        }) };
      }
      calls.push("synthesis");
      return { stages: [], map: { regrets: [] } };
    }
  };
  await rebuildPresets(["phd", "--out", out], { cacheDirectory: inputDir, llm, log: (line) => log.push(line) });
  const saved = JSON.parse(await readFile(join(out, "phd.json"), "utf8"));
  const rebuilt = await readFixture(out);
  const previous = before.prepared.get("phd");
  const after = rebuilt.prepared.get("phd");
  const byId = new Map(after.cards.map((card) => [card.id, card]));
  assert.deepEqual(calls.sort(), ["extract", "group", "group", "review", "synthesis"]);
  assert.equal(fetch.mock.callCount(), 0);
  assert.ok(log.some((line) => /知乎请求 0 次，缓存回放 [1-9]\d* 次/.test(line)));

  assert.deepEqual(originalCards(after.cards), originalCards(previous.cards));
  assert.ok(byId.get("answer-103").transition);
  assert.deepEqual(saved.assessments.map(({ event, later, concerns, ...item }) => item), input.assessments);
  assert.deepEqual(saved.assessments[3], input.assessments[3]);
  assert.ok(log.some((line) => /answer-104 原样保留：.*现场流程未返回/.test(line)));
  for (const key of ["opening", "recommended_questions", "synthesis"]) assert.deepEqual(saved[key], input[key]);
  assert.deepEqual(rebuilt.opening, before.opening);
  assert.deepEqual(after.recommendedQuestions, previous.recommendedQuestions);
  assert.deepEqual(after.stages, previous.stages);
  assert.deepEqual(after.map.regrets, previous.map.regrets);
  assert.ok(previous.stages[0].narration && previous.map.regrets.length && before.opening?.quote);

  assert.deepEqual(saved.assessments[0].event, { quote: event });
  assert.deepEqual(saved.assessments[0].later, { quote: later });
  assert.deepEqual(saved.assessments[0].concerns, [{ key: "钱", quote: concern }]);
  assert.deepEqual(byId.get("answer-101").event, { quote: event });
  assert.deepEqual(byId.get("answer-101").later, { quote: later });
  assert.deepEqual(byId.get("answer-101").concerns, [{ key: "钱", quote: concern }]);
  assert.equal(saved.assessments[1].later, null);
  assert.equal(byId.get("answer-102").later, null);
  assert.ok(log.some((line) => /answer-102 未补上后来/.test(line)));
  assert.ok(after.concerns.some(({ key }) => key === "钱"));
  assert.deepEqual(after.tree.pins.find(({ labelByAI }) => labelByAI), {
    id: "pin-a-1", path: "a", label: "材料试验", labelByAI: true,
    parent: { type: "trunk" }, cardIds: ["answer-101"], origin: "preset"
  });

  // 绕过现场装配直接污染落盘结果，证明读缓存时还会独立核对每个字段。
  saved.assessments[0].event = { quote: nonexistent };
  saved.assessments[0].later = { quote: later.replace("，", ",") };
  saved.assessments[0].concerns[0].quote = "交完房租就剩不下多少钱了";
  saved.assessments[0].concerns.push({ key: "导师", quote: nonexistent });
  await saveFixture(out, saved);
  const reloaded = (await readFixture(out)).prepared.get("phd").cards.find(({ id }) => id === "answer-101");
  assert.deepEqual(reloaded.event, { quote: oldText });
  assert.equal(reloaded.later, null);
  assert.deepEqual(reloaded.concerns, [{ key: "钱", quote: concern }]);
});

test("读回离线支路和同路超过八张卡，坏路牌回退到阶段分组", async (t) => {
  const dir = await tempCache(t);
  const input = fixture();
  Object.assign(input.assessments[0], { event: { quote: event }, later: { quote: later } });
  Object.assign(input.assessments[1], { event: { quote: otherEvent }, later: { quote: "后来我学会了自己维护这套实验设备。" } });
  const extraIds = Array.from({ length: 7 }, (_, i) => {
    const id = String(110 + i);
    input.sources.push({ ...input.sources[1], ContentID: id, Url: `https://www.zhihu.com/question/90/answer/${id}` });
    input.assessments.push({ ...input.assessments[1], key: `answer:${id}` });
    return `answer-${id}`;
  });
  const pin = (id, path, cardIds, parent = { type: "trunk" }) => ({
    id, path, cardIds, parent, label: "做试验", labelByAI: true, origin: "preset"
  });
  const trunk = pin("trunk", "a", ["answer-101"]);
  const branch = pin("branch", "a", ["answer-102", ...extraIds], { type: "later", cardId: "answer-101" });
  const other = pin("other", "b", ["answer-103", "answer-104"]);
  const pins = [trunk, branch, other];
  input.tree = { pins, switches: [] };
  await saveFixture(dir, input);
  const valid = (await readFixture(dir)).prepared.get("phd");
  assert.equal(valid.cards.length, 11);
  assert.deepEqual(valid.tree.pins, pins);
  assert.deepEqual(valid.tree.switches, [{ cardId: "answer-103" }]);

  const badTrees = [
    ["不存在的卡", [trunk, { ...branch, cardIds: [...branch.cardIds, "answer-999"] }, other]],
    ["跨路", [trunk, { ...branch, path: "b" }, other]],
    ["有环", [{ ...trunk, parent: { type: "later", cardId: "answer-102" } }, branch, other]],
    ["非数组", { trunk, branch, other }]
  ];
  const expected = groupByStage(valid.cards);
  for (const [reason, badPins] of badTrees) {
    input.tree.pins = badPins;
    await saveFixture(dir, input);
    const recovered = (await readFixture(dir)).prepared.get("phd");
    const groups = recovered.tree.pins.map(({ id, parent, origin, ...group }) => {
      assert.deepEqual(parent, { type: "trunk" }, reason);
      return group;
    });
    assert.deepEqual(groups, expected, reason);
    assert.deepEqual(recovered.cards, valid.cards, reason);
  }
});

test("三个真实旧缓存的卡片、开场和主干阶段分组沿用原装配", async () => {
  const { prepared, opening } = await loadPrepared();
  for (const preset of presets) {
    const raw = JSON.parse(await readFile(join(originalDir, `${preset.id}.json`), "utf8"));
    if (Object.hasOwn(raw, "tree")) continue;
    const tags = preset.questions.flatMap(({ options }) => options.map(({ tag }) => tag).filter(Boolean));
    const baseline = assembleJourney(preset, normalizeSources(raw.sources), raw.assessments,
      raw.synthesis, tags, raw.generated_at, { prepared: true });
    const result = prepared.get(preset.id);
    assert.deepEqual(originalCards(result.cards), originalCards(baseline.cards), preset.id);
    assert.deepEqual(result.tree, baseline.tree, preset.id);
    assert.deepEqual(result.stages, baseline.stages, preset.id);
    assert.deepEqual(result.map.regrets, baseline.map.regrets, preset.id);
    assert.ok(result.cards.every(({ text, event, later, concerns }) => event.quote === text && !later && !concerns.length));
    if (raw.opening) {
      const source = raw.sources.find(({ ContentID }) => ContentID === raw.opening.content_id);
      assert.equal(opening.quote, raw.opening.quote);
      assert.equal(opening.url, source.Url);
    }
  }
});

test("拒绝将 --out 指向原缓存、其子目录及目录别名", async (t) => {
  const dir = await tempCache(t);
  const link = join(dir, "alias");
  await symlink(originalDir, link, process.platform === "win32" ? "junction" : "dir");
  const before = await readFile(join(originalDir, "phd.json"), "utf8");
  const llm = { get ready() { assert.fail("应在启动重做前拒绝"); } };
  for (const out of [originalDir, join(originalDir, "next"), link, join(link, "next")]) {
    await assert.rejects(rebuildPresets(["phd", "--out", out], { llm }), /不能指向原缓存目录/);
  }
  assert.equal(await readFile(join(originalDir, "phd.json"), "utf8"), before);
});
