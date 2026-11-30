import assert from "node:assert/strict";
import { test } from "node:test";
import { alignEvidence, alignQuote } from "./aligner.js";
import { plainExcerpt, verifiedQuote } from "./verify.js";

function assertPhysicalSlice(raw, result, text, minimum) {
  const norm = plainExcerpt(raw);
  const start = norm.indexOf(text);
  assert.ok(result);
  assert.equal(result.text, text);
  assert.deepEqual(result.span, { start, end: start + text.length });
  assert.equal(norm.slice(result.span.start, result.span.end), result.text);
  assert.equal(verifiedQuote(raw, result.text, minimum), result.text);
}

test("去外层引号和省略号后精确定位，span 按解码后的原文索引并返回相邻两句", () => {
  const quote = "我在研发组做了两年，& 同事帮我把原先要排一周的构建流程缩到了一天。";
  const raw = "最初是实习。 我在𠮷安入职。\n我在<em>研发组</em>做了两年，&amp; 同事帮我把原先要排一周的构建流程缩到了一天。 后来我去了苏州。 那是另一段经历。";
  const result = alignQuote(raw, `……「${quote}」……`);
  assertPhysicalSlice(raw, result, quote, 22);
  assert.equal(result.method, "exact");
  assert.equal(result.score, 1);
  assert.equal(result.contextBefore, "我在𠮷安入职。");
  assert.equal(result.contextAfter, "后来我去了苏州。");
});

test("标点和引号不同且有漏字时，锚点加编辑距离恢复更接近的原句", () => {
  const distractor = "我在上海照着“租房清单”找了一个星期，后来才换了一份离住处更远的工作。";
  const quote = "我在上海照着“租房清单”找了一个星期，后来才换到离住处更近的工作。";
  const raw = `${distractor} ${quote} 那次还重新算了交通费。`;
  const result = alignQuote(raw, '我在上海照着"租房清单"找了一个星期后来才换到离住更近的工作');
  assertPhysicalSlice(raw, result, quote, 22);
  assert.equal(result.method, "fuzzy");
  const searchableLength = Array.from(quote.replace(/\p{P}/gu, "")).length;
  assert.equal(result.score, 1 - 1 / searchableLength);
  assert.equal(result.contextBefore, distractor);
  assert.equal(result.contextAfter, "那次还重新算了交通费。");
});

test("精确片段延展到完整句，长度上限和扩展幅度保留原始命中", () => {
  const core = "我在地铁末站旁租了一间房，每天跑项目后回来记开支";
  const full = `刚到合肥，${core}。`;
  const raw = `入职地点刚确定。 ${full} 那份账单我一直留着。`;
  const expanded = alignQuote(raw, core);
  assertPhysicalSlice(raw, expanded, full, 22);
  assert.equal(expanded.method, "exact");
  assert.equal(expanded.contextBefore, "入职地点刚确定。");
  assert.equal(expanded.contextAfter, "那份账单我一直留着。");
  assertPhysicalSlice(raw, alignQuote(raw, core, { maxLength: core.length }), core, 22);
  const long = `随行人把其他项目的来龙去脉交代了一遍，${"还补充了另一件事，".repeat(8)}${core}。`;
  assertPhysicalSlice(long, alignQuote(long, core), core, 22);
});

test("拒绝完全伪造的引文，也拒绝蹭到真实头尾锚点的伪造拼接", () => {
  const raw = "我毕业后留在成都工作，在社区中心做了两年课程运营，平时改课件并带志愿者，每周都记在账本里。";
  assert.equal(alignQuote(raw, "我在冰岛海边开的那家餐馆第一年就拿到了当地最有名的美食奖。"), null);
  assert.equal(alignQuote(raw, "我毕业后留在成都工作，在东站附近买下四套房然后拿去做短租，每周都记在账本里。"), null);
});

test("短改道双端证据分别返回原文物理片段和四个契约字段", () => {
  const raw = "我博二退学，随后去深圳工作，第一年每周都复盘通勤和开支。";
  const from = alignEvidence(raw, "我博二退学随后去深圳工作");
  const to = alignEvidence(raw, "每周都复盘通勤和开支");
  assertPhysicalSlice(raw, from, "我博二退学，随后去深圳工作", 10);
  assertPhysicalSlice(raw, to, "每周都复盘通勤和开支", 10);
  assert.deepEqual(Object.keys(from).sort(), ["method", "score", "span", "text"]);
  assert.equal(from.method, "fuzzy");
  assert.equal(from.score, 1);
  assert.equal(to.method, "exact");
  assert.equal(alignEvidence(raw, to.text, { minimum: 11 }), null);
});

test("相邻上下文各截到 120 字，切片长度按 Unicode 字符而非 UTF-16 单元校验", () => {
  const quote = "我在𠮷安换了第一份工作，工资只够支付房租和通勤开销。";
  const raw = `第一件事。 ${"早".repeat(130)}。 ${quote} ${"晚".repeat(130)}！ 最后一件事。`;
  const maxLength = Array.from(quote).length;
  const result = alignQuote(raw, quote, { maxLength });
  assertPhysicalSlice(raw, result, quote, 22);
  assert.equal(result.contextBefore, "早".repeat(119) + "。");
  assert.equal(result.contextAfter, "晚".repeat(120));
  assert.equal(alignQuote(raw, quote, { maxLength: maxLength - 1 }), null);
});
