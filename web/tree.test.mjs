import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { personHtml } from "./cards.js";
import {
  buildModel, concernsFromAnswers, crossings, edgeCurve, growFromLater, layoutTree, newView, otherRoadMatches, reveal,
  togglePin, turnOnConcern
} from "./tree.js";

const card = (id, path, extra = {}) => ({
  id, path, author: id, text: `${id} 的整段原话。`, event: { quote: `${id} 碰上的事。` }, later: null, concerns: [], ...extra
});
const withLater = (id, path, extra) => card(id, path, { later: { quote: `${id} 后来的事。` }, ...extra });
const pin = (id, path, cardIds, parent = { type: "trunk" }) => ({ id, path, label: id, labelByAI: true, parent, cardIds });
const after = (cardId) => ({ type: "later", cardId });

// 三层：p1(a1,a2) → a1 的后来 → p2(a3) → a3 的后来 → p3(a4)
const journey = () => ({
  paths: { a: { name: "读博" }, b: { name: "去工作" } },
  concerns: [{ key: "money", label: "钱" }, { key: "advisor", label: "导师" }],
  cards: [
    withLater("a1", "a"), card("a2", "a"), withLater("a3", "a"), withLater("a4", "a"),
    withLater("b1", "b"), card("b2", "b")
  ],
  tree: {
    pins: [
      pin("p1", "a", ["a1", "a2"]), pin("p2", "a", ["a3"], after("a1")), pin("p3", "a", ["a4"], after("a3")),
      pin("q1", "b", ["b1", "b2"])
    ],
    switches: []
  }
});

const full = (data, options = {}) => layoutTree(buildModel(data), newView(), { width: 1200, expandAll: true, ...options });
const keys = (layout) => layout.nodes.map((node) => node.key);

// 离线预览用的读博样例（真原话，启动时逐句核对）
async function phdModel() {
  const [{ applyPhdFixture }, { loadPrepared }, { plainExcerpt }, { readFileSync }] = await Promise.all([
    import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/verify.js"), import("node:fs")
  ]);
  const cache = JSON.parse(readFileSync(new URL("../cache/crossroads/phd.json", import.meta.url), "utf8"));
  const excerpts = new Map(cache.sources.map((s) => [String(s.Url).split("?")[0], plainExcerpt(s.ContentText)]));
  const { prepared } = await loadPrepared();
  return buildModel(applyPhdFixture(prepared.get("phd"), excerpts));
}

