import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { buildModel, concernsFromAnswers, crossings, edgeCurve, layoutTree, otherRoadMatches } from "./tree.js";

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

const full = (data, width = 1200) => layoutTree(buildModel(data), {}, { width });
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
    for (const width of [940, 1200]) {
      const layout = full(journey(), width);
      const solid = layout.edges.filter((edge) => edge.kind === "later");
      assert.equal(solid.length, 4);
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

describe("画布跟着支路走", () => {
  // 两条路各连开六层支路
  const deep = () => {
    const data = journey();
    for (const path of ["a", "b"]) {
      let parent = path === "a" ? "a4" : "b1";
      for (let level = 1; level <= 6; level += 1) {
        const id = `${path}-deep${level}`;
        data.cards.push(withLater(id, path));
        data.tree.pins.push(pin(`pin-${id}`, path, [id], after(parent)));
        parent = id;
      }
    }
    return data;
  };

  test("支路层数多了，画布跟着放宽，每个点都画在里面", () => {
    for (const width of [940, 1480]) {
      const layout = full(deep(), width);
      for (const node of layout.nodes) {
        assert.ok(node.x >= layout.left + 19 && node.x <= layout.left + layout.width - 19,
          `宽 ${width}：${node.key} 在 ${node.x}，画布是 ${layout.left} 到 ${layout.left + layout.width}`);
      }
      assert.equal(layout.center, width / 2, "两条路分开的地方不跟着挪");
    }
    assert.ok(full(deep(), 940).left < 0, "前提：这棵树在 940 宽里确实长出了左边界");
  });

  test("本来就放得下的图，画布不变", () => {
    const layout = full(journey(), 1200);
    assert.deepEqual([layout.left, layout.width], [0, 1200]);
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
    for (const width of [940, 1084, 1216, 1480]) {
      const layout = layoutTree(model, {}, { width });
      assert.equal(layout.edges.filter((edge) => edge.kind === "switch").length, 4);
      check(layout, ["trail", "link", "switch"], `宽 ${width}`);
      const pins = layout.nodes.filter((node) => node.type === "pin");
      for (const marker of layout.nodes.filter((node) => node.type === "switch")) {
        const covered = pins.filter((p) => Math.hypot(p.x - marker.x, p.y - 18 - marker.y) < 18);
        assert.deepEqual(covered.map((p) => p.key), [], `宽 ${width} ${marker.key} 压在图钉上`);
      }
    }
  });

  test("另外两个路口（按阶段分组、没有后来）整张展开也干净", async () => {
    const [{ applyStageFallback }, { loadPrepared }, { stageNames, undatedStageName }] = await Promise.all([
      import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/presets.js")
    ]);
    const { prepared } = await loadPrepared();
    for (const id of ["city", "exam"]) {
      const model = buildModel(applyStageFallback(prepared.get(id), stageNames, undatedStageName));
      for (const width of [940, 1084, 1480]) {
        const layout = layoutTree(model, {}, { width });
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
    for (const width of [940, 1084, 1480]) {
      const layout = layoutTree(model, {}, { width });
      assert.ok(layout.edges.some((edge) => edge.spine), "应该排到了第二行");
      check(layout, ["trail", "link"], `宽 ${width}`);
    }
  });
});

describe("整张图上的空心芽", () => {
  test("原文没后来就是空心芽，找过没人也是空心芽，两种原因分开", () => {
    const data = journey();
    data.cards.find((item) => item.id === "b1").laterSearch = "none";
    const layout = full(data);
    const buds = Object.fromEntries(layout.nodes.filter((node) => node.type === "bud").map((node) => [node.cardId, node.reason]));
    assert.deepEqual(buds, { a2: "no-later", b2: "no-later", b1: "none-found" });
    assert.ok(!keys(layout).includes("later:a2"), "没有后来的人不能长出后来");
    assert.ok(keys(layout).includes("later:a4") && !keys(layout).includes("bud:a4"), "还没往下找过的不结芽");
  });

  test("某条路一个人都没有时，主干上只有一个空心芽", () => {
    const data = journey();
    data.cards = data.cards.filter((item) => item.path === "a");
    data.tree.pins = data.tree.pins.filter((item) => item.path === "a");
    const layout = full(data);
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

  test("整张图上深层的人亮起时，通向他的每一段路都加粗，别的人变淡", () => {
    const layout = layoutTree(buildModel(data()), { concernsOn: new Set(["money"]) }, { width: 1200 });
    const bold = layout.edges.filter((edge) => edge.lit).map((edge) => edge.key);
    for (const key of ["trail:a1", "later:a1", "link:p2", "trail:a3"]) assert.ok(bold.includes(key), `${key} 应加粗`);
    const person = (id) => layout.nodes.find((node) => node.key === `person:${id}`);
    assert.equal(person("a3").lit, true);
    assert.equal(person("a1").lit, false);
    assert.equal(person("a1").dim, true);
  });
});

describe("追问回答对应的开关", () => {
  test("回答只打开对得上、且能点亮人的开关；按开关名或显示名对", () => {
    const data = journey();
    data.cards.find((item) => item.id === "a3").concerns = [{ key: "money", quote: "钱。" }];
    data.cards.find((item) => item.id === "b1").concerns = [{ key: "advisor", quote: "导师。" }];
    data.concerns = [{ key: "money", label: "钱" }, { key: "advisor", label: "导师" }, { key: "怕后悔", label: "怕后悔" }];
    const model = buildModel(data);
    assert.deepEqual(concernsFromAnswers(model, ["钱", "怕后悔", null, "说不清"]), ["money"]);
    assert.deepEqual(concernsFromAnswers(model, ["advisor"]), ["advisor"]);
    assert.deepEqual(concernsFromAnswers(model, ["怕后悔"]), [], "没人提到的开关打不开");
  });
});

describe("改道记号", () => {
  test("挤在一起的记号错开，记号本身不重合", async () => {
    const [{ applyStageFallback }, { loadPrepared }, { stageNames, undatedStageName }] = await Promise.all([
      import("../scripts/dev/tree-spec-phd.mjs"), import("../server/prepared.js"), import("../server/presets.js")
    ]);
    const { prepared } = await loadPrepared();
    const models = [await phdModel(), ...["city", "exam"].map((id) => buildModel(applyStageFallback(prepared.get(id), stageNames, undatedStageName)))];
    let seen = 0;
    for (const model of models) {
      for (const width of [940, 1084, 1480]) {
        const markers = layoutTree(model, {}, { width }).nodes.filter((node) => node.type === "switch");
        seen += markers.length;
        for (const [i, one] of markers.entries()) {
          for (const two of markers.slice(i + 1)) {
            const apart = one.path !== two.path || Math.abs(one.x - two.x) >= 16 || Math.abs(one.y - two.y) >= 16;
            assert.ok(apart, `${one.key} 和 ${two.key} 叠在一起`);
          }
        }
      }
    }
    assert.ok(seen > 12);
  });
});
