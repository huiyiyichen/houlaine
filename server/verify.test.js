import assert from "node:assert/strict";
import { test } from "node:test";
import { expandToSentence, sentenceAligned, verifiedQuote, zhihuUrl } from "./verify.js";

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