describe("画线规矩", () => {
  test("实线只连同一张卡的 event → later；换人只能经过图钉", () => {
    for (const options of [{}, { width: 343, side: "a" }]) {
      const layout = full(journey(), options);
      const solid = layout.edges.filter((edge) => edge.kind === "later");
      assert.equal(solid.length, options.side ? 3 : 4);
      for (const edge of solid) {
        const id = edge.from.replace("person:", "");
        assert.equal(edge.from, `person:${id}`);
        assert.equal(edge.to, `later:${id}`);
      }
      for (const edge of layout.edges) {
        if (edge.kind === "trail") assert.match(edge.from, /^pin:/);
        if (edge.kind === "link") {
          assert.match(edge.from, /^later:/);
          assert.match(edge.to, /^pin:/);
        }
        const cardToCard = /^(person|later):/.test(edge.from) && /^(person|later):/.test(edge.to);
        if (cardToCard) assert.equal(edge.from.split(":")[1], edge.to.split(":")[1], `${edge.key} 连了两个人`);
      }
    }
  });

  test("进门只有主干上的图钉，人要点开才长出来", () => {
    const layout = layoutTree(buildModel(journey()), newView(), { width: 1200 });
    assert.deepEqual(keys(layout), ["pin:p1", "pin:q1"]);
    assert.equal(layout.edges.length, 0);
  });

  test("不合约定的树一条关系都不画", () => {
    const data = journey();
    data.tree.pins = [
      pin("good", "a", ["a1", "b1", "missing"]),            // b1 跨路，missing 不存在
      pin("again", "a", ["a1", "a2"]),                       // a1 已经放过
      pin("no-later", "a", ["a3"], after("a2")),             // 父卡没有后来
      pin("self", "a", ["a1", "a4"], after("a1")),           // 子图钉里混进父卡
      pin("cross", "b", ["b2"], after("a1")),                // 父卡在另一条路
      pin("odd", "b", ["b1"], { type: "card", cardId: "a1" })
    ];
    const model = buildModel(data);
    assert.deepEqual(model.pins.get("good").cardIds, ["a1"]);
    assert.deepEqual(model.pins.get("again").cardIds, ["a2"]);
    assert.deepEqual(model.pins.get("self").cardIds, ["a4"]);
    assert.deepEqual([...model.pins.keys()].sort(), ["again", "good", "self"]);
  });

  test("没有“这一步”原话的卡不上图，更不会从它身上画出实线", () => {
    const data = journey();
    delete data.cards.find((item) => item.id === "a1").event;
    const layout = full(data);
    assert.ok(!keys(layout).includes("person:a1"));
    assert.ok(!layout.edges.some((edge) => edge.key === "later:a1"));
    assert.ok(!keys(layout).includes("pin:p2"), "接在它后面的那层也失去了凭据");
  });

  test("成环的图钉挂不到主干上，不画也不会死循环", () => {
    const data = journey();
    data.tree.pins = [pin("x", "a", ["a1"], after("a3")), pin("y", "a", ["a3"], after("a1")), pin("p", "a", ["a2"])];
    assert.deepEqual([...buildModel(data).pins.keys()], ["p"]);
  });

  test("改道只画 tree.switches 里列出、且两头说得清的那些", () => {
    const data = journey();
    data.cards.find((item) => item.id === "b1").transition = { from: "a", to: "b" };
    data.cards.find((item) => item.id === "b2").transition = { from: "b", to: "b" };
    data.cards.find((item) => item.id === "a2").transition = { from: "b", to: "a" }; // 没列进 switches
    data.tree.switches = [{ cardId: "b1" }, { cardId: "b2" }, { cardId: "a1" }, { cardId: "nope" }];
    const layout = full(data);
    const turns = layout.edges.filter((edge) => edge.kind === "switch");
    assert.deepEqual(turns.map((edge) => [edge.from, edge.to]), [["switch:b1", "person:b1"]]);
    assert.equal(layout.nodes.find((node) => node.key === "switch:b1").path, "a", "起点落在另一条路上");
  });
});

