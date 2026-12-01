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

test("空白前紧挨的三个字内有否定字时，后半句不能单独引用", () => {
  for (const [source, quote] of [
    ["我从来没有 后悔过读博。", "后悔过读博。"],
    ["说实话我现在并不会 后悔读博。", "后悔读博。"],
    ["我起初没想到 后来真的会留下。", "后来真的会留下。"]
  ]) {
    assert.equal(sentenceAligned(source, quote), false);
    assert.equal(sentenceAligned(source, source.slice(0, source.indexOf(" "))), false);
    assert.deepEqual(expandToSentence(source, quote), { quote: source, start: 0, end: source.length });
    assert.equal(sentenceCount(source), 1);
  }
  // 4.2 现同时检查当前小句，所以离空格超过三个字的“不”也不能截掉。
  assert.equal(sentenceAligned("我过去不觉得累 后来换了工作。", "后来换了工作。"), false);
});

test("全角数字和拉丁字母前的空格不是句界", () => {
  for (const ending of ["２０２５ 届的名额，当时我已经在原单位做了两年合同工。", "Ａ 组的名额，当时我已经在原单位做了两年合同工。"]) {
    const source = "我拿到的是 " + ending;
    assert.equal(sentenceAligned(source, ending), false, ending);
    assert.deepEqual(expandToSentence(source, ending), { quote: source, start: 0, end: source.length });
  }
});

test("连续三个相同分隔符后能定位和扩句，引用不能带进去或跨过去", () => {
  const before = "我以为自己会留在学校。";
  const after = "2018年我搬到了上海，开始重新找工作。";
  for (const symbol of "-=_*·—－") {
    for (const [size, space] of [[3, ""], [5, " \n "]]) {
      const separator = symbol.repeat(size);
      const prefix = before + separator + space;
      const source = prefix + after;
      assert.equal(sentenceAligned(source, after), true, symbol);
      assert.deepEqual(expandToSentence(source, "搬到了上海"), { quote: after, start: prefix.length, end: source.length });
      assert.equal(sentenceAligned(source, source), false);
      assert.equal(verifiedQuote(source, source, 1), null);
      assert.equal(expandToSentence(source, source), null);
      if (!space) {
        const clipped = symbol.repeat(2) + after;
        assert.equal(sentenceAligned(source, clipped), false);
        assert.equal(expandToSentence(source, clipped), null);
      }
    }
  }
  for (const separator of ["--", "-=_"]) {
    const source = before + separator + after;
    assert.equal(sentenceAligned(source, after), false);
    assert.equal(verifiedQuote(source, source, 1), source);
  }
});

test("否定字旁边的分隔线两边都不能断句", () => {
  const tail = "信任这位导师，组里很多事情他都交给师兄师姐拿主意。";
  for (const separator of ["---", " --- "]) {
    const source = "我并不" + separator + tail;
    assert.equal(sentenceAligned(source, tail), false, "不能把不信任变成信任");
    assert.equal(sentenceAligned(source, "我并不"), false, "分隔线前也不是句末");
    assert.equal(expandToSentence(source, tail), null);
    assert.equal(expandToSentence(source, "我并不"), null);
  }
  assert.equal(sentenceAligned("我并不---信任他。", "信任他。"), false);
  assert.equal(sentenceAligned("--------2018年10月记-------- 我2013年6月上大学。", "我2013年6月上大学。"), true);
});

test("否定字窗口只数文字和数字，跳过表情空格与标点", () => {
  const source = "我到现在也没😅有 后悔读博。我毕业之后找到了一份能照顾家人的远程工作，做起来也越来越顺手。";
  const first = "我到现在也没😅有 后悔读博。";
  assert.equal(sentenceAligned(source, "后悔读博。"), false);
  assert.deepEqual(expandToSentence(source, "后悔读博。"), { quote: first, start: 0, end: first.length });
  assert.equal(sentenceAligned("我确实没，😅 A2次 后悔读博。", "后悔读博。"), true, "A、2、次都要计数");
  assert.equal(sentenceAligned("我没，😅 A次 后悔读博。", "后悔读博。"), false);
});

test("可断句的分隔线允许前句在它之前结束，扩句不带入符号", () => {
  const before = "我在大城市投了整整三个星期的简历，最后还是带着攒下的积蓄搬回了老家";
  const after = "后来我在家附近找到了工作。";
  for (const separator of ["---", " --- "]) {
    const source = before + separator + after;
    assert.equal(sentenceAligned(source, before), true);
    assert.equal(sentenceAligned(source, after), true);
    assert.deepEqual(expandToSentence(source, before.slice(0, -2)), { quote: before, start: 0, end: before.length });
  }
  const source = "我退学了。------后来我找到了工作。";
  assert.equal(sentenceAligned(source, "我退学了。"), true);
  assert.equal(sentenceAligned(source, "后来我找到了工作。"), true);
});

test("不能从分隔线中间开始或结束，哪怕引文只含一两个符号", () => {
  const source = "我退学了。------后来我找到了工作。";
  for (const quote of ["--后来我找到了工作。", "我退学了。--"]) {
    assert.ok(source.includes(quote));
    assert.equal(sentenceAligned(source, quote), false, quote);
  }
});

test("右引号和右括号后的空白也须检查否定字窗口", () => {
  for (const source of ["我从来（没有） 后悔读博。", "我只能说「没有」 后悔读博。"]) {
    assert.equal(sentenceAligned(source, "后悔读博。"), false, source);
    assert.deepEqual(expandToSentence(source, "后悔读博。"), { quote: source, start: 0, end: source.length });
  }
});
