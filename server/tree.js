import { stageNames, undatedStageName } from "./presets.js";

const stageLabel = ({ stage }) => stageNames[stage] ?? undatedStageName;
const isStageLabel = (label) => stageNames.includes(label) || label === undatedStageName;

export function groupByStage(cards) {
  const groups = new Map();
  for (const card of cards) {
    const label = stageLabel(card);
    const key = JSON.stringify([card.path, label]);
    if (!groups.has(key)) groups.set(key, { path: card.path, label, labelByAI: false, cardIds: [] });
    groups.get(key).cardIds.push(card.id);
  }
  return [...groups.values()];
}

export function buildTree({ cards, groups, origin = "live" }) {
  const cardsById = new Map();
  for (const card of cards) {
    if (typeof card?.id !== "string" || !card.id || !["a", "b"].includes(card.path) || cardsById.has(card.id)) {
      throw new Error("卡片 ID 重复或路线无效");
    }
    cardsById.set(card.id, card);
  }
  groups ??= groupByStage(cards);
  const pinIds = new Set(groups.flatMap((group) => group?.id === undefined ? [] : [group.id]));
  const pinByCard = new Map();
  const usedIds = new Set();
  const nextPin = { a: 1, b: 1 };
  const pins = groups.map((group) => {
    const { label, labelByAI = true, cardIds, parent = { type: "trunk" } } = group;
    if (!Array.isArray(cardIds) || !cardIds.length) throw new Error("空图钉");
    const path = group.path ?? cardsById.get(cardIds[0])?.path;
    if (!["a", "b"].includes(path)) throw new Error("图钉路线无效");
    if (typeof label !== "string" || !label.trim() || typeof labelByAI !== "boolean" ||
        (labelByAI ? [...label].length > 8 : !isStageLabel(label))) throw new Error("图钉名无效");
    const pinOrigin = group.origin ?? origin;
    if (!["preset", "live"].includes(pinOrigin)) throw new Error("图钉来源无效");

    let id = group.id;
    if (id === undefined) {
      do {
        id = `pin-${path}-${nextPin[path]++}`;
      } while (pinIds.has(id));
    }
    if (typeof id !== "string" || !id || usedIds.has(id)) throw new Error("图钉 ID 重复或无效");
    usedIds.add(id);
    for (const cardId of cardIds) {
      const card = cardsById.get(cardId);
      if (!card || card.path !== path || pinByCard.has(cardId)) throw new Error("图钉引用了不存在、跨路或重复的卡片");
      pinByCard.set(cardId, id);
    }
    if (parent?.type === "later") {
      const parentCard = cardsById.get(parent.cardId);
      if (parentCard?.path !== path || typeof parentCard.later?.quote !== "string" ||
          !parentCard.later.quote.trim() || cardIds.includes(parent.cardId)) {
        throw new Error("父卡跨路、没有后来或在自己的子图钉里");
      }
    } else if (parent?.type !== "trunk") {
      throw new Error("图钉父节点无效");
    }
    return {
      id, path, label, labelByAI,
      parent: parent.type === "later" ? { type: "later", cardId: parent.cardId } : { type: "trunk" },
      cardIds: [...cardIds], origin: pinOrigin
    };
  });
  if (pinByCard.size !== cards.length) throw new Error("卡片遗漏");

  const parents = new Map(pins.map(({ id, parent }) => [id, pinByCard.get(parent.cardId)]));
  const checked = new Set();
  for (const { id } of pins) {
    const ancestors = new Set();
    for (let current = id; current !== undefined && !checked.has(current); current = parents.get(current)) {
      if (ancestors.has(current)) throw new Error("树中有环");
      ancestors.add(current);
    }
    for (const ancestor of ancestors) checked.add(ancestor);
  }
  const switches = cards.filter(({ transition }) => transition).map(({ id }) => ({ cardId: id }));
  return { pins, switches };
}

// cards 是合并后的完整卡片，groups 只覆盖本次新增的卡片。
export function attachExpansion(tree, from, cards, groups) {
  const placed = new Set(tree.pins.flatMap(({ cardIds }) => cardIds));
  const existing = cards.filter(({ id }) => placed.has(id));
  const added = cards.filter(({ id }) => !placed.has(id));
  buildTree({ cards: existing, groups: tree.pins });
  const target = from?.type === "pin" ? tree.pins.find(({ id }) => id === from.pinId)
    : from?.type === "later" ? existing.find(({ id }) => id === from.cardId) : null;
  if (!target || (from.type === "later" && !target.later?.quote?.trim()) ||
      added.some(({ path }) => path !== target.path)) throw new Error("扩展目标无效或新增卡片跨路");
  const parent = from.type === "later" ? { type: "later", cardId: target.id } : { type: "trunk" };
  const additions = (groups ?? (from.type === "later" ? groupByStage(added) : [])).map((group) => {
    if (group.parent && (group.parent.type !== parent.type || group.parent.cardId !== parent.cardId)) {
      throw new Error("分组父节点与扩展目标不一致");
    }
    return { ...group, parent, origin: "live" };
  });
  if (from.type === "later") return buildTree({ cards, groups: [...tree.pins, ...additions] });

  if (groups !== undefined) buildTree({ cards: added, groups: additions });
  const pins = tree.pins.map((pin) => pin.id === target.id
    ? { ...pin, cardIds: [...pin.cardIds, ...added.map(({ id }) => id)] }
    : pin);
  return buildTree({ cards, groups: pins });
}