describe("线不能从别人身上穿过去", () => {
  // 穿过别人的点，看起来就像两个人连成了一个人
  const check = (layout, kinds, label, targets = layout.nodes) => {
    const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
    for (const edge of layout.edges.filter((item) => kinds.includes(item.kind))) {
      const curves = edgeCurve(edge, layout.anchors.get(edge.from), layout.anchors.get(edge.to));
      const own = [byKey.get(edge.from), byKey.get(edge.to)].filter(Boolean);
      assert.equal(crossings(curves, targets, own), 0, `${label} ${edge.key} 穿过了别人的点`);
    }
  };

  test("读博样例整张展开：支线、接线和四条改道线都干净", async () => {
    const model = await phdModel();
    for (const width of [1084, 1216, 1480]) {
      const layout = layoutTree(model, newView(), { width, expandAll: true });
      assert.equal(layout.edges.filter((edge) => edge.kind === "switch").length, 4);
      check(layout, ["trail", "link", "switch"], `宽 ${width}`);
      const pins = layout.nodes.filter((node) => node.type === "pin");
      for (const marker of layout.nodes.filter((node) => node.type === "switch")) {
        const covered = pins.filter((p) => Math.hypot(p.x - marker.x, p.y - 18 - marker.y) < 18);
        assert.deepEqual(covered.map((p) => p.key), [], `宽 ${width} ${marker.key} 压在图钉上`);
      }
    }
    for (const side of ["a", "b"]) {
      check(layoutTree(model, newView(), { width: 343, side, expandAll: true }), ["trail", "link"], `手机 ${side}`);
    }
  });

  test("另外两个路口（按阶段分组、没有后来）整张展开也干净", async () => {
    const [{ applyStageFallback }, { loadPrepared }, { stageNames, undatedStageName }] = await Promise.all([
      import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/presets.js")
    ]);
    const { prepared } = await loadPrepared();
    for (const id of ["city", "exam"]) {
      const model = buildModel(applyStageFallback(prepared.get(id), stageNames, undatedStageName));
      for (const width of [1084, 1480]) {
        const layout = layoutTree(model, newView(), { width, expandAll: true });
        check(layout, ["trail", "link"], `${id} 宽 ${width}`);
        // 这两张图改道多、挤，改道线允许蹭到别的图钉，但绝不许穿过别人
        check(layout, ["switch"], `${id} 宽 ${width}`, layout.nodes.filter((node) => node.type !== "pin"));
      }
    }
  });

  test("一个图钉下人多到排几行、行里还有人往下长，也不穿过别人", () => {
    const ids = Array.from({ length: 11 }, (_, i) => `n${i}`);
    const growing = new Set(["n1", "n4", "n9"]);
    const data = {
      paths: { a: { name: "读博" }, b: { name: "去工作" } }, concerns: [],
      cards: [
        ...ids.map((id, i) => (growing.has(id) || i % 2 ? withLater : card)(id, "a")),
        ...["c0", "c1", "c2", "c3", "c4", "d0", "e0", "e1"].map((id, i) => (i % 2 ? card : withLater)(id, "a"))
      ],
      tree: {
        pins: [
          pin("big", "a", ids),
          pin("child-1", "a", ["c0", "c1", "c2", "c3", "c4"], after("n1")),
          pin("child-4", "a", ["d0"], after("n4")),
          pin("child-9", "a", ["e0", "e1"], after("n9"))
        ],
        switches: []
      }
    };
    const model = buildModel(data);
    for (const options of [{ width: 1084 }, { width: 1480 }, { width: 343, side: "a" }]) {
      const layout = layoutTree(model, newView(), { ...options, expandAll: true });
      assert.ok(layout.edges.some((edge) => edge.spine), "应该排到了第二行");
      check(layout, ["trail", "link"], `宽 ${options.width}`);
    }
  });
});

describe("后来呢与空心芽", () => {
  const open = (data) => {
    const view = newView();
    view.openPins.add("p1");
    view.openPins.add("q1");
    return { view, model: buildModel(data) };
  };

  test("原文没后来就是空心芽，找过没人也是空心芽，两种原因分开", () => {
    const data = journey();
    data.cards.find((item) => item.id === "b1").laterSearch = "none";
    const { view, model } = open(data);
    const layout = layoutTree(model, view, { width: 1200 });
    const buds = Object.fromEntries(layout.nodes.filter((node) => node.type === "bud").map((node) => [node.cardId, node.reason]));
    assert.deepEqual(buds, { a2: "no-later", b2: "no-later", b1: "none-found" });
    assert.ok(!keys(layout).includes("later:a2"), "没有后来的人不能长出后来");
    assert.ok(keys(layout).includes("chip:a1"));
    assert.ok(!keys(layout).includes("chip:b1"));
  });

  test("提前挖好的层直接展开；走到最前沿时返回 false，让调用方去现场找", () => {
    const { view, model } = open(journey());
    assert.equal(growFromLater(view, model, "a1"), true);
    assert.ok(keys(layoutTree(model, view, { width: 1200 })).includes("person:a3"));
    const before = JSON.stringify([...view.openLaters, ...view.openPins]);
    assert.equal(growFromLater(view, model, "b1"), false);
    assert.equal(JSON.stringify([...view.openLaters, ...view.openPins]), before);
  });

  test("某条路一个人都没有时，主干上只有一个空心芽", () => {
    const data = journey();
    data.cards = data.cards.filter((item) => item.path === "a");
    data.tree.pins = data.tree.pins.filter((item) => item.path === "a");
    const layout = layoutTree(buildModel(data), newView(), { width: 1200 });
    assert.equal(layout.trunks.find((trunk) => trunk.path === "b").empty, true);
    assert.ok(keys(layout).includes("bud:trunk-b"));
  });
});

