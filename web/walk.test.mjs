import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cardParagraphs, sentences, voiceHtml } from "./cards.js";
import { buildModel, concernsFromAnswers } from "./tree.js";
import {
  branchLevels, closeLater, hiddenLit, laterState, mainStages, mergeTree, miniMapSvg, newWalkView, openLater, roadEndHtml,
  showCard, trunkCards, visibleCards, walkContext, walkHtml
} from "./walk.js";

/* ---------------- 把拼出来的页面读回成树，按页面上看得到的东西来验 ---------------- */

const VOID = new Set(["img", "br", "input", "meta", "link"]);
const unescape = (text) => text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

function parse(html) {
  const root = { tag: "root", attrs: {}, children: [], parent: null };
  let node = root;
  for (const [, close, tag, rawAttrs, selfClose, text] of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    if (text !== undefined) {
      node.children.push({ text: unescape(text) });
      continue;
    }
    if (close) {
      assert.equal(node.tag, tag, `标签没配对：</${tag}> 碰上了 <${node.tag}>`);
      node = node.parent;
      continue;
    }
    const attrs = {};
    for (const [, name, value] of rawAttrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[name] = unescape(value ?? "");
    const child = { tag, attrs, children: [], parent: node };
    node.children.push(child);
    if (!selfClose && !VOID.has(tag)) node = child;
  }
  assert.equal(node, root, "有标签没关上");
  return root;
}

const classes = (node) => (node.attrs?.class ?? "").split(/\s+/);
const walkNodes = (node, visit) => {
  for (const child of node.children ?? []) {
    if (child.tag) {
      visit(child);
      walkNodes(child, visit);
    }
  }
};
const all = (node, test) => {
  const found = [];
  walkNodes(node, (child) => { if (test(child)) found.push(child); });
  return found;
};
const byClass = (node, name) => all(node, (child) => classes(child).includes(name));
const text = (node) => node.text ?? (node.children ?? []).map(text).join("");
const inside = (node, name) => {
  for (let current = node.parent; current; current = current.parent) if (classes(current).includes(name)) return true;
  return false;
};
// 卡上原话区里排出来的字（不算“后来”“提到「X」”这些小标签）
const words = (article) => byClass(article, "q-words").map((span) =>
  span.children.filter((child) => !classes(child).includes("q-tag")).map(text).join(""));

/* ---------------- 样例 ---------------- */

const card = (id, path, extra = {}) => ({
  id, path, author: `人${id}`, role: "", text: `${id} 先说了一句。${id} 又说了一句。`, event: { quote: `${id} 先说了一句。` },
  later: null, concerns: [], votes: 1, year: 2024, stage: 0, url: "https://www.zhihu.com/question/1/answer/2", ...extra
});
const withLater = (id, path, extra) => card(id, path, { later: { quote: `${id} 又说了一句。` }, ...extra });
const pin = (id, path, cardIds, parent = { type: "trunk" }) => ({ id, path, label: `岔口${id}`, labelByAI: true, parent, cardIds });
const after = (cardId) => ({ type: "later", cardId });

// a 路：a1、a2 在主路上；a1 下面有 a3、a4；a3 下面有 a5；a4 下面有 a6。a2 下面有 a7。
const sample = () => ({
  id: "t", title: "读博还是工作", paths: { a: { name: "读博" }, b: { name: "去工作" } },
  stages: [{ id: 0, name: "第一年", narration: "旁白一。" }, { id: 1, name: "第二年", narration: "旁白二。" }, { id: 2, name: "第三年", narration: "" }],
  gaps: [{ path: "b", stage: 1 }],
  concerns: [{ key: "money", label: "钱" }, { key: "advisor", label: "导师" }],
  cards: [
    withLater("a1", "a", { votes: 3 }), withLater("a2", "a", { votes: 9 }),
    withLater("a3", "a", { votes: 5, stage: 1 }), withLater("a4", "a", { votes: 7, stage: 1 }),
    card("a5", "a", { stage: 2, concerns: [{ key: "advisor", quote: "a5 又说了一句。" }] }),
    card("a6", "a", { stage: 2, concerns: [{ key: "advisor", quote: "a6 又说了一句。" }] }),
    withLater("a7", "a", { stage: 1 }),
    card("b1", "b", { concerns: [{ key: "advisor", quote: "b1 又说了一句。" }] }), withLater("b2", "b", { laterSearch: "none" })
  ],
  tree: {
    pins: [
      pin("p1", "a", ["a1", "a2"]), pin("p2", "a", ["a3", "a4"], after("a1")), pin("p5", "a", ["a5"], after("a3")),
      pin("p6", "a", ["a6"], after("a4")), pin("p7", "a", ["a7"], after("a2")), pin("q1", "b", ["b1", "b2"])
    ],
    switches: []
  },
  map: { regrets: [] }
});

async function phdJourney() {
  const [{ applyPhdFixture }, { loadPrepared }, { plainExcerpt }, { readFileSync }] = await Promise.all([
    import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/verify.js"), import("node:fs")
  ]);
  const cache = JSON.parse(readFileSync(new URL("../cache/crossroads/phd.json", import.meta.url), "utf8"));
  const excerpts = new Map(cache.sources.map((s) => [String(s.Url).split("?")[0], plainExcerpt(s.ContentText)]));
  const { prepared } = await loadPrepared();
  return applyPhdFixture(prepared.get("phd"), excerpts);
}

const render = (journey, view, { pathShown = "a", userNodes = [] } = {}) => {
  const model = buildModel(journey, userNodes);
  return { model, page: parse(walkHtml(walkContext({ journey, model, view, now: 2026, pathShown }), { heading: journey.title, walkerSrc: "x.gif" })) };
};
const stagesOf = (page) => all(page, (node) => node.attrs.id === "stages")[0];
const cardsOn = (page) => all(page, (node) => node.attrs["data-card"] !== undefined).map((node) => node.attrs["data-card"]);
const article = (page, id) => all(page, (node) => node.attrs["data-card"] === id)[0];
const stopOf = (page, id) => article(page, id).parent;
const buttons = (node, attr) => all(node, (child) => child.tag === "button" && child.attrs[attr] !== undefined);

// 把页面上能点的“后来呢？”都点一遍，走到过的每一种开合都交给 visit
function everyState(journey, visit) {
  const model = buildModel(journey);
  const copy = (view) => ({ ...newWalkView(), open: { ...view.open }, pick: new Map(view.pick) });
  const signature = (view) => JSON.stringify([view.open, [...view.pick].sort()]);
  const queue = [newWalkView()];
  const seen = new Set([signature(queue[0])]);
  while (queue.length) {
    const view = queue.shift();
    visit(view, model);
    for (const id of visibleCards(model, view)) {
      const state = laterState(model, view, id);
      if (state !== "closed" && state !== "open") continue;
      const next = copy(view);
      if (state === "closed") openLater(next, model, id);
      else closeLater(next, model, id);
      if (!seen.has(signature(next))) {
        seen.add(signature(next));
        queue.push(next);
      }
    }
  }
  return seen.size;
}

describe("走一遍：主路", () => {
  test("主路只放主干图钉里的人；同一段同一条路按赞同数排，开关不改顺序", () => {
    const journey = sample();
    const model = buildModel(journey);
    assert.deepEqual(trunkCards(model), { a: ["a1", "a2"], b: ["b1", "b2"] });
    assert.deepEqual(mainStages(model, journey)[0].lanes.a.cardIds, ["a2", "a1"]);
    journey.cards.find((item) => item.id === "a1").concerns = [{ key: "advisor", quote: "a1 又说了一句。" }];
    const view = newWalkView();
    const before = cardsOn(render(journey, view).page);
    assert.deepEqual(before, ["a2", "a1", "b1", "b2"]);
    view.concernsOn.add("advisor");
    assert.deepEqual(cardsOn(render(journey, view).page), before);
  });

  test("只有支路里有人的阶段：不放空白卡；主路什么都没有也没有空白卡的阶段不显示", () => {
    const journey = sample();
    const model = buildModel(journey);
    // 第二年：a 路只有支路里有人，b 路是 gaps 里列出的空白；第三年两边主路都没人
    const stages = mainStages(model, journey);
    assert.deepEqual(stages.map((entry) => entry.stage.id), [0, 1]);
    assert.equal(stages[1].lanes.a.gap, false);
    assert.equal(stages[1].lanes.b.gap, true);
    const { page } = render(journey, newWalkView());
    const second = all(page, (node) => node.attrs.id === "stage-1")[0];
    assert.equal(byClass(second, "gap-card").length, 1);
    assert.equal(second.attrs["data-only"], "b");
  });

  test("不点任何东西，主路上每个人的原话全文都排在页面上", async () => {
    const journey = await phdJourney();
    const { model, page } = render(journey, newWalkView());
    const trunk = [...trunkCards(model).a, ...trunkCards(model).b];
    assert.ok(trunk.length >= 8);
    for (const id of trunk) {
      assert.ok(words(article(page, id)).includes(model.cards.get(id).text), `${id} 的原话没有整段排出来`);
    }
    assert.deepEqual([...cardsOn(page)].sort(), [...trunk].sort(), "没点开的支路不该排在页面上");
  });
});

describe("走一遍：空白卡", () => {
  test("空白卡看整张图：同一条路同一阶段只要支路里有人，主路上就不说“还没有找到讲述”", () => {
    const journey = sample();
    // b 路第二年原本是空白；现在支路里长出了一个第二年的人
    journey.cards.push(card("b9", "b", { stage: 1 }));
    journey.tree.pins.push(pin("q9", "b", ["b9"], after("b2")));
    const model = buildModel(journey);
    for (const entry of mainStages(model, journey)) {
      assert.equal(entry.lanes.b.gap, false, `阶段 ${entry.stage.id}`);
    }
    for (const view of [newWalkView(), { ...newWalkView(), open: { a: null, b: "b2" } }]) {
      assert.equal(byClass(render(journey, view).page, "gap-card").length, 0);
    }
  });
});

describe("走一遍：支路", () => {
  test("怎么开合，页面上每个人最多一处，一张卡里同一句话不出现两次", async () => {
    const journey = await phdJourney();
    const states = everyState(journey, (view, model) => {
      for (const decorated of [false, true]) {
        view.concernsOn = new Set(decorated ? model.concerns.map(({ key }) => key) : []);
        view.context = new Set(decorated ? model.cards.keys() : []);
        const { page } = render(journey, view);
        const ids = cardsOn(page);
        assert.equal(new Set(ids).size, ids.length, `有人出现了两次：${ids}`);
        for (const id of ids) {
          const paragraphs = words(article(page, id));
          const parts = paragraphs.flatMap((paragraph, at) => sentences(paragraph).map((sentence) => ({ sentence, at })));
          for (const { sentence, at } of parts) {
            if (sentence.length < 6) continue;
            const elsewhere = paragraphs.some((paragraph, other) => other !== at && paragraph.includes(sentence));
            assert.ok(!elsewhere, `${id} 里这句话出现了两次：${sentence}`);
          }
        }
      }
      view.concernsOn = new Set();
      view.context = new Set();
    });
    assert.ok(states > 5, `只走到 ${states} 种开合`);
  });

  test("一张卡里互相包含的引文只排一次，正文里没有的才单独成段", () => {
    const quoteCard = {
      id: "x", text: "我退学了。后来进了公司。", event: { quote: "我退学了。" }, later: { quote: "后来进了公司。三年后升了职。" },
      concerns: [], contextBefore: "", contextAfter: ""
    };
    const hits = [{ key: "money", label: "钱", quote: "三年后升了职。" }];
    const paragraphs = cardParagraphs(quoteCard, { branch: true, hits });
    assert.deepEqual(paragraphs.map((p) => [p.kind, p.label, p.text]),
      [["text", "", "我退学了。后来进了公司。"], ["extra", "后来", "三年后升了职。"]]);
    // 就地标出：走到这一步和后来标在正文里，开关划在单独那段上
    assert.deepEqual(paragraphs[0].tags.map((tag) => tag.text), ["走到这一步", "后来"]);
    assert.deepEqual(paragraphs[1].tags.map((tag) => tag.text), ["提到「钱」"]);
    assert.deepEqual(cardParagraphs(quoteCard, { branch: false })[0].tags.map((tag) => tag.text), ["后来"]);
  });

  // 每段排成：[种类, 标签, 原文, 划了哪几句]
  const laid = (extra, options = {}) => cardParagraphs({ id: "x", text: "", concerns: [], ...extra }, options)
    .map((p) => [p.kind, p.label, p.text, p.ranges.map((r) => `${r.cls} ${p.text.slice(r.start, r.end)}`)]);

  test("别人那句话的后半截不算同一句：不在原地划线，单独成段", () => {
    for (const body of ["我并不觉得后悔。", "我并不觉得 后悔。", "我并不（像别人那样）后悔。", "我没有\"后悔。"]) {
      assert.deepEqual(laid({ text: body, later: { quote: "后悔。" } }),
        [["text", "", body, []], ["extra", "后来", "后悔。", ["m-later 后悔。"]]], body);
    }
    // “走到这一步”和开关命中的句子走同一条规则
    assert.deepEqual(laid({ text: "我并不觉得后悔。", event: { quote: "后悔。" } }, { branch: true }),
      [["text", "", "我并不觉得后悔。", []], ["extra", "走到这一步", "后悔。", ["m-step 后悔。"]]]);
    assert.deepEqual(laid({ text: "我从来没想过放弃读博。" }, { hits: [{ key: "k", label: "读博", quote: "放弃读博。" }] }),
      [["text", "", "我从来没想过放弃读博。", []], ["extra", "提到「读博」", "放弃读博。", ["m-concern 放弃读博。"]]]);
    // 句子的前半截也一样
    assert.equal(laid({ text: "我退学了才怪。", later: { quote: "我退学了" } }).length, 2);
  });

  test("从句首到句末的照常就地标记；同样的字出现两处时划整句那一处", () => {
    assert.deepEqual(laid({ text: "我决定读博 后来换了组。", later: { quote: "后来换了组。" } }),
      [["text", "", "我决定读博 后来换了组。", ["m-later 后来换了组。"]]]);
    const twice = cardParagraphs({ id: "x", text: "我并不后悔。读了三年。后悔。", later: { quote: "后悔。" }, concerns: [] });
    assert.equal(twice.length, 1);
    assert.deepEqual(twice[0].ranges.map((r) => r.start), [11]);
    // 后端给的引文可以不带句末标点；句号后面跟着右引号也算新的一句
    assert.deepEqual(laid({ text: "毕业了。我进了公司。很忙。", later: { quote: "我进了公司" } }),
      [["text", "", "毕业了。我进了公司。很忙。", ["m-later 我进了公司"]]]);
    assert.equal(laid({ text: "导师说“随你。”后来换了组。", later: { quote: "后来换了组。" } }).length, 1);
  });

  // [正文, 引文, 能不能就地标在正文上]
  const placed = (rows) => {
    for (const [body, quote, inPlace] of rows) {
      const own = ["extra", "后来", quote, [`m-later ${quote}`]];
      assert.deepEqual(laid({ text: body, later: { quote } }),
        inPlace ? [["text", "", body, [`m-later ${quote}`]]] : [["text", "", body, []], own], `${body} ｜ ${quote}`);
    }
  };

  test("返工 2：问句里的同字片段不是原话；空格只在两种情况算句界", () => {
    placed([
      ["后来我退学了？我当时并没退。", "后来我退学了", false],
      ["后来我退学了……？我当时并没退。", "后来我退学了", false],
      ["我在 2025 届毕业。", "届毕业。", false],
      ["我并不， 后悔当初的决定。", "后悔当初的决定。", false],
      ["后来换了组 后来去了公司。", "后来换了组", true]
    ]);
  });

  test("返工 2：问号隔着空格、引号也算跟在后面；本身是问句的引文照常标", () => {
    placed([
      ["后来我退学了 ？我没有。", "后来我退学了", false],
      ["有人问。后来我退学了”？我没有。", "后来我退学了", false],
      ["我该退学吗？后来没退。", "我该退学吗？", true],
      ["后来我退学了。你呢？", "后来我退学了。", true]
    ]);
    // 问句那一处不算，同样的字后面还有整句的一处就标那一处
    const second = cardParagraphs({ id: "x", text: "后来我退学了？没有。后来我退学了！", later: { quote: "后来我退学了" }, concerns: [] });
    assert.equal(second.length, 1);
    assert.deepEqual(second[0].ranges.map((r) => r.start), [10]);
  });

  test("返工 2：空格两边、引号括号、分隔线都按后端的句界算", () => {
    placed([
      // 空格右边是字母或数字：多半是一句话中间
      ["我进了公司 996 很忙。", "我进了公司", false],
      // 往前 3 个字里或这一小句里有否定
      ["我并不 打心底 信任他。", "信任他。", false],
      ["他没来，我走了 后来换了组。", "后来换了组。", true],
      // 右括号后面没有空格，不算新的一句
      ["我看了《读博指南》后悔了。", "后悔了。", false],
      ["我看了《读博指南》 后悔了。", "后悔了。", true],
      ["读了三年 ------ 后来换了组。", "后来换了组。", true],
      ["读了三年 ------ 后来换了组。", "读了三年", true],
      ["我并不------信任他。", "信任他。", false],
      // 分隔线两边没有空格也一样
      ["读研那年很累------后来换了组。", "后来换了组。", true],
      // 否定在上一小句、但离这儿不到 3 个字
      ["我并没，真的 后悔当初的决定。", "后悔当初的决定。", false],
      // 引文里的话带着引号收尾，后面直接接着写：整段引文照常标在原处
      ["他说“我退学了。”然后走了。", "他说“我退学了。”然后走了。", true]
    ]);
  });

  test("返工 2：“下文”末尾可能是截掉后半句剩下的，不能当整句划线", () => {
    const paragraphs = laid({ text: "读了三年。", contextAfter: "后来我退学了", later: { quote: "后来我退学了" } }, { context: true });
    assert.deepEqual(paragraphs.map((p) => [p[0], p[3]]), [["text", []], ["after", []], ["extra", ["m-later 后来我退学了"]]]);
  });

  test("“上文”开头可能是截掉前半句剩下的，不能当整句划线", () => {
    const paragraphs = laid({ text: "读了三年。", contextBefore: "后悔。", later: { quote: "后悔。" } }, { context: true });
    assert.deepEqual(paragraphs, [["before", "上文", "后悔。", []], ["text", "", "读了三年。", []], ["extra", "后来", "后悔。", ["m-later 后悔。"]]]);
  });

  test("每条主路只开一条支路，支路里每层只往下接一个人，收起过的再打开保持原样", () => {
    const journey = sample();
    const model = buildModel(journey);
    const view = newWalkView();
    openLater(view, model, "a1");
    openLater(view, model, "a3");
    assert.deepEqual(cardsOn(render(journey, view).page), ["a2", "a1", "a4", "a3", "a5", "b1", "b2"]);
    // 同一层换一个人接：原来往下的部分收起
    openLater(view, model, "a4");
    let shown = cardsOn(render(journey, view).page);
    assert.ok(shown.includes("a6") && !shown.includes("a5"));
    assert.equal(branchLevels(model, view, "a1").length, 2);
    // 同一条主路开另一条支路：原来那条整条收起
    openLater(view, model, "a2");
    const page = render(journey, view).page;
    assert.deepEqual(cardsOn(page), ["a2", "a7", "a1", "b1", "b2"]);
    assert.equal(byClass(page, "branch").length, 1);
    // 再打开第一条：还接在 a4 上
    openLater(view, model, "a1");
    shown = cardsOn(render(journey, view).page);
    assert.ok(shown.includes("a6") && !shown.includes("a7"));
  });

  test("往下接的人排在这一层最后，下一层的路牌紧跟在它后面", () => {
    const journey = sample();
    const view = newWalkView();
    openLater(view, buildModel(journey), "a1");
    openLater(view, buildModel(journey), "a4");
    const branch = byClass(render(journey, view).page, "branch")[0];
    const order = branch.children.filter((child) => child.tag).map((child) =>
      child.attrs["data-sign"] ?? all(child, (node) => node.attrs["data-card"] !== undefined)[0].attrs["data-card"]);
    assert.deepEqual(order, ["p2", "a3", "a4", "p6", "a6"]);
  });

  test("支路只缩进一层：更深的层接在同一条支路里；路牌标看山归纳", () => {
    const journey = sample();
    const model = buildModel(journey);
    const view = newWalkView();
    openLater(view, model, "a1");
    openLater(view, model, "a3");
    const { page } = render(journey, view);
    for (const branch of byClass(page, "branch")) assert.ok(!inside(branch, "branch"), "支路里又套了一层缩进");
    const second = stopOf(page, "a3");
    const third = stopOf(page, "a5");
    assert.equal(second.parent, third.parent, "第 2 层和第 3 层的卡不在同一层容器里，宽度会不一样");
    const signs = byClass(page, "way-sign");
    assert.ok(signs.length >= 2);
    for (const sign of signs) assert.match(text(sign), /看山归纳/);
  });

  test("“后来呢？”单独成按钮；没有后来的卡下面什么都不放；找过没人的写明原因，并能自己来说", () => {
    const journey = sample();
    const model = buildModel(journey);
    const { page } = render(journey, newWalkView());
    const next = (id) => byClass(stopOf(page, id), "voice-next")[0];
    assert.equal(byClass(next("a1"), "later-btn")[0].attrs["aria-expanded"], "false");
    assert.equal(byClass(article(page, "a1"), "later-btn").length, 0);
    // 没有后来的卡：不放那一行，也没有“我走过，我来说”（这件事在路尽头集中说一次）
    assert.equal(next("b1"), undefined);
    assert.equal(buttons(stopOf(page, "b1"), "data-bud").length, 0);
    assert.equal(byClass(stopOf(page, "b1"), "walk-bud").length, 0);
    // 找过没人的卡：还是写明原因，能自己来说
    assert.match(text(next("b2")), /还没找到走到这一步的人/);
    assert.equal(buttons(next("b2"), "data-bud").length, 1);
    assert.equal(byClass(next("b2"), "later-btn").length, 0);
    assert.equal(laterState(model, newWalkView(), "a5"), "no-later");
    // 整页不再出现旧的那句，也没有哪个按钮带着“摘要”“核对”
    assert.doesNotMatch(text(page), /摘要|核对出/);
    assert.equal(buttons(page, "data-bud").length, 1, "整页只剩找过没人的那一张卡上有这个按钮");
  });

  test("主路上不放“再找几个”，支路的路牌下才有", () => {
    const journey = sample();
    const view = newWalkView();
    assert.equal(buttons(render(journey, view).page, "data-more").length, 0);
    openLater(view, buildModel(journey), "a1");
    const more = buttons(render(journey, view).page, "data-more");
    assert.deepEqual(more.map((node) => node.attrs["data-more"]), ["p2"]);
    assert.ok(inside(more[0], "branch-sign"));
  });
});

describe("走一遍：深挖回来的树", () => {
  const layoutOf = (tree) => Object.fromEntries(tree.pins.map((item) => [item.id, item.cardIds]));

  test("按图钉 id 合并：回包里的覆盖同一个，没提到的留下；晚到的旧回包抹不掉新长出来的人", () => {
    const base = sample().tree;
    const mine = { pins: [...base.pins, pin("n1", "a", ["n"], after("a5"))], switches: [{ cardId: "n" }] };
    // 同一时刻发出的另一次请求：不知道 n1，p2 里多了一个人
    const other = { pins: [...base.pins.filter((item) => item.id !== "p2"), pin("p2", "a", ["a3", "a4", "m"], after("a1"))], switches: [] };
    for (const [first, second] of [[mine, other], [other, mine]]) {
      const merged = mergeTree(mergeTree(base, first), second);
      assert.deepEqual(layoutOf(merged).n1, ["n"]);
      assert.deepEqual([...layoutOf(merged).p2].sort(), ["a3", "a4", "m"]);
      assert.deepEqual(merged.switches, [{ cardId: "n" }]);
    }
    assert.equal(mergeTree(base, { pins: [pin("p1", "a", ["a1", "a2"])] }).pins.find((item) => item.id === "p1").label, "岔口p1");
    const renamed = mergeTree(base, { pins: [{ ...pin("p1", "a", ["a1", "a2"]), label: "新名字" }] });
    assert.equal(renamed.pins.find((item) => item.id === "p1").label, "新名字");
  });

  test("同号不同父卡的图钉换过号以后，再回来的包还认得出是它", () => {
    const base = sample().tree;
    const under = (parentId, ids) => ({ pins: [...base.pins, pin("n1", "a", ids, after(parentId))], switches: [] });
    const both = mergeTree(mergeTree(base, under("a5", ["x"])), under("a4", ["y"]));
    const again = mergeTree(both, under("a4", ["y", "z"]));
    assert.deepEqual(again.pins.filter((item) => item.id.startsWith("n1")).map((item) => [item.id, item.parent.cardId, item.cardIds]),
      [["n1", "a5", ["x"]], ["n1~2", "a4", ["y", "z"]]]);
  });

  test("回包把人挪到了别的图钉：以回包为准，同一个人不会出现两次", () => {
    const merged = mergeTree(sample().tree, { pins: [pin("z", "a", ["a3", "a4"], after("a1"))] });
    const ids = merged.pins.flatMap((item) => item.cardIds);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(layoutOf(merged).z, ["a3", "a4"]);
    assert.equal(layoutOf(merged).p2, undefined, "空了的图钉不留着");
  });
});

describe("走一遍：经历卡", () => {
  test("底部只有年份、原话已核对、看原回答；五年以上提醒", () => {
    const model = buildModel(sample());
    const foot = (data) => byClass(parse(voiceHtml(model, data, { now: 2026 })), "voice-foot")[0].children.map(text);
    assert.deepEqual(foot(model.cards.get("a1")), ["更新于 2024 年", "原话已核对", "看原回答"]);
    assert.equal(foot({ ...model.cards.get("a1"), year: 2020 })[0], "更新于 2020 年，情况可能变了");
  });

  test("换过路的人名字旁写出从哪条换到哪条", () => {
    const journey = sample();
    journey.cards[0].transition = { from: "b", to: "a", summary: "回来读博。" };
    journey.tree.switches = [{ cardId: "a1" }];
    const { page } = render(journey, newWalkView());
    assert.equal(text(byClass(article(page, "a1"), "voice-trans")[0]), "中途换了路：去工作 → 读博");
    assert.equal(byClass(article(page, "a2"), "voice-trans").length, 0);
  });

  test("旁白原样上屏并标明是 AI 写的", () => {
    const journey = sample();
    journey.stages[0].narration = "很长的旁白。".repeat(30);
    const bubble = byClass(render(journey, newWalkView()).page, "bubble")[0];
    assert.equal(text(bubble), `${journey.stages[0].narration}看山的旁白，由 AI 写成`);
  });
});

describe("走一遍：在意什么", () => {
  test("命中的卡亮起、划出那一句，其他变淡；另一条路提到同一件事才给对照", () => {
    const journey = sample();
    journey.cards.find((item) => item.id === "a1").concerns = [{ key: "advisor", quote: "a1 又说了一句。" }];
    const view = newWalkView();
    view.concernsOn.add("advisor");
    const { page } = render(journey, view);
    assert.ok(classes(article(page, "a1")).includes("lit"));
    assert.ok(classes(article(page, "a2")).includes("dim"));
    assert.equal(text(byClass(article(page, "a1"), "m-concern").find((node) => node.tag === "mark")), "a1 又说了一句。");
    assert.equal(buttons(stopOf(page, "a1"), "data-compare").length, 1);
    assert.equal(buttons(stopOf(page, "a2"), "data-compare").length, 0);
    journey.cards.find((item) => item.id === "b1").concerns = [];
    assert.equal(buttons(render(journey, view).page, "data-compare").length, 0);
  });

  test("藏在支路里的人记在它挂着的卡上，点过去就把支路开到那个人", () => {
    const journey = sample();
    const model = buildModel(journey);
    const view = newWalkView();
    view.concernsOn.add("advisor");
    let { page } = render(journey, view);
    let prompt = byClass(stopOf(page, "a1"), "next-hidden")[0];
    assert.equal(text(prompt), "支路里还有 2 个提到「导师」的人");
    const target = prompt.attrs["data-goto"];
    showCard(view, model, target);
    ({ page } = render(journey, view));
    assert.ok(cardsOn(page).includes(target));
    // 另一个藏在同层另一个人下面，提示跟着挪到离它最近的那张卡上
    const other = target === "a5" ? "a4" : "a3";
    assert.equal(text(byClass(stopOf(page, other), "next-hidden")[0]), "支路里还有 1 个提到「导师」的人");
    assert.equal(byClass(stopOf(page, "a1"), "next-hidden").length, 0);
    view.concernsOn.clear();
    assert.equal(hiddenLit(model, view).size, 0);
  });

  test("追问回答只打开能点亮人的开关；打开开关不自动展开支路", () => {
    const journey = sample();
    journey.concerns.push({ key: "city", label: "城市" });
    const model = buildModel(journey);
    assert.deepEqual(concernsFromAnswers(model, ["导师", "城市", ""]), ["advisor"]);
    const view = newWalkView();
    concernsFromAnswers(model, ["导师"]).forEach((key) => view.concernsOn.add(key));
    assert.deepEqual(view.open, { a: null, b: null });
  });
});

describe("走一遍：你写的那一段和小地图", () => {
  const mine = (extra) => ({ id: "m1", path: "a", paragraphs: ["我自己的后来。"], publishHref: "", ...extra });

  test("从某个人那里进来写的，长在那张卡下面（支路里就开到那里），中间隔一块路牌", () => {
    const journey = sample();
    const view = newWalkView();
    const model = buildModel(journey, [mine({ afterCardId: "a5", pinId: "p5" })]);
    showCard(view, model, "a5");
    const { page } = render(journey, view, { userNodes: [mine({ afterCardId: "a5", pinId: "p5" })] });
    const stop = byClass(page, "mine-stop")[0];
    const siblings = stop.parent.children.filter((child) => child.tag);
    assert.equal(siblings[siblings.indexOf(stop) - 1], stopOf(page, "a5"));
    assert.equal(byClass(stop, "mine-sign").length, 1);
    assert.equal(text(byClass(stop, "mine-stamp")[0]), "你");
  });

  test("从空白卡进来写的，顶掉那张空白卡", () => {
    const journey = sample();
    const { page } = render(journey, newWalkView(), { userNodes: [mine({ path: "b", afterCardId: null, stage: 1, pinId: "q1" })] });
    const second = all(page, (node) => node.attrs.id === "stage-1")[0];
    assert.equal(byClass(second, "gap-card").length, 0);
    assert.equal(byClass(second, "mine").length, 1);
  });

  test("小地图画着整棵树，只有走过和展开过的部分上色；开一条支路对应部分亮起", () => {
    const journey = sample();
    const model = buildModel(journey);
    const view = newWalkView();
    const marks = (reached) => {
      const svg = parse(miniMapSvg(model, journey, view, reached));
      const dots = byClass(svg, "mm-dot");
      return { all: dots.map((dot) => dot.attrs["data-mm"]).sort(), on: dots.filter((dot) => classes(dot).includes("on")).map((dot) => dot.attrs["data-mm"]).sort() };
    };
    assert.deepEqual(marks(new Set()).all, ["a1", "a2", "a3", "a4", "a5", "a6", "a7", "b1", "b2"]);
    assert.deepEqual(marks(new Set()).on, []);
    assert.deepEqual(marks(new Set(["a2"])).on, ["a2"]);
    openLater(view, model, "a1");
    assert.deepEqual(marks(new Set(["a2"])).on, ["a2", "a3", "a4"]);
    // 页面排过一次以后收起来，小地图上仍然算看过
    render(journey, view);
    closeLater(view, model, "a1");
    assert.deepEqual(cardsOn(render(journey, view).page), ["a2", "a1", "b1", "b2"]);
    assert.deepEqual(marks(new Set(["a2"])).on, ["a2", "a3", "a4"]);
  });
});

describe("路尽头", () => {
  const ended = (journey) => parse(roadEndHtml(buildModel(journey), journey, 2026));

  test("没读到后来的人：每条路一句大白话，数目对得上，入口只放一处", () => {
    const journey = sample();
    const block = byClass(ended(journey), "sample-later")[0];
    const rows = all(block, (node) => node.tag === "li").map(text);
    assert.deepEqual(rows, [
      "读博：其中 2 位的回答我们只拿到一小段，没读到他们的后来。",
      "去工作：其中 1 位的回答我们只拿到一小段，没读到他们的后来。"
    ]);
    assert.doesNotMatch(text(block), /摘要|核对|没说/);
    assert.equal(buttons(byClass(ended(journey), "sample")[0], "data-contribute-other").length, 1);
    assert.equal(byClass(ended(journey), "sample-mine").length, 1);
    // 有一条路都读到了后来：那一条不写；两条都有：整块不放，也没有入口
    journey.cards.filter((item) => item.path === "b").forEach((item) => { item.later = { quote: "有后来。" }; });
    assert.deepEqual(all(byClass(ended(journey), "sample-later")[0], (node) => node.tag === "li").map(text),
      ["读博：其中 2 位的回答我们只拿到一小段，没读到他们的后来。"]);
    journey.cards.forEach((item) => { item.later = { quote: "有后来。" }; });
    const none = ended(journey);
    assert.equal(byClass(none, "sample-later").length, 0);
    assert.equal(byClass(none, "sample-mine").length, 0);
  });

  test("有人后悔吗：标明由 AI 写成、不加引号，依据点得到人；没有依据的不放", () => {
    const journey = sample();
    journey.map.regrets = [
      { path: "a", text: "有人后悔没早点看导师。", from: ["a5"] },
      { path: "b", text: "这条没有依据。", from: ["nobody"] }
    ];
    const block = byClass(ended(journey), "end-regrets")[0];
    assert.match(text(block), /由 AI 写成/);
    assert.doesNotMatch(text(block), /[“”「」]|这条没有依据/);
    assert.deepEqual(buttons(block, "data-goto").map((node) => node.attrs["data-goto"]), ["a5"]);
    assert.equal(all(block, (node) => node.tag === "blockquote").length, 0);
    journey.map.regrets = [];
    assert.equal(byClass(ended(journey), "end-regrets").length, 0);
  });

  test("换了路的人：路名、AI 整理的一句、依据的人；整句原话有才放", () => {
    const journey = sample();
    journey.cards[0].transition = { from: "b", to: "a", summary: "从公司回来读博。" };
    journey.cards[1].transition = { from: "a", to: "b", summary: "读着读着去工作了。", evidence: "我决定不读了，去上班。" };
    journey.tree.switches = [{ cardId: "a1" }, { cardId: "a2" }];
    const items = all(byClass(ended(journey), "end-turns")[0], (node) => node.tag === "li");
    assert.equal(items.length, 2);
    assert.match(text(items[0]), /去工作.*读博.*从公司回来读博。由 AI 从原文中整理/s);
    assert.deepEqual(buttons(items[0], "data-goto").map((node) => node.attrs["data-goto"]), ["a1"]);
    assert.equal(all(items[0], (node) => node.tag === "blockquote").length, 0);
    assert.equal(text(all(items[1], (node) => node.tag === "blockquote")[0]), "我决定不读了，去上班。");
  });

  test("换路两头的原话都放：标“换路前”“换到”，一样的只放一次，两头都没有才放整段", () => {
    const shown = (transition) => {
      const journey = sample();
      journey.cards[0].transition = { from: "b", to: "a", summary: "回来读博。", ...transition };
      journey.tree.switches = [{ cardId: "a1" }];
      return all(byClass(ended(journey), "end-turns")[0], (node) => node.tag === "figure").map((figure) => {
        assert.equal(byClass(figure, "voice-foot").length, 1, "每段原话都要带出处");
        const part = (tag) => all(figure, (node) => node.tag === tag).map(text).join("");
        return [part("figcaption"), part("blockquote")];
      });
    };
    const both = { from_evidence: "在公司做了两年。", to_evidence: "后来回来读博。" };
    // 整段超长时后端只给两头
    assert.deepEqual(shown({ ...both, evidence: null }), [["换路前", "在公司做了两年。"], ["换到", "后来回来读博。"]]);
    assert.deepEqual(shown({ ...both, evidence: "整段话。" }), [["换路前", "在公司做了两年。"], ["换到", "后来回来读博。"]]);
    assert.deepEqual(shown({ from_evidence: "我辞职回来读博。", to_evidence: "我辞职回来读博。" }), [["换路前、换到", "我辞职回来读博。"]]);
    assert.deepEqual(shown({ from_evidence: null, to_evidence: "后来回来读博。", evidence: "整段话。" }), [["换到", "后来回来读博。"]]);
    assert.deepEqual(shown({ from_evidence: null, to_evidence: null, evidence: "整段话。" }), [["", "整段话。"]]);
    assert.deepEqual(shown({ from_evidence: null, to_evidence: null, evidence: null }), []);
  });

  test("吸顶的两条路名只管到路走完，不盖住路尽头", () => {
    const { page } = render(sample(), newWalkView());
    const road = byClass(page, "walk-road")[0];
    for (const name of ["trailheads", "path-tabs", "journey"]) assert.equal(byClass(road, name).length, 1, name);
    assert.equal(byClass(road, "road-end").length, 0);
    assert.equal(byClass(page, "road-end").length, 1);
  });

  test("顺序是样本说明、后悔、换路，再是问看山和圆桌的位置，最后是轮到你", () => {
    const journey = sample();
    journey.map.regrets = [{ path: "a", text: "有人后悔。", from: ["a1"] }];
    journey.cards[0].transition = { from: "b", to: "a", summary: "回来读博。" };
    journey.tree.switches = [{ cardId: "a1" }];
    const section = byClass(ended(journey), "road-end")[0];
    const kids = (node) => node.children.filter((child) => child.tag).map((child) => classes(child)[0]);
    assert.deepEqual(kids(section), ["road-facts", "end-talk", "end-cta"]);
    assert.deepEqual(kids(byClass(section, "road-facts")[0]), ["sample", "end-regrets", "end-turns"]);
    // 问看山和圆桌的内容是页面挂上去之后才有的，数据变了重画前三块时不会碰它们
    assert.equal(byClass(section, "end-talk")[0].children.length, 0);
    assert.match(text(byClass(section, "sample")[0]), /一共 9 段知乎经历：读博 7 段，去工作 2 段/);
  });
});

// 多一个或少一个花括号，浏览器会把紧跟着的整段样式丢掉（减少动态效果那段就这么失效过）
test("样式表花括号成对，“减少动态效果”那段在最外层", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "").replace(/url\("[^"]*"\)/g, "url()");
  let depth = 0;
  let calmDepth = -1;
  for (const match of css.matchAll(/@media \(prefers-reduced-motion: reduce\)|[{}]/g)) {
    if (match[0] === "{") depth += 1;
    else if (match[0] === "}") assert.ok((depth -= 1) >= 0, "多了一个右花括号");
    else calmDepth = depth;
  }
  assert.equal(depth, 0, "有花括号没关上");
  assert.equal(calmDepth, 0);
});
