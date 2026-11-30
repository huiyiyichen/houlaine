import assert from "node:assert/strict";
import { test } from "node:test";
import { stageNames, undatedStageName } from "./presets.js";
import { attachExpansion, buildTree } from "./tree.js";

const a = { id: "answer-a", path: "a", stage: 1, later: { quote: "后来我换了导师。" } };
const b = { id: "answer-b", path: "a", stage: 1, later: { quote: "后来课题组解散了。" } };
const c = { id: "answer-c", path: "b", stage: 4, later: null, transition: { from: "a", to: "b" } };
const group = (cardIds, props = {}) => ({ label: "换导师", path: "a", cardIds, ...props });
const later = (card) => ({ type: "later", cardId: card.id });

test("主干、改道和两种扩展保留原树，后续图钉只能从指定父卡分出", () => {
  const base = buildTree({ cards: [a, c], origin: "preset" });
  assert.deepEqual(base, {
    pins: [
      { id: "pin-a-1", path: "a", label: stageNames[1], labelByAI: false, parent: { type: "trunk" }, cardIds: [a.id], origin: "preset" },
      { id: "pin-b-1", path: "b", label: undatedStageName, labelByAI: false, parent: { type: "trunk" }, cardIds: [c.id], origin: "preset" }
    ],
    switches: [{ cardId: c.id }]
  });

  const fromPin = { type: "pin", pinId: "pin-a-1" };
  assert.deepEqual(attachExpansion(base, fromPin, [a, b, c]), {
    ...base, pins: [{ ...base.pins[0], cardIds: [a.id, b.id] }, base.pins[1]]
  });

  const fromLater = later(a);
  const before = structuredClone(base);
  const grown = attachExpansion(base, fromLater, [a, b, c], [group([b.id])]);
  assert.deepEqual(grown, {
    ...before,
    pins: [...before.pins, {
      id: "pin-a-2", path: "a", label: "换导师", labelByAI: true, parent: fromLater, cardIds: [b.id], origin: "live"
    }]
  });
  assert.deepEqual(base, before);
});

const brokenTrees = [
  ["重复卡片 ID", [a, a], [group([a.id])], /重复/],
  ["一张卡放入两组", [a], [group([a.id]), group([a.id])], /重复/],
  ["遗漏卡片", [a, b], [group([a.id])], /遗漏/],
  ["组内跨路", [a, c], [group([a.id, c.id])], /跨路/],
  ["父卡没有后来", [a, { ...b, later: null }], [group([a.id], { parent: later(b) }), group([b.id])], /没有后来/],
  ["子图钉含父卡", [a, b], [group([a.id, b.id], { parent: later(a) })], /自己的子图钉/],
  ["跨路父卡", [a, c], [group([a.id]), group([c.id], { path: "b", parent: later(a) })], /父卡跨路/],
  ["两个图钉成环", [a, b], [group([a.id], { parent: later(b) }), group([b.id], { parent: later(a) })], /有环/],
  ["AI 组名超过八字", [a], [group([a.id], { label: "一二三四五六七八九" })], /图钉名/],
  ["空图钉", [a], [group([]), group([a.id])], /空图钉/]
];

test("树构建和增量扩展拒绝破坏归属、句后连接和图钉的输入", async (t) => {
  const parent = { ...a, id: "answer-parent" };
  const base = buildTree({ cards: [parent] });
  for (const [name, cards, groups, error] of brokenTrees) {
    await t.test(name, () => {
      assert.throws(() => buildTree({ cards, groups }), error);
      if (name === "父卡没有后来" || name === "子图钉含父卡" || name === "跨路父卡" || name === "两个图钉成环") {
        const pins = groups.map((row, index) => ({ ...row, id: `broken-${index}`, labelByAI: true, origin: "live" }));
        assert.throws(() => attachExpansion({ pins, switches: [] }, { type: "pin", pinId: "broken-0" }, cards), error);
      } else {
        assert.throws(() => attachExpansion(base, later(parent), [parent, ...cards], groups), error);
      }
    });
  }
  const noLater = buildTree({ cards: [c] });
  assert.throws(() => attachExpansion(noLater, later(c), [c]), /扩展目标无效/);
});