describe("在意什么与另一条路", () => {
  const hit = (key) => ({ concerns: [{ key, quote: "提到这件事的一句。" }] });
  const data = () => {
    const value = journey();
    Object.assign(value.cards.find((item) => item.id === "a3"), hit("money"));
    Object.assign(value.cards.find((item) => item.id === "a2"), hit("money"));
    Object.assign(value.cards.find((item) => item.id === "b1"), hit("money"));
    Object.assign(value.cards.find((item) => item.id === "b2"), hit("advisor"));
    return value;
  };

  test("没有任何一张卡会亮的开关不显示", () => {
    const value = data();
    value.concerns.push({ key: "regret", label: "怕后悔" }, { key: "fit", label: "怕不适合" });
    value.cards.find((item) => item.id === "a1").concerns = [{ key: "fit" }]; // 有 key 没原话，不算
    assert.deepEqual(buildModel(value).concerns.map((item) => item.key), ["money", "advisor"]);
  });

  test("只配另一条路上提到同一件事的人", () => {
    const model = buildModel(data());
    assert.deepEqual(otherRoadMatches(model, "a2").map((item) => item.cardId), ["b1"]);
    assert.deepEqual(otherRoadMatches(model, "b1").map((item) => item.cardId).sort(), ["a2", "a3"]);
    assert.deepEqual(otherRoadMatches(model, "b2"), [], "另一条路没人提到导师");
    assert.deepEqual(otherRoadMatches(model, "a1"), [], "没提任何事的人没有对照");
  });

  test("深层的人亮起时，通向他的每一段路都加粗，别的人变淡", () => {
    const model = buildModel(data());
    const view = newView();
    view.concernsOn.add("money");
    reveal(view, model, "a3");
    const layout = layoutTree(model, view, { width: 1200 });
    const bold = layout.edges.filter((edge) => edge.lit).map((edge) => edge.key);
    for (const key of ["trail:a1", "later:a1", "link:p2", "trail:a3"]) assert.ok(bold.includes(key), `${key} 应加粗`);
    const person = (id) => layout.nodes.find((node) => node.key === `person:${id}`);
    assert.equal(person("a3").lit, true);
    assert.equal(person("a1").lit, false);
    assert.equal(person("a1").dim, true);
  });
});

