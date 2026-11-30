import assert from "node:assert/strict";
import { test } from "node:test";
import { verifiedQuote, zhihuUrl } from "./verify.js";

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
