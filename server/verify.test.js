import assert from "node:assert/strict";
import { test } from "node:test";
import { expandToSentence, sentenceAligned, sentenceCount, verifiedQuote, zhihuUrl } from "./verify.js";

const excerpt = "我在第三年终于找到新的研究方向，和组里同学一起把第一篇论文写完并送出去投稿。";

test("核对成功后返回连续的原话", () => {
  assert.equal(verifiedQuote("当时的事。 " + excerpt + " 我记得很清楚。", excerpt), excerpt);
});

test("拒绝改字和跨段拼接", () => {
  assert.equal(verifiedQuote(excerpt, excerpt.replace("研究方向", "就业方向")), null);
  assert.equal(verifiedQuote(excerpt.replace("和组里", "完全中断。 和组里"), excerpt), null);
  assert.equal(verifiedQuote(excerpt.replace("和组里", "…… 和组里"), excerpt), null);
});

test("核对忽略搜索标记和空白差别", () => {
  const text = "我已经在新的地方工作两年， 每天先坐公交车再步行一段路，时间比换工作之前短了不少。";
  const raw = text.replace("工作", "<em>工作</em>").replace(" 每天", "\n  每天");
  assert.equal(verifiedQuote(raw, " " + text + "   "), text);
});

test("拒绝太短的引文，并保留知乎原文链接的来源参数", () => {
  assert.equal(verifiedQuote(excerpt, "我在第三年"), null);
  const url = "https://www.zhihu.com/question/123/answer/456?utm_medium=openapi_platform";
  assert.equal(zhihuUrl(url), url);
  assert.equal(zhihuUrl("https://other.example/answer/456"), null);
});

test("句界拒绝从词中间截断，并按指定命中位置扩到标点或空格", () => {
  const source = "我感觉通勤变远了。 后来换了工作 现在走路就到了";
  assert.equal(sentenceAligned(source, "觉通勤变远了。"), false);
  assert.equal(sentenceAligned(source, "我感觉通勤变远"), false);
  assert.equal(sentenceAligned(source, "我感觉通勤变远了。"), true);
  assert.equal(sentenceAligned(source, "后来换了工作"), true);
  assert.equal(sentenceAligned(source, "后来换了工作！"), false);
  assert.equal(sentenceAligned("我感觉到了。 觉到了", "觉到了"), true);
  assert.deepEqual(expandToSentence(source, "觉通勤变远"), { quote: "我感觉通勤变远了。", start: 0, end: 9 });
  const start = source.indexOf("后来");
  assert.deepEqual(expandToSentence(source, "换了工"), { quote: "后来换了工作", start, end: start + 6 });
  assert.equal(expandToSentence(source, "我发财了。"), null);
});

test("空白句界保留否定词和年份，支持汉字、右括号及句末标点后的分句", () => {
  const negation = "读博之后我并不 后悔读博。";
  const year = "我2025 届考研二战上岸。";
  for (const [source, quote, expected] of [
    [negation, "后悔读博。", false],
    [negation, "读博之后我并不", false],
    [year, "届考研二战上岸。", false],
    [year, "我2025", false],
    ["进入了社会 但现在又有了新想法。", "但现在又有了新想法。", true],
    ["进入了社会 但现在又有了新想法。", "进入了社会", true],
    ["我以为工作会轻松。 \n 原来还要经常出差。", "原来还要经常出差。", true],
    ["那时候刚入职。 2025年我回了家。", "2025年我回了家。", true],
    ["我住在市里（离家很远） 后来我回了老家。", "后来我回了老家。", true],
    ["我先实习了 3 个月。", "我先实习了", false],
    ["我接到了 offer 又去和家里商量。", "又去和家里商量。", false]
  ]) {
    assert.equal(sentenceAligned(source, quote), expected, quote);
  }
  for (const [source, quote] of [[negation, "后悔读博。"], [year, "届考研二战上岸。"], [year, "我2025"]]) {
    assert.deepEqual(expandToSentence(source, quote), { quote: source, start: 0, end: source.length });
  }
  assert.equal(sentenceCount(`${negation} ${year}`), 2);
  assert.equal(sentenceCount("进入了社会 但现在又有了新想法。"), 2);
});