describe("再找几个", () => {
  const moreNodes = (model, view, options = { width: 1200 }) =>
    layoutTree(model, view, options).nodes.filter((node) => node.type === "more");

  test("同一时间最多一个，只在最近点开的图钉上，用点线连着它", () => {
    const model = buildModel(journey());
    const view = newView();
    assert.equal(moreNodes(model, view).length, 0);
    togglePin(view, "p1");
    togglePin(view, "q1");
    assert.deepEqual(moreNodes(model, view).map((node) => node.pinId), ["q1"]);
    growFromLater(view, model, "a1");
    growFromLater(view, model, "a3");
    const layout = layoutTree(model, view, { width: 1200 });
    assert.deepEqual(layout.nodes.filter((node) => node.type === "more").map((node) => node.pinId), ["p3"]);
    assert.deepEqual(layout.edges.filter((edge) => edge.kind === "more").map((edge) => [edge.from, edge.to]), [["pin:p3", "more:p3"]]);
    togglePin(view, "p3");
    assert.equal(moreNodes(model, view).length, 0, "收起最近点开的图钉后不再挪到别处");
  });

  test("开关自动展开的图钉不算“点开”，不冒出按钮", () => {
    const value = journey();
    value.cards.find((item) => item.id === "a3").concerns = [{ key: "money", quote: "钱。" }];
    const model = buildModel(value);
    const view = newView();
    turnOnConcern(view, model, "money");
    assert.ok(view.openPins.has("p2"));
    assert.equal(moreNodes(model, view).length, 0);
  });

  test("读博样例：轮流点开每个图钉，那根点线都不穿过别人", async () => {
    const model = await phdModel();
    let seen = 0;
    for (const pinId of model.pins.keys()) {
      for (const options of [{ width: 1084 }, { width: 343, side: model.pins.get(pinId).path }]) {
        const view = newView();
        for (const id of model.pins.keys()) view.openPins.add(id);
        for (const cardId of model.childPins.keys()) view.openLaters.add(cardId);
        view.lastPin = pinId;
        const layout = layoutTree(model, view, options);
        const byKey = new Map(layout.nodes.map((node) => [node.key, node]));
        const lines = layout.edges.filter((edge) => edge.kind === "more");
        assert.ok(lines.length <= 1);
        for (const edge of lines) {
          seen++;
          const curves = edgeCurve(edge, layout.anchors.get(edge.from), layout.anchors.get(edge.to));
          assert.equal(crossings(curves, layout.nodes, [byKey.get(edge.from), byKey.get(edge.to)]), 0, `${pinId} 宽 ${options.width}`);
        }
      }
    }
    assert.ok(seen > 4);
  });
});

describe("开关打开以后", () => {
  const value = () => {
    const data = journey();
    data.cards.find((item) => item.id === "a3").concerns = [{ key: "money", quote: "钱。" }];
    data.cards.find((item) => item.id === "b1").concerns = [{ key: "advisor", quote: "导师。" }];
    return data;
  };

  test("暗下去的分支上，“后来呢”胶囊、空心芽和再找几个都跟着变淡，亮着的人不淡", () => {
    const model = buildModel(value());
    const view = newView();
    togglePin(view, "q1");
    turnOnConcern(view, model, "money");
    view.lastPin = "q1";
    const layout = layoutTree(model, view, { width: 1200 });
    const dim = (key) => Boolean(layout.nodes.find((node) => node.key === key).dim);
    assert.equal(dim("chip:b1"), true);
    assert.equal(dim("bud:b2"), true);
    assert.equal(dim("more:q1"), true);
    assert.equal(dim("bud:a2"), true);
    assert.equal(dim("person:a3"), false);
  });

  test("回答只打开对得上、且能点亮人的开关；按开关名或显示名对", () => {
    const data = value();
    data.concerns = [{ key: "money", label: "钱" }, { key: "advisor", label: "导师" }, { key: "怕后悔", label: "怕后悔" }];
    const model = buildModel(data);
    assert.deepEqual(concernsFromAnswers(model, ["钱", "怕后悔", null, "说不清"]), ["money"]);
    assert.deepEqual(concernsFromAnswers(model, ["advisor"]), ["advisor"]);
    assert.deepEqual(concernsFromAnswers(model, ["怕后悔"]), [], "没人提到的开关打不开");
  });
});

describe("改道记号", () => {
  test("挤在一起的记号只写一次“改道”，记号本身不重合", async () => {
    const [{ applyStageFallback }, { loadPrepared }, { stageNames, undatedStageName }] = await Promise.all([
      import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/presets.js")
    ]);
    const { prepared } = await loadPrepared();
    const models = [await phdModel(), ...["city", "exam"].map((id) => buildModel(applyStageFallback(prepared.get(id), stageNames, undatedStageName)))];
    let muted = 0;
    for (const model of models) {
      for (const options of [{ width: 1084 }, { width: 1480 }, { width: 343, side: "a" }, { width: 343, side: "b" }]) {
        const markers = layoutTree(model, newView(), { ...options, expandAll: true }).nodes.filter((node) => node.type === "switch");
        muted += markers.filter((node) => node.mute).length;
        for (const [i, one] of markers.entries()) {
          for (const two of markers.slice(i + 1)) {
            const near = (dx, dy) => one.path === two.path && Math.abs(one.x - two.x) < dx && Math.abs(one.y - two.y) < dy;
            assert.ok(!near(16, 16), `${one.key} 和 ${two.key} 叠在一起`);
            if (!one.mute && !two.mute) assert.ok(!near(44, 30), `${one.key} 和 ${two.key} 的字挤在一起`);
          }
        }
      }
    }
    assert.ok(muted > 0, "样例里本来就有挤在一起的记号");
  });
});

describe("经历卡", () => {
  const visible = (html) => html.replace(/<[^>]+>/g, "");
  const times = (text, quote) => text.split(quote).length - 1;
  const quotesOf = (item) => [item.event?.quote, item.later?.quote, ...(item.concerns ?? []).map((c) => c.quote)].filter(Boolean);
  const render = (model, id, contextOpen) =>
    visible(personHtml(model, id, { now: 2026, contextOpen, concernsOn: new Set(model.concerns.map((c) => c.key)) }));

  test("读博样例每张卡、开关全开、展开收起：同一句话只出现一次", async () => {
    const model = await phdModel();
    for (const [id, item] of model.cards) {
      for (const contextOpen of [false, true]) {
        const text = render(model, id, contextOpen);
        for (const quote of quotesOf(item)) {
          assert.equal(times(text, quote), 1, `${item.author} ${contextOpen ? "展开" : "收起"}：${quote.slice(0, 14)}`);
        }
      }
    }
  });

  test("提到的事落在这一步或后来里就地划线；互相包含只留长的那段；两个开关同一句只出一段", () => {
    const value = journey();
    Object.assign(value.cards[0], {
      event: { quote: "读到第三年我撑不住了。" },
      later: { quote: "后来我换了组。导师人很好。" },
      concerns: [{ key: "money", quote: "那阵子很缺钱。读到第三年我撑不住了。" }, { key: "advisor", quote: "导师人很好。" }],
      text: "读到第三年我撑不住了。后来我换了组。导师人很好。"
    });
    Object.assign(value.cards[1], {
      concerns: [{ key: "money", quote: "钱和导师都让人发愁。" }, { key: "advisor", quote: "钱和导师都让人发愁。" }]
    });
    const model = buildModel(value);
    const first = render(model, "a1", false);
    assert.equal(times(first, "读到第三年我撑不住了。"), 1);
    assert.equal(times(first, "导师人很好。"), 1);
    assert.ok(first.includes("划线处提到「导师」"));
    assert.ok(!first.includes("提到「导师」的这一句"), "在后来里的句子不再单独成段");
    const second = render(model, "a2", false);
    assert.equal(times(second, "钱和导师都让人发愁。"), 1);
    assert.ok(second.includes("提到「钱」「导师」的这一句"), "不在这一步和后来里的才单独显示");
  });

  test("长引文原样上屏；底部只有年份、原话已核对、看原回答", () => {
    const long = "我在第三年才发现这件事并没有想的那么简单，".repeat(12) + "最后还是走了。";
    const value = journey();
    Object.assign(value.cards[0], {
      event: { quote: long }, votes: 9876, year: 2019, url: "https://www.zhihu.com/answer/1",
      tags: ["导师"], transition: { from: "b", to: "a", summary: "AI 写的换路总结" }
    });
    const html = personHtml(buildModel(value), "a1", { now: 2026 });
    assert.ok(html.includes(long));
    assert.ok(!html.includes("…"));
    assert.ok(!html.includes("9876"));
    assert.ok(!html.includes("AI 写的换路总结"));
    const foot = /<footer class="pc-foot">(.*?)<\/footer>/.exec(html)[1];
    assert.equal((foot.match(/<(span|a)\b/g) ?? []).length, 3);
    assert.ok(foot.includes("情况可能变了"));
  });
});
